'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const esbuild = require('esbuild');
const output = esbuild.buildSync({
    stdin: {
        contents: `export * from '../src/globe/globe-cube.js';
            export * from '../src/globe/globe-mesh.js';
            export { regionSpec, regionSurface } from '../src/globe/globe-region.js';
            export { Vector3 } from 'three';`,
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
    stitchMasks,
    neighborTile,
    SEGMENTS: n,
    EDGES,
    buildPatch,
    parentOf,
    transitionCut,
    Vector3
} = mod.exports;
const radius = 6371000;
const height = (x, y, z) => 2500 + 1750 * Math.sin(2100 * x + 897 * y + 2600 * z);

function ray(tile, x, y) {
    const size = 1 << tile.z;
    return cubeDirection(tile.face, (tile.x + x / n) / size, (tile.y + y / n) / size);
}
function position(patch, x, y) {
    return new Vector3().fromBufferAttribute(patch.geometry.attributes.position, y * (n + 1) + x).add(patch.origin);
}
function patchFor(tile) {
    const patch = buildPatch(tile, height, 1 / radius);
    patch.update(tile.mask, tile.weight, tile.edges);
    return patch;
}

test('球面网格 · 地表精度下高程与法线正确，浮点坐标误差小于 0.01 毫米', () => {
    for (const tile of [
        { face: 2, z: 20, x: 524288, y: 524288 },
        { face: 1, z: 20, x: 0, y: 796468 },
        { face: 5, z: 20, x: 1048575, y: 0 }
    ]) {
        const patch = buildPatch(tile, height, 1 / radius);
        const { position: attribute, normal, uv } = patch.geometry.attributes;
        assert.ok(attribute.array instanceof Float32Array);
        for (let y = 0; y <= n; y++)
            for (let x = 0; x <= n; x++) {
                const i = y * (n + 1) + x;
                const d = ray(tile, x, y);
                const expected = new Vector3(...d).multiplyScalar(1 + height(...d) / radius);
                const p = position(patch, x, y);
                assert.ok(p.distanceTo(expected) * radius < 1e-5);
                assert.ok(patch.geometry.boundingSphere.containsPoint(new Vector3().fromBufferAttribute(attribute, i)));
                const norm = new Vector3().fromBufferAttribute(normal, i);
                assert.ok(norm.dot(p) > 0 && Math.abs(norm.length() - 1) < 1e-6);
                assert.equal(uv.getX(i), x / n);
                assert.equal(uv.getY(i), y / n);
            }
    }
});

test('球面网格 · 放大与缩小均贴合父三角形的对角线，过渡没有父子重绘', () => {
    const parent = { face: 4, z: 8, x: 86, y: 34, mask: 0 };
    const children = stitchMasks(
        Array.from({ length: 4 }, (_, i) => ({
            face: parent.face,
            z: parent.z + 1,
            x: parent.x * 2 + (i & 1),
            y: parent.y * 2 + (i >> 1)
        }))
    );
    const coarse = buildPatch(parent, height, 1 / radius);
    const fine = children.map((t) => buildPatch(t, height, 1 / radius));
    let previous = transitionCut([parent], [], 0, 64);
    for (const [zoomIn, amount] of [
        [true, 0],
        [true, 0.25],
        [true, 0.5],
        [true, 0.75],
        [true, 1],
        [false, 0.75],
        [false, 0.5],
        [false, 0.25]
    ]) {
        const cut = transitionCut(zoomIn ? children : [parent], previous, amount ? 0.25 : 0, 64);
        assert.equal(cut.length, 4);
        for (const t of cut) {
            assert.equal(t.weight, amount);
            const patch = fine[(t.x & 1) + 2 * (t.y & 1)];
            patch.update(t.mask, t.weight, t.edges);
            for (let j = 0; j <= n; j++)
                for (let i = 0; i <= n; i++) {
                    const x = ((t.x & 1) * n + i) / 2,
                        y = ((t.y & 1) * n + j) / 2;
                    const a = position(coarse, Math.floor(x), Math.floor(y));
                    const b = position(coarse, Math.ceil(x), Math.ceil(y));
                    const d = ray(t, i, j);
                    const target = new Vector3(...d).multiplyScalar(1 + height(...d) / radius);
                    const expected = a.lerp(b, 0.5).lerp(target, amount);
                    assert.ok(position(patch, i, j).distanceTo(expected) * radius < 0.005);
                }
        }
        previous = cut;
    }
    const merged = transitionCut([parent], previous, 0.25, 64);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].z, parent.z);
    assert.equal(merged[0].weight, 1);
});

function drawnEdge(tile, edge, patch = patchFor(tile)) {
    const { index, drawRange } = patch.geometry;
    const active = new Set(index.array.subarray(0, drawRange.count));
    const points = new Map();
    for (let i = 0; i <= n; i++) {
        const x = edge === 1 ? 0 : edge === 2 ? n : i;
        const y = edge === 4 ? 0 : edge === 8 ? n : i;
        const vertex = y * (n + 1) + x;
        if (active.has(vertex))
            points.set(ray(tile, x, y).join('/'), {
                p: position(patch, x, y),
                normal: new Vector3().fromBufferAttribute(patch.geometry.attributes.normal, vertex)
            });
    }
    return points;
}

test('P2 共边法线 · 主轴上的山区接缝使用同一局部坡度，不跨越远山取差分', () => {
    const { regionSpec, regionSurface } = mod.exports;
    const terrain = { radiusKm: radius / 1000, width: 1088, height: 544 };
    const spec = regionSpec(terrain, { x: 1, y: 0, z: 0 }, 88 / radius);
    const nCells = spec.width * spec.rows;
    const spacing = (2 * Math.PI * radius * spec.stepX) / terrain.width;
    const elevation = Float32Array.from({ length: nCells }, (_, i) => {
        const metres = ((i % spec.width) - (spec.width - 1) * 0.5) * spacing;
        return 300 + 0.5 * metres;
    });
    const s = regionSurface(terrain, spec, { elevation, water: new Uint8Array(nCells) }, () => 300);
    const expected = new Vector3(1, 0, 0.5).normalize();
    for (const z of [16, 17, 18, 19, 20]) {
        const mid = 1 << (z - 1);
        const patch = buildPatch({ face: 0, z, x: mid, y: mid }, s.height, 1 / radius);
        const normal = new Vector3().fromBufferAttribute(patch.geometry.attributes.normal, 0);
        assert.ok(normal.distanceTo(expected) < 0.0001, '主轴处应保留真实坡面');
        patch.geometry.dispose();
    }
    s.map.dispose();
});

test('球面网格 · 面内和 24 条跨面接缝在混合级别与不同形变进度下共享折线及法线', () => {
    for (let face = 0; face < 6; face++)
        for (const edge of EDGES)
            for (const mixed of [false, true])
                for (const crossFace of [true, false]) {
                    const a = crossFace
                        ? {
                              face,
                              z: 6,
                              x: edge === 1 ? 0 : edge === 2 ? 63 : 17,
                              y: edge === 4 ? 0 : edge === 8 ? 63 : 20
                          }
                        : { face, z: 6, x: edge === 2 ? 17 : 16, y: edge === 8 ? 31 : 32 };
                    const neighbor = neighborTile(a, edge);
                    const b = mixed ? parentOf(neighbor) : neighbor;
                    const [tile, other] = transitionCut(
                        stitchMasks([a, b]),
                        [
                            { ...a, weight: 0.2 },
                            { ...b, weight: 0.6 }
                        ],
                        0.1,
                        64
                    );
                    assert.equal(tile.mask, mixed ? edge : 0);
                    assert.equal(other.edges[EDGES.indexOf(neighbor.edge)], mixed ? 1 : tile.weight);
                    const fine = drawnEdge(tile, edge);
                    const adjacent = drawnEdge(other, neighbor.edge);
                    assert.equal(fine.size, (mixed ? n / 2 : n) + 1);
                    assert.equal(adjacent.size, n + 1);
                    for (const [key, { p, normal }] of fine) {
                        assert.ok(adjacent.has(key));
                        assert.ok(p.distanceTo(adjacent.get(key).p) * radius < 0.025);
                        assert.ok(normal.distanceTo(adjacent.get(key).normal) < 5e-6);
                    }
                }
});

const projection = (x, y, z) => [0.5 + 2 * (x - z), 0.5 + 2 * y];
const alternateProjection = (x, y, z) => [0.5 + 3 * (y + x), 0.5 - 4 * z];

test('区域网格 · 投影在单位方向上采样，保留越界值并计入缓存预算', () => {
    const tile = { face: 3, z: 11, x: 897, y: 94 };
    const global = buildPatch(tile, height, 1 / radius);
    const next = buildPatch(tile, height, 1 / radius, projection);
    const { regionUv, previousUv } = next.geometry.attributes;
    for (const attribute of [regionUv, previousUv]) {
        assert.ok(attribute.array instanceof Float32Array);
        assert.equal(attribute.itemSize, 2);
        assert.equal(attribute.count, (n + 1) ** 2);
    }
    for (let y = 0; y <= n; y++) {
        for (let x = 0; x <= n; x++) {
            const [s, t] = projection(...ray(tile, x, y));
            const i = y * (n + 1) + x;
            assert.equal(regionUv.getX(i), Math.fround(s));
            assert.equal(regionUv.getY(i), Math.fround(t));
        }
    }
    assert.ok(regionUv.getY(0) < 0);
    assert.ok(global.geometry.attributes.regionUv.array.every((v) => v === 0));
    next.blendFrom(global, 0.5);
    assert.ok(previousUv.array.every((v) => v === 0));
    const allocated = Object.values(next.geometry.attributes).reduce(
        (total, attr) => total + attr.array.byteLength,
        next.geometry.index.array.byteLength
    );
    assert.equal(next.gpuBytes, allocated);
    assert.ok(next.cpuBytes >= allocated + 3 * next.geometry.attributes.position.array.byteLength);
});

test('区域网格 · 反复缩放与切换时无累积误差，停止过渡后完全恢复目标', () => {
    const tile = { face: 0, z: 11, x: 73, y: 943 };
    const previous = buildPatch(tile, height, 1 / radius, projection);
    const next = buildPatch(tile, height, 2 / radius, alternateProjection);
    const target = buildPatch(tile, height, 2 / radius, alternateProjection);
    const originalNormal = previous.geometry.attributes.normal.array.slice();
    const originalBounds = next.geometry.boundingSphere.clone();
    const attrs = next.geometry.attributes;
    const old = previous.geometry.attributes;
    const end = target.geometry.attributes;
    const weights = [0.3, 0.3, 1, 0.6, 0, 0, 1, 1];
    for (const [frame, weight] of weights.entries()) {
        const edges = [weight, 0.2, 0.8, weight];
        const mask = frame < 4 ? 1 : 0;
        const fraction = [0.5, 0.75, 1, 0, 0.25, 0.25, 0.8, 0.35][frame];
        for (const mesh of [previous, next, target]) mesh.update(mask, weight, edges);
        assert.deepEqual(attrs.position.array, end.position.array);
        assert.deepEqual(attrs.normal.array, end.normal.array);
        next.blendFrom(previous, fraction);
        assert.deepEqual(next.origin, target.origin);
        assert.deepEqual(attrs.regionUv.array, end.regionUv.array);
        assert.deepEqual(attrs.previousUv.array, old.regionUv.array);
        assert.deepEqual(old.normal.array, originalNormal);
        for (const name of ['position', 'normal']) {
            const actual = attrs[name].array;
            for (let i = 0; i < actual.length; i++) {
                assert.equal(
                    actual[i],
                    Math.fround(old[name].array[i] * (1 - fraction) + end[name].array[i] * fraction)
                );
            }
        }
    }
    next.update(0, 1, [1, 0.2, 0.8, 1]);
    assert.deepEqual(attrs.position.array, end.position.array);
    assert.deepEqual(attrs.normal.array, end.normal.array);
    assert.deepEqual(next.geometry.boundingSphere, originalBounds);
});

test('区域网格 · 跨面粗细级共边保持连续，海面到八千米山峰过渡时离地两米仍有亚毫米精度', () => {
    const low = () => 0;
    const high = (x, y, z) => 8200 + 90 * Math.sin(4300 * x + 617 * y - 814 * z);
    for (const edge of EDGES) {
        const last = (1 << 20) - 1;
        const a = {
            face: 0,
            z: 20,
            x: edge === 1 ? 0 : edge === 2 ? last : 98371,
            y: edge === 4 ? 0 : edge === 8 ? last : 12137
        };
        const neighbor = neighborTile(a, edge);
        const b = parentOf(neighbor);
        const cut = transitionCut(
            stitchMasks([a, b]),
            [
                { ...a, weight: 0.2 },
                { ...b, weight: 0.5 }
            ],
            0.1,
            64
        );
        const patches = cut.map((tile) => ({
            previous: buildPatch(tile, low, 1 / radius, projection),
            next: buildPatch(tile, high, 1 / radius, alternateProjection)
        }));
        for (const fraction of [0, 0.25, 0.73, 1]) {
            const drawn = cut.map((tile, i) => {
                const { previous, next } = patches[i];
                for (const patch of [previous, next]) patch.update(tile.mask, tile.weight, tile.edges);
                next.blendFrom(previous, fraction);
                const origin = new Vector3().lerpVectors(previous.origin, next.origin, fraction);
                return drawnEdge(tile, i === 0 ? edge : neighbor.edge, { geometry: next.geometry, origin });
            });
            assert.equal(drawn[0].size, n / 2 + 1);
            for (const [key, { p, normal }] of drawn[0]) {
                const other = drawn[1].get(key);
                assert.ok(other);
                assert.ok(p.distanceTo(other.p) * radius < 1e-5);
                assert.ok(normal.distanceTo(other.normal) < 5e-6);
                const d = key.split('/').map(Number);
                const eye = new Vector3(...d).multiplyScalar(1 + (high(...d) * fraction + 2) / radius);
                assert.ok(Math.abs(p.distanceTo(eye) * radius - 2) < 1e-5);
            }
        }
    }
});

test('区域渐变 · 同形网格复用上传，仍切换区域采样坐标，异形网格复位法线', () => {
    const tile = { face: 2, z: 14, x: 8192, y: 8192 };
    const edges = [1, 1, 1, 1];
    const make = (field, v) => {
        const p = buildPatch(tile, field, 1 / radius, () => [v, v]);
        p.update(0, 1, edges);
        return p;
    };
    const current = make(height, 0.3);
    const same = make(height, 0.1);
    const other = make(() => 150, 0.9);
    const { position, normal, previousUv } = current.geometry.attributes;
    const versions = () => [position.version, normal.version, previousUv.version];
    const original = position.array.slice();
    current.update(0, 1, edges, true);
    current.blendFrom(same, 0.2);
    const first = versions();
    assert.equal(previousUv.array, same.geometry.attributes.regionUv.array);
    current.update(0, 1, edges, true);
    current.blendFrom(same, 0.8);
    assert.deepEqual(versions(), first);
    current.update(0, 1, edges, true);
    current.blendFrom(other, 0.5);
    assert.notDeepEqual(position.array, original);
    assert.equal(previousUv.array, other.geometry.attributes.regionUv.array);
    current.update(0, 1, edges);
    assert.deepEqual(position.array, original);
    assert.equal(normal.array, current.normals);
    assert.ok(previousUv.array.every((x) => x === 0));
});
