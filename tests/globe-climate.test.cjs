'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const esbuild = require('esbuild');

const G = {};
for (const name of ['noise-core', 'noise', 'climate', 'render']) {
    const code = fs.readFileSync(require.resolve('../site/engine/core/' + name + '.js'), 'utf8');
    new Function('self', code)(G);
}
const parts = ['04', '06']
    .map((part) => fs.readFileSync(require.resolve('../src/sim/parts/worker/' + part + '-body.ts'), 'utf8'))
    .join('\n');
const loader = new Function(
    'world',
    'GWor',
    'inWorker',
    esbuild.transformSync(parts, { loader: 'ts' }).code + '\nreturn { handle, globeAssets, globeClimate };'
);
const { globeClimate } = loader(null, G, false);

function simulation() {
    const scope = { ...G };
    for (const name of ['planet', 'climate-normals', 'world-snapshot']) {
        const code = fs.readFileSync(require.resolve('../site/engine/core/' + name + '.js'), 'utf8');
        new Function('self', code)(scope);
    }
    const climate = ['00-head.part.js', '01-body.ts', '02-body.ts', '03-body.ts', '99-tail.part.js']
        .map((name) => fs.readFileSync(require.resolve('../src/sim/parts/climate/' + name), 'utf8'))
        .join('\n');
    new Function('self', esbuild.transformSync(climate, { loader: 'ts' }).code)(scope);
    return scope;
}

function fixture(W = 8, H = 4, cW = W, cH = H) {
    const n = W * H;
    const series = (values) => values.map((v) => new Float32Array(cW * cH).fill(v));
    return {
        cfg: { seed: 1, radius: 6371 },
        P: { W, H, elev: new Float32Array(n).fill(100) },
        Cl: {
            Ts: null,
            Ps: null,
            veg: new Uint8Array(n).fill(210),
            biome: new Uint8Array(n).fill(4),
            snow: new Uint8Array(n)
        },
        Hy: {
            lake: new Uint8Array(n),
            lakeLv: new Float32Array(n),
            wetland: new Uint8Array(n),
            deltaSoft: new Float32Array(n)
        },
        K: {
            cW,
            cH,
            T0: series([7, 21, 8, -12]),
            Ps: series([180, 320, 170, 120]),
            U: series([3, -4, 5, -6]),
            V: series([-2, 3, -4, 5])
        }
    };
}

function rgba({ width, height, surface, air }, i, s, sky = false) {
    const p = (s * width * height + i) * 4;
    return [...(sky ? air : surface).subarray(p, p + 4)];
}

test('球体气候 · 平流水汽在 JS、WASM 与快照中一致，不改变原有四季气候和降水', async () => {
    const { Climate, Planet, WorldSnapshot } = simulation();
    const world = fixture(36, 18);
    const { W, H } = world.P;
    const cfg = { ...world.cfg, seed: 17, flux: 1361, tilt: 23.44, tempBias: 0, moisture: 1, yearDays: 365, day: 24 };
    const planet = {
        W,
        H,
        cW: W,
        cH: H,
        C: Planet.grid(W, H),
        elev: Float32Array.from({ length: W * H }, (_, i) => Math.cos(i * 0.3) * 2400 - 900),
        downsample: Planet.downsample,
        upsample: Planet.upsample
    };
    // 这个小格网在驱动和终态阶段使用相同分辨率，只有终态额外采集显示字段。
    const run = (drivingOnly = false) => Climate.simulate(planet, cfg, () => {}, drivingOnly);
    const baseline = run(true);
    assert.equal(baseline.vapour, undefined);
    const js = run();
    const { vapour, ...rest } = js;
    assert.deepEqual(rest, baseline);
    assert.equal(vapour.length, 4);
    for (const field of vapour) {
        assert.ok(field instanceof Uint8Array);
        assert.equal(field.length, W * H);
        assert.ok(Math.max(...field) - Math.min(...field) > 64);
    }
    assert.notDeepEqual(vapour[1], vapour[3]);
    const bytes = fs.readFileSync(require.resolve('../site/engine/app/terrain-analysis.wasm'));
    const wasm = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
    let passes = 0;
    Climate.bindAdvect({
        exports: {
            ...wasm,
            adv_iterate(steps) {
                passes++;
                return wasm.adv_iterate(steps);
            }
        }
    });
    assert.deepEqual(run(), js);
    assert.equal(passes, 4);
    const restore = async (K) => (await WorldSnapshot.deserialize(await WorldSnapshot.serialize({ K }))).K;
    const current = await restore(js),
        old = await restore(baseline);
    assert.deepEqual(current.vapour, vapour);
    assert.equal(old.vapour, undefined);
    world.P.elev = planet.elev;
    const fromSnapshot = globeClimate({ ...world, K: current });
    assert.deepEqual(fromSnapshot, globeClimate({ ...world, K: js }));
    const fallback = globeClimate({ ...world, K: old });
    assert.deepEqual(fromSnapshot.surface, fallback.surface);
    assert.notDeepEqual(fromSnapshot.air, fallback.air);
    assert.deepEqual(globeClimate({ ...world, K: { ...current, vapour: vapour.slice(1) } }), fallback);
});

test('球体气候 · 仅改变平流水汽即可改变对应季度云层，零水汽不会误用旧档估算', () => {
    const world = fixture(8, 4, 4, 2);
    const fallback = globeClimate(world);
    world.K.vapour = [0, 255, 0, 255].map((v) => new Uint8Array(8).fill(v));
    const current = globeClimate(world);
    for (let s = 0; s < 4; s++) {
        const a = rgba(fallback, 0, s, true);
        const b = rgba(current, 0, s, true);
        assert.ok(Math.abs(b[0] - (0.25 * a[0] + 0.75 * world.K.vapour[s][0])) <= 1);
        assert.deepEqual(b.slice(1), a.slice(1));
    }
    assert.deepEqual(current.surface, fallback.surface);
});

test('球体气候 · 释放细格后按原模拟格心重建，方向、日界线与四季顺序正确，传输不分离原世界', () => {
    const world = fixture(8, 4, 4, 2);
    const { P, K } = world;
    for (let s = 0; s < 4; s++) {
        K.T0[s].fill([8, -12, 7, 21][s], 4);
        K.U[s][3] = -9;
        K.V[s][7] = 8;
    }
    const original = structuredClone(world);
    const { handle } = loader(world, G, false);
    let result;
    handle({ type: 'globeAssets', w: 16, h: 8, id: 8 }, (msg, buffers) => {
        result = structuredClone(msg, { transfer: buffers });
        if (msg.climate) {
            assert.equal(msg.climate.surface.byteLength, 0);
            assert.equal(msg.climate.air.byteLength, 0);
        }
    });
    assert.equal(result.type, 'globeAssets', result.message);
    const { climate: c } = result;
    assert.equal(c.width, P.W);
    assert.equal(c.height, P.H);
    assert.equal(c.surface.byteLength, 16 * P.W * P.H);
    assert.equal(c.air.byteLength, c.surface.byteLength);
    assert.ok(rgba(c, 0, 3)[0] > 180 && rgba(c, 0, 1)[0] === 0);
    assert.ok(rgba(c, 31, 1)[0] > 180 && rgba(c, 31, 3)[0] === 0);
    for (let s = 0; s < 4; s++) {
        for (const i of [0, 7, 8, 22, 31]) {
            const row = G.Render.sampleRow(Math.floor(i / P.W) + 0.5, P.H, K.cW, K.cH);
            const component = (a) => Math.round(128 + 4 * G.Render.sampleGrid(a[s], (i % P.W) + 0.5, P.W, row, K.cW));
            assert.deepEqual(rgba(c, i, s, true).slice(2), [component(K.U), component(K.V)]);
        }
    }
    assert.deepEqual(world, original);
    assert.deepEqual(globeClimate(world), c);
});

test('球体气候 · 雪源、海拔递减、融雪、冰川与淡咸水冻结分别计算', () => {
    const world = fixture();
    world.P.elev.set([100, 3300, 3600, -500, 0, -500]);
    world.Cl.snow.set([1, 1, 2, 3, 0, 4]);
    world.Hy.lake[4] = 1;
    world.Hy.lakeLv[4] = 1;
    world.K.T0[3].fill(-6);
    for (const rain of world.K.Ps) rain[6] = 0;
    const c = globeClimate(world);
    assert.equal(rgba(c, 0, 1)[0], 0);
    assert.ok(rgba(c, 1, 1)[0] > 200);
    assert.ok(rgba(c, 2, 1)[1] > 200 && rgba(c, 2, 1)[1] < rgba(c, 2, 3)[1]);
    assert.equal(rgba(c, 2, 1)[2], 128);
    assert.ok(rgba(c, 4, 3)[1] > rgba(c, 3, 3)[1] && rgba(c, 3, 3)[1] > 0);
    assert.deepEqual(rgba(c, 3, 1), [0, 0, 128, 128]);
    assert.ok(rgba(c, 5, 1)[1] > 180);
    assert.equal(rgba(c, 6, 3)[0], 0);
});

test('球体气候 · 主河取最大流量不叠加，湿地响应雨旱，落叶林季节差大于常绿林', () => {
    const world = fixture();
    for (const t of world.K.T0) t.fill(23);
    [200, 850, 80, 0].forEach((mm, s) => world.K.Ps[s].fill(mm));
    world.Hy.wetland[1] = 1;
    world.Hy.deltaSoft[2] = 0.75;
    world.Cl.biome[4] = 11;
    const main = [0.5, 0.5, 100, 100, 20, 100, 180];
    world.Hy.rivers = {
        pts: Float32Array.from([...main, 0.5, 0.5, 22, 22, 44, 22, 0, ...main]),
        cells: Int32Array.of(0, 0, 0)
    };
    const c = globeClimate(world);
    const wet = (i, s) => rgba(c, i, s)[3];
    assert.ok(wet(0, 1) < 128 && wet(0, 3) > 128);
    assert.ok(wet(1, 1) > 128 && wet(1, 3) < 128);
    assert.ok(wet(2, 1) > 128 && wet(2, 3) < 128);
    assert.ok(wet(3, 1) > 128 && wet(3, 1) <= 137);
    assert.ok(wet(3, 3) < 128 && wet(3, 3) >= 119);
    const green = (i, s) => rgba(c, i, s)[2];
    assert.ok(green(3, 1) > 128 && green(3, 3) < 128);
    assert.ok(Math.abs([0, 1, 2, 3].reduce((sum, s) => sum + green(3, s), 0) - 512) <= 2);
    assert.ok(green(3, 1) - green(3, 3) > green(4, 1) - green(4, 3));
    assert.ok(rgba(c, 1, 1, true)[0] > rgba(c, 1, 3, true)[0]);
    world.Hy.rivers = { pts: Float32Array.from(main), cells: Int32Array.of(0) };
    assert.deepEqual(globeClimate(world), c);
});

test('球体气候 · 全年水热相同的冰原没有虚假的季节性增厚，海洋丰枯保持中性', () => {
    const world = fixture();
    world.Cl.snow.fill(2);
    world.P.elev[0] = -600;
    for (const t of world.K.T0) t.fill(-12);
    for (const rain of world.K.Ps) rain.fill(40);
    world.K.Ps[1][0] = 700;
    const c = globeClimate(world);
    assert.ok(rgba(c, 3, 0)[0] > 200);
    for (let s = 0; s < 4; s++) {
        assert.deepEqual(rgba(c, 3, s), rgba(c, 3, 0));
        assert.equal(rgba(c, 0, s)[3], 128);
    }
});

test('球体气候 · 迎风坡抬升增强凝结，北风分量按向北为正，极端风速饱和不回绕', () => {
    const world = fixture();
    world.cfg.radius = 16;
    world.P.elev[1] = 1800;
    world.P.elev[7] = 1800;
    for (const rain of world.K.Ps) rain.fill(180);
    for (const temp of world.K.T0) temp.fill(15);
    [4, -4, 0, 0].forEach((v, s) => world.K.U[s].fill(v));
    [0, 0, 4, -4].forEach((v, s) => world.K.V[s].fill(v));
    world.K.U[0][16] = 100;
    world.K.V[0][16] = -100;
    const c = globeClimate(world);
    const sky = (i, s) => rgba(c, i, s, true);
    assert.ok(sky(2, 1)[1] > sky(2, 0)[1]);
    assert.ok(sky(9, 2)[1] > sky(9, 3)[1]);
    assert.deepEqual(sky(16, 0).slice(2), [255, 0]);
});

test('球体气候 · 动态图保留冰下岩底和液态水，缺字段的旧存档沿用静态冰盖', () => {
    const world = fixture();
    const { globeAssets } = loader(world, G, false);
    world.Cl.snow.fill(2);
    world.Cl.biome.fill(0);
    const ground = globeAssets(8, 4);
    assert.ok(ground.albedo[0] < 180 && ground.terrain.colors[0] < 180);
    world.P.elev.fill(-900);
    world.Cl.snow.fill(4);
    const ocean = globeAssets(8, 4);
    assert.deepEqual([...ocean.water.slice(0, 4)], [255, 255, 255, 255]);
    assert.equal(ocean.terrain.colors[3], 0);
    assert.ok(ocean.terrain.colors[0] < 50);
    world.K.Ps[2] = new Float32Array(2);
    const old = globeAssets(8, 4);
    assert.equal(old.climate, undefined);
    assert.equal(old.water[0], 0);
    assert.equal(old.albedo[0], 226);
    assert.deepEqual([...old.terrain.colors.slice(0, 4)], [226, 233, 240, 0]);
    delete world.K;
    delete world.Cl.snow;
    assert.equal(globeAssets(8, 4).climate, undefined);
});

test('球体气候 · 超大世界四季缓冲合计限制为 16 MiB，细河降采样后仍保留季节性', () => {
    const world = fixture(1025, 513, 2, 1);
    world.Hy.rivers = { pts: Float32Array.of(512.5, 0.5, 100, 100, 200, 100, 0), cells: Int32Array.of(512) };
    const c = globeClimate(world);
    assert.equal(c.width, 1024);
    assert.equal(c.height, 512);
    assert.equal(c.air.byteLength + c.surface.byteLength, 16 * 1024 * 1024);
    const i = Math.floor((512.5 * 1024) / 1025);
    assert.ok(rgba(c, i, 1)[3] > 190 && rgba(c, i, 3)[3] < 65);
});
