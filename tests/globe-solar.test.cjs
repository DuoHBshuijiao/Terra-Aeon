'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');

const source = fs.readFileSync(require.resolve('../src/globe/globe-motion.js'));
const motion = import('data:text/javascript;base64,' + source.toString('base64'));
const rad = Math.PI / 180;
const scale = { star: { orbit: 12 } };

function world(day = 24, year = 365.242, tilt = 23.44, retro = false) {
    return {
        rotationPeriodHours: day,
        rotationDirection: retro ? 'retrograde' : 'prograde',
        orbitalPeriodDays: year,
        axialTiltDegrees: tilt,
        satellites: [],
        planets: []
    };
}

function near(actual, expected, epsilon = 1e-8) {
    assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < epsilon, actual + ' ≠ ' + expected);
}

test('球体天文 · 春分起算，气候四季锚点与场景的轴向投影一致', async () => {
    const { Vector3 } = await import('three');
    const { motionAt } = await motion;
    for (const day of [6, 24, 96]) {
        for (const year of [60, 365.242, 1200]) {
            for (const tilt of [0, 23.44, 89.99, 90]) {
                const north = new Vector3(-Math.sin(tilt * rad), Math.cos(tilt * rad), 0);
                for (const retro of [true, false]) {
                    const config = world(day, year, tilt, retro);
                    for (const i of [-1, 0, 1, 2, 3, 4]) {
                        const result = motionAt(config, (day * year * i) / 4, false, scale);
                        const anchor = (i + 4) % 4;
                        const expected = [0, tilt, 0, -tilt][anchor];
                        const sun = new Vector3(...result.sun);
                        near(result.phase, anchor / 4);
                        near(result.declination, expected);
                        near(Math.asin(north.dot(sun)) / rad, expected);
                        near(sun.length(), 1);
                        assert.equal(result.longitude === null, Math.abs(expected) === 90);
                    }
                }
            }
        }
    }
});

test('球体天文 · 逆行、非整数年和负时间保持同一日照方向，取景比例只影响示意距离', async () => {
    const { Vector3 } = await import('three');
    const { motionAt, observeSun } = await motion;
    const lon = 119.3,
        lat = -36.5;
    const normal = new Vector3(
        Math.cos(lat * rad) * Math.cos(lon * rad),
        Math.sin(lat * rad),
        -Math.cos(lat * rad) * Math.sin(lon * rad)
    );
    for (const retro of [false, true]) {
        const config = world(6.1, 365.242, 51.8, retro);
        for (const hours of [-2222.1, 0, 11, 5.5 * 365.242 * 6.1]) {
            const schematic = motionAt(config, hours, false, scale);
            const physical = motionAt(config, hours, true, { star: { orbit: 23481 } });
            assert.deepEqual(schematic.localSun, physical.localSun);
            const inertial = normal
                .clone()
                .applyAxisAngle(new Vector3(0, 1, 0), schematic.spin)
                .applyAxisAngle(new Vector3(0, 0, 1), config.axialTiltDegrees * rad);
            const actual = observeSun(config, hours, lon, lat);
            for (const scene of [schematic, physical]) {
                const star = new Vector3(...scene.star).normalize();
                near(Math.asin(inertial.dot(star)) / rad, actual.altitude);
            }
        }
    }
});

test('球体天文 · 零轴倾下平均太阳日后日照复位，东经当地时间随顺逆行换向', async () => {
    const { Vector3 } = await import('three');
    const { observeSun, daylightAt, solarAt } = await motion;
    for (const day of [6, 24, 96]) {
        for (const retro of [true, false]) {
            const config = world(day, 60, 0, retro);
            for (const t of [-day / 5, 0, day / 3]) {
                const a = new Vector3(...solarAt(config, t).localSun);
                const b = new Vector3(...solarAt(config, t + day).localSun);
                near(a.distanceTo(b), 0);
            }
            near(observeSun(config, 0, 0, 0).localHour, 0);
            near(observeSun(config, 0, 90, 0).localHour, retro ? (3 * day) / 4 : day / 4);
            const light = daylightAt(config, -0.1, 0, 0);
            near(light.duration, day / 2);
            near(light.rises[0], day / 4);
            near(light.sets[0], (3 * day) / 4);
            assert.equal(daylightAt(config, 0, 0, 90).kind, 'tangent');
        }
    }
});

test('球体天文 · 极昼极夜、相切和不足一秒的极夜片段', async () => {
    const { daylightAt } = await motion;
    const config = world();
    for (const hemisphere of [1, -1]) {
        const summer = 24 * 365.242 * 0.25 * hemisphere;
        const lat = 70 * hemisphere;
        assert.deepEqual(daylightAt(config, summer, 0, lat), { duration: 24, rises: [], sets: [], kind: 'polarDay' });
        assert.deepEqual(daylightAt(config, -summer, 0, lat), { duration: 0, rises: [], sets: [], kind: 'polarNight' });
    }
    const shortYear = world(24, 62);
    const tangent = daylightAt(shortYear, 372, 180, 66.56);
    assert.deepEqual(tangent, { duration: 24, rises: [], sets: [], kind: 'tangent' });
    const brief = daylightAt(shortYear, 372, 180, 66.56 - 1e-8);
    assert.ok(brief.sets[0] < brief.rises[0]);
    assert.ok(brief.duration < 24 && brief.duration > 24 - 1 / 3600);
});

test('球体天文 · 大倾角连续计算两次日出日落，并累计各段日照', async () => {
    const { daylightAt, observeSun } = await motion;
    const config = world(24, 365.242, 90);
    const hours = (24 * 365.242) / 4;
    const start = 24 * Math.floor(hours / 24);
    const { rises, sets, duration } = daylightAt(config, hours, 0, 0);
    assert.equal(rises.length, 2);
    assert.equal(sets.length, 2);
    near(duration, sets[0] - rises[0] + sets[1] - rises[1]);
    for (const u of [...rises, ...sets]) near(observeSun(config, start + u, 0, 0).altitude, 0);
    assert.equal(observeSun(config, hours, 0, 0).localHour, null);
});

test('球体天文 · 固定真太阳时按当天求解，多解取最近分支，无解和直射极点不捏造时刻', async () => {
    const { solveSolarTime, observeSun } = await motion;
    for (const day of [6, 24, 96]) {
        for (const retro of [true, false]) {
            const config = world(day, 365.242, 23.44, retro);
            for (const index of [-731, -1, 0, 90, 182, 274, 365, 366]) {
                const target = 0.42 * day;
                const t = solveSolarTime(config, (index + 0.5) * day, 179.7, target);
                assert.ok(t >= index * day && t < (index + 1) * day);
                near(observeSun(config, t, 179.7, 66).localHour, target);
            }
        }
    }
    const tilted = world(24, 62, 90);
    assert.equal(solveSolarTime(tilted, 372, 0, 0), null);
    const early = solveSolarTime(tilted, 360, 0, 8);
    const late = solveSolarTime(tilted, 383, 0, 8);
    assert.ok(early < 372 && late > 372);
    for (const t of [early, late]) near(observeSun(tilted, t, 0, 0).localHour, 8);
});

test('球体天文 · 小数日长在整日、跨年和反向边界不产生前一日误差', async () => {
    const { motionAt, solarAt, solveSolarTime, observeSun } = await motion;
    const day = 6.1,
        year = 365.242;
    const config = world(day, year, 0);
    for (let n = -100; n <= 100; n++) {
        const scene = motionAt(config, n * day, false, scale);
        near(scene.hour, 0);
        near(solarAt(config, n * year * day).phase, 0);
        near(solveSolarTime(config, n * day, 0, 1.5), n * day + 1.5);
        const { localHour } = observeSun(config, n * day, -90, 0);
        near(solveSolarTime(config, n * day, -90, localHour), n * day);
    }
});

test('球体时钟 · 正反播放、跨零、拖动、切后台后恢复均不补算间隔', async () => {
    const { simulationClock } = await motion;
    const clock = simulationClock();
    clock.tick(0, 24);
    near(clock.tick(125, 24), 3);
    near(clock.tick(375, -24), -3);
    clock.seek(-100);
    near(clock.tick(900, 24), -100);
    near(clock.tick(1150, 24), -94);
    clock.suspend();
    near(clock.tick(60000, 24), -94);
    clock.reset();
    near(clock.hours, 0);
});
