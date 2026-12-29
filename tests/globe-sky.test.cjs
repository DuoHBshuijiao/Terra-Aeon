'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const esbuild = require('esbuild');

const output = esbuild.buildSync({
    stdin: {
        contents: `export { aerialGLSL, skylightGLSL, setAtlasSkylight, createAerosolSampler, updateSky } from '../src/globe/globe-sky.js';
            export { createSeasonalClimate } from '../src/globe/globe-seasons.js';
            export { createGlobeEnvironment, cloudShadowGLSL } from '../src/globe/globe-environment.js';
            export { createTerrainMaterial } from '../src/globe/globe-terrain-material.js';
            export { Scene, Group, PerspectiveCamera, Vector3, Vector4, LessEqualDepth } from 'three';`,
        resolveDir: __dirname
    },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node'
});
const mod = {};
const control = { value: '1' };
new Function('module', 'window', 'document', output.outputFiles[0].text)(
    mod,
    { devicePixelRatio: 1 },
    {
        getElementById: (id) => (id === 'globe-clouds' ? control : null)
    }
);
const {
    aerialGLSL,
    skylightGLSL,
    setAtlasSkylight,
    createAerosolSampler,
    createSeasonalClimate,
    updateSky,
    createGlobeEnvironment,
    cloudShadowGLSL,
    createTerrainMaterial,
    Scene,
    Group,
    PerspectiveCamera,
    Vector3,
    Vector4,
    LessEqualDepth
} = mod.exports;

test('海面 · 分块原点与气候时钟回绕保持采样相位，近景毛细波按像素足迹衰减', () => {
    const { material } = createTerrainMaterial({ overlay: { uniforms: {} } });
    const shader = material.fragmentShader;
    const waves = shader.slice(shader.indexOf('vec3 atlasWaveSlope('), shader.indexOf('return tilt;'));
    assert.match(shader, /atlasWaveSlope\(soilPoint,\s*sx,\s*sy,\s*channelCover\)/);
    assert.match(waves, /phase=atlasLocalFlow\.w/);
    assert.equal(waves.match(/textureGrad\(atlasCloudCover,/g).length, 3);
    // One weather-clock cycle and one tile-origin wrap must both advance
    // by whole periods of the shared 3D texture along each sample axis.
    const coefficients = (s) => s.split(',').map(Number);
    const flow = [...waves.matchAll(/phase\*vec3\(([^)]+)\)/g)].flatMap((m) => coefficients(m[1]));
    assert.equal(flow.length, 9);
    assert.ok(flow.every(Number.isInteger));
    const frame = coefficients(waves.match(/chopFrame=mat3\(([^)]+)\)/)[1]);
    const swell = Number(waves.match(/atlasCloudCover,p\*([\d.]+)/)[1]);
    const short = Number(waves.match(/atlasCloudCover,([\d.]+)\*p/)[1]);
    assert.equal(frame.length, 9);
    assert.ok([swell, short, ...frame].every((n) => Number.isInteger(n * 8)));
    const limit = Number(waves.match(/if\(footprint<([\d.]+)/)[1]);
    const [, low, high] = waves.match(/smoothstep\(([\d.]+),([\d.]+),footprint\)/);
    assert.ok(limit > Number(low) && limit === Number(high));
    assert.match(shader, /atlasSurfaceSky\(radial,reflect\(-view,mirror\),sun,uv,fine\)/);
    material.dispose();
});

test('天光 · 阴影保留冷色天空光，昼夜连续，晨昏同高度读数相同', () => {
    const out = new Vector3();
    assert.equal(setAtlasSkylight(out, 1), out);
    const noon = out.clone();
    const night = setAtlasSkylight(out, -1).clone();
    const horizon = setAtlasSkylight(out, 0).clone();
    assert.ok(noon.z > noon.y && noon.y > noon.x);
    assert.ok(noon.length() > horizon.length() && horizon.length() > 10 * night.length());
    assert.ok(night.x > 0);
    for (let i = -1000; i < 1000; i++) {
        const prior = setAtlasSkylight(out, i / 1000).clone();
        assert.ok(setAtlasSkylight(out, (i + 1) / 1000).distanceTo(prior) < 0.002);
    }
    assert.deepEqual(setAtlasSkylight(out, 0), horizon);
});

test('近地气溶胶 · 按旋转后的相机下方读取 P3 湿度，跨季节、日界线、极点及升空连续', () => {
    const spin = new Group();
    const position = new Vector3(1, 0, 0);
    const source = { width: 4, height: 1, surface: new Uint8Array(64), air: new Uint8Array(64) };
    // First quarter has a dry west and wet east. Reverse them in the second quarter.
    source.air.fill(255, 8, 24);
    const climate = createSeasonalClimate(source);
    const sample = createAerosolSampler(spin, climate);
    const wet = sample(position.set(0, 0, -1), 0);
    const dry = sample(position.set(0, 0, 1), 0);
    assert.ok(wet > 1 && dry < 1);
    const seam = sample(position.set(-1, 0, -1e-7), 0);
    assert.ok(Math.abs(sample(position.set(-1, 0, 1e-7), 0) - seam) < 1e-5);
    assert.equal(sample(position.set(0, 1, 0), 0), 1);
    position.set(0, 0, 1);
    spin.rotation.y = Math.PI;
    assert.equal(sample(position, 0), wet);
    assert.ok(sample(position, 14) < wet && sample(position, 14) > 1);
    assert.equal(sample(position, 28), 1);
    const air = climate.uniforms.atlasAir.value;
    const version = air.version;
    climate.update(0.125);
    assert.ok(sample(position, 0) > dry && sample(position, 0) < wet);
    climate.update(0.25);
    assert.equal(sample(position, 0), dry);
    climate.update(1);
    assert.equal(sample(position, 0), wet);
    assert.equal(air.version, version);
    climate.dispose();
    assert.equal(sample(position, 0), 1);
    assert.equal(createAerosolSampler(spin, null)(position, 0), 1);
});

test('近地天空 · 观察高度保留厘米级差值，穿越云层和大气边界时连续淡出', () => {
    const params = new Vector4();
    for (const radius of [300, 6371, 12000]) {
        updateSky(params, 1 + 0.08 / (1000 * radius), radius);
        assert.ok(Math.abs(params.y * radius * 1000 - 0.08) < 1e-6);
        assert.equal(params.x, 1);
        assert.equal(params.z, 1);
        assert.equal(params.w, radius);
        for (const [distance, sky, interior] of [
            [1.00275, 1, 0.5],
            [1.003, 1, 0],
            [1.04, 1, 0],
            [1.07, 0.5, 0],
            [1.1, 0, 0]
        ]) {
            updateSky(params, distance, radius);
            assert.ok(Math.abs(params.x - sky) < 1e-10);
            assert.ok(Math.abs(params.z - interior) < 1e-10);
            updateSky(params, distance - 1e-9, radius);
            const { x, z } = params;
            updateSky(params, distance + 1e-9, radius);
            assert.ok(Math.abs(params.x - x) + Math.abs(params.z - z) < 1e-5);
        }
    }
});

test('近地天空 · 远背景保留地形深度，云影、薄雾和天空共享时间与太阳，升空后释放', async () => {
    const scene = new Scene(),
        axis = new Group(),
        spin = new Group();
    const camera = new PerspectiveCamera(62, 1.6, 0.08 / 6371000, 100);
    camera.position.set(0, 0, 1 + 2 / 6371000);
    scene.add(axis);
    axis.add(spin);
    const dayNight = { value: 0 };
    const solar = { atlasStarPosition: { value: new Vector3(10, 1, 0) }, atlasSolarDiskRadius: { value: 0.00465 } };
    const env = createGlobeEnvironment({
        scene,
        axis,
        spin,
        camera,
        mount: { clientHeight: 900 },
        identity: 'test',
        config: { seed: 12, radiusKm: 6371, rotationPeriodHours: 24, orbitalPeriodDays: 365.25 },
        solar,
        dayNight,
        ring: {},
        maxTextureSize: 16,
        draw() {}
    });
    await env.ready;
    const sky = spin.getObjectByName('main-world-sky');
    const shell = spin.getObjectByName('main-world-clouds');
    const volume = spin.getObjectByName('main-world-volume');
    const { material } = createTerrainMaterial(
        {
            spin,
            overlay: { uniforms: {} },
            terrainUniforms: { ...solar, ...env.cloudUniforms, atlasDayNight: dayNight }
        },
        camera
    );
    assert.ok(sky.visible && !shell.visible && env.diagnostics().cloudVisible);
    assert.ok(!sky.frustumCulled && sky.material.depthTest && !sky.material.depthWrite);
    assert.equal(sky.material.depthFunc, LessEqualDepth);
    assert.ok(sky.renderOrder < shell.renderOrder);
    assert.match(sky.material.vertexShader, /gl_Position = vec4\(position.xy,1\.,1\.\)/);
    assert.ok(sky.material.fragmentShader.includes(aerialGLSL));
    assert.ok(sky.material.fragmentShader.includes(cloudShadowGLSL));
    assert.ok(material.fragmentShader.includes(aerialGLSL));
    assert.ok(material.fragmentShader.includes(skylightGLSL));
    assert.doesNotMatch(aerialGLSL, /sampler|texture\s*\(|for\s*\(/);
    assert.equal(env.diagnostics().aerosol, 1);
    assert.match(sky.material.fragmentShader, /atlasCloudLayer\(uv,q,bodySun,0\.,tint\)/);
    for (const mesh of [sky, shell]) {
        const shader = mesh.material.fragmentShader;
        assert.match(shader, /atlasCirrus\(radial,velocity,atlasCirrusCover\(weather.x,weather.y\)\)/);
        assert.match(shader, /density\+\(1\.-density\)\*high/);
        const main = shader.slice(shader.indexOf('void main()'));
        assert.doesNotMatch(main, /atlasVolumeWeight/);
    }
    // The background and the depth-tested volume resolve share the
    // distant overcast. The fragment-only cirrus path must stay separate.
    for (const mesh of [sky, volume]) {
        assert.match(mesh.material.vertexShader, /cloudCeiling = atlasCloudCeiling\(/);
        assert.doesNotMatch(mesh.material.vertexShader, /dFdx|dFdy/);
        assert.match(mesh.material.fragmentShader, /atlasOvercastHaze\(day\),cloudCeiling.x/);
    }
    assert.match(volume.material.fragmentShader, /float leak=.*1\.-cloudCeiling.x/);
    assert.match(sky.material.vertexShader, /localStar = normalize\(atlasStarPosition\) \* mat3\(modelMatrix\)/);
    assert.equal(env.diagnostics().cloudDetail, 1);
    for (const key of [
        'atlasStarPosition',
        'atlasSolarDiskRadius',
        'atlasDayNight',
        'atlasSkyParams',
        'atlasAerosol',
        'atlasCloudOpacity',
        'atlasAir',
        'atlasSeason',
        'atlasCloudFlow',
        'atlasCloudQuality',
        'atlasCloudDetail',
        'atlasCloudCover',
        'atlasWeatherAnchor',
        'atlasWeatherLocal',
        'atlasWeatherEdge',
        'atlasWeatherDrift'
    ]) {
        assert.ok(sky.material.uniforms[key]);
        assert.equal(sky.material.uniforms[key], shell.material.uniforms[key]);
        assert.equal(sky.material.uniforms[key], volume.material.uniforms[key]);
        assert.equal(sky.material.uniforms[key], material.uniforms[key]);
    }
    const { version } = env.cloudTexture;
    for (const tier of [0, 2, 1]) {
        material.uniforms.atlasCloudQuality.value = tier;
        env.refresh();
        assert.equal(env.diagnostics().cloudQuality, tier);
        assert.equal(env.diagnostics().cloudDetail, 1);
        assert.equal(env.diagnostics().addedDraws, 2);
    }
    const origin = env.cloudUniforms.atlasCloudFlow.value.clone();
    env.update(-6);
    assert.ok(!origin.equals(sky.material.uniforms.atlasCloudFlow.value));
    env.update(0);
    assert.ok(origin.equals(sky.material.uniforms.atlasCloudFlow.value));
    assert.equal(env.cloudTexture.version, version);
    control.value = '0.32';
    env.setTheme('terrain');
    assert.equal(sky.material.uniforms.atlasCloudOpacity.value, 0.32);
    control.value = '0';
    env.setTheme('terrain');
    assert.ok(sky.visible && !env.diagnostics().cloudVisible);
    control.value = '1';
    env.setTheme('terrain');
    dayNight.value = 1;
    camera.position.setLength(1.07);
    env.refresh();
    assert.ok(sky.visible && shell.visible && env.diagnostics().atmosphereVisible);
    assert.equal(env.diagnostics().cloudDetail, 0);
    camera.position.setLength(2.5);
    env.refresh();
    assert.ok(!sky.visible && shell.visible);
    let releases = 0;
    for (const resource of [sky.geometry, sky.material]) resource.addEventListener('dispose', () => releases++);
    env.dispose();
    env.dispose();
    assert.equal(releases, 2);
    assert.equal(sky.parent, null);
    material.dispose();
});
