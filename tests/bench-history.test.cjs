'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { summarizeProfile } = require('../scripts/bench-cdp.cjs');
const { buildDigest, matchingDigests, compareFixtures, WORKER_HOOK_EXPR, profileCampaigns, profileEconomy, instrumentSteps, instrumentTransport } = require('../scripts/bench-history.cjs');

test('scoped CPU rankings exclude sibling stages and count recursive frames once', () => {
    const node = (id, fn, children) => ({ id, children, callFrame: { functionName: fn, url: 'worker.js', lineNumber: 0 } });
    const profile = {
        nodes: [
            node(1, 'generate', [2, 3, 6]), node(2, 'terrain'), node(3, 'history', [4]),
            node(4, 'tick', [5]), node(5, 'tick'), node(6, 'history')
        ],
        samples: [2, 3, 4, 5, 6],
        timeDeltas: [10000, 1000, 2000, 4000, 3000]
    };
    const r = summarizeProfile(profile, 10, frame => frame.functionName === 'history');
    assert.equal(r.totalSampledMs, 10);
    assert.equal(r.sampleCount, 4);
    assert.deepEqual(r.topTotal.map(row => row.totalPct), [100, 60]);
    assert.deepEqual(r.topSelf.map(row => row.selfPct), [60, 40]);
    assert.equal(summarizeProfile(profile).totalSampledMs, 20);
    assert.equal(summarizeProfile(profile, 10, () => false), null);
});

test('border probes bracket selection and settlement once per turn and reject stale anchors', () => {
    const { instrumentBorders } = require('../scripts/bench-history.cjs');
    const start = 'const strength = new Float64Array(nR + 1).fill(-1), lastSetbacks = setbacks;';
    const rank = 'const flipped = new Uint8Array(nR + 1), lost = 0;';
    const end = 'for (const [p, n] of migr) {}';
    const body = [start, 'advance(3);', rank, 'advance(7);', end, 'advance(2);'].join('\n');
    const stats = { calls: {}, ms: {} };
    let time = 0;
    vm.runInNewContext('for (let i = 0; i < 2; i++) {' + instrumentBorders(body) + '}', {
        self: { __p2Stats: stats }, performance: { now: () => time }, nR: 3, setbacks: null, migr: [],
        advance(dt) { time += dt; }
    });
    assert.deepEqual(stats, { calls: { borderTurns: 2 }, ms: { borderRanking: 6, campaignSettlement: 14 } });
    for (const bad of [start + rank, body + end, rank + start + end])
        assert.throws(() => instrumentBorders(bad), /border phase/);
});

test('transport timer preserves the network and rejects missing search probes', () => {
    const stats = { calls: {}, ms: {} };
    const src = 'const result = refineTransport(settlements, network, allSettlements, cityOut, stateSoc);';
    const network = {};
    let clock = 1;
    const run = instrumentTransport('/core/society.js', src, false);
    assert.equal(vm.runInNewContext(run + '\nresult', {
        self: { __p2Stats: stats }, performance: { now: () => clock },
        settlements: [], network, allSettlements: [], cityOut: {}, stateSoc: {},
        refineTransport(_cities, input) { clock += 22; return input; }
    }), network);
    assert.deepEqual(stats, { calls: { refineTransport: 1 }, ms: { refineTransport: 22 } });
    assert.throws(() => instrumentTransport('/core/society.js', src, true), /Missing transport probe/);
    assert.throws(() => instrumentTransport('/core/society.js', '', false), /Missing transport probe/);
});

test('transport probes compile on the built Worker scripts and counters are opt-in', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    for (const [name, counters] of [
        ['society', ['fineSearch', 'fineEdge']],
        ['navigation-overland', ['checkSegment']],
        ['noise', ['coastWarp2']]
    ]) {
        const url = '/core/' + name + '.js';
        const code = fs.readFileSync(path.join(__dirname, '../site/engine', url), 'utf8');
        const timed = instrumentTransport(url, code, false);
        const counted = instrumentTransport(url, code, true);
        new vm.Script(counted);
        for (const key of counters) {
            assert.ok(!timed.includes('__p2Stats.calls.' + key));
            assert.ok(counted.includes('__p2Stats.calls.' + key));
        }
    }
});

test('noise counters observe warp coordinates without changing exact shore samples', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    function sample(enabled) {
        const calls = {};
        const worker = vm.createContext({ __p2Stats: { calls } });
        worker.self = worker;
        for (const file of ['noise-core', 'noise']) {
            const url = '/core/' + file + '.js';
            const src = fs.readFileSync(path.join(__dirname, '../site/engine', url), 'utf8');
            vm.runInContext(instrumentTransport(url, src, true, enabled), worker);
        }
        worker.Noise.setCoastVersion(2);
        const field = Float32Array.from({ length: 512 }, (_, i) => i % 32 < 16 ? 2 : -2);
        const values = [16, 16.125, 16].map(x => worker.Noise.coastClearance(field, 32, 16, x, 8));
        return { values, calls };
    }
    const plain = sample(false), measured = sample(true);
    assert.deepEqual(plain.values, measured.values);
    assert.equal(plain.calls.warpN, undefined);
    assert.equal(measured.calls.warpSphere, 3);
    assert.equal(measured.calls.warpN, 18);
    assert.equal(measured.calls.lastY, 2);
    assert.equal(measured.calls.exactHit, 1);
    assert.equal(measured.calls.coastN, 6 * measured.calls.textureSphere);
});

test('step probe measures both loops in order and rejects an incomplete fixture', () => {
    const stats = { calls: {}, ms: {} };
    let clock = 0;
    const pair = 'stepHuman(y);\nstepCR(y, 0);';
    assert.throws(() => instrumentSteps(pair), /two population/);
    vm.runInNewContext(instrumentSteps(pair + pair), {
        self: { __p2Stats: stats }, performance: { now: () => clock }, y: 3,
        stepHuman(year) { clock += year; },
        stepCR(year, flag) { clock += year + 1 + flag; }
    });
    assert.deepEqual(stats, { calls: { humanTurns: 2 }, ms: { stepHuman: 6, stepCR: 8 } });
});

test('campaign probe counts only samples inside resolution and preserves the returned record', () => {
    const stats = { calls: {}, ms: {} };
    const Noise = { coastClearance: (field, w, h, x, y) => field[w * y + x] };
    const Military = {
        create: () => ({
            resolve(campaign) {
                campaign.clearance = Noise.coastClearance([2, 3], 2, 1, 1, 0);
                return campaign;
            }
        })
    };
    const HumanAnchors = { migration: (v) => v, contact: (a, b) => a + b };
    profileCampaigns({ __p2Stats: stats, Noise, Military, HumanAnchors });
    const military = Military.create();
    const record = {};
    Noise.coastClearance([1], 1, 1, 0, 0);
    assert.equal(military.resolve(record), record);
    assert.equal(record.clearance, 3);
    assert.equal(HumanAnchors.migration(record), record);
    assert.equal(HumanAnchors.contact(4, 3), 7);
    assert.deepEqual(stats.calls, { campaigns: 1, campaignClearance: 1, coastSamples: 2, migration: 1, contact: 1 });
    assert.ok(stats.ms.campaigns >= 0);
});

test('campaign timing works without installing noise or migration counters', () => {
    const stats = { calls: {}, ms: {} };
    const Military = { create: () => ({ resolve: (x) => x }) };
    profileCampaigns({ __p2Stats: stats, Military }, true);
    const record = {};
    assert.equal(Military.create().resolve(record), record);
    assert.deepEqual(stats.calls, { campaigns: 1 });
    assert.ok(stats.ms.campaigns >= 0);
});

test('economy profile captures every allocation and the original transport coordinates', async () => {
    const audit = async (x) => {
        const calls = { coastSamples: 3, checkSegment: 1, coastWarp2: 4 };
        const line = Float32Array.of(1, x);
        const food = { foodDemand: Float64Array.of(0, 1), summary: { loss: 0 } };
        const worker = {
            __p2Stats: { calls },
            Society: { run() {
                calls.coastSamples += 7;
                calls.checkSegment += 2;
                calls.coastWarp2 += 5;
                return { hist: { roads: [line] } };
            } },
            HumanEconomy: { allocate: () => food }
        };
        profileEconomy(worker);
        worker.Society.run();
        line.fill(0);
        assert.equal(calls.societyClearance, 7);
        assert.equal(calls.societyCheck, 2);
        assert.equal(calls.societyWarp, 5);
        assert.equal(worker.HumanEconomy.allocate(), food);
        food.foodDemand[1] += Number.EPSILON;
        worker.HumanEconomy.allocate();
        food.summary.loss++;
        worker.HumanEconomy.allocate();
        return worker.__p2Audit();
    };
    const a = await audit(2), b = await audit(3);
    assert.equal(new Set(a.food).size, 3);
    assert.deepEqual(a.food, b.food);
    assert.notEqual(a.transport, b.transport);
});

function fixture() {
    const ints = (...values) => Int32Array.from(values);
    const log = () => ({ off: ints(0, 1), year: Float64Array.of(12.5), val: ints(2) });
    const snapshots = [0, 100, 211].map((year) => ({
        year,
        offsets: ints(0, 1),
        population: Float64Array.of(10 + year),
        culture: ints(1),
        species: ints(2),
        religion: ints(3)
    }));
    const Cv = { stats: { population: 221 }, countries: [{}], cities: [{}], provinces: [{}] };
    for (const key of ['country', 'province', 'culture', 'religion', 'popDensity', 'dejure']) Cv[key] = ints(1);
    const Pol = {
        human: { snapshots, stats: { ms: { population: 12 } } },
        own: { off: ints(0, 1), year: Float64Array.of(4.5), owner: ints(3) },
        end: { owner: ints(1), prov: ints(2), cult: ints(3), rel: ints(4) },
        provLog: log(),
        cultLog: log(),
        relLog: log(),
        events: [{ kind: 'found' }, { kind: 'capital' }],
        campaignEvents: [],
        military: {
            campaigns: [{ year: 12, status: 'won', control: { to: 2 }, route: { points: [[1, 2]] } }]
        },
        polities: [{ rulers: [[3, '甲']] }],
        provinces: [{ hist: [[1, 2]] }]
    };
    const C = { regionPopF: Float32Array.of(1.5), events: [], cities: [{}], roads: [{ lines: [ints(1, 2)] }] };
    const dejure = { titles: [{ holders: [[3, 1]] }], log: log(), events: [{ kind: 'fold' }] };
    return { Cv, Hc: { Pol, C, D: { events: [] }, dejure, regionF: ints(0, 1), ms: { roads: 12 } } };
}

test('history digest covers actual archives, typed frames and ordered changes independently of timing', async () => {
    const { Cv, Hc } = fixture();
    const original = await buildDigest(Cv, Hc);
    assert.equal(original.warCount, 1);
    assert.equal(original.frameCount, 3);
    assert.equal(original.statsPop, 221);
    Hc.ms.roads++;
    Hc.Pol.human.stats.ms.population++;
    assert.deepEqual(await buildDigest(Cv, Hc), original);
    for (const mutate of [
        (h) => h.Pol.events.reverse(),
        (h) => h.Pol.own.owner[0]++,
        (h) => (h.Pol.provLog.year[0] += 0.25),
        (h) => h.Pol.military.campaigns[0].control.to++,
        (h) => h.Pol.military.campaigns[0].route.points[0][0]++,
        (h) => h.dejure.log.val[0]++,
        (h) => h.dejure.titles[0].holders[0][1]++,
        (h) => (h.dejure.events[0].kind = 'destroy'),
        (h) => h.Pol.human.snapshots[1].population[0]++,
        (h) => (h.Pol.polities[0].rulers[0][1] = '乙'),
        (h) => h.Pol.provinces[0].hist[0][0]++,
        (h) => (h.C.regionPopF = Float64Array.of(1.5)),
        (h) => h.C.roads[0].lines[0][0]++
    ]) {
        const copy = structuredClone(Hc);
        mutate(copy);
        assert.notDeepEqual(await buildDigest(Cv, copy), original);
    }
});

test('idle timeline text resolution before or during a digest preserves the ready history', async () => {
    for (const timelineFirst of [false, true]) {
        const { Cv, Hc } = fixture();
        Hc.Pol.campaignEvents.push({ text: '\u0001city:7\u0002' });
        const expected = await buildDigest(Cv, Hc);
        const self = {
            postMessage() {},
            History: {
                core: () => Hc,
                run() {
                    Hc.Pol.campaignEvents[0].text = '城七';
                }
            }
        };
        vm.runInNewContext(WORKER_HOOK_EXPR, { self, performance, TextEncoder, crypto, ArrayBuffer });
        self.History.core({ Cv });
        self.postMessage({ type: 'ready' });
        if (timelineFirst) self.History.run();
        const pending = self.__p2Digest();
        if (!timelineFirst) self.History.run();
        assert.equal(Hc.Pol.campaignEvents[0].text, '城七');
        assert.deepEqual(structuredClone(await pending), expected);
        assert.notDeepEqual(await buildDigest(Cv, Hc), expected);
    }
});

test('incomplete history and missing digests cannot pass repeatability checks', async () => {
    const { Cv, Hc } = fixture();
    await assert.rejects(buildDigest(Cv, { P: Hc.Pol }), /Pol.human.snapshots/);
    delete Hc.Pol.military.campaigns;
    await assert.rejects(buildDigest(Cv, Hc), /campaigns/);
    assert.equal(matchingDigests([]), false);
    assert.equal(matchingDigests([{ digestSha256: null }, { digestSha256: null }]), false);
    assert.equal(matchingDigests([{ digestSha256: 'a' }, { digestSha256: 'b' }]), false);
    assert.equal(matchingDigests([{ digestSha256: 'a' }, { digestSha256: 'a' }]), true);
});

test('fixture comparison requires the same input and history before comparing medians', () => {
    const report = (times) => ({
        cfg: { seed: 12345, histV: 12 },
        runs: times.map((ms) => ({
            digestSha256: 'abc',
            ms: { simulateHumanHistory: ms, societyRun: 1, historyCore: 1, polity: 1, roads: 1, msgToReady: ms + 1 }
        }))
    });
    const a = report([100, 300, 110]);
    const b = report([92, 91, 95]);
    assert.deepEqual(compareFixtures(a, b).simulateHumanHistory, { before: 110, after: 92, savedMs: 18 });
    for (const r of [...a.runs, ...b.runs]) {
        r.calls = { humanTurns: 10, foodAllocation: 11 };
        r.ms.foodAllocation = 4;
        r.ms.stepHuman = r.ms.simulateHumanHistory / 2;
        r.ms.stepCR = 3;
    }
    assert.deepEqual(compareFixtures(a, b).stepHuman, { before: 55, after: 46, savedMs: 9 });
    assert.equal(compareFixtures(a, b).stepCR.savedMs, 0);
    assert.equal(compareFixtures(a, b).foodAllocation.savedMs, 0);
    for (const r of [...a.runs, ...b.runs]) {
        r.calls.campaigns = 7;
        r.ms.campaigns = 3;
        r.calls.dejureBuild = 1;
        r.ms.dejureBuild = 2;
    }
    assert.equal(compareFixtures(a, b).campaigns.before, 3);
    assert.equal(compareFixtures(a, b).dejureBuild.before, 2);
    b.runs[0].calls.campaigns--;
    assert.throws(() => compareFixtures(a, b), /campaigns timing/);
    b.runs[0].calls.campaigns++;
    for (const r of [...a.runs, ...b.runs]) {
        r.calls.refineTransport = 1;
        r.ms.refineTransport = 5;
    }
    assert.equal(compareFixtures(a, b).refineTransport.before, 5);
    b.runs[0].calls.refineTransport++;
    assert.throws(() => compareFixtures(a, b), /transport refinement/);
    b.runs[0].calls.refineTransport--;
    b.runs[0].calls.foodAllocation--;
    assert.throws(() => compareFixtures(a, b), /call counts/);
    b.runs[0].calls.foodAllocation++;
    a.profile = { profileSummary: { audit: { food: ['a'], transport: 'b' } } };
    b.profile = { profileSummary: { audit: { food: ['c'], transport: 'b' } } };
    assert.throws(() => compareFixtures(a, b), /profile digest mismatch/);
    b.profile = a.profile;
    b.runs[2].calls.humanTurns--;
    assert.throws(() => compareFixtures(a, b), /turn counts/);
    b.runs[2].digestSha256 = 'def';
    assert.throws(() => compareFixtures(a, b), /digest mismatch/);
    b.cfg.histV--;
    assert.throws(() => compareFixtures(a, b), /configurations/);
});

test('kernel fixture compares ruler timing and rejects mismatched erosion outputs even without a CPU profile', () => {
    const report = (ms) => ({
        cfg: { seed: 12345 },
        runs: [{
            digestSha256: 'abc',
            ms: { simulateHumanHistory: 20, societyRun: 1, historyCore: 10, polity: 4, roads: 1, msgToReady: 30,
                erosion: ms, rulers: ms / 2 },
            calls: { erosion: 2, rulers: 34 },
            profileSummary: { audit: { food: ['f'], transport: 't', erosion: [['e1'], ['e2']] } }
        }]
    });
    const a = report(8), b = report(6);
    assert.equal(compareFixtures(a, b).erosion.savedMs, 2);
    assert.equal(compareFixtures(a, b).rulers.savedMs, 1);
    b.runs[0].calls.rulers--;
    assert.throws(() => compareFixtures(a, b), /rulers timing/);
    b.runs[0].calls.rulers++;
    b.runs[0].profileSummary.audit.erosion[1][0] = 'mutated';
    assert.throws(() => compareFixtures(a, b), /Erosion profile digest mismatch/);
});
