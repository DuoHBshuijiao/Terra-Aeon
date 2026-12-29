'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const esbuild = require('esbuild');
const output = esbuild.buildSync({
    stdin: {
        contents: `export * from '../src/globe/globe-cube.js';
            export { transitionCut } from '../src/globe/globe-mesh.js';
            export { PerspectiveCamera, Raycaster, Sphere, Vector2, Vector3 } from 'three';`,
        resolveDir: __dirname
    },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node'
});
const mod = {};
new Function('module', output.outputFiles[0].text)(mod);
const {
    cubeDirection,
    cubeUV,
    tileKey,
    neighborTile,
    stitchIndices,
    selectTiles,
    transitionCut,
    balanceTiles,
    PerspectiveCamera,
    Raycaster,
    Sphere,
    Vector2,
    Vector3
} = mod.exports;
const edges = [1, 2, 4, 8];

function edgeRay(t, edge, fraction) {
    const u = edge === 1 ? 0 : edge === 2 ? 1 : fraction;
    const v = edge === 4 ? 0 : edge === 8 ? 1 : fraction;
    return cubeDirection(t.face, (t.x + u) / (1 << t.z), (t.y + v) / (1 << t.z));
}

test('Cube Sphere · 六个面法向朝外，极点、日期线及八角的双向映射闭合', () => {
    for (let face = 0; face < 6; face++) {
        for (const u of [0, 0.25, 0.5, 0.89, 1])
            for (const v of [0, 0.5, 1]) {
                const ray = new Vector3(...cubeDirection(face, u, v));
                const du = new Vector3(...cubeDirection(face, u + 0.001, v)).sub(ray);
                const dv = new Vector3(...cubeDirection(face, u, v + 0.001)).sub(ray);
                assert.ok(du.cross(dv).dot(ray) > 0);
                assert.ok(Math.abs(ray.length() - 1) < 1e-14);
                const inverse = cubeUV(ray.x, ray.y, ray.z);
                const roundTrip = new Vector3(...cubeDirection(inverse.face, inverse.u, inverse.v));
                assert.ok(ray.distanceTo(roundTrip) < 1e-14);
            }
    }
});

test('Cube Sphere · 24 条有向跨面边可逆，深层网格共点三维坐标完全一致', () => {
    for (let face = 0; face < 6; face++)
        for (const z of [0, 1, 7, 20]) {
            const last = (1 << z) - 1;
            for (const edge of edges)
                for (const t of [0, last >> 2, last]) {
                    const tile = {
                        face,
                        z,
                        x: edge === 1 ? 0 : edge === 2 ? last : t,
                        y: edge === 4 ? 0 : edge === 8 ? last : t
                    };
                    const n = neighborTile(tile, edge);
                    assert.notEqual(n.face, face);
                    assert.deepEqual(neighborTile(n, n.edge), { ...tile, edge });
                    const pts = Array.from({ length: 33 }, (_, i) => edgeRay(tile, edge, i / 32).join('/'));
                    const other = Array.from({ length: 33 }, (_, i) => edgeRay(n, n.edge, i / 32).join('/'));
                    assert.deepEqual(pts, other[0] === pts[0] ? other : other.reverse());
                }
        }
});

test('Cube Sphere · 十六套缝合模板无翻面、重复边、孔洞或悬空奇数点', () => {
    for (const n of [2, 8, 32])
        for (let mask = 0; mask < 16; mask++) {
            const indices = stitchIndices(n, mask);
            assert.equal(stitchIndices(n, mask), indices);
            assert.ok(indices instanceof Uint16Array);
            const side = n + 1;
            const boundary = new Map();
            const x = (i) => i % side,
                y = (i) => Math.floor(i / side);
            let area2 = 0;
            function use(i, j) {
                const key = Math.min(i, j) * 65536 + Math.max(i, j);
                const old = boundary.get(key);
                if (old) {
                    assert.equal(old.i, j);
                    assert.equal(old.j, i);
                    assert.equal(old.count, 1);
                    old.count++;
                } else boundary.set(key, { i, j, count: 1 });
            }
            for (let i = 0; i < indices.length; i += 3) {
                const a = indices[i],
                    b = indices[i + 1],
                    c = indices[i + 2];
                const area = (x(b) - x(a)) * (y(c) - y(a)) - (y(b) - y(a)) * (x(c) - x(a));
                assert.ok(area > 0);
                area2 += area;
                use(a, b);
                use(b, c);
                use(c, a);
            }
            assert.equal(area2, n * n * 2);
            for (const { i, j, count } of boundary.values()) {
                if (count === 2) continue;
                const edge =
                    x(i) === x(j)
                        ? x(i) === 0
                            ? 1
                            : x(i) === n
                              ? 2
                              : 0
                        : y(i) === y(j)
                          ? y(i) === 0
                              ? 4
                              : y(i) === n
                                ? 8
                                : 0
                          : 0;
                assert.ok(edge > 0, 'open edge in the interior');
                assert.equal(Math.abs(x(i) - x(j)) + Math.abs(y(i) - y(j)), mask & edge ? 2 : 1);
                if (mask & edge) assert.equal((edge < 4 ? y(i) : x(i)) % 2, 0);
            }
        }
});

function checkCut(tiles) {
    const keys = new Set(tiles.map(tileKey));
    assert.equal(keys.size, tiles.length);
    for (const tile of tiles) {
        for (let z = 0; z < tile.z; z++) {
            const shift = tile.z - z;
            assert.ok(
                !keys.has(tileKey({ face: tile.face, z, x: tile.x >> shift, y: tile.y >> shift })),
                'duplicate parent'
            );
        }
        let mask = 0;
        for (const edge of edges) {
            const n = neighborTile(tile, edge);
            if (keys.has(tileKey(n))) continue;
            for (let z = n.z - 1; z >= 0; z--) {
                const shift = n.z - z;
                const coarse = { face: n.face, z, x: n.x >> shift, y: n.y >> shift };
                if (!keys.has(tileKey(coarse))) continue;
                assert.equal(shift, 1, 'unbalanced ' + tileKey(tile) + ' vs ' + tileKey(coarse));
                mask |= edge;
                const coarsePts = new Set(
                    Array.from({ length: 33 }, (_, i) => edgeRay(coarse, n.edge, i / 32).join('/'))
                );
                for (let k = 0; k <= 32; k += 2) assert.ok(coarsePts.has(edgeRay(tile, edge, k / 32).join('/')));
                break;
            }
        }
        assert.equal(tile.mask, mask);
    }
}

test('Cube Sphere · 部分子块到达时跨面回退到相邻一级，重叠父块只保留一次', () => {
    const a = { face: 2, z: 0, x: 0, y: 0 };
    const b = neighborTile(a, 2);
    const children = Array.from({ length: 4 }, (_, i) => ({ face: b.face, z: 5, x: i % 2, y: 30 + (i >> 1) }));
    const cut = balanceTiles([a, ...children, a]);
    checkCut(cut);
    assert.deepEqual(
        cut.map((t) => t.z),
        [0, 1]
    );
    assert.ok(cut[1].mask & b.edge);
});

function visibleCut(direction, height, clearance, budget, previous, viewportHeight = 1080) {
    const camera = new PerspectiveCamera(38, 2, clearance / 10, 100);
    camera.position.set(...direction).setLength(1 + height + clearance);
    camera.lookAt(0, 0, 0);
    const tiles = selectTiles({
        camera,
        viewportHeight,
        clearance,
        maxHeight: Math.max(height, 0.002),
        sampleHeight: () => height,
        maxTiles: budget,
        previous
    });
    assert.ok(tiles.length > 0 && tiles.length <= budget);
    checkCut(tiles);
    const sphere = new Sphere(new Vector3(), 1 + height);
    const caster = new Raycaster();
    for (let i = -10; i <= 10; i++)
        for (let j = -5; j <= 5; j++) {
            caster.setFromCamera(new Vector2(i / 10, j / 5), camera);
            const p = caster.ray.intersectSphere(sphere, new Vector3());
            if (!p) continue;
            const { face, u, v } = cubeUV(p.x, p.y, p.z);
            assert.ok(
                tiles.some((t) => {
                    const x = u * (1 << t.z) - t.x,
                        y = v * (1 << t.z) - t.y;
                    return face === t.face && x >= -1e-8 && y >= -1e-8 && x <= 1 + 1e-8 && y <= 1 + 1e-8;
                }),
                'visible position was culled'
            );
        }
    return tiles;
}

test('Cube Sphere · 从太空到山顶遵守叶块预算，屏幕采样点始终被覆盖', () => {
    for (const dir of [
        [0, 0, 1],
        [1, 1, 1],
        [1, 0.23, -1],
        [0, -1, 0],
        [-1, 0, 0],
        [-0.38, 1, -0.27]
    ]) {
        const far = visibleCut(dir, 0, 2.4, 96, null);
        const mid = visibleCut(dir, 0, 0.08, 60, far);
        const near = visibleCut(dir, 0.002, 0.0002, 96, mid);
        const summit = visibleCut(dir, 0.01, 0.000003, 96, near);
        const ground = visibleCut(dir, 0.01, 2 / 6371000, 24, summit);
        const level = (tiles) => Math.max(...tiles.map((t) => t.z));
        assert.ok(level(far) < level(mid) && level(mid) < level(near) && level(near) < level(summit));
        assert.ok(level(summit) >= 18);
        assert.equal(level(ground), 20);
    }
});

test('Cube Sphere · 背面与视锥外分块被剔除，屏幕高度增加触发细分', () => {
    const low = visibleCut([0, 0, 1], 0, 0.1, 128, null, 360);
    const high = visibleCut([0, 0, 1], 0, 0.1, 128, low, 1620);
    for (const tile of high) assert.equal(tile.face, 4);
    assert.ok(Math.max(...high.map((t) => t.z)) > Math.max(...low.map((t) => t.z)));
});

test('Cube Sphere · 山脊下方窄谷落在相机左下角时仍有可见块', () => {
    const camera = new PerspectiveCamera(38, 2, 1e-8, 100);
    camera.position.set(0.7402107856699645, -0.6829813346683635, -0.006066125330543322);
    camera.lookAt(0, 0, 0);
    camera.rotateZ(2.8872395914723783);
    const wavelength = 0.00012674888102812257;
    const height = (x, y) => 0.005 + 20 * wavelength * Math.sin(x / wavelength) * Math.cos(y / wavelength);
    const tiles = selectTiles({
        camera,
        clearance: 0.000008311445661368546,
        maxTiles: 100,
        maxHeight: 0.01,
        sampleHeight: height,
        viewportHeight: 1080
    });
    const ray = new Raycaster();
    ray.setFromCamera(new Vector2(-1, -1), camera);
    const p = ray.ray.at(0.002378384516034234, new Vector3());
    const r = p.length();
    assert.ok(Math.abs(r - 1 - height(p.x / r, p.y / r)) < 1e-10);
    const { face, u, v } = cubeUV(p.x, p.y, p.z);
    assert.ok(
        tiles.some((t) => t.face === face && Math.floor(u * 2 ** t.z) === t.x && Math.floor(v * 2 ** t.z) === t.y)
    );
});

const radius = 6371000;
const eye = 1.7 / radius;
function walkingView(direction, metres, heading, pitch, maxTiles = 110) {
    const camera = new PerspectiveCamera(62, 16 / 9, eye * 0.04, 100);
    const normal = new Vector3(...direction).normalize();
    const east = new Vector3(0, 1, 0).cross(normal).normalize();
    const forward = normal
        .clone()
        .cross(east)
        .applyAxisAngle(normal, (heading * Math.PI) / 180);
    const angle = (pitch * Math.PI) / 180;
    const target = forward.clone().multiplyScalar(Math.cos(angle)).addScaledVector(normal, Math.sin(angle));
    camera.position.copy(normal).multiplyScalar(1 + metres / radius + eye);
    camera.up.copy(normal);
    camera.lookAt(target.add(camera.position));
    return {
        normal,
        forward,
        camera,
        nearView: true,
        viewportHeight: 1080,
        clearance: eye,
        maxTiles,
        maxHeight: 0.01,
        sampleHeight: () => metres / radius
    };
}

function surfaceLevel(tiles, point) {
    const { face, u, v } = cubeUV(point.x, point.y, point.z);
    return (
        tiles.find((tile) => {
            const n = 1 << tile.z;
            return (
                tile.face === face &&
                tile.x === Math.min(n - 1, Math.floor(u * n)) &&
                tile.y === Math.min(n - 1, Math.floor(v * n))
            );
        })?.z ?? -1
    );
}

function checkWalkingView(view) {
    const tiles = selectTiles(view);
    assert.ok(tiles.length > 0 && tiles.length <= view.maxTiles);
    checkCut(tiles);
    const { camera, normal, forward } = view;
    const sphere = new Sphere(new Vector3(), 1 + view.sampleHeight());
    const caster = new Raycaster();
    const point = new Vector3();
    for (let i = -8; i <= 8; i++)
        for (let j = -4; j <= 4; j++) {
            caster.setFromCamera(new Vector2(i / 8, j / 4), camera);
            if (caster.ray.intersectSphere(sphere, point))
                assert.ok(surfaceLevel(tiles, point) >= 0, 'visible terrain was culled');
        }
    // Ordinary screen samples rarely hit the narrow strip approaching the tangent.
    const angle = Math.acos(sphere.radius / camera.position.length());
    for (let i = -10; i <= 10; i++) {
        const dir = forward.clone().applyAxisAngle(normal, (i * Math.PI) / 36);
        for (const fraction of [0.5, 0.95, 0.999999]) {
            point
                .copy(normal)
                .addScaledVector(dir, Math.tan(angle * fraction))
                .setLength(sphere.radius);
            const ndc = point.clone().project(camera);
            if (Math.abs(ndc.x) <= 1 && Math.abs(ndc.y) <= 1 && Math.abs(ndc.z) <= 1)
                assert.ok(surfaceLevel(tiles, point) >= 0, 'gap at the horizon');
        }
    }
    return tiles;
}

test('前向加密在斜坡和朝向变化时保留脚下接触与连贯拼缝', () => {
    const direction = [0.31, 0.59, 0.78];
    const initial = walkingView(direction, 250, 76, -8, 152);
    initial.forwardDetail = true;
    const first = selectTiles(initial);
    assert.ok(first.some((t) => t.focus > 1.5));
    checkWalkingView(initial);
    const turned = walkingView(direction, 250, 81, -8, 152);
    turned.previous = first;
    turned.forwardDetail = true;
    checkWalkingView(turned);
});

test('Cube Sphere · 1.7 米视高下俯视、平视和仰视保持足下细节与地平线覆盖', () => {
    for (const [direction, metres] of [
        [[0, 0, 1], 0],
        [[1, 1, 1], 58000],
        [[1, 0.23, -1], 0],
        [[-0.38, 1, -0.27], 8500],
        [[0.391456, 0.16257, -0.91866], 0]
    ]) {
        let previous;
        for (const [heading, pitch] of [
            [0, -55],
            [23, -15],
            [0, 0],
            [90, 0],
            [177, 0],
            [227, 15],
            [315, 30],
            [270, 80]
        ]) {
            const view = walkingView(direction, metres, heading, pitch);
            previous = checkWalkingView({ ...view, previous });
            assert.ok(surfaceLevel(previous, view.camera.position) >= 19, 'coarse tile under the camera');
        }
    }
});

test('Cube Sphere · 低预算下保持层级平衡，水平视角微动不重复切换分块', () => {
    const dir = [0.391456, 0.16257, -0.91866];
    for (const [limit, minimum] of [
        [24, 12],
        [48, 15],
        [72, 18]
    ]) {
        const view = walkingView(dir, 14000, 211, 0, limit);
        const tiles = checkWalkingView(view);
        assert.ok(surfaceLevel(tiles, view.camera.position) >= minimum);
    }
    let previous = checkWalkingView(walkingView(dir, 0, 211, 0));
    for (const heading of [211.00001, 211.00002, 211]) {
        const tiles = checkWalkingView({ ...walkingView(dir, 0, heading, 0), previous });
        assert.deepEqual(tiles.map(tileKey).sort(), previous.map(tileKey).sort());
        previous = tiles;
    }
});

test('Cube Sphere · 地平线外突起的孤岛及陡坡另一侧的远山不会被平地遮挡判定剔除', () => {
    for (const metres of [0, 8500]) {
        const view = walkingView([1, 0.23, -1], metres, 23, 0);
        const peak = view.normal
            .clone()
            .addScaledVector(view.forward, 110000 / radius)
            .normalize();
        view.sampleHeight = (x, y, z) => {
            const shore = radius * Math.hypot(x - peak.x, y - peak.y, z - peak.z);
            const local = radius * Math.hypot(x - view.normal.x, y - view.normal.y, z - view.normal.z);
            return Math.max(0, 4000 - 0.8 * shore, metres - local) / radius;
        };
        const tiles = selectTiles(view);
        assert.ok(tiles.length <= view.maxTiles);
        checkCut(tiles);
        assert.ok(surfaceLevel(tiles, peak) >= 0);
    }
});

test('Cube Sphere · 静止、缓慢转向和厘米级往返平移不反复交换预算末尾的相邻分块', () => {
    const direction = [0.391456, 0.16257, -0.91866];
    const surface = {};
    const sampleHeight = () => 0;
    for (const [heading, pitch, turn, slide] of [
        [95, 18, 0, 0],
        [20, 0, 0.08, 0],
        [85, -14, 0.08, 0],
        [170, 18, 0.08, 0],
        [90, 0, 0, 0.033],
        [175, 18, 0, 0.033]
    ]) {
        let previous;
        for (let frame = 0; frame < 6; frame++) {
            const x = direction.slice();
            if (frame % 2) x[0] += slide / radius;
            const view = walkingView(x, 0, heading + (frame % 2) * turn, pitch);
            const tiles = selectTiles({ ...view, surface, previous, sampleHeight });
            assert.ok(tiles.length <= view.maxTiles);
            assert.equal(surfaceLevel(tiles, view.normal), 20);
            if (frame >= 2) assert.deepEqual(tiles.map(tileKey).sort(), previous.map(tileKey).sort());
            previous = tiles;
        }
        checkCut(previous);
    }
});

test('Cube Sphere · 转向复用地平线探测，换区域、夸张倍率或混合地形时立即重查远峰', () => {
    const direction = [1, 0.23, -1];
    const view = walkingView(direction, 0, 23, 0);
    const peak = view.normal
        .clone()
        .addScaledVector(view.forward, 110000 / radius)
        .normalize();
    let previous, ridge, calls;
    const sampleHeight = (x, y, z) => {
        calls++;
        const shore = radius * Math.hypot(x - peak.x, y - peak.y, z - peak.z);
        return ridge ? Math.max(0, 4000 - 0.8 * shore) / radius : 0;
    };
    function probe(surface, heightScale, hasPeak, heading) {
        ridge = hasPeak;
        calls = 0;
        previous = selectTiles({
            ...walkingView(direction, 0, heading, 0),
            previous,
            surface,
            heightScale,
            sampleHeight
        });
        assert.equal(surfaceLevel(previous, peak) >= 0, hasPeak);
        checkCut(previous);
        return calls;
    }
    const sea = {},
        island = {};
    const cold = probe(sea, 1, false, 23);
    assert.ok(probe(sea, 1, false, 23.12) < cold / 10);
    probe(island, 1, true, 23);
    assert.ok(probe(island, 1, true, 23.12) < cold / 10);
    probe(island, 0, false, 23);
    probe(null, 1, true, 23);
    probe(null, 1, false, 23);
    probe(island, 1, true, 23);
});

test('飞行区域混合复用两端探测，淡入淡出期间不漏掉远峰，结束后释放旧网格', () => {
    const view = walkingView([1, 0.23, -1], 0, 23, 0);
    const peak = view.normal
        .clone()
        .addScaledVector(view.forward, 110000 / radius)
        .normalize();
    let calls = 0;
    const sea = {
        height() {
            calls++;
            return 0;
        }
    };
    const island = {
        height(x, y, z) {
            calls++;
            return Math.max(0, 4000 - 0.8 * radius * Math.hypot(x - peak.x, y - peak.y, z - peak.z));
        }
    };
    let previous, sample;
    const sampleHeight = (x, y, z) => sample(x, y, z);
    function step(surface, previousSurface, fraction, visible) {
        calls = 0;
        sample = (...point) =>
            (surface.height(...point) * fraction + (previousSurface?.height(...point) || 0) * (1 - fraction)) / radius;
        previous = selectTiles({
            ...view,
            previous,
            surface,
            previousSurface,
            fraction,
            sampleHeight,
            heightScale: 1 / radius
        });
        checkCut(previous);
        assert.equal(surfaceLevel(previous, peak) >= 0, visible);
        return calls;
    }
    step(sea, null, 1, false);
    const cold = step(island, sea, 0.5, true);
    assert.ok(step(island, sea, 0.75, true) < cold / 5);
    assert.ok(step(island, null, 1, true) < cold / 5);
    step(sea, island, 0.25, true);
    step(sea, null, 1, false);
});

test('飞行缩小转向时仅为新进入视野的兄弟块补网格，过渡切片保持覆盖与缝合', () => {
    const direction = [0.391456, 0.16257, -0.91866];
    const previous = selectTiles(walkingView(direction, 0, 206, -10, 184));
    const morphFrom = transitionCut(previous, [], 1, 184);
    const view = walkingView(direction, 0, 210, -10, 94);
    const desired = selectTiles({ ...view, previous, morphFrom });
    const cut = transitionCut(desired, morphFrom, 0.1, 94);
    const unfiltered = transitionCut(selectTiles({ ...view, previous }), morphFrom, 0.1, 94);
    const existing = new Set(morphFrom.map(tileKey));
    const builds = (tiles) => tiles.filter((tile) => !existing.has(tileKey(tile))).length;
    assert.ok(builds(cut) < builds(unfiltered));
    assert.ok(cut.length <= Math.ceil(1.5 * view.maxTiles));
    checkCut(cut);
    const caster = new Raycaster();
    const sphere = new Sphere(new Vector3(), 1);
    const point = new Vector3();
    for (let y = -8; y <= 8; y++)
        for (let x = -16; x <= 16; x++) {
            caster.setFromCamera(new Vector2(x / 16, y / 8), view.camera);
            if (caster.ray.intersectSphere(sphere, point)) assert.ok(surfaceLevel(cut, point) >= 0);
        }
});
