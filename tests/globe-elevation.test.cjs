'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const lib = {};
const { outputFiles } = require('esbuild').buildSync({
    stdin: {
        contents:
            "export * from './globe-elevation.js'; export * from './globe-region.js'; export * from './globe-profile.js'; export { inspectSection } from './globe-flight.js'; export { buildPatch } from './globe-mesh.js';",
        resolveDir: require('path').resolve(__dirname, '../src/globe')
    },
    platform: 'node',
    format: 'cjs',
    bundle: true,
    write: false
});
new Function('module', outputFiles[0].text)(lib);
const {
    surveyWindow,
    planeRequest,
    compareElevation,
    resolveElevation,
    regionSurface,
    transect,
    drainage,
    createRegions
} = lib.exports;
const terrain = { width: 1088, height: 544, radiusKm: 5200 };
const cell = (2e3 * Math.PI * terrain.radiusKm) / terrain.width;

function fixture() {
    const spec = surveyWindow(terrain, 180, 0, 1, 81);
    const elevation = Float32Array.from({ length: 81 * 81 }, (_, i) => 100 + Math.floor(i / 81) * 0.21);
    const water = new Uint8Array(elevation.length);
    const channels = new Uint8Array(4 * elevation.length);
    const frame = { originX: 0, originY: 272, metresX: cell, metresY: cell, half: 500 };
    const settlements = {
        world: { W: 1088, H: 544, roads: {} },
        city: { frame, skeleton: { roads: [{ pts: [-60, 0, 60, 0], w: 10, cls: 0 }] } }
    };
    return { spec, source: { elevation, water, channels }, settlements };
}
test('V11.5 自然地表只读，路基按需分配，精细河道的子像素也保留，计入缓存', () => {
    const { spec, source, settlements } = fixture();
    const i = 42 * 81 + 40,
        j = i - 8;
    source.channels[(42 * 2 + 1) * 162 + 81] = 255;
    const initial = structuredClone(source);
    const plain = resolveElevation(terrain, spec, source, null);
    assert.equal(plain.grid.elevation, source.elevation);
    assert.equal(plain.extraBytes, 0);
    const res = resolveElevation(terrain, spec, source, settlements);
    assert.equal(res.natural, source.elevation);
    assert.notEqual(res.grid.elevation, source.elevation);
    assert.equal(res.grid.elevation[i], source.elevation[i]);
    assert.ok(Math.abs(res.grid.elevation[j] - source.elevation[j]) > 0.3);
    const base = regionSurface(terrain, spec, source, () => 0);
    const town = regionSurface(terrain, spec, source, () => 0, null, null, settlements);
    assert.equal(town.cpuBytes - base.cpuBytes, source.elevation.byteLength);
    assert.deepEqual(town.relief.elevation, res.grid.elevation);
    assert.equal(town.relief.natural, source.elevation);
    assert.deepEqual(source, initial);
});
test('V11.5 跨日界线、粗细格及平面采样中心严格对齐，海底负深度保留', () => {
    const { spec, source } = fixture();
    assert.deepEqual(spec, surveyWindow(terrain, -180, 0, 1, 81));
    for (const stride of [1, 2]) {
        const req = planeRequest(spec, stride);
        assert.ok(Math.abs(req.x0 + (req.s * req.w) / 2) < 1e-13);
        assert.equal(req.y0 + (req.s * req.h) / 2, 272);
    }
    const plane = { height: source.elevation.slice(), lake: new Uint8Array(81 * 81) };
    plane.height[0] = -880;
    source.elevation[0] = 0;
    source.water[0] = 255;
    const coarse = { height: plane.height.filter((_, i) => (i % 81) % 2 === 0 && Math.floor(i / 81) % 2 === 0) };
    plane.height[1] += 1;
    const res = compareElevation(terrain, spec, source, resolveElevation(terrain, spec, source), plane, coarse);
    assert.equal(res.metrics.raw.max, 1);
    assert.equal(res.metrics.waterMismatch, 0);
    assert.equal(res.metrics.sameLevel, false);
    assert.equal(res.metrics.lod.max, 0);
    assert.equal(res.data.plane[0], -880);
    assert.equal(res.data.delta[0], 0);
    assert.equal(res.metrics.raw.count, 6561);
    const line = transect(res, { x: 4, y: 10 }, { x: 7, y: 14 });
    assert.equal(line.length, 5);
    assert.ok(Math.abs(line.at(-1).distance - 5) < 1e-8);
    assert.equal(drainage(res).length, 6561);
    plane.height[1] = NaN;
    assert.throws(
        () => compareElevation(terrain, spec, source, resolveElevation(terrain, spec, source), plane, coarse),
        /无效值/
    );
});
test('V11.5 同址跨视图复用一次采样，建设更新和世界切换后不复用旧结果', async () => {
    const data = new Map();
    const cache = {
        get: (k) => data.get(k),
        set: (k, v, cpu) => {
            assert.ok(cpu > 0);
            data.set(k, v);
        }
    };
    let calls = 0;
    const app = {
        _worldGen: 2,
        async call(type, { req, width, rows }) {
            calls++;
            if (type === 'globeGrid')
                return {
                    worldGen: 2,
                    elevation: new Float32Array(width * rows).fill(120),
                    water: new Uint8Array(width * rows)
                };
            assert.equal(type, 'exportHeight');
            return { data: { height: new Float32Array(req.w * req.h).fill(120), lake: new Uint8Array(req.w * req.h) } };
        }
    };
    const { settlements } = fixture();
    const r = createRegions(terrain, {}, cache, () => {}, app, false, settlements);
    const a = await r.compare(-180, 0, 16);
    assert.equal(a.metrics.sameLevel, true);
    assert.equal(await r.compare(-180, 0, 16), a);
    assert.equal(calls, 3);
    settlements.world.roads = {};
    assert.notEqual(await r.compare(-180, 0, 16), a);
    assert.equal(calls, 6);
    const late = r.compare(18, 6, 128);
    app._worldGen++;
    await assert.rejects(late, { name: 'AbortError' });
    await assert.rejects(r.compare(-180, 0, 16), /世界/);
    assert.equal(data.size, 1);
});

test('V11.5 实际剖面使用场景网格，区分采样尺度、夸张和过渡，剔除范围不补高程', () => {
    const { buildPatch, inspectSection } = lib.exports;
    const tile = { face: 0, z: 14, x: 8192, y: 8192 };
    const scale = 8 / (terrain.radiusKm * 1000);
    const patch = (height) => {
        const p = buildPatch(tile, () => height, scale);
        p.update(0, 1, [1, 1, 1, 1]);
        return p;
    };
    const next = patch(200);
    const old = patch(100);
    next.blendFrom(old, 0.25);
    const mesh = { position: old.origin.clone().lerp(next.origin, 0.25) };
    const spec = surveyWindow(terrain, 0, 0, 4);
    const points = [
        { x: 65, y: 63, actual: 105 },
        { x: 63, y: 63, actual: 110 }
    ];
    const result = inspectSection([{ tile, mesh, geometry: next.geometry }], terrain, spec, points, () => 125, scale);
    assert.equal(result.hits, 1);
    assert.equal(result.exaggeration, 8);
    assert.equal(result.fieldToSurveyMax, 20);
    assert.ok(result.meshToFieldMax < 0.01);
    assert.equal(points[1].mesh, null);
    next.geometry.dispose();
    old.geometry.dispose();
});

test('V11.5 两向横断面脊点偏移会识别缺失山脊，海面不计入', () => {
    const ridge = (centre) =>
        Float32Array.from({ length: 33 * 33 }, (_, k) => Math.max(0, 900 - 12 * Math.abs((k % 33) - centre)));
    const { ridgeOffsets } = lib.exports;
    const base = ridge(16);
    const empty = new Float32Array(base.length);
    const scan = (a, b) => ridgeOffsets(a, b, 33, 33, 8, 8);
    assert.equal(scan(base, ridge(17)).cells.max, 1);
    assert.equal(scan(ridge(19), base).cells.max, 3);
    assert.equal(scan(empty, base).missing, 33);
    assert.equal(scan(base, empty).missing, 33);
    assert.equal(scan(empty, empty).cells, null);
});
