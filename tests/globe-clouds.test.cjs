'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const esbuild = require('esbuild');

const output = esbuild.buildSync({
    stdin: {
        contents: `export * from '../src/globe/globe-clouds.js';
            export { createGlobeEnvironment } from '../src/globe/globe-environment.js';
            export { Scene, Group, PerspectiveCamera, Vector3, RepeatWrapping } from 'three';`,
        resolveDir: __dirname
    },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node'
});
const mod = {};
const control = { value: '1' };
const doc = { getElementById: (id) => (id === 'globe-clouds' ? control : null) };
new Function('module', 'window', 'document', 'fetch', output.outputFiles[0].text)(
    mod,
    { devicePixelRatio: 1 },
    doc,
    () => assert.fail('程序云层不应加载外部资源')
);
const {
    cloudClock,
    cloudShadowGLSL,
    cloudSkyGLSL,
    createCloudCover,
    createGlobeEnvironment,
    Scene,
    Group,
    PerspectiveCamera,
    Vector3,
    RepeatWrapping
} = mod.exports;

test('球体云层 · 同种子复现、三轴周期、显存预算和取消释放', async () => {
    const make = (seed) => createCloudCover({ seed, maxTextureSize: 44 });
    const a = make(17),
        b = make(17),
        c = make(18);
    const interrupted = createCloudCover({ seed: 17, maxTextureSize: 8192 });
    const image = interrupted.texture.image;
    assert.equal(image.width, 64);
    assert.equal(interrupted.diagnostics().estimatedMipBytes, 1198372);
    interrupted.dispose();
    await Promise.all([a.ready, b.ready, c.ready, interrupted.ready]);
    assert.equal(interrupted.loaded, false);
    assert.equal(interrupted.diagnostics().bytes, 0);
    assert.equal(interrupted.texture.image.data, null);
    const { texture } = a;
    assert.ok(a.loaded && texture.isData3DTexture && texture.generateMipmaps);
    assert.deepEqual([texture.image.width, texture.image.height, texture.image.depth], [32, 32, 32]);
    for (const wrap of [texture.wrapS, texture.wrapT, texture.wrapR]) assert.equal(wrap, RepeatWrapping);
    assert.deepEqual(texture.image.data, b.texture.image.data);
    assert.notDeepEqual(texture.image.data, c.texture.image.data);
    for (let i = 0; i < 4; i++) {
        const channel = texture.image.data.filter((_, k) => k % 4 === i);
        assert.ok(Math.max(...channel) - Math.min(...channel) > 128);
    }
    let releases = 0;
    texture.addEventListener('dispose', () => releases++);
    a.dispose();
    a.dispose();
    assert.equal(releases, 1);
    assert.equal(a.diagnostics().estimatedMipBytes, 0);
    b.dispose();
    c.dispose();
});

test('球体云层 · 正反向及直接跳时相同，非整数公转年和跨年处的有效位移连续', () => {
    for (const [rotationPeriodHours, orbitalPeriodDays, radiusKm] of [
        [24, 365.25, 6371],
        [31.5, 88.75, 1500]
    ]) {
        const config = { rotationPeriodHours, orbitalPeriodDays, radiusKm };
        const clock = cloudClock(config),
            year = rotationPeriodHours * orbitalPeriodDays;
        const { flow } = clock;
        const sample = (hours) => {
            clock.seek(hours);
            assert.equal(clock.flow, flow);
            assert.ok(flow.z >= 0 && flow.z <= 1);
            // A resetting trace must carry zero weight, including at the year boundary.
            return Math.sin(flow.x * 23) * (1 - flow.z) + Math.cos(flow.y * 11) * flow.z;
        };
        const original = sample(5);
        const local = clock.local.toArray();
        assert.notEqual(sample(6), original);
        sample(-1e9);
        assert.equal(sample(5), original);
        assert.deepEqual(clock.local.toArray(), local);
        assert.ok(Math.max(Math.abs(local[0]), Math.abs(local[1])) * radiusKm < 0.61);
        assert.ok(Math.abs(sample(5 + year) - original) < 1e-10);
        assert.ok(clock.local.toArray().every((n, i) => Math.abs(n - local[i]) < 1e-9));
        assert.ok(Math.abs(sample(5 - year) - original) < 1e-10);
        for (const at of [-year, 0, year]) assert.ok(Math.abs(sample(at - 1e-7) - sample(at + 1e-7)) < 1e-5);
    }
});

test('球体云层 · 云壳与云影共享风场及时间，拖动和切换季节均不重新上传纹理', async () => {
    const scene = new Scene(),
        axis = new Group(),
        spin = new Group(),
        camera = new PerspectiveCamera();
    camera.position.z = 3;
    scene.add(axis);
    axis.add(spin);
    const atmosphere = {
        atlasAir: { value: {} },
        atlasSeason: { value: new Vector3(3, 0, 0.12) },
        atlasClimateReady: { value: 1 }
    };
    const env = createGlobeEnvironment({
        scene,
        axis,
        spin,
        camera,
        mount: { clientHeight: 800 },
        identity: 'world-204',
        climate: { uniforms: atmosphere },
        config: { seed: 204, rotationPeriodHours: 26, orbitalPeriodDays: 205, radiusKm: 3000 },
        dayNight: { value: 1 },
        maxTextureSize: 32,
        draw() {}
    });
    await env.ready;
    const clouds = spin.getObjectByName('main-world-clouds');
    assert.ok(clouds.visible);
    const { uniforms, fragmentShader } = clouds.material;
    assert.ok(fragmentShader.includes(cloudShadowGLSL));
    assert.match(fragmentShader, /atlasCloudLayer\(cloudUv,normalize\(cloudRadial\),normalize\(cloudStar\),1\.,tint\)/);
    assert.match(fragmentShader, /vec4\(light\*tint,opacity\)/);
    assert.equal(env.diagnostics().cloudDetail, 0);
    assert.equal(env.diagnostics().cloudQuality, 1);
    for (const key of Object.keys(atmosphere)) assert.equal(uniforms[key], atmosphere[key]);
    for (const key of Object.keys(env.cloudUniforms)) assert.equal(uniforms[key], env.cloudUniforms[key]);
    const { version, image } = env.cloudTexture;
    camera.position.z = 1.0045;
    env.refresh();
    assert.ok(clouds.visible);
    assert.equal(env.diagnostics().cloudDetail, 1);
    camera.position.z = 1.0225;
    env.refresh();
    assert.ok(Math.abs(env.diagnostics().cloudDetail - 0.5) < 1e-12);
    camera.position.z = 3;
    env.refresh();
    assert.equal(env.diagnostics().cloudDetail, 0);
    env.update(20);
    const original = uniforms.atlasCloudFlow.value.toArray();
    env.update(36);
    assert.notDeepEqual(uniforms.atlasCloudFlow.value.toArray(), original);
    env.update(20);
    assert.deepEqual(uniforms.atlasCloudFlow.value.toArray(), original);
    atmosphere.atlasSeason.value.set(0, 1, 0.1);
    assert.equal(env.cloudUniforms.atlasSeason.value.y, 1);
    assert.equal(clouds.rotation.y, 0);
    assert.equal(env.cloudTexture.version, version);
    assert.equal(env.cloudTexture.image, image);
    control.value = '0';
    env.setTheme('terrain');
    assert.equal(clouds.visible, false);
    control.value = '0.32';
    env.setTheme('terrain');
    assert.equal(clouds.visible, true);
    assert.equal(uniforms.atlasCloudOpacity.value, 0.32);
    env.setTheme('control');
    assert.equal(uniforms.atlasCloudOpacity.value, 0.28);
    atmosphere.atlasClimateReady.value = 0;
    assert.equal(env.diagnostics().cloudModel, 'procedural-wind');
    env.restoreTextures();
    assert.equal(env.cloudTexture.version, version + 1);
    env.dispose();
    assert.equal(env.cloudTexture.image.data, null);
    assert.equal(clouds.parent, null);
});

test('球体云层 · 投影、反射和云面共用云团轮廓，画质仅控制光照探测', () => {
    assert.equal(cloudShadowGLSL.match(/uniform sampler3D /g).length, 1);
    assert.doesNotMatch(cloudShadowGLSL, /dFdx|dFdy/);
    assert.equal(cloudSkyGLSL.match(/uniform sampler3D /g).length, 1);
    const density = cloudShadowGLSL.slice(
        cloudShadowGLSL.indexOf('float atlasCloudDensity('),
        cloudShadowGLSL.indexOf('float atlasCloudTransmission(')
    );
    assert.doesNotMatch(density, /atlasCloudQuality/);
    assert.match(density, /atlasCloudDetail <= 0\..*return bank/);
    assert.match(density, /cell = atlasCloudLobe\(a,b,vec3\(0\.\)\)/);
    assert.match(density, /return atlasCloudDensity\(weather,a,b,velocity,cell,banks\)/);
    assert.match(cloudShadowGLSL, /float density = atlasCloudDensity\(uv\)/);
    assert.match(cloudSkyGLSL, /\(1\.-atlasVolumeWeight\)\*atlasCloudDensity\(weather,a,b,velocity,cell,banks\)/);
    assert.match(cloudSkyGLSL, /vec3 tangent = sun - radial\*dot\(radial,sun\)/);
    assert.equal(cloudShadowGLSL.match(/velocity \* atlasCloudFlow\.[xy].*atlasWeatherDrift\.xyz/g).length, 2);
    assert.match(cloudShadowGLSL, /atlasWeatherSample\(p,synoptic,cells,humidity,rain\)/);
});

// Evaluate the transfer functions used by the eye and solar marches.
// Project vec3 operations onto one component for the wind-shear check.
function scalar(name, dependencies = {}) {
    const [, args, body] = cloudShadowGLSL.match(new RegExp(name + '\\(([^)]+)\\)\\s*\\{([^}]+)\\}'));
    const scope = {
        smoothstep(lo, hi, v) {
            const u = Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
            return u * u * (3 - 2 * u);
        },
        max: Math.max,
        ...dependencies
    };
    const parameters = args.replace(/(float|vec3) /g, '');
    const statements = body.replaceAll('float ', 'let ').replace('AtlasCloudProfile layer;', 'const layer = {};');
    return new Function(...Object.keys(scope), parameters, statements).bind(null, ...Object.values(scope));
}

test('体积云 · 低水量形成薄云，强上升气流长出云塔，投影沿用相同的径向剖面', () => {
    const density = scalar('volumeDensity');
    const bias = scalar('atlasCloudMoisture');
    assert.ok(bias(0.85) > bias(0.2));
    const cloud = (vapor, height) => density(vapor + bias(0.38), height, 0, 0);
    // A weaker edge condenses above the core instead of sharing a base
    // plane. Verify independently of the absolute cloud deck altitude.
    assert.equal(cloud(0.64, 0.1), 0);
    assert.ok(cloud(0.84, 0.1) > 0.65);
    const extent = (vapor) => {
        const slice = Array.from({ length: 101 }, (_, i) => cloud(vapor, i / 100) > 0.45);
        return [slice.indexOf(true), slice.lastIndexOf(true)];
    };
    const edge = extent(0.64);
    const core = extent(0.84);
    assert.ok(edge[0] - core[0] >= 6);
    assert.ok(core[1] - edge[1] >= 15);
    assert.ok(cloud(0.64, 0.2) > 0.95);
    assert.ok(cloud(0.64, 0.85) < 0.1);
    assert.ok(cloud(0.84, 0.85) > 0.95);
    for (const height of [-0.01, 0, 1, 1.1]) assert.equal(cloud(1, height), 0);
    for (let i = 0; i <= 100; i++) {
        const h = i / 100;
        assert.equal(cloud(0.4, h), 0);
        assert.ok(cloud(0.64, h) <= cloud(0.84, h));
    }
    const shadow = cloudShadowGLSL.slice(cloudShadowGLSL.indexOf('float atlasCanopyLight('));
    assert.match(shadow, /atlasCloudColumn\(layer.axis,z\)/);
    assert.match(shadow, /opacity\+=volumeDensity\(water,/);
});

test('体积云 · 卷云不生低云，层积云低而薄，降水封住云隙，阵雨积云随风倾斜且云顶更高', () => {
    const layer = scalar('atlasCloudProfile', {
        atlasLowerCover: scalar('atlasLowerCover'),
        atlasCloudMoisture: scalar('atlasCloudMoisture'),
        atlasPlumeCover: scalar('atlasPlumeCover'),
        atlasCloudDeck: { x: 2.38, y: 3.45 }
    });
    const ice = scalar('atlasCirrusCover');
    const density = scalar('volumeDensity');
    const profile = (x, y, z = 0, wind = 0) => layer({ x, y, z }, 1, wind);
    assert.equal(profile(0, 0).cover, 0);
    assert.equal(ice(0, 0), 0);
    assert.equal(profile(0.3, 1).cover, 0);
    assert.ok(ice(0.3, 1) > 0.9 && ice(0.13, 1) > 0.4);
    assert.equal(ice(0.95, 4), 0);
    const fair = profile(0.5, 2);
    const rolls = profile(0.7, 3);
    const overcast = profile(0.9, 4);
    const wet = profile(1, 4, 1);
    const shower = profile(0.95, 5, 1);
    assert.ok(fair.base > rolls.base && rolls.base > overcast.base && overcast.base > wet.base);
    assert.ok(rolls.depth < fair.depth && overcast.depth > rolls.depth && shower.depth > wet.depth);
    assert.ok(fair.erosion > rolls.erosion && shower.erosion > wet.erosion && wet.erosion > rolls.erosion);
    assert.ok(wet.cover > overcast.cover && wet.moisture > overcast.moisture);
    assert.ok(profile(0.95, 5, 1, 10).axis > shower.axis);
    // Even the driest noise cell has a continuous lower sheet in heavy
    // rain. Check the vertical ray at the lowest quality's eight samples.
    function transmission(p) {
        let depth = 0;
        for (let i = 0; i < 8; i++) depth += density(0, (i + 0.5) / 8, p.flatness, p.blanket);
        return Math.exp((-3.94 * depth * p.depth * p.cover) / 8);
    }
    assert.equal(transmission(fair), 1);
    assert.equal(transmission(rolls), 1);
    assert.ok(transmission(overcast) < 0.02 && transmission(wet) < 0.005 && transmission(shower) < 0.005);
});

test('体积云 · 预通道按档位和像素数设限，复用静帧并按相机、天文和气候变化刷新', async () => {
    const scene = new Scene(),
        axis = new Group(),
        spin = new Group(),
        camera = new PerspectiveCamera();
    camera.position.z = 1 + 4 / 5200;
    scene.add(axis);
    axis.add(spin);
    const env = createGlobeEnvironment({
        scene,
        axis,
        spin,
        camera,
        mount: { clientHeight: 1080 },
        identity: 'flight',
        config: { seed: 111, radiusKm: 5200 },
        solar: { atlasStarPosition: { value: new Vector3(8, 1, 2) } },
        dayNight: { value: 1 },
        maxTextureSize: 32,
        draw() {}
    });
    const overlay = spin.getObjectByName('main-world-volume');
    const old = {};
    let size = [1920, 1080],
        active = old,
        draws = 0,
        march,
        allocated;
    const renderer = {
        getDrawingBufferSize: (v) => v.set(...size),
        setRenderTarget: (t) => (active = t),
        getRenderTarget: () => active,
        render(mesh, view) {
            assert.equal(view, camera);
            march = mesh.material.fragmentShader;
            assert.notEqual(active, old);
            allocated ??= active;
            assert.equal(active, allocated);
            assert.equal(active.depthBuffer, false);
            assert.equal(active.width * active.height * 4, env.cloudPassBytes);
            assert.ok(env.cloudPassBytes <= 4 * 1024 ** 2);
            assert.equal(overlay.material.uniforms.volumeMap.value, active.texture);
            assert.equal(mesh.material.uniforms.atlasCloudFlow, env.cloudUniforms.atlasCloudFlow);
            assert.equal(mesh.material.uniforms.atlasSeason, env.cloudUniforms.atlasSeason);
            assert.equal(mesh.material.uniforms.atlasCloudCover.value, env.cloudTexture);
            draws++;
        }
    };
    function frame() {
        env.refresh();
        env.drawClouds(renderer);
        assert.equal(active, old);
        assert.equal(overlay.visible, env.diagnostics().volume.visible);
        return env.diagnostics().volume;
    }
    assert.equal(frame().visible, false);
    await env.ready;
    const version = env.cloudTexture.version;
    const first = frame();
    assert.ok(first.visible && overlay.material.depthTest && !overlay.material.depthWrite);
    assert.deepEqual([first.width, first.height, first.steps, first.maxSteps], [1056, 594, 28, 80]);
    assert.equal(first.gpuBytes, 1280 * 720 * 4);
    // Keep the sample phase fixed along each ray. The high frequency
    // erosion and its sunward probe must use the same footprint.
    const loop = march.slice(march.indexOf('float count=mix(volumeSteps'));
    assert.ok(loop.indexOf('float dither=') >= 0 && loop.indexOf('float dither=') < loop.indexOf('for('));
    assert.match(loop, /fraction\*dither/);
    assert.equal(loop.match(/atlasCloudPlume\([^;]+,fineLod/g).length, 2);
    // A flat patch must keep its coverage and depth, including when its
    // outer samples clamp to the last column of a reduced viewport.
    const resolve = overlay.material.fragmentShader;
    const weights = resolve.match(/sampleCloud=([\d.]+)\*centre\+([\d.]+)\*sides\+([\d.]+)\*corners/);
    const [centre, sides, corners] = weights.slice(1).map(Number);
    assert.ok(Math.abs(centre + 4 * (sides + corners) - 1) < 1e-6);
    assert.equal(resolve.match(/texture2D\(volumeMap,min\(uv.*?volumeUv\.zw\)\)/g).length, 9);
    const edge = overlay.material.uniforms.volumeUv.value;
    assert.equal(edge.z * allocated.width, first.width - 0.5);
    assert.equal(edge.w * allocated.height, first.height - 0.5);
    assert.equal(frame().renders, 1);
    camera.rotateY(0.25);
    assert.equal(frame().renders, 2);
    axis.rotation.x += 0.4;
    assert.equal(frame().renders, 3);
    env.update(-12);
    assert.equal(frame().renders, 4);
    env.cloudUniforms.atlasSeason.value.z += 0.1;
    assert.equal(frame().renders, 5);
    env.cloudUniforms.atlasCloudQuality.value = 0;
    const low = frame();
    assert.ok(low.width < first.width && low.steps < first.steps);
    assert.equal(low.maxSteps, low.steps);
    env.cloudUniforms.atlasCloudQuality.value = 2;
    size = [3840, 2160];
    const high = frame();
    assert.deepEqual([high.width, high.height, high.steps, high.maxSteps], [1280, 720, 36, 96]);
    assert.ok(high.maxSteps <= Number(loop.match(/for\(int i=0;i<(\d+)/)[1]));
    assert.equal(draws, 7);
    assert.equal(env.cloudTexture.version, version);
    control.value = '0';
    env.setTheme('terrain');
    assert.equal(frame().visible, false);
    assert.equal(draws, 7);
    control.value = '1';
    env.setTheme('terrain');
    camera.position.z = 1.00675;
    assert.ok(Math.abs(frame().weight - 0.5) < 1e-9);
    camera.position.z = 2;
    assert.equal(frame().weight, 0);
    assert.equal(draws, 8);
    camera.position.z = 1.00675;
    env.restoreTextures();
    assert.equal(frame().renders, 9);
    for (const key of ['atlasWeatherAnchor', 'atlasWeatherLocal', 'atlasWeatherEdge', 'atlasWeatherDrift']) {
        const before = draws;
        env.cloudUniforms[key].value.x += 0.001;
        assert.equal(frame().renders, before + 1, key);
        assert.equal(frame().renders, before + 1, key);
    }
    let releases = 0;
    allocated.addEventListener('dispose', () => releases++);
    env.dispose();
    env.dispose();
    assert.equal(frame().gpuBytes, 0);
    assert.equal(releases, 1);
    assert.equal(overlay.parent, null);
});
