'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const CORE = path.join(__dirname, '../site/engine/core');

function loadContext(extra = []) {
    const G = {};
    const ctx = { console };
    ctx.self = G;
    ctx.globalThis = G;
    vm.createContext(ctx);
    for (const f of ['noise-core.js', 'noise.js', 'climate.js', 'soil.js', 'hydro.js', ...extra, 'render.js']) {
        vm.runInContext(fs.readFileSync(path.join(CORE, f), 'utf8'), ctx);
    }
    return G;
}

function makeWorld(W, H, radius) {
    const N = W * H;
    const elev = new Float32Array(N).fill(1000);
    const lakeRel = new Float32Array(N).fill(1000);
    const T0 = [];
    const Ps = [];
    for (let s = 0; s < 4; s++) {
        T0.push(new Float32Array(N).fill(288));
        Ps.push(new Float32Array(N).fill(1000));
    }
    return {
        cfg: { seed: 4242, radius, terrainV: 2 },
        P: { W, H, cW: W, cH: H, elev, plates: [], maxE: 6000 },
        Hy: {
            dispElev: elev,
            lakeRel,
            lakeLv: new Float32Array(N).fill(0),
            lakeNear: new Float32Array(N).fill(10),
            lake: new Uint8Array(N),
            lakeSoft: new Float32Array(N),
            lakeView: new Float32Array(N),
            lakeSize: new Uint32Array(N),
            basinCount: 0,
            wetSoft: new Float32Array(N),
            deltaSoft: new Float32Array(N),
        },
        Cv: {
            W,
            H,
            countries: [],
            provinces: [],
            speciesLibraries: [],
            country: new Int32Array(N).fill(-1),
            countryF: new Int32Array(N).fill(-1),
            cultures: [],
            languages: [],
            religions: [],
            province: new Int32Array(N).fill(-1),
            cultureF: null,
            languageF: null,
            religionF: null,
            dejureTitles: [],
            stats: { populationDensityUniform: true },
        },
        K: { T0, Ps },
        Cl: {
            snow: new Uint8Array(N),
            snowLine: new Float32Array(N).fill(3500),
            Pann: new Float32Array(N).fill(800),
            Tann: new Float32Array(N).fill(10),
            biome: new Int32Array(N),
            frost: new Float32Array(N),
            veg: new Float32Array(N),
        },
    };
}

test('changing the renderer budget keeps terrain and lighting deterministic', () => {
    const G = loadContext();
    const world = makeWorld(64, 32, 6371);
    const original = world.P.elev.slice();
    const renderer = G.Render.create(world);
    const req = { x0: 28, y0: 15, s: 0.25, w: 48, h: 24, topic: 'terrain', aux: { coast: false, snow: true } };
    const pixels = renderer.render(req);
    for (const budget of [128, 256, 512, 2048, 4096]) {
        renderer.setCacheBudget(budget * 1024 * 1024);
        assert.deepEqual(renderer.render(req), pixels);
        assert.deepEqual(world.P.elev, original);
    }
});

function pxRgb(rgba, w, x, y) {
    const i = (y * w + x) * 4;
    return [rgba[i], rgba[i + 1], rgba[i + 2]];
}

function luma(rgb) {
    return 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
}

function closeSlope(elevation, snowClass) {
    const G = loadContext(['geomorph-fields.js']);
    // Use the close-range lighting passes on a controlled slope without erosion or river cuts.
    G.MesoTerrain = { createCache: () => ({}), sampleMeso: (_cache, _x, _y, out) => out };
    const world = makeWorld(64, 32, 375);
    for (let y = 0; y < 32; y++) {
        world.P.elev.fill(Math.max(250, Math.min(5800, elevation(y))), y * 64, (y + 1) * 64);
        world.Cl.snow.fill(snowClass(y), y * 64, (y + 1) * 64);
    }
    world.Hy.lakeRel.set(world.P.elev);
    const renderer = G.Render.create(world);
    return (s, h, snow) =>
        renderer.render({ x0: 28, y0: 15.35, s, w: 1, h, topic: 'terrain', aux: { coast: false, relief: 1.45, snow } });
}

test('thin snow fades continuously across the 1% contour on a bright hillside', () => {
    const render = closeSlope(
        (y) => 1170 + 500 * (y - 16),
        (y) => (y >= 16 ? 1 : 0)
    );
    const bare = render(1 / 128, 32, false);
    const snow = render(1 / 128, 32, true);
    assert.ok(bare[0] > 245, 'the slope must be bright enough to trigger highlight compression');
    // Subtract the bare slope so the check only measures the contribution of snow.
    const tint = (i) => snow[i] - bare[i];
    for (let i = 4; i < snow.length; i++) {
        if (i % 4 === 3) continue;
        const change = tint(i) - tint(i - 4);
        assert.ok(Math.abs(change) <= 2, `snow introduced a ${change}-level seam at offset ${i}`);
    }
    assert.ok(tint(snow.length - 2) > 0, 'thin snow should still tint the slope');
});

test('close-up deep snow preserves highlight headroom, slope contrast and cool shadows', () => {
    const render = closeSlope(
        (y) => 5050 - 1550 * Math.abs(y - 16),
        () => 2
    );
    const img = render(1 / 80, 150, true);
    const lit = pxRgb(img, 1, 0, 30);
    const shade = pxRgb(img, 1, 0, 130);
    assert.ok(lit[0] > 230 && lit[0] < 244, `expected compressed snow highlights, got ${lit}`);
    assert.ok(luma(lit) - luma(shade) > 45, `lost snow contrast: ${lit} vs ${shade}`);
    assert.ok(shade[2] > shade[0] && lit[0] > lit[2], `lost warm/cool tint: ${lit} vs ${shade}`);
});

test('dry 5600 m terrain renders as alpine rock color (not white) when snow is absent', () => {
    const G = loadContext();
    const w = makeWorld(32, 16, 4000);
    w.P.elev.fill(5600);
    w.Hy.lakeRel.fill(5600);
    w.Cl.snow.fill(0);
    w.Cl.Pann.fill(20);
    w.Cl.snowLine.fill(3500);
    const R = G.Render.create(w);

    const noSnow = R.render({ x0: 8, y0: 4, s: 1, w: 8, h: 8, topic: 'terrain', aux: { snow: false, coast: false } });
    const dryWithSnowToggle = R.render({
        x0: 8,
        y0: 4,
        s: 1,
        w: 8,
        h: 8,
        topic: 'terrain',
        aux: { snow: true, coast: false },
    });

    const cNoSnow = pxRgb(noSnow, 8, 4, 4);
    const cDry = pxRgb(dryWithSnowToggle, 8, 4, 4);
    for (const c of [cNoSnow, cDry]) {
        assert.ok(c[0] < 145 && c[1] < 135 && c[2] < 135, `expected alpine rock RGB, got ${c.join(',')}`);
        assert.ok(c[0] > 85 && c[1] > 80 && c[2] > 75, `expected mid-tone warm slate rock, got ${c.join(',')}`);
    }
});

test('snow-covered mountain slopes retain strong lit-vs-shaded luminance contrast and cool-shadow tint', () => {
    const G = loadContext();
    const W = 32;
    const H = 16;
    // Radius chosen so cellKm ~ 1.96 km; 700 m drop per cell gives ~20 deg slope (high snow retention)
    const w = makeWorld(W, H, 10);
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const dist = Math.hypot(x - 16, y - 8);
            const e = Math.max(2000, 5200 - dist * 420);
            w.P.elev[y * W + x] = e;
            w.Hy.lakeRel[y * W + x] = e;
        }
    }
    w.Cl.snow.fill(2);
    w.Cl.snowLine.fill(2400);
    w.Cl.Pann.fill(1000);

    const R = G.Render.create(w);
    const img = R.render({
        x0: 10,
        y0: 2,
        s: 1,
        w: 13,
        h: 13,
        topic: 'terrain',
        aux: { snow: true, coast: false, relief: 1.5 },
    });

    // Peak is at (x=16, y=8) -> image coords (6, 6)
    // NW-facing slope is at (4, 4); SE-facing slope is at (8, 8)
    const lit = pxRgb(img, 13, 4, 4);
    const shaded = pxRgb(img, 13, 8, 8);
    const lumLit = luma(lit);
    const lumShaded = luma(shaded);

    assert.ok(lumLit - lumShaded > 35, `expected strong snow shading contrast, got lit=${lit} shaded=${shaded}`);
    assert.ok(shaded[2] > shaded[0] + 4, `expected cool glacier-blue shadow tint (b > r), got ${shaded}`);
    assert.ok(lit[0] >= lit[2], `expected warm-ivory lit snow (r >= b), got ${lit}`);
});

test('steep cliffs shed snow compared to gentle slopes at identical elevation above snowline', () => {
    const G = loadContext();
    const W = 32;
    const H = 16;
    // cellKm = 2*pi*5 / 32 ~ 0.982 km = 982 m
    const w = makeWorld(W, H, 5);
    w.P.elev.fill(4200);
    // Region A (around x=8, y=8): flat/gentle at 4200 m
    // Region B (around x=22, y=8): steep E-W cliff passing through 4200 m with ~2000 m/cell (~64 deg slope)
    for (let y = 0; y < H; y++) {
        w.P.elev[y * W + 21] = 2200;
        w.P.elev[y * W + 22] = 4200;
        w.P.elev[y * W + 23] = 5800;
    }
    w.Hy.lakeRel.set(w.P.elev);
    w.Cl.snow.fill(2);
    w.Cl.snowLine.fill(2200);
    w.Cl.Pann.fill(1000);

    const R = G.Render.create(w);
    // Use tiny relief so hillshading does not confound albedo comparison between gentle and cliff
    const img = R.render({
        x0: 0,
        y0: 0,
        s: 1,
        w: W,
        h: H,
        topic: 'terrain',
        aux: { snow: true, coast: false, relief: 0.001 },
    });

    const gentle = pxRgb(img, W, 8, 8);
    const cliff = pxRgb(img, W, 22, 8);
    assert.ok(luma(gentle) > 210, `expected bright snow on gentle slope, got ${gentle}`);
    assert.ok(luma(cliff) < 165, `expected snow-shed bare rock on steep cliff, got ${cliff}`);
    assert.ok(luma(gentle) - luma(cliff) > 60, `expected strong snow shedding contrast, gentle=${gentle} cliff=${cliff}`);
});

test('aspect snowline bias flips sign between northern and southern hemispheres', () => {
    const G = loadContext();
    const W = 32;
    const H = 32;
    // cellKm = 2*pi*8 / 32 ~ 1.57 km
    const w = makeWorld(W, H, 8);
    w.P.elev.fill(2600);
    // Build two identical E-W ridges:
    // Northern Hemisphere ridge crest at y=8 (+45 deg N): north-facing at y=7, south-facing at y=9
    // Southern Hemisphere ridge crest at y=24 (-45 deg S): north-facing at y=23, south-facing at y=25
    for (let x = 0; x < W; x++) {
        for (const crestY of [8, 24]) {
            w.P.elev[(crestY - 2) * W + x] = 2200;
            w.P.elev[(crestY - 1) * W + x] = 3000;
            w.P.elev[crestY * W + x] = 3800;
            w.P.elev[(crestY + 1) * W + x] = 3000;
            w.P.elev[(crestY + 2) * W + x] = 2200;
        }
    }
    w.Hy.lakeRel.set(w.P.elev);
    w.Cl.snow.fill(2);
    w.Cl.snowLine.fill(3050);
    w.Cl.Pann.fill(1000);

    const R = G.Render.create(w);
    // Tiny relief isolates pure snow coverage from directional hillshading
    const img = R.render({
        x0: 0,
        y0: 0,
        s: 1,
        w: W,
        h: H,
        topic: 'terrain',
        aux: { snow: true, coast: false, relief: 0.001 },
    });

    const nhNorthFacing = luma(pxRgb(img, W, 16, 7));
    const nhSouthFacing = luma(pxRgb(img, W, 16, 9));
    const shNorthFacing = luma(pxRgb(img, W, 16, 23));
    const shSouthFacing = luma(pxRgb(img, W, 16, 25));

    // In NH, north-facing slope is cooler -> holds more snow (brighter) than south-facing
    assert.ok(
        nhNorthFacing > nhSouthFacing + 10,
        `expected NH north-facing snowier than south-facing: N=${nhNorthFacing.toFixed(1)} S=${nhSouthFacing.toFixed(1)}`
    );
    // In SH, south-facing slope is cooler -> holds more snow (brighter) than north-facing
    assert.ok(
        shSouthFacing > shNorthFacing + 10,
        `expected SH south-facing snowier than north-facing: S=${shSouthFacing.toFixed(1)} N=${shNorthFacing.toFixed(1)}`
    );
});

test('high-altitude upland relief retains sharp alpine amplitude and stays aligned with sampleElev', () => {
    const G = loadContext();
    const w = makeWorld(32, 16, 200);
    w.P.elev.fill(5200);
    w.Hy.lakeRel.fill(5200);
    const R = G.Render.create(w);
    const req = { x0: 10, y0: 8, s: 1 / 64, w: 64, h: 8, pad: 1, topic: 'terrain', field: 'height' };
    const { height } = R.render(req);
    const span = Math.max(...height) - Math.min(...height);
    assert.ok(span > 120, `expected strong high-altitude relief span > 120 m, got ${span.toFixed(1)} m`);
    for (let i = 0; i < height.length; i += 17) {
        const x = i % req.w;
        const y = Math.floor(i / req.w);
        const point = R.sampleElev(req.x0 + (x + 0.5) * req.s, req.y0 + (y + 0.5) * req.s, req.s, 1);
        assert.ok(Math.abs(height[i] - point) < 0.01, `height mismatch: ${height[i]} vs ${point}`);
    }
});

test('rotating strike around an isolated mountain peak at large global coordinates stays free of aliasing stripes', () => {
    const G = {};
    const ctx = { console };
    ctx.self = G;
    ctx.globalThis = G;
    vm.createContext(ctx);
    for (const f of [
        'noise-core.js',
        'noise.js',
        'climate.js',
        'soil.js',
        'hydro.js',
        'geomorph-fields.js',
        'meso-terrain.js',
        'render.js'
    ]) {
        vm.runInContext(fs.readFileSync(path.join(CORE, f), 'utf8'), ctx);
    }

    const W = 64;
    const H = 32;
    const w = makeWorld(W, H, 6371);
    // Conical peak near x = 44 (global x ~ 27,500 km) so strike rotates 360 deg around the summit
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const dx = x - 44;
            const dy = y - 16;
            const h = 300 + 6200 * Math.exp(-(dx * dx + dy * dy) / 14);
            w.P.elev[y * W + x] = h;
            w.Hy.lakeRel[y * W + x] = h;
        }
    }
    const R = G.Render.create(w);
    // Zoomed-in tile across the summit (s = 1/32 => ~19.5 km/px? Actually cellKm = 625 km, s = 1/200 => ~3.1 km/px)
    const s = 1 / 200;
    const req = { x0: 43.2, y0: 15.2, s, w: 64, h: 64, pad: 1, topic: 'terrain', field: 'height' };
    const { height } = R.render(req);

    // Measure pixel-to-pixel height gradient; global-origin rotation bug produced > 800 m jumps over ~3 km
    let maxStep = 0;
    let sumStep = 0;
    let count = 0;
    for (let y = 0; y < req.h; y++) {
        for (let x = 1; x < req.w; x++) {
            const d = Math.abs(height[y * req.w + x] - height[y * req.w + x - 1]);
            if (d > maxStep) maxStep = d;
            sumStep += d;
            count++;
        }
    }
    const meanStep = sumStep / count;
    assert.ok(maxStep < 260, `expected smooth relief without strike-rotation spikes, got maxStep=${maxStep.toFixed(1)} m`);
    assert.ok(meanStep < 55, `expected realistic mean pixel step < 55 m, got ${meanStep.toFixed(1)} m`);
});
