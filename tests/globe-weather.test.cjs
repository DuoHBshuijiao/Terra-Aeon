'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { buildSync } = require('esbuild');

const output = buildSync({
    stdin: {
        contents: `export * from '../src/globe/globe-weather.js';
            export {createCloudCover,cloudShadowGLSL} from '../src/globe/globe-clouds.js';
            export {createSeasonalClimate} from '../src/globe/globe-seasons.js';
            export {observeSun,solarAt} from '../src/globe/globe-motion.js';
            export {weatherVisibilityKm} from '../src/globe/globe-visibility.js';
            export {Vector3,Vector4,MathUtils} from 'three';`,
        resolveDir: __dirname
    },
    platform: 'node',
    format: 'cjs',
    bundle: true,
    write: false
});
const mod = {};
new Function('module', output.outputFiles[0].text)(mod);
const {
    createCloudCover,
    cloudShadowGLSL,
    createSeasonalClimate,
    createWeather,
    observeSun,
    solarAt,
    weatherGLSL,
    readCloudVolume,
    weatherVisibilityKm,
    Vector3,
    Vector4,
    MathUtils
} = mod.exports;

const config = { rotationPeriodHours: 24, orbitalPeriodDays: 365.242, axialTiltDegrees: 23.44, radiusKm: 5200 };
const near = (a, b, tolerance = 1e-10) => assert.ok(Math.abs(a - b) < tolerance, a + ' ≠ ' + b);
function seasons() {
    return createSeasonalClimate({
        width: 1,
        height: 1,
        air: Uint8Array.of(193, 148, 156, 108, 0, 0, 140, 152, 157, 139, 104, 120, 198, 190, 168, 100),
        surface: Uint8Array.of(0, 0, 128, 128, 0, 0, 128, 128, 102, 0, 128, 128, 225, 0, 128, 128)
    });
}
function constantCover(value = 0) {
    return { loaded: true, texture: { image: { width: 1, data: new Uint8Array(4).fill(value) } } };
}

test('天气 · 直接跳钟、倒放和跨年的六小时预报一致，读取未来不改画面时钟与纹理', async (t) => {
    const cover = createCloudCover({ seed: 111, maxTextureSize: 32 });
    const climate = seasons();
    t.after(() => {
        climate.dispose();
        cover.dispose();
    });
    await cover.ready;
    const { version, image } = cover.texture;
    for (const planet of [
        config,
        { ...config, rotationPeriodHours: 17.25, orbitalPeriodDays: 12.375, rotationDirection: 'retrograde' }
    ]) {
        const year = planet.rotationPeriodHours * planet.orbitalPeriodDays;
        const model = createWeather({ config: planet, climate, cover });
        for (const start of [year - 3.75, -1.5, year / 4 - 4, -year * 83.125]) {
            climate.update(solarAt(planet, start).phase);
            model.seek(start);
            const before = climate.diagnostics(151, 32);
            const uniforms = structuredClone(model.uniforms);
            const predicted = Array.from({ length: 7 }, (_, i) => model.sample(151, 32, i));
            assert.deepEqual(climate.diagnostics(151, 32), before);
            assert.deepEqual(structuredClone(model.uniforms), uniforms);
            assert.equal(model.diagnostics().hours, start);
            for (let i = 6; i >= 0; i--) {
                const at = start + i;
                model.seek(at);
                climate.update(solarAt(planet, at).phase);
                const actual = model.sample(151, 32);
                assert.deepEqual(actual, predicted[i]);
                assert.equal(actual.localHour, observeSun(planet, at, 151, 32).localHour);
                assert.equal(actual.east, climate.sample(151, 32).east);
                assert.equal(actual.north, climate.sample(151, 32).north);
                assert.equal(actual.visibilityKm, weatherVisibilityKm(actual.intensity, actual.snow));
                assert.equal(actual.manual, false);
            }
        }
        for (const hours of [-year, 0, year]) {
            model.seek(hours);
            for (const key of ['cloud', 'intensity', 'snow']) {
                near(model.sample(53, -5, -1e-7)[key], model.sample(53, -5, 1e-7)[key], 1e-5);
                near(model.sample(-180, -5, 5)[key], model.sample(180, -5, 5 + year)[key], 1e-8);
                near(model.sample(-61, 90)[key], model.sample(127, 90)[key]);
            }
        }
        model.dispose();
    }
    assert.equal(cover.texture.version, version);
    assert.equal(cover.texture.image, image);
});

test('天气 · 同种子真实云场可复现，气团平流和小时演化共同改变局部预报', async (t) => {
    const cover = createCloudCover({ seed: 17, maxTextureSize: 32 });
    const climate = seasons();
    const model = createWeather({ config, climate, cover });
    t.after(() => {
        model.dispose();
        climate.dispose();
        cover.dispose();
    });
    assert.equal(model.sample(0, 0), null);
    await cover.ready;
    const year = config.orbitalPeriodDays * config.rotationPeriodHours;
    model.seek(12);
    const sites = Array.from({ length: 60 }, (_, i) => i * 6 - 180);
    const forecasts = sites.map((lon) => Array.from({ length: 7 }, (_, h) => model.sample(lon, 25, h)));
    const spread = (list) => Math.max(...list) - Math.min(...list);
    assert.ok(forecasts.some((f) => spread(f.map((v) => v.cloud)) > 0.45));
    assert.ok(forecasts.some((f) => spread(f.map((v) => v.intensity)) > 0.4));
    const dry = forecasts.flat().filter((v) => v.cloud < 0.25);
    assert.ok(dry.length && dry.every((v) => v.intensity === 0));
    const other = createWeather({ config, climate, cover });
    other.seek(12);
    for (const [i, lon] of sites.entries()) assert.deepEqual(other.sample(lon, 25, 6), forecasts[i][6]);
    other.dispose();
    // A dry quarter cannot rain from even the thickest passing deck.
    model.seek(year / 4);
    assert.ok(sites.every((lon) => model.sample(lon, 25).intensity === 0));
    model.seek((3 * year) / 4);
    assert.ok(sites.some((lon) => model.sample(lon, 25).mode === 'snow'));
});

test('天气 · 线性体采样复现纹素中心和三轴环绕，地面与云图共用云量、云型与降水曲线', () => {
    const volume = { width: 2, data: Uint8Array.from({ length: 32 }, (_, i) => i * 7) };
    const sample = (x, y, z) => readCloudVolume(volume, new Vector3(x, y, z), new Vector4()).toArray();
    near(sample(0.25, 0.25, 0.25)[0], 0);
    near(sample(-0.25, 1.75, 0.75)[3], (31 * 7) / 255);
    near(sample(0, 0, 0)[0], (14 * 7) / 255);
    assert.deepEqual(sample(-0.125, 1.25, 2.375), sample(0.875, 0.25, 0.375));
    assert.ok(cloudShadowGLSL.includes(weatherGLSL));
    assert.doesNotMatch(weatherGLSL, /sampler/);
    const body = weatherGLSL.match(/vec3 atlasWeatherField\([^)]+\)\s*\{([^}]+)\}/)[1];
    const transfer = new Function(
        'smoothstep',
        'mix',
        'min',
        'max',
        'vec3',
        'synoptic',
        'cells',
        'humidity',
        'rain',
        body.replaceAll('float ', 'let ')
    ).bind(
        null,
        (lo, hi, v) => MathUtils.smoothstep(v, lo, hi),
        MathUtils.lerp,
        Math.min,
        Math.max,
        (...v) => v
    );
    const climate = seasons();
    const cover = constantCover();
    const model = createWeather({ config, climate, cover });
    const types = ['clear', 'cirrus', 'cumulus', 'stratocumulus', 'overcast', 'shower'];
    for (let n = 0; n <= 255; n++) {
        const data = cover.texture.image.data;
        data.set([n, (n * 3) % 256, (n * 7) % 256, 255 - n]);
        const [x, y, z, w] = Array.from(data, (v) => v / 255);
        const cell = { x, y, z, w };
        const [cloud, type, intensity] = transfer(cell, cell, 193 / 255, 148 / 255);
        const site = model.sample(-125, -22);
        near(site.cloud, cloud);
        near(site.intensity, intensity < 0.025 ? 0 : intensity);
        assert.equal(site.cloudType, types[Math.round(type)]);
    }
    model.dispose();
    climate.dispose();
});

test('天气 · 湿冷区能下雪，干冷区保持无雪，湿热区的阴天也有降水间歇', () => {
    const cover = constantCover(170);
    const air = new Uint8Array(16);
    const surface = new Uint8Array(16).fill(255);
    const climate = createSeasonalClimate({ width: 1, height: 1, surface, air });
    const model = createWeather({ config, climate, cover });
    const point = () => model.sample(0, 51);
    // The same frozen surface and updraft with different seasonal inputs.
    air.set([39, 33, 128, 128]);
    assert.equal(point().intensity, 0);
    air.set([39, 137, 128, 128]);
    assert.equal(point().mode, 'snow');
    assert.ok(point().intensity > 0.5);
    let prior = 0;
    for (let j = 0; j < 256; j++) {
        air[0] = j;
        const rate = point().intensity;
        assert.ok(rate >= prior - 1e-12);
        prior = rate;
    }
    surface.fill(0);
    air.set([225, 220, 128, 128]);
    cover.texture.image.data.set([222, 119, 185, 87]);
    assert.equal(point().mode, 'overcast');
    assert.equal(point().intensity, 0);
    cover.texture.image.data[3] = 230;
    assert.ok(point().intensity > 0.5 && point().snow === 0);
    model.dispose();
    climate.dispose();
});

test('天气 · 渐变后按 2.5% 门槛统一判定雨雪现象、粒子强度和能见度', () => {
    const model = createWeather({ config, cover: constantCover() });
    model.setLocal(0, 0, 'overcast', 1, 0);
    model.tick(3000);
    model.setLocal(0, 0, 'rain', 0.16, 3000);
    model.tick(3749);
    const before = model.sample(0, 0);
    assert.equal(before.intensity, 0);
    assert.notEqual(before.mode, 'rain');
    assert.equal(before.visibilityKm, weatherVisibilityKm(0, 0));
    // smoothstep(0.25) * 0.16 = 0.025 exactly at a quarter of the fade.
    model.tick(3750);
    const onset = model.sample(0, 0, 3);
    assert.equal(onset.mode, 'rain');
    assert.equal(onset.intensity, 0.025);
    assert.equal(onset.visibilityKm, weatherVisibilityKm(0.025, 0));
    assert.ok(Math.abs(onset.cloud - before.cloud) < 0.001);
    model.dispose();
});

test('天气 · 先起低云再降水，雨雪互转不断流，晴空和卷云下先停雨再散云', () => {
    const cover = constantCover();
    const climate = seasons();
    const model = createWeather({ config, cover, climate });
    const formula = weatherGLSL.match(/blended\.z \*= ([^;]+);/)[1];
    const factor = new Function('smoothstep', 'blended', 'return ' + formula).bind(null, (lo, hi, v) =>
        MathUtils.smoothstep(v, lo, hi)
    );
    const at = (ms) => {
        model.tick(ms);
        return model.sample(0, 0);
    };
    model.setLocal(0, 0, 'shower', 1, 0);
    const early = at(620);
    assert.ok(early.cloud > 0.09 && early.cloud < 0.12);
    assert.equal(early.intensity, 0);
    for (let ms = 630; ms <= 3000; ms += 10) {
        const point = at(ms);
        const weight = model.uniforms.atlasWeatherAnchor.value.w;
        const rate = weight * factor({ x: point.cloud, y: 5 * weight });
        near(point.intensity, rate >= 0.025 ? rate : 0);
        if (point.cloud < 0.35 || ['clear', 'cirrus'].includes(point.cloudType)) assert.equal(point.intensity, 0);
    }
    assert.equal(at(3000).mode, 'shower');
    model.setLocal(0, 0, 'snow', 0.8, 3000);
    for (let ms = 3000; ms <= 6000; ms += 50) {
        const point = at(ms);
        assert.ok(point.intensity >= 0.8);
        if (ms === 4500) assert.ok(point.snow > 0 && point.snow < 1);
    }
    model.setLocal(0, 0, 'cirrus', 1, 6000);
    const clearing = at(8380);
    assert.ok(clearing.cloud > 0.35);
    assert.equal(clearing.intensity, 0);
    assert.equal(at(9000).mode, 'cirrus');
    model.setLocal(0, 0, 'rain', 1, 9000);
    assert.equal(at(9620).intensity, 0);
    assert.equal(at(12000).mode, 'rain');
    model.setLocal(0, 0, 'auto', 1, 12000);
    const late = at(14380);
    assert.ok(late.cloud > 0 && late.intensity === 0);
    assert.equal(at(15000).mode, 'clear');
    // Reverse the roles. Here the automatic field is the wet endpoint.
    cover.texture.image.data.fill(210);
    assert.ok(at(15000).intensity > 0.5);
    model.setLocal(0, 0, 'clear', 1, 15000);
    const ending = at(17380);
    assert.ok(ending.cloud > 0 && ending.intensity === 0);
    assert.equal(at(18000).mode, 'clear');
    model.setLocal(0, 0, 'auto', 1, 18000);
    const returning = at(18620);
    assert.ok(returning.cloud > 0 && returning.intensity === 0);
    assert.ok(at(21000).intensity > 0.5);
    model.dispose();
    climate.dispose();
});

test('天气 · 手动天气在暂停时平滑切换，冷暖降水相态、清空和中断不跳变', () => {
    const model = createWeather({ config, cover: constantCover() });
    const point = () => model.sample(4, 0);
    const natural = point();
    assert.equal(natural.mode, 'clear');
    model.setLocal(4, 0, 'snow', 0.8, 0);
    assert.deepEqual(point(), natural);
    assert.equal(model.tick(750), true);
    assert.equal(point().intensity, 0);
    assert.equal(point().snow, 1);
    model.tick(1500);
    assert.ok(point().intensity > 0 && point().intensity < 0.4);
    const half = point();
    model.setLocal(4, 0, 'rain', 0.65, 1500);
    assert.deepEqual(point(), half);
    model.tick(3000);
    assert.ok(point().snow > 0 && point().snow < 1);
    assert.equal(model.tick(4500), false);
    assert.equal(point().snow, 0);
    assert.equal(point().intensity, 0.65);
    assert.equal(model.diagnostics().hours, 0);
    let now = 5000;
    for (const mode of ['cirrus', 'cumulus', 'stratocumulus', 'overcast', 'shower', 'rain', 'snow', 'clear']) {
        assert.equal(model.setLocal(4, 0, mode, 0.1, now), true);
        now += 3000;
        assert.equal(model.tick(now), false);
        assert.equal(point().mode, mode);
        assert.equal(point().manual, true);
        assert.equal(point().intensity, ['shower', 'rain', 'snow'].includes(mode) ? 0.1 : 0);
        assert.equal(point().cloud, model.uniforms.atlasWeatherLocal.value.x);
    }
    model.setLocal(4, 0, 'rain', 1, now);
    model.tick(now + 3000);
    model.setLocal(60, -25, 'auto', 1, now + 3000);
    model.tick(now + 4500);
    near(point().intensity, 0.25);
    model.tick(now + 6000);
    assert.deepEqual(point(), natural);
    assert.equal(model.diagnostics().anchor, null);
});

test('天气 · 球面锚点按公里跨日界线和极点衰减，移到新地点时只保留一个核心', () => {
    for (const radiusKm of [1500, 6371, 11000]) {
        const model = createWeather({ config: { ...config, radiusKm }, cover: constantCover() });
        const east = (km) => model.sample(-180 + MathUtils.radToDeg(km / radiusKm), 0, 6);
        model.setLocal(180, 0, 'rain', 1, 0);
        model.tick(3000);
        model.seek(5981.25);
        assert.equal(east(74).intensity, 1);
        assert.ok(east(90).intensity > east(130).intensity && east(130).intensity > east(170).intensity);
        assert.ok(east(170).manual && east(170).cloud > 0 && east(170).intensity === 0);
        assert.equal(east(191).manual, false);
        assert.equal(east(191).intensity, 0);
        model.setLocal(5, 90, 'shower', 0.9, 3100);
        assert.deepEqual(model.diagnostics().anchor, { lon: 5, lat: 90 });
        model.tick(3800);
        assert.ok(east(0).intensity < 1 && east(0).intensity > 0);
        assert.equal(model.sample(5, 90).manual, false);
        model.tick(4600);
        assert.equal(east(0).manual, false);
        assert.equal(model.sample(5, 90).manual, false);
        model.tick(6100);
        assert.equal(model.sample(-137, 89.8).intensity, 0.9);
        assert.equal(east(0).manual, false);
        assert.equal(model.setLocal(0, 0, 'invalid', 1, 6200), false);
        assert.equal(model.setLocal(0, 99, 'rain', 1, 6200), false);
        assert.equal(model.setLocal(0, 0, 'snow', NaN, 6200), false);
        model.dispose();
        model.dispose();
        assert.equal(model.tick(9000), false);
        assert.equal(model.sample(5, 90), null);
        assert.equal(model.diagnostics().anchor, null);
        assert.equal(model.uniforms.atlasWeatherAnchor.value.w, 0);
    }
});
