'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const esbuild = require('esbuild');

const source = fs.readFileSync(require.resolve('../src/sim/meso-terrain.ts'), 'utf8');
const code = esbuild.transformSync(source, { loader: 'ts', target: 'es2022' }).code;
const wasm = new WebAssembly.Module(fs.readFileSync(require.resolve('../site/engine/app/terrain-analysis.wasm')));

function load(native = true) {
    const scope = {};
    new Function('self', code.replace('G.MesoTerrain = api;', 'G.MesoTerrain = { ...api, sedimentTransport };'))(scope);
    const mt = scope.MesoTerrain;
    if (native) assert.ok(mt.bindMesoErode(new WebAssembly.Instance(wasm)));
    return mt;
}

function balanced(b) {
    for (const [name, value] of Object.entries(b)) {
        assert.ok(Number.isFinite(value), name);
        if (name !== 'diffusionRoundoffM3') assert.ok(value >= 0, name);
    }
    const supply = b.erodedM3 + b.importedM3;
    const final = b.depositedM3 + b.outletM3 + b.exportedM3 + b.suspendedM3;
    assert.ok(Math.abs(supply - final) < Math.max(1, supply) * 1e-10, JSON.stringify(b));
}

test('输沙 · 跨纬度汇流按体积守恒，坡降变缓处沉积，湖面不抬升', () => {
    const mt = load(false);
    const w = mt.PAD_SIZE;
    const world = { W: 16, H: 16, cellKm: 16, elev: new Float32Array(256) };
    const cache = mt.createCache(world, null, null, { diffCoeff: 0 });
    const { padInitElev: bed, padSinkMask: sink } = cache;
    const q = new Float32Array(w * w);
    const receiver = new Int32Array(w * w).fill(-1);
    const cos = new Float32Array(w).fill(1);
    sink.fill(1);
    const upstream = w * 90 + 100,
        inflow = upstream + 2;
    const flat = upstream + w + 1,
        lake = flat + w;
    cos[90] = 0.5;
    bed[upstream] = 150;
    bed[inflow] = 140;
    bed[flat] = 110;
    bed[lake] = 109.99;
    for (const i of [upstream, inflow, flat]) {
        q[i] = 1;
        sink[i] = 0;
        receiver[i] = i === flat ? lake : flat;
    }
    const solve = mt.sedimentTransport(cache, 0, 0, cos, q);
    const incised = bed.slice();
    incised[upstream] -= 5;
    incised[inflow] -= 7;
    solve.step(solve.start, incised, receiver);
    balanced(solve.budget);
    assert.equal(solve.budget.erodedM3, 6e6);
    assert.equal(solve.budget.depositedM3, (incised[flat] - 110) * 1e6);
    assert.ok(incised[flat] > 110 && incised[flat] < incised[inflow]);
    assert.equal(incised[lake], bed[lake]);
    assert.ok(solve.budget.outletM3 > 0);
    // Do not re-inject the load when FastScape rebuilds its routing next pass.
    const totals = { ...solve.budget };
    solve.step(incised, incised.slice(), receiver);
    assert.deepEqual(solve.budget, totals);
});

test('输沙 · 对角跨块仅有两个所有者，残块与近海低地不重复扣砂', () => {
    const mt = load(false);
    const W = 17,
        H = 17,
        n = W * H;
    const down = new Int32Array(n).fill(-1),
        q = new Float32Array(n);
    down[15 * W + 15] = 16 * W + 16;
    q[15 * W + 15] = 1;
    const cache = mt.createCache({ W, H, down, q, elev: new Float32Array(n), cellKm: 16 }, null, null);
    const cos = new Float32Array(mt.PAD_SIZE).fill(1);
    const water = new Float32Array(mt.PAD_SIZE ** 2);
    function solve(x0, y0, donor = 30) {
        const { padInitElev: bed, padSinkMask: sink } = cache;
        const x = (16 + mt.HALO_CELLS - x0) * mt.SUB;
        const y = (16 + mt.HALO_CELLS - y0) * mt.SUB;
        const r = y * mt.PAD_SIZE + x,
            p = r - mt.PAD_SIZE - 1;
        sink.fill(1);
        sink[p] = sink[r] = 0;
        bed[p] = donor;
        bed[r] = 0.01;
        const run = mt.sedimentTransport(cache, x0, y0, cos, water);
        run.step(run.start, run.start.slice(), new Int32Array(water.length).fill(-1));
        balanced(run.budget);
        return run.budget;
    }
    const a = solve(0, 0),
        b = solve(16, 16);
    assert.equal(a.outgoingM3s, 1);
    assert.equal(b.incomingM3s, 1);
    assert.ok(a.exportedM3 > 0);
    assert.equal(a.exportedM3, b.importedM3);
    for (const side of [solve(0, 16), solve(16, 0)]) {
        assert.equal(side.incomingM3s + side.outgoingM3s, 0);
        assert.equal(side.importedM3 + side.exportedM3, 0);
    }
    assert.equal(solve(0, 0, 0.02).exportedM3, 0);
});

function domain(mt, edge = 16, { rock = 1, rain = 167, flow = 12, iter = 2 } = {}) {
    const W = 39,
        H = 25,
        n = W * H;
    const elev = Float32Array.from({ length: n }, (_, i) => {
        const dx = (((i % W) - edge + W + 19) % W) - 19;
        return 6500 - dx * 1200 + 260 * Math.abs(Math.floor(i / W) - 10);
    });
    const down = new Int32Array(n).fill(-1),
        q = new Float32Array(n);
    const from = 10 * W + ((edge + W - 1) % W);
    down[from] = 10 * W + edge;
    q[from] = flow;
    const lake = new Uint8Array(n),
        lakeLv = new Float32Array(n);
    lake[down[from] + 3] = 1;
    lakeLv[down[from] + 3] = 80;
    return mt.createCache(
        {
            W,
            H,
            elev,
            lake,
            lakeLv,
            q,
            down,
            cellKm: 16,
            seed: 111,
            erodibility: new Float32Array(n).fill(rock)
        },
        {
            localRunoff: new Uint8Array(n).fill(rain),
            tectonicActivity: new Uint8Array(n),
            aggradation: new Uint8Array(n).fill(255)
        },
        null,
        { maxChunks: 4, iterations: iter }
    );
}

test('输沙 · 分块和日界线共用同一笔父河段通量，换访问顺序与淘汰重建保持逐点一致', () => {
    const mt = load();
    for (const edge of [16, 0]) {
        const a = domain(mt, edge),
            b = domain(mt, edge);
        const left = edge || a.W;
        const from = Math.floor((left - 1) / 16),
            to = edge / 16;
        const read = (c, x) => mt.sampleMeso(c, x, 10.44);
        read(a, left - 1);
        read(a, edge + 1);
        read(b, edge + 1);
        read(b, left - 1);
        const sender = a.chunks.get(from),
            receiver = a.chunks.get(to);
        for (const chunk of [sender, receiver]) {
            balanced(chunk.sediment);
            assert.ok(chunk.sediment.depositedM3 > 0);
            assert.deepEqual(chunk, b.chunks.get(chunk.cx));
        }
        assert.equal(sender.sediment.outgoingM3s, 12);
        assert.equal(receiver.sediment.incomingM3s, 12);
        assert.ok(sender.sediment.exportedM3 > 0);
        assert.equal(sender.sediment.exportedM3, receiver.sediment.importedM3);
        assert.ok(Math.abs(read(a, left - 1e-7).deltaH - read(a, edge + 1e-7).deltaH) < 0.01);
        assert.equal(mt.sampleMeso(a, edge + 3.5, 10.5).deltaH, 0);
        if (edge === 0) {
            for (const [x, y] of [
                [10, 20],
                [20, 20],
                [35, 20],
                [20, 8]
            ])
                mt.sampleMeso(a, x, y);
            assert.ok(!a.chunks.has(from));
            read(a, left - 1);
            assert.deepEqual(a.chunks.get(from), sender);
        }
        assert.ok(mt.isWasmBound());
    }
});

test('输沙 · 干旱零供沙、湿润岩性差异和 WASM/JS 一致性', () => {
    const mt = load();
    function run(api, opts) {
        const cache = domain(api, 16, { flow: 0, iter: 1, ...opts });
        api.sampleMeso(cache, 11, 10);
        const chunk = cache.recent;
        balanced(chunk.sediment);
        return chunk;
    }
    const dry = run(mt, { rain: 0 });
    assert.equal(dry.sediment.erodedM3, 0);
    assert.equal(dry.sediment.depositedM3, 0);
    const hard = run(mt, { rock: 0.45 }),
        soft = run(mt, { rock: 1.35 });
    assert.ok(hard.sediment.erodedM3 > 0);
    assert.ok(soft.sediment.erodedM3 > hard.sediment.erodedM3);
    assert.notDeepEqual(soft.deltaH, hard.deltaH);
    assert.ok(mt.isWasmBound());
    assert.deepEqual(run(load(false), { rock: 1.35 }), soft);
});
