'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');
const source = buildSync({
    stdin: {
        contents: `export {createGroundCover} from '../src/globe/globe-ground-cover.js';
                   export {regionSurface, travelSpec} from '../src/globe/globe-region.js';
                   export {Group,Vector3} from 'three';`,
        resolveDir: __dirname
    },
    platform: 'node',
    bundle: true,
    write: false,
    format: 'cjs'
});
const mod = {};
new Function('module', source.outputFiles[0].text)(mod);
const { createGroundCover, regionSurface, travelSpec, Group, Vector3 } = mod.exports;

function meadow(id, cleared, water = 0, animated = false) {
    const terrain = { width: 1088, height: 544, radiusKm: 5200, seed: 111 };
    const metre = 1 / (terrain.radiusKm * 1000);
    const up = new Vector3(1, 0, 0);
    const spec = travelSpec(terrain, up, 1.7 * metre);
    const n = spec.width * spec.rows;
    const surface = regionSurface(
        terrain,
        spec,
        {
            elevation: new Float32Array(n).fill(106),
            water: new Uint8Array(n).fill(water),
            channels: new Uint8Array(n * 4)
        },
        () => 106
    );
    const spin = new Group();
    const celestial = { spin, terrainUniforms: { atlasDayNight: { value: 0 } } };
    const field = {
        paint(x, y, z, out) {
            out.set([140, 124, 61, 255]);
        }
    };
    const habitat = {
        available: true,
        sample(x, y, z, out = {}) {
            return Object.assign(out, {
                id,
                forest: id === 11 ? 0.95 : id === 9 ? 0.15 : 0,
                vegetation: 0.93,
                tundra: 0,
                jungle: id === 11 ? 1 : 0,
                savanna: id === 9 ? 1 : 0,
                arid: 0
            });
        }
    };
    const cover = createGroundCover({
        celestial,
        terrain,
        field,
        habitat,
        cleared,
        camera: animated ? new Group() : null
    });
    function update(quality = 2) {
        cover.update(up, 1.7, { current: surface, fraction: 1 }, metre, true, 1, quality);
    }
    update();
    return { spin, cover, update, metre, up };
}

test('V20 草甸 · 短草、高草和多色花冠在脚边交错，灌木由多层体素组成', () => {
    const { cover, spin, metre } = meadow(3);
    const stats = cover.diagnostics();
    assert.ok(stats.grass > 6000 && stats.tallGrass > 700 && stats.flowers > 200);
    assert.ok(stats.shrubs > 0 && stats.gpuBytes < 2.1 * 1024 * 1024);
    const grass = spin.getObjectByName('surface-grass');
    const flowers = spin.getObjectByName('surface-flowers');
    const shrubs = spin.getObjectByName('surface-shrubs');
    assert.ok(shrubs.geometry.index.count >= 20 * 36);
    const head = flowers.geometry.attributes.bloomPart;
    assert.deepEqual(new Set(Array.from({ length: head.count }, (_, i) => head.getX(i))), new Set([0, 1, 2]));
    const colors = flowers.geometry.attributes.tintSize;
    assert.ok(new Set(Array.from({ length: stats.flowers }, (_, i) => colors.getY(i))).size >= 3);
    let near = 0;
    const { rootOffset, reachMetres } = grass.geometry.attributes;
    for (let i = 0; i < grass.geometry.instanceCount; i++) {
        if (Math.hypot(rootOffset.getY(i), rootOffset.getZ(i)) < 4 * metre && reachMetres.getX(i) % 32 > 4) near++;
    }
    assert.ok(near > 700);
    cover.dispose();
    assert.equal(spin.children.length, 0);
});

test('V20 草甸 · 风场与画质更新保持根位，花茎和体素随画质分级', () => {
    const { cover, spin, update } = meadow(3);
    const parts = ['grass', 'sward', 'flowers', 'spikes', 'shrubs'].map((type) =>
        spin.getObjectByName('surface-' + type)
    );
    const before = parts.map((m) => [m.geometry.drawRange.count, m.geometry.attributes.rootOffset.data.version]);
    const { atlasBreeze } = parts[0].material.uniforms;
    atlasBreeze.value = -1;
    update(0);
    assert.ok(atlasBreeze.value >= 0 && atlasBreeze.value < 4096);
    parts.forEach((part, idx) => {
        assert.equal(part.material.uniforms.atlasBreeze, atlasBreeze);
        assert.ok(part.geometry.drawRange.count < before[idx][0]);
        assert.equal(part.geometry.attributes.rootOffset.data.version, before[idx][1]);
    });
    assert.equal(cover.diagnostics().builds, 1);
    cover.dispose();
});

test('草甸花穗 · 总状花序与草穗沿用宿主根位和淡出距离，每档保留整株，花盘接合花瓣', () => {
    const { cover, spin, update } = meadow(3);
    const grass = spin.getObjectByName('surface-grass').geometry;
    const spikes = spin.getObjectByName('surface-spikes').geometry;
    const flowers = spin.getObjectByName('surface-flowers').geometry;
    const stats = cover.diagnostics();
    assert.equal(spikes.instanceCount, stats.panicles + stats.racemes);
    assert.ok(spikes.instanceCount < spikes.attributes.rootOffset.count);
    assert.equal(spin.getObjectByName('surface-spikes-contact').visible, false);
    const key = (g, i) => {
        const { rootOffset, reachMetres, tintSize } = g.attributes;
        return [rootOffset.getX(i), rootOffset.getY(i), rootOffset.getZ(i), reachMetres.getX(i), tintSize.getW(i)].join(
            '/'
        );
    };
    const hosts = new Set(Array.from({ length: grass.instanceCount }, (_, i) => key(grass, i)));
    for (let i = 0; i < spikes.instanceCount; i++) assert.ok(hosts.has(key(spikes, i)));
    const { position, plume } = spikes.attributes;
    assert.equal(position.count, plume.count);
    assert.notDeepEqual(position.array, plume.array);
    for (const [geometry, profile] of [
        [spikes, position],
        [spikes, plume],
        [flowers, flowers.attributes.position]
    ]) {
        const vertices = Array.from({ length: profile.count }, (_, i) => new Vector3().fromBufferAttribute(profile, i));
        for (let j = 0; j < geometry.index.count; j += 3) {
            const [a, b, c] = [0, 1, 2].map((n) => vertices[geometry.index.getX(j + n)]);
            assert.ok(b.clone().sub(a).cross(c.clone().sub(a)).lengthSq() > 1e-15);
        }
        for (const quality of [0, 1, 2]) {
            update(quality);
            const indices = geometry.index.array.subarray(0, geometry.drawRange.count);
            assert.ok(indices.some((i) => profile.getY(i) < 0));
            assert.ok(indices.some((i) => profile.getY(i) > 0.98));
        }
        assert.equal(geometry.drawRange.count, geometry.index.count);
    }
    let joined = 0;
    for (let j = 0; j < flowers.index.count; j += 3) {
        const labels = [0, 1, 2].map((k) => flowers.attributes.bloomPart.getX(flowers.index.getX(j + k)));
        if (labels.filter((v) => v === 1).length === 2 && labels.includes(2)) joined++;
    }
    assert.equal(joined, 3 * 6);
    cover.dispose();
});

test('V21 草甸 · 四米内独立根位增加三至四倍，曲面阔叶具备折叠中脉，中景覆盖延至八十米', () => {
    const { cover, spin, metre, up, update } = meadow(3);
    const main = spin.getObjectByName('surface-grass').geometry;
    const sward = spin.getObjectByName('surface-sward').geometry;
    const { leafPart } = sward.attributes;
    assert.equal(leafPart.count, 7 * 13);
    assert.equal(sward.index.count, 7 * 14 * 3);
    assert.equal(sward.drawRange.count, sward.index.count);
    for (let j = 0; j < 7; j++) {
        const first = j * 13;
        for (let k = first; k < first + 12; k += 3) {
            assert.deepEqual([leafPart.getY(k), leafPart.getY(k + 1), leafPart.getY(k + 2)], [-1, 0, 1]);
            assert.ok(leafPart.getX(k) < leafPart.getX(k + 3));
        }
        assert.equal(leafPart.getX(first + 12), 1);
    }
    const unique = new Set();
    let near = 0,
        past = 0,
        distant = 0;
    for (const g of [main, sward]) {
        const { rootOffset, reachMetres } = g.attributes;
        for (let i = 0; i < g.instanceCount; i++) {
            const y = rootOffset.getY(i),
                z = rootOffset.getZ(i);
            const d = Math.hypot(y, z) / metre;
            const range = reachMetres.getX(i);
            if (d < 4 && range >= 0) {
                unique.add(y + '/' + z);
                if (g === main) past++;
                near++;
            }
            if (d >= 80 && d < -range) distant++;
        }
    }
    assert.equal(unique.size, near);
    assert.ok(past > 700 && near > 3 * past && near < 4 * past);
    assert.ok(distant > 20);
    assert.ok(sward.instanceCount < sward.attributes.rootOffset.count);
    assert.equal(cover.diagnostics().grass, main.instanceCount + sward.instanceCount);
    // With the shortest-lived seeds omitted in outer cells, a recenter
    // must still preserve every ring visible from both anchors.
    function overlap() {
        const { rootOffset, reachMetres, tintSize } = sward.attributes;
        const stable = [];
        for (let i = 0; i < sward.instanceCount; i++) {
            const root = new Vector3()
                .fromBufferAttribute(rootOffset, i)
                .add(spin.getObjectByName('surface-sward').position)
                .divideScalar(metre);
            const d = Math.hypot(root.y, root.z);
            const range = reachMetres.getX(i);
            if (range >= 0 && d < (range % 32) - 1) {
                stable.push([root.y, root.z, range, tintSize.getY(i)]);
            }
        }
        return stable;
    }
    const prior = overlap();
    up.set(1, 0, 3.2 * metre).normalize();
    update();
    const next = overlap();
    assert.ok(prior.length > 6000);
    assert.equal(next.length, prior.length);
    prior.forEach((values, i) => values.forEach((v, j) => assert.ok(Math.abs(v - next[i][j]) < 1e-5)));
    cover.dispose();
});

test('V20 群系 · 稀树草原增加高秆草，雨林以蕨类为主，路面和水面不播种', () => {
    function sample(...args) {
        const { cover } = meadow(...args);
        const stats = cover.diagnostics();
        cover.dispose();
        return stats;
    }
    const prairie = sample(3),
        savanna = sample(9),
        jungle = sample(11);
    assert.ok(savanna.tallGrass > prairie.tallGrass && savanna.flowers < prairie.flowers);
    assert.ok(prairie.racemes > 100 && prairie.panicles > 100);
    assert.ok(savanna.panicles > prairie.panicles && savanna.racemes === 0);
    assert.equal(jungle.panicles + jungle.racemes, 0);
    assert.ok(jungle.ferns > jungle.grass * 0.5);
    for (const empty of [sample(3, () => true), sample(3, undefined, 255)]) {
        assert.equal(empty.grass + empty.flowers + empty.shrubs + empty.panicles + empty.racemes, 0);
    }
});

test('V20 草丛 · 稀疏远草跨过近层半径，移动换心不改变同一株的阵风相位', () => {
    const { cover, spin, up, update, metre } = meadow(3);
    const grass = spin.getObjectByName('surface-grass');
    function sample() {
        const { rootOffset, reachMetres } = grass.geometry.attributes;
        const phase = grass.material.uniforms.breezePhase.value;
        const near = [];
        let middle = 0;
        for (let i = 0; i < grass.geometry.instanceCount; i++) {
            const local = new Vector3().fromBufferAttribute(rootOffset, i).divideScalar(metre);
            const root = local.clone().addScaledVector(grass.position, 1 / metre);
            const range = Math.hypot(root.y, root.z);
            const reach = reachMetres.getX(i);
            if (range > 30 && range < -reach) middle++;
            if (range < 3 && reach >= 0) {
                near.push(Math.sin(phase.x + local.x * 0.66 + local.y * 0.28 - local.z * 0.81));
            }
        }
        assert.ok(middle > 300);
        return near;
    }
    const prior = sample();
    up.set(1, 0, 3.2 * metre).normalize();
    update();
    assert.equal(cover.diagnostics().builds, 2);
    const next = sample();
    assert.ok(next.length > 100);
    assert.equal(next.length, prior.length);
    next.forEach((wave, i) => assert.ok(Math.abs(prior[i] - wave) < 1e-5));
    cover.dispose();
});

test('V20 飞行 · 分帧生成期间保留完整旧草甸，完成后根位、花色和朝向与单次生成一致', () => {
    const animated = meadow(3, undefined, 0, true);
    const fixed = meadow(3);
    const { cover, up, metre, update } = animated;
    const batches = ['grass', 'sward', 'flowers', 'spikes', 'gravel'];
    function snapshot(scene) {
        return batches.map((kind) => {
            const mesh = scene.spin.getObjectByName('surface-' + kind);
            const { attributes, instanceCount } = mesh.geometry;
            return {
                origin: mesh.position.toArray(),
                roots: attributes.rootOffset.data.array.slice(0, 4 * instanceCount),
                tints: attributes.tintSize.array.slice(0, 4 * instanceCount),
                basis: attributes.slopeRotation.array.slice(0, 4 * instanceCount)
            };
        });
    }
    function settle() {
        let frames = 0;
        while (cover.diagnostics().scattering && ++frames < 1000) update();
        assert.ok(frames > 0 && frames < 1000);
    }
    assert.equal(cover.diagnostics().scattering, true);
    assert.equal(cover.diagnostics().grass, 0);
    settle();
    assert.ok(cover.diagnostics().cpuBytes < 4 * 1024 * 1024);
    const before = snapshot(animated);
    assert.deepEqual(before, snapshot(fixed));
    up.set(1, 0, 3.2 * metre).normalize();
    update();
    assert.equal(cover.diagnostics().scattering, true);
    assert.deepEqual(snapshot(animated), before);
    assert.equal(cover.diagnostics().builds, 1);
    settle();
    fixed.up.copy(up);
    fixed.update();
    assert.equal(cover.diagnostics().builds, 2);
    assert.deepEqual(snapshot(animated), snapshot(fixed));
    up.set(1, 0, 7 * metre).normalize();
    update();
    assert.equal(cover.diagnostics().scattering, true);
    cover.reset();
    assert.equal(cover.diagnostics().scattering, false);
    assert.equal(cover.diagnostics().visible, false);
    update();
    settle();
    fixed.up.copy(up);
    fixed.update();
    assert.deepEqual(snapshot(animated), snapshot(fixed));
    fixed.cover.dispose();
    cover.dispose();
    assert.equal(cover.diagnostics().cpuBytes, 0);
});
