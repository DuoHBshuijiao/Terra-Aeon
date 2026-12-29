'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const esbuild = require('esbuild');
const output = esbuild.buildSync({
    stdin: {
        contents: `export * from '../src/globe/globe-habitat.js';
            export { buildPatch, SEGMENTS } from '../src/globe/globe-mesh.js';`,
        resolveDir: __dirname
    },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node'
});
const mod = {};
new Function('module', output.outputFiles[0].text)(mod);
const { createHabitat, buildPatch, SEGMENTS: n } = mod.exports;

function world() {
    const ecology = new Uint8Array(64);
    for (let i = 0; i < 32; i++) ecology.set([i % 16 === 15 ? 255 : i % 16, i % 16 === 15 ? 0 : 245], 2 * i);
    const elevation = new Int16Array(32).fill(400);
    elevation[12] = 5140;
    return { width: 8, height: 4, ecology, elevation };
}
function ray(lon, lat) {
    const a = (lon * Math.PI) / 180,
        b = (lat * Math.PI) / 180;
    return [Math.cos(b) * Math.cos(a), Math.sin(b), -Math.cos(b) * Math.sin(a)];
}

test('球体群系 · 只定位本世界的群系，在原始气候格心采集种类和生长量', () => {
    const base = world(),
        h = createHabitat(base);
    const sites = h.viewpoints();
    assert.equal(sites.length, 15);
    assert.deepEqual(sites, h.viewpoints());
    for (const site of sites) {
        assert.equal(h.sample(...ray(site.lon, site.lat)).id, site.id);
        assert.ok(site.height > 0 && Math.abs(site.pitch) < 90);
    }
    const forest = h.sample(...ray(-67.5, 67.5));
    assert.equal(forest.kind, 'conifer');
    assert.ok(forest.forest > 0.8);
    assert.equal(h.sample(...ray(-157.5, 22.5)).kind, 'desert');
    assert.equal(h.sample(...ray(157.5, 22.5)).kind, 'water');
    base.ecology[5] = 0;
    assert.ok(h.sample(...ray(-67.5, 67.5)).forest < 1e-6);
    base.ecology[4] = base.ecology[36] = 255;
    assert.ok(!h.viewpoints().some((v) => v.id === 2));
    assert.deepEqual(createHabitat({ ...base, ecology: null }).viewpoints(), []);
});

test('球体群系 · 用覆盖率过渡林缘，离散群系不插值，跨日界线一致', () => {
    const h = createHabitat(world());
    assert.deepEqual(h.sample(-1, 0, 0), h.sample(-1, 0, -0));
    const a = h.sample(...ray(-45.001, 67.5)),
        b = h.sample(...ray(-44.999, 67.5));
    assert.equal(a.kind, 'conifer');
    assert.equal(b.kind, 'grass');
    assert.ok(a.forest > 0.35 && a.forest < 0.5);
    assert.ok(Math.abs(b.forest - a.forest) < 0.0001);
});

test('球体群系 · 顶点覆盖按全球位置缓存，父子节点和跨块共边一致且纳入预算', () => {
    const h = createHabitat(world());
    const patch = (z, x, habitat = h) => buildPatch({ face: 0, z, x, y: 0 }, () => 10, 1 / 6371000, null, habitat);
    const a = patch(1, 0),
        b = patch(1, 1),
        parent = patch(0, 0),
        old = patch(1, 0, null);
    // Two independent normalized byte vectors per vertex, with the same
    // interpolation and lifetime as the parent and both sides of an edge.
    assert.equal(a.gpuBytes - old.gpuBytes, 8 * (n + 1) ** 2);
    assert.equal(a.cpuBytes - old.cpuBytes, 8 * (n + 1) ** 2);
    for (const attribute of ['habitat', 'ecotones']) {
        const data = (p, x, y) =>
            p.geometry.attributes[attribute].array.subarray(4 * (x + (n + 1) * y), 4 * (x + (n + 1) * y + 1));
        for (let y = 0; y <= n; y++) {
            assert.deepEqual(data(a, n, y), data(b, 0, y));
            if (!(y % 2)) assert.deepEqual(data(a, n, y), data(parent, n / 2, y / 2));
        }
    }
    for (const tile of [a, b, parent, old]) tile.geometry.dispose();
});

test('林间眺谷 · 跨日界线找对岸，无林地、陆地谷底或上升山脊时省略入口', () => {
    const base = world();
    base.ecology.fill(255);
    base.elevation.fill(0);
    for (const [i, z] of [[15, 1500], [8, 200], [9, 900]]) {
        base.ecology.set([i === 15 ? 13 : 3, 200], i * 2);
        base.elevation[i] = z;
    }
    const h = createHabitat(base);
    const view = h.forestOverlook();
    assert.equal(view.bearing, 90);
    assert.equal(view.id, 'overlook');
    assert.deepEqual(h.forestOverlook(), view);
    assert.equal(createHabitat({ ...base, ecology: null }).forestOverlook(), null);
    base.ecology[31] = 0;
    assert.equal(h.forestOverlook(), null);
    base.ecology[31] = 200;
    base.elevation[8] = -1;
    assert.equal(h.forestOverlook(), null);
    base.elevation[8] = 200;
    base.elevation[9] = 215;
    assert.equal(h.forestOverlook(), null);
});

test('林间眺谷 · 从 P2 剖面选择有下切和对岸的干燥坡肩，全水域及平地回退', () => {
    const base = world();
    for (let i = 0; i < 32; i++) base.ecology.set([13, 220], i * 2);
    const h = createHabitat({ ...base, radiusKm: 5200 });
    const view = { lon: 179.999, lat: 0, height: 52, bearing: 180 };
    const spec = h.surveySpec(view);
    const elevation = new Float32Array(193 ** 2).fill(400);
    const water = new Uint8Array(elevation.length);
    const grid = { elevation, water };
    assert.equal(h.refineOverlook(view, spec, grid), view);
    for (let i = 0; i < elevation.length; i++) elevation[i] += 12 * Math.abs((i % 193) - 148);
    const a = h.refineOverlook(view, spec, grid);
    assert.equal(a.bearing, 90);
    assert.equal(a.height, 32);
    assert.ok(a.lon >= -180 && a.lon < 180);
    assert.deepEqual(a, h.refineOverlook(view, spec, grid));
    water.fill(255);
    assert.equal(h.refineOverlook(view, spec, grid), view);
    assert.equal(h.surveySpec({ lat: 90, lon: 0 }), null);
});
