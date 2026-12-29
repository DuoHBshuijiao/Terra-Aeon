'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { buildSync } = require('esbuild');
const script = buildSync({
    stdin: {
        contents: `export * from '../src/globe/globe-roads.js';
        export { registerCoast } from '../src/globe/globe-coast.js';
        export { Group, Vector3 } from 'three';`,
        resolveDir: __dirname
    },
    platform: 'node',
    bundle: true,
    format: 'cjs',
    write: false
});
const mod = {};
new Function('module', script.outputFiles[0].text)(mod);
const { roadWindow, roadRadius, nearestRoadApproach, createRoads, registerCoast, Group, Vector3 } = mod.exports;
const radius = 360000 / (2 * Math.PI);
const frame = { originX: 180, originY: 90, metresX: 1000, metresY: 1000, half: 300 };
const segment = (a, b, cls = 0, bridge = false) => ({
    pts: new Float32Array([a, 0, b, 0]),
    cls,
    bridge,
    w: cls === 0 ? 8 : 4
});
function fixture() {
    const roads = {
        trunk: [new Float32Array([176, 90, 184, 90])],
        regional: [],
        local: [],
        sea: [[180, 89, 180, 91]],
        river: [[179, 89, 181, 91]]
    };
    const network = { W: 360, H: 180, roads, bridges: [[181, 90, 0, 0, 3, 1, 0, 2]] };
    const city = {
        frame,
        skeleton: {
            center: [0, 0],
            roads: [segment(-300, 0, 1), segment(0, 90), segment(90, 150, 0, true), segment(150, 300)]
        }
    };
    return { network, city };
}
function close(actual, expected, tolerance = 1e-5) {
    assert.ok(Math.abs(actual - expected) < tolerance, actual + ' ≠ ' + expected);
}
test('V11 郊道 · 出入口复用街道截面，向两个方向按米渐变，不移动图幅外控制点', () => {
    for (const reverse of [true, false]) {
        const trunk = reverse ? [184, 90.001, 176, 90.001] : [176, 90.001, 184, 90.001];
        const network = { W: 360, H: 180, roads: { trunk: [trunk] } };
        const city = { frame, skeleton: { roads: [segment(-300, 300)] } };
        const before = structuredClone([network, city]);
        const lines = roadWindow(network, frame, 2000, city);
        assert.equal(lines.length, 3);
        for (const s of lines.slice(1)) {
            const t = s.entry0 !== undefined ? 0 : 1;
            close(Math.abs(s.x + t * s.dx), 300);
            close(s.y + t * s.dy, 0);
            close(s.y + (1 - t) * s.dy, 1);
            close(roadRadius(s, t), roadRadius(lines[0], t));
            close(roadRadius(s, 0.5), 6.25);
            const mid = roadRadius(s, t + ((t ? -1 : 1) * 44) / s.length);
            close(mid, 5.625);
        }
        assert.deepEqual([network, city], before);
        trunk[1] = trunk[3] = 90.003;
        for (const s of roadWindow(network, frame, 2000, city).slice(1)) {
            assert.equal(s.entry0, undefined);
            assert.equal(s.entry1, undefined);
        }
    }
});

test('V11 郊道 · 图幅边缘土路与界石、路口避让和低画质高空道路覆盖', () => {
    const network = { W: 360, H: 180, roads: { trunk: [[176, 90, 184, 90]] } };
    const spin = new Group();
    const terrain = { radiusKm: radius / 1000, width: 360, height: 180 };
    const roads = createRoads({ network, terrain, celestial: { spin } });
    const up = new Vector3(1, 0, 0),
        regions = { current: { height: () => 8 } };
    const city = { frame, skeleton: { roads: [segment(-300, 300)] } };
    const run = (m, tier, c) => roads.update(up, m, regions, 1 / radius, true, 1, tier, c);
    run(50, 2, city);
    const mesh = spin.children[0],
        g = mesh.geometry;
    const idx = [...new Set(g.index.array.subarray(0, g.drawRange.count))];
    const { verge, pavement } = g.attributes;
    const dirt = idx.filter((i) => pavement.getZ(i) === 3).map((i) => verge.getY(i));
    assert.ok(dirt.includes(0) && dirt.includes(1) && dirt.some((v) => v > 0 && v < 1));
    assert.ok(roads.diagnostics().markers > 0);
    run(50, 2, null);
    const free = roads.diagnostics().markers;
    const key = roads.clearanceKey;
    assert.ok(key);
    assert.equal(roads.cleared(180, 90.011), false);
    assert.equal(roads.cleared(180, 90.011, 7), true);
    assert.equal(roads.cleared(180, 90.014, 7), false);
    run(50, 2, null);
    assert.equal(roads.clearanceKey, key);
    assert.ok(free > 0 && free <= 30);
    // The first 53 m station inside the camera window near x=0 is at -5 m.
    const station = 176 + (53 + 146 * 27) / 1000;
    network.roads = { ...network.roads, local: [[station, 89.95, station, 90.05]] };
    run(50, 2, null);
    assert.notEqual(roads.clearanceKey, key);
    assert.equal(roads.diagnostics().markers, free - 1);
    run(4300, 0, null);
    assert.ok(roads.diagnostics().triangles > 0);
    assert.equal(roads.diagnostics().markers, 0);
    assert.equal(spin.children.length, 1);
    roads.dispose();
    assert.equal(roads.clearanceKey, null);
});
test('V8 路网 · 城外只读陆路线位，城内按共享 frame 裁切并保留桥梁、街道宽度', () => {
    const { network, city } = fixture();
    city.skeleton.roads[1].widths = [6, 9];
    const before = structuredClone(network);
    const lines = roadWindow(network, frame, 2000, city);
    const outside = lines.filter((l) => !l.town);
    assert.equal(outside.length, 4);
    assert.ok(outside.every((l) => l.x >= 300 - 1e-6 || l.x + l.dx <= -300 + 1e-6));
    const bridges = lines.filter((l) => l.bridge);
    assert.equal(bridges.length, 2);
    close(bridges[0].length, 60);
    close(bridges[1].x + bridges[1].dx * 0.5, 1000);
    assert.equal(lines[1].w0, 6);
    assert.equal(lines[1].w1, 9);
    assert.deepEqual(network, before);
});
test('V8 路网 · 城内向外沿同一连通图择优过桥，终点按里程截取', () => {
    const { network, city } = fixture();
    const p = nearestRoadApproach(network, city, radius, 1700);
    assert.deepEqual(p, nearestRoadApproach(network, city, radius, 1700));
    close(p[0].lon, 0);
    close(p.at(-1).lon, 1.7);
    assert.equal(p.filter((q) => q.bridge).length, 2);
    assert.ok(p.every((q, i) => Math.abs(q.lat) < 1e-6 && (!i || q.lon > p[i - 1].lon)));
    assert.deepEqual(nearestRoadApproach({ W: 360, H: 180 }, { x: 1, y: 1 }, radius), []);
});
test('V8 路网 · 跨日界线走短弧，跨多个纬度索引格的路只出现一次', () => {
    const { network } = fixture();
    network.roads.trunk = [[359, 89, 1, 91]];
    network.bridges = [];
    const lines = roadWindow(network, { ...frame, originX: 0 }, 2000);
    assert.equal(lines.length, 1);
    close(lines[0].length, Math.sqrt(8) * 1000);
    assert.equal(roadWindow(network, frame, 2000).length, 0);
    const route = nearestRoadApproach(network, { x: 0, y: 90 }, radius, 900);
    assert.ok(route.length >= 2);
    assert.ok(route.every(({ lon }) => Math.abs(lon) > 179));
    network.roads = { trunk: [] };
    assert.equal(roadWindow(network, { ...frame, originX: 0 }, 2000).length, 0);
});
test('V8 路面 · 贴合新旧地表、桥墩与护栏共批，光照更新不重建，清理和销毁可重复', () => {
    const { network, city } = fixture();
    const spin = new Group();
    const time = { atlasDayNight: { value: 1 }, atlasStarPosition: { value: new Vector3(1, 0, 0) } };
    const terrain = { radiusKm: radius / 1000, width: 720, height: 360 };
    const roads = createRoads({ network, terrain, celestial: { spin, terrainUniforms: time } });
    const regions = { current: { height: () => 100 }, previous: { height: () => 80 }, fraction: 0.25 };
    const up = new Vector3(1, 0, 0);
    const show = (metres = 70, enabled = true, quality = 2) =>
        roads.update(up, metres, regions, 1 / radius, enabled, 1, quality, city);
    show();
    assert.equal(spin.children.length, 1);
    const mesh = spin.children[0],
        g = mesh.geometry;
    assert.ok(mesh.visible);
    const stats = roads.diagnostics();
    assert.equal(stats.townRoads, 4);
    assert.equal(stats.bridges, 2);
    assert.ok(stats.piers > 0);
    assert.equal(stats.clipped, 0);
    assert.ok(stats.gpuBytes < 2 * 1024 * 1024);
    assert.equal(roads.cleared(360, 180), true);
    assert.equal(roads.cleared(360, 181), false);
    const before = g.attributes.position.version;
    const ix = g.index.array.subarray(0, g.drawRange.count);
    assert.ok(ix.length > 0);
    assert.ok(ix.every((i) => i < g.attributes.position.count));
    const pos = new Vector3().fromBufferAttribute(g.attributes.position, ix[0]).add(mesh.position);
    const lift = (pos.length() - 1) * radius - 100;
    assert.ok(lift > 0.15 && lift < 0.4);
    close(g.attributes.pavement.getW(ix[0]) * radius, -20);
    close(mesh.material.uniforms.priorWeight.value, 0.75);
    time.atlasStarPosition.value.x = -1;
    regions.fraction = 0.92;
    show();
    close(mesh.material.uniforms.priorWeight.value, 0.08);
    assert.equal(mesh.material.uniforms.direct.value.x, 0);
    assert.equal(g.attributes.position.version, before);
    show(2200, true, 0);
    assert.ok(roads.diagnostics().triangles < stats.triangles);
    const planned = roads.plannedKey;
    show(5000);
    assert.equal(mesh.visible, false);
    assert.equal(roads.cleared(360, 180), false);
    assert.equal(roads.plannedClearance(360, 180), true);
    assert.equal(roads.plannedKey, planned);
    show();
    assert.equal(roads.plannedKey, planned);
    assert.ok(mesh.visible);
    show(70, false);
    assert.equal(mesh.visible, false);
    roads.dispose();
    roads.dispose();
    show();
    assert.equal(roads.diagnostics().gpuBytes, 0);
    assert.equal(spin.children.length, 0);
});

test('V8 路面 · 分帧刷新保留旧 GPU 批次，城市高度图与重建任务随视图释放', (t) => {
    let tick = 0,
        requested = 0;
    t.mock.method(performance, 'now', () => (tick += 2));
    const { network, city } = fixture();
    city.mask = { size: 16, half: frame.half, roofs: new Uint8Array(256) };
    const spin = new Group();
    const terrain = { radiusKm: radius / 1000, width: 720, height: 360 };
    const roads = createRoads({ network, terrain, celestial: { spin }, draw: () => requested++ });
    const regions = { current: { height: () => 50 }, previous: null, fraction: 1 };
    const up = new Vector3(1, 0, 0);
    const step = (enabled = true) => roads.update(up, 90, regions, 1 / radius, enabled, 1, 2, city);
    const mesh = spin.children[0];
    step();
    assert.equal(roads.diagnostics().pending, true);
    assert.equal(requested, 1);
    assert.equal(mesh.visible, false);
    step();
    assert.equal(roads.diagnostics().pending, false);
    assert.equal(mesh.visible, true);
    const uniforms = mesh.material.uniforms;
    assert.equal(uniforms.skyline.value.image.data, city.mask.roofs);
    close(uniforms.invSpan.value, 0.5 / frame.half);
    const version = mesh.geometry.index.version;
    const anchor = mesh.position.clone();
    regions.previous = regions.current;
    regions.current = { height: () => 80 };
    regions.fraction = 0.2;
    step();
    assert.equal(roads.diagnostics().pending, true);
    assert.equal(mesh.visible, true);
    assert.equal(mesh.geometry.index.version, version);
    assert.ok(mesh.position.equals(anchor));
    close(uniforms.priorWeight.value, 0);
    step();
    assert.equal(mesh.geometry.index.version, version + 1);
    close(mesh.position.distanceTo(anchor) * radius, 30);
    close(uniforms.priorWeight.value, 0.8);
    regions.current = { height: () => 90 };
    step();
    assert.equal(roads.diagnostics().pending, true);
    step(false);
    assert.equal(roads.diagnostics().pending, false);
    assert.equal(uniforms.skyline.value, null);
    assert.equal(mesh.visible, false);
    roads.dispose();
});

test('V8 路面 · 外围陆路按高精度水域裁切，明示桥梁保留', () => {
    const { network } = fixture();
    const spin = new Group();
    const terrain = { radiusKm: radius / 1000, width: 360, height: 180 };
    const roads = createRoads({ network, terrain, celestial: { spin } });
    const spec = { width: 21, rows: 3, step: 0.5, stepX: 0.5, x0: 175, y0: 89.5 };
    const pixels = new Uint8Array(21 * 3 * 4).fill(255);
    const regions = { current: { height: () => 3, spec, pixels } };
    const up = new Vector3(1, 0, 0);
    const step = () => roads.update(up, 100, regions, 1 / radius, true, 1, 2);
    step();
    const stats = roads.diagnostics();
    assert.equal(stats.roads, 1);
    assert.equal(stats.bridges, 1);
    pixels.fill(0);
    regions.current = { ...regions.current };
    step();
    assert.equal(roads.diagnostics().roads, 3);
    assert.ok(roads.diagnostics().triangles > stats.triangles);
    roads.dispose();
});

test('V8 路面 · 直角弯道的两条边在同一斜截面衔接，方向反转不裂开', () => {
    for (const pts of [
        [0, 0, 0, 100],
        [0, 100, 0, 0]
    ]) {
        const network = { W: 360, H: 180 };
        const city = { frame, skeleton: { roads: [segment(-100, 0), { pts, cls: 0, w: 8 }] } };
        const spin = new Group();
        const terrain = { radiusKm: radius / 1000, width: 360, height: 180 };
        const roads = createRoads({ network, terrain, celestial: { spin } });
        roads.update(new Vector3(1, 0, 0), 90, { current: { height: () => 10 } }, 1 / radius, true, 1, 0, city);
        const g = spin.children[0].geometry;
        const position = (i) => new Vector3().fromBufferAttribute(g.attributes.position, i);
        const split = g.attributes.pavement;
        let k = 2;
        const last = Math.max(...g.index.array.subarray(0, g.drawRange.count));
        while (k < last && split.getY(k) > split.getY(k - 2)) k += 2;
        assert.ok(k < last);
        const left = pts[1] === 0 ? k : last;
        const right = pts[1] === 0 ? k + 1 : last - 1;
        close(position(k - 2).distanceTo(position(left)) * radius, 0);
        close(position(k - 1).distanceTo(position(right)) * radius, 0);
        close(position(k - 1).distanceTo(position(k - 2)) * radius, Math.sqrt(200) * (1 + 10.25 / radius), 0.001);
        roads.dispose();
    }
});

test('V9 道路 · 丁字路口只让相交侧路肩退让，树木、灯具按距离分级且复用城市阴影', () => {
    const network = { W: 360, H: 180 };
    const trunk = segment(-80, 80);
    const city = { frame, skeleton: { roads: [trunk, { pts: [0, 0, 0, 70], cls: 1, w: 6 }] } };
    const spin = new Group();
    const terrain = { radiusKm: radius / 1000, width: 360, height: 180 };
    const depth = { value: null };
    const cityShadow = { uniforms: { atlasTownDepth: depth } };
    const roads = createRoads({ network, terrain, celestial: { spin }, cityShadow });
    const regions = { current: { height: () => 10 } };
    const show = (alt) => roads.update(new Vector3(1, 0, 0), alt, regions, 1 / radius, true, 1, 2, city);
    show(60);
    const mesh = spin.children[0],
        g = mesh.geometry;
    assert.equal(spin.children.length, 1);
    assert.equal(mesh.material.uniforms.atlasTownDepth, depth);
    const stats = roads.diagnostics();
    assert.ok(stats.lamps > 0 && stats.trees > 0);
    assert.ok(stats.gpuBytes < 2 * 1024 * 1024);
    const { pavement, verge } = g.attributes;
    const ix = g.index.array.subarray(0, g.drawRange.count);
    const overlap = ix.filter((i) => pavement.getZ(i) === 3 && Math.abs(pavement.getY(i) - 80) < 1.9);
    assert.ok(overlap.length > 0);
    for (const i of overlap) assert.equal(verge.getX(i), pavement.getX(i) > 0 ? 0 : 1);
    show(1500);
    assert.equal(roads.diagnostics().lamps, 0);
    assert.equal(roads.diagnostics().trees, 0);
    assert.ok(roads.diagnostics().triangles < stats.triangles);
    show(60);
    assert.equal(roads.diagnostics().trees, stats.trees);
    assert.equal(roads.diagnostics().lamps, stats.lamps);
    roads.dispose();
});
test('V9 桥梁 · 木构和石拱沿同一桥面布置，保留桥头灯架和桥墩', () => {
    const network = { W: 360, H: 180 };
    const spin = new Group();
    const terrain = { radiusKm: radius / 1000, width: 360, height: 180 };
    const roads = createRoads({ network, terrain, celestial: { spin } });
    const sample = (bridgeKind) => {
        const city = { frame, skeleton: { roads: [segment(-35, 35, 0, true)], params: { bridgeKind } } };
        roads.update(new Vector3(1, 0, 0), 60, { current: { height: () => 10 } }, 1 / radius, true, 1, 2, city);
        const stats = roads.diagnostics();
        assert.equal(stats.bridges, 1);
        assert.equal(stats.lamps, 4);
        assert.equal(stats.clipped, 0);
        const mesh = spin.children[0],
            g = mesh.geometry;
        const iv = g.index.array.subarray(0, g.drawRange.count);
        const deck = bridgeKind === 'wood' ? 7 : 6;
        assert.ok(iv.some((i) => g.attributes.pavement.getZ(i) === deck));
        assert.ok(iv.every((i) => Number.isFinite(g.attributes.position.getX(i))));
        return stats;
    };
    assert.ok(sample('wood').piers > sample('stone').piers);
    roads.dispose();
});

test('V10 主街 · 共享图幅内抬升两侧步道，丁字路口仅在联通侧下坡，市集与街具不侵占车行道', () => {
    const spin = new Group();
    const network = { W: 360, H: 180 };
    const terrain = { radiusKm: radius / 1000, width: 360, height: 180 };
    const roads = createRoads({ network, terrain, celestial: { spin } });
    const trunk = { ...segment(-100, 100), w: 11.5, marketStreet: true };
    const feeder = { pts: [0, 0, 0, 70], cls: 1, w: 5 };
    const city = { frame, skeleton: { roads: [trunk, feeder] } };
    const show = (tier) =>
        roads.update(new Vector3(1, 0, 0), 70, { current: { height: () => 10 } }, 1 / radius, true, 1, tier, city);
    show(2);
    assert.equal(spin.children.length, 1);
    const mesh = spin.children[0];
    const g = mesh.geometry;
    const { pavement, position } = g.attributes;
    const ix = new Set(g.index.array.subarray(0, g.drawRange.count));
    const point = (i) => new Vector3().fromBufferAttribute(position, i).add(mesh.position);
    const stats = roads.diagnostics();
    assert.equal(stats.clipped, 0);
    assert.ok(stats.stalls > 0 && stats.lamps > 0 && stats.trees > 0);
    assert.equal(stats.benches + stats.planters, 0);
    const seen = new Set();
    let canvas = 0;
    for (const i of ix) {
        const u = pavement.getX(i);
        const style = pavement.getZ(i);
        const offset = Math.abs(point(i).y * radius);
        if (style === 3 && Math.abs(u) === 1) close(offset, 5.75, 0.002);
        if (style === 3 && Math.abs(Math.abs(u) - 0.59) < 0.001 && Math.abs(pavement.getY(i) - 100) < 1) {
            close((point(i + 1).length() - point(i).length()) * radius, u > 0 ? 0 : 0.16, 0.001);
            seen.add(Math.sign(u));
        }
        if (style <= -14) {
            assert.ok(offset > 5.75 * 0.59 && offset < 5.76);
            if (point(i).y < 0) assert.ok(Math.abs(point(i).z * radius) > 3.12);
            canvas++;
        }
    }
    assert.equal(canvas, 6 * stats.stalls);
    assert.equal(seen.size, 2);
    show(0);
    assert.equal(roads.diagnostics().stalls, 0);
    city.skeleton = { roads: [{ ...trunk, marketStreet: false }, feeder] };
    show(2);
    assert.equal(roads.diagnostics().stalls, 0);
    assert.ok(roads.diagnostics().benches + roads.diagnostics().planters > 0);
    city.skeleton = { roads: [trunk, feeder] };
    city.mask = { size: 16, half: frame.half, roofs: new Uint8Array(256).fill(1) };
    show(2);
    assert.equal(roads.diagnostics().stalls + roads.diagnostics().lamps + roads.diagnostics().trees, 0);
    roads.dispose();
});

test('V16 道路读取与地表同一季节纹理，季节切换不重铺路面', () => {
    const { network, city } = fixture();
    const spin = new Group();
    const time = {
        atlasSurfaceSeason: { value: {} },
        atlasSeason: { value: new Vector3(0, 1, 0) },
        atlasSeasonView: { value: 0 },
        atlasClimateReady: { value: 1 }
    };
    const terrain = { radiusKm: radius / 1000, width: 720, height: 360 };
    const roads = createRoads({ network, terrain, celestial: { spin, terrainUniforms: time } });
    const regions = { current: { height: () => 100 }, previous: null, fraction: 1 };
    const up = new Vector3(1, 0, 0);
    const update = () => roads.update(up, 70, regions, 1 / radius, true, 1, 2, city);
    update();
    const { geometry, material } = spin.children[0];
    const version = geometry.attributes.position.version;
    for (const phase of [0, 1, 2, 3, 2, 1, 0]) {
        time.atlasSeason.value.set(phase, (phase + 1) % 4, 0.5);
        update();
        assert.equal(material.uniforms.atlasSeason, time.atlasSeason);
        assert.equal(material.uniforms.atlasSurfaceSeason, time.atlasSurfaceSeason);
        assert.equal(geometry.attributes.position.version, version);
        assert.equal(roads.diagnostics().builds, 1);
    }
    roads.dispose();
});

test('同一路段跨多条河流时保留每座桥，跨日期线和反向行驶时不重叠铺路', () => {
    const local = { ...frame, originX: 0 };
    for (const line of [[359, 90, 1, 90], [1, 90, 359, 90]]) {
        const bridges = [0.5, 359.5, 0.51].map((x) => [x, 90, 0, 1, 1, 2, 0, 2]);
        const network = { W: 360, H: 180, roads: { regional: [line] }, bridges };
        const orig = structuredClone(network);
        const road = roadWindow(network, local, 900);
        assert.deepEqual(road.map((s) => s.bridge), [false, true, false, true, false]);
        close(road.reduce((length, s) => length + s.length, 0), 1800);
        const decks = road.filter((s) => s.bridge).sort((a, b) => a.x - b.x);
        close(decks[0].x + decks[0].dx / 2, -500);
        close(decks[0].length, 36);
        close(decks[1].x + decks[1].dx / 2, 505);
        close(decks[1].length, 46);
        for (let i = 1; i < road.length; i++) close(road[i - 1].x + road[i - 1].dx, road[i].x);
        close(roadWindow(network, local, 490).reduce((length, s) => length + s.length, 0), 980);
        assert.deepEqual(network, orig);
    }
});

test('城外驿道和官道用石拱、乡道用木桥，附近城市加载和切换不改变桥型', () => {
    const bridges = [0, 1, 2].map((kind) => [180.5, 90.1 + kind * 0.1, 0, kind, 2, 1, 0, 2]);
    const lines = bridges.map(([, y]) => [[180.35, y, 180.65, y]]);
    const network = { W: 360, H: 180, roads: { trunk: lines[0], regional: lines[1], local: lines[2] }, bridges };
    const spin = new Group();
    const terrain = { radiusKm: radius / 1000, width: 360, height: 180 };
    const roads = createRoads({ network, terrain, celestial: { spin } });
    for (const bridgeKind of [null, 'stone', 'wood']) {
        const city = bridgeKind && { frame, skeleton: { roads: [segment(-50, 50)], params: { bridgeKind } } };
        roads.update(new Vector3(1, 0, 0), 120, { current: { height: () => 8 } }, 1 / radius, true, 1, 2, city);
        const mesh = spin.children[0];
        const g = mesh.geometry;
        const { pavement, position } = g.attributes;
        const ids = g.index.array.subarray(0, g.drawRange.count);
        const materials = new Map();
        const soffits = new Set();
        for (let i = 0; i < ids.length; i += 3) {
            const k = ids[i];
            const kind = pavement.getZ(k);
            const bank = Math.round(-position.getY(k) * radius / 100);
            if (kind >= 6) materials.set(bank, kind);
            if (kind !== -1 && kind !== -2) continue;
            // An underside triangle spans both parapets and at least one
            // longitudinal step, unlike the vertical walls or pier faces.
            const tri = ids.subarray(i, i + 3);
            const width = Math.abs(position.getY(k) - position.getY(tri[1])) * radius;
            const run = Math.abs(position.getZ(k) - position.getZ(tri[2])) * radius;
            if (width > 4 && run > 1.6) soffits.add(kind);
        }
        assert.equal(roads.diagnostics().bridges, 3);
        assert.deepEqual(materials, new Map([[1, 6], [2, 6], [3, 7]]));
        assert.deepEqual(soffits, new Set([-1, -2]));
    }
    roads.dispose();
});

test('街道两侧的树、摊位和路灯读取城图实测水岸，保留桥面和桥头灯', () => {
    const spin = new Group();
    const network = { W: 360, H: 180 };
    const terrain = { radiusKm: radius / 1000, width: 360, height: 180 };
    const roads = createRoads({ network, terrain, celestial: { spin } });
    const main = { ...segment(-100, 100), w: 11.5, marketStreet: true };
    const city = {
        id: 0,
        frame: { ...frame, n: 3 },
        input: { waterKind: new Uint8Array(9) },
        skeleton: {
            roads: [main, segment(100, 150, 0, true)],
            water: [{ kind: 3, pts: [-120, -32, 170, -32, 170, 32, -120, 32] }]
        }
    };
    const update = () =>
        roads.update(new Vector3(1, 0, 0), 70, { current: { height: () => 10 } }, 1 / radius, true, 1, 2, city);
    update();
    const before = roads.diagnostics();
    assert.ok(before.trees && before.stalls && before.lamps > 4);
    assert.ok(registerCoast(terrain, city));
    update();
    const after = roads.diagnostics();
    assert.equal(after.trees + after.stalls, 0);
    assert.equal(after.lamps, 4);
    assert.equal(after.bridges, 1);
    roads.dispose();
});
