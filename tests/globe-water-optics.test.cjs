'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const esbuild = require('esbuild');

const bundle = esbuild.buildSync({
    stdin: {
        contents: `export * from '../src/globe/globe-water-optics.js';
            export * from '../src/globe/globe-finish.js';
            export { createPrecipitation } from '../src/globe/globe-precipitation.js';
            export { weatherVisibilityKm } from '../src/globe/globe-visibility.js';
            export { Group, Mesh, PlaneGeometry, PerspectiveCamera, Vector3, Vector4 } from 'three';`,
        resolveDir: __dirname
    },
    bundle: true,
    platform: 'node',
    write: false,
    format: 'cjs'
});
const mod = {};
new Function('module', bundle.outputFiles[0].text)(mod);
const { createWaterOptics, waterBuffers, Group, Mesh, PlaneGeometry, PerspectiveCamera, Vector3 } = mod.exports;
const { lightBufferPlan, finishLighting, finishGLSL, Vector4, createPrecipitation, weatherVisibilityKm } = mod.exports;

test('后处理按太阳高度连续调节，入夜只保留暗视觉，远离地面或关闭时无增益', () => {
    const out = new Vector4();
    const evaluate = (height, sun, enabled = true) => finishLighting(out, height, sun, enabled).clone();
    assert.deepEqual(evaluate(0, -0.2).toArray(), [1, 0, 0, 0]);
    assert.deepEqual(evaluate(0, -0.2, false).toArray(), [0, 0, 0, 0]);
    assert.equal(evaluate(0, 1).w, 1);
    assert.equal(evaluate(0, 1).x, 1);
    assert.equal(evaluate(0, 1, false).x, 0);
    assert.equal(evaluate(10500, 1).x, 0.5);
    assert.equal(evaluate(14000, 1).x, 0);
    assert.ok(evaluate(0, 0.11).y > evaluate(0, 0.8).y);
    for (let i = -1000; i < 1000; i++) {
        assert.ok(
            evaluate(12, i / 1000)
                .sub(evaluate(12, (i + 1) / 1000))
                .length() < 0.025
        );
    }
});

function scalar(name) {
    const source = finishGLSL.slice(finishGLSL.indexOf('float ' + name + '('));
    const [, args, body] = source.match(/^float \w+\(([^)]+)\)\s*\{([^}]+)\}/);
    return new Function(
        'smoothstep',
        'mix',
        'exp',
        'sqrt',
        'max',
        args.replaceAll('float ', ''),
        body.replaceAll('float ', 'let ')
    ).bind(
        null,
        (a, b, x) => {
            const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
            return t * t * (3 - 2 * t);
        },
        (a, b, t) => a + (b - a) * t,
        Math.exp,
        Math.sqrt,
        Math.max
    );
}

test('暗视觉保持纯黑与亮星，季节数据降级时风雪散射保留远峰明暗', () => {
    const gain = scalar('nightGain');
    const adapted = (y) => y * (1 + gain(y));
    assert.equal(adapted(0), 0);
    assert.equal(adapted(1), 1);
    assert.ok(adapted(0.0003) > 0.003 && adapted(0.001) < 0.02);
    for (let i = 1; i <= 1000; i++) assert.ok(adapted(i / 1000) > adapted((i - 1) / 1000));
    const loss = scalar('showerLoss');
    assert.equal(loss(1000, 1, 0), 0);
    assert.ok(loss(8, 1, 1) < 0.025);
    assert.ok(loss(1000, 1, 1) > loss(1000, 0, 1));
    assert.ok(loss(10000, 1, 1) < 0.6);
});

test('雨幕 · 抬头能见云底，地平线与纯雪保留完整的近地消光', () => {
    const reach = scalar('weatherReach');
    const loss = scalar('weatherLoss');
    assert.equal(reach(585, 0, 0), 585);
    assert.equal(reach(585, 0.03, 0), 585);
    let previous = 1;
    for (let i = 0; i <= 100; i++) {
        const angle = i / 100;
        const attenuated = loss(2000000, 0.0018, reach(585, angle, 0));
        assert.ok(attenuated <= previous);
        if (angle > 0.64) assert.ok(attenuated < 0.2);
        assert.equal(reach(540, angle, 1), 540);
        previous = attenuated;
    }
    assert.ok(previous > 0.1);
});

test('水面离屏预算包含多采样深度附件，超大导出回退', () => {
    assert.deepEqual(waterBuffers(1920, 1080, 4), { samples: 4, bytes: 82944000 });
    assert.deepEqual(waterBuffers(3840, 2160, 4), { samples: 0, bytes: 66355200 });
    assert.equal(waterBuffers(1920, 1080, 0).samples, 0);
    assert.equal(waterBuffers(8192, 8192, 4), null);
    assert.equal(waterBuffers(0, 0, 4), null);
});

function scene() {
    const camera = new PerspectiveCamera(64, 16 / 9, 1e-8, 4);
    camera.position.set(0, 0, 1.000001);
    camera.updateMatrixWorld();
    const group = new Group();
    const tile = new Mesh(new PlaneGeometry(0.001, 0.001));
    tile.position.z = 1;
    tile.userData.tile = { z: 17 };
    tile.geometry.computeBoundingSphere();
    group.add(tile);
    const spin = new Group();
    spin.add(group);
    spin.updateMatrixWorld();
    const capture = { value: 0 };
    const celestial = {
        spin,
        terrainUniforms: { atlasStarPosition: { value: new Vector3(1, 2, 3) }, atlasCloudCover: { value: {} } }
    };
    let current = null;
    const draws = [];
    const renderer = {
        capabilities: { maxSamples: 4 },
        getRenderTarget: () => current,
        getDrawingBufferSize: (size) => size.set(1920, 1080),
        setRenderTarget: (target) => {
            current = target;
        },
        render: (object) => draws.push({ object, current, mode: capture.value })
    };
    const water = createWaterOptics(renderer, camera, 5200000, celestial, group);
    return {
        water,
        renderer,
        capture,
        spin,
        group,
        tile,
        draws,
        camera,
        star: celestial.terrainUniforms.atlasStarPosition.value
    };
}

test('同帧深度与颜色进入水层，草壳跟随当前拼缝网格，切换与降级释放资源', () => {
    const { water, draws, group, capture, tile } = scene();
    const regions = { current: { riverSamples: 83 } };
    assert.equal(water.update(true, 25, regions, true), true);
    assert.equal(water.render(group, capture), true);
    assert.equal(draws.length, 2);
    const [bed, frame] = draws;
    assert.equal(bed.mode, 2);
    assert.equal(frame.mode, 0);
    assert.equal(frame.current, null);
    const uniforms = frame.object.children[0].material.uniforms;
    assert.equal(uniforms.sceneDepth.value, bed.current.depthTexture);
    assert.equal(uniforms.sceneColour.value, bed.current.texture);
    const shell = frame.object.children[1].children[0];
    assert.equal(shell.geometry, tile.geometry);
    assert.equal(shell.count, 10);
    assert.equal(shell.instanceMatrix.count, shell.count);
    assert.equal(water.diagnostics().sward.bytes, shell.instanceMatrix.array.byteLength);
    assert.equal(water.diagnostics().sward.tiles, 1);
    water.update(true, 25, regions, false);
    water.render(group, capture);
    assert.equal(draws[2].mode, 1);
    assert.equal(water.diagnostics().active, false);
    let disposed = 0;
    bed.current.addEventListener('dispose', () => disposed++);
    water.update(false, 10, regions, true);
    assert.equal(disposed, 1);
    assert.equal(water.diagnostics().gpuBytes, 0);
    assert.equal(water.render(group, capture), false);
    water.dispose();
});

test('离屏失败时恢复绘制目标及地形输出，不重复分配', () => {
    const { water, renderer, capture, group } = scene();
    water.update(true, 60, { previous: { wetSamples: 10 } }, true);
    renderer.render = () => {
        throw new Error('模拟附件不可用');
    };
    assert.equal(water.render(group, capture), false);
    assert.equal(renderer.getRenderTarget(), null);
    assert.equal(capture.value, 0);
    assert.equal(water.diagnostics().failed, true);
    assert.equal(water.update(true, 20, { current: { wetSamples: 1 } }, true), false);
    assert.equal(water.diagnostics().gpuBytes, 0);
    water.dispose();
});

test('后处理复用水层深度，分离光照缓冲，奇数尺寸重新计费，关闭不影响草壳', () => {
    const { water, renderer, capture, group, draws } = scene();
    water.update(true, 15, {}, false, true);
    assert.equal(water.render(group, capture), true);
    const [bed, light, horizontal, vertical, output] = draws;
    assert.equal(bed.mode, 1);
    assert.equal(light.current, vertical.current);
    assert.notEqual(light.current, horizontal.current);
    assert.equal(light.current.depthBuffer, false);
    assert.equal(output.current, null);
    const layers = output.object.children;
    const uniforms = layers[0].material.uniforms;
    assert.equal(uniforms.lightSpread.value, vertical.current.texture);
    assert.equal(uniforms.sceneDepth.value, bed.current.depthTexture);
    assert.equal(layers[1].children[0].material.uniforms.lightSpread, uniforms.lightSpread);
    assert.equal(uniforms.waterActive.value, false);
    assert.equal(water.diagnostics().finish.bytes, 480 * 270 * 8);
    renderer.getDrawingBufferSize = (size) => size.set(1917, 1081);
    water.render(group, capture);
    assert.deepEqual(lightBufferPlan(1917, 1081), { width: 480, height: 271, bytes: 480 * 271 * 8 });
    assert.equal(water.diagnostics().finish.bytes, 480 * 271 * 8);
    assert.equal(vertical.current.height, 271);
    let releases = 0;
    for (const pass of [horizontal, vertical]) pass.current.addEventListener('dispose', () => releases++);
    water.update(true, 25, {}, false, false);
    assert.equal(releases, 2);
    assert.equal(water.diagnostics().finish.strength, 0);
    assert.equal(uniforms.lightSpread.value, null);
    assert.equal(water.render(group, capture), true);
    assert.equal(draws.length, 12);
    assert.equal(water.diagnostics().finish.strength, 0);
    assert.equal(water.diagnostics().sward.tiles, 1);
    water.dispose();
});

test('降水散射与地面、草壳共用同一帧，停雨后不残留', () => {
    const { water, capture, group, draws } = scene();
    water.update(true, 10, {}, false, true);
    assert.ok(water.render(group, capture, { intensity: 0.83, snow: 0.6 }));
    const layers = draws.at(-1).object.children;
    const shower = layers[0].material.uniforms.localPrecipitation;
    assert.equal(shower, layers[1].children[0].material.uniforms.localPrecipitation);
    assert.deepEqual(shower.value.toArray(), [0.83, 0.6]);
    assert.ok(water.render(group, capture));
    assert.deepEqual(shower.value.toArray(), [0, 0]);
    water.dispose();
});

test('局地雨雪 · 同版开关、昼夜与高度，视程连续改变实际光程，强雪遮远山但保留近枝', (t) => {
    const { water, capture, group, draws, star } = scene();
    t.after(() => water.dispose());
    const loss = scalar('weatherLoss');
    water.update(true, 15, {}, false, true);
    const resolve = (intensity, snow, visibilityKm = weatherVisibilityKm(intensity, snow), altitudeWeight = 1) => {
        const sample = { intensity, snow, visibilityKm, altitudeWeight };
        assert.ok(water.render(group, capture, sample));
        const layers = draws.at(-1).object.children;
        const uniforms = layers[0].material.uniforms;
        assert.equal(uniforms.showerProfile, layers[1].children[0].material.uniforms.showerProfile);
        const { x: extinction, y: reach } = uniforms.showerProfile.value;
        return (range) => (reach > 0 ? loss(range, extinction, reach) : 0);
    };
    const flurry = resolve(0.28, 1);
    const medium = resolve(0.6, 1);
    const rain = resolve(1, 0);
    const snow = resolve(1, 1);
    assert.ok(flurry(5000) < 0.25);
    assert.ok(medium(5000) > 0.5 && medium(5000) < 0.57);
    assert.ok(rain(5000) > medium(5000) && rain(5000) < 0.7);
    assert.ok(snow(8) < 0.025 && snow(1000) > 0.85 && snow(5000) < 0.9);
    assert.ok(snow(100) > 0.28 && snow(100) < 0.36 && snow(500) > 0.75);
    assert.ok(Math.abs(snow(5000) - snow(5000000)) < 0.0001);
    assert.ok(resolve(1, 1, 2)(5000) < snow(5000));
    const half = resolve(0.5, 1, weatherVisibilityKm(1, 1), 0.5);
    assert.ok(Math.abs(half(100) - resolve(0.5, 1)(100)) < 1e-9);
    for (const phase of [0, 0.5, 1]) {
        let previous = 0;
        for (let i = 1; i <= 100; i++) {
            const far = resolve(i / 100, phase)(5000);
            assert.ok(far > previous && far - previous < 0.025);
            previous = far;
        }
    }
    star.set(0, 0, -1);
    assert.equal(resolve(1, 1)(500), snow(500));
    assert.equal(water.diagnostics().finish.bytes, 0);
    assert.equal(resolve(0, 0)(500), 0);
    water.update(true, 15, {}, false, false);
    assert.equal(resolve(1, 1)(500), 0);
});

test('局地雨雪 · 近处粒子只在最终图层绘制，按场景深度遮挡，失败或停用后恢复原网格', (t) => {
    const { water, capture, spin, renderer, camera } = scene();
    const celestial = {
        spin,
        terrainUniforms: { atlasTerrain: { value: 1 }, atlasSeasonView: { value: 0 } }
    };
    const particles = createPrecipitation({ celestial, camera, terrain: { radiusKm: 5200, seed: 111 } });
    t.after(() => {
        particles.dispose();
        water.dispose();
    });
    const sample = { mode: 'auto', intensity: 1, snow: 1, east: 2, north: -4 };
    assert.ok(particles.update(new Vector3(0, 0, 1), 4, true, 1, 1, 0, sample));
    const mesh = spin.getObjectByName('surface-precipitation');
    const { sceneDepth, composite } = mesh.material.uniforms;
    assert.match(mesh.material.fragmentShader, /texelFetch\(sceneDepth,ivec2\(gl_FragCoord.xy\),0\)/);
    assert.match(mesh.material.fragmentShader, /if\s*\(gl_FragCoord.z > depth\) discard/);
    const render = () => water.render(spin, capture, particles.diagnostics(), particles);
    let opaque,
        proxy,
        fails = false,
        overlays = 0,
        direct = 0;
    renderer.render = (scene) => {
        if (scene === spin) {
            opaque = renderer.getRenderTarget();
            if (mesh.visible) direct++;
        } else if (!renderer.getRenderTarget()) {
            const found = scene.children.find((obj) => obj.material === mesh.material);
            if (!found) return;
            proxy = found;
            overlays++;
            assert.ok(!mesh.visible && composite.value);
            assert.equal(mesh.parent, spin);
            assert.equal(sceneDepth.value, opaque.depthTexture);
            assert.equal(proxy.geometry, mesh.geometry);
            assert.deepEqual(proxy.matrix, spin.matrixWorld);
            if (fails) throw new Error('模拟最终图层失败');
        }
    };
    function restored() {
        assert.ok(mesh.visible && !composite.value);
        assert.equal(mesh.parent, spin);
        assert.equal(proxy.parent, null);
        assert.equal(sceneDepth.value, null);
        assert.equal(renderer.getRenderTarget(), null);
        assert.equal(capture.value, 0);
    }
    spin.rotation.y = 0.62;
    water.update(true, 4, {}, false, true);
    assert.ok(render());
    assert.equal(overlays, 1);
    assert.equal(direct, 0);
    restored();
    water.update(true, 4, {}, false, false);
    assert.ok(render());
    assert.equal(overlays, 1);
    assert.equal(direct, 1);
    restored();
    water.update(true, 4, {}, false, true);
    fails = true;
    assert.equal(render(), false);
    assert.equal(overlays, 2);
    restored();
    assert.equal(water.diagnostics().gpuBytes, 0);
    particles.beginComposite(new Group(), opaque.depthTexture);
    particles.dispose();
    assert.equal(mesh.parent, null);
    assert.equal(proxy.parent, null);
    assert.equal(sceneDepth.value, null);
    assert.equal(particles.diagnostics().gpuBytes, 0);
});

test('夜间停用日光扩散与亮雪雾，关闭后处理时夜视和降水均清零', () => {
    const { water, group, draws, capture, star } = scene();
    const snow = { intensity: 1, snow: 1 };
    water.update(true, 9, {}, false, true);
    assert.ok(water.render(group, capture, snow));
    const u = draws.at(-1).object.children[0].material.uniforms;
    assert.ok(u.lightSpread.value);
    star.set(0, 0, -1);
    assert.ok(water.render(group, capture, snow));
    assert.equal(draws.length, 7);
    assert.deepEqual(water.diagnostics().finish, { enabled: true, strength: 1, daylight: 0, night: 1, bytes: 0 });
    assert.equal(u.lightSpread.value, null);
    assert.deepEqual(u.localPrecipitation.value.toArray(), [0, 0]);
    water.update(true, 9, {}, false, false);
    assert.ok(water.render(group, capture, snow));
    assert.deepEqual(u.finishLight.value.toArray(), [0, 0, 0, 0]);
    assert.deepEqual(u.localPrecipitation.value.toArray(), [0, 0]);
    water.dispose();
});

test('高空单独合成时不篡改地表透明度，切至大画布后完全释放', () => {
    const { water, renderer, capture, group, draws } = scene();
    water.update(true, 8100, { current: { wetSamples: 20 } }, true, true);
    assert.ok(water.render(group, capture));
    assert.equal(draws[0].mode, 0);
    assert.equal(water.diagnostics().active, false);
    assert.equal(water.diagnostics().sward.tiles, 0);
    assert.ok(water.diagnostics().finish.bytes > 0);
    renderer.getDrawingBufferSize = (size) => size.set(8192, 4320);
    assert.equal(water.render(group, capture), false);
    assert.equal(water.diagnostics().gpuBytes, 0);
    water.dispose();
});

test('近海波群跨短波原点不断相，局部波峰不会整组每 64 米重复', () => {
    const { water, group, capture, camera, draws } = scene();
    water.update(true, 10, { current: { wetSamples: 30 } }, true, true);
    const samples = [];
    for (const metres of [-64.5, -0.5, 63.5, 127.5, 2047.5]) {
        camera.position.x = metres / 5200000;
        camera.updateMatrixWorld();
        assert.ok(water.render(group, capture));
        const u = draws.at(-1).object.children[0].material.uniforms;
        samples.push([u.origin.value.x, u.swellOrigin.value.x]);
    }
    const distance = (a, b, period) => Math.abs(a - b - Math.round((a - b) / period) * period);
    for (const [fine] of samples) assert.ok(distance(fine, 63.5, 64) < 1e-6);
    assert.ok(distance(samples[2][1], samples[3][1], 2048) > 63);
    assert.ok(distance(samples[1][1], samples[4][1], 2048) < 1e-6);
    water.dispose();
});
