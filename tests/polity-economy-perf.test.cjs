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

function runPolityScenario(seed, overrides = {}) {
    const G = loadCore(
        [
            'noise-core',
            'noise',
            'libraries',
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
    const end = 320;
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
    for (let s = 1; s <= 4; s++) for (let r = 1; r <= regions; r++) Y[s * nn + r] = 0;
    const D = {
        NN: nn,
        E: end,
        Y,
        cradles: [],
        ancient: [],
        ancientOf: new Int16Array(nn).fill(-1),
        ancientEnd: new Float64Array(nn),
        finalStage: new Int8Array(nn).fill(4),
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
    const out = G.HistoryPolity.run(h, R, D, C, {
        countries: [],
        origin: G.HistoryPeoples.origins(h, R),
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
