const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function loadMapModule(overrides = {}) {
    const G = {
        Noise: {},
        MapIcons: {},
        Render: { analyticalTopics: new Set(['tann', 'pann', 'koppen', 'biome', 'snow', 'frost']) },
        AtlasViewport: { android: false },
        matchMedia: () => ({ matches: false }),
        performance: { now: () => 1000 },
        ...overrides
    };
    const ctx = {
        window: G,
        self: G,
        matchMedia: G.matchMedia,
        performance: G.performance,
        document: G.document,
        setTimeout: G.setTimeout || setTimeout,
        clearTimeout: G.clearTimeout || clearTimeout
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../site/engine/app/map.js'), 'utf8'), ctx);
    return G;
}

function makeMockIndexedDB(initialEntries = []) {
    const records = new Map(initialEntries);
    let readwriteTxCount = 0;
    const db = {
        close() {},
        transaction(_storeName, mode = 'readonly') {
            if (mode === 'readwrite') readwriteTxCount++;
            const tx = {
                onabort: null,
                oncomplete: null,
                objectStore() {
                    return {
                        getAllKeys() {
                            const req = { result: Array.from(records.keys()), onerror: null, onsuccess: null };
                            queueMicrotask(() => req.onsuccess?.());
                            return req;
                        },
                        get(key) {
                            const req = { result: records.get(key), onerror: null, onsuccess: null };
                            queueMicrotask(() => req.onsuccess?.());
                            return req;
                        },
                        put(val, key) {
                            records.set(key, val);
                        },
                        delete(key) {
                            records.delete(key);
                        },
                        count() {
                            const req = { result: records.size, onerror: null, onsuccess: null };
                            queueMicrotask(() => {
                                req.result = records.size;
                                req.onsuccess?.();
                            });
                            return req;
                        },
                        index() {
                            return {
                                openKeyCursor() {
                                    const sorted = Array.from(records.entries())
                                        .sort((a, b) => a[1].written - b[1].written)
                                        .map(([k]) => k);
                                    let idx = 0;
                                    const req = { result: null, onsuccess: null };
                                    const step = () => {
                                        if (idx >= sorted.length) {
                                            req.result = null;
                                            req.onsuccess?.();
                                            return;
                                        }
                                        req.result = {
                                            primaryKey: sorted[idx++],
                                            continue() {
                                                step();
                                            }
                                        };
                                        req.onsuccess?.();
                                    };
                                    queueMicrotask(step);
                                    return req;
                                }
                            };
                        }
                    };
                }
            };
            if (mode === 'readwrite') {
                queueMicrotask(() => queueMicrotask(() => queueMicrotask(() => tx.oncomplete?.())));
            }
            return tx;
        }
    };
    const indexedDB = {
        open() {
            const req = { result: db, onupgradeneeded: null, onerror: null, onblocked: null, onsuccess: null };
            queueMicrotask(() => req.onsuccess?.());
            return req;
        }
    };
    return {
        indexedDB,
        records,
        getReadwriteTxCount: () => readwriteTxCount
    };
}

test('TileStore batches debounced writes into one readwrite tx, serves pending reads immediately, and caps desktop at 1024', async () => {
    const byteLength = 256 * 256 * 4;
    const initial = [];
    for (let i = 0; i < 1022; i++) {
        initial.push(['old-' + i, { written: i + 1, pixels: new Uint8ClampedArray(byteLength) }]);
    }
    const mock = makeMockIndexedDB(initial);
    const timers = new Map();
    let nextTimerId = 1;
    const fakeSetTimeout = (fn, ms) => {
        const id = nextTimerId++;
        timers.set(id, { fn, ms });
        return id;
    };
    const fakeClearTimeout = (id) => {
        timers.delete(id);
    };
    const G = {
        AtlasViewport: { android: false },
        indexedDB: mock.indexedDB,
        crypto: {
            subtle: {
                async digest() {
                    return new Uint8Array([1, 2, 3, 4]).buffer;
                }
            }
        }
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../site/engine/app/tile-store.js'), 'utf8'), {
        window: G,
        TextEncoder,
        Uint8Array,
        Uint8ClampedArray,
        setTimeout: fakeSetTimeout,
        clearTimeout: fakeClearTimeout
    });

    const store = await G.TileStore.forWorld('world-1', 2048, 1024);
    assert.ok(store);

    const b1 = new Uint8ClampedArray(byteLength);
    b1[0] = 11;
    const b2 = new Uint8ClampedArray(byteLength);
    b2[0] = 22;
    const b3 = new Uint8ClampedArray(byteLength);
    b3[0] = 33;
    const b4 = new Uint8ClampedArray(byteLength);
    b4[0] = 44;
    const b5 = new Uint8ClampedArray(byteLength);
    b5[0] = 55;

    store.write('k1', b1);
    store.write('k2', b2);
    store.write('k3', b3);
    store.write('k4', b4);
    store.write('k5', b5);

    // Debounced: zero readwrite transactions before 200ms timer fires
    assert.equal(mock.getReadwriteTxCount(), 0);
    assert.equal(timers.size, 1);
    const [timerEntry] = Array.from(timers.values());
    assert.equal(timerEntry.ms, 200);

    // Immediate in-memory visibility before flush
    assert.equal(store.has('k2'), true);
    const memRead = await store.read('k2');
    assert.equal(memRead, b2);

    // Flush the debounced batch
    timers.clear();
    timerEntry.fn();
    await new Promise((r) => setTimeout(r, 10));

    // All 5 writes committed in a single readwrite transaction
    assert.equal(mock.getReadwriteTxCount(), 1);
    // 1022 + 5 = 1027 -> evicted oldest 3 to desktop maxTiles = 1024
    assert.equal(mock.records.size, 1024);
    assert.equal(mock.records.has('old-0'), false);
    assert.equal(mock.records.has('old-1'), false);
    assert.equal(mock.records.has('old-2'), false);
    assert.equal(mock.records.has('old-3'), true);
    assert.equal(mock.records.has('k5'), true);
    assert.equal(store.has('old-0'), false);
    assert.equal((await store.read('k5'))[0], 55);
});

test('worker runStrips completes standard 256x256 tiles in a single pass without round-robin interleaving', () => {
    const raw = fs.readFileSync(path.join(__dirname, '../site/engine/core/worker.js'), 'utf8');
    const patched = raw.replace(/\}\)\(\);\s*$/, 'GWor.__testStrips = { STRIP_JOBS, runStrips }; })();');
    const scheduled = [];
    const G = {
        Creation: { natureConfigKey() {} },
        Noise: { setCoastVersion() {} },
        Render: {}
    };
    vm.runInNewContext(patched, {
        self: G,
        window: G,
        globalThis: G,
        setTimeout: (fn) => {
            scheduled.push(fn);
            return scheduled.length;
        },
        clearTimeout() {},
        Uint8ClampedArray,
        Float32Array,
        Float64Array,
        Int32Array,
        Uint32Array,
        Uint16Array,
        Uint8Array,
        Map,
        Set,
        WeakMap
    });

    const { STRIP_JOBS, runStrips } = G.__testStrips;
    const events = [];
    const makeJob = (id) => ({
        id,
        req: { w: 256, h: 256, x0: 0, y0: 0, s: 0.25, pad: 1, strips: 1, nativeBands: true },
        renderer: {
            render(req) {
                events.push(['render', id, req.w, req.h]);
                return new Uint8ClampedArray(req.w * req.h * 4);
            }
        },
        post(msg) {
            events.push([msg.type, id, msg.y ?? null, msg.h ?? null]);
        },
        previewed: true,
        row: 0
    });

    STRIP_JOBS.set(1, makeJob(1));
    STRIP_JOBS.set(2, makeJob(2));

    // First runStrips call completes tile 1 fully before tile 2 begins
    runStrips();
    assert.deepEqual(events, [
        ['render', 1, 256, 256],
        ['strip', 1, 0, 256],
        ['stripEnd', 1, null, null]
    ]);
    assert.equal(STRIP_JOBS.has(1), false);
    assert.equal(STRIP_JOBS.has(2), true);
    assert.equal(scheduled.length, 1);

    // Second scheduled tick completes tile 2 fully
    scheduled.shift()();
    assert.deepEqual(events, [
        ['render', 1, 256, 256],
        ['strip', 1, 0, 256],
        ['stripEnd', 1, null, null],
        ['render', 2, 256, 256],
        ['strip', 2, 0, 256],
        ['stripEnd', 2, null, null]
    ]);
    assert.equal(STRIP_JOBS.size, 0);
});

test('waitingOverview blocks overview-zoom tile dispatch but does not block zoomed-in topic switch', () => {
    const G = loadMapModule();
    const map = Object.create(G.MapView.prototype);
    const requests = [];
    Object.assign(map, {
        d: {},
        W: 1088,
        H: 544,
        vw: 1024,
        vh: 680,
        dpr: 1,
        detail: {},
        view: { x: 0, y: 0, s: 1 },
        tex: { width: 1088, height: 544 },
        texKey: 'terrain',
        texDataKey: 'terrain',
        overviewReusable: true,
        overviewPreviews: new Map(),
        fullOverviewWidth: 1088,
        rasterKey: () => 'koppen',
        rasterTopic: () => 'koppen',
        overviewLayout: () => ({ base: 1088, first: { w: 512, h: 256, x0: 0, y0: 0, s: 1088 / 512 } }),
        draw() {},
        pump() {},
        app: {
            auxObj: () => ({}),
            render(opts) {
                requests.push(opts);
                return { renderId: requests.length, then() {} };
            },
            cancelRender() {}
        }
    });

    // At overview zoom (s=1 -> 1088 <= 1088 * 1.04), waitingOverview keeps firstFrame and blocks updateTiles
    map.refreshRaster();
    assert.equal(map.waitingOverview, true);
    assert.ok(requests.at(-1).firstFrame);
    assert.equal(map.queue.length, 0);

    // Switch back to terrain and zoom in (s=4 -> 4352 > 1088 * 1.04)
    map.texKey = 'terrain';
    map.texDataKey = 'terrain';
    map.waitingOverview = false;
    map.view.s = 4;

    map.refreshRaster();
    // Zoomed-in topic switch skips redundant 768x384 firstFrame and immediately dispatches visible tiles
    assert.equal(requests.at(-1).firstFrame, null);
    assert.ok(map.queue.length > 0);
});

test('overlayCacheCanvas decouples raster tile arrivals from vector and label redraws', () => {
    const makeCtx = () => ({
        setTransform() {},
        clearRect() {},
        fillRect() {},
        drawImage() {},
        save() {},
        restore() {},
        beginPath() {},
        rect() {},
        clip() {},
        stroke() {},
        fill() {},
        setLineDash() {}
    });
    const makeCanvas = () => ({
        width: 800,
        height: 600,
        getContext: () => makeCtx()
    });
    const G = loadMapModule({
        document: { createElement: () => makeCanvas() }
    });
    const map = Object.create(G.MapView.prototype);
    let labelDraws = 0;
    let toolDraws = 0;
    const cv = makeCanvas();
    Object.assign(map, {
        cv,
        ctx: cv.getContext('2d'),
        d: { W: 1088, H: 544, works: [], cities: [], zones: {} },
        paths: { cont: { sea: {} }, smallLakes: [], borders: {}, roads: {} },
        W: 1088,
        H: 544,
        vw: 800,
        vh: 600,
        dpr: 1,
        gen: 1,
        selCity: -1,
        view: { x: 0, y: 0, s: 2 },
        detail: { active: false, regionFade: false },
        texKey: 'terrain',
        texDataKey: 'terrain',
        tex: { width: 1088, height: 544 },
        waitingOverview: false,
        baseRevision: 1,
        zoomRel: () => 2,
        minScale: () => 0.5,
        copies: () => [0],
        lineCopies: () => [0],
        backdrop: () => null,
        drawTiles() {},
        draftGeography: () => null,
        drawGraticule() {},
        drawPolar() {},
        drawSymbols() {},
        drawDecor() {},
        scheduleTiles() {},
        drawLabels() {
            labelDraws++;
        },
        app: {
            tab: 'geo',
            topic: () => 'tann',
            season: 0,
            aux: { style: 'default', coast: false, lakes: false, rivers: false, borders: false, roads: false },
            drawTools() {
                toolDraws++;
            },
            onViewChange() {}
        }
    });

    // First render populates overlayCacheCanvas and draws labels once
    map.render();
    assert.equal(labelDraws, 1);
    assert.equal(toolDraws, 1);

    // Tile arrival increments baseRevision only -> raster redraws, overlayCacheCanvas hits, drawLabels skipped
    map.baseRevision++;
    map.render();
    assert.equal(labelDraws, 1);
    assert.equal(toolDraws, 2);

    // Switching to another analytical topic with identical overlay layer also reuses overlayCacheCanvas
    map.app.topic = () => 'pann';
    map.baseRevision++;
    map.render();
    assert.equal(labelDraws, 1);
    assert.equal(toolDraws, 3);

    // Changing selected city or view invalidates overlayCacheCanvas and recomputes labels
    map.selCity = 42;
    map.baseRevision++;
    map.render();
    assert.equal(labelDraws, 2);
    assert.equal(toolDraws, 4);
});

test('pure pan reuses shifted overlayCacheCanvas without redrawing labels, while zoom skips useless offscreen writes', () => {
    const drawImageCalls = [];
    const makeCtx = (tag) => ({
        setTransform() {},
        clearRect() {},
        fillRect() {},
        drawImage(...args) {
            drawImageCalls.push({ tag, args });
        },
        save() {},
        restore() {},
        beginPath() {},
        rect() {},
        clip() {},
        stroke() {},
        fill() {},
        setLineDash() {}
    });
    let createdCanvases = 0;
    const makeCanvas = (tag) => ({
        tag,
        width: 800,
        height: 600,
        getContext: () => makeCtx(tag)
    });
    const G = loadMapModule({
        document: {
            createElement: () => makeCanvas('offscreen-' + ++createdCanvases)
        }
    });
    const map = Object.create(G.MapView.prototype);
    let labelDraws = 0;
    const cv = makeCanvas('main');
    Object.assign(map, {
        cv,
        ctx: cv.getContext('2d'),
        d: { W: 1088, H: 544, works: [], cities: [], zones: {} },
        paths: { cont: { sea: {} }, smallLakes: [], borders: {}, roads: {} },
        W: 1088,
        H: 544,
        vw: 800,
        vh: 600,
        dpr: 1,
        gen: 1,
        selCity: -1,
        view: { x: 0, y: 0, s: 2 },
        detail: { active: false, regionFade: false },
        texKey: 'terrain',
        texDataKey: 'terrain',
        tex: { width: 1088, height: 544 },
        waitingOverview: false,
        baseRevision: 1,
        zoomRel: () => 2,
        minScale: () => 0.5,
        copies: () => [0],
        lineCopies: () => [0],
        backdrop: () => null,
        drawTiles() {},
        draftGeography: () => null,
        drawGraticule() {},
        drawPolar() {},
        drawSymbols() {},
        drawDecor() {},
        scheduleTiles() {},
        drawLabels() {
            labelDraws++;
        },
        app: {
            tab: 'geo',
            topic: () => 'tann',
            season: 0,
            aux: { style: 'default', coast: false, lakes: false, rivers: false, borders: false, roads: false },
            drawTools() {},
            onViewChange() {}
        }
    });

    // Static initial frame populates overlayCacheCanvas
    map.render();
    assert.equal(labelDraws, 1);
    assert.deepEqual({ ...map.overlayCacheView }, { x: 0, y: 0, s: 2 });

    // Pure pan within 0.45 viewport reuses overlayCacheCanvas with (dx, dy) offset and skips drawLabels
    drawImageCalls.length = 0;
    map.view.x = -80;
    map.view.y = 40;
    map.baseRevision++;
    map.render();
    assert.equal(labelDraws, 1);
    const panBlit = drawImageCalls.find((c) => c.tag === 'main' && c.args[0] === map.overlayCacheCanvas);
    assert.ok(panBlit);
    assert.equal(panBlit.args[1], -80);
    assert.equal(panBlit.args[2], 40);

    // Settled frame (same viewKey -> moving=false) refreshes full overlay at new coordinates
    map.baseRevision++;
    map.render();
    assert.equal(labelDraws, 2);
    assert.deepEqual({ ...map.overlayCacheView }, { x: -80, y: 40, s: 2 });

    // Zoom motion frame (s changes while moving) draws directly to main canvas and avoids writing throwaway cache
    map.view.s = 2.5;
    map.baseRevision++;
    map.render();
    assert.equal(labelDraws, 3);
    assert.equal(map.overlayCacheView, null);
    clearTimeout(map.settleTimer);
});

test('path labels place fixed world-space repeats along long rivers without screen-grid collision drift', () => {
    const drawn = [];
    const ctx = {
        font: '',
        textAlign: '',
        textBaseline: '',
        lineJoin: '',
        lineWidth: 0,
        strokeStyle: '',
        fillStyle: '',
        setTransform() {},
        measureText(str) {
            return { width: [...str].length * 10 };
        },
        save() {},
        restore() {},
        translate(x, y) {
            this._tx = x;
            this._ty = y;
        },
        rotate() {},
        strokeText() {},
        fillText(ch) {
            drawn.push({ ch, x: this._tx, y: this._ty });
        }
    };
    const G = loadMapModule();
    const map = Object.create(G.MapView.prototype);
    // Straight horizontal river spanning x=0..600 in world grid coords
    const pts = [];
    for (let x = 0; x <= 600; x += 20) {
        pts.push(x, 120, 0, 0, 0, 0, 0);
    }
    Object.assign(map, {
        ctx,
        W: 1088,
        H: 544,
        vw: 800,
        vh: 600,
        dpr: 1,
        view: { x: 0, y: 0, s: 2 },
        detail: { active: false, regionFade: false },
        draftGeography: () => null,
        d: {
            cfg: { radius: 6371 },
            plates: [],
            countries: [],
            provinces: [],
            tribes: [],
            jimis: [],
            labels: [],
            cities: [],
            forts: [],
            wonders: [],
            naturals: [],
            works: [],
            heritage: [],
            rivers: {
                offs: [0, 31],
                pts,
                stems: [{ r: [0] }]
            },
            riverNames: [{ stem: 0, name: '长河', tier: 0, x: 300, y: 120 }]
        },
        app: {
            tab: 'geo',
            topic: () => 'terrain',
            aux: { names: true, rivers: true, style: 'default' }
        }
    });

    // At s=2, river screen length is 1200px -> multiple fixed world-space repeats appear
    map.drawLabels([0], 2, 1);
    const firstPassXs = drawn.filter((d) => d.ch === '长').map((d) => d.x);
    assert.ok(firstPassXs.length >= 2, 'long river should place multiple repeated labels along world length');

    // Pan horizontally by -100px: surviving anchors shift by exact -100px (locked to world coords, zero drift)
    drawn.length = 0;
    map.view.x = -100;
    map.drawLabels([0], 2, 1);
    const secondPassXs = drawn.filter((d) => d.ch === '长').map((d) => d.x);
    assert.ok(secondPassXs.length >= 2);
    for (const x1 of firstPassXs) {
        const expected = x1 - 100;
        if (expected > 40 && expected < 760) {
            assert.ok(
                secondPassXs.some((x2) => Math.abs(x2 - expected) < 0.01),
                `expected world-locked anchor at ${expected}, got ${secondPassXs.join(', ')}`
            );
        }
    }
});
