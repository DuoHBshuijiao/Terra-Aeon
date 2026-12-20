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

function mountainRenderer(shape, snow = 2, depth = 20) {
    const G = loadContext();
    const world = makeWorld(2);
    world.cfg.radius = 32 * 32 / (2 * Math.PI);
    world.P.elev.fill(6500);
    world.P.maxE = 7200;
    world.Hy.lakeNear.fill(10);
    world.Hy.lakeView.fill(0);
    world.Hy.lakeRel.fill(6000);
    if (typeof snow === "function") world.Cl.snow = Uint8Array.from(world.Cl.snow, (_, i) => snow(i % 32));
    else world.Cl.snow.fill(snow);
    world.Cl.snowLine = new Float32Array(512).fill(5500);
    world.soloSoil = { depth: new Uint16Array(512).fill(depth) };
    G.GeomorphFields = { build: () => ({}), sampleFields() {}, sampleFanDelta() {} };
    G.MesoTerrain = {
        createCache: () => ({}),
        sampleMeso(cache, x, y, out) {
            out.deltaH = shape((x - 10.5) * 32000, (y - 8) * 32000);
        }
    };
    return G.Render.create(world);
}

test("M4: slope light, valley shelter and lit snow retain separate tones at equal height", () => {
    const s = 1 / 640;
    const req = { x0: 10.5 - s / 2, y0: 8 - s / 2, s, w: 1, h: 1, topic: "terrain" };
    function tone(shape) {
        const R = mountainRenderer(shape);
        const read = snow => R.render({ ...req, aux: { snow, coast: false } })[1];
        return { rock: read(false), snow: read(true) };
    }
    const flat = tone(() => 0);
    const lit = tone(x => 0.018 * x);
    const bright = tone(x => 0.07 * x);
    const shade = tone(x => -0.07 * x);
    const valley = tone(x => 0.00006 * x * x);
    const ridge = tone(x => -0.00006 * x * x);
    for (const key of ["rock", "snow"]) {
        assert.ok(shade[key] < flat[key] && flat[key] < lit[key]);
        assert.ok(lit[key] < bright[key] && bright[key] < 255);
        assert.ok(valley[key] < flat[key] && flat[key] < ridge[key]);
    }
});

test("M4: soil and snow modulate only shading, padded tiles and point heights match", () => {
    const shape = (x, y) => 0.22 * x + 17 * Math.sin(x / 130 + y / 115);
    const thin = mountainRenderer(shape, 2, 8), deep = mountainRenderer(shape, 2, 110);
    const s = 1 / 1024, req = { x0: 10.45, y0: 7.96, w: 96, h: 64, s, pad: 2, topic: "terrain" };
    const aux = { coast: false, snow: true }, bare = { coast: false, snow: false };
    const full = thin.render({ ...req, aux });
    const raw = thin.render({ ...req, aux: bare });
    assert.notDeepEqual(full, raw);
    const thickRock = deep.render({ ...req, aux: bare });
    assert.ok(raw.some((value, i) => value !== thickRock[i]));
    assert.deepEqual(Array.from(thin.render({ ...req, aux: { ...bare, landform: false } })), Array.from(thickRock));
    const { height } = thin.render({ ...req, aux, field: "height" });
    assert.deepEqual(Array.from(height), Array.from(deep.render({ ...req, aux: { coast: true }, field: "height" }).height));
    for (let y = 0; y < req.h; y += 32) for (let x = 0; x < req.w; x += 48) {
        const tile = thin.render({ ...req, aux, w: 48, h: 32, x0: req.x0 + s*x, y0: req.y0 + s*y });
        for (let row = 0; row < 32; row++) {
            const i = (req.w * (y + row) + x) * 4;
            assert.deepEqual(tile.subarray(row * 192, (row + 1) * 192), full.subarray(i, i + 192));
            const z = thin.sampleElev(req.x0 + (x + 0.5)*s, req.y0 + (y + row + 0.5)*s, s, 1);
            assert.ok(Math.abs(z - height[i / 4]) < 0.01);
        }
    }
});

test("M4: interpolated snow cover has no step at the old seasonal/permanent threshold", () => {
    const R = mountainRenderer(() => 0, x => x <= 10 ? 2 : 0);
    const req = { x0: 10.5, y0: 8, s: 1 / 128, w: 128, h: 1, topic: "terrain", aux: { snow: true, coast: false } };
    const image = R.render(req);
    for (let i = 4; i < image.length; i += 4) {
        assert.ok(image[i] > 190, "wet high peak stays snow covered");
        assert.ok(Math.abs(image[i] - image[i - 4]) <= 2, "coarse snow classes must not create a cliff");
    }
});

test('M4.1 breaks straight plateau edges and preserves point sampling across the longitude seam', () => {
    const G = loadContext();
    const world = makeWorld(2);
    world.cfg.radius = 200;
    const { W, elev } = world.P;
    for (let i = 0; i < elev.length; i++) elev[i] = i % W < W / 2 ? 6200 : 3600;
    world.Hy.lakeNear.fill(10);
    world.Hy.lakeView.fill(0);
    world.Hy.lakeRel.set(elev);
    const before = elev.slice();
    const R = G.Render.create(world);
    const req = { x0: -0.5, y0: 4, s: 1 / 16, w: 16, h: 128, pad: 2, topic: 'terrain', field: 'height' };
    const { height } = R.render(req);
    const crossings = [];
    for (let j = 0; j < req.h; j++) {
        const row = height.subarray(j * req.w, (j + 1) * req.w);
        crossings.push(row.findIndex(z => z > 4900));
        const i = 7;
        const point = R.sampleElev(W + req.x0 + (i + 0.5) * req.s, req.y0 + (j + 0.5) * req.s, req.s, 1);
        assert.ok(Math.abs(row[i] - point) < 0.01);
    }
    assert.ok(Math.min(...crossings) > 0);
    assert.ok(Math.max(...crossings) - Math.min(...crossings) >= 4, crossings.join(','));
    assert.deepEqual(elev, before);
});

test('M4.1: a diagonal escarpment avoids repeated near-vertical and near-horizontal contour runs', () => {
    const G = loadContext(), world = makeWorld(2);
    world.cfg.radius = 200;
    const { W, elev } = world.P;
    for (let i = 0; i < elev.length; i++) elev[i] = i % W + 2 * Math.floor(i / W / 2) >= 22 ? 6700 : 1800;
    world.Hy.lakeNear.fill(10);
    world.Hy.lakeView.fill(0);
    world.Hy.lakeRel.set(elev);
    const R = G.Render.create(world);
    const rows = [];
    for (let j = 0; j < 320; j++) {
        const y = 3 + j / 32;
        let l = 23 - y - 3, r = 23 - y + 3;
        for (let k = 0; k < 14; k++) {
            const x = (l + r) / 2;
            if (R.sampleElev(x, y, 1 / 32, 1) < 5300) l = x;
            else r = x;
        }
        rows.push(l);
    }
    let flat = 0, jump = 0;
    for (let i = 8; i < rows.length; i++) {
        const slope = Math.abs(rows[i] - rows[i - 8]) * 4;
        if (slope < 0.12) flat++;
        if (slope > 3) jump++;
    }
    // 每隔四分之一格测一次等高线的水平位移，限制两类近轴向线段。
    assert.ok(flat + jump < 65, JSON.stringify({ flat, jump }));
});
