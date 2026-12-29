'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const esbuild = require('esbuild');
const bundle = esbuild.buildSync({
    stdin: {
        contents: `export * from '../src/globe/globe-shadows.js';
        export * from '../src/globe/globe-quality.js';
        export { Vector3, Vector4, Quaternion } from 'three';`,
        resolveDir: __dirname
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs'
});
const mod = {};
new Function('module', bundle.outputFiles[0].text)(mod);
const { sweepShadow, solarFrame, createShadows, createQuality, Quaternion, Vector3, Vector4, shadowBytes } =
    mod.exports;
const terrain = { width: 2048, height: 1024, radiusKm: 6371 };
const width = 97,
    rows = 81,
    x0 = 1024 - 48 / 16,
    y0 = 512 - 40 / 16;
function surface(height) {
    return {
        spec: { width, rows, stepX: 1 / 16, step: 1 / 16, x0, y0 },
        relief: {
            elevation: Float32Array.from({ length: width * rows }, (_, i) => height(i % width, Math.floor(i / width))),
            dxMeters: 10,
            dyMeters: 20
        },
        uv: () => [0.5, 0.5]
    };
}
const ridge = surface((x) => (x === 58 ? 100 : 0));
const flat = surface(() => 0);
function field(grid, east, south, up, scale = 1, disk = 0.00465) {
    const data = new Uint8Array(4 * width * rows);
    const n = Math.hypot(east, south, up);
    const shaded = sweepShadow(
        grid,
        { east: east / n, south: south / n, up: up / n, fade: 1 },
        scale,
        6371000,
        disk,
        data,
        new Float32Array(4 * width)
    );
    return { shaded, read: (x, y = 40, c = 0) => data[4 * (x + width * y) + c] };
}

test('山影 · 迎光坡、背光坡和太阳高度决定影长，地面距离与夸张倍率独立', () => {
    const low = field(ridge, 1, 0, 0.3),
        high = field(ridge, 1, 0, 2),
        west = field(ridge, -1, 0, 0.3);
    assert.equal(low.read(48), 255);
    assert.equal(low.read(68), 0);
    assert.equal(high.read(48), 0);
    assert.equal(west.read(48), 0);
    assert.equal(west.read(68), 255);
    assert.equal(field(ridge, 1, 0, 2, 4).read(48), 255);
    assert.ok(low.shaded > high.shaded);
    assert.ok(field(ridge, 1, 0, 0.47, 1, 0.06).read(38) < field(ridge, 1, 0, 0.47).read(38));
    assert.equal(field(flat, 1, 0, 0.01).shaded, 0);
    assert.equal(field(ridge, 1, 0, -0.3).shaded, 0);
    assert.equal(field(ridge, 0, 0, 1).shaded, 0);
    const wall = surface((x, y) => (y === 50 ? 100 : 0));
    assert.equal(field(wall, 0, 1, 0.4).read(48), 255);
    const soft = field(wall, 0, 1, 0.6);
    assert.equal(soft.read(48, 39), 0);
    assert.equal(soft.read(48, 40), 16); // outer tap of the two-cell penumbra
    assert.ok(soft.read(48, 41) > soft.read(48, 40));
});

test('山影 · 天空遮蔽只压暗凹地，法线和日界线两侧的太阳方向一致', () => {
    const ramp = field(
        surface((x, y) => x * 5 + y * 2),
        0.2,
        1,
        1
    );
    assert.equal(ramp.read(48, 40, 1), 0);
    assert.ok(ramp.read(48, 40, 2) < 128 && ramp.read(48, 40, 3) > 128);
    const v = field(
        surface((x) => Math.abs(x - 48) * 6),
        0.7,
        1,
        1
    );
    assert.ok(v.read(48, 40, 1) > 0);
    assert.equal(v.read(0, 40, 1), 0);
    const sun = new Vector3(0.08, 0.2, -0.98).normalize();
    const a = solarFrame(terrain, ridge.spec, sun),
        b = solarFrame(terrain, { ...ridge.spec, x0: x0 + terrain.width }, sun);
    assert.ok(a.east > 0 && a.south < 0 && a.up > 0);
    for (const k of Object.keys(a)) assert.ok(Math.abs(a[k] - b[k]) < 1e-12);
});

test('山影 · 宽谷和斜向沟槽遮蔽天空，太阳方向只影响直射光', () => {
    const valley = surface((x) => 8 * Math.max(0, Math.abs(x - 48) - 6));
    const diagonal = surface((x, y) => (Math.abs(x - 48) === 4 && x - 48 === y - 40 ? 50 : 0));
    for (const grid of [valley, diagonal]) {
        const noon = field(grid, 0, 0, 1);
        const evening = field(grid, -1, 0.3, 0.1);
        assert.equal(noon.read(48), 0);
        assert.ok(noon.read(48, 40, 1) > 0);
        assert.equal(noon.read(48, 40, 1), evening.read(48, 40, 1));
        assert.equal(noon.read(48, 40, 2), 128);
        assert.equal(noon.read(48, 40, 3), 128);
    }
});

test('山影 · 日照和地形更替独立，窗口渐变、远山遮挡、禁用及资源回收', () => {
    const sky = createShadows(terrain),
        inv = new Quaternion(),
        sun = new Vector3(0.3, 0, -1);
    const grids = { previous: null, current: ridge, fraction: 1 };
    const point = new Vector3(1, 0, 0);
    const run = (quality = 1, cast = true) => sky.update(grids, sun, inv, 1, 0.00465, quality, true, cast);
    run();
    assert.equal(sky.diagnostics().cpuBytes, shadowBytes(width, rows));
    assert.equal(sky.visibility(point, grids), 0);
    run();
    assert.equal(sky.diagnostics().uploads, 1);
    const before = sky.uniforms.valleyShadow.value.image.data.slice();
    sun.x = 0.8;
    run();
    sun.x = 0.3;
    run();
    assert.deepEqual(sky.uniforms.valleyShadow.value.image.data, before);
    const prior = sky.diagnostics().builds;
    grids.previous = ridge;
    grids.current = flat;
    grids.fraction = 0.25;
    run();
    assert.equal(sky.diagnostics().builds, prior + 1);
    assert.equal(sky.visibility(point, grids), 0.25);
    grids.previous = null;
    grids.current = { ...flat, surround: ridge, outerUV: new Vector4(0.25, 0.25, 0.375, 0.375) };
    grids.fraction = 1;
    run();
    assert.equal(sky.visibility(point, grids), 0);
    run(1, false);
    assert.equal(sky.visibility(point, grids), 1);
    const count = sky.diagnostics().builds;
    sun.z = 1;
    run(1, false);
    assert.equal(sky.diagnostics().builds, count);
    run();
    assert.equal(sky.visibility(point, grids), 1);
    const texture = sky.uniforms.valleyShadow.value;
    let disposed = 0;
    texture.addEventListener('dispose', () => disposed++);
    run(0);
    assert.equal(disposed, 1);
    assert.equal(sky.diagnostics().gpuBytes, 0);
    assert.equal(sky.uniforms.valleyShadow.value, null);
    assert.equal(sky.visibility(point, grids), 1);
    run();
    sky.reset();
    assert.equal(sky.diagnostics().cpuBytes, 0);
});

test('自适应绘制 · 连续慢帧降档，单次尖峰忽略，停止后恢复，选层密度不抖动', () => {
    const q = createQuality(),
        base = q.display();
    q.sample(0, true);
    assert.equal(q.sample(180, true), base);
    for (let i = 2; i <= 18; i++) q.sample(i * 180, true);
    assert.equal(q.diagnostics().scale, 0.42);
    assert.equal(q.display(), base);
    assert.equal(q.sample(3500, false), base);
    assert.equal(q.sample(40000, true), base);
    for (let i = 0; i < 30; i++) q.sample(40050 + i * 42, true, true);
    assert.equal(q.diagnostics().scale, 1);
    q.set('fine');
    for (let i = 0; i < 22; i++) q.sample(i * 100, true);
    assert.equal(q.diagnostics().scale, 0.68);
    for (let i = 0; i < 80; i++) q.sample(2110 + 10 * i, true);
    assert.equal(q.diagnostics().scale, 1);
    q.set('fast');
    assert.equal(q.profile, 0);
    q.set('bad');
    assert.equal(q.profile, 1);
});

test('山影 · 无外谷时远山独立遮挡，跨网格过渡沿用外层，但转动太阳会失效', () => {
    const sky = createShadows(terrain);
    const sun = new Vector3(0.3, 0, -1);
    const inv = new Quaternion();
    const point = new Vector3(1, 0, 0);
    const transform = new Vector4(0.125, 0.125, 0.4375, 0.4375);
    const far = { ...flat, vista: ridge, vistaUV: transform };
    const grids = { current: far, previous: null, fraction: 1 };
    const run = () => sky.update(grids, sun, inv, 1, 0.00465, 1, true);
    run();
    assert.equal(sky.diagnostics().builds, 2);
    assert.equal(sky.visibility(point, grids), 0);
    grids.staged = { ...far, ridge: flat, ridgeUV: transform };
    run();
    // Only the new inner and ridge grids need solar sweeps.
    assert.equal(sky.diagnostics().builds, 4);
    grids.previous = grids.current;
    grids.current = grids.staged;
    grids.staged = null;
    grids.fraction = 0.5;
    run();
    assert.equal(sky.visibility(point, grids), 0);
    assert.equal(sky.diagnostics().builds, 4);
    sun.z = 1;
    run();
    assert.equal(sky.visibility(point, grids), 1);
    assert.equal(sky.diagnostics().builds, 8);
    grids.previous = null;
    grids.current = { ...flat };
    grids.fraction = 1;
    sun.z = -1;
    run();
    assert.equal(sky.visibility(point, grids), 1);
    sky.reset();
});

test('V14 城市和山脊的阴影页尺寸独立，过渡和日照更新保持同址像素与法线', () => {
    const sky = createShadows(terrain);
    const reference = createShadows(terrain);
    const sun = new Vector3(0.3, 0, -1);
    const inv = new Quaternion();
    const point = new Vector3(1, 0, 0);
    const center = new Vector4(0.125, 0.125, 0.4375, 0.4375);
    const town = {
        ...flat,
        spec: { ...flat.spec, width: 151, rows: 151, x0: 1024 - 75 / 16, y0: 512 - 75 / 16 },
        relief: { ...flat.relief, elevation: new Float32Array(151 * 151) },
        ridge,
        ridgeUV: center
    };
    const grids = { current: town, previous: ridge, fraction: 0.5 };
    const ref = { current: ridge, fraction: 1 };
    for (const angle of [0.3, 0.6, 0.3]) {
        sun.x = angle;
        for (const [shadows, area] of [[sky, grids], [reference, ref]]) {
            shadows.update(area, sun, inv, 1, 0.00465, 1, true);
        }
        const expected = reference.uniforms.valleyShadow.value.image.data;
        const mixed = sky.uniforms.valleyShadow.value.image;
        assert.equal(sky.visibility(point, grids), reference.visibility(point, ref));
        assert.equal(mixed.width, 151);
        const slot = sky.uniforms.shadowSlots.value.y + 2;
        assert.equal(sky.uniforms.shadowSizes.value[2 * slot], width);
        assert.equal(sky.uniforms.shadowSizes.value[2 * slot + 1], rows);
        for (let j = 0; j < rows; j++) {
            const k = (151 * slot + j) * 151 * 4;
            assert.deepEqual(mixed.data.subarray(k, k + width * 4), expected.subarray(j * width * 4, (j + 1) * width * 4));
        }
    }
    sky.reset();
    reference.reset();
});
