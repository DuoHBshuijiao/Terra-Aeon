'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');
const output = buildSync({
    stdin: {
        contents: `export {createShoreRocks} from '../src/globe/globe-shore-rocks.js';
        export {regionSurface,travelSpec} from '../src/globe/globe-region.js';
        export {Group,Vector3,Vector4} from 'three';`,
        resolveDir: __dirname
    },
    platform: 'node',
    bundle: true,
    write: false,
    format: 'cjs'
});
const mod = {};
new Function('module', output.outputFiles[0].text)(mod);
const { createShoreRocks, regionSurface, travelSpec, Group, Vector3, Vector4 } = mod.exports;

function scene(kind, cleared) {
    const terrain = { width: 1024, height: 512, radiusKm: 6371, seed: 111 };
    const metre = 1 / 6371000;
    const up = new Vector3(-1, 0, 0);
    const spin = new Group();
    const time = {
        atlasDayNight: { value: 1 },
        atlasStarPosition: { value: up.clone() },
        atlasCloudCover: { value: null },
        atlasCloudReady: { value: 0 },
        atlasLocalFlow: { value: new Vector4() }
    };
    const rocks = createShoreRocks({ celestial: { spin, terrainUniforms: time }, terrain, cleared });
    const spec = travelSpec(terrain, up, 1.7 * metre);
    const n = spec.width * spec.rows;
    const water = new Uint8Array(n);
    const channels = new Uint8Array(4 * n);
    const elevation = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        const x = (i % spec.width) - (spec.width >> 1);
        if (kind === 'coast' || kind === 'lake') {
            if (x < 0) water[i] = 255;
            elevation[i] = (kind === 'coast' ? 0 : 248) + Math.max(x, 0) * 0.54;
        } else if (kind === 'sea') water[i] = 255;
        else if (kind === 'channel') water[i] = 254;
    }
    if (kind === 'stream') {
        for (let i = 0; i < spec.rows * 2; i++) channels[i * spec.width * 2 + spec.width] = 255;
    }
    if (kind === 'brook' || kind === 'wide') {
        const half = kind === 'brook' ? 6 : 27;
        for (let i = 0; i < spec.rows * 2; i++) {
            const mid = i * spec.width * 2 + spec.width;
            channels.fill(255, mid - half, mid + half);
        }
        for (let i = 0; i < n; i++) elevation[i] = 100 - Math.floor(i / spec.width) * 0.06;
    }
    const current = regionSurface(terrain, spec, { water, elevation, channels }, () => 0);
    const regions = { current, fraction: 1 };
    const update = (m = 1.7, quality = 1) => rocks.update(up, m, regions, metre, true, 1, quality);
    const mesh = spin.getObjectByName('shore-rocks');
    const contact = spin.getObjectByName('shore-rocks-contact');
    return { rocks, mesh, contact, update, spin, up, time, regions, metre };
}

test('V21 岸石 · 破碎肩面与顶盖共边闭合，岩面与地形共享同一噪声体', () => {
    const { rocks, mesh, time, update } = scene('coast');
    const { position } = mesh.geometry.attributes;
    const points = Array.from({ length: position.count }, (_, i) => new Vector3().fromBufferAttribute(position, i));
    const indices = mesh.geometry.index.array;
    assert.ok(indices.length / 3 >= 80);
    const edges = new Set();
    const key = (a, b) => a * position.count + b;
    for (let i = 0; i < indices.length; i += 3) {
        const [a, b, c] = indices.subarray(i, i + 3);
        const ab = points[b].clone().sub(points[a]);
        const ac = points[c].clone().sub(points[a]);
        assert.ok(ab.cross(ac).dot(points[a]) > 0, '面应朝外且不退化');
        for (const [j, k] of [
            [a, b],
            [b, c],
            [c, a]
        ]) {
            assert.ok(!edges.has(key(j, k)), '同向边不能重复');
            edges.add(key(j, k));
        }
    }
    for (const edge of edges) {
        const a = Math.floor(edge / position.count);
        const b = edge % position.count;
        assert.ok(edges.has(key(b, a)), '面之间不留开口');
    }
    assert.equal(points.length - edges.size / 2 + indices.length / 3, 2);
    update();
    const builds = rocks.diagnostics().builds;
    assert.equal(mesh.material.uniforms.atlasCloudCover, time.atlasCloudCover);
    assert.equal(mesh.material.uniforms.atlasCloudReady, time.atlasCloudReady);
    time.atlasCloudReady.value = 1;
    update();
    assert.equal(rocks.diagnostics().builds, builds);
    rocks.dispose();
});

test('V20 近岸礁群 · 同一岸型有潮湿岩脚、干石和近处卵石，高原湖不生成海浪', () => {
    for (const kind of ['coast', 'lake']) {
        const { rocks, mesh, update, metre } = scene(kind);
        update();
        const stats = rocks.diagnostics();
        assert.ok(stats.reefs > 0 && stats.cobbles > 0 && stats.pebbles > 0, JSON.stringify(stats));
        const { bank, basePrior } = mesh.geometry.attributes;
        let wet = 0,
            dry = 0,
            surf = 0,
            nearby = 0;
        for (let i = 0; i < mesh.geometry.instanceCount; i++) {
            if (bank.getZ(i) > 0.9) wet++;
            if (bank.getZ(i) < 0.1) dry++;
            if (bank.getW(i) > 0.7) surf++;
            if (i >= stats.reefs + stats.cobbles && Math.hypot(basePrior.getY(i), basePrior.getZ(i)) < 4 * metre)
                nearby++;
        }
        assert.ok(wet > 0 && dry > 0);
        assert.equal(surf > 0, kind === 'coast');
        assert.ok(nearby > 0, JSON.stringify(stats));
        rocks.dispose();
    }
});

test('V20 河滩卵石 · 避让路面、深水与整幅河道，精细溪流两侧仍有圆石', () => {
    for (const kind of ['sea', 'channel', 'inland']) {
        const { rocks, update } = scene(kind);
        update();
        assert.equal(rocks.diagnostics().visible, false);
        assert.equal(rocks.diagnostics().builds, 0);
        rocks.dispose();
    }
    const { rocks, update, mesh, metre } = scene(
        'stream',
        (x, y, r) => Math.abs(((y - 256) * Math.PI) / (512 * metre)) < 2 + r
    );
    update();
    const stats = rocks.diagnostics();
    assert.ok(stats.cobbles > 0 && stats.pebbles > 0);
    assert.equal(stats.reefs, 0);
    const { basePrior, form, bank } = mesh.geometry.attributes;
    for (let i = 0; i < mesh.geometry.instanceCount; i++) {
        assert.ok(Math.abs(basePrior.getY(i)) / metre > 2 + form.getX(i));
        assert.ok(Math.abs(basePrior.getZ(i)) / metre < 3);
        assert.equal(bank.getW(i), 0);
        assert.ok(form.getY(i) < 0.1);
    }
    rocks.dispose();
});

test('V20 岸石 · 飞过整幅河心、粗网格和无水区跳过布点，返回细溪恢复原实例', () => {
    const { rocks, update, mesh, regions, up, metre } = scene('brook');
    const channel = scene('channel');
    const original = regions.current;
    update(20);
    const before = mesh.geometry.attributes.basePrior.data.array.slice();
    regions.current = channel.regions.current;
    for (let i = 1; i <= 4; i++) {
        up.set(-1, i * 7 * metre, 0).normalize();
        update(20);
        assert.equal(mesh.visible, false);
    }
    regions.current = { ...original, relief: { ...original.relief, dxMeters: 6 } };
    update(20);
    assert.equal(rocks.diagnostics().builds, 1);
    assert.equal(mesh.visible, false);
    regions.current = original;
    up.set(-1, 0, 0);
    update(20);
    assert.equal(rocks.diagnostics().builds, 2);
    assert.equal(mesh.visible, true);
    assert.deepEqual(mesh.geometry.attributes.basePrior.data.array, before);
    rocks.dispose();
    channel.rocks.dispose();
});

test('V20 礁石 · 共享缓冲和旧地形高程，时间、画质与微移不重建，离场释放', () => {
    const { rocks, update, mesh, contact, spin, up, time, regions, metre } = scene('coast');
    regions.previous = { height: () => 18 };
    regions.fraction = 0.38;
    update();
    const { basePrior } = mesh.geometry.attributes;
    const { priorWeight, atlasLocalFlow } = mesh.material.uniforms;
    assert.equal(priorWeight.value, 0.62);
    assert.equal(atlasLocalFlow, time.atlasLocalFlow);
    assert.equal(basePrior.data, contact.geometry.attributes.basePrior.data);
    assert.equal(contact.material.depthWrite, false);
    assert.ok(rocks.diagnostics().gpuBytes < 180 * 1024);
    const before = basePrior.data.array.slice();
    for (let i = 0; i < mesh.geometry.instanceCount; i++) {
        const p = new Vector3().fromBufferAttribute(basePrior, i).add(mesh.position);
        assert.ok(Math.abs((p.length() - 1 + basePrior.getW(i)) / metre - 18) < 0.001);
    }
    regions.previous = null;
    up.set(-1, metre, 0).normalize();
    time.atlasLocalFlow.value.w = 0.43;
    update(2, 0);
    assert.equal(priorWeight.value, 0);
    assert.equal(contact.visible, false);
    assert.equal(rocks.diagnostics().builds, 1);
    assert.deepEqual(basePrior.data.array, before);
    update(260);
    assert.equal(rocks.diagnostics().visible, false);
    rocks.dispose();
    rocks.dispose();
    assert.equal(spin.children.length, 0);
    assert.equal(rocks.diagnostics().cpuBytes, 0);
});

test('V20 窄溪 · 仅两岸间距小的河段有绕石水花，保留下游方向和连续的水面空隙', () => {
    for (const kind of ['brook', 'wide']) {
        const { rocks, update, mesh, metre, regions } = scene(kind);
        update();
        const { basePrior, bank, form } = mesh.geometry.attributes;
        const halfWidth = (kind === 'brook' ? 3 : 13.5) * regions.current.relief.dxMeters;
        let wakes = 0,
            margin = 0,
            large = 0,
            area = 0;
        for (let i = 0; i < mesh.geometry.instanceCount; i++) {
            const x = Math.abs(basePrior.getZ(i)) / metre;
            const y = basePrior.getY(i) / metre;
            const radius = form.getX(i);
            if (Math.abs(y) < 20 && x < halfWidth) area += Math.PI * radius ** 2;
            if (Math.abs(x - halfWidth) < 1 && radius < 0.1) margin++;
            if (bank.getW(i) >= 0) continue;
            assert.ok(x < halfWidth && bank.getZ(i) > 0.99);
            assert.ok(Math.sin(form.getZ(i)) < 0);
            if (radius > 0.48) large++;
            wakes++;
        }
        assert.ok(margin > 20, String(margin));
        assert.ok(area / (80 * halfWidth) < 0.22, String(area));
        if (kind === 'brook') assert.ok(wakes > 10 && large > 1, JSON.stringify({ wakes, large }));
        else assert.equal(wakes, 0);
        rocks.dispose();
    }
});

test('V20 礁石 · 跨过日期变更线重新布点，近岸岩块和石纹应留在原位', () => {
    const { rocks, update, mesh, up, metre } = scene('coast');
    function at(delta) {
        up.set(-1, 0, delta * metre).normalize();
        update();
        const { basePrior, form } = mesh.geometry.attributes;
        const nearby = [];
        for (let i = 0; i < mesh.geometry.instanceCount; i++) {
            const p = new Vector3().fromBufferAttribute(basePrior, i).add(mesh.position);
            if (Math.hypot(p.y, p.z) > 3 * metre) continue;
            nearby.push([p.x, p.y, p.z, form.getX(i), form.getW(i)]);
        }
        return nearby;
    }
    const first = at(-3);
    const next = at(3);
    assert.equal(rocks.diagnostics().builds, 2);
    assert.ok(first.length > 30);
    assert.equal(first.length, next.length);
    for (let i = 0; i < first.length; i++) {
        for (let j = 0; j < 3; j++) assert.ok(Math.abs(first[i][j] - next[i][j]) < 0.001 * metre);
        assert.deepEqual(first[i].slice(3), next[i].slice(3));
    }
    rocks.dispose();
});

test('V20 港口 · 细网格调查时不把港区标记当河流，不在水体覆盖冲突处放岩块', () => {
    const { rocks, update, regions, mesh, metre } = scene('coast');
    const image = regions.current.channels.image;
    const data = new Uint8Array(4 * image.width * image.height);
    image.data = data;
    // Deliberately invert the coarse coast. The RGBA survey takes precedence.
    for (let i = 0; i < image.width * image.height; i++) {
        data[4 * i + 1] = i % image.width >= image.width / 2 ? 255 : 0;
        data[4 * i + 2] = 255;
    }
    update();
    // Opposite interpolants agree only inside the central transition cell.
    const { basePrior } = mesh.geometry.attributes;
    for (let i = 0; i < mesh.geometry.instanceCount; i++)
        assert.ok(Math.abs(basePrior.getZ(i)) < regions.current.relief.dxMeters * metre);
    const port = scene('inland');
    const survey = port.regions.current.channels.image;
    survey.data = new Uint8Array(4 * survey.width * survey.height);
    for (let i = 2; i < survey.data.length; i += 4) survey.data[i] = 255;
    port.update();
    assert.equal(port.rocks.diagnostics().visible, false);
    port.rocks.dispose();
    rocks.dispose();
});
