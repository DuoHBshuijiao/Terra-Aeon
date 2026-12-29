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
        requestAnimationFrame: G.requestAnimationFrame,
        document: G.document,
        ImageData: G.ImageData,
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

function loadMapWorker(overrides = {}) {
    const raw = fs.readFileSync(path.join(__dirname, '../site/engine/core/worker.js'), 'utf8');
    const patched = raw.replace(/\}\)\(\);\s*$/, 'GWor.__testMap = { STRIP_JOBS, runStrips, scheduleStrips, handle, populationDensityScale, mesoQueueWor }; })();');
    const scheduled = [];
    const G = {
        Creation: { natureConfigKey() {} },
        Noise: { setCoastVersion() {} },
        Render: {},
        ...overrides
    };
    vm.runInNewContext(patched, {
        self: G,
        window: G,
        globalThis: G,
        performance: G.performance ?? performance,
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

    return { ...G.__testMap, scheduled };
}

test('worker clamps queued overview budgets and pauses speculative helpers until memory recovers', () => {
    const stopped = [];
    const { STRIP_JOBS, handle, mesoQueueWor } = loadMapWorker({
        MesoTerrain: { stopParallel: () => stopped.push('meso') },
        Noise: { stopCoastTiles: () => stopped.push('coast') }
    });
    const req = { overview: true, terrainBudget: 40 * 1024 * 1024 };
    const replies = [];
    const work = {};
    STRIP_JOBS.set(1, { work, req: { nativeBands: true, topic: 'terrain', w: 256, h: 256, s: 0.25 } });
    STRIP_JOBS.set(7, { req });
    assert.equal(mesoQueueWor(work).length, 1);
    const send = limitBytes => handle({ type: 'mapCacheBudget', limitBytes, id: 12 }, reply => replies.push(reply));
    send(-1);
    assert.equal(replies.at(-1).type, 'error');
    assert.equal(req.terrainBudget, 40 * 1024 * 1024);
    send(128 * 1024 * 1024);
    assert.equal(replies.at(-1).type, 'mapCacheBudget');
    assert.equal(replies.at(-1).id, 12);
    assert.equal(STRIP_JOBS.get(7).req, req);
    assert.equal(req.terrainBudget, Math.floor((128 * 1024 * 1024) / 12));
    assert.deepEqual(stopped, ['meso', 'coast']);
    assert.equal(mesoQueueWor(work).length, 0);
    send(2048 * 1024 * 1024);
    assert.equal(mesoQueueWor(work).length, 1);
});

test('map generation accepts explicit row areas for worlds without surface population or history', () => {
    const { populationDensityScale } = loadMapWorker();
    const cv = {
        W: 8, H: 4, popDensity: new Float32Array(32), land: new Uint8Array(32).fill(1),
        ice: new Uint8Array(32), stats: {}
    };
    const area = [1, 2, 2, 1];
    populationDensityScale(cv, new Set(), area);
    assert.equal(cv.stats.populationDensityMean, 0);
    assert.ok(cv.populationDensitySmoothed.every(v => v === 0));
    cv.hist = { histV: 7, area };
    cv.popDensity[0] = 2;
    cv.popDensity[8] = 5;
    populationDensityScale(cv);
    assert.equal(cv.stats.populationDensityMean, 4);
    assert.deepEqual(cv.populationDensitySmoothed, cv.popDensity);
});

test('paused terrain stays at the queue head and cancellation drops it before any pixels are posted', () => {
    const { STRIP_JOBS, runStrips, scheduled, handle } = loadMapWorker();
    const events = [];
    for (const id of [1, 2]) {
        let first;
        STRIP_JOBS.set(id, {
            id,
            req: { nativeBands: true, topic: 'terrain', w: 256, h: 256, s: 0.25 },
            renderer: {
                render(req, edit, work) {
                    events.push(id);
                    assert.ok(Number.isFinite(work.deadline));
                    if (!first) {
                        first = work;
                        return null;
                    }
                    assert.equal(first, work);
                    return new Uint8ClampedArray(req.w * req.h * 4);
                }
            },
            post: (m) => events.push(m.type)
        });
    }
    runStrips();
    assert.deepEqual([...STRIP_JOBS.keys()], [1, 2]);
    handle({ type: 'cancelRender', id: 1 }, (m) => events.push(m.type));
    scheduled.shift()();
    assert.deepEqual(events, [1, 2]);
    scheduled.shift()();
    assert.deepEqual(events, [1, 2, 2, 'strip', 'stripEnd']);
    assert.equal(STRIP_JOBS.size, 0);
    assert.equal(scheduled.length, 0);
});

test('a sleeping terrain head ignores submissions but still yields to the overview preview', () => {
    const work = { deadline: 0 };
    let waiting = true;
    const offered = [];
    const { STRIP_JOBS, scheduled, scheduleStrips } = loadMapWorker({
        MesoTerrain: {
            waitingForChunk: (owner) => waiting && owner === work,
            offerRegions: (owner) => offered.push(owner)
        }
    });
    const events = [];
    const renderer = { render: () => new Uint8ClampedArray(4) };
    const post = (msg) => events.push(msg.type);
    const req = { w: 1, h: 1, x0: 0, y0: 0, s: 0.06, nativeBands: true, topic: 'terrain' };
    STRIP_JOBS.set(1, { id: 1, req, work, renderer, post, previewed: true });
    scheduleStrips();
    assert.equal(scheduled.length, 0);
    STRIP_JOBS.set(3, { id: 3, req, renderer, post, previewed: true });
    scheduleStrips();
    assert.deepEqual(offered, [work]);
    assert.equal(scheduled.length, 0);
    STRIP_JOBS.delete(3);
    const preview = { ...req, overview: true, nativeBands: false, firstFrame: { ...req, s: 1 } };
    STRIP_JOBS.set(2, { id: 2, req: preview, renderer, post, row: 0 });
    scheduleStrips();
    scheduled.shift()();
    assert.deepEqual(events, ['frame']);
    assert.equal(scheduled.length, 0);
    waiting = false;
    scheduleStrips();
    scheduleStrips();
    assert.equal(scheduled.length, 1);
    scheduled.shift()();
    assert.deepEqual(events, ['frame', 'strip', 'stripEnd']);
});

test('a priority terrain continuation leaves a normal turn for cancellation', async () => {
    let yields = 0, renders = 0;
    const { STRIP_JOBS, scheduled, runStrips, handle } = loadMapWorker({
        scheduler: { yield() { yields++; return Promise.resolve(); } }
    });
    STRIP_JOBS.set(1, {
        id: 1,
        req: { w: 32, h: 32, s: 0.06, nativeBands: true, topic: 'terrain' },
        renderer: { render() { renders++; return null; } },
        post() { assert.fail('cancelled surface must not be posted'); }
    });
    runStrips();
    await Promise.resolve();
    assert.deepEqual([renders, yields, scheduled.length], [2, 1, 1]);
    handle({ type: 'cancelRender', id: 1 }, () => {});
    scheduled.shift()();
    assert.deepEqual([renders, yields, scheduled.length], [2, 1, 0]);
});

test('a pending coast result gets a normal message turn and only shortens the first slice', async () => {
    for (const arrives of [true, false]) {
        const req = { w: 256, h: 256, s: 0.06, nativeBands: true, topic: 'terrain' };
        let state = 'pending';
        const { STRIP_JOBS, scheduled, runStrips } = loadMapWorker({
            performance: { now: () => 100 },
            Noise: { coastTileState: r => r === req ? state : undefined },
            scheduler: { yield: () => Promise.resolve() }
        });
        const budgets = [], events = [];
        const renderer = {
            render(r, edit, work) {
                budgets.push(work.deadline - 100);
                work.partial = { next: budgets.length };
                return budgets.length < 3 ? null : new Uint8ClampedArray(4);
            }
        };
        STRIP_JOBS.set(1, { id: 1, req, renderer, post: m => events.push(m.type) });
        runStrips();
        await Promise.resolve();
        assert.deepEqual(budgets, [8]);
        assert.equal(scheduled.length, 1);
        if (arrives) state = 'ready';
        scheduled.shift()();
        await Promise.resolve();
        if (!arrives) scheduled.shift()();
        assert.deepEqual(budgets, [8, 20, 20]);
        assert.deepEqual(events, ['strip', 'stripEnd']);
        assert.equal(scheduled.length, 0);
    }
});

test('only a prepared successor at the same scale can use one short priority turn', async () => {
    for (const [state, scale, cost, count] of [
        ['ready', 0.06, 47, 2],
        ['ready', 0.06, 48, 1],
        ['ready', 0.12, 12, 1],
        ['pending', 0.06, 12, 1],
        [undefined, 0.06, 12, 1]
    ]) {
        let time = 0;
        const { STRIP_JOBS, scheduled, runStrips, handle } = loadMapWorker({
            performance: { now: () => time },
            Noise: { coastTileState: () => state },
            scheduler: { yield: () => Promise.resolve() }
        });
        const jobs = [];
        const renderer = {
            render(r) {
                jobs.push(r.id);
                time += cost;
                return new Uint8ClampedArray(4);
            }
        };
        for (let id = 1; id <= 3; id++) {
            const req = { id, w: 256, h: 256, s: id === 1 ? 0.06 : scale, nativeBands: true, topic: 'terrain' };
            STRIP_JOBS.set(id, { id, req, renderer, post() {} });
        }
        runStrips();
        await Promise.resolve();
        await Promise.resolve();
        assert.deepEqual(jobs, count === 2 ? [1, 2] : [1]);
        assert.equal(scheduled.length, 1);
        handle({ type: 'cancelRender', id: 3 }, () => {});
        scheduled.shift()();
        assert.deepEqual(jobs, [1, 2]);
    }
});

test('worker runStrips completes standard 256x256 tiles in a single pass without round-robin interleaving', () => {
    const { STRIP_JOBS, runStrips, scheduled } = loadMapWorker();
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

test('tile bounds exclude touching edges, keep fractional slivers and prioritize central coverage', () => {
    const map = Object.create(loadMapModule().MapView.prototype);
    Object.assign(map, {
        W: 1088, H: 544, vw: 1024, vh: 680,
        view: { x: -1536, y: -684, s: 4096 / 1088 }
    });
    const visible = map.visibleTiles(1);
    assert.equal(visible.length, 16);
    assert.equal(map.visibleTiles(1, false).length, 16);
    assert.ok(visible.slice(0, 4).every(t => [7, 8].includes(t.tx) && [3, 4].includes(t.ty)));
    assert.ok(visible.slice(0, 8).every(t => t.ty === 3 || t.ty === 4));
    assert.ok(visible.every(t => t.tx >= 6 && t.tx < 10));
    assert.equal(map.tilesForBounds(1, 0, 0, 68, 68).length, 1);
    assert.equal(map.tilesForBounds(1, 0, 0, 68.001, 68.001).length, 4);
    assert.equal(map.tilesForBounds(1, 0, 0, 68, 0).length, 0);
    const wrapped = map.tilesForBounds(1, -68, 0, 0, 68);
    assert.equal(wrapped.length, 1);
    assert.equal(wrapped[0].txm, 15);
});

test('rescheduling keeps visible jobs pending once, discards stale jobs and deduplicates wrapped copies', () => {
    const map = Object.create(loadMapModule().MapView.prototype);
    const cancelled = [];
    Object.assign(map, {
        W: 1088, H: 544, vw: 4352, vh: 256, dpr: 1,
        d: {}, detail: {}, texKey: 'terrain', texDataKey: 'terrain', tex: { width: 1088 },
        view: { x: 0, y: 0, s: 4096 / 1088 },
        draw() {}, pump() {}, app: { cancelRender: id => cancelled.push(id) }
    });
    const key = map.tileKey(1, 0, 0);
    map.inflight = new Map([
        [key, { id: 1, z: 1, txm: 0, ty: 0 }],
        [map.tileKey(1, 0, 2), { id: 2, z: 1, txm: 0, ty: 2 }]
    ]);
    map.updateTiles();
    assert.deepEqual(cancelled, [2]);
    assert.equal(map.visibleTiles(1).length, 17);
    assert.equal(map.pendingLevels.get(1).size, 16);
    assert.ok(map.pendingLevels.get(1).has(key));
    assert.equal(map.queue.length, 15);
    assert.ok(map.queue.every(t => t.txm !== 0));
    assert.equal(new Set(map.queue.map(t => t.txm)).size, 15);
});

function movingMap(cores = 0, frames = []) {
    const tasks = [], cancelled = [], writes = [];
    let time = 1000;
    const G = loadMapModule({
        requestAnimationFrame: callback => frames.push(callback),
        navigator: { hardwareConcurrency: cores },
        performance: { now: () => time },
        document: { createElement: () => ({ getContext: () => ({ putImageData: img => writes.push(img.data) }) }) },
        ImageData: class { constructor(data) { this.data = data; } }
    });
    const map = Object.create(G.MapView.prototype);
    Object.assign(map, {
        W: 1088, H: 544, vw: 1024, vh: 680, dpr: 1,
        d: {}, detail: {}, texKey: 'terrain', texDataKey: 'terrain', tex: { width: 1088 },
        view: { x: -1536, y: -684, s: 4096 / 1088 },
        draw() {}, requestTileDraw() {}, rasterTopic: () => 'terrain',
        app: {
            auxObj: () => ({}),
            cancelRender: id => cancelled.push(id),
            render(req, send) {
                const task = new Promise(resolve => tasks.push({ req, finish() {
                    send({ buf: new Uint8ClampedArray(256 * 256 * 4) });
                    resolve();
                } }));
                task.renderId = tasks.length;
                return task;
            }
        }
    });
    return { map, tasks, cancelled, writes, advance(ms) { time += ms; } };
}

test('sustained drag prioritizes the entering edge across wrap, then resets on reversal or pause', () => {
    const { map, advance } = movingMap();
    map.isDragging = true;
    map.pump = () => {};
    map.view.x = 0;
    const move = (dx, dy, ms = 36) => {
        advance(ms);
        map.view.x += dx;
        map.view.y += dy;
        map.scheduleFrame();
        const visible = map.visibleTiles(1);
        assert.deepEqual(new Set(map.queue.map(t => t.tx + ',' + t.ty)),
            new Set(visible.map(t => t.tx + ',' + t.ty)));
        return visible[0];
    };
    move(0, 0);
    move(64, 0);
    move(64, 0);
    assert.equal(map.queue[0].tx, -1);
    assert.equal(map.queue[0].txm, 15);
    move(0, 0, 10);
    assert.equal(map.queue[0].tx, -1, 'a completion callback must keep the incoming column first');
    const reversed = move(-64, 0);
    assert.equal(map.queue[0].tx, reversed.tx);
    move(0, -64);
    move(0, -64);
    assert.equal(map.queue[0].ty, Math.max(...map.queue.map(t => t.ty)));
    const paused = move(0, -64, 200);
    assert.equal(map.queue[0].ty, paused.ty);
    map.isDragging = false;
    map.scheduleFrame();
    assert.equal(map.panSample, null);
});

test('fast pan admits a single lead tile across the seam and drops it on reversal', () => {
    const { map, tasks, cancelled, advance } = movingMap();
    const pump = map.pump;
    map.pump = () => {};
    map.isDragging = true;
    map.view.x = 0;
    map.scheduleFrame();
    advance(36);
    map.view.x += 64;
    map.scheduleFrame();
    assert.equal(map.panLead, null);
    advance(36);
    map.view.x += 64;
    map.pump = pump;
    map.scheduleFrame();
    assert.equal(tasks.length, 1);
    assert.equal(map.panLead.tx, -2);
    assert.equal(tasks[0].req.x0, 14 * 68);
    assert.equal(map.inflight.size, 1);
    advance(36);
    map.view.x -= 64;
    map.scheduleFrame();
    assert.equal(map.panLead, null);
    assert.deepEqual(cancelled, [1]);
    assert.equal(map.inflight.size, 1);
    assert.ok(map.visibleTiles(1).some(t => t.txm * 68 === tasks[1].req.x0));
});

test('only sustained regional terrain drags may queue an extra projected tile', () => {
    for (const [cores, kmPerGrid, expected] of [[16, 30, 2], [8, 30, 1], [16, 10, 1], [16, 60, 1]]) {
        const { map, tasks, cancelled, advance } = movingMap(cores);
        map.kmPerGrid = kmPerGrid;
        map.isDragging = true;
        map.scheduleFrame();
        assert.equal(tasks.length, 1);
        for (let i = 0; i < 2; i++) {
            advance(36);
            map.view.x += 64;
            map.scheduleFrame();
        }
        assert.equal(map.inflight.size, expected);
        assert.equal(tasks.length, expected);
        const visible = map.visibleTiles(1);
        const offscreen = tasks.filter(({ req }) => !visible.some(t => t.txm * 68 === req.x0 && t.ty * 68 === req.y0));
        assert.equal(offscreen.length, expected - 1);
        map.scheduleFrame();
        assert.equal(tasks.length, expected);
        if (expected === 2) {
            assert.equal(tasks[1].req.x0, map.panLead.txm * 68);
            advance(36);
            map.view.x += 64;
            map.scheduleFrame();
            assert.equal(tasks.length, 2, 'retain an in-flight tile while it is still ahead');
            advance(36);
            map.view.x -= 64;
            map.scheduleFrame();
            assert.deepEqual(cancelled, [2]);
            assert.equal(map.inflight.size, 1);
        }
    }
});

test('deep terrain keeps central and bridge priority, then visits neighbouring rows together', () => {
    const { map } = movingMap();
    map.pump = () => {};
    map.view = { x: 512, y: -3346.4, s: 14.4 * 1024 / 1088 };
    map.scheduleFrame();
    const expected = map.visibleTiles(3);
    const actual = map.queue.filter(t => t.z === 3);
    assert.ok(expected.length > 8);
    // At a four-way corner, the half-open owner of the focal pixel comes first.
    assert.deepEqual([actual[0].tx, actual[0].ty], [0, 16]);
    for (const t of actual.slice(1, 3)) assert.equal(Math.abs(t.tx) + Math.abs(t.ty - 16), 1);
    assert.deepEqual(actual.slice(0, 4), expected.slice(0, 4));
    assert.ok(map.queue[4].z < 3);
    const keys = tiles => tiles.map(t => [t.txm, t.ty].join('/')).sort();
    assert.deepEqual(keys(actual), keys(expected));
    const tail = actual.slice(4);
    const columns = tail.map(t => t.tx).filter((x, i) => !i || x !== tail[i - 1].tx);
    assert.equal(columns.length, new Set(columns).size);
    for (const [index, t] of actual.entries()) {
        map.tiles.set(map.tileKey(t.z, t.txm, t.ty), { ...t, img: {} });
        map.scheduleFrame();
        assert.deepEqual(map.queue.filter(t => t.z === 3), actual.slice(index + 1));
    }
});

test('pan rechecks the latest viewport on completion and ignores a late cancelled tile', async () => {
    const { map, tasks, cancelled, writes } = movingMap();
    map.isDragging = true;
    map.scheduleFrame();
    assert.equal(tasks.length, 1);
    map.view.x += 1280;
    map.scheduleFrame();
    assert.deepEqual(cancelled, [1]);
    assert.equal(tasks.length, 2);
    tasks[0].finish();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(writes.length, 0);
    assert.equal(tasks.length, 2);
    map.view.x -= 256;
    const next = map.visibleTiles(1).find(t => t.txm * 68 !== tasks[1].req.x0 || t.ty * 68 !== tasks[1].req.y0);
    tasks[1].finish();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(writes.length, 1);
    assert.equal(tasks.length, 3);
    assert.deepEqual([tasks[2].req.x0, tasks[2].req.y0], [next.txm * 68, next.ty * 68]);
    map.isDragging = false;
    map.scheduleFrame();
    assert.equal(map.inflight.size, 4);
});

test('the empty send queue coalesces outstanding tiles but presents the final result immediately', async () => {
    const { map, tasks } = movingMap();
    const draws = [];
    map.requestTileDraw = immediate => draws.push(immediate);
    map.scheduleFrame();
    for (let i = 0; i < tasks.length; i++) {
        tasks[i].finish();
        await new Promise(resolve => setImmediate(resolve));
    }
    assert.ok(draws.length > 4);
    assert.deepEqual(draws.slice(-4), [false, false, false, true]);
    assert.equal(map.inflight.size, 0);
});

test('a delayed tile redraw does not interrupt a newly started drag', () => {
    let tick, draws = 0;
    const G = loadMapModule({ setTimeout(fn) { tick = fn; return 1; } });
    const map = Object.create(G.MapView.prototype);
    Object.assign(map, { lastTileDrawAt: 990, draw() { draws++; } });
    map.requestTileDraw();
    map.isDragging = true;
    tick();
    assert.equal(draws, 0);
    assert.equal(map.tileDrawTimer, 0);
    map.requestTileDraw(true);
    assert.equal(draws, 1);
});

test('wheel avoids rebuilding an idle queue but still cancels stale work and schedules the final view', () => {
    const { map, advance } = movingMap();
    let calls = 0;
    map.scheduleFrame = () => calls++;
    map.motion = 1;
    map.wheelGoal = map.view.s * 2;
    for (let frame = 0; frame < 20; frame++) {
        advance(17);
        map.scheduleTiles(true);
    }
    assert.equal(calls, 0);
    assert.equal(map.tileTimer, 0);
    map.inflight = new Map([['stale', {}]]);
    map.scheduleTiles(true);
    assert.equal(calls, 1);
    map.inflight.clear();
    map.motion = 0;
    map.wheelGoal = null;
    map.scheduleTiles();
    assert.equal(calls, 2);
});

test('a queued wheel frame blocks intermediate dispatch and retries a no-op input only once', () => {
    const frames = [];
    const { map, tasks } = movingMap(0, frames);
    map.wheelFrame = 10;
    map.scheduleFrame();
    map.pump();
    assert.equal(tasks.length, 0);
    assert.equal(frames.length, 1);
    map.wheelFrame = 0;
    frames.shift()(1016);
    assert.equal(tasks.length, 4);
    assert.equal(frames.length, 0);
});

test('a deep wheel animation starts only the target center, then fills the settled queue', () => {
    const frames = [];
    const { map, tasks, advance, cancelled } = movingMap(0, frames);
    map.detail.scale = s => s;
    map.detail.constrain = () => {};
    map.wheelGoal = map.zoomAt(map.vw / 2, map.vh / 2, 3.9, 130);
    advance(50);
    frames.shift()(1050);
    assert.equal(tasks.length, 0);
    advance(30);
    frames.shift()(1080);
    assert.equal(tasks.length, 1);
    const center = map.visibleTiles(3)[0];
    assert.equal(tasks[0].req.x0, center.txm * map.tileGeom(3).span);
    assert.equal(tasks[0].req.y0, center.ty * map.tileGeom(3).span);
    advance(50);
    frames.shift()(1130);
    assert.equal(map.inflight.size, 8);
    assert.equal(tasks.length, 8);
    assert.deepEqual(cancelled, []);
});

test('a pending wheel event supersedes both the focal launch and the old final frame', () => {
    const frames = [];
    const { map, tasks } = movingMap(0, frames);
    map.detail.scale = s => s;
    map.detail.constrain = () => {};
    map.wheelGoal = map.zoomAt(map.vw / 2, map.vh / 2, 3.9, 130);
    map.wheelFrame = 11;
    frames.shift()(1080);
    frames.shift()(1130);
    assert.equal(tasks.length, 0);
    map.wheelFrame = 0;
    map.motion = 12;
    frames.shift()(1146);
    assert.equal(tasks.length, 0);
});

test('wheel skips intermediate levels, cancels obsolete ancestors and resumes after reversal', () => {
    const { map, tasks, cancelled, advance } = movingMap();
    map.motion = 1;
    map.wheelGoal = map.view.s * 4;
    map.scheduleFrame();
    assert.equal(tasks.length, 0);
    map.view.s = map.wheelGoal;
    map.scheduleFrame();
    assert.equal(tasks.length, 0);
    // A new wheel event near the end of the level delay still has a
    // 130 ms animation in progress. Do not start a cold intermediate tile.
    advance(300);
    map.wheelGoal *= 1.01;
    map.scheduleFrame();
    advance(21);
    map.scheduleFrame();
    assert.equal(tasks.length, 0);
    advance(110);
    map.scheduleFrame();
    assert.equal(tasks.length, 1);
    map.wheelGoal /= 4;
    map.view.s = map.wheelGoal;
    map.scheduleFrame();
    assert.deepEqual(cancelled, [1]);
    assert.equal(tasks.length, 1);
    advance(321);
    map.scheduleFrame();
    assert.equal(tasks.length, 2);
    map.view.s *= 2;
    map.view.x *= 2;
    map.view.y *= 2;
    map.wheelGoal = map.view.s;
    map.scheduleFrame();
    assert.deepEqual(cancelled, [1, 2]);
    assert.equal(tasks.length, 2);
    map.motion = 0;
    map.wheelGoal = null;
    map.scheduleFrame();
    assert.equal(map.inflight.size, 4);
});

test('a stale disk miss cannot submit a render after a pan', async () => {
    const { map, tasks } = movingMap();
    const reads = [];
    map.tileStore = { prefix: 'test', has: () => true, read: () => new Promise(resolve => reads.push(resolve)) };
    map.isDragging = true;
    map.scheduleFrame();
    map.view.x += 1280;
    map.scheduleFrame();
    assert.equal(reads.length, 2);
    reads[0](null);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(tasks.length, 0);
    reads[1](null);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(tasks.length, 1);
});

test('whole tile reuses transferred pixels, split strips still assemble and stale deliveries are ignored', async () => {
    const writes = [];
    const G = loadMapModule({
        document: {
            createElement: () => ({ getContext: () => ({ putImageData: img => writes.push(img.data) }) })
        },
        ImageData: class { constructor(data) { this.data = data; } }
    });
    const map = Object.create(G.MapView.prototype);
    const tasks = [];
    Object.assign(map, {
        W: 1088, H: 544, texKey: 'terrain', tiles: new Map(), inflight: new Map(), tileLimit: 512,
        rasterTopic: () => 'terrain', requestTileDraw() {},
        app: {
            auxObj: () => ({}),
            render: (_req, send) => new Promise(resolve => tasks.push({ send, resolve }))
        },
        queue: [{ z: 1, txm: 0, ty: 0 }, { z: 1, txm: 1, ty: 0 }, { z: 1, txm: 2, ty: 0 }]
    });
    map.pump();
    const size = 256 * 256 * 4;
    const whole = new Uint8ClampedArray(size + 16).subarray(16);
    tasks[0].send({ y: 0, h: 256, buf: whole });
    tasks[1].send({ y: 0, h: 128, buf: new Uint8Array(size / 2).fill(10) });
    tasks[1].send({ y: 128, h: 128, buf: new Uint8Array(size / 2).fill(20) });
    map.inflight.delete(map.tileKey(1, 2, 0));
    tasks[2].send({ y: 0, h: 256, buf: whole });
    for (const task of tasks) task.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(map.tiles.size, 2);
    assert.equal(writes.length, 2);
    assert.equal(writes[0].buffer, whole.buffer);
    assert.equal(writes[0].byteOffset, 16);
    assert.equal(writes[1][size / 2 - 1], 10);
    assert.equal(writes[1][size / 2], 20);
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
