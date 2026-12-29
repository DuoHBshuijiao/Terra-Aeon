import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync, spawn } from 'node:child_process';
import { CDPClient, summarizeProfile } from './bench-cdp.cjs';
import { buildErosionProbe, instrumentHelper, instrumentWorker, summarizeErosion } from './bench-erosion.mjs';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
// Run after build:all and build:wasm. Each repetition uses a new browser profile.
// --resources samples per-browser CPU seconds and Windows private bytes outside timed steps.
// --helper-waits records meso waits and per-helper build and delivery times outside the normal run.
// In motion steps worker.timeline is relative to the last input; joins and turns use the common time origin.
// --derived instruments terrain operations, separate from wall-time comparisons.
// --motion appends continuous pan and wheel input to the standard 19 steps.
// MAP_BASELINE_DIR optionally supplies a flat snapshot of map.js, meso-terrain.js
// and terrain-analysis.wasm, optionally render.js, worker.js and noise.js. Start each step together in two separate profiles.
// MAP_PAN_THREADS optionally adds CPU contention only during a paired pan.
// See docs/physical-geography-performance.md for the measurement boundaries.
const SITE_ROOT = path.resolve(import.meta.dirname, '../site');
const wheelThreads = Number(process.env.MAP_WHEEL_THREADS || 0);
const firstChunkDelay = Number(process.env.MAP_FIRST_CHUNK_DELAY_MS || 0);
if (!Number.isSafeInteger(wheelThreads) || wheelThreads < 0 || wheelThreads >= os.availableParallelism())
    throw Error('MAP_WHEEL_THREADS must be non-negative and below the logical CPU count');
if (!Number.isSafeInteger(firstChunkDelay) || firstChunkDelay < 0 || firstChunkDelay > 10000)
    throw Error('MAP_FIRST_CHUNK_DELAY_MS must be an integer between 0 and 10000');
if ((wheelThreads || firstChunkDelay) && (!process.env.MAP_BASELINE_DIR || !process.argv.includes('--motion')))
    throw Error('Wheel stress requires MAP_BASELINE_DIR and --motion');
// --erosion-stages is a separate diagnostic run, never a wall-time comparison.
const erosionStages = process.argv.includes('--erosion-stages');
if (erosionStages && (!process.argv.includes('--motion') || process.env.MAP_BASELINE_DIR))
    throw Error('Use --erosion-stages with --motion and without MAP_BASELINE_DIR');
const erosionProbe = erosionStages ? buildErosionProbe() : null;
const helperWaits = erosionStages || process.argv.includes('--helper-waits');
const resources = process.argv.includes('--resources');
const assets = new Map();
const BROWSERS = [
    process.env.CHROME_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe'
];
const BROWSER = BROWSERS.find((p) => p && fs.existsSync(p));
if (!BROWSER) throw new Error('Set CHROME_PATH to the installed Chromium browser');

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.wasm': 'application/wasm',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.webp': 'image/webp',
    '.woff2': 'font/woff2',
    '.txt': 'text/plain; charset=utf-8'
};

function startStaticServer(root, baseline) {
    return new Promise((resolve, reject) => {
        const server = http.createServer((req, res) => {
            let urlPath;
            try {
                urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
            } catch {
                res.writeHead(400);
                return res.end();
            }
            if (erosionProbe && urlPath === '/engine/app/terrain-analysis.wasm' && req.url.includes('erosionProbe=1')) {
                res.writeHead(200, { 'Content-Type': 'application/wasm', 'Cache-Control': 'no-store' });
                return res.end(erosionProbe);
            }
            if (urlPath === '/engine/entry-init.js') {
                res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
                res.end('/* benchmark top-level bypass */');
                return;
            }
            let filePath = path.join(root, urlPath === '/' ? 'index.html' : urlPath);
            if (!filePath.startsWith(root + path.sep) || filePath.includes(String.fromCharCode(0))) {
                res.writeHead(403);
                res.end('Forbidden');
                return;
            }
            if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
                filePath = path.join(filePath, 'index.html');
            }
            if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
                res.writeHead(404);
                res.end('Not found');
                return;
            }
            const ext = path.extname(filePath).toLowerCase();
            res.writeHead(200, {
                'Content-Type': MIME[ext] || 'application/octet-stream',
                'Cache-Control': 'no-cache'
            });
            // Pin the measured code across runs, even during a concurrent local rebuild.
            if (['.js', '.mjs', '.html', '.css', '.wasm'].includes(ext)) {
                if (baseline?.has(urlPath)) return res.end(baseline.get(urlPath));
                if (!assets.has(filePath)) assets.set(filePath, fs.readFileSync(filePath));
                if (filePath === renderFile) return res.end(measuredRender);
                if (urlPath === '/engine/core/worker.js') return res.end(measuredWorker);
                if (urlPath === '/engine/core/meso-terrain.js' && helperWaits) return res.end(measuredMeso);
                return res.end(assets.get(filePath));
            }
            fs.createReadStream(filePath)
                .on('error', () => res.destroy())
                .pipe(res);
        });
        server.on('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const addr = server.address();
            resolve({ server, port: addr.port });
        });
    });
}

// Insert timers only into the HTTP response of this isolated benchmark.
function measureMeso(source) {
    const wake = source.includes('waiting.wake(ready);') ? 'waiting.wake(ready);' : 'waiting.wake();';
    // Count a wait once from joining an in-flight block to its wake-up,
    // including timeout recovery. Scheduler delay after wake-up is separate.
    for (const [anchor, replacement] of [
        ['p.waiting = { key, owner,', `p.waiting = { start: performance.now(), key, owner,
            trace: { key, id: self.__mapTrace.active?.id, joined: performance.timeOrigin + performance.now() },`],
        [wake, `waits.push(performance.now() - waiting.start);
            waiting.trace.wake = performance.timeOrigin + performance.now();
            waiting.trace.ready = p.ready.has(waiting.key);
            joins.push(waiting.trace);
            self.__mapTrace.woken.set(waiting.owner, waiting.trace);
            ${wake}`],
        // Use a common time origin across worker globals. Timing metadata travels
        // with the existing result only in this instrumented HTTP response.
        ['const steps = buildChunk(cache, data %', 'const began = performance.timeOrigin + performance.now(); const steps = buildChunk(cache, data %'],
        ['port.postMessage(step.value, [', 'port.postMessage({ ...step.value, began, ended: performance.timeOrigin + performance.now() }, ['],
        ['p.busy.add(worker);', 'p.busy.add(worker); const sentAt = performance.timeOrigin + performance.now();'],
        ['p.last.set(worker, key);', `p.last.set(worker, key);
            builds.push({ helper: p.helpers.indexOf(worker), key, sentAt, began: data.began, ended: data.ended,
                received: performance.timeOrigin + performance.now(), blocking: p.waiting?.key === key });`],
        ['function takeParallelStats() {', 'const waits = [], builds = [], joins = []; function takeParallelStats() {'],
        ['const result = { ...stats };', 'const result = { ...stats, completedWaitMs: waits.splice(0), builds: builds.splice(0), joins: joins.splice(0) };']
    ]) {
        if (source.split(anchor).length !== 2) throw Error('Missing meso timing marker: ' + anchor);
        source = source.replace(anchor, replacement);
    }
    return erosionStages ? instrumentHelper(source) : source;
}
const mesoFile = path.join(SITE_ROOT, 'engine/core/meso-terrain.js');
if (helperWaits) assets.set(mesoFile, fs.readFileSync(mesoFile));
const measuredMeso = helperWaits ? measureMeso(assets.get(mesoFile).toString()) : null;
const renderFile = path.join(SITE_ROOT, 'engine/core/render.js');
const source = fs.readFileSync(renderFile, 'utf8');
assets.set(renderFile, Buffer.from(source));
// Keep per-pixel probes out of the normal timing run. Identity of the height
// buffer distinguishes a true surface hit from the same view after eviction.
const derived = process.argv.includes('--derived');
// Separate diagnostic. Revisit the *new* view before zooming further.
const panTopics = process.argv.includes('--pan-topics');
if (panTopics && !process.argv.includes('--motion')) throw Error('--pan-topics requires --motion');
function probeDerived(source) {
    const markers = [
        ['const shadeRow = (py) => {', `const priorFields = (self.__mapTrace.fields ??= new WeakMap());
const keys = priorFields.get(er) || new Set();
const fieldKey = [s, w, hRen, shadeInset, aux.lakes !== false, reliefScale].join('/');
const lightKey = 'light/' + lightRadius;
const rawKey = 'raw/' + fieldKey;
const counts = { slope: 0, snowNormal: 0, normal: 0, light: broadLight ? 2 : 0,
    repeatedLight: broadLight && keys.has(lightKey) ? 2 : 0, standard: !boostFade && !broadLight,
    previous: keys.has(rawKey), snow: !!aux.snow, elev: aux.elev !== false };
if (broadLight) keys.add(lightKey);
if (counts.standard && counts.elev) keys.add(rawKey);
priorFields.set(er, keys);
if (typeof shadeBytes !== 'undefined') {
    counts.hit = !!readShade;
    counts.writes = !!writeShade;
    counts.bytes = shadeBytes + (writeShade?.byteLength || 0);
    counts.writeBytes = writeShade?.byteLength || 0;
    counts.overviewBytes = typeof overviewBytes === 'undefined' ? 0 : overviewBytes;
    counts.previewBytes = firstFrameTerrain?.bytes || 0;
}`],
        ['gradSq = dzdx * dzdx + dzdy * dzdy;', 'counts.slope++;'],
        ['const invNorm = 1 / Math.sqrt(gradSq + 1);', 'counts.snowNormal++;'],
        ['const nl = Math.sqrt((1 - 0.5 * blend)', 'counts.normal++;']
    ];
    for (const [anchor, code] of markers) {
        if (source.split(anchor).length !== 2) throw Error('Missing derived marker: ' + anchor);
        source = source.replace(anchor, code + '\n' + anchor);
    }
    return source;
}
function measureRender(source) {
    let measuredRender = source.replaceAll('\r\n', '\n');
    if (derived) measuredRender = probeDerived(measuredRender);
    const record = `self.__mapTrace.samples.push({
    ${derived ? "counts," : ""}
    hit: !!terrainBand, eligible: !!(cacheableTile || firstFrame || (typeof fullOverview !== "undefined" && fullOverview)),
    x: req.x0, y: req.y0, scale: req.s, width: req.w, height: req.h, pad,
    sampledPixels: terrainBand ? 0 : typeof boundsRen === "undefined" ? w*hRen :
        (boundsRen.right-boundsRen.left)*(boundsRen.bottom-boundsRen.top),
    totalMs: performance.now()-benchStart+prior.total, surfaceMs: benchB-benchA+prior.surface,
    lightFieldMs: benchD-benchC, shadeAndColorMs: benchF-benchE
});`;
    for (const [anchor, code] of [
        ['const elevRenB = edit?.physical', 'const benchStart=performance.now();'],
        ['const er = terrainBand?.er', 'const benchA=performance.now();'],
        [
            'if (firstFrame && !terrainBand',
            `const benchB=performance.now();
const prior=self.__mapTrace.partial.get(req)||{total:0,surface:0};
if (typeof paused!=="undefined" && paused) {
    prior.total+=benchB-benchStart;
    prior.surface+=benchB-benchA;
    self.__mapTrace.partial.set(req,prior);
} else self.__mapTrace.partial.delete(req);`
        ],
        ['const broadLight = lightRadius', 'const benchC=performance.now();'],
        ['const reach = 2 * (lightRadius', 'const benchD=performance.now();'],
        ['const softOn = (topic', 'const benchE=performance.now();'],
        ['\nif (surfaceRen)\n', '\nconst benchF=performance.now();'],
        ['return outRen;', record],
        ['return crop;', record]
    ]) {
        if (measuredRender.split(anchor).length !== 2) throw Error('Expected one render marker: ' + anchor);
        measuredRender = measuredRender.replace(anchor, code + '\n' + anchor);
    }

    // On newer renderers a continuation runs before renderBody is entered again.
    const resume = 'work.partial.resume()';
    if (source.includes('advanceSurfaceRen') && source.split(resume).length !== 2)
        throw Error('Missing surface continuation');
    return measuredRender.replace(resume, 'self.__mapTrace.resume(req, work)');
}
// Benchmark only. Pass initialization through, delay the first requested
// block once, then let the real helper reply after the render worker resumes.
function slowFirstChunk(url, delay) {
    let pending = true;
    return () => {
        const helper = new Worker(url);
        if (pending) {
            pending = false;
            const post = helper.postMessage.bind(helper);
            helper.postMessage = (data, ...args) => {
                if (typeof data !== 'number') return post(data, ...args);
                helper.postMessage = post;
                setTimeout(() => post(data, ...args), delay);
            };
        }
        return helper;
    };
}
function measureWorker(source) {
    if (erosionStages) source = instrumentWorker(source);
    if (helperWaits) {
        // A preview or cancellation can run before the suspended job resumes.
        // Match the actual render by work object, not by the next scheduler turn.
        const render = 'const buf = work ? job.renderer.render(';
        if (source.split(render).length !== 2) throw Error('Missing native tile render');
        source = source.replace(render, `if (work) {
            const trace = self.__mapTrace;
            const now = performance.timeOrigin + performance.now();
            const joined = trace.woken.get(work);
            if (joined) {
                joined.resumed = now;
                joined.resumedId = job.id;
                trace.woken.delete(work);
            }
            trace.active = { id: job.id, at: now, wait: trace.waits.at(-1), boosted: boostedSlice };
            trace.turns.push(trace.active);
        }
        ` + render);
    }
    if (firstChunkDelay) {
        const spawn = '() => new Worker(url)';
        if (source.split(spawn).length !== 2) throw Error('Missing terrain helper factory');
        source = source.replace(spawn, '(' + slowFirstChunk.toString() + ')(url,' + firstChunkDelay + ')');
    }
    const marker = 'function runStrips() {';
    if (source.split(marker).length !== 2) throw Error('Missing Worker scheduler');
    const schedule = 'stripScheduled = true;';
    if (source.split(schedule).length !== 2) throw Error('Missing Worker scheduling point');
    source = source.replace(schedule, schedule + ' self.__mapTrace.scheduledAt=performance.now();');
    const wrapper = `function runStrips() {
        const start = performance.now();
        self.__mapTrace.waits.push(start - self.__mapTrace.scheduledAt);
        try { return benchStrips(); }
        finally {
            self.__mapTrace.tasks.push(performance.now() - start);
            ${helperWaits ? 'if (self.__mapTrace.active) self.__mapTrace.active.end = performance.timeOrigin + performance.now(); self.__mapTrace.active = null;' : ''}
        }
    }
    function benchStrips() {`;
    const trace = helperWaits ? 'self.__mapTrace.turns=[]; self.__mapTrace.woken=new WeakMap();' : '';
    return '(' + traceWorker.toString() + ')();\n' + trace + source.replace(marker, wrapper);
}
const measuredRender = measureRender(source);
const measuredWorker = measureWorker(fs.readFileSync(path.join(SITE_ROOT, 'engine/core/worker.js'), 'utf8'));
function traceWorker() {
    const t = (self.__mapTrace = { samples: [], sent: [], tasks: [], waits: [], partial: new WeakMap() });
    t.resume = (req, work) => {
        const start = performance.now();
        const done = work.partial.resume();
        const elapsed = performance.now() - start;
        const prior = t.partial.get(req);
        prior.total += elapsed;
        prior.surface += elapsed;
        return done;
    };
    const post = self.postMessage.bind(self);
    self.postMessage = (m, ...rest) => {
        if (m.buf && (m.type === 'strip' || m.type === 'frame'))
            t.sent.push([m.id, performance.timeOrigin + performance.now()]);
        return post(m, ...rest);
    };
}
function initPage() {
    let home;
    Object.defineProperty(window, 'Home', {
        configurable: true,
        get: () => home,
        set(v) {
            home = v;
            const init = v.init;
            v.init = function (opts) {
                window.__openWorld = opts.openWorld;
                return init.call(this, opts);
            };
        }
    });
    const post = Worker.prototype.postMessage;
    const watched = new WeakSet();
    Worker.prototype.postMessage = function (m, ...rest) {
        if (m?.type === 'cancelRender') window.__metrics?.cancelledIds?.push(m.id);
        if (m?.type === 'generate') {
            const { seed, W, H, radius } = m.cfg;
            window.__world = { seed, W, H, radius, surfaceSpecies: HumanRules.species(m.cfg).length };
            if (!watched.has(this)) {
                watched.add(this);
                this.addEventListener(
                    'message',
                    ({ data }) => {
                        if (data.type === 'error' && data.requestType === 'generate')
                            window.__generationError = data.stack || data.message;
                        if (window.__metrics && data.buf && (data.type === 'strip' || data.type === 'frame'))
                            window.__metrics.received.push([data.id, performance.timeOrigin + performance.now()]);
                    },
                    true
                );
            }
        }
        return post.call(this, m, ...rest);
    };
}

async function setup() {
    const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));
    async function waitFor(check, timeout, what) {
        const start = performance.now();
        while (!check()) {
            if (window.__generationError) throw Error(window.__generationError);
            if (performance.now() - start > timeout) throw Error('Timed out waiting for ' + what);
            await frame();
        }
    }
    await waitFor(() => window.__openWorld && window.app?.map, 30000, 'Home.init');
    const st = Config.defaults();
    Object.assign(st, {
        seed: 12345,
        res: 1088,
        worldName: 'P0-Bench-12345',
        libs: Home.snapshot(),
        rlibs: RelLib.snapshot(),
        slibs: structuredClone(SpeciesLib.snapshot())
    });
    st.a.radius = '5200';
    for (const lib of st.slibs.libraries) lib.spaces = ['cave'];
    if (
        !window.__openWorld({
            name: st.worldName,
            state: st,
            engineVersion: Config.VERSION,
            rulesVersion: HumanRules.VERSION
        })
    )
        throw Error('openWorld failed');
    const m = app.map;
    const idle = () =>
        app.data &&
        !app.waiting &&
        m.tex &&
        m.texDataKey === m.texKey &&
        !m.waitingOverview &&
        !m.motion &&
        !m.textureRequest &&
        !m.inflight.size &&
        !m.queue.length &&
        !m.tileTimer &&
        !m.tileDrawTimer &&
        !m.raf;
    await waitFor(idle, 180000, 'initial map');
    const world = {
        ...window.__world,
        width: m.vw,
        height: m.vh,
        dpr: m.dpr,
        scale: m.view.s,
        appVersion: Config.APP_VERSION,
        engineVersion: Config.VERSION
    };
    if (
        world.seed !== 12345 ||
        world.W !== 1088 ||
        world.H !== 544 ||
        world.radius !== 5200 ||
        world.surfaceSpecies !== 0 ||
        app.topic() !== 'terrain' ||
        m.vw !== 1024 ||
        m.vh !== 680 ||
        m.dpr !== 1
    )
        throw Error('Unexpected world: ' + JSON.stringify(world));
    const render = app.render;
    app.render = function (req, ...args) {
        const b = window.__metrics;
        if (b) b[req.overview ? 'overviews' : 'tiles']++;
        return render.call(this, req, ...args);
    };
    for (const [obj, key] of [
        [m, 'render'],
        [m, 'renderOverlayPass'],
        [m, 'drawLabels'],
        [CanvasRenderingContext2D.prototype, 'putImageData']
    ]) {
        const fn = obj[key];
        if (typeof fn !== 'function') throw Error('Missing ' + key);
        obj[key] = function (...args) {
            const b = window.__metrics;
            if (!b) return fn.apply(this, args);
            const start = performance.now(),
                result = fn.apply(this, args),
                end = performance.now();
            b.mainMs[key] += end - start;
            if (key === 'render' && b.frameGaps && b.inputMs == null) {
                b.frameGaps.push(end - (b.lastDraw ?? b.start));
                b.lastDraw = end;
            }
            if (key === 'render' && !m.motion && !m.wheelFrame && !m.isDragging) {
                const z = m.cappedTileZoom();
                if (z > 0) {
                    const visible = m.visibleTiles(z, false);
                    const ready = visible.filter((t) => m.tiles.has(m.tileKey(z, t.txm, t.ty))).length;
                    if (ready) b.firstVisibleMs ??= end - b.start;
                    if (ready && ready === visible.length && m.displayZ === z) b.allVisibleMs ??= end - b.start;
                }
            }
            return result;
        };
    }
    const digest = async (canvas) => {
        const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
        const hash = await crypto.subtle.digest('SHA-256', pixels);
        return Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, '0')).join('');
    };
    window.__step = async (topic, zoom, gesture, trace) => {
        const before = m.diskHits,
            b = (window.__metrics = {
                overviews: 0,
                tiles: 0,
                received: [],
                firstVisibleMs: null,
                allVisibleMs: null,
                mainMs: { render: 0, renderOverlayPass: 0, drawLabels: 0, putImageData: 0 },
                start: performance.now()
            });
        if (gesture) {
            b.cancelledIds = [];
            b.frameGaps = [];
            const startX = m.view.x;
            const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
            if (gesture === 'pan') {
                const rect = m.cv.getBoundingClientRect();
                const pointer = (type, x) =>
                    m.cv.dispatchEvent(
                        new PointerEvent(type, {
                            bubbles: true,
                            cancelable: true,
                            pointerType: 'mouse',
                            pointerId: 41,
                            button: 0,
                            buttons: 1,
                            clientX: rect.left + x,
                            clientY: rect.top + 340
                        })
                    );
                pointer('pointerdown', 128);
                for (let i = 1; i <= 32; i++) {
                    await delay(32);
                    pointer('pointermove', 128 + i * 64);
                }
                if (!m.isDragging) throw Error('Drag did not start');
                if (Math.abs(m.view.x - startX - 2048) > 1e-6) throw Error('Unexpected pan distance');
                // End with no velocity-dependent inertia so both versions stop at the same longitude.
                pointer('pointercancel', 2176);
            } else {
                for (let i = 0; i < 10; i++) {
                    if (i) await delay(45);
                    m.cv.dispatchEvent(
                        new WheelEvent('wheel', {
                            deltaY: -Math.log(3.6) / 10 / 0.0025,
                            bubbles: true,
                            cancelable: true
                        })
                    );
                }
            }
            b.inputMs = performance.now() - b.start;
            b.frameGaps.push(b.start + b.inputMs - (b.lastDraw ?? b.start));
            delete b.lastDraw;
            b.firstVisibleMs = b.allVisibleMs = null;
        } else if (zoom) m.zoomAt(m.vw / 2, m.vh / 2, 4, 0);
        else app.setTopic('geo', topic);
        await frame();
        await waitFor(() => idle() && (!gesture || (!m.wheelFrame && !m.isDragging)), 60000, topic);
        const ms = performance.now() - b.start;
        window.__metrics = null;
        if (app.topic() !== topic || (zoom && Math.abs(m.view.s / world.scale - 4) > 1e-6))
            throw Error('Unexpected view: ' + topic);
        const level = m.cappedTileZoom();
        if (gesture) {
            b.view = [m.view.x, m.view.y, m.view.s];
            b.settleMs = ms - b.inputMs;
            b.visible = m.visibleTiles(level, false).length;
            b.tileScale = m.tileGeom(level).g;
            if (Math.abs(m.view.s / world.scale - (gesture === 'pan' ? 4 : 14.4)) > 1e-6)
                throw Error('Unexpected final zoom: ' + b.view);
        }
        if (level && (m.displayZ !== level || b.allVisibleMs === null)) throw Error('Incomplete tiles: ' + topic);
        // Read back after the idle timestamp so hashing is outside each step.
        const canvasHash = await digest(m.cv);
        // Keep the underlying raster separate from dynamic labels and overlay composition.
        const raster = document.createElement('canvas');
        raster.width = m.cv.width;
        raster.height = m.cv.height;
        const ctx = raster.getContext('2d');
        if (level) {
            const span = m.tileGeom(level).span * m.view.s;
            for (const t of m.visibleTiles(level, false)) {
                const { img } = m.tiles.get(m.tileKey(level, t.txm, t.ty));
                const x = m.view.x + t.tx * span,
                    y = m.view.y + t.ty * span;
                ctx.drawImage(img, x, y, span, span);
            }
        } else ctx.drawImage(m.tex, 0, 0, raster.width, raster.height);
        if (trace && gesture) b.lastInputAt = performance.timeOrigin + b.start + b.inputMs;
        delete b.start;
        return {
            ...b,
            topic,
            ms,
            level,
            diskHits: m.diskHits - before,
            canvasHash,
            rasterHash: await digest(raster)
        };
    };
    return world;
}

function median(arr) {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
function p95(arr) {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    const idx = Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1);
    return s[idx];
}

function systemBusyPct(start) {
    const end = os.cpus();
    const delta = (field) => end.reduce((n, cpu, j) => n + cpu.times[field] - start[j].times[field], 0);
    const total = Object.keys(start[0].times).reduce((n, key) => n + delta(key), 0);
    return total > 0 ? 100 * (1 - delta('idle') / total) : null;
}

async function run(port, synchronize) {
    const start = os.cpus();
    const sample = await runBrowser(port, synchronize);
    sample.systemBusyPct = systemBusyPct(start);
    return sample;
}

function motionTimeline(data, stats) {
    const { pixels, parallel } = stats;
    const visible = pixels.filter((pixel) => !pixel.cancelled);
    const first = visible[0];
    const joins = parallel?.joins ?? [];
    const firstJoin = joins.find((join) => join.id === first?.id);
    const build = firstJoin?.ready && parallel.builds.find((b) =>
        b.blocking && b.key === firstJoin.key && b.received >= firstJoin.joined && b.received <= firstJoin.wake
    );
    const relative = (time) => time == null ? null : time - data.lastInputAt;
    // A reclaimed or cancelled job has no matching delivery. Never use a
    // different helper's first reply as a substitute for its dependency.
    return {
        firstId: first?.id,
        firstKey: firstJoin?.key,
        dispatchMs: relative(build?.sentAt),
        beganMs: relative(build?.began),
        endedMs: relative(build?.ended),
        receivedMs: relative(build?.received),
        wakeMs: relative(firstJoin?.wake),
        resumedMs: relative(firstJoin?.resumed),
        firstSentMs: relative(first?.sent),
        firstVisibleMs: data.firstVisibleMs - data.inputMs,
        lastSentMs: relative(visible.at(-1)?.sent),
        lastReceivedMs: relative(visible.at(-1)?.received),
        allVisibleMs: data.allVisibleMs - data.inputMs,
        settleMs: data.settleMs
    };
}

async function runBrowser(port, synchronize) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'terra-map-run-'));
    const proc = spawn(
        BROWSER,
        [
            '--headless=new',
            '--no-first-run',
            '--disable-sync',
            '--disable-extensions',
            '--disable-background-networking',
            '--no-default-browser-check',
            '--remote-debugging-port=0',
            '--user-data-dir=' + dir,
            'about:blank'
        ],
        { windowsHide: true, stdio: 'ignore' }
    );
    let client, browserClient, launchError;
    proc.once('error', (e) => (launchError = e));
    try {
        const active = path.join(dir, 'DevToolsActivePort');
        let page;
        for (let i = 0; i < 150 && !page; i++) {
            await sleep(100);
            if (launchError) throw launchError;
            if (!fs.existsSync(active)) continue;
            const debugPort = Number(fs.readFileSync(active, 'utf8').split('\n')[0]);
            if (!debugPort) continue;
            const targets = await fetch('http://127.0.0.1:' + debugPort + '/json/list').then((r) => r.json());
            page = targets.find((t) => t.type === 'page' && t.url === 'about:blank');
        }
        if (!page) throw Error('No DevTools page');
        if (resources) {
            const [port, endpoint] = fs.readFileSync(active, 'utf8').trim().split(/\r?\n/);
            browserClient = new CDPClient('ws://127.0.0.1:' + port + endpoint);
            await browserClient.connect();
        }
        client = new CDPClient(page.webSocketDebuggerUrl);
        await client.connect();
        const send = client.send.bind(client);
        let worker;
        client.on('Target.attachedToTarget', (p) => {
            if (p.targetInfo.type === 'worker' && p.targetInfo.url.includes('/core/worker.js') && !p.targetInfo.url.includes('mesoHelper=')) worker = p.sessionId;
        });
        const evaluate = async (expression, session) => {
            const { result, exceptionDetails } = await send(
                'Runtime.evaluate',
                { expression, awaitPromise: true, returnByValue: true },
                session
            );
            if (exceptionDetails) throw Error(exceptionDetails.exception?.description || exceptionDetails.text);
            return result.value;
        };
        await send('Page.enable');
        await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
        await send('Emulation.setDeviceMetricsOverride', {
            width: 1024,
            height: 680,
            deviceScaleFactor: 1,
            mobile: false
        });
        await send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + initPage.toString() + ')();' });
        const loaded = new Promise((resolve) => client.on('Page.loadEventFired', resolve));
        if (synchronize) await synchronize('navigate');
        await send('Page.navigate', { url: 'http://127.0.0.1:' + port + '/engine/index.html' });
        await Promise.race([
            loaded,
            sleep(30000, null, { ref: false }).then(() => {
                throw Error('Page load timed out');
            })
        ]);
        const world = await evaluate('(' + setup.toString() + ')()');
        if (!worker) throw Error('Map worker missing');
        const take = () =>
            evaluate(
                '({coast:self.Noise?.takeCoastStats?.(),parallel:self.MesoTerrain?.takeParallelStats?.(),samples:__mapTrace.samples.splice(0),sent:__mapTrace.sent.splice(0),tasks:__mapTrace.tasks.splice(0),waits:__mapTrace.waits.splice(0),turns:__mapTrace.turns?.splice(0)})',
                worker
            );
        await take();
        // Query only the isolated profile. Wait for both profiles to finish
        // the step before sampling, so reading memory cannot stall its peer.
        const usage = [];
        let previousCpu;
        async function sampleUsage(label) {
            if (synchronize) await synchronize('resources/' + label);
            const { processInfo } = await browserClient.send('SystemInfo.getProcessInfo');
            const ids = processInfo.map(p => p.id).filter(id => Number.isSafeInteger(id) && id > 0);
            // Edge can hand off from the launcher to a different browser PID.
            // The endpoint came from this profile's own DevToolsActivePort.
            if (!processInfo.some(p => p.type === 'browser' && ids.includes(p.id)) ||
                !processInfo.some(p => p.type === 'renderer' && ids.includes(p.id)))
                throw Error('Missing browser or renderer in profile process list');
            const cpu = new Map(processInfo.map(p => [p.id, p.cpuTime]));
            const cpuSeconds = previousCpu
                ? processInfo.reduce((total, p) => total + p.cpuTime - (previousCpu.get(p.id) ?? 0), 0)
                : null;
            previousCpu = cpu;
            // Utility processes can exit between the CDP and OS snapshots.
            // Require a live browser and renderer, and record the actual coverage.
            // Collect surviving PIDs first. A process exiting after the CDP call
            // must not determine the exit status of the JSON conversion pipeline.
            const command = '$live = @(Get-Process -Id ' + ids.join(',') +
                ' -ErrorAction SilentlyContinue)\n$live | Select-Object Id,PrivateMemorySize64 | ConvertTo-Json -Compress -AsArray';
            const live = JSON.parse(execFileSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', command],
                { encoding: 'utf8', windowsHide: true }).trim());
            const measured = new Set(live.map(p => p.Id));
            const privateBytes = live.reduce((total, p) => total + p.PrivateMemorySize64, 0);
            if (!(privateBytes > 0) || !['browser', 'renderer'].every(type =>
                processInfo.some(p => p.type === type && measured.has(p.id))))
                throw Error('Incomplete browser memory sample');
            usage.push({ label, processes: ids.length, measured: measured.size, cpuSeconds, privateBytes });
        }
        if (resources) await sampleUsage('setup');
        const steps = [];
        const profiles = {};
        if (profile) await send('Profiler.enable', {}, worker);
        async function step(scenario, topic, gesture) {
            if (synchronize) await synchronize(scenario + '/' + topic);
            const collect = profile && (scenario === 'zoom' || scenario === 'zoomed1' || gesture);
            if (collect) await send('Profiler.start', {}, worker);
            const stepStart = gesture && os.cpus();
            const data = await evaluate(`__step("${topic}",${scenario === 'zoom'},${JSON.stringify(gesture)},${helperWaits})`);
            if (stepStart) data.systemBusyPct = systemBusyPct(stepStart);
            if (collect)
                profiles[scenario + '_' + topic] = summarizeProfile((await send('Profiler.stop', {}, worker)).profile);
            const { samples, sent, tasks, waits, parallel, coast, turns } = await take();
            const stats = {
                parallel,
                coast,
                calls: samples.length,
                tasks: tasks.length,
                schedulerWaitMs: waits.reduce((sum, t) => sum + t, 0),
                taskMs: tasks.reduce((sum, t) => sum + t, 0),
                sampledPixels: samples.reduce((sum, s) => sum + s.sampledPixels, 0),
                taskP95Ms: tasks.length ? p95(tasks) : 0,
                longestTaskMs: Math.max(0, ...tasks),
                hits: samples.filter((s) => s.hit).length,
                eligible: samples.filter((s) => s.eligible).length
            };
            if (erosionStages && scenario === 'wheel') stats.erosion = summarizeErosion(parallel?.builds);
            for (const name of ['totalMs', 'surfaceMs', 'lightFieldMs', 'shadeAndColorMs'])
                stats[name] = samples.reduce((n, s) => n + s[name], 0);
            if (data.tiles && !samples.length) throw Error('Missing Worker samples');
            const deliveryMs = data.received.map(([id, at], i) => {
                if (sent[i]?.[0] !== id) throw Error('Unmatched pixel message');
                return at - sent[i][1];
            });
            if (sent.length !== deliveryMs.length) throw Error('Missing pixel message');
            if (gesture) {
                data.inputGapP95Ms = p95(data.frameGaps);
                // Native tiles have one sample per pixel message. A cancelled job may already have run.
                if (samples.length !== sent.length || data.overviews) throw Error('Unexpected motion samples');
                const cancelled = new Set(data.cancelledIds);
                if (helperWaits) {
                    stats.turns = turns;
                    stats.pixels = sent.map(([id, at], i) => ({
                        id, sent: at, received: data.received[i][1], cancelled: cancelled.has(id)
                    }));
                    if (parallel?.joins?.some(j => j.resumed != null && j.id !== j.resumedId))
                        throw Error('Unexpected terrain resume owner');
                    stats.timeline = motionTimeline(data, stats);
                }
                const discarded = samples.filter((_, i) => cancelled.has(sent[i][0]));
                const intermediate = samples.filter((s) => s.scale !== data.tileScale);
                stats.intermediate = intermediate.length;
                stats.intermediateMs = intermediate.reduce((sum, s) => sum + s.totalMs, 0);
                stats.cancelled = cancelled.size;
                stats.discarded = discarded.length;
                stats.discardedMs = discarded.reduce((sum, s) => sum + s.totalMs, 0);
                stats.skipped = data.tiles - samples.length;
                if (stats.skipped + stats.discarded !== stats.cancelled) throw Error('Unmatched cancellations');
                delete data.cancelledIds;
            }
            delete data.received;
            steps.push({ scenario, ...data, worker: stats, deliveryMs, samples });
            if (resources && (scenario === 'zoom' || scenario === 'zoomed3' && topic === 'terrain' || gesture))
                await sampleUsage(scenario);
            console.error(scenario, topic, Math.round(data.ms) + 'ms', data.tiles + ' tiles');
        }
        for (const level of ['overview', 'zoomed']) {
            if (level === 'zoomed') await step('zoom', 'terrain');
            for (let i = 1; i <= 3; i++)
                for (const topic of ['koppen', 'biome', 'terrain']) await step(level + i, topic);
        }
        if (process.argv.includes('--motion')) {
            await step('pan', 'terrain', 'pan');
            if (panTopics) {
                for (const topic of ['koppen', 'biome', 'terrain']) await step('afterPan', topic);
            }
            await step('wheel', 'terrain', 'wheel');
        }
        const differences = [];
        for (const step of steps) {
            if (step.inputMs != null || step.scenario === 'afterPan') continue;
            const first = steps.find((s) => s.level === step.level && s.topic === step.topic);
            for (const field of ['rasterHash', 'canvasHash']) {
                if (step[field] !== first[field])
                    differences.push({ scenario: step.scenario, topic: step.topic, field });
            }
        }
        return { world, browser: (await send('Browser.getVersion')).product, steps, profiles, differences, usage: resources ? usage : undefined };
    } finally {
        browserClient?.close();
        if (client) {
            await client.send('Browser.close').catch(() => {});
            client.close();
        } else proc.kill();
        await sleep(700);
        try {
            await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
        } catch {
            console.error('Profile still locked:', dir);
        }
    }
}

// Wait for all threads before releasing either browser. The deadline also
// bounds the load if a browser stops responding during the gesture.
function panLoad() {
    const { parentPort } = require('node:worker_threads');
    const end = performance.now() + 14000;
    let value = 1;
    parentPort.postMessage('ready');
    while (performance.now() < end) {
        for (let i = 0; i < 50000; i++) value = Math.sqrt(value + i);
    }
    parentPort.postMessage(value);
}

// A failed browser must release its peer, even if it fails between two steps.
async function pairedRun(current, baseline, baselineFirst, threads) {
    let waiting, failure;
    const load = [];
    let expired = false;
    let wheelExpired = false;
    async function stopLoad() {
        await Promise.all(load.splice(0).map((worker) => worker.terminate()));
    }
    async function synchronize(label) {
        if (failure) throw failure;
        if (!waiting) {
            waiting = { label, ...Promise.withResolvers() };
            return waiting.promise;
        }
        if (waiting.label !== label) throw Error('Different benchmark steps: ' + waiting.label + ' / ' + label);
        if (load.length && (label === 'wheel/terrain' || label === 'afterPan/koppen')) await stopLoad();
        const count = label === 'pan/terrain' ? threads : label === 'wheel/terrain' ? wheelThreads : 0;
        if (count) {
            const ready = [];
            for (let i = 0; i < count; i++) {
                const worker = new Worker('(' + panLoad.toString() + ')()', { eval: true });
                load.push(worker);
                ready.push(
                    new Promise((resolve, reject) => {
                        worker.once('error', reject);
                        worker.once('message', resolve);
                        worker.on('message', (msg) => {
                            if (msg === 'ready') return;
                            if (label === 'wheel/terrain') wheelExpired = true;
                            else expired = true;
                        });
                    })
                );
            }
            await Promise.all(ready);
        }
        waiting.resolve();
        waiting = null;
    }
    const ports = baselineFirst ? [baseline, current] : [current, baseline];
    const results = await Promise.allSettled(
        ports.map(async (port) => {
            try {
                return await run(port, synchronize);
            } catch (error) {
                failure = error;
                waiting?.reject(error);
                throw error;
            }
        })
    );
    await stopLoad();
    if (failure) throw failure;
    return (baselineFirst ? results.reverse() : results).map((r) => ({
        ...r.value,
        panLoadThreads: threads,
        panLoadExpired: expired,
        wheelLoadThreads: wheelThreads,
        wheelLoadExpired: wheelExpired,
        firstChunkDelayMs: firstChunkDelay
    }));
}

const profile = process.argv.includes('--profile');
const runs = Number(process.env.RUNS || 1);
if (!Number.isSafeInteger(runs) || runs < 1) throw Error('RUNS must be a positive integer');
const snapshot = process.env.MAP_BASELINE_DIR;
const panThreads = (process.env.MAP_PAN_THREADS || '0').split(',').map(Number);
if (panThreads.some((n) => !Number.isSafeInteger(n) || n < 0 || n >= os.availableParallelism()))
    throw Error('MAP_PAN_THREADS must be non-negative and below the logical CPU count');
if (panThreads.length !== 1 && panThreads.length !== runs)
    throw Error('Specify one MAP_PAN_THREADS count or one per run');
if (panThreads.some(Boolean) && (!snapshot || !process.argv.includes('--motion')))
    throw Error('MAP_PAN_THREADS requires MAP_BASELINE_DIR and --motion');
const baseline = new Map();
const comparison = [];
if (snapshot) {
    const optional = ['core/render.js', 'core/worker.js', 'core/noise.js', 'core/noise-core.js'];
    const extras = optional.filter((file) => fs.existsSync(path.join(snapshot, path.basename(file))));
    for (const file of ['app/map.js', 'core/meso-terrain.js', 'app/terrain-analysis.wasm', ...extras]) {
        const current = path.join(SITE_ROOT, 'engine', file);
        const old = fs.readFileSync(path.join(snapshot, path.basename(file)));
        const data = fs.readFileSync(current);
        assets.set(current, data);
        const payload =
            file === 'core/render.js'
                ? measureRender(old.toString())
                : file === 'core/worker.js'
                  ? measureWorker(old.toString())
                  : old;
        baseline.set('/engine/' + file, file === 'core/meso-terrain.js' && helperWaits ? measureMeso(old.toString()) : payload);
        const hash = (b) => createHash('sha256').update(b).digest('hex');
        comparison.push({ file, baseline: hash(old), current: hash(data) });
    }
}
const { server, port } = await startStaticServer(SITE_ROOT);
let control;
try {
    if (snapshot) control = await startStaticServer(SITE_ROOT, baseline);
    const report = {
        erosionProbeHash: erosionProbe ? createHash('sha256').update(erosionProbe).digest('hex') : undefined,
        derived,
        panTopics,
        date: new Date(),
        commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
        profile,
        cpu: os.cpus()[0].model.trim(),
        ramGiB: Math.round(os.totalmem() / 2 ** 30),
        os: os.version(),
        arch: os.arch(),
        renderHash: createHash('sha256').update(source).digest('hex'),
        runs: []
    };
    if (control) Object.assign(report, { comparison, baselineRuns: [] });
    for (let i = 0; i < runs; i++) {
        if (control) {
            const [sample, reference] = await pairedRun(
                port,
                control.port,
                i % 2 === 0,
                panThreads[i] ?? panThreads[0]
            );
            report.runs.push(sample);
            report.baselineRuns.push(reference);
        } else report.runs.push(await run(port));
    }
    const digest = createHash('sha256');
    for (const file of [...assets.keys()].sort())
        digest.update(path.relative(SITE_ROOT, file)).update(assets.get(file));
    report.assetsHash = digest.digest('hex');
    report.summary = {};
    for (const scenario of new Set(report.runs[0].steps.map((s) => s.scenario))) {
        const groups = report.runs.map((r) => r.steps.filter((s) => s.scenario === scenario));
        const values = groups.map((steps) => steps.reduce((a, s) => a + s.ms, 0));
        report.summary[scenario] = { medianMs: median(values), p95Ms: p95(values), n: values.length };
        if (groups[0][0].inputMs != null) {
            for (const key of ['settleMs', 'inputGapP95Ms', 'discardedMs']) {
                const times = groups.map(([s]) => s[key] ?? s.worker[key]);
                report.summary[scenario + '.' + key] = { medianMs: median(times), p95Ms: p95(times), n: times.length };
            }
        }
    }
    const zooms = report.runs.map((r) => r.steps.find((s) => s.scenario === 'zoom'));
    for (const key of ['firstVisibleMs', 'allVisibleMs', 'surfaceMs', 'shadeAndColorMs']) {
        const times = zooms.map((s) => s[key] ?? s.worker[key]).filter(Number.isFinite);
        if (times.length)
            report.summary['zoom.' + key] = { medianMs: median(times), p95Ms: p95(times), n: times.length };
    }
    console.log(JSON.stringify(report, (_, v) => (typeof v === 'number' ? Number(v.toFixed(4)) : v), 2));
} finally {
    control?.server.close();
    server.close();
}
