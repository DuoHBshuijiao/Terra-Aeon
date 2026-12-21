'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
global.self = global.window = global;
require('../site/engine/app/config.js');
require('../site/engine/core/military.js');
require('../site/engine/core/soil.js');
global.HumanRules = { VERSION: 'test' };
global.Climate = { KOPPEN: Array.from({ length: 30 }, () => ['Cfb']) };

const W = 32,
    H = 16,
    N = W * H,
    center = W * 8 + 14;
const f = (value = 0) => new Float32Array(N).fill(value);
const b = (value = 0) => new Uint8Array(N).fill(value);
function world() {
    return {
        cfg: { radius: 220, soilV: 2 },
        P: { W, H, elev: f(150), lithology: b(3), sedimentDepth: f(), erosionRate: f(), glacialErosion: f() },
        Hy: {
            lake: b(),
            q: f(),
            qth: 1,
            down: new Int32Array(N).fill(1),
            filled: f(150),
            wetland: b(),
            deltaSoft: f()
        },
        Cl: {
            Tann: f(15),
            Pann: f(950),
            dryStress: b(30),
            wetStress: b(50),
            thermalStress: b(),
            snow: b(),
            snowLine: f(4800),
            frost: b(),
            koppen: b(9),
            biome: b(4),
            veg: b(120),
            weather: { cW: W, cH: H, U: [f(6)], V: [f()] }
        }
    };
}

test('M5 默认新版，旧链接、无土壤规则链接与旧肥力路径仍可重放', () => {
    const state = Config.defaults();
    assert.equal(state.sv, 2);
    state.requiresLibraries = '0123456789abcdef';
    const w = world();
    for (const version of [undefined, 1, 2]) {
        state.sv = version;
        const replay = Config.decode(Config.encode(state));
        assert.equal(replay.sv, version);
        w.cfg.soilV = version;
        assert.equal(!!Soil.of(w).clay, version === 2);
    }
    assert.equal(Config.decode(Config.encode(state).replace('o=2', 'o=99')), null);
});

test('M5 盛行风跨经线搬运火山灰，干盆与冰缘均供尘，海水不成土', () => {
    const w = world(),
        i = W * 6 + W - 1;
    w.P.volcanoes = [[W - 1, 6]];
    w.P.elev[i] = -50;
    w.Hy.down[center] = -1;
    w.Cl.dryStress[center] = 255;
    w.P.glacialErosion[W * 11 + 12] = 110;
    const s = Soil.of(w);
    assert.equal(s.type[i], 255);
    assert.equal(Soil.sample(w, i), null);
    assert.ok(s.tephra[W * 6] > s.tephra[i - 1]);
    assert.ok(s.loess[center + 1] > 0 && s.loess[W * 11 + 14] > 0);
    assert.ok(Math.abs(s.tephra.reduce((a, v) => a + v, 0) - 3) < 1e-5);
    assert.ok(Math.abs(s.used.reduce((a, v) => a + v, 0) - 1) < 1e-10);
    const reverse = structuredClone(w);
    reverse.Cl.weather.U[0].fill(-6);
    assert.ok(Soil.of(reverse).tephra[i - 1] > s.tephra[i - 1]);
});

test('M5 基岩、再剥蚀和相对雪线分别控制土壤，厚覆被隔离基岩', () => {
    const w = world();
    w.P.lithology[center] = 0;
    w.P.lithology[center + 1] = 1;
    w.P.lithology[center + 2] = 2;
    const s = Soil.of(w);
    assert.ok(s.clay[center + 1] > s.clay[center]);
    assert.ok(s.ph[center + 2] > s.ph[center]);
    const buried = structuredClone(w);
    buried.P.sedimentDepth.fill(2);
    buried.P.erosionRate[center + 2] = 25;
    const a = Soil.of(buried);
    assert.equal(a.clay[center + 1], a.clay[center]);
    assert.ok(a.depth[center + 2] < a.depth[center]);
    const plateau = structuredClone(w);
    plateau.P.elev.fill(3300);
    plateau.Cl.snowLine[center + 1] = 3100;
    const z = Soil.of(plateau);
    assert.equal(z.depth[center], s.depth[center]);
    assert.ok(z.depth[center + 1] < z.depth[center]);
    delete plateau.P.lithology;
    delete plateau.Cl.weather;
    for (const key of ['organic', 'mineral', 'clay', 'salinity'])
        assert.ok(Soil.of(structuredClone(plateau))[key].every((v) => v >= 0 && v <= 1));
});

test('M5 干旱河谷、内流盐洼和冰蚀裸岩校正群系，冷读不产生二次反馈', () => {
    const w = world();
    w.Cl.biome.fill(8);
    w.Cl.veg.fill(5);
    w.Cl.Pann.fill(160);
    w.Cl.dryStress.fill(255);
    w.Hy.q[center] = 50;
    w.Hy.down[center + 6] = -1;
    // 高寒冰蚀裸岩，区别于下游已重新覆有风尘的冰蚀地。
    w.P.glacialErosion[center - 7] = 200;
    w.Cl.Tann[center - 7] = -8;
    const s = Soil.of(w);
    Soil.reconcile(w);
    assert.notEqual(w.Cl.biome[center], 8);
    assert.ok(w.Cl.veg[center] > 5);
    assert.ok(s.salinity[center + 6] > 0.8);
    assert.equal(w.Cl.biome[center - 7], 12);
    assert.deepEqual(Soil.of(structuredClone(w)), s);
    const cl = structuredClone(w.Cl);
    Soil.reconcile(w);
    assert.deepEqual(w.Cl, cl);
});

test('M5 黏重土的冶铁收益按区块汇总，壤土、无产出地块不重复受益', () => {
    const w = world();
    w.P.lithology.fill(1);
    const early = Soil.coarseFertility(w, W / 2, H / 2);
    const iron = Soil.coarseFertility(w, W / 2, H / 2, true);
    assert.ok(iron[0] > early[0]);
    const region = new Int32Array(N / 4).fill(1);
    early[1] = 0;
    const gain = Soil.ironGain(w, W / 2, H / 2, early, region, 1);
    assert.ok(gain.region[1] > 0 && gain.cell[0] > 0);
    assert.equal(gain.cell[1], 0);
    const loam = world();
    loam.P.sedimentDepth.fill(2);
    assert.equal(Soil.ironGain(loam, W / 2, H / 2, early, region, 1).region[1], 0);
});
