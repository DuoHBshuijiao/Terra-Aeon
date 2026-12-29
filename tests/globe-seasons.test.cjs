'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const esbuild = require('esbuild');
const mod = {};
const output = esbuild.buildSync({
    stdin: {
        contents: `export * from '../src/globe/globe-seasons.js';
            export {solarAt, observeSun} from '../src/globe/globe-motion.js';
            export {createCalendar} from '../src/globe/globe-calendar.js';
            export {createGlobeCache} from '../src/globe/globe-cache.js';`,
        resolveDir: __dirname
    },
    platform: 'node',
    format: 'cjs',
    write: false,
    bundle: true
});
new Function('module', output.outputFiles[0].text)(mod);
const { createSeasonalClimate, solarAt, observeSun, seasonWeights, seasonGLSL, createCalendar, createGlobeCache } =
    mod.exports;

function fixture() {
    const surface = new Uint8Array(64),
        air = new Uint8Array(64);
    for (let season = 0; season < 4; season++)
        for (let i = 0; i < 4; i++) {
            const o = season * 16 + i * 4;
            surface.set([season * 60 + i * 10, 255 - season * 60, 128 + season * 20, 128 - season * 30], o);
            air.set([34 + i, 128, 128 + season * 4, 116 + i * 4], o);
        }
    return { width: 2, height: 2, surface, air };
}
test('P3 · 春分原点与 P0 一致，异星自转、公转、小数年、逆行和倒放不改变气候相位', () => {
    const climate = createSeasonalClimate(fixture());
    for (const [rotationPeriodHours, orbitalPeriodDays, rotationDirection, axialTiltDegrees] of [
        [24, 365.242, 'prograde', 23.44],
        [96, 60, 'retrograde', 90],
        [17.25, 35.1, 'retrograde', 0]
    ]) {
        const config = { rotationPeriodHours, orbitalPeriodDays, rotationDirection, axialTiltDegrees };
        for (const quarter of [0, 1, 2, 3, 4, 2, 1, 0, -1, -2, -3, -4]) {
            const solar = solarAt(config, rotationPeriodHours * orbitalPeriodDays * (quarter / 4));
            climate.update(solar.phase);
            const idx = (quarter + 4) % 4;
            assert.deepEqual(climate.diagnostics().weights, [idx, (idx + 1) % 4, 0]);
            const sample = climate.sample(-90, 45);
            assert.equal(sample.snow, (idx * 60) / 255);
            assert.equal(sample.east, idx);
        }
    }
    assert.deepEqual(seasonWeights(-1e-20), [0, 1, 0]);
    assert.deepEqual(seasonWeights(-0.125), [3, 0, 0.5]);
    climate.update(0.875);
    assert.equal(climate.sample(-90, 45).snow, 90 / 255);
    climate.update(1 - 1e-8);
    assert.ok(climate.sample(-90, 45).snow < 1e-12);
});
test('P3 · 锁定当地太阳时时，季节权重使用求解后的同一时刻，反向跨年可复现', () => {
    const cfg = {
        rotationPeriodHours: 24,
        orbitalPeriodDays: 365.242,
        rotationDirection: 'retrograde',
        axialTiltDegrees: 23.44
    };
    const calendar = createCalendar(cfg, 0);
    const climate = createSeasonalClimate(fixture());
    const site = { lon: 85, lat: 35 };
    const values = new Map();
    for (const day of [278, 76, 0, -1, -110, 0, 76, 278]) {
        assert.ok(calendar.seek(day * 24, site, 12));
        const { localHour } = observeSun(cfg, calendar.hours, site.lon, site.lat);
        assert.ok(Math.abs(localHour - 12) < 1e-7);
        climate.update(solarAt(cfg, calendar.hours).phase);
        const value = climate.diagnostics(site.lon, site.lat);
        assert.deepEqual(value.weights, seasonWeights(calendar.hours / (365.242 * 24)));
        if (values.has(day)) assert.deepEqual(value, values.get(day));
        values.set(day, value);
    }
});
test('P3 · 全球纹理北至南，地点评估与线性采样的日界线和格心一致', () => {
    const climate = createSeasonalClimate(fixture());
    assert.deepEqual(climate.sample(-180, 45), climate.sample(180, 45));
    assert.equal(climate.sample(180, 45).snow, 5 / 255);
    assert.equal(climate.sample(90, -45).snow, 30 / 255);
    assert.equal(climate.sample(0, 0).snow, 15 / 255);
    assert.equal(climate.sample(-90, 90).north, -3);
    assert.equal(climate.sample(90, -90).north, 0);
    assert.equal(climate.sample(-90, 45).vegetation, 0);
    assert.equal(climate.sample(-90, 45).wetness, 0);
    climate.update(0.25);
    assert.equal(climate.sample(-90, 45).vegetation, 20 / 127);
    assert.equal(climate.sample(-90, 45).wetness, -30 / 127);
});

test('年均对照 · 地表四季平均包括积雪，气候与地点读数仍跟随日期', () => {
    const climate = createSeasonalClimate(fixture());
    const live = climate.diagnostics(180, 0);
    assert.equal(live.annualSurface, null);
    climate.setView(1);
    assert.equal(climate.diagnostics().annualSurface, null);
    assert.deepEqual(climate.diagnostics(180, 0).sample, live.sample);
    for (const phase of [0, 0.25, 0.5, 0.75, 0.875, -0.125]) {
        climate.update(phase);
        const { annualSurface, sample, versions } = climate.diagnostics(-180, 0);
        assert.deepEqual(annualSurface, { snow: 105 / 255, ice: 165 / 255, vegetation: 30 / 127, wetness: -45 / 127 });
        assert.deepEqual(sample, climate.sample(180, 0));
        assert.deepEqual(versions, live.versions);
    }
    climate.update(0.75);
    assert.equal(climate.diagnostics(-180, 0).sample.east, 3);
    climate.setView(0);
    assert.equal(climate.diagnostics(-180, 0).annualSurface, null);
    climate.dispose();
});

test('冰雪 · 近景冰缘保留斑块，缩远后连续回到四季覆盖率，冰川和无雪区不受扰动', () => {
    const [, params, body] = seasonGLSL.match(/float atlasFrostCover\(([^)]+)\)\s*\{([^}]+)\}/);
    const smoothstep = (lo, hi, v) => {
        const t = Math.max(0, Math.min(1, (v - lo) / (hi - lo)));
        return t * t * (3 - 2 * t);
    };
    const cover = new Function(
        'smoothstep',
        'mix',
        params.replaceAll('float ', ''),
        body.replaceAll('float ', 'let ')
    ).bind(null, smoothstep, (a, b, t) => a + (b - a) * t);
    for (const strength of [0, 0.45, 0.75, 0.9]) {
        for (const edge of [0.1, 0.5, 0.9]) {
            for (const mass of [0, 0.15, 0.4, 0.5, 0.6, 0.85, 1]) {
                let prior = cover(mass, edge, strength, 0);
                for (let j = 1; j <= 150; j++) {
                    const next = cover(mass, edge, strength, j / 100);
                    assert.ok(next >= 0 && next <= 1);
                    assert.ok(Math.abs(next - mass) <= Math.abs(prior - mass) + 1e-12);
                    assert.ok(Math.abs(next - prior) < 0.02);
                    if (mass === 0 || mass === 1 || strength === 0) assert.equal(next, mass);
                    prior = next;
                }
                assert.equal(prior, mass);
            }
        }
    }
    assert.ok(cover(0.4, 0.5, 0.75, 0.1) < 0.11);
    assert.ok(cover(0.6, 0.5, 0.9, 0.1) > 0.95);
});

test('P3 · 重访、播放和切换地表图层只改 uniform，上下文恢复才重传，释放幂等', () => {
    const original = fixture(),
        copy = structuredClone(original);
    const model = createSeasonalClimate(original);
    const surface = model.uniforms.atlasSurfaceSeason.value;
    const air = model.uniforms.atlasAir.value;
    assert.equal(surface.image.data, original.surface);
    assert.equal(air.image.data, original.air);
    assert.equal(surface.image.depth, 4);
    let n = 0;
    for (const t of [surface, air]) t.addEventListener('dispose', () => n++);
    model.update(0.65);
    const before = model.diagnostics(60, -5);
    for (let i = 0; i < 1000; i++) {
        model.setView(i % 5);
        model.update((i - 500) / 100);
    }
    model.setView(0);
    model.update(0.65);
    assert.deepEqual(model.diagnostics(60, -5), before);
    assert.deepEqual(original, copy);
    model.restore();
    assert.deepEqual(
        model.diagnostics().versions,
        before.versions.map((v) => v + 1)
    );
    model.dispose();
    model.dispose();
    model.restore();
    assert.equal(n, 2);
    assert.equal(model.diagnostics().bytes, 0);
    assert.equal(model.sample(0, 0), null);
    assert.equal(model.uniforms.atlasClimateReady.value, 0);
});
test('P3 · 缺失或损坏的两组气候数据一起回退，避免残留上一世界状态', () => {
    for (const data of [
        null,
        {},
        { ...fixture(), surface: new Uint8Array(4) },
        { ...fixture(), air: new Int8Array(64) }
    ]) {
        const climate = createSeasonalClimate(data);
        climate.update(0.25);
        climate.setView(3);
        assert.equal(climate.ready, false);
        assert.equal(climate.diagnostics().view, 0);
        assert.equal(climate.sample(0, 0), null);
        climate.dispose();
    }
});
test('P3 · 季节与体云显存仅预留一次，不随 P1 贴图工作线程倍增', () => {
    const mib = 1024 ** 2;
    const cache = createGlobeCache('', 0, 17 * mib);
    assert.equal(cache.budget().gpuBytes, (208 - 17) * mib);
    assert.equal(cache.stats().climateBytes, 17 * mib);
});
