'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');
const output = buildSync({
    stdin: {
        contents: `export {createGroundCover} from '../src/globe/globe-ground-cover.js';
    export {regionSurface,travelSpec} from '../src/globe/globe-region.js';
    export {Group,Vector3} from 'three';`,
        resolveDir: __dirname
    },
    platform: 'node',
    bundle: true,
    write: false,
    format: 'cjs'
});
const mod = {};
new Function('module', output.outputFiles[0].text)(mod);
const { createGroundCover, regionSurface, travelSpec, Group, Vector3 } = mod.exports;

function fixture(habitat, cleared) {
    const terrain = { width: 1024, height: 512, radiusKm: 6371, seed: 907 };
    const scale = 1 / (terrain.radiusKm * 1000);
    const up = new Vector3(-1, 0, 0);
    const spec = travelSpec(terrain, up, 1.7 * scale);
    const n = spec.width * spec.rows;
    const climate = { snow: 0, vegetation: 0.45, wetness: 0 };
    const uniform = { value: 1 };
    const season = new Vector3(0, 1, 0);
    const spin = new Group();
    const celestial = {
        spin,
        terrainUniforms: {
            atlasDayNight: uniform,
            atlasStarPosition: { value: up },
            atlasSeasonView: { value: 0 },
            atlasSeason: { value: season }
        },
        climateStats: () => ({ sample: climate, annualSurface: { snow: 0.9, vegetation: 0, wetness: 0.02 } })
    };
    const field = {
        paint(x, y, z, pixels) {
            pixels.set([64, 121, 81, 255]);
        }
    };
    const cover = createGroundCover({ celestial, terrain, field, habitat, cleared });
    const regions = { fraction: 1 };
    function surface(water = 0, channel = 0, slope = 0) {
        const elevation = Float32Array.from({ length: n }, (_, i) => 116 + slope * (i % spec.width));
        regions.current = regionSurface(
            terrain,
            spec,
            { elevation, water: new Uint8Array(n).fill(water), channels: new Uint8Array(4 * n).fill(channel) },
            () => 116
        );
        cover.reset();
    }
    const update = (height = 1.7, enabled = true, sunVisibility = 1, quality = 1) =>
        cover.update(up, height, regions, scale, enabled, sunVisibility, quality);
    const view = celestial.terrainUniforms.atlasSeasonView;
    return { cover, up, scale, spin, uniform, season, climate, regions, surface, update, view };
}

const meadow = {
    available: true,
    sample(x, y, z, out = {}) {
        return Object.assign(out, { id: 14, arid: 0, forest: 0.15, vegetation: 0.91, tundra: 0 });
    }
};

test('V19 近岸地被 · 沙滩和滩涂退线随岸型变化，保持细小砾石', () => {
    const { cover, surface, regions, update } = fixture(meadow);
    surface();
    const s = regions.current;
    const pixels = new Uint8Array(4 * s.spec.width * s.spec.rows);
    s.littoral = { limit: 104, pixels };
    function sample(distance, rock, mud) {
        for (let k = 0; k < pixels.length; k += 4) {
            pixels[k] = Math.round((1 + distance / 104) * 127.5);
            pixels[k + 1] = 128 + 127 * rock;
            pixels[k + 2] = 255 * mud;
        }
        cover.reset();
        update();
        return cover.diagnostics();
    }
    const beach = sample(16, 0, 0);
    assert.equal(beach.grass, 0);
    assert.equal(beach.shrubs, 0);
    assert.ok(beach.stones > 0);
    assert.ok(sample(16, 1, 0).grass > 0);
    assert.ok(sample(33, 0, 0).grass > 0);
    assert.equal(sample(33, 0, 1).grass, 0);
    assert.ok(sample(50, 0, 1).grass > 0);
    cover.dispose();
});

test('郊外公路 · 每块散石按偏移后的落地点和半径独立让行，保留路外石群', () => {
    const corridor = (x, y, pad) => Math.abs(((y - 256) * Math.PI * 6371000) / 512) < 33 + pad;
    const { cover, spin, surface, update } = fixture(meadow, corridor);
    surface(0, 0, 1.42);
    update(180);
    const mesh = spin.getObjectByName('surface-talus');
    const { rootOffset } = mesh.geometry.attributes;
    assert.ok(mesh.geometry.instanceCount > 0);
    for (let i = 0; i < mesh.geometry.instanceCount; ++i) {
        const pos = new Vector3().fromBufferAttribute(rootOffset, i).add(mesh.position).normalize();
        assert.ok(Math.abs(Math.asin(pos.y) * 6371000) > 33);
    }
    cover.dispose();
});

test('低空地表 · 草灌与岩块按坡度成簇，避让高精度河道、湖海和冰盖平地', () => {
    const { cover, spin, surface, update } = fixture(meadow);
    surface();
    update(32);
    const flat = cover.diagnostics();
    assert.ok(flat.shrubs > 0 && flat.drifts > 0 && flat.sward > 0);
    update(90);
    assert.equal(cover.diagnostics().grass, 0);
    surface(0, 0, 1.42);
    update(180);
    const rocky = cover.diagnostics();
    assert.ok(rocky.boulders > flat.boulders && rocky.shrubs === 0);
    const mesh = spin.getObjectByName('surface-talus');
    const decal = spin.getObjectByName('surface-talus-contact');
    assert.equal(mesh.geometry.instanceCount, rocky.boulders);
    assert.equal(mesh.geometry.attributes.priorHeight, decal.geometry.attributes.priorHeight);
    assert.ok(mesh.geometry.attributes.reachMetres.array.some((v) => v > 600));
    assert.equal(rocky.contactDraws, 1);
    assert.ok(rocky.cpuBytes <= flat.cpuBytes && rocky.gpuBytes === rocky.cpuBytes);
    assert.ok(rocky.cpuBytes < 2.1 * 1024 * 1024);
    for (const water of [[255], [37], [0, 1]]) {
        surface(...water);
        update(52);
        assert.equal(cover.diagnostics().visible, false);
    }
    cover.dispose();
    assert.equal(spin.children.length, 0);
    const ice = fixture({ available: true, sample: (x, y, z, out) => Object.assign(out, { id: 0, arid: 0 }) });
    ice.surface();
    ice.update(450);
    assert.equal(ice.cover.diagnostics().visible, false);
    ice.surface(0, 0, 1.42);
    ice.update(180);
    assert.ok(ice.cover.diagnostics().boulders > 0);
    assert.equal(ice.cover.diagnostics().shrubs, 0);
    ice.cover.dispose();
});

test('V18 港区地被 · 测绘陆地保留草石，河流和海面净空', () => {
    const { cover, regions, surface, update } = fixture(meadow);
    surface();
    const s = regions.current;
    const { width, height } = s.channels.image;
    const bands = new Uint8Array(width * height * 4);
    s.channels.image = { width, height, data: bands };
    for (const lane of [2, 0, 1]) {
        bands.fill(0);
        for (let k = lane; k < bands.length; k += 4) bands[k] = 255;
        cover.reset();
        update();
        assert.equal(cover.diagnostics().grass > 0, lane === 2);
        assert.equal(cover.diagnostics().stones > 0, lane === 2);
    }
    cover.dispose();
});

test('低空地表 · 岩块跟随新旧网格高度，气候、画质和小幅移动仅更新着色器', () => {
    const { cover, spin, up, surface, regions, scale, update, climate, season } = fixture(meadow);
    surface(0, 0, 1.2);
    regions.previous = { height: () => 80 };
    regions.fraction = 0.375;
    update(450);
    const mesh = spin.getObjectByName('surface-talus');
    const { priorWeight, rangeFactor, sunColor } = mesh.material.uniforms;
    const { rootOffset, priorHeight } = mesh.geometry.attributes;
    assert.equal(priorWeight.value, 0.625);
    const version = rootOffset.data.version;
    assert.ok(mesh.geometry.instanceCount > 0);
    for (let i = 0; i < mesh.geometry.instanceCount; ++i) {
        const pos = new Vector3().fromBufferAttribute(rootOffset, i).add(mesh.position);
        const height = (pos.length() - 1) / scale;
        pos.normalize();
        assert.ok(Math.abs(height - regions.current.height(...pos)) < 0.001);
        assert.ok(Math.abs(height + priorHeight.getX(i) / scale - 80) < 0.001);
    }
    regions.previous = null;
    climate.snow = 0.8;
    season.z = 0.55;
    const oldRange = rangeFactor.value;
    up.set(-1, 0, 53 * scale).normalize();
    update(180, true, 0, 0);
    assert.equal(priorWeight.value, 0);
    assert.equal(sunColor.value.x, 0);
    assert.ok(rangeFactor.value < oldRange);
    assert.equal(rootOffset.data.version, version);
    assert.equal(cover.diagnostics().contactDraws, 0);
    assert.equal(cover.diagnostics().talusBuilds, 1);
    assert.equal(mesh.material.uniforms.season.value.x, 0.8);
    update(850);
    assert.equal(cover.diagnostics().visible, false);
    cover.dispose();
});

test('球固草丛与砾石 · 时间、雪盖和亚米移动无需重建，重新到访同址复现，预算受限', () => {
    const { cover, up, scale, spin, uniform, season, climate, surface, update, view } = fixture();
    surface();
    update();
    const stats = cover.diagnostics();
    assert.ok(stats.grass > 100 && stats.stones > 0 && stats.builds === 1);
    assert.ok(stats.cpuBytes < 512 * 1024 && stats.gpuBytes < 512 * 1024);
    const grass = spin.getObjectByName('surface-grass');
    const roots = grass.geometry.attributes.rootOffset.data;
    const before = roots.array.slice(),
        version = roots.version;
    view.value = 1;
    update();
    assert.deepEqual(grass.material.uniforms.season.value.toArray(), [0.9, 0, 0.02]);
    assert.equal(cover.diagnostics().grass, 0);
    view.value = 0;
    update();
    assert.deepEqual(stats, cover.diagnostics());
    climate.snow = 1;
    season.z = 0.5;
    up.set(-1, 0, -0.75 * scale).normalize();
    uniform.value = 0;
    update(2);
    assert.equal(cover.diagnostics().grass, 0);
    assert.equal(grass.material.uniforms.atlasDayNight, uniform);
    assert.equal(roots.version, version);
    climate.snow = 0;
    season.z = 0;
    up.set(-1, 0, 0);
    update();
    assert.deepEqual(stats, cover.diagnostics());
    update(20);
    assert.equal(cover.diagnostics().visible, false);
    update();
    assert.deepEqual(roots.array, before);
    assert.equal(cover.diagnostics().builds, 2);
    update(1.7, false);
    assert.equal(cover.diagnostics().visible, false);
    cover.dispose();
    cover.dispose();
    assert.equal(spin.children.length, 0);
    assert.equal(cover.diagnostics().gpuBytes, 0);
});

test('球固草丛与砾石 · 缺少精细地形、湖海、河道、陡坡和跨层过渡不生成实例', () => {
    const { cover, surface, regions, update } = fixture();
    update();
    assert.equal(cover.diagnostics().visible, false);
    for (const scenario of [[255], [37], [0, 1], [0, 0, 5]]) {
        surface(...scenario);
        update();
        assert.equal(cover.diagnostics().visible, false);
    }
    surface();
    regions.previous = {};
    regions.fraction = 0.5;
    update();
    assert.equal(cover.diagnostics().visible, false);
    regions.previous = null;
    update();
    assert.ok(cover.diagnostics().visible);
    cover.dispose();
});

test('草石光照 · 坡面软影与实例共用缓冲，昼夜和山影只更新光照', () => {
    const { cover, spin, uniform, surface, update, regions, scale } = fixture();
    surface(0, 0, 0.2);
    update();
    const grass = spin.getObjectByName('surface-grass');
    const { coverSun, sunColor, skyFill } = grass.material.uniforms;
    const sky = skyFill.value.clone();
    assert.equal(coverSun.value.z, 1);
    assert.equal(sunColor.value.x, 1);
    const memory = new Set();
    for (const part of spin.children) {
        const { geometry } = part;
        memory.add(geometry.index.array);
        for (const attribute of Object.values(geometry.attributes)) memory.add(attribute.array);
    }
    const bytes = [...memory].reduce((sum, array) => sum + array.byteLength, 0);
    assert.equal(cover.diagnostics().gpuBytes, bytes);
    assert.ok(bytes < 402200);
    for (const name of ['surface-grass', 'surface-gravel']) {
        const item = spin.getObjectByName(name);
        const decal = spin.getObjectByName(name + '-contact');
        assert.equal(decal.visible, true);
        assert.equal(decal.material.depthWrite, false);
        assert.equal(decal.material.depthTest, true);
        assert.equal(decal.geometry.instanceCount, item.geometry.instanceCount);
        const attrs = item.geometry.attributes;
        for (const attr of ['rootOffset', 'reachMetres', 'tintSize', 'slopeRotation']) {
            assert.equal(decal.geometry.attributes[attr], attrs[attr]);
        }
        const cellMetres = (2 * Math.PI * regions.current.spec.stepX) / (1024 * scale);
        const slope = attrs.slopeRotation;
        assert.ok(Math.abs(slope.getX(0) / 2 - 0.2 / cellMetres) < 0.005);
        assert.ok(Math.abs(slope.getY(0)) < 0.005);
    }
    update(1.7, true, 0);
    assert.equal(sunColor.value.x, 0);
    assert.deepEqual(skyFill.value, sky);
    spin.rotation.y = Math.acos(0.11);
    update();
    assert.ok(Math.abs(coverSun.value.z - 0.11) < 1e-6);
    assert.ok(sunColor.value.x > sunColor.value.y && sunColor.value.y > sunColor.value.z);
    spin.rotation.y = Math.PI;
    update();
    assert.equal(sunColor.value.x, 0);
    assert.ok(skyFill.value.length() < sky.length() * 0.05);
    uniform.value = 0;
    update();
    assert.ok(coverSun.value.z > 0 && sunColor.value.x > 0);
    assert.equal(cover.diagnostics().builds, 1);
    cover.dispose();
});

test('草石 LOD · 换档不重传，跨越三米重心后近场同一点保留相同根、颜色和淡出半径', () => {
    const { cover, spin, up, surface, scale, update } = fixture();
    surface();
    update();
    const mesh = spin.getObjectByName('surface-grass');
    const attrs = mesh.geometry.attributes;
    const version = attrs.rootOffset.data.version;
    const range = mesh.material.uniforms.rangeFactor;
    const defaults = range.value;
    const count = mesh.geometry.drawRange.count;
    update(1.7, true, 1, 0);
    assert.equal(cover.diagnostics().contactDraws, 0);
    assert.ok(range.value < defaults && mesh.geometry.drawRange.count < count);
    update(1.7, true, 1, 2);
    assert.equal(cover.diagnostics().contactDraws, 2);
    assert.ok(range.value > defaults && mesh.geometry.drawRange.count > count);
    assert.equal(attrs.rootOffset.data.version, version);
    assert.ok(mesh.geometry.instanceCount < 5500);
    function nearby() {
        const roots = [];
        for (let i = 0; i < mesh.geometry.instanceCount; ++i) {
            const root = new Vector3().fromBufferAttribute(attrs.rootOffset, i).add(mesh.position).divideScalar(scale);
            if (Math.hypot(root.y, root.z) > 4) continue;
            roots.push([root.x, root.y, root.z, attrs.tintSize.getX(i), attrs.reachMetres.getX(i)]);
        }
        return roots;
    }
    const previous = nearby();
    assert.ok(previous.length > 50);
    up.set(-1, 0, 3.2 * scale).normalize();
    update(1.7, true, 1, 2);
    const current = nearby();
    assert.equal(current.length, previous.length);
    for (let i = 0; i < current.length; ++i)
        for (let j = 0; j < 5; ++j) assert.ok(Math.abs(current[i][j] - previous[i][j]) < 0.00001);
    assert.equal(cover.diagnostics().builds, 2);
    cover.dispose();
});

test('V12 林下落叶、蕨丛与岸边芦苇共用草丛缓冲，水域与路面保留净空', () => {
    const forest = {
        available: true,
        sample(x, y, z, out = {}) {
            return Object.assign(out, { id: 13, arid: 0, forest: 0.9, vegetation: 0.9, tundra: 0 });
        }
    };
    const { cover, regions, surface, update, spin } = fixture(forest);
    surface();
    update();
    const dry = cover.diagnostics();
    assert.ok(dry.litter > 0 && dry.ferns > 0);
    assert.equal(dry.reeds, 0);
    const mesh = spin.getObjectByName('surface-grass');
    const n = spin.children.length;
    const layer = regions.current.map.image;
    for (let y = 0; y < layer.height; y++) layer.data[4 * (y * layer.width + (layer.width >> 1))] = 255;
    cover.reset();
    update();
    const bank = cover.diagnostics();
    assert.ok(bank.reeds > 0);
    assert.equal(bank.cpuBytes, dry.cpuBytes);
    assert.equal(spin.children.length, n);
    for (const layer of [mesh, spin.getObjectByName('surface-sward')]) {
        const roots = layer.geometry.attributes.rootOffset;
        assert.ok(layer.geometry.instanceCount > 0);
        for (let i = 0; i < layer.geometry.instanceCount; i++) {
            const pos = new Vector3().fromBufferAttribute(roots, i).add(layer.position).normalize();
            assert.ok(Math.abs(pos.z * 6371000) >= regions.current.relief.dxMeters);
        }
    }
    cover.dispose();
    const cleared = fixture(forest, () => true);
    cleared.surface();
    cleared.update();
    assert.equal(cleared.cover.diagnostics().grass, 0);
    cleared.cover.dispose();
});
