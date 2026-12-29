'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const core = path.join(__dirname, '../site/engine/core');
function load() {
    const g = {};
    for (const name of [
        'noise-core',
        'noise',
        'climate',
        'soil',
        'hydro',
        'geomorph-fields',
        'meso-terrain',
        'render'
    ]) {
        const script = fs.readFileSync(path.join(core, name + '.js'), 'utf8');
        new Function('self', 'window', 'globalThis', script)(g, g, g);
    }
    return g;
}

const W = 64,
    H = 32,
    n = W * H,
    radius = 300;
const cellKm = (2 * Math.PI * radius) / W;
const field = (value = 0) => new Float32Array(n).fill(value);
const seasons = (value) => Array.from({ length: 4 }, () => field(value));

function fixture() {
    const elev = field();
    const lake = new Uint8Array(n),
        lakeRel = field(),
        lakeNear = new Uint8Array(n);
    const down = new Int32Array(n).fill(-1);
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const i = y * W + x;
            const shore = Math.max(Math.abs(x - 29), Math.abs(y - 11)) - 2;
            const sea = x >= 42 && x < 57;
            lake[i] = Number(shore <= 0);
            lakeNear[i] = Math.max(0, shore);
            elev[i] = sea ? -600 : lake[i] ? 380 : 2400 + 770 * Math.sin(x) + 720 * Math.cos(y);
            lakeRel[i] = shore > 6 ? 300 : lake[i] ? -40 : elev[i] - 380;
            if (!sea && !lake[i] && y < H - 1) down[i] = i + W;
        }
    }
    return {
        cfg: { seed: 2026, radius, terrainV: 2 },
        P: { W, H, cW: W, cH: H, elev, plates: [], maxE: 5000, erodibility: field(0.7) },
        Hy: {
            lake,
            lakeNear,
            lakeRel,
            lakeLv: field(380),
            lakeView: Float32Array.from(lake),
            lakeSize: Uint32Array.from(lake, (x) => x * 25),
            lakeSoft: Float32Array.from(lake),
            dispElev: elev,
            qth: 25,
            q: field(12),
            down,
            basinCount: 0,
            wetSoft: field(),
            deltaSoft: field()
        },
        Cv: {
            W,
            H,
            countries: [],
            provinces: [],
            speciesLibraries: [],
            cultures: [],
            languages: [],
            religions: [],
            country: new Int32Array(n).fill(-1),
            countryF: new Int32Array(n).fill(-1),
            province: new Int32Array(n).fill(-1),
            dejureTitles: [],
            stats: { populationDensityUniform: true }
        },
        K: { T0: seasons(288), Ps: seasons(1100) },
        Cl: {
            snow: new Uint8Array(n),
            snowLine: field(3900),
            Pann: field(1800),
            Tann: field(12),
            biome: new Uint8Array(n),
            frost: field(),
            veg: field(0.4)
        }
    };
}

test('城镇和地球共用实际湖岸，只有湖港附近使用港口修正', () => {
    const world = fixture();
    world.Hy.lakeView.fill(0.47);
    const renderer = load().Render.create(world);
    const shore = {};
    function check(x, y, kind) {
        renderer.sampleElev(x, y, 0.01, 1, shore);
        assert.equal(shore.sea <= 0 ? 'sea' : shore.bank < 0 ? 'lake' : 'land', kind);
        const grid = renderer.sampleGlobeGrid(x, y, 0.01, 1, 1, 0.01 * cellKm);
        assert.equal(grid.water[0] === 255, kind !== 'land');
    }
    check(26.5, 11.5, 'land');
    check(29.5, 11.5, 'lake');
    check(49.5, 11.5, 'sea');
    renderer.setLakePorts([{ type: 'lake-port', pop: 100, x: 26.5, y: 11.5 }]);
    check(26.5, 11.5, 'lake');
    check(10.5, 10.5, 'land');
    renderer.setLakePorts([]);
    check(26.5, 11.5, 'land');
});

test('聚落区域读取渲染器的岸线，跨窗河段沿用起点实测宽度', () => {
    const world = fixture();
    world.Cv.cities = [];
    world.Cl.koppen = new Uint8Array(n);
    world.Hy.lakeView.fill(0.47);
    world.Hy.riversView = {
        pts: [9, 10, 25, 0, 0, 0, 0, 11, 10, 25, 0, 0, 0, 0],
        offs: [0, 2],
        widths: [72, 0]
    };
    const g = load();
    const script = fs.readFileSync(path.join(core, 'city-input.js'), 'utf8');
    new Function('self', 'window', 'globalThis', script)(g, g, g);
    const renderer = {
        sampleElev(x, y, s, detail, shore) {
            shore.sea = 10;
            shore.bank = y < 10 ? 100 : -5;
            return 10;
        }
    };
    const region = g.CityInput.buildRegion(world, renderer, 10, 10, 12000);
    assert.equal(region.waterKind[0], 0);
    assert.equal(region.waterKind.at(-1), 2);
    assert.equal(region.rivers.length, 1);
    assert.equal(region.rivers[0].pts[2], 72);
    assert.equal(region.rivers[0].pts[5], 72);
});

function verifyElevation(renderer, grid, x0, y0, step, w, h, km, sx = step) {
    for (let j = 0; j < h; j++)
        for (let i = 0; i < w; i++) {
            const x = (((x0 + i * sx) % W) + W) % W;
            const z = renderer.sampleElev(x, y0 + j * step, km / cellKm, 1);
            assert.equal(grid.elevation[j * w + i], Math.fround(Math.max(0, z)));
        }
}

// The planar export accepts an outer corner. The globe samples cell centres.
// Preserve signed sea depths and the lake field separately from standing water.
function compareExport(renderer, req) {
    const { x0, y0, s, w, h } = req;
    const field = renderer.render({ ...req, field: 'height' });
    const globe = renderer.sampleGlobeGrid(x0 + s / 2, y0 + s / 2, s, w, h, s * cellKm);
    for (let k = 0; k < w * h; k++) {
        const wet = field.lake[k] === 1 || field.height[k] <= 0;
        assert.equal(globe.water[k] === 255, wet, '水陆分类 ' + k);
        if (field.lake[k]) assert.equal(globe.elevation[k], 380, '湖泊水位 ' + k);
        else assert.equal(globe.elevation[k], Math.max(0, field.height[k]), '地表高程 ' + k);
    }
    return { field, globe };
}

test('球面采样 · 湖面、海面、极点与日界线统一取值，主干河使用平面视图线位和实测宽度', () => {
    const g = load(),
        world = fixture();
    const pt = (x) => [x, 8, 25, 25, 25, 25, 25];
    world.Hy.riversView = {
        pts: new Float32Array([...pt(63), ...pt(1)]),
        offs: new Int32Array([0, 2]),
        widths: new Float32Array([20000, 0])
    };
    const renderer = g.Render.create(world);
    const args = [-2, 7, 0.125, 17, 17, 0.25 * cellKm, 0.25];
    const grid = renderer.sampleGlobeGrid(...args);
    verifyElevation(renderer, grid, ...args);
    assert.deepEqual(grid, renderer.sampleGlobeGrid(W - 2, ...args.slice(1)));
    const slice = { deadline: 0 };
    for (let row = 1; row <= 17; row++) {
        assert.equal(renderer.sampleGlobeGrid(...args, slice), null);
        assert.equal(slice.row, row);
    }
    assert.deepEqual(renderer.sampleGlobeGrid(...args, slice), grid);
    for (let i = 4; i <= 12; i++) {
        assert.equal(grid.water[8 * 17 + i], 254);
        assert.ok(grid.water[10 * 17 + i] > 0);
        assert.equal(grid.water[12 * 17 + i], 0);
    }
    assert.equal(renderer.sampleGlobeGrid(32, 8, 0.25, 1, 1, 8).water[0], 0);
    for (const [x, z] of [
        [29.5, 380],
        [49.5, 0]
    ]) {
        const sample = renderer.sampleGlobeGrid(x, 11.5, 0.25, 1, 1, 8);
        assert.equal(sample.water[0], 255);
        assert.equal(sample.elevation[0], z);
    }
    for (const y of [0, H]) {
        const polar = renderer.sampleGlobeGrid(-2, y, 1, 9, 1, 8, 9);
        assert.ok(Number.isFinite(polar.elevation[0]));
        assert.equal(new Set(polar.elevation).size, 1);
        assert.equal(new Set(polar.water).size, 1);
    }
});

test('球面采样 · 自动河宽在近景随流量平滑变化，与城镇同为米制', () => {
    const g = load();
    g.MesoTerrain = undefined;
    const world = fixture();
    world.Hy.riversView = {
        pts: new Float32Array([10, 16, 2500, 0, 0, 0, 0, 12, 16, 10000, 0, 0, 0, 0]),
        offs: new Int32Array([0, 2])
    };
    const renderer = g.Render.create(world);
    for (const step of [1 / 4096, 1 / 8192]) {
        for (const x of [10.5, 11, 11.5]) {
            const { water } = renderer.sampleGlobeGrid(x, 16 - 40 * step, step, 1, 81, step * cellKm);
            const width = water.reduce((sum, value) => sum + value / 254, 0) * step * cellKm * 1000;
            const expected = 105 + ((x - 10) * 105) / 2;
            assert.ok(Math.abs(width - expected) < 1, String(width));
        }
    }
});

test('球面采样 · 跨日界线的实测河宽不随高纬经度步长切换而翻倍', () => {
    const g = load();
    g.MesoTerrain = undefined;
    const world = fixture();
    const pt = (y) => [0, y, 25, 25, 25, 25, 25];
    world.Hy.riversView = {
        pts: new Float32Array([...pt(1), ...pt(31)]),
        offs: new Int32Array([0, 2]),
        widths: new Float32Array([500, 0])
    };
    const renderer = g.Render.create(world);
    const s = 1 / 4096;
    for (const [y, stretch] of [
        [8, 1],
        [8, 2],
        [4, 2],
        [4, 4],
        [28, 2],
        [28, 4]
    ]) {
        const sx = s * stretch;
        const metres = sx * cellKm * 1000 * Math.sin((Math.PI * y) / H);
        const { water } = renderer.sampleGlobeGrid(W - 96 * sx, y, s, 193, 1, s * cellKm, sx);
        const width = water.reduce((sum, value) => sum + value / 254, 0) * metres;
        assert.ok(Math.abs(width - 500) < metres, '实测宽度误差超过一个像素 ' + width);
        // The western bank alone must still see the centreline across the seam.
        const first = water.findIndex((value) => value > 0);
        const bank = renderer.sampleGlobeGrid((first - 96) * sx, y, s, 3, 1, s * cellKm, sx);
        assert.deepEqual(bank.water, water.slice(first, first + 3));
    }
});

test('球面采样 · 同一 FastScape 缓存下按行暂停恢复、跨中观块、各分辨率重叠点与平面逐点相符', () => {
    const g = load();
    const wasm = fs.readFileSync(path.join(core, '../app/terrain-analysis.wasm'));
    assert.ok(g.MesoTerrain.bindMesoErode(new WebAssembly.Instance(new WebAssembly.Module(wasm))));
    const world = fixture(),
        before = world.P.elev.slice();
    let cache;
    const create = g.MesoTerrain.createCache;
    g.MesoTerrain.createCache = (...args) => (cache = create(...args));
    const renderer = g.Render.create(world);
    const step = 1 / 128,
        sx = 2 * step,
        km = step * cellKm;
    const args = [15.5, 8, step, 65, 17, km, sx];
    const slice = { deadline: 0 };
    assert.equal(renderer.sampleGlobeGrid(...args, slice), null);
    slice.deadline = Infinity;
    const grid = renderer.sampleGlobeGrid(...args, slice);
    assert.deepEqual(grid, renderer.sampleGlobeGrid(...args));
    verifyElevation(renderer, grid, ...args);
    assert.equal(cache.world.erodibility, world.P.erodibility);
    assert.ok(cache.geomorphPack.localRunoff.length === n);
    assert.ok(cache.chunks.size >= 2);
    // A tributary crosses this inland window. The planar mask takes the corner
    // while globe grids take the first sample's centre.
    const fineLinks = g.MesoTerrain.streamMask(cache, 9, 4, step, 65, 33, sx);
    assert.ok(fineLinks.some((x) => x > 0));
    const tributary = renderer.sampleGlobeGrid(9 + sx / 2, 4 + step / 2, step, 65, 33, km, sx);
    assert.deepEqual(
        tributary.water,
        Uint8Array.from(fineLinks, (x) => Math.min(254, x))
    );
    const sliceHQ = { deadline: Infinity, channelScale: 8 };
    const detailed = renderer.sampleGlobeGrid(9 + sx / 2, 4 + step / 2, step, 65, 33, km, sx, sliceHQ);
    assert.deepEqual(detailed.elevation, tributary.elevation);
    assert.deepEqual(detailed.channels, g.MesoTerrain.streamMask(cache, 9, 4, step / 8, 65 * 8, 33 * 8, sx / 8));
    assert.ok(sliceHQ.meso.sediment.erodedM3 > 0);
    assert.equal(sliceHQ.meso.cellMeters, (cellKm * 1000) / g.MesoTerrain.SUB);
    const seam = fineLinks.findIndex((x) => x > 0) % 65;
    const edge = renderer.sampleGlobeGrid(9 + (seam + 0.5) * sx, 4 + step / 2, step, 1, 33, km, sx);
    for (let y = 0; y < 33; y++) assert.equal(edge.water[y], tributary.water[y * 65 + seam]);
    const native = { topic: 'terrain', x0: 9, y0: 4, s: step, w: 65, h: 33, pad: 1 };
    const channels = g.MesoTerrain.streamMask(cache, 9, 4, step, native.w, native.h);
    assert.ok(channels.some((value) => value > 0));
    assert.deepEqual(
        compareExport(renderer, native).globe.water,
        Uint8Array.from(channels, (v) => Math.min(254, v))
    );
    const right = renderer.sampleGlobeGrid(16, 8, step, 33, 17, km, sx);
    const left = renderer.sampleGlobeGrid(15.5, 8, step, 33, 17, km, sx);
    const coarse = renderer.sampleGlobeGrid(15.5, 8, step * 2, 33, 9, km, sx * 2);
    for (let y = 0; y < 17; y++) {
        for (const key of ['elevation', 'water']) {
            assert.deepEqual(left[key].subarray(y * 33, y * 33 + 33), grid[key].subarray(y * 65, y * 65 + 33));
            assert.deepEqual(right[key].subarray(y * 33, y * 33 + 33), grid[key].subarray(y * 65 + 32, y * 65 + 65));
        }
        if (!(y % 2))
            for (let x = 0; x < 33; x++)
                assert.equal(coarse.elevation[(y / 2) * 33 + x], grid.elevation[y * 65 + 2 * x]);
    }
    assert.deepEqual(world.P.elev, before);
});

test('球面采样 · 河曲与牛轭湖的诊断坐标同时落在平面水纹、球面水纹与同一实高程上', () => {
    const g = load(),
        world = fixture();
    const wasm = fs.readFileSync(path.join(core, '../app/terrain-analysis.wasm'));
    assert.ok(g.MesoTerrain.bindMesoErode(new WebAssembly.Instance(new WebAssembly.Module(wasm))));
    for (let i = 0; i < n; i++) {
        world.P.elev[i] = 500 - 10 * (i % 16) + Math.abs(Math.floor(i / W) - 8) * 15;
        world.Hy.down[i] = i % W === W - 1 ? -1 : i + 1;
    }
    world.P.erodibility.fill(1.25);
    world.Hy.wetSoft.fill(0.9);
    const renderer = g.Render.create(world),
        s = 1 / 8192;
    const slice = { deadline: Infinity };
    renderer.sampleGlobeGrid(8, 8, s, 1, 1, s * cellKm, s, slice);
    const { bends, cutoffs, bend, oxbow } = slice.meso.meanders;
    assert.ok(bends > cutoffs && cutoffs > 0);
    for (const { gx, gy } of [bend, oxbow]) {
        const req = { topic: 'terrain', x0: gx - 8.5 * s, y0: gy - 8.5 * s, s, w: 17, h: 17, pad: 1 };
        const { globe } = compareExport(renderer, req);
        const centre = 8 * req.w + 8;
        assert.ok(globe.water[centre] > 150 && globe.water[centre] < 255);
        const on = renderer.render({ ...req, aux: { rivers: true } });
        const off = renderer.render({ ...req, aux: { rivers: false } });
        assert.notDeepEqual(on.slice(4 * centre, 4 * centre + 3), off.slice(4 * centre, 4 * centre + 3));
        const coarse = renderer.sampleGlobeGrid(gx, gy, 2 * s, 1, 1, 2 * s * cellKm);
        assert.ok(coarse.water[0] > 150);
    }
});

test('球面采样 · 导出高程与球体共享完整湖岸和陆地，显示小湖抽稀不污染导出缓存', () => {
    const g = load();
    const wasm = fs.readFileSync(path.join(core, '../app/terrain-analysis.wasm'));
    assert.ok(g.MesoTerrain.bindMesoErode(new WebAssembly.Instance(new WebAssembly.Module(wasm))));
    const renderer = g.Render.create(fixture());
    const s = 1 / 32;
    const req = { topic: 'terrain', x0: 27 - s / 2, y0: 9 - s / 2, s, w: 193, h: 161, pad: 1 };
    const screen = () => renderer.render({ ...req, surfaceMask: true }).surfaceMask;
    const before = screen();
    const centre = 80 * req.w + 80;
    assert.equal(before[4 * centre], 255, '屏幕沿用此比例尺下隐藏小湖的制图规则');
    const { field } = compareExport(renderer, req);
    assert.equal(field.lake[centre], 1);
    assert.ok(
        field.lake.some((wet, i) => wet && field.height[i] < 380),
        '湖内导出仍保留水位以下的原高程'
    );
    const waterLevel = renderer.render({ ...req, field: 'height', surveySurface: true });
    assert.equal(waterLevel.height[centre], 380);
    for (let i = 0; i < field.height.length; i++) {
        if (field.lake[i]) assert.equal(waterLevel.height[i], 380);
        else assert.equal(waterLevel.height[i], field.height[i]);
    }
    assert.deepEqual(renderer.render({ ...req, field: 'height' }).height, field.height);
    assert.deepEqual(screen(), before);
    const coast = compareExport(renderer, { ...req, x0: 41 - s / 2, w: 65, h: 19 });
    assert.ok(coast.field.height.some((value) => value < 0));
    assert.ok(coast.field.height.some((value) => value > 0));
    compareExport(renderer, { ...req, x0: -1 - s / 2, w: 65, h: 5 });
});

test('山地侵蚀 · 湿润山坡出现连续支沟，既有河床、冲积扇及高原平地不被二次切割', () => {
    const g = load();
    // Hold the resolved FastScape surface fixed to isolate the sub-grid
    // continuation. Only the flux, lithology or channel constraint changes.
    const world = fixture();
    world.Hy.lake.fill(0);
    world.Hy.lakeRel.fill(1000);
    world.Hy.lakeNear.fill(10);
    for (let i = 0; i < n; i++) world.P.elev[i] = 2200 + 740 * Math.max(-2, Math.min(2, (i % W) - 16));
    let runoff = 0;
    let trunk = 0;
    let fan = 0;
    const build = g.GeomorphFields.build;
    g.GeomorphFields = {
        build(owner) {
            const gp = build(owner);
            gp.localRunoff.fill(runoff);
            gp.aggradation.fill(0);
            return gp;
        },
        sampleFanDelta(_gp, _x, _y, out) {
            out.fanMask = fan;
        }
    };
    g.MesoTerrain = {
        createCache: () => ({}),
        sampleMeso: (_cache, _x, _y, out) => Object.assign(out, { valleyOrder: 34, valleyProfile: trunk })
    };
    const s = 1 / 1024;
    const profile = (rock, x = 16, step = s) => {
        world.P.erodibility.fill(rock);
        const renderer = g.Render.create(world);
        return renderer.sampleGlobeGrid(x, 13, step, 1, 257, step * cellKm).elevation;
    };
    const baseline = profile(0);
    const dry = profile(1);
    runoff = 255;
    const wet = profile(1);
    const relief = (heights) => heights.reduce((sum, z, i) => sum + Math.abs(z - baseline[i]), 0) / heights.length;
    assert.ok(relief(wet) > 2 * relief(dry) && relief(wet) > 20 && relief(wet) < 100);
    assert.deepEqual(wet, profile(1, 16 - W));
    const fine = profile(1, 16, s / 4);
    let drops = 0;
    let mismatch = 0;
    for (let i = 2; i + 2 < wet.length; i++) {
        if (wet[i] < wet[i - 1] && wet[i] < wet[i + 1] && Math.min(wet[i - 2], wet[i + 2]) > wet[i] + 0.5) drops++;
    }
    for (let i = 0; i < fine.length; i += 4) mismatch = Math.max(mismatch, Math.abs(fine[i] - wet[i / 4]));
    assert.ok(drops >= 2);
    assert.ok(mismatch < 1, '29 m 与 7 m 采样在重叠剖面偏差超过 1 m');
    trunk = 1;
    assert.deepEqual(profile(1), profile(0));
    trunk = 0;
    fan = 1;
    assert.deepEqual(profile(1), profile(0));
    fan = 0;
    world.P.elev.fill(3300);
    assert.deepEqual(profile(1), profile(0));
});

test('支脊延伸 · 迎坡成组分叉，河床和扇面不抬升，粗细格共享主脊', () => {
    const g = load();
    const world = fixture();
    const rock = field(0);
    world.Hy.lake.fill(0);
    world.Hy.lakeNear.fill(10);
    world.Hy.lakeRel.fill(1000);
    for (let i = 0; i < n; i++) world.P.elev[i] = 2400 + 780 * Math.max(-2, Math.min(2, (i % W) - 16));
    let trunk = 0;
    let fan = 0;
    const build = g.GeomorphFields.build;
    g.GeomorphFields = {
        build(owner) {
            const gp = build(owner);
            gp.aggradation.fill(0);
            return gp;
        },
        sampleFanDelta(_pack, _x, _y, out) {
            out.fanMask = fan;
        }
    };
    g.MesoTerrain = {
        createCache: () => ({}),
        sampleMeso: (_cache, _x, _y, out) => Object.assign(out, { valleyOrder: 0, valleyProfile: trunk })
    };
    const profile = (erodibility, step = 1 / 256, x = 16) => {
        world.P.erodibility = erodibility;
        return g.Render.create(world).sampleGlobeGrid(x, 13, step, 1, Math.round(0.5 / step) + 1, step * cellKm)
            .elevation;
    };
    // A perfectly resistant rock field disables sub-grid runoff incision.
    // Compare it with legacy terrain to isolate the divide and its spurs.
    const baseline = profile(undefined);
    const coarse = profile(rock);
    const fine = profile(rock, 1 / 1024);
    const delta = coarse.map((z, i) => z - baseline[i]);
    const along = profile(rock, 1 / 256, 16 + 3 / 256);
    const alongBase = profile(undefined, 1 / 256, 16 + 3 / 256);
    const advance = delta.reduce((s, z, i) => s + Math.abs(z - (along[i] - alongBase[i])), 0);
    const across = delta.reduce((s, z, i) => (i < 3 ? s : s + Math.abs(z - delta[i - 3])), 0);
    const drift = coarse.reduce((s, z, i) => s + Math.abs(z - fine[4 * i]), 0) / coarse.length;
    const relief = Math.max(...delta) - Math.min(...delta);
    assert.ok(relief > 400 && relief < 1300, '约 15 km 的横坡剖面应有明显高差且幅度有界');
    assert.ok(across > 1.7 * advance, '沿坡连续延伸的支脊，其横坡变化应大于顺坡变化');
    assert.ok(drift < 4, '117 m 和 29 m 网格上主脊的平均高程偏差超过 4 m');
    assert.deepEqual(coarse, profile(rock, 1 / 256, 16 - W));
    // Check actual slopes and valley depth on the shared height grid. A
    // normal-map change or a tilt of the entire slope cannot supply both.
    const spacing = (1000 * cellKm) / 1024;
    const shoulder = Math.round(460 / spacing);
    let cliffs = 0;
    let depth = 0;
    for (let i = 1; i < fine.length; i++) {
        const grade = Math.abs(fine[i] - fine[i - 1]) / spacing;
        if (grade > 1) cliffs++;
        if (i < shoulder || i + shoulder >= fine.length) continue;
        const cut = (fine[i - shoulder] + fine[i + shoulder]) / 2 - fine[i];
        if (fine[i] <= Math.min(fine[i - 1], fine[i + 1])) depth = Math.max(depth, cut);
    }
    assert.ok(cliffs > 0.08 * fine.length && cliffs < 0.25 * fine.length, '陡崖应集中出露且保留缓坡');
    assert.ok(depth > 250 && depth < 450, '横坡沟谷相对两侧肩部的下切深度应与山体尺度相符');
    // The same eroded profile and strike are resolved below 29 m in this
    // fixture. Only the thinner beds can still alter the common samples.
    const close = profile(rock, 1 / 4096);
    const ground = profile(rock, 1 / 16384);
    for (const [parent, child, limit] of [
        [fine, close, 1],
        [close, ground, 0.25]
    ]) {
        const steps = parent.map((z, i) => child[4 * i] - z);
        assert.ok(Math.max(...steps) > 0.1 && Math.min(...steps) < -0.1, '台阶应同时保留凸缘与凹槽');
        assert.ok(
            steps.every((dz) => Math.abs(dz) < limit),
            '薄层细化不应造成大幅高差'
        );
    }
    // Bed contacts should break up along this cross-slope traverse.
    // Keep individual ledges visible without terracing the whole range.
    const exposed = close.filter((z, i) => Math.abs(ground[4 * i] - z) > 0.05).length / close.length;
    assert.ok(exposed > 0.05 && exposed < 0.35, '细岩层应在断续的山肋上出露');
    assert.deepEqual(close, profile(rock, 1 / 4096, 16 - W));
    trunk = 1;
    assert.deepEqual(profile(rock), profile(undefined));
    assert.deepEqual(profile(rock, 1 / 4096), profile(undefined, 1 / 4096));
    trunk = 0;
    fan = 1;
    assert.deepEqual(profile(rock), profile(undefined));
    assert.deepEqual(profile(rock, 1 / 4096), profile(undefined, 1 / 4096));
    fan = 0;
    world.P.elev.fill(3000);
    assert.deepEqual(profile(rock), profile(undefined));
});

test('V15 湖港的等值直岸随地貌弯曲，保留港心，跨副本和分辨率不漂移', () => {
    const world = fixture();
    const x = 26.5;
    for (let i = 0; i < n; i++) world.Hy.lakeView[i] = Math.max(0, Math.min(1, 0.45 + ((i % W) - 26) * 0.25));
    const renderer = load().Render.create(world);
    const shore = {};
    const bank = (gx, gy, step) => {
        renderer.sampleElev(gx, gy, step, 1, shore);
        return shore.bank;
    };
    const before = world.Hy.lakeView.slice();
    renderer.setLakePorts([{ type: 'lake-port', pop: 10, x, y: 11.5 }]);
    assert.ok(Math.abs(bank(x, 11.5, 0.01)) < 0.001);
    const profile = [];
    for (let j = 0; j < 60; j++) {
        const y = 11.54 + j / 256;
        const v = bank(x, y, 0.01);
        assert.ok(Math.abs(v - bank(x + W, y, 0.002)) < 1e-6);
        assert.ok(bank(x + 0.07, y, 0.01) < 0);
        assert.ok(bank(x - 0.07, y, 0.01) > 0);
        profile.push(v);
    }
    assert.ok(Math.max(...profile) - Math.min(...profile) > 0.02);
    assert.deepEqual(world.Hy.lakeView, before);
});
