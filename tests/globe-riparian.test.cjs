'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');
const moduleOut = {};
const output = buildSync({
    stdin: {
        contents: `export * from '../src/globe/globe-riparian.js';
            export { townTrees } from '../src/globe/globe-town-tree.js';
            export { coastLand,registerCoast } from '../src/globe/globe-coast.js';
            export { Group,Vector3 } from 'three';`,
        resolveDir: __dirname
    },
    platform: 'node',
    bundle: true,
    write: false,
    format: 'cjs'
});
new Function('module', output.outputFiles[0].text)(moduleOut);
const { plantBanks, createRiparian, coastLand, registerCoast, Group, Vector3 } = moduleOut.exports;

test('城郊共用树冠 · 三种轮廓保留主干和完整冠顶，枝杈仅占近景索引段', () => {
    const { townTrees } = moduleOut.exports;
    assert.equal(townTrees.length, 3);
    const shapes = new Set();
    for (const { vertices, indices, core } of townTrees) {
        assert.equal(core % 3, 0);
        assert.ok(core < indices.length && indices.length <= 96 * 3);
        assert.ok(indices.every((i) => Number.isInteger(i) && i >= 0 && i < vertices.length));
        const main = indices.slice(0, core).map((i) => vertices[i]);
        assert.ok(main.some((p) => p.y < 0));
        assert.equal(Math.max(...main.map((p) => p.y)), 1);
        assert.ok(indices.slice(core).every((i) => vertices[i].y > 0));
        shapes.add(Math.max(...main.map((p) => Math.hypot(p.x, p.z))));
        for (const p of vertices) {
            const norm = Math.hypot(p.nx, p.ny, p.nz);
            assert.ok(norm === 0 || Math.abs(norm - 1) < 1e-6);
            assert.ok(Math.hypot(p.x, p.z) < 1.15);
        }
    }
    assert.equal(shapes.size, 3);
});

function fixture() {
    const terrain = { width: 720, height: 360, radiusKm: 6371 };
    const W = 360,
        H = 180;
    const metresX = (terrain.radiusKm * 1000 * Math.PI) / H;
    const frame = { originX: 359.99999, originY: 90, metresX, metresY: metresX, half: 1000, n: 31 };
    const city = {
        id: 3,
        frame,
        W,
        H,
        input: { waterKind: new Uint8Array(31 * 31) },
        skeleton: {
            water: [{ kind: 3, pts: Float32Array.of(-63, -1010, 63, -1010, 63, 1010, -63, 1010) }],
            creeks: [Float32Array.of(33, 0, 14, 375, 0, 15, 885, -80, 19)]
        }
    };
    registerCoast(terrain, city);
    return { terrain, city, frame };
}
test('滨水带 · 同一地理窗口内沿河两岸和支流布置植被，避让水面、道路和地块', () => {
    const { terrain, city, frame } = fixture();
    const local = (gx, gy) => [
        (gx * city.W - frame.originX) * frame.metresX,
        (gy * city.H - frame.originY) * frame.metresY
    ];
    const cleared = (gx, gy, padding) =>
        Math.abs(local(gx / terrain.width, gy / terrain.height)[1] - 152) < 40 + padding;
    const sample = (exclude = cleared) => {
        const points = [];
        const iterator = plantBanks(terrain, city, exclude, (type, gx, gy, r, h) =>
            points.push([type, ...local(gx, gy), r, h])
        );
        while (!iterator.next().done) {}
        return points;
    };
    const points = sample();
    assert.deepEqual(sample(), points);
    assert.deepEqual(
        points,
        sample(null).filter(([, , y, r]) => Math.abs(y - 152) >= 40 + r * 1.15)
    );
    const land = coastLand(terrain, city.id);
    assert.equal(new Set(points.map((p) => p[0])).size, 4);
    assert.ok(points.some(([, x]) => x > 300));
    assert.ok(points.some(([, x]) => x < -60));
    assert.ok(points.every(([, x, y, r, h]) => land(x, y) && Math.abs(y - 152) >= 40 && r > 0 && h > 0));
});
test('滨水带 · 四个实例批次复用地形，网格换级保留旧高度且退出城市释放全部缓冲', () => {
    const { terrain, city } = fixture();
    const spin = new Group(),
        nadir = new Vector3(-1, 0, 0);
    const celestial = { spin, terrainUniforms: {} };
    let reads = 0;
    const regions = {
        current: {
            height() {
                reads++;
                return 12;
            }
        }
    };
    const layer = createRiparian({ celestial, terrain });
    const update = (tier = 2) =>
        layer.update(nadir, 130, regions, 1 / (terrain.radiusKm * 1000), true, 0.8, tier, city);
    do {
        update();
    } while (layer.diagnostics().pending);
    const root = spin.children[0];
    const batches = root.children;
    assert.equal(batches.length, 4);
    for (const batch of batches.slice(0, 2)) {
        const contact = batch.children[0];
        assert.equal(contact.geometry.instanceCount, batch.geometry.instanceCount);
        assert.equal(contact.geometry.attributes.anchor, batch.geometry.attributes.anchor);
        assert.equal(contact.material.depthWrite, false);
    }
    const stats = layer.diagnostics();
    assert.ok(stats.cpuBytes > stats.gpuBytes && stats.cpuBytes < 1024 * 1024);
    const count = stats.trees + stats.shrubs + stats.reeds + stats.rocks;
    assert.equal(reads, count);
    const tree = batches[0].geometry;
    assert.equal(tree.attributes.leaf.count, tree.attributes.position.count);
    const near = tree.drawRange.count;
    assert.equal(near, tree.index.count);
    update(0);
    assert.equal(tree.drawRange.count, moduleOut.exports.townTrees[0].core);
    assert.equal(tree.instanceCount, stats.trees);
    assert.equal(batches.filter((b) => b.visible).length, 2);
    assert.equal(reads, count);
    layer.update(nadir, 1900, regions, 1 / (terrain.radiusKm * 1000), true, 0.8, 2, city);
    assert.ok(tree.drawRange.count < near && reads === count);
    regions.previous = regions.current;
    regions.fraction = 0.25;
    regions.current = { height: () => 8 };
    update();
    assert.equal(tree.drawRange.count, near);
    for (const b of batches) {
        assert.equal(b.material.uniforms.phase.value, 0.25);
        const a = b.geometry.attributes.anchor;
        assert.ok(Math.abs(a.getZ(0) - a.getW(0) - 4) < 0.001);
        assert.ok(b.geometry.instanceCount > 0);
    }
    layer.reset();
    assert.equal(layer.diagnostics().cpuBytes, 0);
    assert.equal(batches.length, 0);
    layer.dispose();
    assert.equal(spin.children.length, 0);
});

test('郊区田埂 · 田块超过实例预算时仍覆盖后半段，批次更新顺序不改变采样', () => {
    const { terrain, city } = fixture();
    const pts = [];
    const off = [];
    for (let i = 0; i < 2400; i++) {
        const x = (i < 1200 ? -700 : 150) + (i % 15) * 25;
        const y = -740 + Math.floor((i % 300) / 15) * 75;
        off.push(pts.length / 2);
        pts.push(x, y, x + 24, y, x + 24, y + 70, x, y + 70);
    }
    city.skeleton.fields = { pts, off, tone: new Uint8Array(off.length) };
    const layer = createRiparian({ celestial: { spin: new Group(), terrainUniforms: {} }, terrain });
    const samples = [];
    const regions = {
        current: {
            height: (x, y, z) => {
                samples.push(z);
                return 0;
            }
        }
    };
    do {
        layer.update(null, 100, regions, 1 / (terrain.radiusKm * 1000), true, 1, 2, city);
    } while (layer.diagnostics().pending);
    const { shrubs } = layer.diagnostics();
    assert.equal(shrubs, 4800);
    samples.length = 0;
    layer.update(null, 100, regions, 2 / (terrain.radiusKm * 1000), true, 1, 2, city);
    assert.ok(samples.some((z) => z > 0.00004));
    assert.ok(samples.some((z) => z < -0.00004));
    const initial = samples.slice();
    layer.reset();
    do {
        layer.update(null, 100, regions, 1 / (terrain.radiusKm * 1000), true, 1, 2, city);
    } while (layer.diagnostics().pending);
    samples.length = 0;
    layer.update(null, 100, regions, 2 / (terrain.radiusKm * 1000), true, 1, 2, city);
    assert.deepEqual(samples, initial);
    layer.dispose();
});
