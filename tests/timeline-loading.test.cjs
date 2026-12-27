'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function source(name) {
    return fs.readFileSync(path.join(__dirname, '../site/engine', name + '.js'), 'utf8');
}

function client() {
    const main = source('app/main');
    const sent = [];
    const context = { appMain: {}, postMain: (m) => sent.push(m), seq: 0, pending: new Map(), DOMException };
    const slice = (begin, end) => {
        const start = main.indexOf(begin);
        const stop = main.indexOf(end, start);
        assert.ok(start >= 0 && stop > start);
        return main.slice(start, stop);
    };
    vm.runInNewContext(
        slice('function call(type,', 'appMain.generatePerson =') + slice('function onMsg(m)', 'appMain.render ='),
        context
    );
    return { app: context.appMain, receive: context.onMsg, sent };
}

test('map is usable before military transfer and partial batches stay private until completion', async () => {
    const { app, receive, sent } = client();
    const progress = [];
    const request = app.timelineRequest((key, n) => progress.push([key, n]));
    const id = request.requestId;
    const data = { events: [], military: { historyId: id, campaigns: [], armies: [] } };
    receive({ type: 'historyStart', id, data });
    const map = (await request.mapReady).data;
    assert.equal(sent.at(-1).type, 'historyNext');
    receive({ type: 'historyChunk', id, key: 'campaigns', data: [1, 2] });
    receive({ type: 'historyChunk', id, key: 'armies', data: [3] });
    assert.equal(map.military.campaigns.length, 0);
    assert.equal(map.military.armies.length, 0);
    assert.deepEqual(progress, [
        ['campaigns', 2],
        ['armies', 1]
    ]);
    receive({ type: 'history', id, done: true });
    const full = (await request.complete).data;
    assert.notEqual(full, map);
    assert.equal(full.events, map.events);
    assert.deepEqual(full.military.campaigns, [1, 2]);
    assert.deepEqual(full.military.armies, [3]);
});

test('cancel before map delivery rejects both stages and ignores stale headers', async () => {
    const { app, receive, sent } = client();
    const request = app.timelineRequest();
    const id = request.requestId;
    app.cancelHistory(id);
    receive({ type: 'historyStart', id, data: {} });
    await assert.rejects(request.mapReady, { name: 'AbortError' });
    await assert.rejects(request.complete, { name: 'AbortError' });
    assert.deepEqual(
        sent.map((m) => m.type),
        ['history', 'historyCancel']
    );
});

test('annual campaign index preserves inclusive month boundaries, order and overlapping campaigns', () => {
    const window = {};
    const script = source('app/military-map').replace('G.MilitaryMap = {', 'G.MilitaryMap = { rows,');
    vm.runInNewContext(script, { window, Path2D: class {} });
    const battle = { battle: {}, route: {}, startTime: 11 / 12, endTime: 13 / 12 };
    const campaigns = [battle, { ...battle, startTime: 1, endTime: 1 }, { ...battle, route: null }];
    const H = { E: 2, military: { campaigns } };
    const ids = (month) => Array.from(window.MilitaryMap.rows(H, month / 12), (c) => campaigns.indexOf(c));
    assert.deepEqual(ids(10), []);
    assert.deepEqual(ids(11), [0]);
    assert.deepEqual(ids(12), [0, 1]);
    assert.deepEqual(ids(13), [0]);
    assert.deepEqual(ids(14), []);
});

test('province repartition respects historical control on both grids without altering country borders', () => {
    const self = {};
    vm.runInNewContext(source('core/history/apply'), { self });
    const domain = self.HistoryApply.administrativeDomain;
    const state = Int16Array.of(1, 2, 3);
    const countryF = Int16Array.of(-2, 1, 1, 2, 3);
    const history = {
        R: { regionOf: [1, 2, 3] },
        regionF: [0, 1, 1, 2, 3],
        Pol: { end: { prov: [-1, 0, -1, 1], provIdx: [0, -1] } }
    };
    const result = domain(state, countryF, history);
    assert.deepEqual([...result.state], [1, -1, -1]);
    assert.deepEqual([...result.countryF], [-2, 1, 1, -1, -1]);
    assert.deepEqual([...state], [1, 2, 3]);
    assert.deepEqual([...countryF], [-2, 1, 1, 2, 3]);
    assert.equal(domain(state, countryF).state, state);
});

test('registering a capital settlement keeps the seat and date chosen during simulation', () => {
    const self = {
        HistoryCities: { cityExists: () => true },
        Society: { settlementClimateAt: () => true },
        HistoryAdministration: {
            minTownPopulation: 500,
            seatResidents: (pop, rural) => Math.min(pop + rural, Math.max(pop, 500)),
            townCapacity: (total) => Math.floor(total * 0.85),
            seatLand: () => []
        }
    };
    vm.runInNewContext(source('core/history/apply'), { self });
    const country = { p: 0, loose: 'tribal', capital: -1, capRegion: 1 };
    const q = { caps: [[82, -1, 1]] };
    const Pol = {
        polities: [q],
        end: { cityPopulation: [100, 1800], owner: [-1, 0, 0], countryOfP: [0], countries: [country] },
        human: { snapshots: [{ offsets: [0, 0, 1, 2], population: [4000, 4000] }] },
        own: { off: [0, 0, 1, 2], owner: [0, 0], year: [10, 10] }
    };
    const cities = [
        { idx: 0, r: 1, tier: 'site', founded: 25, peakPop: 100 },
        { idx: 1, r: 2, tier: 'town', founded: 40, peakPop: 1800 }
    ];
    const Cv = { hist: { histV: 8, settlements: [{ cell: 0 }, { cell: 1 }] }, cities };
    const R = { nR: 2, regionOf: [1, 2], area: [0, 1, 1] };
    self.HistoryApply.completeCountrySeats({ Cv, P: { W: 2 } }, { Pol, C: { cities }, D: { E: 111 }, R });
    assert.equal(country.capRegion, 1);
    assert.equal(country.capital, 0);
    assert.equal(q.caps.length, 1);
    assert.deepEqual(Array.from(q.caps[0]), [82, 0, 1]);
});

test('hv7 population grids conserve each region across latitude, empty cells and historical years', () => {
    const self = {};
    vm.runInNewContext(source('core/history/apply'), { self });
    const { densityWeights, distributePopulation } = self.HistoryApply;
    const h = { W: 4, H: 2, N: 8, weight: [1, 3, 0, 0, 0, 1, 9, 0], area: [1, 3], histV: 7 };
    const R = { nR: 3, regionOf: [1, 1, 3, 0, 1, 2, 2, 3], weight: [0, 4, 10, 0] };
    const cv = { popDensity: new Float32Array(h.N) };
    const factors = densityWeights(h, R);
    for (const residents of [[0, 3000, 100, 0], [0, 0, 6000, 6], [0, 120, 3000, 40]]) {
        distributePopulation(cv, h, R, residents);
        assert.equal(densityWeights(h, R), factors);
        const totals = [0, 0, 0, 0];
        for (const [i, value] of cv.popDensity.entries()) {
            const r = R.regionOf[i];
            assert.equal(value, Math.fround(factors[i] * residents[r]));
            totals[r] += value * h.area[Math.floor(i / h.W)];
        }
        assert.equal(cv.popDensity[4], 0);
        for (let r = 0; r <= R.nR; r++) assert.ok(Math.abs(totals[r] - residents[r]) < 0.001);
    }
});

test('timeline keeps its historical layers across December, the cutoff and rewind', () => {
    const window = { HistoryDate: { index: (y) => Math.round(y * 12) } };
    const document = { getElementById: () => ({ hidden: true, style: {} }) };
    const script = source('app/timeline').replace(
        'G.Timeline = {',
        `G.inspect = (app, data, at, name) => {
            tlOn = true;
            tlApp = app;
            hFor = app.data;
            H = data;
            saved ||= { aux: {} };
            layer = name;
            spawnPulses = renderFeed = drawBand = renderLegendTl = () => {};
            setYear(at);
            const c = cultureAt(1, year, 0);
            return [fineLayer(), c, religionAt(1, year, c), regPopAt(1, year)];
        };
        G.Timeline = {`
    );
    vm.runInNewContext(script, { window, document });
    const log = (v) => ({ off: [0, 0, 1], val: [v], year: [12] });
    const H = {
        E: 21,
        eraStep: 30,
        eraAt: [0],
        populationAtlas: {},
        cultLog: log(-2),
        relLog: log(3),
        popStep: 10,
        popN: 4,
        regionPop: [0, 0, 0, 0, 0, 0, 120, 240]
    };
    let refreshes = 0;
    const app = {
        data: {},
        aux: { gray: true },
        map: { refreshRaster: () => refreshes++, draw() {}, drawDynamic() {} }
    };
    const inspect = (at, layer) => Array.from(window.inspect(app, H, at, layer));
    for (const layer of ['state', 'prov', 'sys', 'pop', 'culture', 'religion']) {
        const fine = layer !== 'pop';
        const before = inspect(20 + 11 / 12, layer);
        assert.ok(Math.abs(before[3] - 230) < 1e-8);
        assert.deepEqual(inspect(21, layer), [fine, -2, 3, 240]);
        assert.deepEqual(inspect(21 + 11 / 12, layer), [fine, -2, 3, 240]);
        assert.deepEqual(inspect(20 + 11 / 12, layer), before);
        assert.equal(app.aux.gray, true);
    }
    assert.equal(refreshes, 0);
    assert.deepEqual(inspect(10, 'culture'), [true, null, null, 0]);
    delete H.populationAtlas;
    assert.deepEqual(inspect(21, 'culture'), [false, null, null, 240]);
});

test('new worlds use hv12 and sharing preserves the history version of existing worlds', () => {
    const ctx = { URLSearchParams, btoa, atob, TextEncoder, TextDecoder };
    ctx.self = ctx.window = ctx;
    vm.createContext(ctx);
    for (const s of ['core/human-rules', 'core/military', 'app/config']) vm.runInContext(source(s), ctx);
    const cfg = ctx.Config;
    const st = cfg.defaults();
    assert.equal(st.hv, 12);
    const soloRolls = { pop: 1, culture: 2, religion: 1, province: 1, language: 2 };
    assert.deepEqual({ ...cfg.soloRollsOf({ ...st, soloRolls }) }, { language: 2 });
    assert.deepEqual({ ...cfg.soloRollsOf({ ...st, soloRolls, hv: 5 }) }, soloRolls);
    for (const hv of [4, 5, 6, 7, 8, 9, 10, 11, 12]) {
        const restored = cfg.decode(cfg.encode({ ...st, hv }));
        assert.equal(restored.hv, hv);
        assert.equal(cfg.toCfg(restored).histV, hv);
    }
});
