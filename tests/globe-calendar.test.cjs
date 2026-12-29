'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const esbuild = require('esbuild');

function load(script) {
    const source = esbuild.buildSync({
        entryPoints: [require.resolve('../src/globe/' + script + '.js')],
        bundle: true,
        write: false,
        format: 'cjs',
        platform: 'node'
    });
    const mod = {};
    new Function('module', source.outputFiles[0].text)(mod);
    return mod.exports;
}

const { calendarAt, dateHours, parseHour, timeText, playbackRates, createCalendar } = load('globe-calendar');
const { observeSun } = load('globe-motion');
const { readView } = load('globe-time');
const cfg = {
    rotationPeriodHours: 24,
    orbitalPeriodDays: 365.242,
    rotationDirection: 'prograde',
    axialTiltDegrees: 23.44,
    mainRing: { enabled: false }
};

test('日期 · 反向越过春分，保留分数年首尾两个残日', () => {
    const prev = calendarAt(cfg, -1);
    assert.deepEqual([prev.year, prev.number, prev.count, prev.hour], [-1, 366, 366, 23]);
    for (const day of [6, 6.1, 24, 96]) {
        for (const days of [60, 365.242, 365.001, 1200]) {
            const world = { ...cfg, rotationPeriodHours: day, orbitalPeriodDays: days };
            for (const year of [-100, -2, -1, 0, 1, 2, 100]) {
                const start = year * (day * days);
                const first = calendarAt(world, start);
                const last = calendarAt(world, first.end - 1e-4);
                assert.deepEqual([first.year, first.number, last.year, last.number], [year, 1, year, first.count]);
                for (const date of [first, last]) {
                    for (const n of [1, 2, date.count - 1, date.count]) {
                        const shifted = calendarAt(world, dateHours(world, date, n));
                        assert.deepEqual([shifted.year, shifted.number], [year, n]);
                    }
                }
            }
        }
    }
});

test('时刻 · 日期和时刻独立，支持 96 小时日和带小数的短日', () => {
    for (const day of [6, 6.1, 24, 96]) {
        const config = { ...cfg, rotationPeriodHours: day };
        const rates = playbackRates(config);
        assert.equal(rates.get(day), '1 日');
        assert.equal(rates.get(day * 365.242), '1 年');
        for (let minute = 0; minute < day * 60; minute += 7) {
            const clock = timeText(minute / 60);
            const value = parseHour(clock, day);
            const current = calendarAt(config, -3 * day + value);
            const next = calendarAt(config, dateHours(config, current, 50));
            assert.equal(timeText(next.hour), clock);
            assert.equal(next.number, 50);
        }
    }
    assert.equal(parseHour('96:00', 96), null);
    assert.equal(parseHour('12:60', 24), null);
    assert.equal(parseHour('6：05', 6.1), 6 + 5 / 60);
});

test('固定当地太阳时 · 全年逐日、跨零倒放及后台恢复不会累积漂移', () => {
    for (const day of [6.1, 24, 96]) {
        for (const rotationDirection of ['prograde', 'retrograde']) {
            const site = { lon: 20, lat: 70 };
            const config = { ...cfg, rotationPeriodHours: day, rotationDirection };
            const time = createCalendar(config, 0);
            const noon = day / 2;
            assert.ok(time.seek(0, site, noon));
            for (let n = -40; n <= 400; n++) {
                assert.ok(time.seek((n + 0.5) * day, site, noon));
                const observed = observeSun(config, time.hours, site.lon, site.lat);
                assert.equal(timeText(observed.localHour), timeText(noon));
                assert.ok(Math.abs(observed.localHour - noon) < 1e-8);
                assert.equal(calendarAt(config, time.hours).index, n);
            }
            time.seek(0, site, noon);
            time.tick(0, -4 * day, site, noon);
            for (let i = 1; i <= 20; i++) time.tick(i * 50, -4 * day, site, noon);
            assert.equal(calendarAt(config, time.hours).index, -4);
            const before = time.hours;
            time.suspend();
            time.tick(1e7, day, site, noon);
            assert.equal(time.hours, before);
        }
    }
});

test('视图偏好 · 恢复负时间和地点，隔离世界并兼容旧版', () => {
    const saved = new Map();
    const storage = { getItem: (key) => saved.get(key) ?? null };
    global.window = { PlanetPreferences: storage };
    try {
        saved.set(
            'a',
            JSON.stringify({
                schema: 'world-atlas-celestial-view-v3',
                hours: -5,
                reverse: true,
                playing: false,
                mode: 'solar',
                site: { lon: 17, lat: 70 }
            })
        );
        const state = readView(cfg, 'a', 'old');
        assert.deepEqual(
            [state.hours, state.mode, state.site.lon, state.playing, state.reverse],
            [-5, 'solar', 17, false, true]
        );
        assert.equal(readView(cfg, 'b', 'old').site, null);
        saved.set('old', JSON.stringify({ schema: 'world-atlas-celestial-view-v2', hours: 79, speed: 168 }));
        assert.equal(readView(cfg, 'b', 'old').speed, 168);
        saved.set(
            'b',
            JSON.stringify({ schema: 'world-atlas-celestial-view-v3', mode: 'solar', site: { lat: 100, lon: 0 } })
        );
        assert.equal(readView(cfg, 'b', 'old').mode, 'free');
    } finally {
        delete global.window;
    }
});

test('固定当地太阳时 · 年末不足一天时选择日序不会跳入下一年', () => {
    const clock = createCalendar(cfg, 12);
    const site = { lon: 0, lat: 0 };
    const date = calendarAt(cfg, 12);
    const end = dateHours(cfg, date, date.count);
    assert.equal(clock.seek(end, site, 12, date.year), false);
    assert.equal(clock.hours, 12);
    assert.equal(clock.seek(end, site, 2, date.year), true);
    const result = calendarAt(cfg, clock.hours);
    assert.equal(result.number, 366);
    assert.equal(result.year, 0);
});
