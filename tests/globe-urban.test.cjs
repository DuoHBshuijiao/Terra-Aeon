'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');

const mod = {};
const output = buildSync({
    stdin: {
        contents: `export {createUrban,loadCity,urbanFootprint} from '../src/globe/globe-urban.js';
        export {regionalStyle,terraceProfile,terraceHeight} from '../src/globe/globe-architecture.js';
        export {Group,Vector3,PerspectiveCamera} from 'three';`,
        resolveDir: __dirname
    },
    platform: 'node',
    bundle: true,
    write: false,
    format: 'cjs'
});
new Function('module', output.outputFiles[0].text)(mod);
const { createUrban, loadCity, urbanFootprint, Group, Vector3, PerspectiveCamera } = mod.exports;
const { regionalStyle, terraceProfile, terraceHeight } = mod.exports;
const radius = 5200000;
function fixture() {
    const W = 1088,
        H = 544;
    const metresY = (radius * Math.PI) / H;
    // Use a shifted town frame straddling the antimeridian.
    const frame = { originX: W - 0.0001, originY: H / 4, metresY, metresX: metresY / Math.SQRT2, half: 1600 };
    const poly = Float32Array.of(-20, -25, 180, -25, 180, 16, -20, 16);
    const parts = [];
    for (let j = 0; j < 9; j++) {
        const x = 20 * j;
        parts.push(x, -8, x + 12, -8, x + 12, 0, x, 0);
    }
    const d = {
        id: 0,
        parts: Float32Array.from(parts),
        partBld: Uint32Array.of(0, 0, 1, 2, 3, 4, 5, 6, 7),
        partH: Uint8Array.of(1, 2, 3, 1, 2, 1, 1, 1, 1),
        partRoof: Uint8Array.from({ length: 9 }, (_, i) => i),
        partAxis: Uint8Array.of(0, 1),
        partTone: Uint8Array.of(1, 2, 4, 5, 6, 7, 8, 9, 10),
        lotOff: Uint32Array.of(0),
        lots: poly,
        lotKind: Uint8Array.of(1),
        lanes: Float32Array.of(-10, -12, 160, -12, 2),
        walls: Float32Array.of(-20, 15, 170, 15),
        trees: Float32Array.of(-12, 10, 3)
    };
    const skeleton = {
        blocks: [{ id: 0, bbox: [-20, -25, 180, 16], poly, housingRoofs: { parts: d.parts, tone: d.partTone } }],
        roads: [{ w: 10, pts: Float32Array.of(-450, -90, 55, -90, 130, -180) }],
        fort: {
            walls: [{ pts: [-60, -50, 50, -50, 50, 50, -60, 50], w: 4, closed: true }],
            towers: [-60, -50, 9, 0, 0.4]
        },
        params: { axes: { culture: 'east', material: 'stone' } }
    };
    const city = { id: 7, frame, skeleton, details: [d], W, H, input: { frame } };
    const world = { W, H, cities: { 7: { name: '港湾' } } };
    const app = {
        data: world,
        names: { 'town:c:7': {} },
        map: {},
        worldKey: () => 'W',
        call: async (kind, opts) => {
            assert.equal(kind, 'cityInput');
            assert.deepEqual(opts, { idx: 7, worldKey: 'W' });
            return { data: city.input };
        }
    };
    return { app, city, d, skeleton };
}

test('三维城市复用编辑器已载入的同一布局和建筑详情，保留调整后的港湾坐标，不干预编辑器队列', async () => {
    const { app, city, d, skeleton } = fixture();
    const layer = {
        site: { kind: 'city', id: 7 },
        renderer: { sk: skeleton, blocks: new Map([[0, { d }]]) },
        worker: {
            postMessage() {
                assert.fail('借用布局不得占用编辑器线程');
            }
        }
    };
    app.map.detail = { neighbours: [layer] };
    const live = await loadCity({ app }, 7);
    assert.equal(live.skeleton, skeleton);
    assert.equal(live.details[0], d);
    assert.equal(live.frame, city.frame);
    const { half, size, data, roofs } = live.mask;
    const at = (x, y) =>
        Math.floor(((x + half) * size) / (2 * half)) + size * Math.floor(((y + half) * size) / (2 * half));
    assert.equal(data[at(6, -4)], 255);
    assert.equal(data[at(-120, -90)], 255);
    assert.equal(data[at(-120, 90)], 0);
    assert.equal(roofs[at(46, -4)], 19);
    assert.ok(roofs[at(6, -4)] > roofs[at(6, -1)]);
    assert.equal(roofs[at(-120, -90)], 0);
    layer.renderer.blocks.clear();
    assert.deepEqual(urbanFootprint({ ...city, details: [] }).data, data);
});

test('平面视野只缓存部分街区时用独立线程补全，同城异版布局不得混用', async () => {
    const { app, d, skeleton } = fixture();
    skeleton.key = 'town|7|1';
    skeleton.blocks.push({ id: 1 });
    const extra = { id: 1, parts: Float32Array.of(0, 2, 8, 2, 8, 5, 0, 5), partH: Uint8Array.of(3) };
    const renderer = { sk: skeleton, blocks: new Map([[0, { d }]]) };
    app.map.detail = { site: { kind: 'city', id: 7 }, renderer };
    let key = skeleton.key;
    let terminated = 0;
    const requests = [];
    class Worker extends EventTarget {
        postMessage(msg) {
            const data =
                msg.type === 'skeleton'
                    ? { type: 'skeleton', skeleton: { ...skeleton, key } }
                    : { type: 'details', details: [extra], pending: 0 };
            if (msg.type === 'detail') requests.push(msg.ids);
            queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data })));
        }
        terminate() {
            terminated++;
        }
    }
    const TownView = { prepareLayout: async () => ({ axes: {}, variant: 1 }), createWorker: () => new Worker() };
    const complete = await loadCity({ app, TownView }, 7);
    assert.equal(complete.skeleton, skeleton);
    assert.equal(complete.details[0], d);
    assert.equal(complete.details[1], extra);
    key = 'town|7|2';
    const other = await loadCity({ app, TownView }, 7);
    assert.deepEqual(other.details, [d]);
    assert.equal(renderer.blocks.size, 1);
    assert.deepEqual(requests, [[1]]);
    assert.equal(terminated, 2);
});

test('沿河两侧门户和店铺遮篷朝外，沿用主屋地基，旋转屋脊与瓦行对齐', () => {
    const { city, skeleton, d } = fixture();
    skeleton.fort = null;
    d.trees = d.lanes = d.walls = d.lots = d.lotOff = [];
    const angle = Math.atan2(3, 4);
    const at = (u, v) => [0.8 * u - 0.6 * v, 0.6 * u + 0.8 * v];
    d.parts = Float32Array.of(...at(0, 0), ...at(12, 0), ...at(12, 8), ...at(0, 8));
    d.doors = Float32Array.of(...at(6, 0), angle, 2, ...at(6, 8), angle, 2);
    d.shopDoors = [0, 4];
    const spin = new Group();
    const urban = createUrban({ celestial: { spin, terrainUniforms: {} }, terrain: { radiusKm: 5200 } });
    urban.update(new Vector3(), 20, { current: { height: () => 10 } }, 1 / radius, true, 1, 2, city);
    const batch = urban.batches[0];
    const { position, panel } = batch.object.geometry.attributes;
    assert.equal(batch.directions.length, 3);
    const doors = [],
        canvas = [],
        tiles = [],
        bays = [];
    for (let i = 0; i < position.count; i++) {
        const v = -0.6 * position.getX(i) + 0.8 * position.getZ(i);
        const kind = Math.round(10 * panel.getZ(i));
        if (kind === 32) doors.push(v);
        if (kind === 23) canvas.push(v);
        if (kind === 21 && position.getY(i) > 3.6) tiles.push(i);
        if (kind >= 10 && kind <= 14 && (Math.abs(v) < 0.001 || Math.abs(v - 8) < 0.001))
            bays.push(0.8 * position.getX(i) + 0.6 * position.getZ(i));
    }
    assert.equal(doors.filter((v) => v < -0.06).length, 4);
    assert.equal(doors.filter((v) => v > 8.06).length, 4);
    assert.equal(canvas.filter((v) => v < -1.84).length, 2);
    assert.equal(canvas.filter((v) => v > 9.84).length, 2);
    // Both rotated frontages have a separate glazed span on either side
    // of the shop canopy. No pane may straddle the reserved entry gap.
    const inner = bays.filter((x) => x > 0.01 && x < 11.99);
    assert.equal(inner.length, 8);
    assert.ok(inner.every((x) => Math.abs(x - 6) > 1.35));
    assert.equal(inner.filter((x) => x < 6).length, 4);
    assert.equal(tiles.length, 2);
    assert.equal(panel.getY(tiles[0]), panel.getY(tiles[1]));
    assert.ok(Math.abs(panel.getX(tiles[1]) - panel.getX(tiles[0]) - 12) < 0.001);
    urban.dispose();
});

test('二维市集摊位保留旋转占地，三维篷顶与遮挡共用剖面，柜台随距离退出', () => {
    const { city, skeleton, d } = fixture();
    skeleton.fort = null;
    skeleton.roads = [];
    skeleton.blocks[0].poly = null;
    city.frame.half = 128;
    d.parts = d.trees = d.lanes = d.walls = d.lots = d.lotOff = [];
    d.stalls = Float32Array.of(0.25, -1.75, 2.25, 0.25, 0.25, 2.25, -1.75, 0.25, ...new Array(8).fill(0));
    const prior = d.stalls.slice();
    const mask = (city.mask = urbanFootprint(city));
    const at = (x, y) => (256 + 2 * y) * 512 + 256 + 2 * x;
    assert.equal(mask.data[at(0, 0)], 255);
    assert.equal(mask.data[at(1.5, 1.5)], 0);
    assert.ok(mask.roofs[at(0, 0)] > mask.roofs[at(0, 1.5)]);
    const spin = new Group(),
        nadir = new Vector3();
    const urban = createUrban({ celestial: { spin, terrainUniforms: {} }, terrain: { radiusKm: 5200 } });
    const regions = { current: { height: () => 10 }, fraction: 1 };
    const render = (m) => urban.update(nadir, m, regions, 1 / radius, true, 1, 2, city);
    render(20);
    nadir.copy(urban.root.position);
    render(20);
    const batch = urban.batches[0];
    const geo = batch.object.geometry;
    assert.equal(urban.diagnostics().stalls, 1);
    assert.equal(urban.diagnostics().buildings, 0);
    assert.equal(batch.directions.length, 3);
    let peak = 0;
    const pos = geo.attributes.position;
    let feet = 0;
    for (let i = 0; i < pos.count; i++) {
        assert.ok(Math.abs(pos.getX(i) - 0.25) + Math.abs(pos.getZ(i) - 0.25) < 2.001);
        if (Math.abs(pos.getY(i) - 0.26) < 0.001) {
            assert.ok(Math.abs(Math.hypot(pos.getX(i) - 0.25, pos.getZ(i) - 0.25) - 1.76) < 0.001);
            feet++;
        }
        peak = Math.max(peak, pos.getY(i));
    }
    assert.equal(feet, 4);
    assert.equal(Math.round(2 * peak), mask.roofs[at(0, 0)]);
    assert.ok(geo.drawRange.count > batch.counts[2]);
    render(1800);
    assert.equal(geo.drawRange.count, batch.counts[2]);
    assert.ok(geo.drawRange.count > 0);
    assert.deepEqual(d.stalls, prior);
    urban.dispose();
});

test('编辑器未打开时使用既有城市 Worker，等候最后一批详情，切换世界时释放独立 Worker', async () => {
    const { app, city, d, skeleton } = fixture();
    let stopped = 0;
    const axes = { plan: 'auto' },
        variant = 3;
    class Worker extends EventTarget {
        postMessage(msg) {
            assert.equal(msg.job, 1);
            if (msg.type === 'skeleton') {
                assert.equal(msg.input, city.input);
                assert.equal(msg.axes, axes);
                assert.equal(msg.variant, variant);
                queueMicrotask(() =>
                    this.dispatchEvent(new MessageEvent('message', { data: { type: 'skeleton', skeleton } }))
                );
            } else {
                assert.deepEqual(msg.ids, [0]);
                this.dispatchEvent(new MessageEvent('message', { data: { type: 'details', details: [], pending: 1 } }));
                this.dispatchEvent(
                    new MessageEvent('message', { data: { type: 'details', details: [d], pending: 0 } })
                );
            }
        }
        terminate() {
            stopped++;
        }
    }
    const TownView = {
        prepareLayout: async (input, names, item) => {
            assert.equal(input, city.input);
            assert.equal(item, app.data.cities[7]);
            assert.equal(names, app.names['town:c:7']);
            return { axes, variant };
        },
        createWorker: () => new Worker()
    };
    const loaded = await loadCity({ app, TownView }, 7);
    assert.equal(loaded.details[0], d);
    assert.equal(stopped, 1);
    const abort = new AbortController();
    TownView.createWorker = () => {
        const w = new Worker();
        queueMicrotask(() => abort.abort());
        return w;
    };
    await assert.rejects(loadCity({ app, TownView }, 7, abort.signal), { name: 'AbortError' });
    assert.equal(stopped, 2);
});

test('真实轮廓与楼层数生成九类屋顶，远处保留剪影，高程与区域渐变同步，退出后释放资源', () => {
    const { city } = fixture(),
        spin = new Group(),
        nadir = new Vector3();
    const time = { atlasDayNight: { value: 1 }, atlasStarPosition: { value: new Vector3(0, 1, 0) } };
    const urban = createUrban({ celestial: { spin, terrainUniforms: time }, terrain: { radiusKm: radius / 1000 } });
    const regions = { current: { height: () => 10 }, previous: null, fraction: 1 };
    const render = (metres = 90, enabled = true) =>
        urban.update(nadir, metres, regions, 1 / radius, enabled, 1, 2, city);
    const root = spin.children[0];
    render();
    nadir.copy(root.position);
    for (let i = 0; i < 20 && !urban.diagnostics().ready; i++) render();
    render();
    assert.equal(urban.diagnostics().buildings, 8);
    assert.equal(urban.diagnostics().parts, 9);
    const near = urban.diagnostics().triangles;
    assert.ok(near > 140);
    assert.ok(urban.diagnostics().gpuBytes > 0);
    const mesh = root.children.find((m) => m.geometry.attributes.position.count > 150);
    const geom = mesh.geometry;
    assert.ok(geom.attributes.position.array.every(Number.isFinite));
    assert.ok(geom.index.array.every((i) => i < geom.attributes.position.count));
    const vertices = geom.attributes.position;
    const flatRoof = [];
    for (let i = 0; i < vertices.count; i++) {
        if (vertices.getX(i) >= 39.99 && vertices.getX(i) < 53 && geom.attributes.panel.getZ(i) === 2) flatRoof.push(i);
    }
    assert.equal(flatRoof.length, 4);
    assert.ok(Math.abs(vertices.getY(flatRoof[0]) - 9) < 0.001);
    assert.ok(Math.abs(vertices.getX(flatRoof[0]) - 40) < 0.001);
    regions.previous = regions.current;
    regions.current = { height: () => 25 };
    regions.fraction = 0.35;
    render();
    for (let i = 0; i < 20 && !urban.diagnostics().ready; i++) render();
    const uniforms = mesh.material.uniforms;
    assert.deepEqual([...uniforms.levels.value.image.data.slice(0, 2)], [10, 25]);
    assert.equal(uniforms.phase.value, 0.35);
    const version = uniforms.levels.value.version;
    render(5200);
    assert.ok(urban.diagnostics().triangles < near);
    assert.equal(uniforms.levels.value.version, version);
    render(100, false);
    assert.equal(root.children.length, 0);
    assert.equal(urban.diagnostics().gpuBytes, 0);
    urban.dispose();
    assert.equal(spin.children.length, 0);
});

test('郊外公路 · 跨日界线的窄路在田埂采样点之间开口，移除路中树冠并保留两侧', () => {
    const { city, skeleton } = fixture();
    skeleton.blocks = [];
    skeleton.fort = null;
    const pts = Float32Array.of(0, 0, 0, 100, 160, 100, 160, 0);
    skeleton.fields = { pts, tone: Uint8Array.of(2), off: Uint32Array.of(0) };
    skeleton.hedges = Float32Array.of(0, 0, 160, 0);
    skeleton.trees = Float32Array.of(85, 10, 4);
    const spin = new Group();
    const nadir = new Vector3();
    const urban = createUrban({
        celestial: { spin, terrainUniforms: {} },
        terrain: { radiusKm: radius / 1000, width: city.W * 2, height: city.H * 2 },
        clearedRoad: (gx, gy, extra) => Math.abs((gx / 2 - city.frame.originX) * city.frame.metresX - 85) < 2 + extra
    });
    const regions = { current: { height: () => 0 }, fraction: 1 };
    const draw = () => urban.update(nadir, 90, regions, 1 / radius, true, 1, 2, city);
    draw();
    nadir.copy(urban.root.position);
    for (let i = 0; i < 6; i++) draw();
    const sides = new Set();
    for (const batch of urban.batches.filter((b) => b.rural)) {
        const { index, attributes } = batch.object.geometry;
        for (let i = 0; i < index.count; i += 3) {
            if (attributes.panel.getZ(index.getX(i)) !== 4) continue;
            const xs = [0, 1, 2].map((j) => attributes.position.getX(index.getX(i + j)));
            assert.ok(Math.max(...xs) < 83 || Math.min(...xs) > 87);
            sides.add(xs[0] < 85);
        }
    }
    assert.equal(sides.size, 2);
    urban.dispose();
});

test('郊区田块沿平面边界贴地，视锥外地块不重复采样高程', () => {
    const { city, skeleton, d } = fixture();
    skeleton.fields = {
        pts: Float32Array.of(300, -90, 485, -90, 485, 150, 300, 150),
        tone: Uint8Array.of(3),
        off: Uint32Array.of(0)
    };
    skeleton.hedges = Float32Array.of(300, -90, 485, -90);
    skeleton.trees = Float32Array.of(295, -93, 4);
    d.doors = Float32Array.of(45, -8, 0, 1.8);
    d.shopDoors = Uint32Array.of(0);
    const mask = (city.mask = urbanFootprint(city));
    const at = (x, y) =>
        Math.floor(mask.size * (0.5 + (y * 0.5) / mask.half)) * mask.size +
        Math.floor(mask.size * (0.5 + (x * 0.5) / mask.half));
    assert.equal(mask.data[at(350, 72)], 255);
    assert.equal(mask.data[at(515, 72)], 0);
    assert.equal(mask.roofs[at(350, 72)], 0);

    let calls = 0;
    const spin = new Group(),
        nadir = new Vector3(),
        camera = new PerspectiveCamera(62, 16 / 9, 0.01 / radius, 2);
    const urban = createUrban({
        celestial: { spin, terrainUniforms: {} },
        terrain: { radiusKm: radius / 1000 },
        camera
    });
    const regions = {
        current: {
            height() {
                calls++;
                return 10;
            }
        },
        fraction: 1
    };
    const render = () => urban.update(nadir, 850, regions, 1 / radius, true, 1, 2, city);
    const root = spin.children[0];
    render();
    nadir.copy(root.position);
    camera.position.copy(nadir).multiplyScalar(1 + 850 / radius);
    camera.lookAt(nadir.clone().multiplyScalar(2));
    camera.updateMatrixWorld();
    for (let i = 0; i < 20; i++) render();
    assert.equal(urban.diagnostics().visible, 0);
    const old = calls;
    render();
    assert.equal(calls, old);
    camera.lookAt(nadir);
    camera.updateMatrixWorld();
    for (let i = 0; i < 20; i++) render();
    assert.ok(urban.diagnostics().visible >= 3);
    const patch = root.children.find((b) => b.geometry.attributes.panel.array.some((v, i) => i % 4 === 2 && v === 5));
    assert.ok(patch);
    const { panel, position } = patch.geometry.attributes;
    let nodes = 0,
        canopy = 0;
    for (let i = 0; i < position.count; i++) {
        if (panel.getZ(i) === 4) canopy++;
        if (panel.getZ(i) !== 5) continue;
        nodes++;
        assert.ok(position.getX(i) >= 299.9 && position.getX(i) <= 485.1);
        assert.ok(position.getZ(i) >= -90.1 && position.getZ(i) <= 150.1);
    }
    assert.ok(nodes > 4);
    assert.ok(canopy > 10);
    urban.dispose();
});

test('郊野 · 长田埂按高程分段、两侧收边，垂直田垄的纹理坐标保持正交', () => {
    const { city, skeleton } = fixture();
    skeleton.blocks = [];
    skeleton.fort = null;
    const pts = Float32Array.of(0, 0, 0, 100, 160, 100, 160, 0);
    skeleton.fields = { pts, tone: Uint8Array.of(2), off: Uint32Array.of(0) };
    skeleton.hedges = Float32Array.of(0, 0, 160, 0, 8, 8, 8, 8);
    const spin = new Group();
    const nadir = new Vector3();
    const urban = createUrban({ celestial: { spin, terrainUniforms: {} }, terrain: { radiusKm: radius / 1000 } });
    const regions = { current: { height: (x, y, z) => z * 5000 }, fraction: 1 };
    const draw = (altitude) => urban.update(nadir, altitude, regions, 1 / radius, true, 1, 2, city);
    draw(90);
    nadir.copy(urban.root.position);
    for (let i = 0; i < 6; i++) draw(90);
    const batch = urban.batches.find((b) => b.rural);
    const { position, panel } = batch.object.geometry.attributes;
    const crests = [];
    for (let i = 0; i < panel.count; i++) {
        if (panel.getZ(i) === 5) {
            assert.ok(Math.abs(panel.getX(i) - position.getX(i)) < 0.01);
            assert.ok(Math.abs(panel.getY(i) - position.getZ(i)) < 0.01);
            continue;
        }
        assert.equal(panel.getZ(i), 4);
        assert.ok(panel.getX(i) < -2);
        if (position.getY(i) > 0) {
            crests.push(position.getY(i));
            assert.equal(panel.getW(i - 1), panel.getW(i));
            assert.equal(panel.getW(i + 1), panel.getW(i));
            assert.ok(position.getZ(i - 1) < position.getZ(i) && position.getZ(i + 1) > position.getZ(i));
        }
    }
    assert.equal(crests.length, 17);
    assert.ok(Math.min(...crests.slice(1, -1)) > Math.max(crests[0], crests.at(-1)));
    assert.equal(batch.counts[3] - batch.counts[2], 16 * 12);
    draw(1800);
    assert.equal(batch.object.geometry.drawRange.count, batch.counts[2]);
    urban.dispose();
});

test('城门跨越墙段接缝，干道在无显式门位处仍按实际路宽留出通道', () => {
    const { city, skeleton } = fixture();
    skeleton.blocks = [];
    skeleton.fort = {
        gates: [{ x: 0, y: 0 }],
        walls: [{ pts: [-80, 0, 0, 0, 140, 0], w: 5, closed: false }],
        towers: [1, 0, 6, 0, 0]
    };
    skeleton.roads = [{ pts: [70, -60, 70, 60], w: 22, cls: 0 }];
    const { roofs, size, half } = urbanFootprint(city);
    const skyline = (x) => roofs[(size * size) / 2 + Math.floor(size * (0.5 + x / (2 * half)))];
    assert.equal(skyline(0), 0);
    assert.equal(skyline(70), 0);
    assert.equal(skyline(35), 15);
    const spin = new Group();
    const urban = createUrban({ celestial: { spin, terrainUniforms: {} }, terrain: { radiusKm: radius / 1000 } });
    urban.update(new Vector3(), 80, { current: { height: () => 10 } }, 1 / radius, true, 1, 2, city);
    const geometry = spin.children[0].children[0].geometry;
    const xs = geometry.attributes.position;
    assert.ok(xs.count >= 60);
    for (let i = 0; i < geometry.index.count; i += 3) {
        const triangle = [0, 1, 2].map((j) => xs.getX(geometry.index.getX(i + j)));
        assert.ok(Math.max(...triangle) < -11 || Math.min(...triangle) > 11);
        assert.ok(Math.max(...triangle) < 56 || Math.min(...triangle) > 84);
    }
    urban.dispose();
});

test('V9 同类平顶民居保持地块、层数与视距间稳定的屋顶轮廓，近景构件共用批次和地基', () => {
    const { city, skeleton, d } = fixture();
    const count = 30;
    d.parts = Float32Array.from(
        Array.from({ length: count }, (_, i) => {
            const x = (i % 6) * 16,
                y = Math.floor(i / 6) * 16;
            return [x, y, x + 12, y, x + 12, y + 10, x, y + 10];
        }).flat()
    );
    d.partH = new Uint8Array(count).fill(2);
    d.partBld = Uint32Array.from({ length: count }, (_, i) => i);
    d.partRoof = new Uint8Array(count).fill(2);
    d.partTone = new Uint8Array(count).fill(1);
    d.trees = d.lanes = d.walls = d.lots = d.lotOff = [];
    d.yardKind = Uint8Array.of(0);
    d.yards = Float32Array.of(0, 12, 12, 12, 12, 14, 0, 14);
    skeleton.fort = null;
    const spin = new Group(),
        nadir = new Vector3(),
        time = {};
    const cityShadow = { uniforms: { atlasTownDepth: { value: null } } };
    const urban = createUrban({
        celestial: { spin, terrainUniforms: time },
        terrain: { radiusKm: radius / 1000 },
        cityShadow
    });
    const regions = { current: { height: () => 0 }, fraction: 1 };
    const render = (metres = 80) => urban.update(nadir, metres, regions, 1 / radius, true, 1, 2, city);
    render();
    nadir.copy(urban.root.position);
    for (let i = 0; i < 10; i++) render();
    assert.equal(urban.batches.length, 1);
    assert.equal(urban.diagnostics().buildings, count);
    const batch = urban.batches[0],
        object = batch.object;
    const { position, panel, color } = object.geometry.attributes;
    assert.equal(object.material.uniforms.atlasTownDepth, cityShadow.uniforms.atlasTownDepth);
    const facadeStyles = new Set(),
        roofColours = new Set();
    const roofs = [],
        accessories = new Set();
    for (let i = 0; i < position.count; i++) {
        const mode = panel.getZ(i),
            id = panel.getW(i);
        if (mode > 1 && mode < 1.5) facadeStyles.add(mode);
        if (mode === 2) {
            assert.ok(Math.abs(position.getY(i) - 6) < 0.002);
            roofs.push(id);
            roofColours.add(color.array.slice(i * 3, i * 3 + 3).join(','));
        }
        if (mode === 3 && position.getY(i) > 6.7) accessories.add(id);
    }
    assert.equal(roofs.length, 4 * count);
    assert.ok(roofColours.size >= 8);
    assert.ok(facadeStyles.size >= 8);
    assert.ok(accessories.size > 0);
    for (const id of accessories) assert.ok(roofs.includes(id));
    assert.ok(urban.diagnostics().triangles < 35 * count);
    const geometry = object.geometry;
    render(5000);
    assert.equal(object.geometry, geometry);
    assert.equal(urban.diagnostics().triangles, count * 2);
    render(80);
    const copy = position.array.slice();
    urban.reset();
    render();
    assert.deepEqual(urban.batches[0].object.geometry.attributes.position.array, copy);
    urban.dispose();
});

test('V10 采用真实地区和材料轴，保留台地住宅占地及主要平顶，屋面退台与遮挡高度共用一个轮廓', () => {
    const { city, skeleton, d } = fixture();
    skeleton.params = {
        axes: { culture: 'west', material: 'stone' },
        materialKey: 'earth',
        tradition: 'cordillera',
        architectureSeed: 1441728113
    };
    const style = regionalStyle(skeleton);
    assert.equal(style.culture, 'cordillera');
    assert.ok(style.pitch > regionalStyle({ axes: { culture: 'west' } }).pitch);
    assert.ok(style.pitch < regionalStyle({ axes: { culture: 'fjord' } }).pitch);
    const block = skeleton.blocks[0];
    block.density = 0.48;
    block.wealth = 0.51;
    block.bbox = [0, 0, 160, 160];
    const count = 100;
    const anchors = Array.from({ length: count }, (_, i) => [(i % 10) * 16, Math.floor(i / 10) * 16]);
    d.parts = Float32Array.from(
        anchors.flatMap(([x, y], i) => {
            const w = i % 2 ? 8 : 12,
                h = i % 2 ? 12 : 8;
            return [x, y, x + w, y, x + w, y + h, x, y + h];
        })
    );
    d.partBld = Uint32Array.from({ length: count }, (_, i) => i);
    d.partH = new Uint8Array(count).fill(1);
    d.partRoof = new Uint8Array(count).fill(2);
    d.partTone = new Uint8Array(count);
    d.partAxis = Uint8Array.from({ length: count }, (_, i) => (i >>> 1) & 1);
    d.trees = d.lanes = d.walls = d.lots = d.lotOff = [];
    skeleton.fort = null;
    city.frame.half = 256;
    const snapshot = d.parts.slice();
    const mask = (city.mask = urbanFootprint(city));
    const plans = anchors.map((_, k) => terraceProfile(style, block, d, k));
    assert.deepEqual(new Set(plans.map((t) => t?.roof)), new Set(['deck', 'hip', 'gable', 'shed', undefined]));
    const spin = new Group(),
        nadir = new Vector3();
    const urban = createUrban({ celestial: { spin, terrainUniforms: {} }, terrain: { radiusKm: 5200 } });
    const regions = { current: { height: () => 0 }, fraction: 1 };
    for (let iter = 0; iter < 10; iter++) {
        urban.update(nadir, 5000, regions, 1 / radius, true, 1, 2, city);
        nadir.copy(urban.root.position);
    }
    const geom = urban.batches[0].object.geometry;
    const peak = new Float32Array(count);
    const { position, panel } = geom.attributes;
    for (let i = 0; i < geom.drawRange.count; i++) {
        const index = geom.index.getX(i);
        const k = panel.getW(index);
        const [x, y] = anchors[k];
        assert.ok(position.getX(index) >= x - 0.01 && position.getX(index) <= x + (k % 2 ? 8 : 12) + 0.01);
        assert.ok(position.getZ(index) >= y - 0.01 && position.getZ(index) <= y + (k % 2 ? 12 : 8) + 0.01);
        peak[k] = Math.max(peak[k], position.getY(index));
    }
    for (const [k, t] of plans.entries()) {
        assert.ok(Math.abs(peak[k] - 3 - (t ? t.height + t.rise : 0)) < 0.01);
        const [x, y] = anchors[k],
            w = k % 2 ? 8 : 12,
            h = k % 2 ? 12 : 8;
        for (let j = 0; j < h; j++)
            for (let i = 0; i < w; i++) {
                const height = t ? terraceHeight(t, (i + 0.5) / w, (j + 0.5) / h) : 0.35;
                assert.equal(mask.roofs[(256 + y + j) * 512 + 256 + x + i], Math.round((3 + height) * 2));
            }
    }
    assert.deepEqual(d.parts, snapshot);
    assert.equal(urban.diagnostics().buildings, count);
    assert.equal(urban.batches.length, 1);
    urban.dispose();
});

test('V10 同一主屋按传统生成深出檐和寒区陡坡山墙，附件随近景启用', () => {
    function sample(culture) {
        const { city, skeleton, d } = fixture();
        skeleton.params = { tradition: culture, eave: 0.8, axes: { culture: 'west', material: 'wood' } };
        skeleton.fort = null;
        d.parts = d.parts.slice(0, 8);
        d.trees = d.lanes = d.walls = d.lots = d.lotOff = [];
        const spin = new Group(),
            nadir = new Vector3(),
            urban = createUrban({ celestial: { spin, terrainUniforms: {} }, terrain: { radiusKm: 5200 } });
        const regions = { current: { height: () => 0 }, fraction: 1 };
        for (let i = 0; i < 5; i++) {
            urban.update(nadir, 50, regions, 1 / radius, true, 1, 2, city);
            nadir.copy(urban.root.position);
        }
        const batch = urban.batches[0],
            g = batch.object.geometry;
        const pos = g.attributes.position;
        const count = batch.counts[0];
        let top = 0,
            span = 0;
        for (let i = 0; i < g.drawRange.count; i++) {
            const id = g.index.getX(i);
            if (i < count) top = Math.max(top, pos.getY(id));
            span = Math.max(span, Math.abs(pos.getZ(id) + 4));
        }
        const fine = batch.counts[3] - batch.counts[2];
        urban.dispose();
        return { top, span, fine };
    }
    const fjord = sample('fjord'),
        west = sample('west'),
        east = sample('jiangnan');
    assert.ok(fjord.top > west.top && west.top > east.top);
    assert.ok(east.span > 4.7 && west.span < 4.3);
    assert.ok(fjord.fine > west.fine);
});
