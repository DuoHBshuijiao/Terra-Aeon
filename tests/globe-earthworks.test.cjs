'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const result = require('esbuild').buildSync({
    entryPoints: [require.resolve('../src/globe/globe-earthworks.js')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false
});
const lib = {};
new Function('module', result.outputFiles[0].text)(lib);
const { earthworks } = lib.exports;
function build(roads = [], parts = []) {
    const n = 81,
        terrain = { width: 360, height: 180, radiusKm: 5200 };
    const frame = { originX: 0, originY: 90, metresX: 1000, metresY: 1000, half: 500 };
    const city = { frame, details: [{ parts }], skeleton: { roads } };
    const spec = { x0: 359.96, y0: 89.96, stepX: 0.001, step: 0.001, width: n, rows: n };
    const network = { W: 360, H: 180, roads: {} };
    const elevation = Float32Array.from(
        { length: n * n },
        (_, k) => 80 + 0.13 * (k % n) + 0.2 * Math.floor(k / n) + Math.sin(k % n) * 1.2
    );
    const grid = { elevation, water: new Uint8Array(n * n) };
    return { grid, old: elevation.slice(), run: () => earthworks(terrain, spec, grid, network, city) };
}
const idx = (x, y) => 40 + x + (40 + y) * 81;
test('V11 跨日期线整地保留天然坡面、桥下高程、水域和窗口边缘，路面横坡减小', () => {
    const road = { pts: [-90, 0, 90, 0], w: 10, cls: 0 };
    const { grid, old, run } = build([road]);
    grid.water[idx(6, 2)] = 254;
    grid.water[idx(-6, 1)] = 255;
    const water = grid.water.slice(),
        stats = run(),
        z = grid.elevation;
    assert.ok(stats.changed > 100 && stats.peak <= 5);
    assert.deepEqual(grid.water, water);
    for (const k of [idx(6, 2), idx(-6, 1), idx(0, 24), idx(-40, 0)]) assert.equal(z[k], old[k]);
    assert.ok(Math.abs(z[idx(0, -3)] - z[idx(0, 3)]) < 0.01);
    const bridge = build([{ ...road, bridge: true }]);
    bridge.run();
    assert.deepEqual(bridge.grid.elevation, bridge.old);
});
test('V11 路口叠加顺序稳定，实际建筑翼楼整平而远处山地不动', () => {
    const road = { pts: [-30, 0, 35, 0], w: 10, cls: 0 },
        side = { pts: [0, -30, 0, 30], w: 6, cls: 1 };
    const blocks = [15, 15, 29, 15, 29, 25, 15, 25];
    const a = build([road, side], blocks),
        b = build([side, road], blocks);
    assert.equal(a.run().pads, 1);
    b.run();
    const z = a.grid.elevation;
    assert.ok(z.every((v, i) => Math.abs(v - b.grid.elevation[i]) < 0.0001));
    assert.ok(Math.abs(z[idx(20, 20)] - z[idx(24, 20)]) < 0.01);
    assert.equal(z[idx(-25, -25)], a.old[idx(-25, -25)]);
});
test('V11 进城路沿原折线收放宽度，过境双出口配对，缺失出口时保留世界道路', () => {
    const scope = {};
    scope.window = scope;
    vm.runInNewContext(fs.readFileSync(require.resolve('../site/engine/app/map-detail.js'), 'utf8'), scope);
    const map = Object.create(scope.MapDetail.prototype);
    const lines = [{ cls: 'regional', pts: [-2000, 400, -1100, 0, 1000, 0, 2000, 0] }];
    const streets = [{ pts: [-1000, 0, 1000, 0], cls: 0, w: 7 }];
    const links = map.roadApproaches(1000, lines, streets);
    assert.equal(links.length, 2);
    assert.equal(links[0].width, 7);
    assert.equal(links[0].path[1].x, -1100);
    assert.equal(links[0].path.at(-1).t, 1);
    assert.ok(links[0].path.at(-1).y > 0);
    assert.equal(links[1].path.at(-1).x, 1400);
    assert.equal(map.roadApproaches(1000, lines, [{ pts: [-1000, 0, 997, 0], cls: 0 }]), null);
    assert.equal(map.roadApproaches(1000, [{ pts: [-1000, -1000, -1000, 1000] }], streets), null);
});
test('V11 高倍率接驳线在相邻世界副本中只绘制一次，瓦片偏移保持亚像素精度', () => {
    const scope = {};
    scope.window = scope;
    vm.runInNewContext(fs.readFileSync(require.resolve('../site/engine/app/map-detail.js'), 'utf8'), scope);
    const map = Object.create(scope.MapDetail.prototype);
    const originX = 641.1720581054688;
    const s = 65000;
    const view = { s, x: 500.25 - originX * s, y: -150 * s };
    map.map = { W: 1088, dpr: 2, vw: 1000, view };
    map.frame = { originX, originY: 150, metresX: 23000, metresY: 30000, half: 2863 };
    map.site = { id: 13 };
    map.entry = { inline: true };
    map.regionFade = map.fade = 1;
    map.neighbours = [];
    map.renderer = { roadLinks: [] };
    const positions = [];
    const canvas = {
        save() {},
        restore() {},
        setTransform(a, b, c, d, x, y) {
            positions.push([x, y]);
        }
    };
    for (const copy of [-1, 0, 1]) map.drawRoadApproaches(canvas, copy, []);
    assert.deepEqual(positions, [[1000.5, 0]]);
    view.x += s * 1088;
    map.drawRoadApproaches(canvas, 0, [], { x: 256, y: 40 });
    assert.deepEqual(positions[1], [488.5, -80]);
});

test('V12 郊外路拱与边沟按米制衰减，填方侧与粗格网不挖沟', () => {
    const { ruralProfile } = lib.exports;
    const profile = (offset, slope = 0, cell = 0.6) => ruralProfile(offset, 4, 4, slope, cell);
    assert.ok(profile(0) > profile(2) && profile(2) > 0);
    assert.equal(Math.abs(profile(4)), 0);
    assert.ok(profile(5.5, 0.2) < -0.15);
    assert.equal(Math.abs(profile(5.5, -0.3)), 0);
    assert.equal(Math.abs(profile(8)), 0);
    assert.equal(profile(5.5, 0.2, 4), 0);
});
