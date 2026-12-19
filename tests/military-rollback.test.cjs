'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

globalThis.HumanRules = { multiplier: () => 1 };
globalThis.HumanAnchors = { travelDays: () => 2 };
require('../site/engine/core/military.js');

function buildFixture(popGroupsByRegion) {
    const R = {
        nR: 5,
        off: [0, 0, 1, 3, 5, 7, 8],
        nbr: [2, 1, 3, 2, 4, 3, 5, 4],
        eid: [0, 0, 1, 1, 2, 2, 3, 3],
        edges: [
            { a: 1, b: 2, km: 10, rough: 0, sea: false },
            { a: 2, b: 3, km: 10, rough: 0, sea: false },
            { a: 3, b: 4, km: 10, rough: 0, sea: false },
            { a: 4, b: 5, km: 10, rough: 0, sea: false }
        ],
        cx: [0, 1, 2, 3, 4, 5],
        cy: [0, 1, 1, 1, 1, 1]
    };
    const groups = popGroupsByRegion.map((list) => list.map((g) => ({ ...g })));
    const human = {
        total: (r) => (groups[r] || []).reduce((s, g) => s + g.population, 0),
        view: (r) => groups[r] || [],
        adjust: (r, s, c, f, delta) => {
            const target = (groups[r] || []).find((g) => g.species === s && g.culture === c && g.religion === f);
            if (!target) return 0;
            const actual = Math.max(-target.population, delta);
            target.population += actual;
            return actual;
        }
    };
    const food = {
        foodAvailable: Float64Array.from([0, 1.5e7, 2.3e7, 3.1e7, 4.7e7, 5.9e7]),
        foodDemand: Float64Array.from([0, 1e5, 1e5, 1e5, 1e5, 1e5]),
        foodProduction: Float64Array.from([0, 1.1e6, 1.7e6, 2.2e6, 2.9e6, 3.3e6])
    };
    const military = globalThis.Military.create({
        R,
        human,
        species: [{ foodNeed: 1.13 }],
        effectsAt: () => ({}),
        cultureAt: () => null,
        random: () => 0.5
    });
    const owner = [-1, 0, 0, 0, 1, 1];
    military.beginTick({ year: 200, food, owner });
    military.deploy([
        { p: 0, sys: 'standing', stage: 6, cap: 3 },
        { p: 1, sys: 'standing', stage: 6, cap: 4 }
    ]);
    return { military, food, owner };
}

function assertExactFloat64(actual, expected, label) {
    assert.equal(actual.length, expected.length, `${label} length`);
    for (let i = 0; i < expected.length; i++) {
        assert.ok(Object.is(actual[i], expected[i]), `${label}[${i}]: expected ${expected[i]}, got ${actual[i]}`);
    }
}

test('incremental undo journal restores all mutated state bit-for-bit on MIN_WAR rollback', () => {
    // Small populations across 5 regions with standing armies + city walls + multi-hop ringOf:
    // total mobilized stays below MIN_WAR (1000), triggering full rollback.
    const f = buildFixture([
        [],
        [
            { population: 1200, species: 0, culture: 0, religion: 0 },
            { population: 800, species: 0, culture: 1, religion: 0 }
        ],
        [
            { population: 1500, species: 0, culture: 0, religion: 0 },
            { population: 700, species: 0, culture: 1, religion: 0 }
        ],
        [
            { population: 2400, species: 0, culture: 0, religion: 0 },
            { population: 1100, species: 0, culture: 1, religion: 0 }
        ],
        [
            { population: 2200, species: 0, culture: 0, religion: 0 },
            { population: 900, species: 0, culture: 1, religion: 0 }
        ],
        [{ population: 1400, species: 0, culture: 0, religion: 0 }]
    ]);

    const beforeAvailable = f.food.foodAvailable.slice();
    const beforeProduction = f.food.foodProduction.slice();
    const beforeExtra = f.food.militaryExtra.slice();
    const beforeLabor = f.food.militaryLaborLoss.slice();
    const beforeSummary = { ...f.military.output().summary };
    // frontierStrength reads used, remaining(), and station.free for each region
    const beforeStrength = [1, 2, 3, 4, 5].map((r) => f.military.frontierStrength(r));

    assert.ok(beforeSummary.extraFood > 0, 'deploy() should pre-populate summary.extraFood');
    assert.ok(beforeSummary.lostProduction > 0, 'deploy() should pre-populate summary.lostProduction');

    const req = {
        year: 200,
        attacker: 0,
        defender: 1,
        source: 3,
        target: 4,
        edge: 2,
        stage: 6,
        defenderStage: 6,
        cohesion: 0.7,
        defenderCohesion: 0.7,
        city: { walls: true, pop: 3100, capital: true, i: 0 }
    };

    const res = f.military.resolve(req);
    assert.equal(res.id, null);
    assert.equal(res.minor, true);
    assert.equal(res.reason, 'skirmish');
    assert.equal(f.military.output().campaigns.length, 0);

    assertExactFloat64(f.food.foodAvailable, beforeAvailable, 'foodAvailable');
    assertExactFloat64(f.food.foodProduction, beforeProduction, 'foodProduction');
    assertExactFloat64(f.food.militaryExtra, beforeExtra, 'militaryExtra');
    assertExactFloat64(f.food.militaryLaborLoss, beforeLabor, 'militaryLaborLoss');

    const afterSummary = f.military.output().summary;
    assert.ok(Object.is(afterSummary.extraFood, beforeSummary.extraFood), 'summary.extraFood exact restore');
    assert.ok(
        Object.is(afterSummary.lostProduction, beforeSummary.lostProduction),
        'summary.lostProduction exact restore'
    );
    assert.equal(afterSummary.campaigns, 0);
    assert.equal(afterSummary.mobilized, 0);

    // Restoring used + station.free must yield identical frontierStrength on every region
    const afterStrength = [1, 2, 3, 4, 5].map((r) => f.military.frontierStrength(r));
    for (let i = 0; i < beforeStrength.length; i++) {
        assert.ok(
            Object.is(afterStrength[i], beforeStrength[i]),
            `frontierStrength(${i + 1}) should match after rollback`
        );
    }

    // Repeating the same below-threshold attempt must remain idempotent and exact
    const res2 = f.military.resolve(req);
    assert.equal(res2.minor, true);
    assertExactFloat64(f.food.foodAvailable, beforeAvailable, 'foodAvailable after 2nd rollback');
    assertExactFloat64(f.food.foodProduction, beforeProduction, 'foodProduction after 2nd rollback');
    assertExactFloat64(f.food.militaryExtra, beforeExtra, 'militaryExtra after 2nd rollback');
    assertExactFloat64(f.food.militaryLaborLoss, beforeLabor, 'militaryLaborLoss after 2nd rollback');
});

test('non-rollback campaign preserves mutations and deactivates journal for subsequent calls', () => {
    const f = buildFixture([
        [],
        [{ population: 20000, species: 0, culture: 0, religion: 0 }],
        [{ population: 30000, species: 0, culture: 0, religion: 0 }],
        [
            { population: 120000, species: 0, culture: 0, religion: 0 },
            { population: 40000, species: 0, culture: 1, religion: 0 }
        ],
        [
            { population: 80000, species: 0, culture: 0, religion: 0 },
            { population: 20000, species: 0, culture: 1, religion: 0 }
        ],
        [{ population: 25000, species: 0, culture: 0, religion: 0 }]
    ]);

    const beforeAvailable = f.food.foodAvailable.slice();
    const beforeExtra = f.food.militaryExtra.slice();
    const beforeSummary = { ...f.military.output().summary };
    const beforeStrength3 = f.military.frontierStrength(3);
    const beforeStrength4 = f.military.frontierStrength(4);

    const req = {
        year: 200,
        attacker: 0,
        defender: 1,
        source: 3,
        target: 4,
        edge: 2,
        stage: 6,
        defenderStage: 6,
        cohesion: 0.75,
        defenderCohesion: 0.75,
        city: { walls: true, pop: 50000, capital: true, i: 0 }
    };

    const campaign = f.military.resolve(req);
    assert.ok(campaign.id && !campaign.minor, 'campaign above MIN_WAR should be committed');
    assert.ok(campaign.forces.attacker.mobilized + campaign.forces.defender.mobilized >= 1000);
    assert.equal(f.military.output().campaigns.length, 1);

    // Mutations must be preserved
    assert.ok(f.food.foodAvailable[3] < beforeAvailable[3], 'attacker foodAvailable reduced');
    assert.ok(f.food.foodAvailable[4] < beforeAvailable[4], 'defender foodAvailable reduced');
    assert.ok(f.food.militaryExtra[3] > beforeExtra[3], 'attacker militaryExtra increased');
    assert.ok(f.food.militaryExtra[4] > beforeExtra[4], 'defender militaryExtra increased');
    assert.ok(f.military.output().summary.extraFood > beforeSummary.extraFood, 'summary.extraFood increased');
    assert.ok(
        f.military.output().summary.lostProduction > beforeSummary.lostProduction,
        'summary.lostProduction increased'
    );
    assert.ok(f.military.frontierStrength(3) < beforeStrength3, 'attacker used + station.free consumed');
    assert.ok(f.military.frontierStrength(4) < beforeStrength4, 'defender used + station.free consumed');

    // Snapshot state after first committed campaign, then trigger a second attempt that rolls back:
    // the rollback must restore ONLY the second attempt and preserve the first campaign's mutations.
    const midAvailable = f.food.foodAvailable.slice();
    const midProduction = f.food.foodProduction.slice();
    const midExtra = f.food.militaryExtra.slice();
    const midLabor = f.food.militaryLaborLoss.slice();
    const midSummary = { ...f.military.output().summary };
    const midStrength3 = f.military.frontierStrength(3);
    const midStrength4 = f.military.frontierStrength(4);

    // A second campaign on the same exhausted border now falls below MIN_WAR
    const second = f.military.resolve({ ...req, city: null });
    assert.equal(second.minor, true, 'exhausted follow-up should fall below MIN_WAR and roll back');
    assertExactFloat64(f.food.foodAvailable, midAvailable, 'post-campaign foodAvailable');
    assertExactFloat64(f.food.foodProduction, midProduction, 'post-campaign foodProduction');
    assertExactFloat64(f.food.militaryExtra, midExtra, 'post-campaign militaryExtra');
    assertExactFloat64(f.food.militaryLaborLoss, midLabor, 'post-campaign militaryLaborLoss');
    assert.ok(Object.is(f.military.output().summary.extraFood, midSummary.extraFood));
    assert.ok(Object.is(f.military.output().summary.lostProduction, midSummary.lostProduction));
    assert.ok(Object.is(f.military.frontierStrength(3), midStrength3));
    assert.ok(Object.is(f.military.frontierStrength(4), midStrength4));
});
