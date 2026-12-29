'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const esbuild = require('esbuild');
const output = esbuild.buildSync({
    stdin: {
        contents: "export * from './globe-coast.js'; export * from './globe-region.js';",
        resolveDir: require('node:path').resolve(__dirname, '../src/globe')
    },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node'
});
const mod = {};
new Function('module', output.outputFiles[0].text)(mod);
const { registerCoast, coastVersion, bindCoasts, refineCoast, regionSurface, paintCoast } = mod.exports;
const world = () => ({ width: 360, height: 180, radiusKm: 360 / Math.PI / 2 });
const ring = (kind, pts) => ({ kind, pts: Float32Array.from(pts) });
function harbour(id = 0, x = 0) {
    const frame = { originX: x, originY: 90, metresX: 1000, metresY: 1000, half: 300, n: 31 };
    const waterKind = Uint8Array.from({ length: 31 * 31 }, (_, i) => (i % 31 < 15 ? 1 : 0));
    // Parent ocean lies west of x = -10 m. The local survey extends it
    // east to 75 m and leaves a reverse-wound island centred at -90 m.
    const water = [
        ring(1, [-315, -315, 75, -315, 75, 315, -315, 315]),
        ring(1, [-125, -45, -125, 45, -55, 45, -55, -45])
    ];
    return { id, frame, input: { waterKind }, skeleton: { water } };
}
function spec(x = 0, m = 5) {
    const n = 1 + 600 / m;
    return { width: n, rows: n, step: m / 1000, stepX: m / 1000, x0: x - 0.3, y0: 89.7, key: 'region/' + m };
}
function grid(s) {
    const z = new Float32Array(s.width * s.rows),
        wet = new Uint8Array(z.length);
    for (let i = 0; i < z.length; i++) {
        if ((i % s.width) * s.stepX < 0.29) wet[i] = 255;
        else z[i] = 8;
    }
    return { elevation: z, water: wet };
}
const index = (s, x, y = 0) => Math.round((300 + y) / 1000 / s.step) * s.width + Math.round((300 + x) / 1000 / s.stepX);

test('港城岸线 · 城市局部原点优先，区域高度、海陆材质和碰撞在经度边界及相邻分辨率一致', () => {
    const t = world(),
        city = harbour();
    assert.equal(registerCoast(t, city), true);
    assert.equal(registerCoast(t, city), false);
    assert.equal(coastVersion(t), 1);
    assert.equal(coastVersion(world()), 0);
    for (const s of [spec(0), spec(360, 10), spec(-360, 5)]) {
        bindCoasts(t, s);
        const data = grid(s);
        const surface = regionSurface(t, s, data, () => 0);
        assert.match(surface.key, /coast/);
        for (const [x, sea] of [
            [-180, true],
            [-90, false],
            [-40, true],
            [30, true],
            [100, false]
        ]) {
            const k = index(s, x);
            assert.equal(surface.map.image.data[k * 4], sea ? 255 : 0);
            assert.equal(surface.relief.elevation[k] === 0, sea);
            assert.equal(surface.height(0, 0, 0, x / 1000, 90) > 0.01, !sea);
        }
        assert.equal(data.elevation[index(s, 300)], 8);
        assert.equal(data.water[index(s, 20, -300)], 0);
        surface.map.dispose();
    }
    const far = spec(125);
    bindCoasts(t, far);
    assert.equal(far.key, 'region/5');
});

test('港城岸线 · 向内陆移位的港口只修改其窗口，新增港口不使异地网格失效', () => {
    const t = world();
    registerCoast(t, harbour(5, 203));
    const local = bindCoasts(t, spec(203));
    registerCoast(t, harbour(11, 75));
    assert.equal(bindCoasts(t, spec(203)).key, local.key);
    const remote = spec(99),
        a = grid(remote),
        b = grid(remote);
    assert.deepEqual(refineCoast(t, remote, a), b);
    const s = spec(203);
    const g = refineCoast(t, s, grid(s));
    assert.equal(g.water[index(s, 30)], 255);
});

test('河城桥位 · 桥下水道采用城镇精细河形并保留内陆河面高程', () => {
    const t = world(),
        city = harbour();
    city.input.waterKind.fill(0);
    city.skeleton.water = [ring(3, [12, -310, 19, -310, 19, 310, 12, 310])];
    assert.equal(registerCoast(t, city), true);
    const s = spec(0, 10),
        g = grid(s);
    g.elevation.fill(550);
    g.water.fill(0);
    refineCoast(t, s, g);
    assert.ok(g.elevation.every((v) => v === 550));
    const row = ((s.rows - 1) / 2) * 4;
    const dx = ((s.width - 1) / 2) * 4;
    const mask = g.channels.subarray(row * s.width * 4 + dx, row * s.width * 4 + dx + 16);
    assert.ok(mask.some((v) => v > 0));
    assert.equal(mask[0], 0);
    assert.equal(mask[15], 0);

    // Zooming into a completely dry block clears the parent river but
    // must not upload a new texture full of zeroes.
    const dry = { ...s, width: 7, rows: 3, x0: 0.1, y0: 90 };
    const data = grid(dry);
    data.water.fill(0);
    refineCoast(t, dry, data);
    assert.equal(data.channels, undefined);
    data.channels = new Uint8Array(16 * dry.width * dry.rows).fill(190);
    refineCoast(t, dry, data);
    assert.equal(data.channels.some(Boolean), false);
});

test('港城岸线 · 保留岸后高地，并在内存紧张时保留近期港口，淘汰旧窗口', () => {
    const t = world();
    const cities = Array.from({ length: 10 }, (_, i) => harbour(i, i));
    for (const city of cities) registerCoast(t, city);
    const s = spec(9);
    const g = grid(s);
    g.elevation.fill(340);
    refineCoast(t, s, g);
    assert.equal(g.elevation[index(s, 30)], 0);
    assert.equal(g.elevation[index(s, 210)], 340);
    assert.match(bindCoasts(t, spec(0)).key, /coast/);
    registerCoast(t, cities[1]);
    assert.doesNotMatch(bindCoasts(t, spec(0), 'low').key, /coast/);
    assert.doesNotMatch(bindCoasts(t, spec(6), 'critical').key, /coast/);
    assert.match(bindCoasts(t, spec(1)).key, /coast/);
    const key = bindCoasts(t, s).key;
    assert.match(key, /coast/);
    assert.equal(bindCoasts(t, s).key, key);
});

test('港城专题 · 沿用原专题水色与陆色，保留细节小岛且只改动岸线变化处', () => {
    const t = world();
    registerCoast(t, harbour());
    const width = 120;
    const water = [54, 110, 185, 255],
        land = [211, 159, 132, 255];
    for (const cx of [0, 360]) {
        const pixels = new Uint8ClampedArray(width * width * 4);
        for (let i = 0; i < width * width; i++) pixels.set(i % width < 58 ? water : land, 4 * i);
        const ctx = {
            getImageData(x, y, w, h) {
                assert.deepEqual([x, y, w, h], [0, 0, width, width]);
                return { data: pixels.slice() };
            },
            putImageData(img) {
                pixels.set(img.data);
            }
        };
        const read = (x) => [...pixels.slice((60 * width + x) * 4, (60 * width + x + 1) * 4)];
        const opts = { cx, cy: 90, spanW: 0.6, spanH: 0.6, ow: width, oh: width };
        assert.ok(paintCoast(t, ctx, opts, 'country') > 0);
        assert.deepEqual(read(42), land);
        assert.deepEqual(read(66), water);
        assert.deepEqual(read(96), land);
        assert.deepEqual(read(10), water);
    }
});

test('港城岸线 · 细化海港与同城内河独立取样，桥下河水保留原有高程', () => {
    const t = world(),
        city = harbour();
    city.skeleton.rivers = [Float32Array.of(180, -310, 15, 180, 310, 15)];
    registerCoast(t, city);
    const s = bindCoasts(t, { ...spec(0, 20), town: true });
    const data = grid(s);
    const surface = regionSurface(
        t,
        s,
        data,
        () => 0,
        () => false
    );
    const { width, height, data: bands } = surface.channels.image;
    assert.equal(width, s.width * 4);
    assert.equal(bands.length, width * height * 4);
    const at = (x) => 4 * (width * Math.floor(height / 2) + Math.floor(width / 2 + x / 5));
    assert.ok(bands[at(50) + 1] > 200);
    assert.equal(bands[at(-90) + 1], 0);
    assert.ok(bands[at(180)] > 200);
    assert.ok(data.elevation[index(s, 180)] > 0);
    surface.map.dispose();
    surface.channels.dispose();
});

test('港城岸线 · 细溪在城门两侧连续穿过子像素网格，干壕不积水', () => {
    const t = world(),
        city = harbour();
    city.skeleton.creeks = [Float32Array.of(180, -300, 8, 180, 300, 9)];
    city.skeleton.fort = { moats: [{ water: false, w: 12, pts: [220, -300, 220, 300] }] };
    registerCoast(t, city);
    const s = bindCoasts(t, { ...spec(0, 20), town: true });
    const surface = regionSurface(
        t,
        s,
        grid(s),
        () => 0,
        () => false
    );
    const { width, height, data } = surface.channels.image;
    for (let j = height / 4; j < (height * 3) / 4; j++) {
        const k = 4 * (j * width + width / 2 + 36);
        assert.ok(data[k] >= 180);
        assert.equal(data[k + 4 * 8], 0);
    }
    surface.map.dispose();
    surface.channels.dispose();
});
