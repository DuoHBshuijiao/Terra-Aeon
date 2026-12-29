'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');
const output = buildSync({
    stdin: {
        contents: `export {createForest} from '../src/globe/globe-forest.js';
        export {forestPatch} from '../src/globe/globe-biome-material.js';
        export {createHabitat} from '../src/globe/globe-habitat.js';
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
const { createForest, createHabitat, Group, Vector3, regionSurface, travelSpec } = mod.exports;

function fixture() {
    const terrain = { width: 1024, height: 512, radiusKm: 6371, seed: 907 };
    const scale = 1 / (1000 * terrain.radiusKm);
    const up = new Vector3(-1, 0, 0),
        spin = new Group();
    const season = new Vector3(0, 1, 0),
        climate = { snow: 0, vegetation: 0.42, wetness: 0 };
    const uniform = {
        atlasDayNight: { value: 1 },
        atlasStarPosition: { value: up },
        atlasSeasonView: { value: 0 },
        atlasSeason: { value: season }
    };
    const celestial = {
        spin,
        terrainUniforms: uniform,
        climateStats: () => ({ sample: climate, annualSurface: { snow: 0.43, vegetation: 0, wetness: -0.02 } })
    };
    const ecology = new Uint8Array(2 * terrain.width * terrain.height);
    const habitat = createHabitat({ ...terrain, ecology });
    const forest = createForest({ celestial, terrain, habitat });
    const regions = { fraction: 1 };
    function biome(id) {
        for (let k = 0; k < ecology.length; k += 2) {
            ecology[k] = id;
            ecology[k + 1] = 255;
        }
        forest.reset();
    }
    function surface(metres = 40, water = 0, channel = 0, slope = 0) {
        const spec = travelSpec(terrain, up, metres * scale);
        const n = spec.width * spec.rows;
        const field = {
            elevation: Float32Array.from({ length: n }, (_, i) => 116 + slope * (i % spec.width)),
            water: new Uint8Array(n).fill(water),
            channels: new Uint8Array(4 * n).fill(channel)
        };
        const outer = spec.surround ? regionSurface(terrain, spec.surround, field, () => 116) : null;
        const surround = outer && {
            spec: outer.spec,
            relief: outer.relief,
            height: outer.height,
            pixels: outer.map.image.data,
            peak: outer.peak
        };
        regions.current = regionSurface(terrain, spec, field, outer?.height || (() => 116), null, surround);
        forest.reset();
    }
    const update = (metres = 40, quality = 1, sunVisibility = 1, enabled = true) =>
        forest.update(up, metres, regions, scale, enabled, sunVisibility, quality);
    return { spin, up, scale, season, climate, uniform, forest, regions, surface, biome, update };
}

test('球面森林 · 同一位置共享近树与中景树根，跨日期变更线移动时树木锚定在地表', () => {
    const { spin, up, scale, forest, surface, biome, update } = fixture();
    surface();
    biome(2);
    update();
    const before = forest.diagnostics();
    assert.ok(before.pine > 100 && before.crown === 0 && before.trees > 1000 && before.groups > 1000);
    const pine = spin.getObjectByName('forest-pine');
    const cards = spin.getObjectByName('forest-card');
    const roots = pine.geometry.attributes.rootSize.data;
    const initial = roots.array.slice(0, roots.stride * pine.geometry.instanceCount);
    const grove = spin.getObjectByName('forest-group').geometry.attributes.rootSize.data;
    const version = grove.version;
    function points(mesh) {
        const data = mesh.geometry.attributes.rootSize.data;
        const result = new Set();
        for (let i = 0; i < mesh.geometry.instanceCount; i++) {
            const p = new Vector3().fromArray(data.array, i * data.stride).add(mesh.position);
            assert.ok(Math.abs((p.length() - 1) / scale - 116) < 0.001);
            result.add(
                p
                    .toArray()
                    .map((v) => Math.round((v / scale) * 100))
                    .join(',')
            );
        }
        return result;
    }
    const trees = points(pine),
        all = points(cards);
    for (const tree of trees) assert.ok(all.has(tree));
    up.set(-1, 0, -15 * scale).normalize();
    update();
    const shifted = points(pine);
    assert.ok([...trees].filter((t) => shifted.has(t)).length > 0.75 * trees.size);
    up.set(-1, 0, 0);
    update();
    assert.deepEqual(roots.array.subarray(0, roots.stride * pine.geometry.instanceCount), initial);
    assert.equal(grove.version, version);
    forest.dispose();
});

test('森林 · 气候、日照、质量切换只改光色和可视距离，开销事前计入预算、释放时归零', () => {
    const { spin, up, scale, forest, surface, biome, update, uniform, season, climate } = fixture();
    const { cpuBytes, gpuBytes } = forest.diagnostics();
    // V21 adds 10,624 horizon slots, a wider grove ring and stepped crowns.
    // Bound both copies of the fixed pack, including the sorting scratch.
    for (const bytes of [cpuBytes, gpuBytes]) assert.ok(bytes > 0 && bytes < 3.75 * 1024 * 1024);
    surface();
    biome(4);
    update();
    const stats = forest.diagnostics();
    assert.equal(stats.gpuBytes, gpuBytes);
    assert.equal(stats.cpuBytes, cpuBytes);
    assert.ok(stats.crown > 100 && stats.pine === 0 && stats.contactDraws === 2);
    const mesh = spin.getObjectByName('forest-crown');
    const uniforms = mesh.material.uniforms;
    const data = mesh.geometry.attributes.rootSize.data;
    const version = data.version;
    climate.snow = 0.87;
    climate.vegetation = -0.29;
    season.z = 0.5;
    up.set(-1, 0, 0.42 * scale).normalize();
    update(40, 0, 0.3);
    assert.deepEqual(uniforms.season.value.toArray(), [0.87, -0.29, 0]);
    assert.equal(uniforms.direct.value.x, 0.3);
    assert.equal(forest.diagnostics().contactDraws, 0);
    update(480, 2);
    assert.equal(mesh.visible, false);
    assert.ok(forest.diagnostics().groups > 0);
    assert.equal(forest.diagnostics().trees, 0);
    uniform.atlasSeasonView.value = 1;
    update();
    assert.deepEqual(uniforms.season.value.toArray(), [0.43, 0, -0.02]);
    assert.equal(data.version, version);
    assert.equal(forest.diagnostics().builds, 1);
    uniform.atlasSeasonView.value = 2;
    update();
    assert.equal(forest.diagnostics().visible, false);
    uniform.atlasSeasonView.value = 0;
    update(1100);
    assert.deepEqual(uniforms.season.value.toArray(), [0.87, -0.29, 0]);
    assert.ok(forest.diagnostics().stands > 1000);
    assert.equal(forest.diagnostics().groups, 0);
    update(3100);
    assert.equal(forest.diagnostics().visible, false);
    update(45, 1, 1, false);
    assert.equal(forest.diagnostics().visible, false);
    forest.dispose();
    forest.dispose();
    assert.equal(spin.children.length, 0);
    assert.equal(forest.diagnostics().cpuBytes + forest.diagnostics().gpuBytes, 0);
});

test('森林 · 区域高程过渡沿用地形混合比例，树干和投影共用根坐标', () => {
    const { spin, scale, forest, surface, biome, update, regions } = fixture();
    surface();
    biome(4);
    regions.previous = { height: () => 91 };
    regions.fraction = 0.25;
    update();
    const tree = spin.getObjectByName('forest-crown');
    const contact = spin.getObjectByName('forest-crown-contact');
    const { rootSize, priorHeight } = tree.geometry.attributes;
    const { priorWeight } = tree.material.uniforms;
    assert.equal(tree.geometry.instanceCount, contact.geometry.instanceCount);
    assert.equal(rootSize.data, contact.geometry.attributes.rootSize.data);
    assert.equal(contact.material.uniforms.priorWeight, priorWeight);
    assert.ok(Math.abs(priorHeight.getX(0) / scale + 25) < 0.001);
    assert.equal(priorWeight.value, 0.75);
    regions.fraction = 0.9;
    update();
    assert.ok(Math.abs(priorWeight.value - 0.1) < 1e-9);
    regions.previous = null;
    update();
    assert.equal(priorWeight.value, 0);
    assert.equal(forest.diagnostics().builds, 1);
    forest.dispose();
});

test('林冠遮蔽 · 近树和中树共用实际树高，移动与日照不会误触重传', () => {
    const { spin, scale, up, forest, surface, biome, update, uniform } = fixture();
    surface();
    biome(13);
    update();
    const near = spin.getObjectByName('forest-pine');
    const card = spin.getObjectByName('forest-card');
    const { crownField, north, east } = card.material.uniforms;
    const { data, width, height } = crownField.value.image;
    assert.equal(near.material.uniforms.crownField.value, crownField.value);
    assert.equal(data.byteLength, 128 * 128);
    const roots = card.geometry.attributes.rootSize;
    const p = new Vector3();
    const expected = new Uint8Array(width * height);
    for (let i = 0; i < card.geometry.instanceCount; ++i) {
        p.fromBufferAttribute(roots, i);
        const x = Math.floor(width / 2 + p.dot(east.value) / (5 * scale));
        const y = Math.floor(height / 2 + p.dot(north.value) / (5 * scale));
        const cell = x + y * width;
        expected[cell] = Math.max(expected[cell], Math.min(255, Math.round((255 * roots.getW(i)) / 40)));
    }
    assert.deepEqual(data, expected);
    const uploaded = crownField.value.version;
    uniform.atlasStarPosition.value = new Vector3(-0.4, 0, 0.9);
    up.set(-1, 0, -16 * scale).normalize();
    update();
    assert.equal(crownField.value.version, uploaded);
    assert.ok(near.material.uniforms.crownOffset.value.equals(near.position.clone().sub(card.position)));
    assert.ok(card.material.uniforms.crownOffset.value.lengthSq() === 0);
    up.set(-1, 0, -56 * scale).normalize();
    update();
    assert.equal(crownField.value.version, uploaded + 1);
    assert.equal(near.material.uniforms.crownOffset.value.lengthSq(), 0);
    forest.dispose();
});

test('飞越换窗 · 近树、中树、林团、远林错峰发布，旧批次不重复混合高程', () => {
    const { spin, forest, surface, biome, update, regions } = fixture();
    surface();
    biome(13);
    update();
    const meshes = ['pine', 'card', 'group', 'canopy'].map((name) => spin.getObjectByName('forest-' + name));
    const versions = () => meshes.map((mesh) => mesh.geometry.attributes.rootSize.data.version);
    const weights = () => meshes.map((mesh) => mesh.material.uniforms.priorWeight.value);
    regions.previous = regions.current;
    regions.current = { ...regions.previous, key: 'new-grid' };
    const ready = [0, 4, 9, 15];
    for (let frame = 0; frame < 16; frame++) {
        regions.fraction = frame / 16;
        update();
        assert.deepEqual(
            versions(),
            ready.map((start) => (frame >= start ? 2 : 1))
        );
        assert.deepEqual(
            weights(),
            ready.map((start) => (frame >= start ? 1 - regions.fraction : 0))
        );
    }
    forest.dispose();
});

test('森林预取 · 连续平移进入保护带后错峰刷新，跳转时替换未完成的数据', () => {
    const { spin, forest, up, surface, scale, biome, update } = fixture();
    surface();
    biome(13);
    update();
    const card = spin.getObjectByName('forest-card');
    const group = spin.getObjectByName('forest-group');
    const versions = () => [card, group].map((m) => m.geometry.attributes.rootSize.data.version);
    function move(distance) {
        up.set(-1, 0, -distance * scale).normalize();
        update();
    }
    for (let metres = 35; metres <= 38; ++metres) move(metres);
    assert.deepEqual(versions(), [1, 1]);
    move(39);
    assert.deepEqual(versions(), [2, 1]);
    for (let metres = 75; metres <= 79; ++metres) move(metres);
    assert.deepEqual(versions(), [3, 1]);
    move(80);
    move(150);
    assert.deepEqual(versions(), [4, 2]);
    const n = group.geometry.instanceCount;
    const data = group.geometry.attributes.rootSize.data;
    const roots = data.array.slice(0, data.stride * n);
    forest.reset();
    update();
    assert.equal(group.geometry.instanceCount, n);
    assert.deepEqual(data.array.subarray(0, data.stride * n), roots);
    forest.dispose();
});

test('森林 · 内圈和外圈树根共用区域重建高程，独立于坡度格网', () => {
    const { spin, forest, surface, biome, update, regions, scale } = fixture();
    surface();
    biome(2);
    const height = (x, y, z) => 116 + 3 * Math.cos(y / scale / 13) + 2 * Math.sin(z / scale / 9);
    regions.current.height = height;
    update();
    for (const name of ['pine', 'card', 'group']) {
        const mesh = spin.getObjectByName('forest-' + name);
        const roots = mesh.geometry.attributes.rootSize;
        const p = new Vector3();
        assert.ok(mesh.geometry.instanceCount > 0);
        for (let i = 0; i < mesh.geometry.instanceCount; i += 7) {
            p.fromBufferAttribute(roots, i).add(mesh.position);
            const metres = (p.length() - 1) / scale;
            p.normalize();
            assert.ok(Math.abs(metres - height(p.x, p.y, p.z)) < 0.001);
        }
    }
    forest.dispose();
});

test('森林 · 中景树干止于树冠内部，针叶侧面保留宽阔的下层枝叶', () => {
    const { spin, forest } = fixture();
    const card = spin.getObjectByName('forest-card');
    const { position, part } = card.geometry.attributes;
    let base = Infinity,
        tip = -Infinity,
        radius = 0;
    for (let i = 0; i < position.count; ++i) {
        if (part.getZ(i) >= 0) continue;
        base = Math.min(base, position.getZ(i));
        tip = Math.max(tip, position.getZ(i));
        radius = Math.max(radius, Math.hypot(position.getX(i), position.getY(i)));
    }
    assert.ok(base < 0 && tip > 0.35 && tip < 0.5);
    assert.ok(radius > 0 && radius < 0.02);
    const sections = new Map();
    for (let i = 0; i < part.count; ++i) {
        const z = position.getZ(i);
        if (part.getZ(i) === 0) sections.set(z, Math.max(sections.get(z) || 0, part.getX(i)));
        // A sampling gap used to collapse the whole sixth whorl to a
        // single voxel, leaving an isolated bulb at the top of every fir.
        if (z > 0.5 && z <= 0.71) assert.ok(part.getX(i) > 0.24);
    }
    assert.equal(sections.size, 18);
    assert.ok([...sections].some(([z, r]) => z < 0.2 && r >= 0.95));
    assert.ok([...sections].some(([z, r]) => z > 0.5 && r > 0.5 && r < 0.8));
    assert.equal(sections.get(1), 0);
    const shadow = spin.getObjectByName('forest-card-contact').material;
    assert.ok(shadow.polygonOffset && shadow.polygonOffsetUnits < 0 && !shadow.depthWrite);
    const { data, width } = card.material.uniforms.forestAtlas.value.image;
    const size = width / 4;
    for (const variant of [0, 1]) {
        let widest = 0;
        for (let y = size + 20; y < size + 64; ++y) {
            let leaves = 0;
            for (let x = variant * size; x < (variant + 1) * size; ++x) {
                if (data[y * width + x] > 0) ++leaves;
            }
            widest = Math.max(widest, leaves);
        }
        assert.ok(widest > size * 0.58);
    }
    forest.dispose();
});

test('树冠纹理 · 四类叶簇与两类远林保持各自的纹理，缩小时亮度和法线回归中性', () => {
    const { forest, spin } = fixture();
    const map = spin.getObjectByName('forest-pine').material.uniforms.crownRelief.value;
    for (const name of ['crown', 'rainforest', 'umbrella', 'card', 'group', 'canopy', 'skyline']) {
        assert.equal(spin.getObjectByName('forest-' + name).material.uniforms.crownRelief.value, map);
    }
    assert.ok(map.isDataArrayTexture && map.generateMipmaps);
    const { data, width, height, depth } = map.image;
    assert.equal(depth, 6);
    assert.equal(data.byteLength, width * height * depth * 4);
    const patterns = [];
    for (let layer = 0; layer < depth; layer++) {
        const n = width * height;
        const sample = data.subarray(4 * layer * n, 4 * (layer + 1) * n);
        for (const other of patterns) assert.notDeepEqual(other, sample);
        patterns.push(sample);
        for (let c = 0; c < 4; c++) {
            let sum = 0;
            let contrast = 0;
            for (let i = c; i < sample.length; i += 4) {
                sum += sample[i];
                contrast += Math.abs(sample[i] - 127.5);
            }
            assert.ok(Math.abs(sum / n - 127.5) < 1);
            assert.ok(contrast / n > 15);
        }
    }
    let disposed = 0;
    map.addEventListener('dispose', () => disposed++);
    forest.dispose();
    forest.dispose();
    assert.equal(disposed, 1);
});

test('立体外冠 · 松杉侧枝贯穿八轮枝层，伞树叶团展开，底面封闭，枝梢与主干共根', () => {
    const { spin, forest, surface, biome, update } = fixture();
    surface();
    for (const [kind, climate] of [['pine', 13], ['umbrella', 9]]) {
        biome(climate);
        update(15);
        const core = spin.getObjectByName('forest-' + kind);
        const outer = spin.getObjectByName('forest-' + kind + '-branches');
        assert.ok(outer.visible && outer.geometry.instanceCount > 0);
        assert.equal(outer.geometry.instanceCount, core.geometry.instanceCount);
        const { position, part, rootSize } = outer.geometry.attributes;
        assert.equal(rootSize.data, core.geometry.attributes.rootSize.data);
        const tiers = new Set();
        const sectors = new Set();
        const light = [[], []];
        for (let i = 0; i < position.count; i++) {
            if (part.getZ(i) < 0) continue;
            const x = position.getX(i);
            const y = position.getY(i);
            const z = position.getZ(i);
            const r = Math.hypot(x, y);
            if (r > 0.14) tiers.add(Math.floor(z * 10));
            if (r > 0.45) sectors.add(Math.floor((Math.atan2(y, x) + Math.PI) * 6 / Math.PI) % 12);
            if (kind === 'umbrella') assert.ok(z > 0.48);
            light[Number(z > 0.8)].push(part.getZ(i));
        }
        const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;
        assert.ok(mean(light[1]) > mean(light[0]) + 0.1);
        assert.ok(tiers.size >= (kind === 'pine' ? 8 : 4));
        assert.equal(sectors.size, 12);
        const edges = new Set();
        const index = outer.geometry.index.array;
        const p = (i) => new Vector3().fromBufferAttribute(position, i);
        for (let i = 0; i < index.length; i += 3) {
            if (part.getZ(index[i]) < 0) continue;
            const a = p(index[i]);
            const area = p(index[i + 1]).sub(a).cross(p(index[i + 2]).sub(a));
            assert.ok(area.lengthSq() > 1e-12);
            for (let j = 0; j < 3; j++) {
                const edge = index[i + j] + ':' + index[i + ((j + 1) % 3)];
                assert.ok(!edges.has(edge));
                edges.add(edge);
            }
        }
        for (const edge of edges) assert.ok(edges.has(edge.split(':').reverse().join(':')));
    }
    forest.dispose();
});

test('森林 · 中景树冠和远景林团是独立封闭曲面，三角形沿共享边反向绕行', () => {
    const { spin, forest } = fixture();
    for (const [kind, expected, budget] of [
        ['card', 1, 264],
        ['group', 6, 420],
        ['canopy', 36, 864],
        ['skyline', 16, 192]
    ]) {
        const geometry = spin.getObjectByName('forest-' + kind).geometry;
        const { part } = geometry.attributes;
        const indices = geometry.index.array;
        const crowns = new Set();
        const edges = new Set();
        assert.equal(indices.length / 3, budget);
        for (let i = 0; i < indices.length; i += 3) {
            const id = part.getZ(indices[i]);
            if (id < 0) continue;
            crowns.add(id);
            for (let j = 0; j < 3; ++j) {
                const a = indices[i + j],
                    b = indices[i + ((j + 1) % 3)];
                assert.equal(part.getZ(a), id);
                assert.notEqual(a, b);
                const key = a + ':' + b;
                assert.ok(!edges.has(key));
                edges.add(key);
            }
        }
        assert.equal(crowns.size, expected);
        for (const key of edges) assert.ok(edges.has(key.split(':').reverse().join(':')));
    }
    forest.dispose();
});

test('森林 · 依群系改变树形与密度，避开水面、细河道和陡坡', () => {
    const { spin, forest, surface, biome, update } = fixture();
    surface(750);
    biome(11);
    update();
    const dense = forest.diagnostics().trees;
    const data = spin.getObjectByName('forest-card').geometry.attributes.species;
    assert.ok(dense > 1000);
    assert.equal(data.getW(0), 2);
    biome(9);
    update();
    assert.ok(forest.diagnostics().trees > 0 && forest.diagnostics().trees < 0.4 * dense);
    assert.equal(data.getW(0), 3);
    for (const id of [0, 1, 3, 7, 12, 255]) {
        biome(id);
        update();
        assert.equal(forest.diagnostics().visible, false);
    }
    biome(4);
    for (const pattern of [[255], [80], [0, 1], [0, 0, 100]]) {
        surface(750, ...pattern);
        update();
        assert.equal(forest.diagnostics().visible, false);
    }
    forest.dispose();
});

test('V18 河口 · 港区测绘权重不排斥陆地，细河、海面与零高度不长树', () => {
    const { forest, regions, surface, biome, update, spin } = fixture();
    surface(750);
    biome(11);
    const s = regions.current;
    const { width, height } = s.channels.image;
    const bands = new Uint8Array(width * height * 4);
    for (let k = 2; k < bands.length; k += 4) bands[k] = 255;
    s.channels.image = { width, height, data: bands };
    update();
    const dry = forest.diagnostics();
    assert.ok(dry.trees > 1000 && dry.groups > 100 && dry.stands > 100);
    // A surveyed bay occupies one half of an otherwise dry region.
    for (let j = 0; j < height; j++) {
        for (let i = 0; i < width / 2; i++) bands[4 * (j * width + i) + 1] = 255;
    }
    forest.reset();
    update();
    assert.ok(forest.diagnostics().trees > 0 && forest.diagnostics().trees < dry.trees);
    const mesh = spin.getObjectByName('forest-group');
    const point = new Vector3();
    for (let i = 0; i < mesh.geometry.instanceCount; i++) {
        point.fromBufferAttribute(mesh.geometry.attributes.rootSize, i).add(mesh.position).normalize();
        const [u] = s.uv(...point);
        assert.ok((u - 0.5) * s.spec.width * s.relief.dxMeters > 14.9);
    }
    for (const lane of [0, 1]) {
        bands.fill(0);
        for (let k = lane; k < bands.length; k += 4) bands[k] = 255;
        forest.reset();
        update();
        assert.equal(forest.diagnostics().trees, 0);
    }
    bands.fill(0);
    s.height = () => 0;
    forest.reset();
    update();
    assert.equal(forest.diagnostics().visible, false);
    forest.dispose();
});

test('V19 红树林 · 湿热海岸有支柱根，近中景锚点一致，避让水道、道路和冷凉湖岸', () => {
    const terrain = { width: 1024, height: 512, radiusKm: 6371, seed: 907, ecology: new Uint8Array(1024 * 512 * 2) };
    const spin = new Group();
    const up = new Vector3(-1, 0, 0);
    const radius = terrain.radiusKm * 1000;
    const spec = travelSpec(terrain, up, 32 / radius);
    const { width, rows } = spec;
    const n = width * rows;
    const celestial = { spin, terrainUniforms: {} };
    const cleared = (x, y, pad) => Math.abs(((y - 256) * Math.PI * radius) / terrain.height) < 10 + pad;
    // A coarse cell at the mouth may describe sea even on the fine dry bank.
    const forest = createForest({ celestial, terrain, habitat: createHabitat(terrain), cleared });
    const update = (type, level = 0, river = 0) => {
        terrain.ecology.fill(255);
        for (let i = 0; i < terrain.ecology.length; i += 2) terrain.ecology[i] = type;
        const water = new Uint8Array(n);
        const elevation = new Float32Array(n);
        for (let i = 0; i < n; i++) {
            const wet = i % width < (width - 1) / 2;
            water[i] = wet ? 255 : 0;
            elevation[i] = level + (wet ? 0 : 0.45);
        }
        const channels = new Uint8Array(n * 4).fill(river);
        const grid = regionSurface(
            terrain,
            spec,
            { water, elevation, channels },
            () => level,
            () => false
        );
        terrain.ecology.fill(255);
        forest.reset();
        forest.update(up, 32, { current: grid, fraction: 1 }, 1 / radius, true);
        grid.map.dispose();
        grid.channels.dispose();
        return forest.diagnostics().mangrove;
    };
    assert.ok(update(11) > 40);
    const near = spin.getObjectByName('forest-mangrove');
    const mid = spin.getObjectByName('forest-card');
    const { part, position, rootSize, terrainData } = near.geometry.attributes;
    let feet = 0;
    for (let i = 0; i < part.count; i++) {
        if (part.getZ(i) < 0 && position.getZ(i) < 0 && Math.hypot(position.getX(i), position.getY(i)) > 0.1) feet++;
    }
    assert.ok(feet >= 32);
    assert.equal(near.geometry.instanceCount, mid.geometry.instanceCount);
    const length = near.geometry.instanceCount * rootSize.data.stride;
    const initial = rootSize.data.array.slice(0, length);
    assert.deepEqual(initial, mid.geometry.attributes.rootSize.data.array.subarray(0, length));
    for (let i = 0; i < near.geometry.instanceCount; i++) {
        const p = new Vector3().fromBufferAttribute(rootSize, i).add(near.position);
        assert.ok(Math.abs(p.y) * radius >= 10);
        assert.ok(p.z * radius > 0 && p.z * radius < 46);
        assert.ok(rootSize.getW(i) < 8 && terrainData.getY(i) > 1);
    }
    assert.equal(update(11, 0, 1), 0);
    assert.equal(update(11, 12), 0);
    assert.equal(update(2), 0);
    update(11);
    assert.deepEqual(initial, rootSize.data.array.subarray(0, length));
    forest.dispose();
    assert.equal(spin.children.length, 0);
});

test('森林 · 四个群系的近树与工坊方块共用表面，树冠投影保留俯视和侧视轮廓', async () => {
    const { spin, forest, surface, biome, update } = fixture();
    const THREE = await import('three');
    const { makeAsset } = require('../scripts/globe-asset-kit.cjs');
    const recipes = require('../scripts/globe-asset-recipes.json');
    surface();
    const cases = [
        [13, 'pine', '云杉'],
        [4, 'crown', '温带栎树'],
        [11, 'rainforest', '雨林阔叶树'],
        [9, 'umbrella', '稀树草原伞冠树']
    ];
    for (const [id, [climate, name, asset]] of cases.entries()) {
        biome(climate);
        update(15);
        const mesh = spin.getObjectByName('forest-' + name);
        const { position, part, species } = mesh.geometry.attributes;
        assert.ok(mesh.visible && mesh.geometry.instanceCount > 0);
        assert.equal(species.getW(0), id);
        const recipe = recipes.find((r) => r.name === asset);
        const source = makeAsset(THREE, recipe, 111 + id);
        assert.deepEqual(mesh.geometry.index.array, source.index.array);
        assert.equal(forest.diagnostics().blockTriangles, (mesh.geometry.instanceCount * source.index.count) / 3);
        const p = source.attributes.position;
        let wood = 0,
            top = 0;
        for (let i = 0; i < position.count; i++) {
            assert.ok(Math.abs(position.getX(i) - p.getX(i) / recipe.width) < 1e-6);
            assert.ok(Math.abs(position.getY(i) + p.getZ(i) / recipe.width) < 1e-6);
            const z = p.getY(i) === 0 ? -0.065 : p.getY(i) / recipe.height;
            assert.ok(Math.abs(position.getZ(i) - z) < 1e-6);
            assert.equal(Math.abs(part.getX(i)) + Math.abs(part.getY(i)) + Math.abs(part.getW(i)), 1);
            if (part.getZ(i) < 0) wood++;
            else if (part.getW(i) === 1) top++;
        }
        assert.ok(wood && top);
        const card = spin.getObjectByName('forest-card');
        const { data, width, height } = card.material.uniforms.forestAtlas.value.image;
        const tile = width / 4;
        assert.equal(height, tile * 2);
        assert.equal(data.byteLength, width * height);
        for (let row = 0; row < 2; row++) {
            let ink = 0;
            for (let y = 0; y < tile; y++)
                for (let x = 0; x < tile; x++) {
                    const offset = (tile * row + y) * width + tile * id + x;
                    if (data[offset]) {
                        ink++;
                        assert.ok(x >= 3 && x < tile - 3 && y >= 3 && y < tile - 3);
                    }
                }
            assert.ok(ink > tile * tile * 0.12);
        }
        source.dispose();
    }
    forest.dispose();
});

test('森林 · 林窗在格边和换日线连续，起伏与时间、镜头无关', () => {
    const { forestPatch } = mod.exports;
    const x = -6371000;
    let min = 1,
        max = 0;
    for (let y = -1400; y <= 1400; y += 7) {
        const g = forestPatch(x, y, 0);
        assert.ok(g >= 0 && g <= 1);
        min = Math.min(min, g);
        max = Math.max(max, g);
        assert.ok(Math.abs(forestPatch(x, y, -0.001) - forestPatch(x, y, 0.001)) < 1e-6);
        assert.ok(Math.abs(forestPatch(x + 0.25, y, 0.25) - g) < 0.01);
    }
    assert.ok(min < 0.25 && max > 0.7);
});

test('森林飞越 · 高空跳过近树，下降与短程平移独立更新各圈，地形切换重新锚定', () => {
    const { forest, spin, up, scale, biome, surface, update, regions } = fixture();
    biome(13);
    surface(40);
    function versions() {
        return ['pine', 'card', 'group'].map(
            (name) => spin.getObjectByName('forest-' + name).geometry.attributes.rootSize.data.version
        );
    }
    update(480);
    assert.deepEqual(versions(), [0, 0, 1]);
    update(45);
    assert.deepEqual(versions(), [1, 1, 1]);
    up.set(-1, 0, -15 * scale).normalize();
    update(45);
    assert.deepEqual(versions(), [2, 1, 1]);
    up.set(-1, 0, -50 * scale).normalize();
    update(45);
    assert.deepEqual(versions(), [3, 2, 1]);
    up.set(-1, 0, -96 * scale).normalize();
    update(45);
    assert.deepEqual(versions(), [4, 3, 2]);
    regions.current.key += '-new';
    update(45);
    assert.deepEqual(versions(), [5, 4, 3]);
    forest.dispose();
});

test('远林 · 林团共享九簇四株的模板，树冠顶底同址，转角种子跨越八位限制', () => {
    const { forest, spin, biome, surface, update, uniform, scale } = fixture();
    surface(2800);
    biome(13);
    update(800, 2);
    const batch = spin.getObjectByName('forest-canopy');
    const { family, part, terrainData, rootSize } = batch.geometry.attributes;
    assert.equal(family.count, part.count);
    // Four sides, three rings and two poles per tree.
    assert.equal(family.array.byteLength, 36 * 14 * 4 * Float32Array.BYTES_PER_ELEMENT);
    assert.equal(terrainData.data.stride, 14);
    const crowns = new Map();
    const families = new Map();
    for (let i = 0; i < family.count; ++i) {
        const id = part.getZ(i);
        const [x, y, dx, dy] = family.array.slice(4 * i, 4 * i + 4);
        if (crowns.has(id)) {
            assert.deepEqual(crowns.get(id), [x, y, dx, dy]);
            continue;
        }
        crowns.set(id, [x, y, dx, dy]);
        const center = [x, y].join(',');
        const members = families.get(center) || new Set();
        members.add([dx, dy].join(','));
        families.set(center, members);
        assert.ok(Math.hypot(x + dx, y + dy) < 34);
    }
    assert.equal(crowns.size, 36);
    assert.equal(families.size, 9);
    for (const group of families.values()) assert.equal(group.size, 4);
    const count = batch.geometry.instanceCount;
    const seeds = new Set(Array.from({ length: count }, (_, i) => terrainData.getX(i)));
    assert.ok(seeds.size > 1000 && seeds.size > 0.8 * count);
    // Recover the fractional latitude of each 48 m stand. If all roots
    // hug their row centres, an oblique view resolves parallel stripes.
    const rows = Math.round(Math.PI / (scale * 48));
    const p = new Vector3();
    let variance = 0;
    for (let i = 0; i < count; i++) {
        p.fromBufferAttribute(rootSize, i).add(batch.position).normalize();
        const latitude = rows * (0.5 - Math.asin(p.y) / Math.PI);
        variance += (latitude - Math.floor(latitude) - 0.5) ** 2;
    }
    const rms = Math.sqrt(variance / count);
    assert.ok(rms > 0.15 && rms < 0.3);
    const version = rootSize.data.version;
    uniform.atlasStarPosition.value = new Vector3(-0.4, 0, 0.9);
    update(800, 2);
    assert.equal(rootSize.data.version, version);
    forest.dispose();
});

test('远林 · 三公里树冠沿坡面附着，短程飞越分帧重填，切换网格丢弃未完成的旧批次', () => {
    const { forest, spin, scale, up, biome, surface, update, regions } = fixture();
    biome(13);
    surface(2800, 0, 0, 1);
    update(1400, 2);
    const batch = spin.getObjectByName('forest-canopy');
    assert.ok(batch.visible && !batch.material.depthWrite && batch.material.transparent);
    const { rootSize, terrainData } = batch.geometry.attributes;
    const version = rootSize.data.version;
    const p = new Vector3();
    let distant = 0;
    for (let i = 0; i < batch.geometry.instanceCount; ++i) {
        p.fromBufferAttribute(rootSize, i);
        if (p.length() < 1800 * scale) continue;
        const height = (p.add(batch.position).length() - 1) / scale;
        p.normalize();
        assert.ok(Math.abs(height - regions.current.height(p.x, p.y, p.z)) < 0.001);
        assert.ok(terrainData.getZ(i) > 0 && terrainData.getW(i) === 0);
        ++distant;
    }
    assert.ok(distant > 100);
    up.set(-1, 0, -250 * scale).normalize();
    for (let i = 0; i < 4; i++) update(1400, 2);
    regions.current.key += '-swap';
    for (let i = 0; i < 6; i++) update(1400, 2);
    assert.equal(rootSize.data.version, version);
    update(1400, 2);
    assert.equal(rootSize.data.version, version + 1);
    const n = batch.geometry.instanceCount * rootSize.data.stride;
    const complete = rootSize.data.array.slice(0, n);
    forest.reset();
    update(1400, 2);
    assert.equal(batch.geometry.instanceCount * rootSize.data.stride, n);
    assert.deepEqual(rootSize.data.array.subarray(0, n), complete);
    forest.dispose();
});

test('远林 · 仅在有陆地掩码的山脊网格延伸，缺少掩码或水面均不布树', () => {
    const { forest, spin, scale, biome, surface, update, regions } = fixture();
    biome(13);
    surface(2800);
    const { spec, relief, map } = regions.current;
    surface(750);
    const ridge = { spec, relief };
    regions.current.ridge = ridge;
    regions.current.vista = { spec, relief };
    const batch = spin.getObjectByName('forest-canopy');
    const p = new Vector3();
    function beyond() {
        forest.reset();
        update(650, 2);
        let result = 0;
        for (let i = 0; i < batch.geometry.instanceCount; ++i) {
            p.fromBufferAttribute(batch.geometry.attributes.rootSize, i);
            if (p.length() > 1800 * scale) result++;
        }
        return result;
    }
    assert.equal(beyond(), 0);
    ridge.pixels = map.image.data;
    assert.ok(beyond() > 100);
    ridge.pixels.fill(255);
    assert.equal(beyond(), 0);
    forest.dispose();
    map.dispose();
});

test('远林 · 超远景合并冠层延伸到十三公里，受陆地掩码限制，渐变后错峰发布', () => {
    const { forest, spin, scale, biome, surface, update, regions } = fixture();
    biome(13);
    surface(21000);
    const { spec, relief, map } = regions.current;
    surface(750);
    const mesh = spin.getObjectByName('forest-skyline');
    const canopy = spin.getObjectByName('forest-canopy');
    const peaks = (m) => m.geometry.attributes.rootSize.count * m.geometry.attributes.position.count;
    assert.ok(peaks(mesh) < peaks(canopy) * 0.2);
    assert.ok(mesh.renderOrder < canopy.renderOrder && !mesh.material.depthWrite);
    const roots = mesh.geometry.attributes.rootSize;
    const point = new Vector3();
    const distant = () => {
        let count = 0;
        for (let i = 0; i < mesh.geometry.instanceCount; i++) {
            if (point.fromBufferAttribute(roots, i).length() > 13000 * scale) count++;
        }
        return count;
    };
    update();
    assert.equal(distant(), 0);
    regions.current.vista = { spec, relief, pixels: map.image.data };
    forest.reset();
    update();
    assert.ok(distant() > 60);
    const version = roots.data.version;
    regions.previous = regions.current;
    regions.current = { ...regions.previous, key: 'next' };
    for (let i = 0; i < 19; i++) update();
    assert.equal(roots.data.version, version);
    update();
    assert.equal(roots.data.version, version + 1);
    map.image.data.fill(255);
    forest.reset();
    update();
    assert.equal(distant(), 0);
    forest.dispose();
    map.dispose();
});

test('V21 下降预载 · 跨越可视高度前错峰上传林冠与天际线，进入视野不重建', () => {
    const { forest, spin, biome, surface, update } = fixture();
    surface(21000);
    biome(13);
    const rings = ['canopy', 'skyline'].map((kind) => spin.getObjectByName('forest-' + kind));
    const versions = () => rings.map((mesh) => mesh.geometry.attributes.rootSize.data.version);
    update(4300);
    assert.deepEqual(versions(), [0, 0]);
    for (let frame = 0; frame < 11; ++frame) {
        update(3900 - frame * 60);
        assert.deepEqual(versions(), [Number(frame >= 6), Number(frame >= 10)]);
        assert.equal(forest.diagnostics().visible, false);
    }
    update(2700);
    assert.deepEqual(versions(), [1, 1]);
    assert.ok(rings.every((mesh) => mesh.visible && mesh.geometry.instanceCount > 0));
    // Reset midway through the next descent. No canopy from the first site
    // should leak into the new one, even if the second site is under water.
    surface(21000, 255);
    update(3800);
    update(2750);
    assert.equal(forest.diagnostics().visible, false);
    forest.dispose();
});

test('V21 林团 · 远处针阔两类树的肩部半径和枝层分叉可辨，换窗不移动枝层', () => {
    const { spin, forest, biome, surface, update, up, scale } = fixture();
    surface(750);
    biome(14);
    update(120);
    const group = spin.getObjectByName('forest-group');
    const pine = spin.getObjectByName('forest-pine');
    assert.ok(pine.visible && group.visible);
    const { position, part } = group.geometry.attributes;
    const layers = new Map();
    for (let i = 0; i < position.count; i++) {
        if (part.getZ(i) !== 0) continue;
        layers.set(position.getZ(i), [part.getX(i), part.getY(i)]);
    }
    assert.equal(layers.size, 9);
    const ribs = Array.from(layers.values());
    assert.ok(ribs[4][0] > ribs[3][0] && ribs[6][0] > ribs[5][0]);
    assert.ok(ribs[7][1] > 2 * ribs[7][0]);
    const shape = part.array.slice();
    up.set(-1, 0, -160 * scale).normalize();
    update(120);
    assert.deepEqual(part.array, shape);
    forest.dispose();
});

test('森林飞越 · 远景透明树群按距离分桶，由远及近绘制，重新进入时无旧数据残留', () => {
    const { forest, spin, scale, biome, surface, update } = fixture();
    biome(13);
    surface();
    update(320);
    const group = spin.getObjectByName('forest-group');
    assert.ok(group.material.transparent && !group.material.depthWrite);
    const roots = group.geometry.attributes.rootSize;
    const p = new Vector3();
    function check() {
        let last = Infinity;
        const count = group.geometry.instanceCount;
        assert.ok(count > 1000 && count < roots.count);
        for (let i = 0; i < count; ++i) {
            const range = p.fromBufferAttribute(roots, i).length() / scale;
            assert.ok(range <= last + 9);
            assert.ok(roots.getW(i) > 0);
            last = range;
        }
        return roots.data.array.slice(0, count * roots.data.stride);
    }
    const initial = check();
    biome(7);
    update(320);
    assert.equal(group.visible, false);
    biome(13);
    update(320);
    assert.deepEqual(check(), initial);
    forest.dispose();
});

test('森林飞越 · 只预热一次全部林冠和阴影材质，不改变可见状态或实例缓冲', async () => {
    const { forest, spin, biome, surface, update } = fixture();
    biome(13);
    surface();
    update(450);
    const original = spin.children.slice();
    const state = () => original.map((mesh) => [mesh.visible, mesh.geometry.attributes.rootSize.data.version]);
    const before = state();
    const camera = {};
    let count = 0;
    const renderer = {
        async compileAsync(scene, view) {
            count++;
            assert.equal(view, camera);
            assert.equal(scene.children.length, original.length);
            for (const proxy of scene.children) {
                const mesh = original.find((item) => item.material === proxy.material);
                assert.ok(mesh && proxy !== mesh && mesh.geometry === proxy.geometry);
                assert.equal(mesh.parent, spin);
            }
            assert.deepEqual(state(), before);
        }
    };
    assert.equal(await forest.warmup({}, camera), false);
    const ready = forest.warmup(renderer, camera);
    assert.equal(ready, forest.warmup(renderer, camera));
    assert.equal(await ready, true);
    assert.equal(await forest.warmup(renderer, camera), true);
    assert.equal(count, 1);
    assert.deepEqual(state(), before);
    assert.deepEqual(spin.children, original);
    forest.dispose();
    assert.equal(await forest.warmup(renderer, camera), false);
});

test('山地常绿林 · 三种树冠高度跨近中景保持一致，云影锚点按各圈独立刷新', () => {
    const { spin, up, scale, forest, surface, biome, update } = fixture();
    biome(13);
    surface(40);
    update(45);
    const near = spin.getObjectByName('forest-pine');
    const mid = spin.getObjectByName('forest-card');
    const far = spin.getObjectByName('forest-group');
    function profiles(mesh) {
        const { rootSize, terrainData, trunkHeight } = mesh.geometry.attributes;
        const result = new Map();
        for (let i = 0; i < mesh.geometry.instanceCount; i++) {
            const height = rootSize.getW(i);
            const branch = trunkHeight.getX(i);
            assert.ok(height > 0 && branch > 0 && branch < 1);
            const p = new Vector3().fromBufferAttribute(rootSize, i).add(mesh.position);
            const key = p
                .toArray()
                .map((v) => Math.round((v / scale) * 100))
                .join(',');
            result.set(key, [height, height * terrainData.getY(i), height * branch]);
        }
        return result;
    }
    const single = profiles(mid);
    for (const [point, dimensions] of profiles(near)) assert.deepEqual(single.get(point), dimensions);
    for (const sample of [single, profiles(far)]) {
        const trees = Array.from(sample.values());
        assert.ok(trees.some(([h, w]) => h < 9 && w > h * 0.5));
        assert.ok(trees.some(([h, w]) => h > 10 && w > h * 0.37));
        assert.ok(trees.some(([h, w]) => h > 20 && w < h * 0.34));
    }
    const anchor = (mesh) => mesh.material.uniforms.patchAnchor.value;
    const center = anchor(near).clone();
    up.set(-1, 0, -15 * scale).normalize();
    update(45);
    assert.ok(!anchor(near).equals(center));
    assert.ok(anchor(mid).equals(center) && anchor(far).equals(center));
    for (const mesh of [near, mid, far]) assert.ok(anchor(mesh).equals(mesh.position));
    assert.ok(anchor(spin.getObjectByName('forest-pine-contact')).equals(anchor(near)));
    forest.dispose();
});
