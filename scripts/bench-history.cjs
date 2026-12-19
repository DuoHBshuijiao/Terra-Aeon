'use strict';

/**
 * Repeatable browser-Worker benchmark harness for P2 first-time history simulation.
 *
 * Usage (with an isolated Go launcher serving a copied data directory):
 *   $env:TERRA_URL = 'http://127.0.0.1:18994/'
 *   $env:TARGET_WORLD_NAME = '杜拉姆星'
 *   $env:RUNS = '3'
 *   $env:REPORT_OUT = './p2-report.json'
 *   node scripts/bench-history.cjs [--profile]
 *
 * Captures the exact `generate` message sent to the core Worker when opening the
 * target world (verifying Scenario B snapshot hit), then replays a fresh clone
 * with `snapshotSignature` stripped inside isolated Workers for Scenario A (full
 * simulation) and Scenario C (smaller inhabited world), collecting wall-clock
 * timings, Worker heap usage, deterministic world digests, and optional V8 CPU
 * profiles without modifying production Worker files.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const DEFAULT_CHROME_CANDIDATES = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
].filter(Boolean);

const CHROME_PATH = DEFAULT_CHROME_CANDIDATES.find((p) => fs.existsSync(p));
const BASE_URL = process.env.TERRA_URL || 'http://127.0.0.1:18994/';
const CDP_PORT = Number(process.env.CDP_PORT || 9233);
const RUNS = Number(process.env.RUNS || 3);
const DO_PROFILE = process.argv.includes('--profile');
const PROFILE_OUT = process.env.PROFILE_OUT || path.join(os.tmpdir(), 'terra-p2.cpuprofile');
const REPORT_OUT = process.env.REPORT_OUT || path.join(os.tmpdir(), 'terra-p2-report.json');
const TARGET_WORLD_NAME = process.env.TARGET_WORLD_NAME || '杜拉姆星';

function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

function median(arr) {
    const s = arr.slice().sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

class CDPClient {
    constructor(wsUrl) {
        this.wsUrl = wsUrl;
        this.ws = null;
        this.nextId = 1;
        this.pending = new Map();
        this.listeners = new Map();
    }

    async connect() {
        await new Promise((resolve, reject) => {
            const ws = new WebSocket(this.wsUrl);
            this.ws = ws;
            ws.addEventListener('open', () => resolve());
            ws.addEventListener('error', (err) => reject(err));
            ws.addEventListener('message', (ev) => {
                const msg = JSON.parse(String(ev.data));
                if (msg.id) {
                    const p = this.pending.get(msg.id);
                    if (p) {
                        this.pending.delete(msg.id);
                        if (msg.error) p.reject(new Error(`${msg.error.message} (${msg.error.code})`));
                        else p.resolve(msg.result);
                    }
                } else if (msg.method) {
                    const key = msg.sessionId ? `${msg.sessionId}:${msg.method}` : msg.method;
                    for (const k of [key, msg.method]) {
                        const list = this.listeners.get(k);
                        if (list) {
                            for (const fn of list.slice()) fn(msg.params, msg.sessionId);
                        }
                    }
                }
            });
        });
    }

    on(method, fn) {
        if (!this.listeners.has(method)) this.listeners.set(method, []);
        this.listeners.get(method).push(fn);
        return () => {
            const list = this.listeners.get(method);
            if (!list) return;
            const i = list.indexOf(fn);
            if (i >= 0) list.splice(i, 1);
        };
    }

    send(method, params = {}, sessionId = undefined) {
        const id = this.nextId++;
        const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            this.ws.send(JSON.stringify(payload));
        });
    }

    close() {
        if (this.ws) {
            try {
                this.ws.close();
            } catch {}
        }
    }
}

async function launchBrowser(userDataDir) {
    if (!CHROME_PATH) throw new Error('No Chromium/Chrome/Edge executable found; set CHROME_PATH.');
    const args = [
        '--headless=new',
        `--remote-debugging-port=${CDP_PORT}`,
        `--user-data-dir=${userDataDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--disable-default-apps',
        '--disable-extensions',
        '--disable-sync',
        '--disable-gpu-sandbox',
        '--window-size=1280,800',
        'about:blank'
    ];
    const proc = spawn(CHROME_PATH, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`);
            if (res.ok) {
                const ver = await res.json();
                return { proc, version: ver };
            }
        } catch {}
        await sleep(150);
    }
    proc.kill();
    throw new Error('Browser failed to start CDP endpoint');
}

const WORKER_HOOK_EXPR = `(() => {
    if (self.__p2Hooked) return 'already';
    self.__p2Hooked = true;
    const stats = self.__p2Stats = {
        calls: { planetBuild: 0, climateSim: 0, climateDerive: 0, hydroSim: 0, societyRun: 0, historyCore: 0, historyApply: 0, historyDejure: 0 },
        ms: { planetBuild: 0, climateSim: 0, climateDerive: 0, hydroSim: 0, societyRun: 0, historyCore: 0, historyApply: 0, historyDejure: 0, simulateHumanHistory: 0, naturalTotal: 0, msgToReady: 0 },
        tStartMsg: 0,
        tHumanStart: 0,
        tHumanEnd: 0,
        tReady: 0,
        readyInfo: null,
        hasHistory: false,
        digest: null
    };
    const wrap = (obj, key, statKey, hooks) => {
        if (!obj || typeof obj[key] !== 'function') return;
        const orig = obj[key];
        obj[key] = function(...args) {
            const t0 = performance.now();
            if (hooks && hooks.before) hooks.before(args, t0);
            const res = orig.apply(this, args);
            const t1 = performance.now();
            stats.calls[statKey]++;
            stats.ms[statKey] += (t1 - t0);
            if (hooks && hooks.after) hooks.after(args, res, t0, t1);
            return res;
        };
    };
    let lastCv = null;
    let lastHc = null;
    wrap(self.Planet, 'build', 'planetBuild');
    wrap(self.Climate, 'simulate', 'climateSim');
    wrap(self.Climate, 'derive', 'climateDerive');
    wrap(self.Hydro, 'simulate', 'hydroSim');
    wrap(self.Society, 'run', 'societyRun', {
        before: (_args, t0) => { if (!stats.tHumanStart) stats.tHumanStart = t0; }
    });
    wrap(self.History, 'core', 'historyCore', {
        after: (args, res) => { lastHc = res; if (args[0] && args[0].Cv) lastCv = args[0].Cv; }
    });
    wrap(self.HistoryApply, 'apply', 'historyApply', {
        after: (args, _res, _t0, t1) => { if (args[0] && args[0].Cv) lastCv = args[0].Cv; stats.tHumanEnd = t1; }
    });
    wrap(self.HistoryDejure, 'present', 'historyDejure', {
        after: (args, _res, _t0, t1) => { if (args[0] && args[0].Cv) lastCv = args[0].Cv; stats.tHumanEnd = t1; }
    });

    function fnv1aInit() { return 0x811c9dc5; }
    function fnv1aMix(h, v) {
        h ^= (v & 0xff); h = Math.imul(h, 0x01000193) >>> 0;
        h ^= ((v >>> 8) & 0xff); h = Math.imul(h, 0x01000193) >>> 0;
        h ^= ((v >>> 16) & 0xff); h = Math.imul(h, 0x01000193) >>> 0;
        h ^= ((v >>> 24) & 0xff); h = Math.imul(h, 0x01000193) >>> 0;
        return h;
    }
    function hashStr(h, s) {
        const str = String(s == null ? '' : s);
        h = fnv1aMix(h, str.length);
        for (let i = 0; i < str.length; i++) h = fnv1aMix(h, str.charCodeAt(i));
        return h;
    }
    function hashTyped(arr) {
        if (!arr) return 'null';
        let h = fnv1aInit();
        h = hashStr(h, arr.constructor ? arr.constructor.name : 'arr');
        h = fnv1aMix(h, arr.length);
        if (arr instanceof Float32Array || arr instanceof Float64Array) {
            const dv = new Uint32Array(arr.buffer, arr.byteOffset, Math.floor(arr.byteLength / 4));
            for (let i = 0; i < dv.length; i++) h = fnv1aMix(h, dv[i]);
        } else {
            for (let i = 0; i < arr.length; i++) h = fnv1aMix(h, arr[i] | 0);
        }
        return (h >>> 0).toString(16).padStart(8, '0') + ':' + arr.length;
    }
    function hashJson(val) {
        let h = fnv1aInit();
        const s = JSON.stringify(val);
        return hashStr(h, s).toString(16).padStart(8, '0') + ':' + (s ? s.length : 0);
    }

    function buildDigest(Cv, Hc) {
        if (!Cv || !Hc) return null;
        const P = Hc.P || {};
        const frames = P.frames || P.snaps || P.snapshots || [];
        const pickIdx = frames.length ? [0, Math.floor(frames.length / 2), frames.length - 1] : [];
        const frameDigests = pickIdx.map((idx) => {
            const f = frames[idx];
            if (!f) return null;
            return {
                idx,
                year: f.year ?? f.y ?? null,
                owner: hashTyped(f.owner || f.country || f.polity),
                pop: hashTyped(f.pop || f.population),
                culture: hashTyped(f.culture),
                religion: hashTyped(f.religion)
            };
        });
        const evs = P.events || Hc.events || [];
        const wars = P.wars || Hc.wars || [];
        const polities = P.polities || Hc.polities || [];
        return {
            frameCount: frames.length,
            frameDigests,
            eventCount: evs.length,
            eventsHash: hashJson(evs.map((e) => [e.year ?? e.y, e.type ?? e.k, e.a, e.b, e.polity, e.region, e.text ?? e.name])),
            warCount: wars.length,
            warsHash: hashJson(wars),
            polityCount: polities.length,
            politiesHash: hashJson(polities.map((p) => p ? [p.id, p.name, p.born, p.died, p.founder, p.capital, p.culture, p.religion] : null)),
            countryCount: (Cv.countries || []).length,
            countriesHash: hashJson((Cv.countries || []).map((c) => [c.id, c.name, c.pop, c.capital, c.culture, c.religion, c.system])),
            provinceCount: (Cv.provinces || []).length,
            provincesHash: hashJson((Cv.provinces || []).map((p) => [p.id, p.name, p.country, p.pop, p.seat])),
            cityCount: (Cv.cities || []).length,
            citiesHash: hashJson((Cv.cities || []).map((c) => [c.name, c.x, c.y, c.pop, c.country, c.tier, c.ruined])),
            countryGrid: hashTyped(Cv.country),
            provinceGrid: hashTyped(Cv.province),
            cultureGrid: hashTyped(Cv.culture),
            religionGrid: hashTyped(Cv.religion),
            popGrid: hashTyped(Cv.popDensity),
            dejureGrid: hashTyped(Cv.dejure),
            statsPop: Cv.stats ? Cv.stats.totalPop ?? Cv.stats.pop ?? null : null
        };
    }

    const origPost = self.postMessage.bind(self);
    self.postMessage = function(msg, transfer) {
        if (msg && msg.type === 'ready') {
            stats.tReady = performance.now();
            stats.ms.naturalTotal = stats.ms.planetBuild + stats.ms.climateSim + stats.ms.climateDerive + stats.ms.hydroSim;
            stats.ms.simulateHumanHistory = stats.tHumanStart && stats.tHumanEnd ? (stats.tHumanEnd - stats.tHumanStart) : (stats.ms.societyRun + stats.ms.historyCore + stats.ms.historyApply + stats.ms.historyDejure);
            if (stats.tStartMsg) stats.ms.msgToReady = stats.tReady - stats.tStartMsg;
            stats.readyInfo = msg.info ? {
                fromSnapshot: !!msg.info.fromSnapshot,
                fromEarthCache: !!msg.info.fromEarthCache,
                generationMs: msg.info.generationMs,
                W: msg.W,
                H: msg.H
            } : { W: msg.W, H: msg.H };
            stats.hasHistory = !!lastHc;
            if (lastCv && lastHc) {
                try { stats.digest = buildDigest(lastCv, lastHc); } catch (e) { stats.digestError = String(e); }
            }
        }
        return origPost(msg, transfer);
    };
    const origOnMessage = self.onmessage;
    self.onmessage = function(ev) {
        if (ev && ev.data && ev.data.type === 'generate') {
            stats.tStartMsg = performance.now();
        }
        return origOnMessage ? origOnMessage.apply(this, arguments) : undefined;
    };
    return 'hooked';
})()`;

function summarizeProfile(profile, topN = 25) {
    const nodes = new Map();
    for (const n of profile.nodes || []) nodes.set(n.id, n);
    const parentOf = new Map();
    for (const n of profile.nodes || []) {
        for (const c of n.children || []) parentOf.set(c, n.id);
    }
    const samples = profile.samples || [];
    const deltas = profile.timeDeltas || [];
    const selfUs = new Map();
    const totalUs = new Map();
    let sumUs = 0;
    for (let i = 0; i < samples.length; i++) {
        const dt = deltas[i] || 0;
        sumUs += dt;
        const leaf = samples[i];
        const fnKey = (id) => {
            const n = nodes.get(id);
            if (!n || !n.callFrame) return '(unknown)';
            const cf = n.callFrame;
            const file = cf.url ? cf.url.split('/').pop().split('?')[0] : '(native)';
            return `${cf.functionName || '(anonymous)'} @ ${file}:${cf.lineNumber + 1}`;
        };
        const lk = fnKey(leaf);
        selfUs.set(lk, (selfUs.get(lk) || 0) + dt);
        const seen = new Set();
        let cur = leaf;
        while (cur !== undefined) {
            const k = fnKey(cur);
            if (!seen.has(k)) {
                seen.add(k);
                totalUs.set(k, (totalUs.get(k) || 0) + dt);
            }
            cur = parentOf.get(cur);
        }
    }
    const topSelf = [...selfUs.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, topN)
        .map(([fn, us]) => ({
            fn,
            selfMs: +(us / 1000).toFixed(1),
            selfPct: +((us / (sumUs || 1)) * 100).toFixed(2),
            totalMs: +((totalUs.get(fn) || 0) / 1000).toFixed(1)
        }));
    const topTotal = [...totalUs.entries()]
        .filter(([fn]) => !fn.startsWith('(root)') && !fn.startsWith('(program)') && !fn.startsWith('(idle)'))
        .sort((a, b) => b[1] - a[1])
        .slice(0, topN)
        .map(([fn, us]) => ({
            fn,
            totalMs: +(us / 1000).toFixed(1),
            totalPct: +((us / (sumUs || 1)) * 100).toFixed(2),
            selfMs: +((selfUs.get(fn) || 0) / 1000).toFixed(1)
        }));
    return { totalSampledMs: +(sumUs / 1000).toFixed(1), sampleCount: samples.length, topSelf, topTotal };
}

async function main() {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'terra-p2-chrome-'));
    const { proc, version } = await launchBrowser(userDataDir);
    let cdp = null;
    try {
        const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
        const pageTarget = targets.find((t) => t.type === 'page');
        if (!pageTarget) throw new Error('No page target found');
        cdp = new CDPClient(pageTarget.webSocketDebuggerUrl);
        await cdp.connect();
        await cdp.send('Page.enable');
        await cdp.send('Runtime.enable');
        await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });

        const workerSessions = [];
        cdp.on('Target.attachedToTarget', async (params) => {
            if (params.targetInfo && params.targetInfo.type === 'worker') {
                const sid = params.sessionId;
                workerSessions.push({ sessionId: sid, url: params.targetInfo.url });
                try {
                    await cdp.send('Runtime.enable', {}, sid);
                    await cdp.send('Runtime.runIfWaitingForDebugger', {}, sid);
                } catch (e) {
                    console.error('Worker attach error:', e.message);
                }
            }
        });

        await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
            source: `(() => {
                const root = window.top || window;
                if (!root.__p2) root.__p2 = { workerUrl: null, capturedGenerate: null, readyEvents: [] };
                const OrigWorker = window.Worker;
                window.Worker = function(url, opts) {
                    const w = new OrigWorker(url, opts);
                    if (String(url).includes('worker.js')) {
                        root.__p2.workerUrl = new URL(String(url), window.location.href).href;
                        root.__p2.mainWorker = w;
                        const origPost = w.postMessage.bind(w);
                        w.postMessage = function(msg, transfer) {
                            if (msg && msg.type === 'generate') {
                                root.__p2.capturedGenerate = structuredClone(msg);
                                root.__p2.mainGenStart = performance.now();
                            }
                            return origPost(msg, transfer);
                        };
                        w.addEventListener('message', (ev) => {
                            if (ev.data && ev.data.type === 'ready') {
                                root.__p2.readyEvents.push({
                                    t: performance.now(),
                                    elapsed: root.__p2.mainGenStart ? performance.now() - root.__p2.mainGenStart : null,
                                    fromSnapshot: !!(ev.data.info && ev.data.info.fromSnapshot),
                                    fromEarthCache: !!(ev.data.info && ev.data.info.fromEarthCache),
                                    W: ev.data.W,
                                    H: ev.data.H
                                });
                            }
                        });
                    }
                    return w;
                };
                window.Worker.prototype = OrigWorker.prototype;
            })();`
        });

        console.log(`Navigating to ${BASE_URL} ...`);
        await cdp.send('Page.navigate', { url: BASE_URL });

        let opened = false;
        for (let i = 0; i < 60; i++) {
            const r = await cdp.send('Runtime.evaluate', {
                expression: `(() => {
                    const nameEl = document.getElementById('currentName');
                    const curName = nameEl ? (nameEl.textContent || '').trim() : '';
                    if (curName.includes(${JSON.stringify(TARGET_WORLD_NAME)})) {
                        const goBtn = document.querySelector('button.btn-primary[data-go="map"]') || nameEl;
                        goBtn.click();
                        return 'entered:' + curName;
                    }
                    const list = document.getElementById('savedWorlds');
                    if (list) {
                        const items = [...list.querySelectorAll('button, [role="listitem"], .orb')];
                        for (const item of items) {
                            if ((item.textContent || '').includes(${JSON.stringify(TARGET_WORLD_NAME)})) {
                                item.click();
                                return 'selected:' + (item.textContent || '').trim().slice(0, 40);
                            }
                        }
                    }
                    return null;
                })()`,
                returnByValue: true
            });
            if (r.result && r.result.value) {
                console.log('UI action:', r.result.value);
                if (String(r.result.value).startsWith('entered:')) {
                    opened = true;
                    break;
                }
            }
            await sleep(250);
        }
        if (!opened) throw new Error(`Could not open "${TARGET_WORLD_NAME}" in UI`);

        let mainWorkerSid = null;
        for (let i = 0; i < 40; i++) {
            const ws = workerSessions.find((w) => w.url.includes('worker.js'));
            if (ws) {
                mainWorkerSid = ws.sessionId;
                const hooked = await cdp.send(
                    'Runtime.evaluate',
                    {
                        expression: `typeof self.History !== 'undefined' && typeof self.Society !== 'undefined' ? (${WORKER_HOOK_EXPR}) : 'loading'`,
                        returnByValue: true
                    },
                    mainWorkerSid
                );
                if (hooked.result && (hooked.result.value === 'hooked' || hooked.result.value === 'already')) break;
            }
            await sleep(100);
        }

        let scenarioB = null;
        for (let i = 0; i < 240; i++) {
            const ev = await cdp.send('Runtime.evaluate', {
                expression: `window.__p2.readyEvents.length ? window.__p2.readyEvents[window.__p2.readyEvents.length - 1] : null`,
                returnByValue: true
            });
            if (ev.result && ev.result.value) {
                scenarioB = ev.result.value;
                break;
            }
            await sleep(250);
        }
        if (!scenarioB) throw new Error('Timed out waiting for Scenario B ready');

        let scenarioBWorkerStats = null;
        if (mainWorkerSid) {
            const st = await cdp.send(
                'Runtime.evaluate',
                { expression: `self.__p2Stats || null`, returnByValue: true },
                mainWorkerSid
            );
            scenarioBWorkerStats = st.result ? st.result.value : null;
        }
        console.log(
            'Scenario B (snapshot):',
            JSON.stringify({
                elapsedMs: scenarioB.elapsed ? +scenarioB.elapsed.toFixed(1) : null,
                fromSnapshot: scenarioB.fromSnapshot,
                W: scenarioB.W,
                H: scenarioB.H,
                societyCalls: scenarioBWorkerStats ? scenarioBWorkerStats.calls.societyRun : null,
                historyCoreCalls: scenarioBWorkerStats ? scenarioBWorkerStats.calls.historyCore : null
            })
        );

        const capInfo = await cdp.send('Runtime.evaluate', {
            expression: `(() => {
                const m = window.__p2.capturedGenerate;
                if (!m) return null;
                return {
                    hasSnapshotSig: !!m.snapshotSignature,
                    hasEarthRef: !!m.earthReference,
                    hasCreation: !!m.creation,
                    hasCreationFull: !!m.creationFull,
                    hasCurrent: !!m.current,
                    hasTerrainRaster: !!m.terrainRaster,
                    W: m.cfg && m.cfg.W,
                    H: m.cfg && m.cfg.H,
                    seed: m.cfg && m.cfg.seed,
                    workerUrl: window.__p2.workerUrl
                };
            })()`,
            returnByValue: true
        });
        console.log('Captured generate metadata:', JSON.stringify(capInfo.result.value));
        if (!capInfo.result.value) throw new Error('Failed to capture generate message');

        async function runIsolatedWorker(label, msgExpr, withProfile = false) {
            const prevCount = workerSessions.length;
            await cdp.send('Runtime.evaluate', {
                expression: `(() => {
                    window.__p2Run = { done: false, error: null, ready: null, t0: 0, t1: 0 };
                    const w = new Worker(window.__p2.workerUrl);
                    window.__p2Run.worker = w;
                    w.addEventListener('message', (ev) => {
                        if (ev.data && ev.data.type === 'ready') {
                            window.__p2Run.t1 = performance.now();
                            window.__p2Run.ready = {
                                W: ev.data.W,
                                H: ev.data.H,
                                fromSnapshot: !!(ev.data.info && ev.data.info.fromSnapshot),
                                generationMs: ev.data.info && ev.data.info.generationMs
                            };
                            window.__p2Run.done = true;
                        } else if (ev.data && ev.data.type === 'error') {
                            window.__p2Run.error = ev.data.message || 'worker error';
                            window.__p2Run.done = true;
                        }
                    });
                    w.addEventListener('error', (e) => {
                        window.__p2Run.error = e.message || 'worker runtime error';
                        window.__p2Run.done = true;
                    });
                })()`
            });

            let sid = null;
            for (let i = 0; i < 100; i++) {
                if (workerSessions.length > prevCount) {
                    const ws = workerSessions[workerSessions.length - 1];
                    if (ws.url.includes('worker.js')) {
                        sid = ws.sessionId;
                        break;
                    }
                }
                await sleep(50);
            }
            if (!sid) throw new Error(`${label}: worker did not attach`);

            for (let i = 0; i < 200; i++) {
                try {
                    const r = await cdp.send(
                        'Runtime.evaluate',
                        {
                            expression: `typeof self.History !== 'undefined' && typeof self.Society !== 'undefined' && typeof self.onmessage === 'function' ? (${WORKER_HOOK_EXPR}) : 'loading'`,
                            returnByValue: true
                        },
                        sid
                    );
                    if (r.result && (r.result.value === 'hooked' || r.result.value === 'already')) break;
                } catch {}
                await sleep(50);
            }

            if (withProfile) {
                await cdp.send('Profiler.enable', {}, sid);
                await cdp.send('Profiler.setSamplingInterval', { interval: 200 }, sid);
                await cdp.send('Profiler.start', {}, sid);
            }

            await cdp.send('Runtime.evaluate', {
                expression: `(() => {
                    const msg = (${msgExpr});
                    window.__p2Run.t0 = performance.now();
                    window.__p2Run.worker.postMessage(msg);
                })()`
            });

            const startWait = Date.now();
            while (Date.now() - startWait < 600000) {
                const st = await cdp.send('Runtime.evaluate', {
                    expression: `({ done: window.__p2Run.done, error: window.__p2Run.error, ready: window.__p2Run.ready, elapsed: window.__p2Run.t1 - window.__p2Run.t0 })`,
                    returnByValue: true
                });
                if (st.result.value.done) {
                    if (st.result.value.error) throw new Error(`${label}: ${st.result.value.error}`);
                    break;
                }
                await sleep(250);
            }

            let profileSummary = null;
            if (withProfile) {
                const prof = await cdp.send('Profiler.stop', {}, sid);
                fs.writeFileSync(PROFILE_OUT, JSON.stringify(prof.profile));
                profileSummary = summarizeProfile(prof.profile, 30);
            }

            const heap = await cdp.send('Runtime.getHeapUsage', {}, sid);
            const wStatsRes = await cdp.send(
                'Runtime.evaluate',
                { expression: `self.__p2Stats`, returnByValue: true },
                sid
            );
            const pRunRes = await cdp.send('Runtime.evaluate', {
                expression: `({ elapsed: window.__p2Run.t1 - window.__p2Run.t0, ready: window.__p2Run.ready })`,
                returnByValue: true
            });

            await cdp.send('Runtime.evaluate', {
                expression: `if (window.__p2Run && window.__p2Run.worker) { window.__p2Run.worker.terminate(); window.__p2Run.worker = null; }`
            });

            const wStats = wStatsRes.result.value;
            const digestStr = wStats && wStats.digest ? JSON.stringify(wStats.digest) : '';
            const digestSha256 = digestStr ? crypto.createHash('sha256').update(digestStr).digest('hex').slice(0, 16) : null;

            return {
                label,
                pageMsgToReadyMs: +pRunRes.result.value.elapsed.toFixed(1),
                workerMsgToReadyMs: +wStats.ms.msgToReady.toFixed(1),
                readyInfo: wStats.readyInfo,
                hasHistory: wStats.hasHistory,
                calls: wStats.calls,
                ms: Object.fromEntries(Object.entries(wStats.ms).map(([k, v]) => [k, +v.toFixed(1)])),
                heapUsedMB: +(heap.usedSize / (1024 * 1024)).toFixed(1),
                heapTotalMB: +(heap.totalSize / (1024 * 1024)).toFixed(1),
                digestSha256,
                digest: wStats.digest,
                profileSummary
            };
        }

        const duramFullMsgExpr = `(() => {
            const m = structuredClone(window.__p2.capturedGenerate);
            delete m.snapshotSignature;
            return m;
        })()`;

        const smallWorldMsgExpr = `(() => {
            const m = structuredClone(window.__p2.capturedGenerate);
            delete m.snapshotSignature;
            m.cfg = { ...m.cfg, seed: 12345, W: 1088, H: 544 };
            return m;
        })()`;

        const scenarioARuns = [];
        for (let r = 1; r <= RUNS; r++) {
            console.log(`Running Scenario A #${r}/${RUNS} ...`);
            const res = await runIsolatedWorker(`ScenarioA-${r}`, duramFullMsgExpr, false);
            console.log(
                `  Run #${r}: simulateHumanHistory=${res.ms.simulateHumanHistory}ms, History.core=${res.ms.historyCore}ms, Society.run=${res.ms.societyRun}ms, HistoryApply=${res.ms.historyApply}ms, total=${res.workerMsgToReadyMs}ms, digest=${res.digestSha256}`
            );
            scenarioARuns.push(res);
        }

        console.log('Running Scenario C (small inhabited world) ...');
        const scenarioC = await runIsolatedWorker('ScenarioC', smallWorldMsgExpr, false);
        console.log(
            `  Scenario C: simulateHumanHistory=${scenarioC.ms.simulateHumanHistory}ms, History.core=${scenarioC.ms.historyCore}ms, total=${scenarioC.workerMsgToReadyMs}ms, digest=${scenarioC.digestSha256}`
        );

        let profileResult = null;
        if (DO_PROFILE) {
            console.log('Running CPU Profile pass on Scenario A ...');
            profileResult = await runIsolatedWorker('ScenarioA-Profile', duramFullMsgExpr, true);
            console.log(
                `  Profile pass: simulateHumanHistory=${profileResult.ms.simulateHumanHistory}ms, samples=${profileResult.profileSummary.sampleCount}`
            );
        }

        const report = {
            timestamp: new Date().toISOString(),
            browser: version.Browser,
            v8: version['V8-Version'],
            capturedMeta: capInfo.result.value,
            scenarioB: {
                elapsedMs: scenarioB.elapsed ? +scenarioB.elapsed.toFixed(1) : null,
                fromSnapshot: scenarioB.fromSnapshot,
                societyCalls: scenarioBWorkerStats ? scenarioBWorkerStats.calls.societyRun : null,
                historyCoreCalls: scenarioBWorkerStats ? scenarioBWorkerStats.calls.historyCore : null
            },
            scenarioA: {
                runs: scenarioARuns,
                medians: {
                    simulateHumanHistoryMs: +median(scenarioARuns.map((x) => x.ms.simulateHumanHistory)).toFixed(1),
                    historyCoreMs: +median(scenarioARuns.map((x) => x.ms.historyCore)).toFixed(1),
                    societyRunMs: +median(scenarioARuns.map((x) => x.ms.societyRun)).toFixed(1),
                    historyApplyMs: +median(scenarioARuns.map((x) => x.ms.historyApply)).toFixed(1),
                    historyDejureMs: +median(scenarioARuns.map((x) => x.ms.historyDejure)).toFixed(1),
                    naturalTotalMs: +median(scenarioARuns.map((x) => x.ms.naturalTotal)).toFixed(1),
                    workerMsgToReadyMs: +median(scenarioARuns.map((x) => x.workerMsgToReadyMs)).toFixed(1),
                    heapUsedMB: +median(scenarioARuns.map((x) => x.heapUsedMB)).toFixed(1)
                },
                digestsMatch: scenarioARuns.every((x) => x.digestSha256 === scenarioARuns[0].digestSha256)
            },
            scenarioC,
            profileSummary: profileResult ? profileResult.profileSummary : null
        };

        fs.writeFileSync(REPORT_OUT, JSON.stringify(report, null, 2));
        console.log('\n=== MEDIANS (Scenario A) ===');
        console.log(JSON.stringify(report.scenarioA.medians, null, 2));
        console.log('Digests identical across runs:', report.scenarioA.digestsMatch, scenarioARuns[0].digestSha256);
    } finally {
        if (cdp) cdp.close();
        try {
            proc.kill();
        } catch {}
        await sleep(300);
        try {
            fs.rmSync(userDataDir, { recursive: true, force: true });
        } catch {}
    }
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
