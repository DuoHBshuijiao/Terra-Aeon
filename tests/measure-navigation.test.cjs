'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const engine = path.join(__dirname, '../site/engine');
const source = (name) => fs.readFileSync(path.join(engine, name + '.js'), 'utf8');

function measurement() {
    const main = source('app/main');
    const start = main.indexOf('const D2R = Math.PI / 180;');
    const end = main.indexOf('function nearestCity(', start);
    assert.ok(start >= 0 && end > start);
    const measure = { mode: 'arc', points: [], bends: [], selected: -1 };
    const api = { measure, appMain: { data: { W: 360, H: 180, cfg: { radius: 6371 } } } };
    vm.runInNewContext(main.slice(start, end), api);
    return api;
}

test('short arc handles the dateline, poles, coincident and antipodal endpoints', () => {
    const { measureLeg, gc, formatMeasure } = measurement();
    const arc = (a, b) => measureLeg(a, b, undefined, 'arc');
    assert.ok(Math.abs(arc([359, 90], [1, 90]).km - 222.39) < 0.01);
    assert.equal(arc([1, 40], [1, 40]).km, 0);
    assert.equal(arc([10, 0], [120, 20]).direction, '—');
    const antipodal = arc([10, 70], [190, 110]);
    assert.equal(antipodal.antipodal, true);
    assert.ok(antipodal.path.flat().every(Number.isFinite));
    assert.equal(formatMeasure(gc([10, 90], [10.001, 90])), '111 m');
});

test('map polylines and adjustable curves measure on the sphere, independent of zoom and direction', () => {
    const api = measurement();
    const { measure, measureLeg, measureTotal, insertMeasurement, removeMeasurement } = api;
    const a = [345, 35],
        b = [40, 35];
    assert.ok(measureLeg(a, b, undefined, 'arc').km < measureLeg(a, b, undefined, 'line').km);
    measure.mode = 'curve';
    insertMeasurement(0, a);
    insertMeasurement(1, b);
    measure.bends[0] = [15, 70];
    const original = measureTotal();
    assert.ok(original > measureLeg(a, b, undefined, 'line').km);
    api.appMain.map = { view: { s: 90 } };
    measure.points.reverse();
    assert.ok(Math.abs(original - measureTotal()) < 1e-8);
    insertMeasurement(1, [13.75, 52.5]);
    assert.ok(Math.abs(original - measureTotal()) < 0.1);
    removeMeasurement(1);
    assert.equal(measure.points.length, 2);
    assert.equal(measure.bends.length, 1);
});

function network(roads, works = [], prepare) {
    const g = vm.createContext({ console, DataWorks: { strength: (state) => state } });
    for (const name of ['noise-core', 'noise', 'hydro', 'navigation-overland', 'navigation'])
        vm.runInContext(source('core/' + name), g, { filename: name });
    const W = 80,
        H = 40;
    const world = {
        P: { W, H, elev: new Float32Array(W * H).fill(100) },
        Hy: { lake: new Uint8Array(W * H) },
        Cl: { biome: new Uint8Array(W * H).fill(3) },
        Cv: { cities: [], era: 'preindustrial', roads, works },
        cfg: { radius: 6371, day: 24 }
    };
    prepare?.(world);
    const net = g.Navigation.buildNetwork(world);
    const points = [
        { x: 10.5, y: 20.5 },
        { x: 20.5, y: 20.5 }
    ];
    return {
        points,
        query: (access, objective = 'time') => g.Navigation.queryRoute(net, points, 'walk', { access, objective }),
        legacy: () => g.Navigation.route(net, points, 'walk')
    };
}

test('roads never use nearby unjoined endpoints, unsnapped points or overland fallback', () => {
    const { points, query, legacy } = network({
        local: [
            [10.5, 20.5, 14.5, 20.5],
            [14.9, 20.5, 20.5, 20.5]
        ]
    });
    const before = legacy();
    const disconnected = query('road');
    assert.equal(disconnected.fail, true);
    assert.match(disconnected.reason, /断边/);
    assert.ok(disconnected.access.every((a) => a.joined));
    assert.equal(query('ferry').fail, true);
    assert.deepEqual(query('mixed'), before);
    assert.deepEqual(legacy(), before);
    const mixed = query('mixed', 'distance');
    assert.ok(mixed.days > 0 && mixed.km > 0 && mixed.days < mixed.km);
    assert.ok(mixed.segments.some((s) => s.cls === 'offroad'));
    points.splice(1, 0, { x: 14.6, y: 20.5 });
    const missing = query('road');
    assert.equal(missing.leg, 0);
    assert.match(missing.reason, /未接入/);
    assert.ok(missing.access[1].km > 0);
});

test('ferries are opt-in and the failed leg is identified', () => {
    const { points, query } = network({
        local: [
            [10.5, 20.5, 14.5, 20.5],
            [18.5, 20.5, 20.5, 20.5]
        ],
        sea: [[14.5, 20.5, 18.5, 20.5]]
    });
    points.splice(1, 0, { x: 14.5, y: 20.5 });
    assert.equal(query('road').leg, 1);
    assert.match(query('road').reason, /隔海/);
    const result = query('ferry', 'distance');
    assert.ok(result.seaKm > 0 && result.legs.length === 2);
    assert.ok(result.segments.every((s) => s.cls !== 'offroad'));
});

test('distance and time pick different roads without changing the travel clock', () => {
    const { query } = network({
        local: [[10.5, 20.5, 20.5, 20.5]],
        trunk: [[10.5, 20.5, 15.5, 22.5, 20.5, 20.5]]
    });
    const shortest = query('road', 'distance'),
        fastest = query('road', 'time');
    assert.equal(shortest.segments[0].cls, 'local');
    assert.equal(fastest.segments[0].cls, 'trunk');
    assert.ok(shortest.km < fastest.km);
    assert.ok(shortest.days > fastest.days);
    assert.equal(shortest.days, shortest.pointDays.at(-1));
});

test('mixed map queries minimize each waypoint leg and preserve the shared travel clock', () => {
    const { points, query, legacy } = network({
        trunk: [
            [10.5, 20.5, 15.5, 5.5, 20.5, 20.5],
            [20.5, 20.5, 30.5, 20.5]
        ]
    });
    const [a, b] = points,
        c = { x: 30.5, y: 20.5 };
    const first = query('mixed');
    points.splice(0, 2, b, c);
    const second = query('mixed');
    points.splice(0, 2, a, b, c);
    const before = legacy();
    const result = query('mixed');
    assert.equal(first.routeKind, 'offroad');
    assert.equal(second.routeKind, 'road');
    assert.equal(result.routeKind, 'mixed');
    assert.equal(result.days, first.days + second.days);
    assert.ok(result.days < before.days);
    assert.equal(result.legs.length, 2);
    assert.equal(result.segments[0].cls, 'offroad');
    assert.equal(result.segments.at(-1).cls, 'trunk');
    assert.equal(result.pointDays.at(-1), result.days);
    assert.equal(result.pts.length, 2 * result.pointDays.length);
    for (const section of result.segments) {
        assert.equal(result.pointDays[section.start], section.startDay);
        assert.equal(result.pointDays[section.end], section.endDay);
    }
    assert.deepEqual(legacy(), before);
});

test('a ferry leg can follow an overland shortcut, with an accurate failed waypoint index', () => {
    const { points, query } = network(
        {
            trunk: [[10.5, 20.5, 15.5, 5.5, 20.5, 20.5]],
            sea: [[20.5, 20.5, 30.5, 20.5]]
        },
        [],
        (world) => {
            for (let i = 0; i < world.P.elev.length; i++) {
                const x = i % world.P.W;
                if (x < 5 || x === 25 || x >= 36) world.P.elev[i] = -100;
            }
        }
    );
    points.push({ x: 30.5, y: 20.5 });
    for (const objective of ['time', 'distance']) {
        const result = query('mixed', objective);
        assert.equal(result.routeKind, 'mixed');
        assert.equal(result.segments[0].cls, 'offroad');
        assert.equal(result.segments.at(-1).cls, 'sea');
        assert.ok(result.seaKm > 0 && result.km < query('ferry', objective).km);
        assert.equal(result.pointDays.at(-1), result.days);
    }
    points.push({ x: 42.5, y: 20.5 });
    const failure = query('mixed');
    assert.equal(failure.fail, true);
    assert.equal(failure.leg, 2);
});

test('crossing geometry does not create a junction, and disabled bridges need endpoint evidence', () => {
    const crossed = network({
        local: [
            [10.5, 20.5, 20.5, 10.5],
            [20.5, 20.5, 10.5, 10.5]
        ]
    });
    assert.match(crossed.query('road').reason, /没有共享节点/);
    const roads = {
        local: [
            [10.5, 20.5, 14.5, 20.5],
            [18.5, 20.5, 20.5, 20.5]
        ]
    };
    const bridge = { proto: 'work-bridge', segs: [{ now: 0, travelPts: [14.5, 20.5, 18.5, 20.5] }] };
    assert.match(network(roads, [bridge]).query('road').reason, /桥梁当前不可用/);
    assert.doesNotMatch(network(roads).query('road').reason, /桥梁当前不可用/);
});
