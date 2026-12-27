'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const coreDir = path.join(root, 'site', 'engine', 'core');

function loadCore(files, overrides = {}) {
    const G = {
        console,
        Math,
        Number,
        Array,
        Object,
        Map,
        Set,
        WeakMap,
        Float64Array,
        Float32Array,
        Int32Array,
        Uint32Array,
        Int16Array,
        Uint16Array,
        Int8Array,
        Uint8Array,
        Error,
        Date,
        String,
        RegExp,
        JSON,
        ArrayBuffer,
        isFinite,
        isNaN,
        parseInt,
        parseFloat
    };
    G.self = G;
    G.globalThis = G;
    vm.createContext(G);
    for (const f of files) {
        const code = overrides[f] !== undefined ? overrides[f] : fs.readFileSync(path.join(coreDir, f + '.js'), 'utf8');
        vm.runInContext(code, G, { filename: f + '.js' });
    }
    return G;
}

function assertFloat64BitEqual(a, b, label) {
    assert.equal(a.length, b.length, `${label}: length mismatch`);
    for (let i = 0; i < a.length; i++) {
        if (Number.isNaN(a[i]) && Number.isNaN(b[i])) continue;
        assert.equal(Object.is(a[i], b[i]), true, `${label}[${i}]: ${a[i]} !== ${b[i]}`);
    }
}

function buildEconomyScenario(G, nR) {
    const nn = nR + 1;
    const species = G.HumanRules.SPECIES.slice(0, 2);
    const human = G.HumanPopulation.create(nR, () => 0);
    const weight = new Float64Array(nn);
    const Pr = new Float64Array(nn);
    const river = new Uint8Array(nn);
    const eN = new Float32Array(nn);
    const stage = new Int8Array(nn);
    for (let r = 1; r <= nR; r++) {
        weight[r] = r % 2 === 1 ? 0.35 : 0.08;
        Pr[r] = r % 3 === 0 ? 250 : 900;
        river[r] = r % 2 === 0 ? 1 : 0;
        eN[r] = r % 4 === 0 ? 0.55 : 0.1;
        stage[r] = (r + 2) % 9;
        human.add(r, 0, -1, -1, r % 2 === 1 ? 600 : 1800);
        if (r % 2 === 0) human.add(r, 1, -1, -1, 500);
    }
    const edges = [];
    for (let r = 1; r < nR; r++) {
        edges.push({ a: r, b: r + 1, km: 40 + (r % 3) * 15, rough: 0.1 * (r % 2), river: r % 2, sea: false });
    }
    if (nR >= 4) {
        // Add parallel/tie edges to exercise cheapest-route replacement and tie-group allocation
        edges.push({ a: 1, b: 2, km: 30, rough: 0, river: 1, sea: false });
        edges.push({ a: 1, b: 4, km: 40, rough: 0, river: 0, sea: false });
        edges.push({ a: 3, b: 2, km: 40, rough: 0, river: 0, sea: false });
    }
    const R = { nR, weight, Pr, river, eN, edges };
    const baseFx = G.HumanRules.combine(species[0], null, null);
    const altFx = G.HumanRules.combine(species[1], null, null);
    const effectsAt = (_r, g) => (g.species === 0 ? baseFx : altFx);
    return { R, human, species, popTotal: nR * 4000, stage, effectsAt, routesAtSea: [], year: 250 };
}

test('food allocation sees additions, removals, migration, conversion and updated species requirements', () => {
    const G = loadCore(['human-rules', 'human-anchors', 'human-population', 'human-economy']);
    const scenario = buildEconomyScenario(G, 6);
    const { human } = scenario;
    const rateCache = [];
    const check = () => {
        const result = G.HumanEconomy.allocate({ ...scenario, rateCache });
        const reference = G.HumanEconomy.allocate({ ...scenario, human: { total: human.total, view: human.view } });
        for (const key of Object.keys(reference)) {
            if (key === 'summary') assert.deepEqual(result.summary, reference.summary);
            else assertFloat64BitEqual(result[key], reference[key], key);
        }
        for (let r = 1; r <= 6; r++) {
            const list = human.groupList(r);
            assert.deepEqual([...list], [...human.view(r)]);
        }
        return result.foodDemand[1];
    };
    const first = check();
    const list = human.groupList(1);
    human.adjust(1, 0, -1, -1, 7);
    assert.ok(check() > first);
    assert.equal(human.groupList(1), list);
    human.add(1, 1, -1, 2, 500);
    check();
    human.move(1, 2, 1, -1, 2, 500);
    check();
    human.convert(2, 'religion', 1, 1);
    check();
    human.adjust(2, 1, -1, 1, -1000);
    const before = check();
    scenario.species[0] = { ...scenario.species[0], foodNeed: 1.5 };
    assert.ok(check() > before);
    const original = scenario.effectsAt;
    const oldFood = check();
    scenario.effectsAt = (r, g) => r === 1 ? { ...original(r, g), foodNeed: 0.5 } : original(r, g);
    rateCache[1] = undefined;
    assert.ok(check() > oldFood);
    check();
    scenario.species[0].foodNeed = Infinity;
    assert.throws(() => G.HumanEconomy.allocate({ ...scenario, rateCache }), /粮食需求无效/);
});

test('HumanEconomy.allocate produces bit-for-bit identical results across repeated calls and varying region counts', () => {
    const G = loadCore(['human-rules', 'human-anchors', 'human-population', 'human-economy']);
    const scenA = buildEconomyScenario(G, 6);
    const res1 = G.HumanEconomy.allocate(scenA);
    const snap1 = {
        foodDemand: Float64Array.from(res1.foodDemand),
        foodProduction: Float64Array.from(res1.foodProduction),
        foodAvailable: Float64Array.from(res1.foodAvailable),
        effectiveCapacity: Float64Array.from(res1.effectiveCapacity),
        foodImport: Float64Array.from(res1.foodImport),
        foodExport: Float64Array.from(res1.foodExport),
        foodExportLoss: Float64Array.from(res1.foodExportLoss),
        importedLaborCost: Float64Array.from(res1.importedLaborCost),
        unitCost: Float64Array.from(res1.unitCost),
        summary: { ...res1.summary }
    };

    // Interleave a different-sized scenario to exercise scratch reallocation
    const scenB = buildEconomyScenario(G, 3);
    const resB = G.HumanEconomy.allocate(scenB);
    assert.equal(resB.foodDemand.length, 4);

    // Re-run original scenario and verify bit-for-bit identity + zero aliasing with res1
    const res2 = G.HumanEconomy.allocate(scenA);
    assert.notEqual(res1.foodDemand, res2.foodDemand);
    assert.notEqual(res1.foodAvailable, res2.foodAvailable);
    assert.notEqual(res1.unitCost, res2.unitCost);

    const fields = [
        'foodDemand',
        'foodProduction',
        'foodAvailable',
        'effectiveCapacity',
        'foodImport',
        'foodExport',
        'foodExportLoss',
        'importedLaborCost',
        'unitCost'
    ];
    for (const f of fields) {
        assertFloat64BitEqual(res1[f], snap1[f], `res1.${f} not mutated by subsequent calls`);
        assertFloat64BitEqual(res2[f], snap1[f], `res2.${f} matches res1 bit-for-bit`);
    }
    assert.deepEqual({ ...res2.summary }, snap1.summary);
    assert.ok(res1.summary.totalExport > 0, 'scenario should exercise food trade');
});

function runPolityScenario(seed, overrides = {}, { histV = 0, end = 320, stage = 4, han = false, phono = false } = {}) {
    const G = loadCore(
        [
            'noise-core',
            'noise',
            'libraries',
            ...(han || phono ? ['toponymy', 'han-toponymy', 'phono-toponymy', 'anthroponymy', 'historical-names', 'culture-ext', 'history/query'] : []),
            'society',
            'human-rules',
            'human-anchors',
            'human-population',
            'human-economy',
            'human-fortifications',
            'holy-war',
            'history/date',
            'military',
            'navigation-overland',
            'history/administration',
            'history/province-regime',
            'history/regions',
            'history/territory',
            'history/peoples',
            'history/works-sim',
            'history/cities',
            'naming',
            'history/polity'
        ],
        overrides
    );
    const regions = 6;
    const nn = regions + 1;
    const edges = [];
    const off = [0, 0];
    const nbr = [];
    const eid = [];
    for (let r = 1; r < regions; r++) edges.push({ a: r, b: r + 1, km: 35, rough: 0.05, river: r % 2, sea: 0 });
    edges.push({ a: 1, b: 3, km: 55, rough: 0.1, river: 0, sea: 0 });
    edges.push({ a: 2, b: 4, km: 50, rough: 0.1, river: 1, sea: 0 });
    for (let r = 1; r <= regions; r++) {
        for (let k = 0; k < edges.length; k++) {
            if (edges[k].a === r) {
                nbr.push(edges[k].b);
                eid.push(k);
            } else if (edges[k].b === r) {
                nbr.push(edges[k].a);
                eid.push(k);
            }
        }
        off.push(nbr.length);
    }
    const R = {
        nR: regions,
        area: new Float64Array(nn).fill(100),
        center: new Int32Array(nn),
        cx: Float64Array.from({ length: nn }, (_, r) => (r ? 1 + (r - 1) * 0.02 : 0)),
        cy: Float64Array.from({ length: nn }, (_, r) => (r ? 1 + (r % 2) * 0.01 : 0)),
        weight: Float64Array.from({ length: nn }, (_, r) => (r ? (r % 2 ? 0.22 : 0.11) : 0)),
        pot: Float64Array.from({ length: nn }, (_, r) => (r ? 1 : 0)),
        T: Float64Array.from({ length: nn }, (_, r) => 14 + r * 2),
        Pr: new Float64Array(nn).fill(750),
        eN: new Float32Array(nn).fill(0.15),
        pasture: new Float32Array(nn).fill(0.1),
        frontier: new Float32Array(nn),
        nature: {
            carry: new Float64Array(nn).fill(1),
            drought: new Float64Array(nn).fill(1),
            flood: new Float64Array(nn).fill(1),
            oasisTowns: []
        },
        woodland: new Float32Array(nn),
        riverCells: new Float32Array(nn),
        arid: new Float32Array(nn),
        semiArid: new Float32Array(nn),
        river: Uint8Array.from({ length: nn }, (_, r) => (r % 2 ? 1 : 0)),
        coast: new Uint8Array(nn),
        newW: new Float32Array(nn),
        landComp: new Int32Array(nn),
        zoneOfRegion: new Int32Array(nn),
        country: new Int16Array(nn).fill(-1),
        prov: new Int16Array(nn).fill(-1),
        civ: Int16Array.from({ length: nn }, (_, r) => (r === 0 ? -1 : r <= 3 ? 0 : 1)),
        rel: Int16Array.from({ length: nn }, (_, r) => (r === 0 ? -1 : r <= 3 ? 0 : 1)),
        off: Uint32Array.from(off),
        nbr: Int32Array.from(nbr),
        eid: Int32Array.from(eid),
        edges,
        Heap: G.HistoryRegions.Heap,
        regionOf: Int32Array.from([1, 2, 3, 4, 5, 6])
    };
    const Y = new Float64Array(nn * 9).fill(1e9);
    for (let s = 1; s <= stage; s++) for (let r = 1; r <= regions; r++) Y[s * nn + r] = 0;
    const D = {
        NN: nn,
        E: end,
        Y,
        cradles: [],
        ancient: [],
        ancientOf: new Int16Array(nn).fill(-1),
        ancientEnd: new Float64Array(nn),
        finalStage: new Int8Array(nn).fill(stage),
        settlementYear: new Float64Array(nn).fill(0),
        eraStep: 25,
        eraAt: new Uint8Array(Math.ceil(end / 25) + 1).fill(3),
        civArr: new Float64Array(nn).fill(50),
        civType: ['agrarian', 'agrarian'],
        relFounded: [60, 80],
        relOrigin: [1, 6],
        IDEAS: [],
        ideaA: new Float64Array(),
        NAV: -1,
        usedNames: new Set()
    };
    const civA = {
        id: 'civ_a',
        traits: [{ id: 'irrigation', strength: 1 }],
        t: { monarchy: ['甲制'] },
        n: { states: ['甲'], cities: ['甲城'], provinces: ['甲省'] },
        c: { roots: ['甲'], prefixes: ['新'], suffixes: ['地'] }
    };
    const civB = {
        id: 'civ_b',
        traits: [{ id: 'mercantile', strength: 1 }],
        t: { monarchy: ['乙制'] },
        n: { states: ['乙'], cities: ['乙城'], provinces: ['乙省'] },
        c: { roots: ['乙'], prefixes: ['东'], suffixes: ['域'] }
    };
    const religions = [
        {
            id: 'rel_a',
            name: '甲教',
            type: 'monotheist',
            spread: 'missionary',
            traits: [{ id: 'missionary', strength: 1 }]
        },
        {
            id: 'rel_b',
            name: '乙教',
            type: 'polytheist',
            spread: 'syncretic',
            traits: [{ id: 'syncretism', strength: 1 }]
        }
    ];
    const h = {
        seed,
        histV,
        W: 10,
        H: 5,
        R: 6400,
        popTotal: 60000,
        civLib: [civA, civB],
        civSpecies: [0, 0],
        speciesLibraries: [G.HumanRules.SPECIES[0]],
        settlements: Array.from({ length: regions }, (_, i) => ({ cell: i, pop: 5000, name: `城${i + 1}` }))
    };
    const C = {
        cities: Array.from({ length: regions }, (_, i) => ({
            r: i + 1,
            idx: i,
            name: `城${i + 1}`,
            founded: 0,
            final: 5000,
            x: i % h.W,
            y: Math.floor(i / h.W)
        })),
        pop: new Float32Array(regions * 2).fill(5000),
        popN: 2,
        popStep: end,
        roads: [],
        lanes: [],
        plagues: [],
        events: []
    };
    R.cities = Array.from({ length: nn }, () => []);
    C.cities.forEach((c, i) => {
        if (c.r > 0) R.cities[c.r].push(i);
    });
    require('./military-fixture-terrain.cjs')(G, R, h);
    const origin = G.HistoryPeoples.origins(h, R);
    if (han || phono) {
        if (han === 'control') G.HistoricalNames.hanLedger = () => undefined;
        if (phono === 'control') G.HistoricalNames.phonoLedger = () => undefined;
        civA.id = phono ? 'phono-steppe' : 'han-classical';
        civB.id = 'han-classical';
        h.civ = new Uint8Array(50).fill(1);
        h.popTotal *= 100;
        Object.assign(origin, G.HistoryPeoples.origins(h, R));
        origin.habitat[0][1] = 0.2;
        origin.population[1] *= 8;
    }
    const out = G.HistoryPolity.run(h, R, D, C, {
        countries: [],
        origin,
        fullTerrain: {
            P: { W: h.W, H: h.H, elev: new Float32Array(h.W * h.H).fill(100) },
            Cl: { biome: new Uint8Array(h.W * h.H).fill(3) },
            Hy: { lake: new Uint8Array(h.W * h.H) },
            cfg: { yearDays: 365.25, day: 24, radius: h.R, speciesLibraries: h.speciesLibraries }
        },
        targetCountries: 8,
        targetTribal: 0.35,
        provinces: [],
        religions,
        cultureNames: ['甲文明', '乙文明'],
        routes: [],
        admin: { response: 80, road: 90, sea: 160 }
    });
    return out;
}

test('汉语宗族迁徙来自已过账迁民，不改变人口、迁移、政权与历史随机流', () => {
    const a = runPolityScenario(42, {}, { histV: 12, han: true });
    const b = runPolityScenario(42, {}, { histV: 12, han: 'control' });
    const rows = a.human.peoples.hanSettlements;
    assert.ok(rows.length >= 5 && rows.length % 5 === 0);
    assert.equal(b.human.peoples.hanSettlements, undefined);
    const [year, from, to, culture, population] = rows;
    assert.ok(a.human.migration.some((m) => m.year === year && m.from === from && m.to === to &&
        m.culture === culture && m.population === population));
    for (const key of ['ledger', 'snapshots', 'migration'])
        assert.deepEqual(JSON.parse(JSON.stringify(a.human[key])), JSON.parse(JSON.stringify(b.human[key])));
    assert.deepEqual(JSON.parse(JSON.stringify(a.polities)), JSON.parse(JSON.stringify(b.polities)));
});

test('表音迁徙来自实际人口账本，与汉语记录并存，开关采集不改推演', () => {
    const a = runPolityScenario(42, {}, { histV: 12, phono: true });
    const b = runPolityScenario(42, {}, { histV: 12, phono: 'control' });
    const rows = a.human.peoples.phonoSettlements;
    assert.ok(rows.length >= 5 && rows.length % 5 === 0);
    assert.equal(b.human.peoples.phonoSettlements, undefined);
    assert.deepEqual(Array.from(a.human.peoples.hanSettlements), Array.from(b.human.peoples.hanSettlements));
    for (let i = 3; i < rows.length; i += 5) assert.equal(rows[i], 0);
    const [year, from, to, culture, population] = rows;
    assert.ok(a.human.migration.some((m) => m.year === year && m.from === from && m.to === to &&
        m.culture === culture && m.population === population));
    for (const key of ['ledger', 'snapshots', 'migration'])
        assert.deepEqual(JSON.parse(JSON.stringify(a.human[key])), JSON.parse(JSON.stringify(b.human[key])));
    assert.deepEqual(JSON.parse(JSON.stringify(a.polities)), JSON.parse(JSON.stringify(b.polities)));
});

test('population keys preserve custom IDs, group order and ties across both tally paths', () => {
    const { HumanPopulation } = loadCore(['human-population']);
    const ledger = HumanPopulation.create(2, (c) => c === 4095 ? 127 : 0);
    const ids = [
        [127, 4095, 1022], [0, -4096, -1], [128, -1, -1], [0, -1, -1],
        [0, 0, 1023], [0, 1, -1], [0, -4097, 0], [0, 4096, 0], [0, 0, -1], [0, 0, 0]
    ];
    const check = () => {
        for (const r of [1, 2]) {
            for (const field of ['culture', 'religion', 'species']) {
                const tally = new Map();
                for (const g of ledger.view(r))
                    tally.set(g[field], (tally.get(g[field]) || 0) + g.population);
                const sorted = [...tally].sort(([a, x], [b, y]) => y - x || a - b);
                assert.equal(ledger.dominant(r, field), sorted[0]?.[0] ?? -1);
            }
        }
    };
    check();
    for (const row of ids) {
        ledger.add(1, ...row, 10);
        check();
    }
    assert.deepEqual(Array.from(ledger.view(1), (g) => [g.species, g.culture, g.religion]), ids);
    for (const row of ids) {
        assert.equal(ledger.move(1, 2, ...row, 10), 10);
        check();
    }
});

test('cached migration and contact match fresh evaluation throughout the simulation', () => {
    const code = fs.readFileSync(path.join(coreDir, 'history/polity.js'), 'utf8');
    const noRates = code.replace('rateCache: foodRatesPol', 'rateCache: undefined');
    assert.ok(noRates !== code, 'reference must not reuse food multipliers');
    const noRoutes = noRates.replace('let passage = row[slot];', 'let passage;');
    const uncached = noRoutes.replace('const entries = contactsPol[k] || (contactsPol[k] = []);', 'const entries = [];');
    assert.ok(noRoutes !== noRates && uncached !== noRoutes, 'both caches must be bypassed in the reference');
    const options = { histV: 12, end: 800, han: true };
    const a = runPolityScenario(42, {}, options);
    const b = runPolityScenario(42, { 'history/polity': uncached }, options);
    assert.ok(a.human.snapshots.length);
    assert.ok(a.human.migration.some((m) => a.human.migration.some((n) =>
        m.species === n.species && m.culture === n.culture && m.from === n.from && m.to === n.to && m.risk !== n.risk
    )), 'same route must be used with and without a border toll');
    for (const k of ['ledger', 'snapshots', 'migration', 'exchange'])
        assert.equal(JSON.stringify(a.human[k]), JSON.stringify(b.human[k]), k);
    for (const k of ['cultLog', 'relLog', 'polities'])
        assert.equal(JSON.stringify(a[k]), JSON.stringify(b[k]), k);
});

test('HistoryPolity stepCR and stepHuman are deterministic with identical seed', () => {
    const a = runPolityScenario(42);
    const b = runPolityScenario(42);

    assert.ok(a.human.snapshots.length > 0, 'should record human snapshots');
    assert.equal(a.human.snapshots.length, b.human.snapshots.length);
    for (let i = 0; i < a.human.snapshots.length; i++) {
        assert.deepEqual({ ...a.human.snapshots[i].ledger }, { ...b.human.snapshots[i].ledger });
        assert.deepEqual(Array.from(a.human.snapshots[i].species), Array.from(b.human.snapshots[i].species));
        assert.deepEqual(Array.from(a.human.snapshots[i].culture), Array.from(b.human.snapshots[i].culture));
        assert.deepEqual(Array.from(a.human.snapshots[i].religion), Array.from(b.human.snapshots[i].religion));
        assertFloat64BitEqual(
            a.human.snapshots[i].population,
            b.human.snapshots[i].population,
            `snapshot[${i}].population`
        );
    }
    assert.deepEqual(Array.from(a.cultLog.year), Array.from(b.cultLog.year));
    assert.deepEqual(Array.from(a.cultLog.val), Array.from(b.cultLog.val));
    assert.deepEqual(Array.from(a.relLog.year), Array.from(b.relLog.year));
    assert.deepEqual(Array.from(a.relLog.val), Array.from(b.relLog.val));
    assert.deepEqual(JSON.parse(JSON.stringify(a.human.migration)), JSON.parse(JSON.stringify(b.human.migration)));
    assert.deepEqual(JSON.parse(JSON.stringify(a.human.exchange)), JSON.parse(JSON.stringify(b.human.exchange)));
    assertFloat64BitEqual(a.human.economy.foodDemand, b.human.economy.foodDemand, 'economy.foodDemand');
    assertFloat64BitEqual(a.human.economy.foodAvailable, b.human.economy.foodAvailable, 'economy.foodAvailable');
    assertFloat64BitEqual(a.human.economy.unitCost, b.human.economy.unitCost, 'economy.unitCost');
    assert.deepEqual({ ...a.human.economy.summary }, { ...b.human.economy.summary });
});

// Exercise the built helpers without exposing internal state on HistoryPolity.
function polityHelpers(names, inputs) {
    const code = fs.readFileSync(path.join(coreDir, 'history/polity.js'), 'utf8');
    const helpers = names.map((name) => {
        const start = code.indexOf('function ' + name + '(');
        const end = code.indexOf('\n}', start);
        assert.ok(start >= 0 && end > start, name);
        return code.slice(start, end + 2);
    });
    return vm.runInNewContext(helpers.join('\n') + '\n({' + names.join(',') + '})', inputs);
}

test('contact cache separates direction, local traits, faith and pilgrimage and bounds its size', () => {
    const contactsPol = [], RELS = [{}];
    let culture = {}, calls = 0;
    const { contactAtPol } = polityHelpers(['contactAtPol'], {
        G: { HumanAnchors: { contact: () => ++calls } }, contactsPol, RELS,
        RPol: { eid: [0, 0], edges: [{}] }, effectiveCulture: () => culture
    });
    const forward = (holy = false) => contactAtPol(0, 1, 2, 0, 0, holy);
    assert.equal(forward(), 1);
    assert.equal(forward(), 1);
    assert.equal(contactAtPol(1, 2, 1, 0, 0, false), 2);
    assert.equal(forward(true), 3);
    assert.equal(forward(), 1);
    RELS[0] = {};
    assert.equal(forward(), 4);
    const original = culture;
    for (let i = 0; i < 7; i++) {
        culture = {};
        assert.equal(forward(), 5 + i);
    }
    assert.equal(contactsPol[0].length, 6);
    culture = original;
    assert.equal(forward(), 12);
});

test('rebels retarget in creation order, including landless survivors, and account for land exactly once', () => {
    const PPol = Array.from({ length: 6 }, (_, id) => ({
        id, target: 10, rebel: id !== 3, died: id === 1 ? 100 : null, n: id === 2 ? 0 : 1, rebelTargets: []
    }));
    const rebelIdsPol = new Set(PPol.map((q) => q.id));
    const activeCountryActors = new Map([[10, 3]]);
    const { redirectRebels } = polityHelpers(['trackCountry', 'redirectRebels'], {
        PPol, rebelIdsPol, activeCountryActors
    });
    redirectRebels(10, 20, 110, 4);
    assert.deepEqual(PPol.map((q) => q.target), [20, 10, 20, 10, 10, 20]);
    assert.deepEqual([...rebelIdsPol], [0, 2, 4, 5]);
    assert.deepEqual([...activeCountryActors], [[10, 1], [20, 2]]);
    redirectRebels(20, 30, 120, -1);
    assert.deepEqual([...activeCountryActors], [[10, 1], [30, 2]]);
    assert.deepEqual(Array.from(PPol[2].rebelTargets, (row) => Array.from(row)), [[110, 20], [120, 30]]);
});

test('loose capitals break ties by region ID and rebellion dispersal skips former holdings', () => {
    const q = { id: 0, cap: 4, caps: [], died: null, n: 3, coh: 0.2, loose: 'tribal', heldRegions: new Set([4, 3, 1, 2]) };
    const owner = [-1, 1, 0, 0, 0];
    const writes = [];
    const { looseRise, disperseRebel } = polityHelpers(['ownedRegions', 'looseRise', 'disperseRebel'], {
        PPol: [q], owner, sg: [0, 5, 5, 5, 2], looseAt: (p) => p.loose, bigCity: (r) => r,
        popAtPol: (r) => (r === 1 ? 5000 : 2000), forestCommunity: () => 0, ev: () => {},
        unrest: new Float64Array(5), setOwner: (r, p) => { writes.push(r); owner[r] = p; }
    });
    looseRise(100);
    assert.equal(q.cap, 2);
    assert.equal(q.caps[0].year, 100);
    disperseRebel(0, 120, -1);
    assert.deepEqual(writes, [2, 3, 4]);
    assert.deepEqual(owner, [-1, 1, -1, -1, -1]);
});

test('hv8 only changes borders and settlement viability during regular turns', () => {
    const code = (name) => fs.readFileSync(path.join(coreDir, name + '.js'), 'utf8');
    let polity = code('history/polity');
    for (const name of ['censusTowns', 'checkCapitals', 'nwTrim', 'formLoose', 'settleRebel', 'absorbEnclosedPockets', 'enforceProvinces', 'recordGovernments']) {
        const start = polity.indexOf('function ' + name + '(');
        assert.ok(start >= 0, name);
        const body = polity.indexOf('{', start) + 1;
        polity = polity.slice(0, body) + "if (y === 321) throw Error('off-turn " + name + "');" + polity.slice(body);
    }
    const overrides = { 'history/polity': code('culture-ext') + '\n' + polity };
    const out = runPolityScenario(45, overrides, { histV: 8, end: 321, stage: 5 });
    assert.ok(out.end.countries.length > 0);
    for (const log of [out.own, out.provLog, out.cultLog, out.relLog]) {
        assert.ok(Array.from(log.year).every((year) => year <= 320));
    }
    for (let r = 1; r < out.end.owner.length; r++) {
        const last = out.own.off[r + 1] - 1;
        assert.equal(out.end.owner[r], last < out.own.off[r] ? -1 : out.own.owner[last]);
        const pv = out.provLog.off[r + 1] - 1;
        assert.equal(out.end.prov[r], pv < out.provLog.off[r] ? -1 : out.provLog.val[pv]);
        if (out.end.prov[r] >= 0) assert.ok(Number.isFinite(out.end.adminDays[r]));
    }
});

test('hv8 dates a normal turn on the cutoff with the same months as a later cutoff', () => {
    const code = (name) => fs.readFileSync(path.join(coreDir, name + '.js'), 'utf8');
    const polity = code('history/polity').replace(
        'function looseKind(q, y) {',
        "function looseKind(q, y) { if (y === 320) return 'nomadic';"
    );
    const overrides = { 'history/polity': code('culture-ext') + '\n' + polity };
    const dates = (end) => {
        const out = runPolityScenario(45, overrides, { histV: 8, end, stage: 5 });
        return Array.from(out.end.countries, (c) => {
            assert.equal(c.loose, 'nomadic');
            return out.polities[c.p].gov.at(-1)[0];
        });
    };
    const years = dates(320);
    assert.ok(years.some((y) => y > 310 && y < 320));
    assert.deepEqual(years, dates(321));
});

test('hv7 records nomadic rule in the normal turn and never classifies at an off-turn cutoff', () => {
    const code = (name) => fs.readFileSync(path.join(coreDir, name + '.js'), 'utf8');
    // Force a change in subsistence at a known turn independently of the seed's geography.
    const polity = code('history/polity').replace(
        'function looseKind(q, y) {',
        `function looseKind(q, y) {
            if (y === 321) throw Error('unexpected terminal classification');
            if (y >= 310) return 'nomadic';`
    );
    const overrides = { 'history/polity': code('culture-ext') + '\n' + polity };
    const { AdminSys } = loadCore(['admin']);
    const out = runPolityScenario(45, overrides, { histV: 7, end: 321, stage: 5 });
    assert.ok(out.end.countries.length > 0);
    for (const country of out.end.countries) {
        const q = out.polities[country.p];
        assert.equal(country.loose, 'nomadic');
        assert.equal(AdminSys.mapClassAt(q, 321), 'nomad');
        assert.equal(AdminSys.mapClass(country), AdminSys.mapClassAt(q, 321));
        assert.ok(q.gov.at(-1)[0] < 321);
    }
    assert.equal(out.end.provinces.length, 0);
});

test('hv6 reuses historical identities, dated names, seats and territory on the present map', () => {
    const end = 321;
    const out = runPolityScenario(45, {}, { histV: 6, end, stage: 5 });
    const { provLog, provinces } = out;
    const current = out.end;
    assert.ok(current.provinces.length >= 2);
    assert.equal(provinces.filter(p => p.abolished == null).length, current.provinces.length);
    const seen = new Set();
    for (let r = 1; r < current.prov.length; r++) {
        const last = provLog.off[r + 1] - 1;
        const v = last < provLog.off[r] ? -1 : provLog.val[last];
        assert.equal(v, current.prov[r]);
        if (v < 0) continue;
        seen.add(v);
        const p = current.provinces[current.provIdx[v]];
        const historic = provinces[v];
        assert.equal(p.pv, v);
        assert.equal(p.country, current.countryOfP[current.owner[r]]);
        assert.equal(p.name, historic.names.at(-1)[1]);
        assert.equal(p.name, historic.name);
        assert.ok(p.name.endsWith(p.rank));
        assert.equal(p.royal, p.rank === '王领');
        assert.equal(historic.creationSeat[1], p.seat);
        assert.equal(historic.seats.at(-1)[1], p.seatRegion);
        assert.equal(current.prov[p.seatRegion], v);
        assert.ok(historic.created < end);
    }
    assert.equal(seen.size, current.provinces.length);
});

test('hv6 province seats follow the accessible roads of the selected year and population pressure', () => {
    const G = loadCore(['human-rules', 'human-anchors', 'history/regions', 'history/administration', 'history/province-regime'], {});
    G.HistoryCities = { cityExists: () => true };
    const R = {
        nR: 3,
        Heap: G.HistoryRegions.Heap,
        off: [0, 0, 1, 3, 4],
        nbr: [2, 1, 3, 2],
        eid: [0, 0, 1, 1],
        edges: [
            { km: 60, rough: 4 },
            { km: 72, rough: 0 }
        ]
    };
    const route = G.HistoryAdministration.create({
        h: {}, R, D: {}, C: { roads: [], cities: [], lanes: [] }, admin: { road: 90, response: 80 }
    });
    route.roadYear[0] = 150;
    const plan = (year, weight, kind = 'feudal') => G.RegimeProvinces.historicalPlan({
        preferred: 1,
        target: 4 * G.RegimeProvinces.PROFILE[kind].q,
        maxSeats: 3,
        districts: [1, 2, 3].map(region => ({ region, weight, town: region === 2 ? 0 : 1000 })),
        travel: seat => route.reachable({ seat, owner: [-1, 0, 0, 0], year })
    });
    assert.equal(plan(100, 0.5).length, 1);
    assert.equal(plan(100, 1, 'admin').length, 1);
    assert.equal(plan(100, 1).length, 2);
    assert.deepEqual([...plan(100, 1)[1].regions], [2, 3]);
    assert.deepEqual([...plan(150, 1)[0].regions], [1, 2]);
});

test('hv5 can establish a province at a normal tick before the cutoff', () => {
    const end = 321;
    const out = runPolityScenario(45, {}, { histV: 5, end, stage: 5 });
    const q = out.polities.find(p => p.org != null);
    assert.ok(q && q.born < q.org && q.org < end);
    assert.ok(out.provinces.some(p => p.created === q.org && p.hist[0] === q.org));
});

test('hv5 leaves small states unorganized at the cutoff while hv4 still replays terminal organization', () => {
    const end = 321;
    const old = runPolityScenario(42, {}, { histV: 4, end });
    const current = runPolityScenario(42, {}, { histV: 5, end });
    assert.equal(old.polities.filter(q => q.org === end).length, 2);
    assert.equal(old.provinces.filter(p => p.created === end).length, 2);
    assert.ok(current.polities.some(q => q.died === null));
    assert.ok(current.polities.every(q => q.org !== end));
    assert.equal(current.provinces.length, 0);
    assert.ok(current.end.prov.every(p => p < 0));
});
