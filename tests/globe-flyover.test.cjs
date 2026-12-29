'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const source = require('esbuild').buildSync({
    stdin: {
        contents: `export * from '../src/globe/globe-flyover.js';
            export * from '../src/globe/globe-quality.js';
            export * from '../src/globe/globe-work.js';`,
        resolveDir: __dirname
    },
    bundle: true,
    format: 'cjs',
    platform: 'node',
    write: false
});
const mod = {};
const doc = new EventTarget();
const clock = { time: 0, now: () => clock.time };
new Function('module', 'document', 'performance', source.outputFiles[0].text)(mod, doc, clock);
const { valleyTrack, createFlyover, flightSummary, createQuality } = mod.exports;

test('山谷飞越 · 固定航线下降、转向、拉升，不随帧率或回放顺序变化', () => {
    const a = valleyTrack(0);
    const b = valleyTrack(15000);
    const c = valleyTrack(30000);
    assert.equal(a.height, 450);
    assert.equal(b.height, 52);
    assert.equal(c.height, 450);
    assert.equal(b.across, 370);
    assert.equal(c.along, 2025);
    assert.deepEqual(valleyTrack(-1), a);
    assert.deepEqual(valleyTrack(31000), c);
    let prior = a;
    for (let i = 1; i <= 900; i++) {
        const p = valleyTrack(i * (1000 / 30));
        assert.deepEqual(p, valleyTrack(i * 4 * (1000 / 120)));
        assert.ok(p.along > prior.along && p.along - prior.along < 3);
        assert.ok(Math.abs(p.height - prior.height) < 2);
        assert.ok(Math.abs(p.turn - prior.turn) < 1);
        prior = p;
    }
});

test('帧时统计 · 最慢 1% 取整帧平均耗时后换算，保留长帧', () => {
    const times = [120, ...Array(100).fill(10), 80];
    const r = flightSummary(times);
    assert.equal(r.low, 10);
    assert.equal(r.worst, 120);
    assert.equal(r.average, 85);
    assert.equal(times[1], 10);
    assert.equal(flightSummary([]), null);
    const quality = createQuality();
    quality.set('native');
    for (let i = 0; i < 80; i++) quality.sample(i * 145, true);
    assert.equal(quality.diagnostics().scale, 1);
    assert.equal(quality.profile, 1);
    quality.set('balanced');
    for (let i = 0; i < 80; i++) quality.sample(i * 145, true);
    assert.ok(quality.diagnostics().scale < 1);
});

test('山谷飞越 · 排除起点加载，记录整个航程的实际尺寸，手动接管后不再更新视点', () => {
    const abort = new AbortController();
    const flight = { active: true, visit() {}, track() {}, endTrack() {} };
    const canvas = { width: 1920, height: 1080 };
    const state = { metres: 450, regional: { loading: true }, ready: 110, requested: 110 };
    const tour = createFlyover(flight, canvas, { textContent: '飞越' }, {}, () => {}, abort.signal);
    const site = { lon: 179.99, lat: 36, bearing: 90 };
    tour.begin(site);
    for (const t of [200, 2000, 2900, 3900]) {
        clock.time = t;
        state.regional.loading = t < 2900;
        tour.rendered(state);
    }
    assert.equal(tour.stats().state, 'playing');
    for (let i = 1; i <= 900; i++) {
        clock.time = 3900 + (i * 1000) / 30;
        canvas.width = i === 299 ? 1600 : 1920;
        tour.advance();
        tour.rendered(state);
    }
    assert.equal(tour.stats().state, 'complete');
    const r = tour.stats().result;
    assert.ok(Math.abs(r.average - 30) < 1e-8);
    assert.equal(r.frames, 900);
    assert.deepEqual(r.origin, site);
    assert.notEqual(r.origin, site);
    assert.equal(r.minWidth, 1600);
    assert.equal(r.maxWidth, 1920);
    tour.begin(site);
    tour.stop();
    assert.equal(tour.advance(), false);
    assert.equal(tour.stats().result, null);
    abort.abort();
});

test('V12 固定自然航迹与帧率无关，山谷沿用原线，F 的最后一帧落在指定经纬度', () => {
    const { landscapeRoute } = mod.exports;
    assert.equal(landscapeRoute('X', 5200000), null);
    for (const radius of [5200000, 6371000]) {
        const route = landscapeRoute('F', radius);
        assert.equal(route.sample(0).height, 8000);
        assert.equal(route.sample(30000).height, 5);
        assert.equal(route.sample(30000).speed, 0);
        assert.equal(route.lon, 32.107);
        assert.ok(
            Math.abs(route.lat - (Math.atan(route.sample(30000).along / radius) * 180) / Math.PI - 40.1713) < 1e-9
        );
        assert.equal(landscapeRoute('C', radius).sample, valleyTrack);
        for (const code of ['D', 'E1', 'E2', 'F']) {
            const { sample, length } = landscapeRoute(code, radius);
            assert.deepEqual(sample(-1), sample(0));
            assert.deepEqual(sample(31000), sample(30000));
            assert.equal(sample(30000).along, length);
            for (let n = 0; n < 30000; n += 250) {
                const a = sample(n),
                    b = sample(n + 250);
                assert.ok(Object.values(a).every(Number.isFinite));
                assert.ok(b.height <= a.height && b.along >= a.along);
            }
        }
    }
});

test('V18 水岸完成装载与地形混合才起飞，独立记录准备时间和完整长帧', () => {
    const controller = new AbortController();
    const flight = { active: true, visit() {}, track() {}, endTrack() {} };
    const canvas = { width: 1920, height: 1080 };
    const tour = createFlyover(flight, canvas, { textContent: '飞越' }, {}, () => {}, controller.signal);
    const status = { metres: 430, regional: {}, settlements: { loading: 0 }, ready: 5, requested: 5 };
    clock.time = 0;
    tour.begin(mod.exports.landscapeRoute('E2', 5200000));
    function submit(t) {
        clock.time = t;
        tour.advance();
        tour.rendered(status);
    }
    submit(200);
    submit(1300);
    status.settlements = { city: 0 };
    status.riparian = { pending: true };
    submit(2400);
    status.riparian.pending = false;
    status.regional.blending = true;
    submit(3500);
    status.regional.blending = false;
    submit(4000);
    assert.equal(tour.stats().state, 'loading');
    submit(4800);
    assert.equal(tour.stats().state, 'playing');
    for (let i = 0; i <= 1495; i++) submit(4900 + 20 * i);
    const { result } = tour.stats();
    assert.equal(result.preparationMs, 4800);
    assert.equal(result.intervals[0], 100);
    assert.equal(result.worst, 100);
    assert.equal(result.ms, 30000);
    controller.abort();
});

test('V18 主线程分片输出与同步一致，已过期数据不会进入下一段', async () => {
    const { finishWork, shareWork } = mod.exports;
    const rows = [];
    function* build() {
        for (let i = 0; i < 3; i++) {
            rows.push(i);
            yield;
        }
        return rows.join(',');
    }
    const expected = finishWork(build());
    rows.length = 0;
    let tasks = 0;
    const resume = async () => {
        tasks++;
    };
    assert.equal(await shareWork(build(), () => false, 0, resume), expected);
    assert.equal(tasks, 3);
    rows.length = 0;
    await assert.rejects(
        shareWork(build(), () => true, 0, resume),
        { name: 'AbortError' }
    );
    assert.deepEqual(rows, [0]);
});

test('海崖飞越 · 预热时朝向与第一帧一致，避免起飞时改变可见范围', () => {
    const route = mod.exports.landscapeRoute('G', 5200000);
    const abort = new AbortController();
    const canvas = { width: 1920, height: 1080 };
    let opening;
    const flight = {
        active: true,
        visit(...args) {
            opening = args;
        },
        endTrack() {}
    };
    const tour = createFlyover(flight, canvas, {}, {}, () => {}, abort.signal);
    tour.begin(route);
    const first = route.sample(0);
    assert.deepEqual(opening, [route.lon, route.lat, first.height, route.bearing + first.turn, first.pitch]);
    assert.equal(tour.stats().state, 'loading');
    abort.abort();
});
