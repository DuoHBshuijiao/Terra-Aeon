'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');
const mod = {};
const source = buildSync({
    stdin: {
        contents: `export {createPrecipitation, precipitationPotential} from '../src/globe/globe-precipitation.js';
                   export {weatherVisibilityKm,precipitationExtinction} from '../src/globe/globe-visibility.js';
                   export {createSeasonalClimate} from '../src/globe/globe-seasons.js';
                   export {createCloudCover,cloudClock} from '../src/globe/globe-clouds.js';
                   export {Group,Vector3,Vector4,CustomBlending,ZeroFactor,OneFactor} from 'three';`,
        resolveDir: __dirname
    },
    platform: 'node',
    bundle: true,
    write: false,
    format: 'cjs'
});
new Function('module', source.outputFiles[0].text)(mod);
const {
    createPrecipitation,
    precipitationPotential,
    weatherVisibilityKm,
    precipitationExtinction,
    createSeasonalClimate,
    createCloudCover,
    cloudClock,
    Group,
    Vector3,
    Vector4
} = mod.exports;

function fixture() {
    const up = new Vector3(1, 0, 0);
    const camera = new Group();
    camera.position.copy(up).multiplyScalar(1 + 4 / 5200000);
    const climate = createSeasonalClimate({
        width: 1,
        height: 1,
        surface: new Uint8Array([0, 0, 128, 128, 0, 0, 128, 128, 100, 0, 128, 128, 211, 0, 128, 128]),
        air: new Uint8Array([222, 230, 152, 120, 0, 0, 128, 128, 224, 231, 140, 124, 213, 227, 144, 136])
    });
    const volume = new Uint8Array(4 * 8 ** 3).fill(215);
    const clock = cloudClock({ rotationPeriodHours: 24, orbitalPeriodDays: 365.242, radiusKm: 5200 });
    const u = {
        ...climate.uniforms,
        atlasTerrain: { value: 1 },
        atlasDayNight: { value: 1 },
        atlasStarPosition: { value: up.clone() },
        atlasCloudReady: { value: 1 },
        atlasCloudOpacity: { value: 1 },
        atlasCloudDeck: { value: new Vector4(2.38, 3.45, 3.72, 5200) },
        atlasCloudFlow: { value: clock.flow },
        atlasLocalFlow: { value: clock.local },
        atlasCloudCover: { value: { image: { width: 8, data: volume } } }
    };
    const spin = new Group();
    const celestial = { spin, terrainUniforms: u, climateStats: climate.diagnostics };
    const rain = createPrecipitation({ celestial, terrain: { radiusKm: 5200, seed: 111 }, camera });
    const mesh = spin.getObjectByName('surface-precipitation');
    const update = (now = 0, quality = 2) => rain.update(up, 4, true, 1, quality, now);
    return { rain, up, camera, spin, climate, clock, u, volume, mesh, update };
}

test('近地降水 · 需要同时具备凝结潜力、湿度和实际云柱，雪盖不能单独触发降雪', () => {
    const { rain, climate, volume, update, u } = fixture();
    assert.equal(precipitationPotential(null).strength, 0);
    const weather = climate.sample(0, 0);
    for (const key of ['condensation', 'humidity']) {
        assert.equal(precipitationPotential({ ...weather, [key]: 0, snow: 1 }).strength, 0);
    }
    assert.equal(update(), true);
    assert.equal(rain.diagnostics().snow, 0);
    assert.ok(rain.diagnostics().cloud > 0.9);
    climate.update(0.25);
    assert.equal(update(), false);
    climate.update(0.5);
    assert.equal(update(), true);
    assert.ok(rain.diagnostics().snow > 0 && rain.diagnostics().snow < 1);
    climate.update(0.75);
    assert.equal(update(), true);
    assert.equal(rain.diagnostics().snow, 1);
    volume.fill(0);
    assert.equal(update(), false);
    volume.fill(215);
    for (const flag of ['atlasCloudReady', 'atlasClimateReady', 'atlasCloudOpacity', 'atlasTerrain']) {
        u[flag].value = 0;
        assert.equal(update(), false);
        u[flag].value = 1;
    }
    for (const mode of [1, 2, 3, 4]) {
        climate.setView(mode);
        assert.equal(update(), false);
    }
    climate.setView(0);
    assert.equal(update(), true);
    rain.dispose();
    climate.dispose();
});

test('局地天气 · 视程连续响应雨雪强度，消光只加局地降水一次', () => {
    assert.equal(weatherVisibilityKm(0, 1), 30);
    assert.equal(precipitationExtinction(30), 0);
    assert.equal(precipitationExtinction(80), 0);
    for (const snow of [0, 0.5, 1]) {
        let previous = 30;
        for (let i = 1; i <= 100; i++) {
            const strength = i / 100;
            const visibility = weatherVisibilityKm(strength, snow);
            assert.ok(visibility < previous && visibility > 0);
            const expected = (0.0018 + 0.002 * snow) * strength;
            assert.ok(Math.abs(precipitationExtinction(visibility) - expected) < 1e-12);
            previous = visibility;
        }
    }
});

test('局地天气 · 直接采用强度、雨雪比例与风，云柱和昼夜不会重复削弱雨雪', (t) => {
    const { rain, up, climate, mesh, u, volume, update } = fixture();
    t.after(() => {
        rain.dispose();
        climate.dispose();
    });
    climate.update(0.25);
    volume.fill(0);
    u.atlasClimateReady.value = u.atlasCloudReady.value = u.atlasCloudOpacity.value = 0;
    assert.equal(update(), false);
    const sample = { mode: 'manual', intensity: 0.64, snow: 0.4, cloud: 0.82, east: 2, north: -4, visibilityKm: 1.1 };
    const show = (weather = sample, metres = 4, on = true) => rain.update(up, metres, on, 1, 1, 150, weather);
    assert.ok(show());
    const stats = rain.diagnostics();
    assert.equal(stats.mode, sample.mode);
    assert.equal(stats.snow, sample.snow);
    assert.equal(stats.intensity, sample.intensity);
    assert.equal(stats.visibilityKm, sample.visibilityKm);
    assert.equal(stats.cloud, sample.cloud);
    assert.equal(stats.instances, 32768);
    const { dropVelocity, light, particleShape } = mesh.material.uniforms;
    assert.ok(dropVelocity.value.distanceTo(new Vector3(-7.4, -2.8, -1.4)) < 1e-9);
    const shape = particleShape.value.toArray();
    const sunlight = light.value;
    u.atlasStarPosition.value.negate();
    assert.ok(show());
    assert.ok(light.value < 0.1 * sunlight);
    assert.equal(rain.diagnostics().intensity, stats.intensity);
    assert.deepEqual(particleShape.value.toArray(), shape);
    assert.ok(show({ ...sample, mode: 'auto', visibilityKm: undefined }, 161));
    assert.ok(particleShape.value.toArray().every((value, i) => value < shape[i]));
    assert.equal(rain.diagnostics().intensity, 0.32);
    assert.equal(rain.diagnostics().altitudeWeight, 0.5);
    assert.equal(rain.diagnostics().visibilityKm, weatherVisibilityKm(0.64, 0.4));
    assert.equal(show(sample, 240), false);
    assert.equal(show(sample, 3, false), false);
    for (const change of [{ intensity: 0 }, { snow: NaN }, { east: Infinity }, { intensity: -1 }]) {
        assert.equal(show({ ...sample, ...change }), false);
    }
    assert.equal(rain.diagnostics().visibilityKm, 0);
    assert.equal(rain.diagnostics().instances, 0);
    volume.fill(215);
    u.atlasClimateReady.value = u.atlasCloudReady.value = u.atlasCloudOpacity.value = 1;
    climate.update(0);
    assert.ok(update());
    assert.deepEqual(particleShape.value.toArray(), [0.34, 1, 1, 1]);
    assert.equal(mesh.material.uniforms.rainWind.value.w, 0);
    assert.equal(rain.diagnostics().visibilityKm, 0);
    climate.setView(3);
    assert.equal(show(), false);
});

test('局地天气 · 近雨与远雨沿同一风向，镜头移过两层边界时均保持世界坐标', (t) => {
    const { rain, up, mesh, climate, camera } = fixture();
    t.after(() => {
        rain.dispose();
        climate.dispose();
    });
    const sample = { mode: 'rain', intensity: 1, snow: 0, east: 6, north: -2 };
    const run = (i) => rain.update(up, 4, true, 1, 1, i * 100, sample);
    assert.ok(run(0));
    const { rainOrigin, mistOrigin, rainWind, dropVelocity } = mesh.material.uniforms;
    assert.deepEqual(
        rainWind.value.toArray().map((n) => n + 0),
        [0, -2, -6, 1]
    );
    const near = rainOrigin.value.clone();
    const far = mistOrigin.value.clone();
    for (let i = 1; i <= 100; i++) assert.ok(run(i));
    const travel = dropVelocity.value.clone().multiplyScalar(10);
    camera.position.z += 65 / 5200000;
    up.copy(camera.position).normalize();
    run(100);
    travel.z -= 65;
    for (const [start, end, span] of [
        [near, rainOrigin.value, 32],
        [far, mistOrigin.value, 64]
    ]) {
        const delta = end.clone().sub(start).sub(travel);
        for (const d of delta) assert.ok(Math.abs(d - span * Math.round(d / span)) < 1e-6);
    }
    assert.equal(rain.diagnostics().instances, 32768);
});

test('近地降水 · 雨随风和重力移动，旋转相机不拖走粒子，平移不在周期边界跳变', () => {
    const { rain, up, mesh, camera, climate, update } = fixture();
    const { rainOrigin, snowOrigin, dropVelocity } = mesh.material.uniforms;
    assert.ok(update());
    assert.ok(mesh.material.depthTest && !mesh.material.depthWrite && mesh.material.transparent);
    assert.equal(mesh.material.blending, mod.exports.CustomBlending);
    assert.equal(mesh.material.blendSrcAlpha, mod.exports.ZeroFactor);
    assert.equal(mesh.material.blendDstAlpha, mod.exports.OneFactor);
    const initial = rainOrigin.value.clone();
    camera.rotation.y = Math.PI * 0.78;
    update();
    assert.deepEqual(rainOrigin.value, initial);
    assert.ok(dropVelocity.value.distanceTo(new Vector3(-7.4, -0.9, -2.7)) < 1e-10);
    for (let i = 1; i <= 50; i++) update(i * 100);
    // At the equator east is -Z and north is +Y. The rain crosses
    // one complete 32 m box in five seconds, snow falls more slowly.
    const wrap = (x) => x - 32 * Math.round(x / 32);
    assert.ok(Math.abs(wrap(rainOrigin.value.x - initial.x) - wrap(-7.4 * 5)) < 1e-7);
    assert.ok(Math.abs(wrap(snowOrigin.value.x - initial.x) + 1.17 * 5) < 1e-7);
    const prev = rainOrigin.value.clone();
    camera.position.z += 2 / 5200000;
    up.copy(camera.position).normalize();
    update(5000);
    assert.ok(Math.abs(wrap(rainOrigin.value.z - prev.z) + 2) < 1e-7);
    rain.dispose();
    climate.dispose();
});

test('近地降水 · 关云、退出、飞越云顶与专题隐藏，夜间亮度和低档实例数降低，重复释放无残留', () => {
    const { rain, up, spin, mesh, u, climate, update, camera } = fixture();
    update();
    const day = mesh.material.uniforms.light.value;
    const peak = rain.diagnostics();
    assert.equal(peak.gpuBytes, 60);
    u.atlasStarPosition.value.negate();
    update(20, 0);
    assert.ok(day > mesh.material.uniforms.light.value * 5);
    assert.ok(rain.diagnostics().instances < peak.instances);
    assert.ok(rain.diagnostics().intensity < peak.intensity);
    u.atlasCloudOpacity.value = 0.32;
    u.atlasDayNight.value = 0;
    update(40);
    assert.ok(rain.diagnostics().intensity < peak.intensity);
    assert.equal(rain.update(up, 4, false), false);
    assert.equal(rain.update(up, 245, true), false);
    camera.position.setLength(1 + 6 / 5200);
    assert.equal(update(), false);
    camera.position.setLength(1 + 4 / 5200000);
    assert.equal(update(), true);
    rain.reset();
    assert.equal(mesh.visible, false);
    assert.equal(rain.diagnostics().instances, 0);
    assert.ok(update());
    rain.dispose();
    rain.dispose();
    assert.equal(rain.diagnostics().gpuBytes, 0);
    assert.equal(spin.children.length, 0);
    assert.equal(update(), false);
    climate.dispose();
});

test('近地降水 · 固定季节时使用真实平流噪声，云隙停雨，全年时钟回卷连续', async () => {
    const { rain, clock, climate, u, update } = fixture();
    const clouds = createCloudCover({ seed: 111 });
    await clouds.ready;
    u.atlasCloudCover.value = clouds.texture;
    const year = 24 * 365.242;
    let showers = 0;
    for (let i = 0; i < 120; i++) {
        clock.seek(i / 12);
        update();
        const first = rain.diagnostics().intensity;
        if (first > 0) showers++;
        clock.seek(year + i / 12);
        update();
        assert.ok(Math.abs(rain.diagnostics().intensity - first) < 1e-6);
    }
    assert.ok(showers > 0 && showers < 120, String(showers));
    clouds.dispose();
    rain.dispose();
    climate.dispose();
});
