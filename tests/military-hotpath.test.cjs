'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

// Simple deterministic binary min-heap matching R.Heap interface (push, pop, n, top)
class TestHeap {
    constructor(cap = 128) {
        this.idx = new Int32Array(cap);
        this.val = new Float64Array(cap);
        this.n = 0;
        this.top = 0;
    }
    push(i, v) {
        if (this.n >= this.idx.length) {
            const nextIdx = new Int32Array(this.idx.length * 2);
            const nextVal = new Float64Array(this.val.length * 2);
            nextIdx.set(this.idx);
            nextVal.set(this.val);
            this.idx = nextIdx;
            this.val = nextVal;
        }
        let pos = this.n++;
        while (pos > 0) {
            const p = (pos - 1) >> 1;
            if (this.val[p] <= v) break;
            this.idx[pos] = this.idx[p];
            this.val[pos] = this.val[p];
            pos = p;
        }
        this.idx[pos] = i;
        this.val[pos] = v;
    }
    pop() {
        const ret = this.idx[0];
        this.top = this.val[0];
        const n = --this.n;
        if (n > 0) {
            const lastI = this.idx[n];
            const lastV = this.val[n];
            let pos = 0;
            while (true) {
                let c = pos * 2 + 1;
                if (c >= n) break;
                if (c + 1 < n && this.val[c + 1] < this.val[c]) c++;
                if (this.val[c] >= lastV) break;
                this.idx[pos] = this.idx[c];
                this.val[pos] = this.val[c];
                pos = c;
            }
            this.idx[pos] = lastI;
            this.val[pos] = lastV;
        }
        return ret;
    }
}

globalThis.HumanRules = { multiplier: (x) => Math.exp(x || 0) };
globalThis.HumanAnchors = {
    travelDays: (edge, _species, _culture) => (Math.max(0, edge.km) / 24) * (1 + 0.22 * Math.max(0, edge.rough || 0))
};
require('../site/engine/core/military.js');

function buildGridTerrain(W, H, regionOf, eN, slopeN) {
    const N = W * H;
    const NB = new Int32Array(N * 8).fill(-1);
    const dirs = [
        [-1, -1],
        [0, -1],
        [1, -1],
        [-1, 0],
        [1, 0],
        [-1, 1],
        [0, 1],
        [1, 1]
    ];
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const i = y * W + x;
            for (let d = 0; d < 8; d++) {
                const ny = y + dirs[d][1];
                if (ny < 0 || ny >= H) continue;
                const nx = (x + dirs[d][0] + W) % W;
                NB[i * 8 + d] = ny * W + nx;
            }
        }
    }
    return {
        W,
        H,
        NB,
        eN: eN || new Float32Array(N),
        slopeN: slopeN || new Float32Array(N),
        cellKm: 20,
        gdist: (a, b) => {
            const ax = a % W,
                ay = Math.floor(a / W);
            const bx = b % W,
                by = Math.floor(b / W);
            const dx = Math.abs(ax - bx);
            return Math.hypot(Math.min(dx, W - dx), ay - by);
        }
    };
}

test('frontierStrength matches exact reference with negative/large group keys, used deductions, and standing stations', () => {
    const R = {
        nR: 4,
        off: [0, 0, 2, 4, 5, 6],
        nbr: [2, 3, 1, 4, 1, 2],
        eid: [0, 1, 0, 2, 1, 2],
        edges: [
            { a: 1, b: 2, km: 144, rough: 0, sea: false },
            { a: 1, b: 3, km: 360, rough: 0, sea: true }, // sea neighbor ignored
            { a: 2, b: 4, km: 180, rough: 0, sea: false }
        ],
        cx: [0, 1, 2, 3, 4],
        cy: [0, 1, 1, 1, 1]
    };
    // Include negative culture/religion (-1, -5) and out-of-packed-range culture to exercise both fast integer and string fallback keys
    const groups = [
        [],
        [
            { population: 10000, species: 0, culture: -1, religion: -1 },
            { population: 6000, species: 1, culture: -5, religion: 3 },
            { population: 4000, species: 0, culture: 5000000, religion: 2 }
        ],
        [
            { population: 15000, species: 0, culture: 0, religion: 0 },
            { population: 5000, species: 0, culture: 1, religion: -1 }
        ],
        [{ population: 12000, species: 0, culture: 0, religion: 0 }],
        [{ population: 20000, species: 0, culture: 0, religion: 0 }]
    ];
    const human = {
        total: (r) => groups[r].reduce((s, g) => s + g.population, 0),
        view: (r) => groups[r],
        adjust: (r, s, c, f, delta) => {
            const g = groups[r].find((x) => x.species === s && x.culture === c && x.religion === f);
            if (!g) return 0;
            const actual = Math.max(-g.population, delta);
            g.population += actual;
            return actual;
        }
    };
    const food = {
        foodAvailable: Float64Array.from([0, 1e6, 5e5, 1e6, 1e6]),
        foodDemand: Float64Array.from([0, 1e5, 4.99e5, 1e5, 1e5]),
        foodProduction: Float64Array.from([0, 5e5, 5e5, 5e5, 5e5])
    };
    const military = globalThis.Military.create({
        R,
        human,
        species: [{ foodNeed: 1 }, { foodNeed: 1.2 }],
        effectsAt: () => ({}),
        cultureAt: () => null,
        random: () => 0.5
    });
    const owner = [-1, 0, 0, 0, -1];
    military.beginTick({ year: 100, food, owner });
    military.deploy([{ p: 0, sys: 'feudal', stage: 5, cap: 1 }]);

    // Region 4 is unowned (p = -1, warband rate = 0.04 * 1.3 = 0.052)
    const s4 = military.frontierStrength(4);
    assert.equal(s4, Math.floor(20000 * (0.04 * 1.3)));

    // Region 1 has polity 0 (feudal: reserveSum = 0.12 + 0.8 = 0.92, rate = 0.04 * 0.92)
    // Neighbor 2 is land & owned by 0 (km=144 -> / (1 + 144/720) = / 1.2); neighbor 3 is sea -> ignored
    const s1Before = military.frontierStrength(1);
    assert.ok(s1Before > 0, 'frontierStrength(1) should be positive');
    const snapshot = new Float64Array(owner.length).fill(-1);
    const view = human.view;
    let reads = 0;
    human.view = (r) => {
        reads++;
        return view(r);
    };
    assert.equal(military.frontierStrength(1, snapshot), s1Before);
    assert.equal(reads, 2);
    assert.equal(snapshot[3], -1, 'a sea edge must not pull in a neighbouring garrison');
    const second = military.frontierStrength(2, snapshot);
    assert.equal(reads, 2, 'both local estimates are already known during scoring');
    human.view = view;
    assert.equal(second, military.frontierStrength(2));
    assert.equal(military.frontierStrength(4, snapshot), s4);

    // Run a campaign from 1 -> 2 is invalid (same owner), so test 2 -> 4 (unowned) to consume used in region 1 & 2
    const rec = military.resolve({
        year: 100,
        attacker: 0,
        defender: -1,
        source: 2,
        target: 4,
        edge: 2,
        stage: 5,
        defenderStage: 2,
        cohesion: 0.7,
        defenderCohesion: 0.5
    });
    assert.ok(rec.forces.attacker.mobilized > 0);
    const s1After = military.frontierStrength(1);
    assert.ok(s1After < s1Before, 'frontierStrength(1) must decrease after mobilization consumes used/standing');
    assert.equal(military.frontierStrength(1, snapshot.fill(-1)), s1After);
    const effect = military.output().effects.find((e) => e.campaignId === rec.id);
    assert.deepEqual(effect.regions, effect.exposure.map((e) => e.region));
    // Calling frontierStrength repeatedly without state changes must be bit-for-bit deterministic
    assert.ok(Object.is(military.frontierStrength(1), s1After));
    assert.ok(Object.is(military.frontierStrength(2), military.frontierStrength(2)));
});

test('routeFor and refineRoute produce identical paths across repeated calls with stamp reuse', () => {
    // 6x4 coarse grid -> 12x8 fine grid
    // Region 1: x in [0..2], Region 2: x in [3..5], Region 3: detached (no coarse path to 1)
    const W = 6,
        H = 4;
    const regionOf = new Int32Array(W * H);
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            regionOf[y * W + x] = x < 3 ? 1 : 2;
        }
    }
    const terrain = buildGridTerrain(W, H, regionOf);
    const FW = W * 2,
        FH = H * 2;
    // Place a fine-grid lake obstacle blocking the direct horizontal line at y=2..3, x=5..6
    const wet = new Uint8Array(FW * FH);
    wet[2 * FW + 5] = 1;
    wet[3 * FW + 5] = 1;
    wet[2 * FW + 6] = 1;
    wet[3 * FW + 6] = 1;

    const prevOverland = globalThis.NavigationOverland;
    globalThis.NavigationOverland = {
        create: () => ({
            dryLine: (a, b) => {
                // Sample 16 points along segment; fail if any hits a wet cell
                const steps = 16;
                for (let k = 0; k <= steps; k++) {
                    const t = k / steps;
                    const px = Math.floor(a.x + (b.x - a.x) * t);
                    const py = Math.floor(a.y + (b.y - a.y) * t);
                    if (py < 0 || py >= FH) return false;
                    const wx = ((px % FW) + FW) % FW;
                    if (wet[py * FW + wx]) return false;
                }
                return true;
            },
            clearStep: (i, dx, dy, j) => {
                if (wet[i] || wet[j]) return false;
                if (dx && dy) {
                    const x = i % FW,
                        y = (i - x) / FW;
                    const nx = (x + dx + FW) % FW;
                    if (wet[y * FW + nx] || wet[(y + dy) * FW + x]) return false;
                }
                return true;
            }
        })
    };

    try {
        const R = {
            nR: 2,
            off: [0, 0, 1, 2],
            nbr: [2, 1],
            eid: [0, 0],
            edges: [{ a: 1, b: 2, km: 60, rough: 0, sea: false }],
            regionOf,
            center: [0, 1 * W + 1, 1 * W + 4], // coarse centers (1,1) -> fine (3,3), (4,1) -> fine (9,3)
            Heap: TestHeap
        };
        const fullTerrain = { P: { W: FW, H: FH } };

        const runOnce = () => {
            const pop = [0, 100000, 100000];
            const human = {
                total: (r) => pop[r],
                view: (r) => [{ population: pop[r], species: 0, culture: 0, religion: 0 }],
                adjust: (r, _s, _c, _f, n) => {
                    pop[r] += n;
                    return n;
                }
            };
            const food = {
                foodAvailable: Float64Array.from([0, 1e8, 1e8]),
                foodDemand: Float64Array.from([0, 0, 0]),
                foodProduction: Float64Array.from([0, 1e7, 1e7])
            };
            const military = globalThis.Military.create({
                R,
                terrain,
                fullTerrain,
                human,
                species: [{ foodNeed: 1 }],
                effectsAt: () => ({}),
                cultureAt: () => null,
                random: () => 0.5
            });
            military.beginTick({ year: 100, food, owner: [-1, 0, 1] });
            const rec1 = military.resolve({
                year: 100,
                attacker: 0,
                defender: 1,
                source: 1,
                target: 2,
                edge: 0,
                stage: 4,
                defenderStage: 4,
                cohesion: 0.7,
                defenderCohesion: 0.7
            });
            // Also resolve in the reverse direction to verify cached route reversal
            const rec2 = military.resolve({
                year: 100,
                attacker: 1,
                defender: 0,
                source: 2,
                target: 1,
                edge: 0,
                stage: 4,
                defenderStage: 4,
                cohesion: 0.7,
                defenderCohesion: 0.7
            });
            return { r1: rec1.route, r2: rec2.route };
        };

        const a = runOnce();
        const b = runOnce();
        assert.ok(a.r1 && a.r1.points.length > 2, 'refineRoute should detour around wet obstacle');
        // Detour must avoid all wet cells
        for (const [px, py] of a.r1.points) {
            const cell = Math.floor(py) * FW + (((Math.floor(px) % FW) + FW) % FW);
            assert.equal(wet[cell], 0, `route point (${px},${py}) must not land on wet cell`);
        }
        assert.deepEqual(a.r1, b.r1, 'repeated runs must produce identical refined routes');
        assert.deepEqual(a.r2.points, a.r1.points.slice().reverse(), 'reverse source must reverse points');
        assert.deepEqual(a.r2.regions, [2, 1], 'reverse source must reverse regions');
        assert.equal(a.r2.km, a.r1.km, 'reverse source must preserve km');
    } finally {
        globalThis.NavigationOverland = prevOverland;
    }
});

test('overlapping campaign corridors reuse only shared coarse steps within one world', () => {
    const W = 6, H = 3;
    // Both routes start 7 -> 8 -> 9, then continue east to 10 or south to 15.
    const regionOf = new Int32Array(W * H);
    regionOf.set([1, 1, 1, 2], 7);
    regionOf[15] = 3;
    const R = {
        nR: 3, regionOf, Heap: TestHeap, center: [0, 7, 10, 15],
        off: [0, 0, 2, 3, 4], nbr: [2, 3, 1, 1], eid: [0, 1, 0, 1],
        edges: [{ a: 1, b: 2, km: 60 }, { a: 1, b: 3, km: 60 }]
    };
    const terrain = buildGridTerrain(W, H, regionOf);
    const previous = globalThis.NavigationOverland;
    const checks = [];
    globalThis.NavigationOverland = {
        create: () => ({
            dryLine: () => true,
            dryLineBoth: (p, q) => {
                checks.push([p.x, p.y, q.x, q.y]);
                return true;
            }
        })
    };
    try {
        for (let run = 0; run < 2; run++) {
            checks.length = 0;
            const human = {
                total: () => 100000,
                view: () => [{ species: 0, culture: 0, religion: 0, population: 100000 }],
                adjust: (r, s, c, f, delta) => delta
            };
            const military = globalThis.Military.create({
                R, terrain, fullTerrain: { P: { W: W * 2, H: H * 2 } }, human,
                species: [{ foodNeed: 1 }], effectsAt: () => ({}), cultureAt: () => null, random: () => 0.5
            });
            const food = {
                foodAvailable: new Float64Array(4).fill(1e8),
                foodDemand: new Float64Array(4),
                foodProduction: new Float64Array(4).fill(1e7)
            };
            military.beginTick({ year: 100, food, owner: [-1, 0, 1, 2] });
            for (const target of [2, 3]) {
                const record = military.resolve({
                    year: 100, source: 1, target, attacker: 0, defender: target - 1, edge: target - 2,
                    stage: 4, defenderStage: 4, cohesion: 0.7, defenderCohesion: 0.7,
                    allies: { attacker: [], defender: [] }
                });
                assert.equal(Object.hasOwn(record, 'allies'), false);
                assert.deepEqual(record.route.points, [[3, 3], [5, 3], [7, 3], target === 2 ? [9, 3] : [7, 5]]);
            }
            assert.deepEqual(checks, [[5, 3, 3, 3], [7, 3, 5, 3], [9, 3, 7, 3], [7, 5, 7, 3]]);
        }
    } finally {
        globalThis.NavigationOverland = previous;
    }
});

test('recruit handles multi-unit reserves, wanted=0 skip, holy-war filter, compOf ordering, and chronicle formatting', () => {
    const R = {
        nR: 2,
        off: [0, 0, 1, 2],
        nbr: [2, 1],
        eid: [0, 0],
        edges: [{ a: 1, b: 2, km: 24, rough: 0.5, sea: false }],
        cx: [0, 1, 2],
        cy: [0, 1, 1]
    };
    const groups = [
        [],
        [
            { population: 120000, species: 0, culture: 0, religion: 1 },
            { population: 80000, species: 0, culture: 1, religion: 2 }, // excluded by holy-war for religion 1
            { population: 5, species: 0, culture: 2, religion: 1 } // wanted = 0 (floor(5 * 0.04 * 0.92) = 0)
        ],
        Array.from({ length: 6 }, (_, culture) => ({ population: 15000, species: 0, culture, religion: 2 }))
    ];
    let travelCalls = 0;
    const origTravel = globalThis.HumanAnchors.travelDays;
    globalThis.HumanAnchors.travelDays = (edge, sp, cu) => {
        travelCalls++;
        return origTravel(edge, sp, cu);
    };
    try {
        const human = {
            total: (r) => groups[r].reduce((s, g) => s + g.population, 0),
            view: (r) => groups[r],
            adjust: (r, s, c, f, delta) => {
                const g = groups[r].find((x) => x.species === s && x.culture === c && x.religion === f);
                if (!g) return 0;
                const actual = Math.max(-g.population, delta);
                g.population += actual;
                return actual;
            }
        };
        const food = {
            foodAvailable: Float64Array.from([0, 5e7, 5e7]),
            foodDemand: Float64Array.from([0, 1e5, 1e5]),
            foodProduction: Float64Array.from([0, 5e6, 5e6])
        };
        const military = globalThis.Military.create({
            R,
            human,
            species: [{ foodNeed: 1 }],
            effectsAt: () => ({}),
            cultureAt: () => null,
            random: () => 0.5
        });
        military.beginTick({ year: 300, food, owner: [-1, 0, 1] });
        military.deploy([
            { p: 0, sys: 'feudal', stage: 5, cap: 1 },
            { p: 1, sys: 'merc', stage: 5, cap: 2 }
        ]);
        const rec = military.resolve({
            year: 300,
            attacker: 0,
            defender: 1,
            source: 1,
            target: 2,
            edge: 0,
            objective: 'holy-war',
            religion: 1,
            stage: 5,
            defenderStage: 5,
            cohesion: 0.7,
            defenderCohesion: 0.7,
            city: { walls: true, pop: 40000, capital: true, i: 0 }
        });

        // Attacker had 3 groups: religion 2 skipped, pop=5 wanted=0 skipped -> only 1 group + 1 standing travelDays call
        assert.ok(travelCalls <= 3, `expected wanted=0 group to skip travelDays, got ${travelCalls} calls`);
        assert.ok(rec.forces.attacker.comp.length >= 2, 'feudal reserve splits into levy + knight (+ retinue)');
        // Check both grouping paths against the original report order and accounting.
        const { attacker, defender } = rec.forces;
        assert.deepEqual(
            attacker.groups.map((g) => [g.culture, g.unit]),
            [[0, 'knight'], [0, 'levy'], [0, 'retinue'], [1, 'retinue']]
        );
        const cultures = groups[2].map((g) => g.culture);
        assert.deepEqual(
            defender.groups.map((g) => [g.culture, g.unit]),
            [
                ...cultures.flatMap((c) => [[c, 'merc'], [c, 'militia']]),
                ...['guard', 'frontier', 'watch'].flatMap((unit) => cultures.map((c) => [c, unit]))
            ]
        );
        for (const force of [attacker, defender]) {
            assert.equal(force.groups.reduce((n, g) => n + g.mobilized, 0), force.mobilized);
            for (const cause of ['combat', 'disease', 'starvation']) {
                assert.equal(force.groups.reduce((n, g) => n + g.deaths[cause], 0), force.deaths[cause]);
            }
        }
        // Verify compOf is sorted descending by count
        for (let i = 1; i < rec.forces.attacker.comp.length; i++) {
            assert.ok(rec.forces.attacker.comp[i - 1][1] >= rec.forces.attacker.comp[i][1]);
        }
        // Verify chronicle events are chronologically ordered and contain zh-CN formatted mobilization numbers
        assert.ok(rec.events.length >= 4);
        for (let i = 1; i < rec.events.length; i++) {
            assert.ok(rec.events[i].dayOffset >= rec.events[i - 1].dayOffset);
            assert.ok(Number.isFinite(rec.events[i].at));
            assert.ok(rec.events[i].month >= 1 && rec.events[i].month <= 12);
            assert.ok(rec.events[i].day >= 1);
        }
        const mobEv = rec.events.find((e) => e.type === 'mobilization');
        assert.ok(mobEv);
        assert.ok(
            mobEv.detail.includes(rec.forces.attacker.mobilized.toLocaleString('zh-CN')),
            `expected zh-CN formatted attacker count in "${mobEv.detail}"`
        );
        assert.ok(
            mobEv.detail.includes(rec.forces.defender.mobilized.toLocaleString('zh-CN')),
            `expected zh-CN formatted defender count in "${mobEv.detail}"`
        );
    } finally {
        globalThis.HumanAnchors.travelDays = origTravel;
    }
});
