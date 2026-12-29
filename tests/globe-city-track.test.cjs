'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const esbuild = require('esbuild');

const mod = {};
const bundle = esbuild.buildSync({
    stdin: {
        contents: `export * from './src/globe/globe-city-track.js';
        export {townSpec} from './src/globe/globe-region.js';
        export {settlementIndex,createSettlements} from './src/globe/globe-settlements.js';`,
        resolveDir: process.cwd()
    },
    platform: 'node',
    bundle: true,
    format: 'cjs',
    write: false
});
new Function('module', bundle.outputFiles[0].text)(mod);
const { cityTrack, townSpec, settlementIndex, createSettlements, recordedStreetFlight } = mod.exports;
const radius = 6371000;
test('沿路进城 · 跨日界线、重复交叉口、桥上俯看和帧率无关的终点', () => {
    const path = [
        { lat: 0, lon: -179.99 },
        { lat: 0, lon: 179.999, bridge: true },
        { lat: 0, lon: 179.99 }
    ];
    const track = cityTrack(path, radius);
    assert.ok(Math.abs(track.length - (radius * Math.PI) / 9000) < 0.01);
    assert.ok(Math.abs(track.bearing - 90) < 0.001);
    const repeated = cityTrack([...path, path.at(-1)], radius);
    assert.deepEqual(repeated.sample(12345), track.sample(12345));
    assert.ok(Math.abs(track.sample(30000).along - track.length) < 0.001);
    assert.ok(Math.abs(track.sample(30000).across) < 0.001);
    assert.ok(track.sample(16500).pitch < -25);
    assert.equal(cityTrack([path[0], path[0]], radius), null);
    assert.equal(cityTrack([], radius), null);
});
test('城市飞行 · 跨缝就近选取有居民的城市，街区共用稳定地基，地面沿用精细采样', () => {
    const grid = { width: 1088, height: 544, radiusKm: 6371 };
    const city = { x: 0.002, y: 272, pop: 520 };
    const idx = settlementIndex({ W: 1088, H: 544, cities: [{ ...city, pop: 0 }, city] });
    const start = { x: -1, y: 0, z: -0.00003 };
    assert.equal(idx.nearest(start.x, 0, start.z, 1000 / radius).id, 1);
    assert.equal(idx.nearest(1, 0, 0, 1000 / radius), null);
    const frame = { originX: city.x, originY: city.y, half: 2850, metresX: 36792, metresY: 36792 };
    const spec = townSpec(grid, start, 152 / radius, frame);
    assert.equal(spec.width, 321);
    assert.equal(spec.key, townSpec(grid, { ...start, z: 0.00009 }, 66 / radius, frame).key);
    // An approach from 800 metres outside the west gate shares the survey across the date line.
    const approach = (m) => ({ x: -1, y: 0, z: Math.tan((city.x - (frame.half + m) / frame.metresX) * 2 * Math.PI / grid.width) });
    assert.equal(townSpec(grid, approach(800), 152 / radius, frame).key, spec.key);
    assert.equal(townSpec(grid, approach(1200), 152 / radius, frame), null);
    assert.equal(townSpec(grid, start, 2 / radius, frame), null);
    assert.equal(townSpec(grid, start, 8000 / radius, frame), null);
    assert.equal(townSpec(grid, start, 8000 / radius, frame, true, true).key, spec.key);
    assert.equal(townSpec(grid, { ...start, x: 1 }, 90 / radius, frame), null);
    assert.equal(townSpec(grid, start, 150 / radius, frame, false).width, 193);
});

test('城市航线复放 · 原轨迹与原镜头不依赖新道路，拒绝远离城市或损坏的坐标', () => {
    const town = { lat: 35, lon: 149.98 };
    const points = [town, { lat: 35, lon: 149.99, bridge: true }, { lat: 35.003, lon: 150 }];
    const track = recordedStreetFlight(points, town, radius);
    const original = cityTrack(points, radius);
    for (const when of [0, 7150, 15000, 29990]) assert.deepEqual(track.sample(when), original.sample(when));
    assert.equal(recordedStreetFlight(points, { lat: 45, lon: 0 }, radius), null);
    assert.equal(recordedStreetFlight([town, { lat: 35, lon: NaN }], town, radius), null);
    assert.equal(recordedStreetFlight([town, town], town, radius), null);
});

test('球面街图与城市列表沿用改名，复用布局时按最新街道和地标名称重绘', async () => {
    const frame = { half: 300, metresX: 500, metresY: 1000, originX: 0, originY: 50 };
    const data = { W: 200, H: 100, cities: [{ name: '原名', x: 0, y: 50, pop: 200 }] };
    const app = {
        data,
        names: { 'city:0': '新港', 'town:c:0': { variant: 4, names: { 'street|北街': '长街' } } },
        nameOf(key, fallback) {
            return this.names[key] || fallback;
        },
        map: {
            detail: { site: { id: 0, kind: 'city' }, renderer: { sk: { roads: [], blocks: [] } } }
        },
        worldKey: () => 'world',
        call: async () => ({ data: { city: {}, frame } })
    };
    const calls = [];
    const parent = {
        app,
        document: { createElement: () => ({}) },
        TownView: {
            createRenderer: () => ({
                setSkeleton() {},
                draw(camera) {
                    calls.push({ name: this.cityName, edits: this.labelNames, camera });
                }
            })
        }
    };
    const settlements = createSettlements(parent, { radiusKm: 5200, width: 200, height: 100 }, () => {});
    const opts = { town: 0, townX: 120, townY: -70, ow: 1000, oh: 500, spanW: 0.2, spanH: 0.1 };
    try {
        assert.ok(await settlements.select(0));
        assert.equal(settlements.cityName(0), '新港');
        settlements.streetMap(opts);
        assert.equal(calls[0].name, '新港');
        assert.deepEqual(calls[0].edits, { 'street|北街': '长街' });
        assert.notEqual(calls[0].edits, app.names['town:c:0'].names);
        assert.equal(calls[0].camera.stretch, 2);
        app.names = { 'town:c:0': { names: { 'landmark|西塔': '灯塔' } } };
        settlements.streetMap(opts);
        assert.equal(calls[1].name, '原名');
        assert.deepEqual(calls[1].edits, { 'landmark|西塔': '灯塔' });
        assert.equal(settlements.streetMap({ ...opts, town: 1 }), null);
    } finally {
        settlements.dispose();
    }
});
