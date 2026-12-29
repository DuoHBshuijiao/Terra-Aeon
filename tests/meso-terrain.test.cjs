"use strict";
// L2 中尺度 FastScape 侵蚀内核（meso_erode.rs + meso-terrain.ts）黄金对照、
// 脏缓冲卫生、缺导出/trap 降级、分块边界与经度环绕连续性及 384×384 性能测试。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { performance } = require("node:perf_hooks");
const esbuild = require("esbuild");

const root = path.join(__dirname, "..");
const wasmPath = path.join(root, "site/engine/app/terrain-analysis.wasm");
const tsPath = path.join(root, "src/sim/meso-terrain.ts");

let cachedJsCode = null;
function getMesoJsCode() {
    if (!cachedJsCode) {
        const src = fs.readFileSync(tsPath, "utf8");
        cachedJsCode = esbuild.transformSync(src, { loader: "ts", target: "es2022" }).code;
    }
    return cachedJsCode;
}

function loadMesoTerrain(withWasm, globals = {}) {
    const G = { console, WebAssembly, ...globals };
    G.self = G;
    G.window = G;
    G.globalThis = G;
    const loader = new Function("self", "window", getMesoJsCode());
    loader(G, G);
    if (withWasm) {
        const bytes = fs.readFileSync(wasmPath);
        const inst = new WebAssembly.Instance(new WebAssembly.Module(bytes), {});
        const ok = G.MesoTerrain.bindMesoErode(inst);
        assert.equal(ok, true, "真实 terrain-analysis.wasm 应成功绑定 meso_* 导出");
    } else {
        G.MesoTerrain.bindMesoErodeFallback();
    }
    return G.MesoTerrain;
}

test('MesoTerrain: cached warp rows preserve the scalar periodic noise at seams and poles', () => {
    const source = getMesoJsCode().replace('G.MesoTerrain = api;', 'G.check = { warpRow, periodicNoise2 };');
    const scope = {};
    new Function('self', 'window', source)(scope, scope);
    const { warpRow, periodicNoise2 } = scope.check;
    for (const w of [1, 17, 48]) {
        const xs = Float64Array.from({ length: 384 }, (_, i) => ((i + 0.5) / 16 + w - 0.25) % w);
        const top = new Float64Array(xs.length), bottom = new Float64Array(xs.length);
        for (const seed of [-2147483648, 0, 12345]) {
            for (const y of [0, 0.03125, 0.96875, 1, 11.53125, 28.999999]) {
                const row = Math.floor(y), f = y - row, t = f * f * (3 - 2 * f);
                warpRow(xs, w, row, seed, top);
                warpRow(xs, w, row + 1, seed, bottom);
                for (let i = 0; i < xs.length; i++) {
                    const value = (top[i] + (bottom[i] - top[i]) * t) * 2 - 1;
                    assert.equal(value, periodicNoise2(xs[i], y, 1, w, seed));
                }
            }
        }
    }
});

function makeSyntheticGrid(w, h) {
    const n = w * h;
    const elev = new Float32Array(n);
    const runoff = new Float32Array(n);
    const sinkMask = new Uint8Array(n);

    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = y * w + x;
            const nx = x / w;
            const ny = y / h;
            // Two mountain ridges + central valley + a closed depression pit
            const ridge =
                1400 * Math.exp(-((nx - 0.32) ** 2 + (ny - 0.45) ** 2) * 14) +
                1100 * Math.exp(-((nx - 0.72) ** 2 + (ny - 0.58) ** 2) * 16);
            const slope = 250 * (1 - Math.abs(nx - 0.5) * 1.4) + 120 * Math.sin(x * 0.17) * Math.cos(y * 0.13);
            const pit = -180 * Math.exp(-((nx - 0.5) ** 2 + (ny - 0.5) ** 2) * 80);
            elev[i] = Math.max(0, 80 + ridge + slope + pit);
            runoff[i] = 0.6 + 0.8 * (0.5 + 0.5 * Math.sin(x * 0.09 + y * 0.11));

            // Diagonal L1 river channel sink cutting across the lower-right
            if (Math.abs(x - y) <= 1 && x > w * 0.45 && x < w * 0.85) {
                sinkMask[i] = 1;
                elev[i] = 40;
                runoff[i] = 0;
            }
        }
    }
    return { elev, runoff, sinkMask };
}

test("meso_erode: equal-height outlets and isolated fixed cells preserve D8 routing", () => {
    const wasm = loadMesoTerrain(true);
    const js = loadMesoTerrain(false);
    const w = 27, h = 19;
    const { elev, runoff, sinkMask } = makeSyntheticGrid(w, h);
    for (const flooded of [false, true, false]) {
        for (let i = 0; i < elev.length; i++) {
            const x = i % w;
            sinkMask[i] = flooded || x < 6 || x > 19 || i % 37 === 0 ? 1 : 0;
            elev[i] = sinkMask[i] ? [-5, -0, 0, 1][i % 4] : 10 + i % 3;
        }
        const args = [elev, runoff, sinkMask, w, h, { iterations: 0 }];
        const actual = wasm.runMesoErode(...args), expected = js.runMesoErode(...args);
        assert.deepEqual(actual.receiver, expected.receiver);
        assert.deepEqual(actual.outOrder, expected.outOrder);
    }
});

test('meso_erode: all 256 flood neighbourhoods preserve ties and fixed outlets across reused buffers', () => {
    const wasm = loadMesoTerrain(true);
    const js = loadMesoTerrain(false);
    const w = 5, h = 5, center = 12;
    const { elev, runoff, sinkMask } = makeSyntheticGrid(w, h);
    const offsets = [1, w + 1, w, w - 1, -1, -w - 1, -w, 1 - w];
    for (let mask = 0; mask < 256; mask++) {
        // The first outlet reaches all its free neighbours at the same level.
        // D8 has no downhill link that could hide an incorrect flood parent.
        elev.fill(20);
        sinkMask.fill(1);
        elev[center] = -0;
        offsets.forEach((offset, dir) => {
            if (mask & (1 << dir)) {
                sinkMask[center + offset] = 0;
                elev[center + offset] = -1;
            }
        });
        const args = [elev, runoff, sinkMask, w, h, { iterations: 0 }];
        const actual = wasm.runMesoErode(...args);
        const expected = js.runMesoErode(...args);
        assert.ok(wasm.isWasmBound(), 'unexpected fallback on flood mask ' + mask);
        assert.deepEqual(actual.receiver, expected.receiver, 'flood mask ' + mask);
        assert.deepEqual(actual.outOrder, expected.outOrder, 'flow order ' + mask);
    }
});

test('MesoTerrain: transferred chunks publish on demand across the seam and respect saved river beds', async (t) => {
    const mt = loadMesoTerrain(true);
    const wasm = new WebAssembly.Module(fs.readFileSync(wasmPath));
    const W = 47, H = 16;
    const elev = Float32Array.from({ length: W * H }, (_, i) => (i * 271) % 1900 + 25);
    const lake = Uint8Array.from(elev, (_, i) => Number(i % 29 === 0));
    const localRunoff = Uint8Array.from(elev, (_, i) => (i * 7) % 251);
    const valleys = (v) => ({
        snapshot: () => v,
        near: (x, y) => Math.floor(x + y) % 3 === 0,
        apply: (x, y, z) => z - ((x + y) % v.depth)
    });
    const create = () => mt.createCache(
        { W, H, owner: { uncloneable() {} }, seed: 37, elev, lake, cellKm: 32 },
        { localRunoff, uncloneable() {} },
        valleys({ depth: 4 })
    );
    const cache = create(), serial = create();
    const pending = [], replies = [];
    let terminated = 0, loads = 0;
    function spawn() {
        const worker = {
            terminate() { terminated++; },
            postMessage(data) {
                pending.push(port.onmessage({ data: structuredClone(data) }));
            }
        };
        const port = {
            postMessage(result, transfer) {
                const data = structuredClone(result, { transfer });
                replies.push(() => worker.onmessage({ data }));
            }
        };
        loadMesoTerrain(false).serveChunks(
            port,
            async () => {
                loads++;
                return { instance: new WebAssembly.Instance(wasm) };
            },
            (w, h, v) => valleys(v)
        );
        return worker;
    }
    t.after(() => mt.stopParallel());
    const owner = {};
    let visible = true, wakes = 0;
    mt.enableParallel(spawn, () => visible ? [{ x0: 30, y0: 1, w: 256, h: 160, s: 0.08 }] : [], 10, () => wakes++, () => wasm);
    function compare(x) {
        const expected = mt.sampleMeso(serial, x, 8.2);
        assert.equal(mt.sampleSlice(cache, owner, Infinity, () => {
            assert.deepEqual(mt.sampleMeso(cache, x, 8.2), expected);
        }), true);
        assert.deepEqual(cache.recent, serial.recent);
        assert.deepEqual(cache.layer.blocks, serial.layer.blocks);
    }
    compare(24);
    const version = cache.padVersion;
    assert.equal(mt.sampleSlice(cache, owner, Infinity, () => mt.sampleMeso(cache, 39, 8.2)), false);
    assert.equal(mt.waitingForChunk(owner), true);
    assert.equal(mt.sampleSlice(cache, owner, Infinity, () => assert.fail('polled an unfinished block')), false);
    assert.equal(cache.padVersion, version, 'joining must not restart erosion');
    visible = false;
    await Promise.all(pending);
    assert.equal(loads, 0, 'each helper should reuse the compiled module');
    assert.equal(replies.length, 2);
    for (const reply of replies.reverse()) reply();
    assert.equal(wakes, 1);
    assert.equal(mt.waitingForChunk(owner), false);
    assert.deepEqual([...cache.chunks.keys()], [1]);
    assert.deepEqual(Object.keys(cache.layer.blocks), ['1']);
    // A previously saved block takes precedence even if the helper finished first.
    for (const c of [cache, serial])
        c.layer.blocks[0] = { lines: new Int32Array(), ground: Int32Array.of(8 * 16 * 256 + 128, 75, 3) };
    visible = true;
    compare(39);
    compare(8);
    compare(46.99);
    const scratch = { order: 1, gradX: 2, gradY: 3, deltaH: 4 };
    for (const x of [8.23, 15.98, 16, 24.29, 39.6, 46.99, -0.01]) {
        const expected = mt.sampleMeso(serial, x, 8.2);
        const height = mt.sampleMeso(cache, x, 8.2, scratch, true);
        assert.equal(height.deltaH, expected.deltaH);
        if (x === 8.23) assert.deepEqual([height.order, height.gradX, height.gradY], [0, 0, 0]);
    }
    assert.deepEqual(mt.streamMask(cache, 30, 1, 0.08, 256, 160), mt.streamMask(serial, 30, 1, 0.08, 256, 160));
    const stats = mt.takeParallelStats();
    assert.equal(stats.joined, 1);
    assert.deepEqual([stats.started, stats.sent, stats.used, stats.local, stats.failed], [2, 2, 2, 1, 0]);
    mt.stopParallel();
    assert.equal(terminated, 2);
});

test('MesoTerrain: the three-helper pool prioritizes a cold demand even outside predicted land', async (t) => {
    const mt = loadMesoTerrain(true);
    const W = 64, H = 16, owner = {};
    const world = { W, H, cellKm: 20, elev: Float32Array.from({ length: W * H }, (_, i) => i % W < 20 ? 333 : -220) };
    const cache = mt.createCache(world);
    const control = mt.createCache({ ...world, owner: {} });
    const wasm = new WebAssembly.Module(fs.readFileSync(wasmPath));
    const tasks = [], pending = [], replies = [], dispatch = [];
    let wakes = 0;
    const spawn = () => {
        const worker = {
            postMessage(data) {
                dispatch.push(typeof data === 'number' ? data : 'init');
                if (typeof data === 'number') tasks.push(data);
                pending.push(port.onmessage({ data: structuredClone(data) }));
            },
            terminate() {}
        };
        const port = {
            postMessage(result, transfer) {
                const data = structuredClone(result, { transfer });
                replies.push(() => worker.onmessage({ data }));
            }
        };
        loadMesoTerrain(false).serveChunks(port, async () => ({ instance: new WebAssembly.Instance(wasm) }));
        return worker;
    };
    t.after(() => mt.stopParallel());
    mt.enableParallel(spawn, () => [{ x0: 2, y0: 1, w: 256, h: 50, s: 0.2 }], 16, () => wakes++);
    let sample;
    const run = () => mt.sampleSlice(cache, owner, Infinity, () => { sample = mt.sampleMeso(cache, 40, 8); });
    assert.equal(run(), false);
    assert.equal(mt.waitingForChunk(owner), true);
    assert.deepEqual(tasks, [2, 0, 1]);
    assert.deepEqual(dispatch, ['init', 2, 'init', 'init', 0, 1]);
    assert.equal(cache.chunks.size, 0);
    assert.equal(run(), false);
    await Promise.all(pending);
    for (const reply of replies.reverse()) reply();
    assert.equal(wakes, 1);
    assert.equal(run(), true);
    assert.deepEqual(sample, mt.sampleMeso(control, 40, 8));
    assert.deepEqual([...cache.chunks.keys()], [2]);
    const stats = mt.takeParallelStats();
    assert.deepEqual([stats.local, stats.used, stats.joined, stats.failed], [0, 1, 1, 0]);
});

test('MesoTerrain: demand goes first and heavier visible dependencies start before later tiles', (t) => {
    const mt = loadMesoTerrain(true);
    const W = 128, H = 16, owner = {};
    const elev = Float32Array.from({ length: W * H }, (_, i) => {
        const x = i % W;
        return x >= 32 || x === 20 ? 400 : -100;
    });
    const cache = mt.createCache({ W, H, cellKm: 20, elev });
    const regions = [1, 64].map(x0 => ({ x0, y0: 2, w: 224, h: 40, s: 0.2 }));
    const tasks = [];
    mt.enableParallel(() => ({
        postMessage(key) { if (typeof key === 'number') tasks.push(key); },
        terminate() {}
    }), () => regions, 12, () => {});
    t.after(() => mt.stopParallel());
    assert.equal(mt.sampleSlice(cache, owner, Infinity, () => mt.sampleMeso(cache, 8, 8)), false);
    assert.deepEqual(tasks, [0, 2, 1]);
    assert.equal(mt.waitingForChunk(owner), true);
    assert.equal(cache.chunks.size, 0);
});

test('MesoTerrain: a cold tile can overlap its last light fringe with a heavy successor', (t) => {
    const mt = loadMesoTerrain(true);
    const W = 128, H = 16, owner = {};
    const elev = Float32Array.from({ length: W * H }, (_, i) => {
        const x = i % W;
        return x < 48 || x >= 64 || x === 50 ? 400 : -100;
    });
    const cache = mt.createCache({ W, H, cellKm: 20, elev });
    const regions = [
        { x0: 12, y0: 2, w: 256, h: 40, s: 0.2 },
        { x0: 65, y0: 2, w: 50, h: 40, s: 0.2 }
    ];
    const tasks = new Map(), wakes = [];
    mt.enableParallel(() => ({
        postMessage(key) {
            if (typeof key !== 'number') return;
            assert.ok(!tasks.has(key));
            tasks.set(key, this);
        },
        terminate() {}
    }), () => regions, 12, (ready) => wakes.push(ready));
    t.after(() => mt.stopParallel());
    assert.equal(mt.sampleSlice(cache, owner, Infinity, () => mt.sampleMeso(cache, 8, 8)), false);
    const reply = (cx) => tasks.get(cx).onmessage({ data: { chunk: { cx, cy: 0 } } });
    assert.deepEqual([...tasks.keys()], [0, 1, 2]);
    reply(2);
    assert.deepEqual([...tasks.keys()], [0, 1, 2, 4]);
    reply(1);
    assert.deepEqual([...tasks.keys()], [0, 1, 2, 4, 3]);
    assert.deepEqual(wakes, []);
    reply(0);
    assert.deepEqual(wakes, [true]);
    assert.equal(cache.chunks.size, 0);
});

test('MesoTerrain: cancelling a wait preserves the late block and only a wide backlog admits a fourth helper', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const mt = loadMesoTerrain(true);
    const W = 256, H = 16, owner = {};
    const world = { W, H, cellKm: 20, elev: new Float32Array(W * H).fill(430) };
    const cache = mt.createCache(world), control = mt.createCache({ ...world, owner: {} });
    const workers = [], issued = new Set();
    let wakes = 0;
    const regions = [0, 50, 100, 150, 200].map(x0 => ({ x0, y0: 1, w: 256, h: 50, s: 0.2 }));
    mt.enableParallel(() => {
        const worker = {
            queue: [],
            postMessage(key) {
                if (typeof key !== 'number') return;
                assert.ok(!issued.has(key));
                issued.add(key);
                this.queue.push(key);
                assert.equal(this.queue.length, 1);
            },
            terminate() {}
        };
        workers.push(worker);
        return worker;
    }, () => regions, 16, (ready) => {
        assert.equal(ready, false);
        wakes++;
    });
    t.after(() => mt.stopParallel());
    let result;
    const sample = who => mt.sampleSlice(cache, who, Infinity, () => { result = mt.sampleMeso(cache, 8, 8); });
    assert.equal(sample(owner), false);
    mt.cancelWait({});
    assert.equal(mt.waitingForChunk(owner), true);
    mt.cancelWait(owner);
    mt.cancelWait(owner);
    t.mock.timers.tick(1600);
    assert.equal(wakes, 1);
    assert.equal(mt.waitingForChunk(owner), false);
    assert.deepEqual(workers.map(w => w.queue.length), [1, 1, 1, 1]);
    const expected = mt.sampleMeso(control, 8, 8);
    const reply = (worker) => {
        const key = worker.queue.shift();
        const chunk = key === 0 ? control.recent : { cx: key, cy: 0 };
        worker.onmessage({ data: { chunk, block: control.layer.blocks[key] } });
    };
    for (const w of [...workers].reverse()) reply(w);
    assert.deepEqual(workers.map(w => w.queue.length), [1, 1, 1, 1]);
    assert.equal(sample({}), true);
    assert.deepEqual(result, expected);
    for (let i = 0; i < 5; i++) for (const w of workers) if (w.queue.length) reply(w);
    const stats = mt.takeParallelStats();
    assert.equal(stats.started, 4);
    assert.ok(stats.sent <= 13, 'one consumed block and at most 12 in flight or ready');
    assert.deepEqual([stats.timedOut, stats.failed, stats.used], [0, 0, 1]);
});

test('MesoTerrain: a late reply replaces a sliced fallback without publishing the partial block', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const mt = loadMesoTerrain(true);
    const world = { W: 64, H: 16, cellKm: 20, elev: new Float32Array(64 * 16).fill(876) };
    const cache = mt.createCache(world), serial = mt.createCache({ ...world, owner: {} });
    const owner = {}, tasks = new Map();
    let wakes = 0, result;
    const regions = [{ x0: 3, y0: 2, w: 16, h: 16, s: 0.2 }];
    mt.enableParallel(() => ({
        postMessage(key) {
            if (typeof key !== 'number') return;
            assert.equal(tasks.has(key), false, 'no duplicate dispatch');
            tasks.set(key, this);
        },
        terminate() {}
    }), () => regions, 12, () => wakes++);
    t.after(() => mt.stopParallel());
    const sample = deadline => mt.sampleSlice(cache, owner, deadline, () => { result = mt.sampleMeso(cache, 8, 8); });
    assert.equal(sample(Infinity), false);
    assert.deepEqual([...tasks.keys()], [0]);
    regions.push({ x0: 20, y0: 2, w: 160, h: 16, s: 0.2 });
    mt.offerRegions({});
    assert.equal(tasks.size, 1);
    mt.offerRegions(owner);
    mt.offerRegions(owner);
    assert.deepEqual([...tasks.keys()], [0, 1, 2]);
    assert.equal(wakes, 0);
    t.mock.timers.tick(1500);
    assert.equal(wakes, 1);
    assert.equal(sample(-1), false);
    assert.equal(cache.padVersion, 1);
    assert.equal(cache.chunks.size, 0);
    const expected = mt.sampleMeso(serial, 8, 8);
    const data = structuredClone({ chunk: serial.recent, block: serial.layer.blocks[0] });
    tasks.get(0).onmessage({ data });
    assert.equal(wakes, 1);
    assert.equal(cache.chunks.size, 0);
    assert.equal(sample(Infinity), true);
    assert.equal(cache.recent, data.chunk);
    assert.deepEqual(cache.layer.blocks, serial.layer.blocks);
    assert.deepEqual(result, expected);
    const stats = mt.takeParallelStats();
    assert.deepEqual([stats.sent, stats.timedOut, stats.rescued, stats.used], [4, 1, 1, 1]);
    assert.equal(mt.takeParallelStats().rescued, 0);
});

test('MesoTerrain: first helper either claims the cold block or skips it after startup timeout', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    for (const slow of [false, true]) {
        const mt = loadMesoTerrain(true, { MessageChannel });
        const world = { W: 64, H: 16, cellKm: 20, elev: new Float32Array(64 * 16).fill(670) };
        const cache = mt.createCache(world), control = mt.createCache({ ...world, owner: {} });
        const owner = {}, workers = [];
        const wasm = new WebAssembly.Module(fs.readFileSync(wasmPath));
        let wakes = 0, replies = 0, result;
        mt.enableParallel(() => {
            const port = {
                postMessage(data, transfer) {
                    replies++;
                    worker.onmessage({ data: structuredClone(data, { transfer }) });
                }
            };
            const worker = {
                postMessage(data, transfer) {
                    if (typeof data === 'number') this.key = data;
                    else port.onmessage({ data: structuredClone(data, { transfer }) });
                },
                run() { return port.onmessage({ data: this.key }); },
                terminate() {}
            };
            loadMesoTerrain(false).serveChunks(port, async () => ({ instance: new WebAssembly.Instance(wasm) }));
            workers.push(worker);
            return worker;
        }, () => [{ x0: 2, y0: 2, w: 16, h: 16, s: 0.2 }], 12, () => wakes++, () => wasm);
        t.after(() => mt.stopParallel());
        const sample = () => mt.sampleSlice(cache, owner, Infinity, () => { result = mt.sampleMeso(cache, 8, 8); });
        assert.equal(sample(), false);
        assert.equal(workers.length, 3);
        assert.equal(workers[0].key, 0);
        if (slow) {
            t.mock.timers.tick(499);
            assert.equal(wakes, 0);
            t.mock.timers.tick(1);
            assert.equal(wakes, 1);
            assert.equal(sample(), true);
        }
        await workers[0].run();
        t.mock.timers.tick(1600);
        assert.equal(wakes, 1);
        assert.equal(replies, slow ? 0 : 1);
        assert.equal(sample(), true);
        assert.deepEqual(result, mt.sampleMeso(control, 8, 8));
        assert.deepEqual(cache.layer.blocks, control.layer.blocks);
        const stats = mt.takeParallelStats();
        assert.equal(stats.failed, 0);
        assert.deepEqual([stats.timedOut, stats.reclaimed, stats.local, stats.used],
            slow ? [1, 1, 1, 0] : [0, 0, 0, 1]);
        mt.stopParallel();
    }
});

test('MesoTerrain: a full ready queue still retains the timed-out local demand', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const mt = loadMesoTerrain(true);
    const W = 256, H = 16, owner = {};
    const world = { W, H, cellKm: 20, elev: new Float32Array(W * H).fill(625) };
    const cache = mt.createCache(world), serial = mt.createCache({ ...world, owner: {} });
    const regions = [0, 50, 100, 150, 200].map(x0 => ({ x0, y0: 1, w: 256, h: 50, s: 0.2 }));
    const sent = [];
    mt.enableParallel(() => ({
        postMessage(key) {
            if (typeof key === 'number') sent.push({ key, worker: this });
        },
        terminate() {}
    }), () => regions, 16, () => {});
    t.after(() => mt.stopParallel());
    const sample = deadline => mt.sampleSlice(cache, owner, deadline, () => mt.sampleMeso(cache, 8, 8));
    assert.equal(sample(Infinity), false);
    const demand = sent[0];
    assert.equal(demand.key, 0);
    // Keep filling all the other slots while the first worker is blocked.
    for (let i = 1; i < 12; i++) {
        const { key, worker } = sent[i];
        worker.onmessage({ data: { chunk: { cx: key, cy: 0 } } });
    }
    assert.equal(sent.length, 12);
    t.mock.timers.tick(1500);
    assert.equal(sample(-1), false);
    mt.sampleMeso(serial, 8, 8);
    const data = structuredClone({ chunk: serial.recent, block: serial.layer.blocks[0] });
    demand.worker.onmessage({ data });
    assert.equal(sent.length, 12);
    assert.equal(sample(Infinity), true);
    assert.equal(cache.recent, data.chunk);
    assert.equal(mt.takeParallelStats().rescued, 1);
});

test('MesoTerrain: timing out the cold demand keeps siblings and wakes local work only once', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const mt = loadMesoTerrain(true);
    const world = { W: 64, H: 16, cellKm: 20, elev: new Float32Array(64 * 16).fill(567) };
    const cache = mt.createCache(world), owner = {};
    const tasks = new Map();
    let wakes = 0, stopped = 0;
    mt.enableParallel(() => ({
        postMessage(data) {
            if (typeof data === 'number') tasks.set(data, this);
        },
        terminate() { stopped++; }
    }), () => [{ x0: 2, y0: 1, w: 256, h: 50, s: 0.2 }], 16, (ready) => {
        assert.equal(ready, false);
        wakes++;
    });
    t.after(() => mt.stopParallel());
    let result;
    const sample = (x) => mt.sampleSlice(cache, owner, Infinity, () => { result = mt.sampleMeso(cache, x, 8); });
    assert.equal(sample(8), false);
    assert.equal(mt.waitingForChunk(owner), true);
    const control = mt.createCache({ ...world, owner: {} });
    const expected = mt.sampleMeso(control, 40, 8);
    tasks.get(2).onmessage({ data: structuredClone({ chunk: control.recent, block: control.layer.blocks[2] }) });
    assert.equal(wakes, 0);
    t.mock.timers.tick(1500);
    assert.equal(wakes, 1);
    assert.equal(stopped, 0);
    assert.equal(mt.waitingForChunk(owner), false);
    assert.equal(sample(8), true);
    assert.deepEqual(result, mt.sampleMeso(control, 8, 8));
    assert.equal(sample(40), true);
    assert.deepEqual(result, expected);
    assert.equal(sample(24), false);
    assert.equal(mt.waitingForChunk(owner), true);
    const stats = mt.takeParallelStats();
    assert.deepEqual([stats.started, stats.used, stats.local, stats.timedOut, stats.failed], [3, 1, 1, 1, 0]);
    mt.stopParallel();
    tasks.get(0).onmessage({ data: null });
    t.mock.timers.tick(1500);
    assert.equal(stopped, 3);
    assert.equal(wakes, 2);
});

test('MesoTerrain: ocean predictions skip work without hiding demand, failed helpers wake the sampler', (t) => {
    const mt = loadMesoTerrain(true);
    const W = 64, H = 16;
    const elev = Float32Array.from({ length: W * H }, (_, i) => i % W < 26 ? 333 : -220);
    const cache = mt.createCache({ W, H, elev, cellKm: 20 });
    const owner = {}, tasks = new Map();
    let wakes = 0;
    function spawn() {
        return {
            postMessage(data) {
                if (typeof data === 'number') tasks.set(data, this);
            },
            terminate() {}
        };
    }
    t.after(() => mt.stopParallel());
    mt.enableParallel(spawn, () => [{ x0: 2, y0: 1, w: 256, h: 50, s: 0.2 }], 10, () => wakes++);
    const sample = (x) => mt.sampleSlice(cache, owner, Infinity, () => mt.sampleMeso(cache, x, 8));
    assert.ok(sample(8));
    assert.deepEqual([...tasks.keys()], [1]);
    assert.equal(sample(24), false);
    tasks.get(1).onmessage({ data: null });
    assert.equal(wakes, 1);
    assert.equal(mt.waitingForChunk(owner), false);
    assert.ok(sample(24));
    assert.ok(sample(40));
    assert.deepEqual([...cache.chunks.keys()], [0, 1, 2]);
    const stats = mt.takeParallelStats();
    assert.equal(stats.failed, 1);
    assert.equal(stats.timedOut, 0);
});

test('MesoTerrain: unavailable helpers leave interruptible local rendering intact', () => {
    const mt = loadMesoTerrain(true);
    const world = { W: 32, H: 16, elev: new Float32Array(512).fill(234) };
    const cache = mt.createCache(world);
    const owner = {};
    const region = () => [{ x0: 1, y0: 1, w: 256, h: 128, s: 0.08 }];
    let attempts = 0;
    const spawn = () => { attempts++; throw Error('worker creation blocked'); };
    mt.enableParallel(spawn, region, 4);
    const sample = (x) => mt.sampleMeso(cache, x, 7.2);
    mt.sampleSlice(cache, owner, Infinity, () => sample(8));
    assert.equal(attempts, 0);
    mt.enableParallel(spawn, region, 16);
    assert.equal(mt.sampleSlice(cache, owner, -Infinity, () => sample(24)), false);
    assert.equal(mt.sampleSlice(cache, owner, Infinity, () => sample(24)), true);
    assert.equal(attempts, 1);
    assert.equal(mt.takeParallelStats().failed, 1);
    assert.deepEqual(sample(24), mt.sampleMeso(mt.createCache({ ...world, owner: {} }), 24, 7.2));
});

test('MesoTerrain: interrupted passes keep private state and publish one complete block', () => {
    const mt = loadMesoTerrain(true);
    const W = 48, H = 32;
    const elev = Float32Array.from({ length: W * H }, (_, i) => (i * 271) % 1900 + 25);
    const create = () => mt.createCache({ W, H, seed: 31, elev });
    const cache = create(), reference = create();
    const expected = mt.sampleMeso(reference, 8.34, 9.21);
    const wasm = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(wasmPath)), {}).exports;
    let calls = 0;
    assert.ok(mt.bindMesoErode({ exports: {
        ...wasm,
        meso_incision(...args) {
            calls++;
            wasm.meso_incision(...args);
        }
    } }));
    const job = {};
    let sample, done = false;
    for (let tick = 0; tick < 20 && !done; tick++) {
        const start = calls;
        done = mt.sampleSlice(cache, job, -Infinity, () => { sample = mt.sampleMeso(cache, 8.34, 9.21); });
        assert.ok(calls - start <= 1, 'one time slice cannot drain every erosion pass');
        assert.equal(cache.slice, undefined);
        if (cache.chunks.size === 0) {
            assert.equal(cache.recent, undefined);
            assert.equal(Object.keys(cache.layer.blocks).length, 0);
        }
        // Another consumer can resize the same WASM memory between calls.
        wasm.meso_prepare(13, 11);
    }
    assert.equal(done, true);
    assert.equal(calls, 4);
    assert.deepEqual(sample, expected);
    assert.deepEqual(cache.recent, reference.recent);
    assert.deepEqual(cache.layer.blocks, reference.layer.blocks);
    assert.throws(() => mt.sampleSlice(cache, job, Infinity, () => { throw Error('sampler failed'); }), /sampler failed/);
    assert.equal(cache.slice, undefined);
});

test('MesoTerrain: cancelled job, synchronous export and resumed job cannot share unfinished rows', () => {
    const mt = loadMesoTerrain(true);
    const W = 64, H = 32;
    const elev = Float32Array.from({ length: W * H }, (_, i) => 30 + i * 83 % 1800);
    const create = () => mt.createCache({ W, H, elev, seed: 13 });
    const cache = create(), reference = create();
    const at = (c, x) => mt.sampleMeso(c, x, 7.9);
    const owner = {};
    assert.equal(mt.sampleSlice(cache, {}, -Infinity, () => at(cache, 56)), false);
    assert.equal(mt.sampleSlice(cache, owner, -Infinity, () => at(cache, 8)), false);
    assert.equal(cache.chunks.size, 0);
    assert.deepEqual(at(cache, 40), at(reference, 40));
    let value;
    assert.equal(mt.sampleSlice(cache, owner, Infinity, () => { value = at(cache, 8); }), true);
    assert.deepEqual(value, at(reference, 8));
    assert.deepEqual(cache.recent, reference.recent);
    assert.deepEqual(cache.layer.blocks, reference.layer.blocks);
    assert.deepEqual([...cache.chunks.keys()], [2, 0]);
});

test("MesoTerrain: shared halo inputs match cold builds across wrap, corners and eviction", () => {
    const meso = loadMesoTerrain(true);
    const W = 64, H = 48;
    const elev = Float32Array.from({ length: W * H }, (_, i) => i * 373 % 2300 - 100);
    const lake = Uint8Array.from(elev, (_, i) => Number(i % 23 === 0));
    const localRunoff = Uint8Array.from(elev, (_, i) => i * 7 % 251);
    const valley = {
        near: (x, y) => Math.floor(x + y) % 3 === 0,
        apply: (x, y, z) => z - (x + y) % 4
    };
    let samples = 0;
    const create = () => meso.createCache({ W, H, seed: 42, elev, lake }, { localRunoff }, valley, {
        maxChunks: 4,
        baseElevAt(x, y) {
            samples++;
            return elev[Math.floor(y) * W + Math.floor(x)] + x * 0.17 + y * 0.13;
        }
    });
    const warm = create();
    const allocations = new Set();
    for (const [x, y, hits] of [[56, 8, 0], [8, 8, 3], [8, 24, 3], [24, 24], [40, 40], [56, 8], [40, 8], [8, 40]]) {
        const cold = create();
        samples = 0;
        meso.sampleMeso(warm, x, y);
        if (hits !== undefined) assert.equal(samples, 384 ** 2 - hits * 126 ** 2);
        meso.sampleMeso(cold, x, y);
        for (const field of ["padBaseElev", "padInitElev", "padRunoff", "padSinkMask"]) {
            assert.ok(Buffer.from(warm[field].buffer).equals(Buffer.from(cold[field].buffer)), field);
        }
        assert.deepEqual(warm.recent, cold.recent);
        for (const patch of warm.patches.values()) allocations.add(patch);
        assert.ok(warm.patches.size + warm.sparePatches.length <= 24);
        if (x === 8 && y === 8) {
            // Both consumers of this shared edge are now resident.
            assert.equal(warm.patches.has(8 * W), false);
        }
    }
    assert.equal(allocations.size, 24);
});

test("meso_erode: intermediate incision matches the full path, supports legacy modules and traps", () => {
    const meso = loadMesoTerrain(false);
    const { elev, runoff, sinkMask } = makeSyntheticGrid(71, 58);
    const args = [elev, runoff, sinkMask, 71, 58, { iterations: 4, nExp: 1.25 }];
    const fallback = meso.runMesoErode(...args);
    const wasm = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(wasmPath)), {}).exports;
    const { meso_incision, ...legacy } = wasm;
    assert.equal(typeof meso_incision, "function");
    assert.equal(meso.bindMesoErode({ exports: legacy }), true);
    const full = meso.runMesoErode(...args);
    let passes = 0;
    assert.equal(meso.bindMesoErode({ exports: { ...legacy, meso_incision(...params) {
        passes++;
        meso_incision(...params);
        const order = new Uint8Array(wasm.memory.buffer, wasm.meso_buffer(4), elev.length);
        assert.ok(order.every(x => x === 0));
    } } }), true);
    assert.deepEqual(meso.runMesoErode(...args), full);
    assert.equal(passes, 4);
    assert.equal(meso.isWasmBound(), true);
    assert.equal(meso.bindMesoErode({ exports: { ...legacy, meso_incision() {
        throw new WebAssembly.RuntimeError("unreachable");
    } } }), true);
    assert.deepEqual(meso.runMesoErode(...args), fallback);
    assert.equal(meso.isWasmBound(), false);
});

test("meso_erode: Golden Rust WASM vs JS fallback equivalence (n=1.0 & n=1.25)", () => {
    const W = 96;
    const H = 96;
    const { elev, runoff, sinkMask } = makeSyntheticGrid(W, H);
    const mesoJs = loadMesoTerrain(false);
    const mesoWasm = loadMesoTerrain(true);

    for (const nExp of [1.0, 1.25]) {
        const opts = {
            iterations: 4,
            kIncision: 0.07,
            mExp: 0.45,
            nExp,
            diffCoeff: 0.15,
            maxDrop: 300
        };
        const rJs = mesoJs.runMesoErode(elev, runoff, sinkMask, W, H, opts);
        const rWasm = mesoWasm.runMesoErode(elev, runoff, sinkMask, W, H, opts);

        let maxElevDiff = 0;
        let maxOrderDiff = 0;
        let incisedCount = 0;
        for (let i = 0; i < W * H; i++) {
            const de = Math.abs(rWasm.outElev[i] - rJs.outElev[i]);
            if (de > maxElevDiff) maxElevDiff = de;
            const doDiff = Math.abs(rWasm.outOrder[i] - rJs.outOrder[i]);
            if (doDiff > maxOrderDiff) maxOrderDiff = doDiff;

            // Sinks & border must keep exact original elevation
            const x = i % W;
            const y = (i / W) | 0;
            if (sinkMask[i] || x === 0 || x === W - 1 || y === 0 || y === H - 1) {
                assert.equal(rWasm.outElev[i], elev[i], `sink/border cell ${i} must stay fixed`);
                assert.equal(rJs.outElev[i], elev[i], `JS sink/border cell ${i} must stay fixed`);
            } else if (rWasm.outElev[i] < elev[i] - 1.0) {
                incisedCount++;
            }
        }

        assert.ok(maxElevDiff < 0.05, `n=${nExp}: max elevation diff ${maxElevDiff} >= 0.05 m`);
        assert.equal(maxOrderDiff, 0, `n=${nExp}: outOrder should match exactly (got maxDiff=${maxOrderDiff})`);
        assert.ok(incisedCount > 1000, `n=${nExp}: expected meaningful channel incision (got ${incisedCount} cells)`);
    }
});

test("meso_erode: Multi-call dirty-buffer hygiene & prepare bounds check", () => {
    const bytes = fs.readFileSync(wasmPath);
    const inst = new WebAssembly.Instance(new WebAssembly.Module(bytes), {});

    // Invalid prepare dimensions must return 0 without panicking
    assert.equal(inst.exports.meso_prepare(0, 64), 0);
    assert.equal(inst.exports.meso_prepare(64, 0), 0);
    assert.equal(inst.exports.meso_prepare(0x7fffffff, 0x7fffffff), 0);

    const mesoWasm = loadMesoTerrain(true);
    const mesoJs = loadMesoTerrain(false);

    // Call 1: large high-elevation grid with high runoff
    const g1 = makeSyntheticGrid(128, 128);
    for (let i = 0; i < g1.elev.length; i++) {
        g1.elev[i] += 4000;
        g1.runoff[i] *= 8;
    }
    mesoWasm.runMesoErode(g1.elev, g1.runoff, g1.sinkMask, 128, 128, { iterations: 4 });

    // Call 2: smaller low-elevation flat grid with zero runoff
    const w2 = 48;
    const h2 = 48;
    const e2 = new Float32Array(w2 * h2).fill(15);
    const r2 = new Float32Array(w2 * h2).fill(0);
    const s2 = new Uint8Array(w2 * h2);
    const wasmOut2 = mesoWasm.runMesoErode(e2, r2, s2, w2, h2, { iterations: 3 });
    const jsOut2 = mesoJs.runMesoErode(e2, r2, s2, w2, h2, { iterations: 3 });

    for (let i = 0; i < w2 * h2; i++) {
        assert.equal(wasmOut2.outElev[i], 15, `dirty elev leaked at cell ${i}`);
        assert.equal(wasmOut2.outOrder[i], 0, `dirty order leaked at cell ${i}`);
        assert.equal(wasmOut2.outElev[i], jsOut2.outElev[i]);
        assert.equal(wasmOut2.outOrder[i], jsOut2.outOrder[i]);
    }

    // Call 3: back to 128×128 fresh synthetic grid must match fresh JS run
    const g3 = makeSyntheticGrid(128, 128);
    const wasmOut3 = mesoWasm.runMesoErode(g3.elev, g3.runoff, g3.sinkMask, 128, 128, { iterations: 3 });
    const jsOut3 = mesoJs.runMesoErode(g3.elev, g3.runoff, g3.sinkMask, 128, 128, { iterations: 3 });
    let maxDiff3 = 0;
    for (let i = 0; i < g3.elev.length; i++) {
        const d = Math.abs(wasmOut3.outElev[i] - jsOut3.outElev[i]);
        if (d > maxDiff3) maxDiff3 = d;
        assert.equal(wasmOut3.outOrder[i], jsOut3.outOrder[i]);
    }
    assert.ok(maxDiff3 < 0.05, `post-dirty maxDiff=${maxDiff3}`);
});

test("meso_erode: Missing-export and runtime trap degrade cleanly to JS fallback", () => {
    const W = 32;
    const H = 32;
    const { elev, runoff, sinkMask } = makeSyntheticGrid(W, H);
    const meso = loadMesoTerrain(false);
    const expected = meso.runMesoErode(elev, runoff, sinkMask, W, H, { iterations: 3 });

    // 1. Stale WASM instance missing meso_* exports
    const staleInstance = { exports: { memory: new WebAssembly.Memory({ initial: 1 }) } };
    assert.equal(meso.bindMesoErode(staleInstance), false);
    assert.equal(meso.isWasmBound(), false);
    const afterStale = meso.runMesoErode(elev, runoff, sinkMask, W, H, { iterations: 3 });
    assert.deepEqual(Array.from(afterStale.outElev), Array.from(expected.outElev));
    assert.deepEqual(Array.from(afterStale.outOrder), Array.from(expected.outOrder));

    // 2. WASM instance that traps during meso_run (simulating panic="abort")
    const mem = new WebAssembly.Memory({ initial: 4 });
    let trapCalls = 0;
    const trappingInstance = {
        exports: {
            memory: mem,
            meso_prepare: () => 1,
            meso_buffer: (slot) => (slot+1) * W * H * 4,
            meso_run: () => {
                trapCalls++;
                throw new WebAssembly.RuntimeError("unreachable");
            }
        }
    };
    // Old five-slot kernels cannot provide the downstream raster.
    const old = { exports: { ...trappingInstance.exports, meso_buffer: slot => slot<5 ? (slot+1)*W*H*4 : 0 } };
    assert.equal(meso.bindMesoErode(old), true);
    assert.deepEqual(meso.runMesoErode(elev,runoff,sinkMask,W,H,{iterations:3}).receiver,expected.receiver);
    assert.equal(meso.isWasmBound(), false);
    assert.equal(trapCalls, 0);
    assert.equal(meso.bindMesoErode(trappingInstance), true);
    assert.equal(meso.isWasmBound(), true);

    const afterTrap = meso.runMesoErode(elev, runoff, sinkMask, W, H, { iterations: 3 });
    assert.equal(trapCalls, 1, "trapping WASM should be attempted once");
    assert.equal(meso.isWasmBound(), false, "trapped WASM must be unbound immediately");
    assert.deepEqual(Array.from(afterTrap.outElev), Array.from(expected.outElev));
    assert.deepEqual(Array.from(afterTrap.outOrder), Array.from(expected.outOrder));

    // Subsequent call must stay on JS fallback without touching trappingInstance
    meso.runMesoErode(elev, runoff, sinkMask, W, H, { iterations: 3 });
    assert.equal(trapCalls, 1);
});

test("MesoTerrain cache: Chunk boundary continuity, longitude wrap, LRU cap, and 384×384 WASM timing", () => {
    const meso = loadMesoTerrain(true);
    const W = 64;
    const H = 32;
    const N = W * H;
    const elev = new Float32Array(N);
    const strike = new Float32Array(N);
    const tectonicActivity = new Float32Array(N);
    const localRunoff = new Float32Array(N);
    const orographicWet = new Float32Array(N);
    const aggradation = new Float32Array(N);
    const fans = new Float32Array(N);

    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const i = y * W + x;
            const lon = (x / W) * Math.PI * 2;
            const lat = ((y + 0.5) / H - 0.5) * Math.PI;
            // Periodic in X so longitude seam at x=0/W is smooth land mountain
            const h = 950 + 550 * Math.cos(lon) * Math.cos(lat) + 320 * Math.sin(lon * 2 + lat * 2);
            // Put ocean band in the far south-east corner (x in 36..52, y in 22..31)
            const isOcean = x >= 36 && x <= 52 && y >= 22;
            elev[i] = isOcean ? -200 : h;
            strike[i] = 0.6;
            tectonicActivity[i] = 0.7;
            localRunoff[i] = 1.1;
            orographicWet[i] = 0.4;
            aggradation[i] = 0.1;
            fans[i] = 0.05;
        }
    }

    const valleyKit = {
        near: (gx, gy) => Math.abs(gy - 14.5) < 1.5 && gx >= 8 && gx <= 26,
        apply: (gx, gy, e) => {
            const d = Math.abs(gy - 14.5);
            if (d < 0.6 && gx >= 8 && gx <= 26) {
                return Math.max(10, e - (1 - d / 0.6) * 45);
            }
            return e;
        }
    };

    const cache = meso.createCache(
        { W, H, elev, seed: 42 },
        { strike, tectonicActivity, localRunoff, orographicWet, aggradation, fans },
        valleyKit,
        { maxChunks: 4 }
    );

    // 1. Continuity across internal chunk boundary gx = 16
    const eps = 1 / 64;
    let maxSeamJumpX = 0;
    for (let gy = 4; gy <= 20; gy += 0.5) {
        const left = meso.sampleMeso(cache, 16 - eps, gy);
        const right = meso.sampleMeso(cache, 16 + eps, gy);
        const jump = Math.abs(right.deltaH - left.deltaH);
        if (jump > maxSeamJumpX) maxSeamJumpX = jump;
        assert.ok(Number.isFinite(left.gradX) && Number.isFinite(left.gradY));
    }
    assert.ok(maxSeamJumpX < 12, `internal X chunk seam jump too large: ${maxSeamJumpX.toFixed(2)} m`);

    // 2. Continuity across longitude wrap seam gx = 0 / W
    let maxWrapJump = 0;
    for (let gy = 4; gy <= 20; gy += 0.5) {
        const a = meso.sampleMeso(cache, 0, gy);
        const b = meso.sampleMeso(cache, W, gy);
        assert.equal(a.deltaH, b.deltaH, "gx=0 and gx=W must be identical");
        assert.equal(a.order, b.order, "gx=0 and gx=W order must be identical");

        const left = meso.sampleMeso(cache, W - eps, gy);
        const right = meso.sampleMeso(cache, eps, gy);
        const jump = Math.abs(right.deltaH - left.deltaH);
        if (jump > maxWrapJump) maxWrapJump = jump;
    }
    assert.ok(maxWrapJump < 12, `longitude wrap seam jump too large: ${maxWrapJump.toFixed(2)} m`);

    // 3. Ocean interior should have zero deltaH
    const oceanSample = meso.sampleMeso(cache, 44.5, 27.5);
    assert.equal(oceanSample.deltaH, 0, "ocean subcells must have deltaH = 0");

    // 4. LRU eviction cap (maxChunks = 4)
    for (const [gx, gy] of [
        [8, 8],
        [24, 8],
        [40, 8],
        [56, 8],
        [8, 24],
        [24, 24]
    ]) {
        meso.sampleMeso(cache, gx, gy);
    }
    assert.equal(cache.chunks.size, 4, "LRU cache must enforce maxChunks cap");

    // 5. Benchmark 384×384 Rust WASM run
    const benchGrid = makeSyntheticGrid(384, 384);
    // Warmup
    meso.runMesoErode(benchGrid.elev, benchGrid.runoff, benchGrid.sinkMask, 384, 384, { iterations: 4 });
    const runs = 5;
    const t0 = performance.now();
    for (let r = 0; r < runs; r++) {
        meso.runMesoErode(benchGrid.elev, benchGrid.runoff, benchGrid.sinkMask, 384, 384, { iterations: 4 });
    }
    const avgWasmMs = (performance.now() - t0) / runs;

    const mesoJs = loadMesoTerrain(false);
    const t1 = performance.now();
    mesoJs.runMesoErode(benchGrid.elev, benchGrid.runoff, benchGrid.sinkMask, 384, 384, { iterations: 4 });
    const jsMs = performance.now() - t1;

    console.log(
        `[MesoTerrain benchmark 384x384, 4 iters] Rust WASM avg=${avgWasmMs.toFixed(2)} ms | JS fallback=${jsMs.toFixed(2)} ms | seamJumpX=${maxSeamJumpX.toFixed(2)} m | wrapJump=${maxWrapJump.toFixed(2)} m`
    );
    assert.ok(avgWasmMs < 500, `384x384 WASM run unexpectedly slow: ${avgWasmMs.toFixed(2)} ms`);
});

test("MesoTerrain: interior samples, feathering and partial chunks match the original sampler", () => {
    const meso = loadMesoTerrain(true);
    const W = 19, H = 17, n = W * H;
    const elev = Float32Array.from({ length: n }, (_, i) => (i * 373 % 2300) - 100);
    const erodibility = Float32Array.from(elev, (_, i) => (i % 11) / 10);
    const localRunoff = Uint8Array.from(elev, (_, i) => (i * 7) % 251);
    const strikeCos2 = Int8Array.from(elev, (_, i) => (i * 53 % 253) - 126);
    const strikeSin2 = Int8Array.from(elev, (_, i) => (i * 17 % 251) - 125);
    const cache = meso.createCache({ W, H, elev, erodibility, seed: 42 }, { localRunoff, strikeCos2, strikeSin2 });
    const coords = [-0.01, 0, 0.125, 0.22, 8.3, 15.749, 15.78, 15.999, 16, 16.2, 16.99, 17, 18.9, 19];
    const samples = [];
    const detail = { deltaH: 0, order: 0, gradX: 0, gradY: 0, valleyOrder: 0 };
    let smoothed = false;
    for (const y of coords) for (const x of coords) {
        const { deltaH, order, gradX, gradY } = meso.sampleMeso(cache, x, y);
        samples.push(deltaH, order, gradX, gradY);
        meso.sampleMeso(cache, x, y, detail);
        assert.deepEqual([detail.deltaH, detail.order, detail.gradX, detail.gradY], [deltaH, order, gradX, gradY]);
        assert.ok(detail.valleyOrder >= 0 && detail.valleyOrder <= 255);
        if (Math.abs(detail.valleyOrder - order) > 0.1) smoothed = true;
    }
    assert.ok(smoothed, "valley profiles must soften the routing grid");
    meso.sampleMeso(cache, 8.3, 8.3, detail, true);
    assert.equal(detail.valleyOrder, 0, "height-only reuse must not retain the previous channel");
    assert.equal(cache.chunks.size, 4);
    const hash = require("node:crypto").createHash("sha256").update(Float64Array.from(samples)).digest("hex");
    assert.equal(hash, "dc863e6ee22d794bbe5e7a4c6b020f7d65e99f246d09e4775359065aa7111982");
});

test("M3: latitude changes D8 direction, WASM and JS agree and row scales reset", () => {
    const W = 7, H = 7, c = 24;
    const z = new Float32Array(W*H).fill(110);
    z[c]=100;
    for (let k=1;k<=3;k++) { z[c+k]=100-4*k; z[c+k*W]=100-6*k; }
    const flow = new Float32Array(W*H).fill(1), fixed = new Uint8Array(W*H);
    const wasm = loadMesoTerrain(true), js = loadMesoTerrain(false);
    for(const rowCos of [new Float32Array(H).fill(0.4), undefined]) {
        const a = wasm.runMesoErode(z,flow,fixed,W,H,{rowCos});
        const b = js.runMesoErode(z,flow,fixed,W,H,{rowCos});
        assert.equal(a.receiver[c],rowCos?c+1:c+W);
        assert.deepEqual(a.receiver,b.receiver);
        assert.deepEqual(a.outOrder,b.outOrder);
        assert.ok(a.outElev.every((v,i)=>Math.abs(v-b.outElev[i])<0.01));
        assert.ok(wasm.isWasmBound());
    }
});

test("M3: Hydro crossing survives separate chunks, wrap, tile split and LOD; lakes stay fixed", () => {
    const W = 64, H = 32, n=W*H, mt=loadMesoTerrain(true);
    for (const edge of [16,0]) {
        const elev=new Float32Array(n), down=new Int32Array(n).fill(-1), q=new Float32Array(n);
        const lake=new Uint8Array(n), lakeLv=new Float32Array(n);
        for(let i=0;i<n;i++) elev[i]=30000-800*((i-edge+W+32)%W)+300*Math.abs(Math.floor(i/W)-12);
        const start = 12*W+(edge+W-1)%W;
        q[start]=120;
        down[start]=12*W+edge;
        lake[10*W+edge+2]=1;
        lakeLv[10*W+edge+2]=123;
        const cache=mt.createCache({W,H,elev,lake,lakeLv,down,q,cellKm:32},
            { localRunoff:new Uint8Array(n),tectonicActivity:new Uint8Array(n),aggradation:new Uint8Array(n).fill(255) });
        assert.equal(mt.sampleMeso(cache,edge+2.5,10.5).deltaH,0);
        mt.sampleMeso(cache,edge,12.5);
        const a=cache.chunks.get(Math.floor(((edge+W-1)%W)/16)), b=cache.chunks.get(edge/16);
        const p=a.order.findIndex((v,i)=>i%256===255 && v>150);
        assert.ok(p>=0);
        const dy=Math.round(a.step[p]/mt.PAD_SIZE);
        assert.equal(a.step[p]-dy*mt.PAD_SIZE,1);
        assert.equal(b.order[p-255+dy*256],a.order[p]);
        // Follow the same broad valley on both sides of an internal face and the world seam.
        const center = (Math.floor(p / 256) + 0.5 + dy * 0.5) / 16;
        const profile = (x, y, fast) => mt.sampleMeso(cache, x, y, { valleyProfile: 0 }, fast).valleyProfile;
        for (const fast of [true, false]) {
            const left = profile(edge - 1e-6, center, fast);
            const right = profile(edge + 1e-6, center, fast);
            assert.ok(left > 0.25 && Math.abs(left - right) < 0.001, 'valley profile must cross the seam');
            assert.equal(profile(edge + 2.5, 10.5, fast), 0);
        }
        const s=0.005;
        const mask=mt.streamMask(cache,edge-0.5,12,s,200,200);
        assert.ok(mask.some(v=>v>100));
        for(const side of [0,1]){
            const part=mt.streamMask(cache,edge-0.5+side*100*s,12,s,100,200);
            assert.ok(part.every((v,i)=>v===mask[Math.floor(i/100)*200+side*100+i%100]));
        }
        assert.ok(!mt.streamMask(cache,edge-0.5,12,0.03,50,50).some(Boolean));
    }
});

test("M3.1: planar flow stays invisible, incised parallel valleys survive", () => {
    const mt=loadMesoTerrain(true), w=256, n=w*w;
    const sink=new Uint8Array(n), rain=new Float32Array(n).fill(1);
    for(let y=0;y<w;y++) sink[y*w+200]=1;
    for(const incised of [false,true]){
        const z=Float32Array.from({length:n},(_,i)=>180-0.5*(i%w)+(incised?2*Math.abs((Math.floor(i/w)%32)-16):0));
        const result=mt.runMesoErode(z,rain,sink,w,w);
        const final=mt.runMesoErode(result.outElev,rain,sink,w,w,{iterations:0});
        assert.deepEqual(result.receiver,final.receiver);
        const net=mt.extractChannels(result.outElev,result.receiver,w,1.15,new Float32Array(w).fill(1),new Float32Array(n).fill(.01),new Float32Array(n));
        const rows=[];
        for(let y=32;y<224;y++) if(net.channel[y*w+150]) rows.push(y);
        assert.deepEqual(rows,incised?[48,80,112,144,176,208]:[]);
        if(incised) for(const y of rows) for(let x=150;x<200;x++) assert.ok(net.channel[y*w+x]);
    }
});

test("M3.1: physical catchment and discharge respect latitude, tributaries raise Strahler rank", () => {
    const mt=loadMesoTerrain(false), w=11, n=w*w;
    const r=new Int32Array(n).fill(-1), z=new Float32Array(n).fill(100);
    const q=new Float32Array(n), ports=new Float32Array(n);
    for(const i of [48,50]) {r[i]=60; z[i]=80; ports[i]=2;}
    r[60]=71; z[60]=70; z[71]=60;
    q[60]=0.5;
    const net=mt.extractChannels(z,r,w,2,new Float32Array(w).fill(.5),q,ports);
    assert.equal(net.area[60],6);
    assert.equal(net.discharge[60],4.5);
    assert.equal(net.strahler[60],2);
});

test("M3.2: stored cross-section follows the drawn bend and never stacks at a confluence", () => {
    const mt = loadMesoTerrain(true);
    const W = 16, H = 16, elev = new Float32Array(W * H).fill(500);
    const owner = {}, world = { owner, W, H, elev, cellKm: 16 };
    const cache = mt.createCache(world);
    const id = 128 * 256 + 128;
    const line = (from, y) => [from, id + 1, 180, 800, 100,
        128 * 256 + 128, y * 256 + 128, 128 * 256 + 192, y * 256 + 155,
        129 * 256, 128 * 256 + 192, 129 * 256 + 64, 128 * 256 + 155, 129 * 256 + 128, 128 * 256 + 128];
    const ground = [];
    for (let y = 124; y < 133; y++)
        for (let x = 124; x < 133; x++) ground.push(y * 256 + x, 12, 0);
    owner.meso.blocks[0] = {
        lines: Int32Array.from([...line(id, 128), ...line(id - 256, 127)]),
        ground: Int32Array.from(ground)
    };
    const sample = dy => mt.sampleMeso(cache, 129 / 16, (128.75 + dy) / 16).deltaH;
    assert.equal(sample(0), -2);
    assert.ok(sample(0.2) > -2 && sample(0.2) < 6);
    assert.equal(sample(0.8), 6);
    // Both the full sampler and the height-only interior path must visit overlapping beds.
    for (const dy of [-1, -0.75, -0.2, 0, 0.2, 0.8, 1]) {
        assert.equal(mt.sampleMeso(cache, 129 / 16, (128.75 + dy) / 16, undefined, true).deltaH, sample(dy));
    }
    // The wider valley tracks the same curve even outside the riverbed, without
    // changing the bed depth, double-counting a junction or retaining a previous hit.
    const out = { valleyProfile: 0 };
    for (const heightOnly of [true, false]) {
        for (const [x, y] of [[128.5, 128.5], [129, 128.75], [129.5, 128.5]]) {
            mt.sampleMeso(cache, x / 16, y / 16, out, heightOnly);
            assert.equal(out.valleyProfile, 1);
        }
        mt.sampleMeso(cache, 129 / 16, 129.55 / 16, out, heightOnly);
        assert.equal(out.deltaH, 6);
        assert.ok(out.valleyProfile > 0 && out.valleyProfile < 1);
        mt.sampleMeso(cache, 129 / 16, 131 / 16, out, heightOnly);
        assert.equal(out.valleyProfile, 0);
    }
    const { pages, heads, links } = cache.chunks.get(0).beds;
    assert.ok(pages.byteLength + heads.byteLength + links.byteLength < 8192, 'two rivers need only local pages');
    const mask = mt.streamMask(cache, 129 / 16 - 0.0105, 128.75 / 16 - 0.0105, 0.001, 21, 21);
    assert.equal(mask[10 * 21 + 10], 255);
    assert.equal(sample(0), -2);
    assert.ok(elev.every(value => value === 500));
});
