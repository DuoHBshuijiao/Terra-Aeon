'use strict';

/**
 * Repeatable browser-Worker benchmark harness for P2 first-time history simulation.
 *
 * Standalone: node scripts/bench-history.cjs --fixture [--large] [--steps] [--borders] [--campaigns] [--transport] [--profile]
 * --campaigns times Military.resolve without the profiling pass's coast counters.
 * --kernels times the WASM erosion passes and ruler naming in a fixture.
 * --audit verifies food, transport and (with --kernels) erosion outputs without sampling.
 * --transport-counts also instruments hot calls. Use separately from clean timings.
 * --noise-counts includes transport counters and measures coastal noise and coordinate reuse.
 * Optional HISTORY_REFERENCE points to a matching --fixture report from another build.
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
const { CDPClient, summarizeProfile } = require('./bench-cdp.cjs');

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
const TIMED_KERNELS = process.argv.includes('--kernels');
const AUDIT = process.argv.includes('--audit');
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

// Serialized into the isolated browser Worker. Hash only after ready and CPU sampling.
// Frame binary views with their type and length. Batch large archives so JSON never
// has to hold the complete campaign history (including its trajectories) at once.
async function buildDigest(Cv, Hc) {
    const pol = Hc?.Pol;
    const frames = pol?.human?.snapshots;
    const campaigns = pol?.military?.campaigns;
    const required = (ok, name) => {
        if (!ok) throw new Error('Missing or invalid history field: ' + name);
    };
    required(Array.isArray(frames) && frames.length, 'Pol.human.snapshots');
    required(Array.isArray(campaigns), 'Pol.military.campaigns');
    for (const key of ['events', 'polities', 'provinces', 'campaignEvents'])
        required(Array.isArray(pol[key]), 'Pol.' + key);
    required(Array.isArray(Hc.D?.events), 'D.events');
    required(ArrayBuffer.isView(Hc.C?.regionPopF), 'C.regionPopF');
    required(ArrayBuffer.isView(Hc.regionF), 'regionF');
    for (const log of ['provLog', 'cultLog', 'relLog']) {
        for (const key of ['off', 'year', 'val']) required(ArrayBuffer.isView(pol[log]?.[key]), 'Pol.' + log + '.' + key);
    }
    for (const key of ['cities', 'roads', 'events']) required(Array.isArray(Hc.C?.[key]), 'C.' + key);
    for (const key of ['cities', 'countries', 'provinces']) required(Array.isArray(Cv?.[key]), 'Cv.' + key);
    for (const key of ['off', 'year', 'owner']) required(ArrayBuffer.isView(pol.own?.[key]), 'Pol.own.' + key);
    for (const key of ['owner', 'prov', 'cult', 'rel']) required(ArrayBuffer.isView(pol.end?.[key]), 'Pol.end.' + key);
    required(Number.isFinite(Cv.stats?.population), 'Cv.stats.population');
    for (const frame of frames) {
        required(Number.isFinite(frame.year), 'snapshot.year');
        for (const key of ['population', 'culture', 'religion', 'species', 'offsets'])
            required(ArrayBuffer.isView(frame[key]), 'snapshot.' + key);
    }

    const encoder = new TextEncoder();
    async function sha(bytes) {
        const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
        return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
    }
    async function hashValue(value) {
        const views = [];
        const json = JSON.stringify(value, (_key, v) => {
            if (ArrayBuffer.isView(v)) {
                views.push(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
                return { view: v.constructor.name, bytes: v.byteLength };
            }
            if (v instanceof Map) return { map: [...v] };
            if (v instanceof Set) return { set: [...v] };
            if (typeof v === 'number' && !Number.isFinite(v)) return { number: String(v) };
            if (Object.is(v, -0)) return { number: '-0' };
            return v;
        });
        const text = encoder.encode(json);
        if (!views.length) return sha(text);
        const joined = new Uint8Array(4 + text.length + views.reduce((n, v) => n + v.length, 0));
        new DataView(joined.buffer).setUint32(0, text.length);
        joined.set(text, 4);
        let offset = 4 + text.length;
        for (const view of views) {
            joined.set(view, offset);
            offset += view.length;
        }
        return sha(joined);
    }
    async function archive(rows) {
        const hashes = [];
        for (let i = 0; i < rows.length; i += 256) hashes.push(await hashValue(rows.slice(i, i + 256)));
        return hashValue(hashes);
    }
    const { campaigns: _campaigns, ...military } = pol.military;
    const { stats: _timings, snapshots: _snapshots, ...human } = pol.human;
    const digest = {
        version: 3,
        dejureArchive: Hc.dejure ? await hashValue(Hc.dejure) : null,
        frameCount: frames.length,
        frameDigests: [],
        regionPop: await hashValue(Hc.C.regionPopF),
        ownership: await hashValue([pol.own, pol.provLog, pol.cultLog, pol.relLog, Hc.regionF]),
        end: await hashValue(pol.end),
        human: await hashValue(human),
        eventCount: pol.events.length,
        eventsHash: await archive(pol.events),
        cityEvents: await archive(Hc.C.events),
        dawnEvents: await archive(Hc.D.events),
        campaignEvents: await hashValue(pol.campaignEvents),
        warCount: campaigns.length,
        warsHash: await archive(campaigns),
        military: await hashValue(military),
        polityCount: pol.polities.length,
        politiesHash: await archive(pol.polities),
        provinces: await archive(pol.provinces),
        cities: await archive(Hc.C.cities),
        roads: await archive(Hc.C.roads),
        countryCount: Cv.countries.length,
        countriesHash: await archive(Cv.countries),
        provinceCount: Cv.provinces.length,
        provincesHash: await archive(Cv.provinces),
        cityCount: Cv.cities.length,
        citiesHash: await archive(Cv.cities),
        statsPop: Cv.stats.population
    };
    for (const frame of frames) digest.frameDigests.push({ year: frame.year, hash: await hashValue(frame) });
    for (const key of ['country', 'province', 'culture', 'religion', 'popDensity', 'dejure']) {
        required(ArrayBuffer.isView(Cv[key]), 'Cv.' + key);
        digest[key + 'Grid'] = await hashValue(Cv[key]);
    }
    return digest;
}

function matchingDigests(runs) {
    return runs.length > 0 && runs.every((r) => !!r.digestSha256 && r.digestSha256 === runs[0].digestSha256);
}

function checkAudits(samples) {
    const audits = samples.map(r => r.profileSummary?.audit).filter(Boolean);
    if (audits.length < 2) return;
    const [first] = audits;
    for (const audit of audits.slice(1)) {
        if (audit.transport !== first.transport || JSON.stringify(audit.food) !== JSON.stringify(first.food))
            throw new Error('Food or transport profile digest mismatch');
        if (JSON.stringify(audit.erosion) !== JSON.stringify(first.erosion))
            throw new Error('Erosion profile digest mismatch');
    }
}

function compareFixtures(baseline, candidate) {
    if (JSON.stringify(baseline.cfg) !== JSON.stringify(candidate.cfg))
        throw new Error('Cannot compare different world configurations');
    if (!baseline.runs?.length || !candidate.runs?.length || !matchingDigests([...baseline.runs, ...candidate.runs]))
        throw new Error('History digest mismatch or missing baseline data');
    checkAudits([...baseline.runs, baseline.profile, ...candidate.runs, candidate.profile].filter(Boolean));
    const comparison = {};
    const keys = ['simulateHumanHistory', 'societyRun', 'historyCore', 'polity', 'roads', 'msgToReady'];
    const runs = [...baseline.runs, ...candidate.runs];
    for (const key of ['dejureBuild', 'campaigns', 'erosion', 'rulers']) {
        if (!runs.some(r => r.calls?.[key] !== undefined || r.ms[key] !== undefined)) continue;
        const count = runs[0].calls?.[key];
        if (!Number.isInteger(count) || count < 1 || runs.some(r => r.calls?.[key] !== count || !Number.isFinite(r.ms[key])))
            throw new Error(key + ' timing missing or call counts differ');
        keys.push(key);
    }
    if (runs.some(r => r.calls?.borderTurns !== undefined)) {
        const count = runs[0].calls?.borderTurns;
        if (!Number.isInteger(count) || count < 1 || runs.some(r => r.calls?.borderTurns !== count ||
            !Number.isFinite(r.ms.borderRanking) || !Number.isFinite(r.ms.campaignSettlement)))
            throw new Error('Border timings missing or turn counts differ');
        keys.push('borderRanking', 'campaignSettlement');
    }
    if (runs.some((r) => r.calls?.refineTransport !== undefined || r.ms.refineTransport !== undefined)) {
        if (runs.some((r) => r.calls?.refineTransport !== 1 || !Number.isFinite(r.ms.refineTransport)))
            throw new Error('Missing or repeated transport refinement timing');
        keys.push('refineTransport');
    }
    if (runs.some((r) => r.calls?.foodAllocation !== undefined)) {
        const count = runs[0].calls?.foodAllocation;
        if (!Number.isInteger(count) || count <= 0 || runs.some((r) => r.calls?.foodAllocation !== count || !Number.isFinite(r.ms.foodAllocation)))
            throw new Error('Food allocation timing missing or call counts differ');
        keys.push('foodAllocation');
    }
    if (runs.some((r) => r.calls?.humanTurns !== undefined)) {
        const turns = runs[0].calls?.humanTurns;
        if (!Number.isInteger(turns) || turns <= 0 || runs.some((r) =>
            r.calls?.humanTurns !== turns || !Number.isFinite(r.ms.stepHuman) || !Number.isFinite(r.ms.stepCR)
        )) throw new Error('Population step timings missing or turn counts differ');
        keys.push('stepHuman', 'stepCR');
    }
    for (const key of keys) {
        const before = median(baseline.runs.map((r) => r.ms[key]));
        const after = median(candidate.runs.map((r) => r.ms[key]));
        comparison[key] = { before, after, savedMs: +(before - after).toFixed(1) };
    }
    return comparison;
}

// Time the two local functions at their call sites. Only the fixture HTTP response
// is instrumented, so the production loop and generated files stay unchanged.
function instrumentSteps(code) {
    let pairs = 0;
    const result = code.replace(/\bstepHuman\(y\);\s*stepCR\(y, 0\);/g, () => {
        pairs++;
        return `{
            const probe = self.__p2Stats;
            const start = performance.now();
            stepHuman(y);
            const mid = performance.now();
            stepCR(y, 0);
            const end = performance.now();
            probe.ms.stepHuman = (probe.ms.stepHuman || 0) + mid - start;
            probe.ms.stepCR = (probe.ms.stepCR || 0) + end - mid;
            probe.calls.humanTurns = (probe.calls.humanTurns || 0) + 1;
        }`;
    });
    if (pairs !== 2) throw new Error('Expected two population / culture loop sites, got ' + pairs);
    return result;
}

// Time a whole phase once per polity tick. Do not read clocks for individual edges.
function instrumentBorders(code) {
    const anchors = [
        'const strength = new Float64Array(nR + 1).fill(-1), lastSetbacks = setbacks;',
        'const flipped = new Uint8Array(nR + 1), lost =',
        'for (const [p, n] of migr)'
    ];
    const inserts = [
        'const borderStart = performance.now();',
        'const campaignStart = performance.now();',
        `const borderEnd = performance.now(), borderStats = self.__p2Stats;
        const borderMs = borderStats.ms;
        borderMs.borderRanking = (borderMs.borderRanking || 0) + (campaignStart - borderStart);
        borderMs.campaignSettlement = (borderMs.campaignSettlement || 0) + (borderEnd - campaignStart);
        borderStats.calls.borderTurns = (borderStats.calls.borderTurns || 0) + 1;`
    ];
    let prior = -1;
    for (const [i, anchor] of anchors.entries()) {
        const pos = code.indexOf(anchor);
        if (pos <= prior || pos !== code.lastIndexOf(anchor)) throw new Error('Missing or ambiguous border phase: ' + anchor);
        code = code.replace(anchor, inserts[i] + '\n' + anchor);
        prior = pos;
    }
    return code;
}

// Diagnostic only. Estimate reuse in a fixed-size table without serving cached
// values. A collision is a miss, even for two points on the same coastline.
function observeWarpPoints() {
    const xs = new Float64Array(65536), ys = new Float64Array(65536), fields = new Array(65536);
    let lastX = NaN, lastY = NaN;
    return (field, x, y) => {
        const calls = self.__p2Stats?.calls;
        if (!calls) return;
        const i = (Math.imul(x * 1024, 73856093) ^ Math.imul(y * 1024, 19349663)) & 65535;
        calls.warpSphere = (calls.warpSphere || 0) + 1;
        if (x === lastX) calls.lastX = (calls.lastX || 0) + 1;
        if (y === lastY) calls.lastY = (calls.lastY || 0) + 1;
        if (xs[i] === x && ys[i] === y && fields[i] === field) calls.exactHit = (calls.exactHit || 0) + 1;
        lastX = xs[i] = x;
        lastY = ys[i] = y;
        fields[i] = field;
    };
}

// Fixture-only instrumentation. Keep counters out of the timed Worker because
// checkSegment and coastWarp2 together can run tens of millions of times.
function instrumentTransport(pathname, code, counters, noise = false) {
    function inject(pattern, replacement) {
        const next = code.replace(pattern, replacement);
        if (next === code) throw new Error('Missing transport probe in ' + pathname + ': ' + pattern);
        code = next;
    }
    if (pathname === '/core/society.js') {
        inject(/^.* = refineTransport\(settlements, network, allSettlements, cityOut, stateSoc\);$/m, (line) =>
            'const transportStats = self.__p2Stats, transportStart = performance.now(); ' + line +
            ' transportStats.ms.refineTransport = performance.now() - transportStart;' +
            ' transportStats.calls.refineTransport = (transportStats.calls.refineTransport || 0) + 1;');
        if (counters) {
            inject(/const search = \(rad\) => \{/, '$& self.__p2Stats.calls.fineSearch = (self.__p2Stats.calls.fineSearch || 0) + 1;');
            inject(/function clearEdge\(i, j, d, medium\) \{/, '$& self.__p2Stats.calls.fineEdge = (self.__p2Stats.calls.fineEdge || 0) + 1;');
        }
    }
    if (counters && pathname === '/core/navigation-overland.js')
        inject(/function checkSegment\([^)]*\) \{/, '$& if (self.__p2Stats) self.__p2Stats.calls.checkSegment = (self.__p2Stats.calls.checkSegment || 0) + 1;');
    if (counters && pathname === '/core/noise.js')
        inject(/function coastWarp2\([^)]*\) \{/, '$& if (self.__p2Stats) self.__p2Stats.calls.coastWarp2 = (self.__p2Stats.calls.coastWarp2 || 0) + 1;');
    if (noise && pathname === '/core/noise.js') {
        for (const name of ['warpN', 'coastN']) {
            inject(new RegExp('const ' + name + ' = simplex3\\((\\d+)\\);'), (_, seed) =>
                `const ${name}Inner = simplex3(${seed});
                function ${name}(x, y, z) {
                    const c = self.__p2Stats?.calls;
                    if (c) c.${name} = (c.${name} || 0) + 1;
                    return ${name}Inner(x, y, z);
                }`);
        }
        inject('function coastWarp2(', () => 'const observeWarp = (' + observeWarpPoints.toString() + ')();\nfunction coastWarp2(');
        inject('if (a || flatAmp) {', '$& observeWarp(A, x, y);');
        inject(/if \(s2\) \{\s+const n = coastN\(/,
            'if (self.__p2Stats) self.__p2Stats.calls.textureSphere = (self.__p2Stats.calls.textureSphere || 0) + 1; $&');
    }
    return code;
}

// --fixture runs a generated world without a launcher, user data or snapshot.
// HISTORY_SITE can point at a frozen site directory from another build.
async function runFixture(cdp, run, version) {
    const root = path.resolve(process.env.HISTORY_SITE || path.join(__dirname, '../site'), 'engine');
    const steps = process.argv.includes('--steps');
    const polityPath = '/core/history/polity.js';
    const borders = process.argv.includes('--borders');
    let measured = (steps || borders) && fs.readFileSync(path.join(root, polityPath), 'utf8');
    if (steps) measured = instrumentSteps(measured);
    if (borders) measured = instrumentBorders(measured);
    const noise = process.argv.includes('--noise-counts');
    const counters = noise || process.argv.includes('--transport-counts');
    const probes = new Map();
    if (TIMED_KERNELS) {
        const key = '/core/terrain-evolve.js';
        const source = fs.readFileSync(path.join(root, key), 'utf8');
        const start = 'k.global_erode_run(';
        const stop = 'const bufOut = k.memory.buffer;';
        const finish = 'return { outElev, outSediment, outErosionRate, outGlacialErosion, budget };';
        const boundary = source.indexOf(stop);
        if ([start, stop].some(anchor => source.split(anchor).length !== 2) ||
            source.indexOf(start) > boundary || source.slice(boundary).split(finish).length !== 2)
            throw new Error('Missing or ambiguous WASM erosion timing anchors');
        const before = source.slice(0, boundary).replace(start, 'const started = performance.now(); ' + start);
        const after = source.slice(boundary).replace(finish,
            'self.__p2Erosion?.([outElev, outSediment, outErosionRate, outGlacialErosion, budget]); ' + finish);
        probes.set(key, before +
            'self.__p2Stats.ms.erosion += performance.now() - started; self.__p2Stats.calls.erosion++; ' + after);
    }
    if (counters || process.argv.includes('--transport')) {
        const names = counters ? ['society', 'navigation-overland', 'noise'] : ['society'];
        for (const name of names) {
            const url = '/core/' + name + '.js';
            probes.set(url, instrumentTransport(url, fs.readFileSync(path.join(root, url), 'utf8'), counters, noise));
        }
    }
    const server = require('node:http').createServer((req, res) => {
        const pathname = new URL(req.url, 'http://localhost').pathname;
        if (pathname === '/') {
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            return res.end('<!doctype html><script src="/core/military.js"></script><script src="/app/config.js"></script>');
        }
        const file = path.resolve(root, '.' + pathname);
        if (!file.startsWith(root + path.sep) || !/\.(js|wasm)$/.test(file) || !fs.existsSync(file)) {
            res.writeHead(404);
            return res.end();
        }
        res.setHeader('Content-Type', file.endsWith('.wasm') ? 'application/wasm' : 'text/javascript; charset=utf-8');
        if (probes.has(pathname)) return res.end(probes.get(pathname));
        if (measured && pathname === polityPath) return res.end(measured);
        fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
    });
    await new Promise((resolve, reject) => server.on('error', reject).listen(0, '127.0.0.1', resolve));
    try {
        const loaded = new Promise((resolve) => cdp.on('Page.loadEventFired', resolve));
        await cdp.send('Page.navigate', { url: 'http://127.0.0.1:' + server.address().port + '/' });
        await loaded;
        const large = process.argv.includes('--large');
        const setup = await cdp.send('Runtime.evaluate', {
            expression: `(() => {
                window.__p2 = { workerUrl: '/core/worker.js' };
                const st = Config.defaults();
                st.seed = ${large ? 339183796 : 12345};
                st.res = ${large ? 2176 : 1088};
                st.a.radius = '${large ? 6371 : 5200}';
                st.a.age = 'medieval';
                st.custom.age = { on: true, v: { year: 4111 } };
                return Config.toCfg(st);
            })()`,
            returnByValue: true
        });
        const cfg = setup.result.value;
        if (!cfg) throw new Error('Fixture setup failed: ' + setup.result.description);
        const msg = JSON.stringify({ type: 'generate', cfg });
        const runs = [];
        for (let i = 1; i <= RUNS; i++) {
            const result = await run('Fixture-' + i, msg);
            if (steps && !result.calls.humanTurns) throw new Error('Population step timing failed');
            runs.push(result);
            console.log(result.label, result.ms, result.digestSha256);
        }
        const profile = DO_PROFILE ? await run('Fixture-Profile', msg, true) : null;
        if (steps && profile && profile.calls.humanTurns !== runs[0].calls.humanTurns)
            throw new Error('Profile and fixture turn counts differ');
        const samples = profile ? [...runs, profile] : runs;
        if (process.argv.includes('--campaigns') && samples.some(r =>
            !r.calls.campaigns || r.calls.campaigns !== runs[0].calls.campaigns || !r.digest.dejureArchive))
            throw new Error('Inconsistent campaign counts or missing de jure archive');
        if (borders && samples.some(r => !r.calls.borderTurns)) throw new Error('Border phase timing failed');
        if ((counters || process.argv.includes('--transport')) && samples.some(r => r.calls.refineTransport !== 1 || !Number.isFinite(r.ms.refineTransport)))
            throw new Error('Transport refinement timing failed');
        if (TIMED_KERNELS && samples.some(r => !r.calls.rulers || !r.calls.erosion || !r.ms.rulers || !r.ms.erosion))
            throw new Error('Missing ruler or WASM erosion measurement');
        if (counters && samples.some(r => !r.calls.fineSearch || !r.calls.fineEdge || !r.calls.checkSegment || !r.calls.coastWarp2))
            throw new Error('Transport counters missing');
        if (noise && samples.some(r => !r.calls.warpN || !r.calls.coastN || !r.calls.warpSphere || !r.calls.textureSphere))
            throw new Error('Coastal noise counters missing');
        checkAudits(samples);
        const digestsMatch = matchingDigests(samples);
        const report = { browser: version.Browser, cfg, runs, profile, digestsMatch };
        fs.writeFileSync(REPORT_OUT, JSON.stringify(report, null, 2));
        if (!digestsMatch) throw new Error('Fixture history digests differ');
        return report;
    } finally {
        server.close();
    }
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
    for (const [mod, key, name] of [[self.HumanEconomy, 'allocate', 'foodAllocation'], [self.HistoryPolity, 'run', 'polity'], [self.HistoryRoads, 'build', 'roads'], [self.HistoryDejure, 'build', 'dejureBuild']]) {
        stats.calls[name] = stats.ms[name] = 0;
        wrap(mod, key, name);
    }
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

    // The idle timeline resolves city references in event.text in place. Stopping a
    // large CPU profile can take longer than that idle delay. Capture event rows
    // before either operation starts, even if the digest yields during hashing.
    let archive;
    const capture = () => {
        if (!archive && lastHc) {
            const { Pol, C, D } = lastHc;
            const copy = rows => rows?.map(row => typeof row?.text === 'string' ? { ...row } : row);
            archive = {
                ...lastHc,
                Pol: { ...Pol, events: copy(Pol?.events), campaignEvents: copy(Pol?.campaignEvents) },
                C: { ...C, events: copy(C?.events) },
                D: { ...D, events: copy(D?.events) }
            };
        }
        return archive;
    };
    const timeline = self.History.run;
    self.History.run = function(...args) {
        if (stats.tReady) capture();
        return timeline.apply(this, args);
    };
    self.__p2Digest = () => (${buildDigest.toString()})(lastCv, capture());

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

// Only instrument the inner loop on separate profile runs. Reading the clock
// for each campaign would perturb the regular wall-time measurements.
// Extra checks only on the separate profile pass. Copy data before the next tick or transfer.
function profileEconomy(worker) {
    const { calls } = worker.__p2Stats;
    const hash = async (bytes) => {
        const result = await crypto.subtle.digest('SHA-256', bytes);
        return Array.from(new Uint8Array(result), (n) => n.toString(16).padStart(2, '0')).join('');
    };
    const food = [];
    const allocate = worker.HumanEconomy.allocate;
    worker.HumanEconomy.allocate = function (...args) {
        const result = allocate.apply(this, args);
        const arrays = Object.values(result).filter(ArrayBuffer.isView);
        const totals = Object.values(result.summary);
        const values = new Float64Array(arrays.reduce((n, a) => n + a.length, totals.length));
        let offset = 0;
        for (const array of arrays) {
            values.set(array, offset);
            offset += array.length;
        }
        values.set(totals, offset);
        food.push(hash(values));
        return result;
    };
    let transport;
    const run = worker.Society.run;
    worker.Society.run = function (...args) {
        const noiseKeys = ['warpN', 'coastN', 'warpSphere', 'lastX', 'lastY', 'exactHit', 'textureSphere'];
        const initial = noiseKeys.map(key => calls[key] || 0);
        const startCheck = calls.checkSegment || 0, startWarp = calls.coastWarp2 || 0;
        const before = calls.coastSamples;
        const result = run.apply(this, args);
        if (calls.warpN !== undefined)
            noiseKeys.forEach((key, i) => { calls['soc_' + key] = (calls[key] || 0) - initial[i]; });
        if (calls.checkSegment !== undefined) calls.societyCheck = calls.checkSegment - startCheck;
        if (calls.coastWarp2 !== undefined) calls.societyWarp = calls.coastWarp2 - startWarp;
        if (before !== undefined) calls.societyClearance = calls.coastSamples - before;
        const { roads, seaLanes, riverLanes, settlements } = result.hist;
        transport = hash(new TextEncoder().encode(JSON.stringify([roads, seaLanes, riverLanes, settlements, result.roads],
            (_key, v) => ArrayBuffer.isView(v) ? Array.from(v) : v)));
        return result;
    };
    const erosion = [];
    worker.__p2Erosion = arrays => erosion.push(Promise.all(arrays.map(hash)));
    worker.__p2Audit = async () => ({
        food: await Promise.all(food), transport: await transport,
        ...(erosion.length ? { erosion: await Promise.all(erosion) } : {})
    });
}

function profileCampaigns(worker, timingOnly = false) {
    const { calls, ms } = worker.__p2Stats;
    const create = worker.Military.create;
    calls.campaigns = ms.campaigns = 0;
    worker.Military.create = function (...args) {
        const military = create.apply(this, args);
        const resolve = military.resolve;
        military.resolve = function (campaign) {
            const before = calls.coastSamples;
            const start = performance.now();
            const result = resolve.call(this, campaign);
            ms.campaigns += performance.now() - start;
            calls.campaigns++;
            if (!timingOnly) calls.campaignClearance += calls.coastSamples - before;
            return result;
        };
        return military;
    };
    if (timingOnly) return true;
    for (const key of ['migration', 'contact']) {
        const original = worker.HumanAnchors[key];
        calls[key] = 0;
        worker.HumanAnchors[key] = function (...args) {
            calls[key]++;
            return original.apply(this, args);
        };
    }
    calls.campaignClearance = 0;
    const clearance = worker.Noise.coastClearance;
    calls.coastSamples = 0;
    worker.Noise.coastClearance = function (field, width, height, x, y, signOnly) {
        calls.coastSamples++;
        return clearance.call(this, field, width, height, x, y, signOnly);
    };
    worker.Noise.coastClearance.signProbe = clearance.signProbe;
    return true;
}

async function main() {
    if ((AUDIT || TIMED_KERNELS) && !process.argv.includes('--fixture')) throw new Error('--audit and --kernels require --fixture');
    if (!Number.isSafeInteger(RUNS) || RUNS < 1) throw new Error('RUNS must be a positive integer');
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

        if (process.argv.includes('--fixture')) {
            const reference = process.env.HISTORY_REFERENCE;
            if (reference && path.resolve(reference) === path.resolve(REPORT_OUT))
                throw new Error('HISTORY_REFERENCE must differ from REPORT_OUT');
            const baseline = reference && JSON.parse(fs.readFileSync(reference, 'utf8'));
            const report = await runFixture(cdp, runIsolatedWorker, version);
            if (baseline) console.table(compareFixtures(baseline, report));
            return;
        }

        await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
            source: `(() => {
                const root = window.top || window;
                if (!root.__p2) root.__p2 = { workerUrl: null, capturedGenerate: null, readyEvents: [] };
                const OrigWorker = window.Worker;
                window.Worker = function(url, opts) {
                    const w = new OrigWorker(url, opts);
                    const workerUrl = new URL(String(url), window.location.href);
                    if (workerUrl.pathname.endsWith('/core/worker.js') && !workerUrl.searchParams.has('mesoHelper')) {
                        root.__p2.workerUrl = workerUrl.href;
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
            const ws = workerSessions.find((w) => w.url.split('?')[0].endsWith('/core/worker.js'));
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
                const ws = workerSessions.slice(prevCount).find((w) =>
                    w.url.split('?')[0].endsWith('/core/worker.js') && !w.url.includes('mesoHelper='));
                if (ws) {
                    sid = ws.sessionId;
                    break;
                }
                await sleep(50);
            }
            if (!sid) throw new Error(`${label}: worker did not attach`);

            let hooked = false;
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
                    if (r.result && (r.result.value === 'hooked' || r.result.value === 'already')) {
                        hooked = true;
                        break;
                    }
                } catch {}
                await sleep(50);
            }

            if (!hooked) throw new Error(label + ': Worker hook failed');
            if (TIMED_KERNELS) {
                const timers = await cdp.send('Runtime.evaluate', {
                    expression: `(() => {
                        const { calls, ms } = self.__p2Stats;
                        calls.rulers = calls.erosion = ms.rulers = ms.erosion = 0;
                        const original = self.Anthroponymy.rulers;
                        self.Anthroponymy.rulers = function (...args) {
                            const start = performance.now();
                            const result = original.apply(this, args);
                            ms.rulers += performance.now() - start;
                            calls.rulers++;
                            return result;
                        };
                        return true;
                    })()`, returnByValue: true
                }, sid);
                if (!timers.result.value) throw new Error(label + ': kernel timer setup failed');
            }
            if (AUDIT && !withProfile) {
                await cdp.send('Runtime.evaluate', { expression: `(${profileEconomy.toString()})(self)` }, sid);
            }
            if (!withProfile && process.argv.includes('--campaigns')) {
                const probe = await cdp.send('Runtime.evaluate', {
                    expression: `(${profileCampaigns.toString()})(self, true)`, returnByValue: true
                }, sid);
                if (!probe.result.value) throw new Error(label + ': campaign timer failed');
            }
            if (withProfile) {
                const probe = await cdp.send('Runtime.evaluate', {
                    expression: `(${profileEconomy.toString()})(self); (${profileCampaigns.toString()})(self)`,
                    returnByValue: true
                }, sid);
                if (!probe.result.value) throw new Error(label + ': campaign probe failed');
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
            for (;;) {
                if (Date.now() - startWait >= 600000) throw new Error(label + ': timeout waiting for ready');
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
                profileSummary.history = summarizeProfile(prof.profile, 30, (frame) =>
                    frame?.functionName === 'runHumanHistoryWor' && /\/worker\.js(?:\?|$)/.test(frame.url));
                profileSummary.polity = summarizeProfile(prof.profile, 30, (frame) =>
                    frame?.functionName === 'run' && /\/history\/polity\.js(?:\?|$)/.test(frame.url));
                profileSummary.resolve = summarizeProfile(prof.profile, 40, (frame) =>
                    frame?.functionName === 'resolve' && /\/military\.js(?:\?|$)/.test(frame.url));
                profileSummary.dejure = summarizeProfile(prof.profile, 40, (frame) =>
                    frame?.functionName === 'build' && /\/history\/dejure\.js(?:\?|$)/.test(frame.url));
            }
            if (AUDIT || withProfile) {
                profileSummary ??= {};
                const audit = await cdp.send('Runtime.evaluate',
                    { expression: 'self.__p2Audit()', awaitPromise: true, returnByValue: true }, sid);
                if (!audit.result.value?.transport || !audit.result.value.food.length)
                    throw new Error(label + ': incomplete economy or transport audit');
                profileSummary.audit = audit.result.value;
            }

            const heap = await cdp.send('Runtime.getHeapUsage', {}, sid);
            const wStatsRes = await cdp.send(
                'Runtime.evaluate',
                { expression: `self.__p2Stats`, returnByValue: true },
                sid
            );
            const wStats = wStatsRes.result.value;
            if ((AUDIT || withProfile) && TIMED_KERNELS && profileSummary.audit.erosion?.length !== wStats?.calls.erosion)
                throw new Error(label + ': missing erosion digest');
            if ((AUDIT || withProfile) && profileSummary.audit.food.length !== wStats?.calls.foodAllocation)
                throw new Error(label + ': missing food allocation digest');
            if (!wStats?.hasHistory || wStats.readyInfo?.fromSnapshot || wStats.readyInfo?.fromEarthCache ||
                wStats.calls.societyRun !== 1 || wStats.calls.historyCore !== 1 || wStats.calls.historyApply !== 1)
                throw new Error(label + ': expected one complete history generation');
            const digest = await cdp.send('Runtime.evaluate',
                { expression: 'self.__p2Digest()', awaitPromise: true, returnByValue: true }, sid);
            if (!digest.result.value)
                throw new Error(label + ': history digest failed: ' + digest.result.description);
            wStats.digest = digest.result.value;
            const pRunRes = await cdp.send('Runtime.evaluate', {
                expression: `({ elapsed: window.__p2Run.t1 - window.__p2Run.t0, ready: window.__p2Run.ready })`,
                returnByValue: true
            });

            await cdp.send('Runtime.evaluate', {
                expression: `if (window.__p2Run && window.__p2Run.worker) { window.__p2Run.worker.terminate(); window.__p2Run.worker = null; }`
            });

            const digestSha256 = crypto.createHash('sha256').update(JSON.stringify(wStats.digest)).digest('hex');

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
                digestsMatch: matchingDigests(profileResult ? [...scenarioARuns, profileResult] : scenarioARuns)
            },
            scenarioC,
            profileSummary: profileResult ? profileResult.profileSummary : null
        };

        fs.writeFileSync(REPORT_OUT, JSON.stringify(report, null, 2));
        if (!report.scenarioA.digestsMatch) throw new Error('Scenario A history digests differ');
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

module.exports = { buildDigest, matchingDigests, compareFixtures, WORKER_HOOK_EXPR, profileCampaigns, profileEconomy, instrumentSteps, instrumentTransport, instrumentBorders };
if (require.main === module) main().catch((err) => {
    console.error(err);
    process.exit(1);
});
