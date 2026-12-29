'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const esbuild = require('esbuild');

const fieldSource = fs.readFileSync(require.resolve('../src/globe/globe-field.js'), 'utf8');
const moduleField = {};
new Function('module', esbuild.transformSync(fieldSource, { format: 'cjs' }).code)(moduleField);
const { createField } = moduleField.exports;

function surface() {
    const width = 8,
        height = 4,
        n = width * height;
    const elevation = Int16Array.from({ length: n }, (_, i) => 300 + ((i * 13) % 101));
    const colors = new Uint8Array(4 * n);
    for (let i = 0; i < n; i++) colors.set([70 + i, 135, 76, 255], 4 * i);
    return { width, height, elevation, colors, radiusKm: 6371, seed: 123 };
}

// x, y 直接表示模拟网格中的格心索引，支持分数。
function ray(x, y) {
    const lon = ((x + 0.5) / 8 - 0.5) * Math.PI * 2,
        lat = (0.5 - (y + 0.5) / 4) * Math.PI;
    return [Math.cos(lat) * Math.cos(lon), Math.sin(lat), -Math.cos(lat) * Math.sin(lon)];
}

function rgba(field, p, footprint = 1) {
    const pixels = new Uint8Array(12).fill(19);
    field.paint(...p, pixels, 4, footprint);
    assert.deepEqual([...pixels.subarray(0, 4), ...pixels.subarray(8)], Array(8).fill(19));
    return Array.from(pixels.subarray(4, 8));
}

test('球面地表 · 按模拟网格格心定位，原始高程不随细化改变', () => {
    const terrain = surface(),
        field = createField(terrain);
    for (let i = 0; i < terrain.elevation.length; i++) {
        const p = ray(i % 8, i >> 3);
        assert.ok(Math.abs(field.height(...p) - terrain.elevation[i]) < 1e-9);
        assert.deepEqual(rgba(field, p, 10000), Array.from(terrain.colors.subarray(i * 4, i * 4 + 4)));
    }
    assert.throws(() => createField({ ...terrain, width: 7 }), /格网/);
    assert.throws(() => createField({ ...terrain, radiusKm: 0 }), /格网/);
});

test('球面地表 · 日界线两侧和南北极的高度与纹理连续', () => {
    const field = createField(surface());
    for (const [p, q] of [
        [
            [-1, 0, +0],
            [-1, 0, -0]
        ],
        [ray(-0.5 + 1e-12, 2.2), ray(7.5 - 1e-12, 2.2)],
        [ray(1, -0.5), ray(5, -0.5)],
        [ray(0, 3.5), ray(6, 3.5)]
    ]) {
        assert.ok(Math.abs(field.height(...p) - field.height(...q)) < 1e-6);
        assert.deepEqual(rgba(field, p), rgba(field, q));
    }
});

test('球面地表 · 海平面截断、岸线不串色，湖面水平并与岸坡衔接', () => {
    const terrain = surface();
    terrain.elevation.fill(100);
    terrain.elevation[9] = -100;
    terrain.elevation[11] = 50;
    terrain.colors.set([20, 54, 112, 0], 9 * 4);
    terrain.colors.set([40, 90, 128, 0], 11 * 4);
    const field = createField(terrain);
    assert.equal(field.height(...ray(1, 1)), 0);
    assert.equal(field.height(...ray(1.4, 1)), 0);
    assert.deepEqual(rgba(field, ray(1.4, 1)), [20, 54, 112, 0]);
    const soil = new Uint8Array(4);
    assert.ok(field.paint(...ray(1.4, 1), soil, 0, 10000, true));
    assert.deepEqual([...soil], [80, 135, 76, 255]);
    assert.deepEqual(rgba(field, ray(1.4, 1)), [20, 54, 112, 0]);
    assert.ok(field.height(...ray(1.6, 1)) > 0);
    assert.equal(rgba(field, ray(1.6, 1))[3], 255);
    assert.ok(rgba(field, ray(1.6, 1))[2] < 100);
    assert.equal(field.height(...ray(3.2, 1.1)), 50);
    assert.deepEqual(rgba(field, ray(3.2, 1.1)), [40, 90, 128, 0]);
    assert.ok(Math.abs(field.height(...ray(3.50000001, 1)) - 50) < 1e-5);
});

test('球面地表 · 访问顺序、纹理足迹和实例互不影响，种子改变局部细节', () => {
    const terrain = surface(),
        field = createField(terrain),
        again = createField(terrain);
    const p = ray(1.28, 1.32),
        h = field.height(...p);
    const sample = (f, footprint = 1) => Array.from({ length: 8 }, (_, i) => rgba(f, ray(i + 0.28, 1.32), footprint));
    const color = sample(field);
    const coarse = sample(field, 1e5);
    for (let i = 0; i < 100; i++) {
        field.height(...ray((i * 5) % 8, i % 4));
        rgba(field, ray((i * 3) % 8, i % 4), 10);
    }
    assert.equal(field.height(...p), h);
    assert.equal(again.height(...p), h);
    assert.deepEqual(sample(again), color);
    assert.notDeepEqual(color, coarse);
    const other = createField({ ...terrain, seed: 456 });
    assert.equal(field.baseHeight(...p), other.baseHeight(...p));
    assert.notEqual(other.height(...p), h);
    assert.notDeepEqual(sample(other), color);
});

test('球面地表 · 推演 Worker 独立传输全球高程、湖面、群系、积雪和岩性，不分离世界原数组', () => {
    const code = ['04', '06']
        .map((part) => fs.readFileSync(require.resolve('../src/sim/parts/worker/' + part + '-body.ts'), 'utf8'))
        .join('\n');
    const loader = new Function(
        'world',
        'GWor',
        'inWorker',
        esbuild.transformSync(code, { loader: 'ts' }).code + '\nreturn handle;'
    );
    const n = 32;
    const world = {
        cfg: { seed: -1, radius: 6371 },
        P: { W: 8, H: 4, elev: new Float32Array(n).fill(100), lithology: new Uint8Array(n) },
        Hy: { lake: new Uint8Array(n), lakeLv: new Float32Array(n) },
        Cl: { biome: new Uint8Array(n).fill(3), veg: new Uint8Array(n).fill(184), snow: new Uint8Array(n) }
    };
    world.P.elev.set([-2800, -0.2, 0.2, 120, 130, 0, 5100, 5100]);
    world.P.lithology[7] = 1;
    world.Hy.lake[3] = 1;
    world.Hy.lakeLv[3] = 440;
    world.Cl.snow[4] = 2;
    const handle = loader(
        world,
        { Noise: { simplex2: () => () => 0 }, Climate: { BIOMES: Array(13).fill(['', '#ffffff']) } },
        false
    );
    let result;
    handle({ type: 'globeAssets', w: 16, h: 8, id: 7 }, (msg, buffers) => {
        result = structuredClone(msg, { transfer: buffers });
        if (msg.terrain) {
            assert.equal(msg.terrain.elevation.byteLength, 0);
            assert.equal(msg.terrain.colors.byteLength, 0);
            assert.equal(msg.terrain.ecology.byteLength, 0);
        }
    });
    assert.equal(result.type, 'globeAssets', result.message);
    const t = result.terrain;
    assert.equal(t.seed, 0xffffffff);
    assert.equal(t.radiusKm, 6371);
    assert.equal(result.albedo.length, 16 * 8 * 4);
    assert.deepEqual(Array.from(t.elevation.subarray(0, 8)), [-2800, -1, 1, 440, 130, 0, 5100, 5100]);
    assert.deepEqual(Array.from(t.ecology.subarray(0, 8)), [255, 0, 255, 0, 3, 184, 255, 0]);
    assert.equal(world.Cl.veg[2], 184);
    assert.equal(t.colors[3], 0);
    assert.equal(t.colors[2 * 4 + 3], 255);
    assert.equal(t.colors[3 * 4 + 3], 0);
    assert.deepEqual(Array.from(t.colors.subarray(16, 20)), [240, 243, 246, 255]);
    assert.notDeepEqual(t.colors.subarray(24, 28), t.colors.subarray(28, 32));
    assert.equal(world.P.elev[3], 120);
    assert.equal(world.Hy.lakeLv[3], 440);
    assert.equal(createField(t).height(...ray(3, 0)), 440);
});
