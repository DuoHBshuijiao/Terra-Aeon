"use strict";
// 每个 Render.create 渲染器持有独立海岸上下文：推演期登记的域扭曲先回填进来，
// 之后两个渲染器（主图与地形预览）交错出图互不覆盖版本/尺度/登记表。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const CORE = path.join(__dirname, "../site/engine/core");

function mulberry(a) {
    return function () {
        a |= 0; a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function makeWorld(terrainV) {
    const W = 32, H = 16, N = W * H;
    const rnd = mulberry(99);
    const elev = new Float32Array(N);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++)
        elev[y * W + x] = Math.sin(x * 0.35) * 500 + Math.cos(y * 0.5) * 700 + rnd() * 200 - 300;
    const lakeRel = new Float32Array(N);
    for (let i = 0; i < N; i++) lakeRel[i] = elev[i] - 120;
    const T0 = [], Ps = [];
    for (let s = 0; s < 4; s++) {
        T0.push(new Float32Array(N).fill(288));
        Ps.push(new Float32Array(N).fill(1000));
    }
    return {
        cfg: { seed: 1234, radius: 4000, terrainV },
        P: { W, H, cW: W, cH: H, elev, plates: [], maxE: 6000 },
        Hy: {
            dispElev: elev, lakeRel,
            lakeLv: new Float32Array(N).fill(120),
            lakeNear: new Float32Array(N).fill(0.5),
            lake: new Uint8Array(N), lakeSoft: new Float32Array(N).fill(0.4),
            lakeView: new Float32Array(N).fill(0.4), lakeSize: new Uint32Array(N),
            basinCount: 0, wetSoft: new Float32Array(N), deltaSoft: new Float32Array(N),
        },
        Cv: {
            W, H, countries: [], provinces: [], speciesLibraries: [],
            country: new Int32Array(N).fill(-1), countryF: new Int32Array(N).fill(-1),
            cultures: [], languages: [], religions: [],
            province: new Int32Array(N).fill(-1), cultureF: null, languageF: null, religionF: null,
            dejureTitles: [], stats: { populationDensityUniform: true },
        },
        K: { T0, Ps },
        Cl: {
            snow: new Uint8Array(N), Tann: new Float32Array(N).fill(15),
            biome: new Int32Array(N), frost: new Float32Array(N), veg: new Float32Array(N),
        },
    };
}

function loadContext() {
    const G = {};
    const ctx = { console };
    ctx.self = G;
    ctx.globalThis = G;
    vm.createContext(ctx);
    for (const f of ["noise-core.js", "noise.js", "climate.js", "soil.js", "hydro.js", "render.js"])
        vm.runInContext(fs.readFileSync(path.join(CORE, f), "utf8"), ctx);
    return G;
}

const PTS = [[3.2, 4.8], [12.5, 7.25], [24.7, 12.1], [0.5, 0.5], [31.9, 15.9], [8, 8]];
const sampleAll = R => PTS.map(([x, y]) => R.sampleElev(x, y, 1, 1));

test("渲染器隔离：两个不同海岸版本的渲染器交错采样互不影响，且与单独构建一致", () => {
    const G = loadContext();
    const w1 = makeWorld(1), w2 = makeWorld(2);
    // 推演期在默认上下文登记湖岸域扭曲（hydro 的实际做法）
    G.Noise.setCoastVersion(2);
    G.Noise.setCoastWarp(w1.Hy.lakeRel, 0.75, 0.4);
    G.Noise.setCoastWarp(w2.Hy.lakeRel, 0.75, 0.4);
    const R1 = G.Render.create(w1);
    const R2 = G.Render.create(w2);
    const s1a = sampleAll(R1);
    const s2 = sampleAll(R2);
    const s1b = sampleAll(R1); // R2 用过之后 R1 不变
    assert.deepEqual(s1b, s1a);
    assert.notDeepEqual(s2, s1a); // 版本不同，扭曲敏感点应有差异
    // 单独构建的同版本渲染器结果一致（上下文不改变数值语义）
    const solo = loadContext();
    const w1solo = makeWorld(1);
    solo.Noise.setCoastWarp(w1solo.Hy.lakeRel, 0.75, 0.4);
    const R1solo = solo.Render.create(w1solo);
    assert.deepEqual(sampleAll(R1solo), s1a);
});

test("渲染像素：同一渲染器重复出图稳定", () => {
    const G = loadContext();
    const w = makeWorld(2);
    G.Noise.setCoastWarp(w.Hy.lakeRel, 0.75, 0.4);
    const R = G.Render.create(w);
    const req = { x0: 0, y0: 0, s: 2, w: 8, h: 4, topic: "terrain" };
    const a = R.render(req), b = R.render(req);
    assert.deepEqual(Array.from(b), Array.from(a));
});

test("近景地貌在高原与低地生成可重复的起伏，并跨经线、瓦片和逐点采样连续", () => {
    const G = loadContext();
    for (const elevation of [350, 3000]) {
        const w = makeWorld(2);
        w.cfg.radius = 200;
        w.P.elev.fill(elevation);
        w.Hy.lakeNear.fill(10);
        w.Hy.lakeRel.fill(elevation);
        w.Hy.lakeView.fill(0);
        const R = G.Render.create(w);
        const req = { x0: -0.5, y0: 8, s: 1 / 64, w: 64, h: 4, pad: 1, topic: "terrain", field: "height" };
        const { height } = R.render(req);
        assert.ok(Math.max(...height) - Math.min(...height) > 25);
        assert.ok(height.every(z => Number.isFinite(z) && z > 0));
        const right = R.render({ ...req, x0: 0, w: 32 }).height;
        const left = R.render({ ...req, x0: 31.5, w: 32 }).height;
        for (let i = 0; i < height.length; i++) {
            const x = i % 64, y = Math.floor(i / 64);
            const tile = x < 32 ? left : right;
            assert.ok(Math.abs(height[i] - tile[y * 32 + x % 32]) < 0.01);
            const point = R.sampleElev(req.x0 + (x + 0.5) * req.s, req.y0 + (y + 0.5) * req.s, req.s, 1);
            assert.ok(Math.abs(height[i] - point) < 0.01, [height[i], point].join(" vs "));
        }
    }
});

test("逐像素核对内陆等高线与导出的最终高程", () => {
    const G = loadContext();
    const w = makeWorld(2);
    w.cfg.radius = 200;
    w.P.elev.fill(3000);
    w.Hy.lakeNear.fill(10);
    w.Hy.lakeRel.fill(3000);
    w.Hy.lakeView.fill(0);
    const R = G.Render.create(w);
    const req = { x0: 10, y0: 8, s: 1 / 64, w: 96, h: 48, pad: 1, topic: "terrain" };
    const { height } = R.render({ ...req, field: "height" });
    const withLines = R.render(req);
    const plain = R.render({ ...req, aux: { coast: false } });
    const levels = G.Render.contourLevels(w.P.maxE);
    let count = 0;
    for (let y = 1; y < req.h - 1; y++) {
        for (let x = 1; x < req.w - 1; x++) {
            const i = y * req.w + x;
            if (withLines[4 * i] === plain[4 * i]) continue;
            const slope = Math.hypot(height[i + 1] - height[i - 1], height[i + req.w] - height[i - req.w]) / 2;
            assert.ok(levels.some(z => Math.abs(z - height[i]) <= 1.2 * slope));
            count++;
        }
    }
    assert.ok(count > 50);
});

test("M3: 等距线覆盖超出宏观上限的局部高峰，湖岸权重归零时高程不受远湖影响", () => {
    const G = loadContext();
    const w = makeWorld(2);
    w.cfg.radius = 200;
    w.P.elev.fill(6800);
    w.P.maxE = 6800;
    w.Hy.lakeNear.fill(4);
    w.Hy.lakeRel.fill(300);
    w.Hy.lakeView.fill(0);
    w.Hy.lakeLv.fill(6801);
    G.GeomorphFields = { build: () => ({}), sampleFields() {}, sampleFanDelta() {} };
    G.MesoTerrain = {
        createCache: () => ({}),
        sampleMeso(cache, x, y, out) { out.deltaH = 650 * (x - 10.2); }
    };
    const R = G.Render.create(w);
    const req = { x0: 10, y0: 8, s: 1/128, w: 128, h: 24, pad: 1, topic: "terrain" };
    const { height } = R.render({ ...req, field: "height" });
    const withLines = R.render(req);
    const plain = R.render({ ...req, aux: { coast: false } });
    for (const offset of [0, 64]) {
        const slice = R.render({ ...req, x0:req.x0+offset*req.s, w:64, aux:{coast:false} });
        for (let y=0; y<req.h; y++) {
            const i=(y*req.w+offset)*4;
            assert.deepEqual(slice.subarray(y*256,(y+1)*256),plain.subarray(i,i+256));
        }
    }
    const seen = new Set();
    for (let x = 1; x < req.w-1; x++) {
        const i = req.w + x;
        assert.ok(Math.abs(height[i]-R.sampleElev(req.x0+(x+0.5)*req.s,req.y0+1.5*req.s,req.s,1)) < 0.01);
        if ([0,1,2].every(c => withLines[4*i+c] === plain[4*i+c])) continue;
        const level = Math.round(height[i]/100)*100;
        assert.ok(Math.abs(height[i]-level) <= 0.61*Math.abs(height[i+1]-height[i-1]));
        seen.add(level);
    }
    assert.ok(height[0] < 6700, "远湖不能托高内陆谷底");
    assert.ok(seen.has(6900) && seen.has(7000), JSON.stringify([...seen]));
    w.Hy.lakeNear.fill(10);
    const remote = G.Render.create(w).render({ ...req, field: "height" });
    assert.deepEqual(height, remote.height);
});
