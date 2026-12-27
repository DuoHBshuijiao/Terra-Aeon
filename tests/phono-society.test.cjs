'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const g = vm.createContext({});
g.self = g;
for (const file of [
    'libraries',
    'toponymy',
    'han-toponymy',
    'phono-toponymy',
    'culture-ext',
    'naming',
    'human-rules',
    'noise-core',
    'noise',
    'history/regions',
    'history/province-regime',
    'history/date',
    'history/query',
    'history/territory',
    'history/polity',
    'life-paths',
    'life'
]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../site/engine/core', file + '.js'), 'utf8'), g, {
        filename: file
    });
}
const expected = {
    'phono-maritime': ['romance', '宰相'],
    'phono-steppe': ['steppe', '大那颜'],
    'phono-desert': ['arabic', '维齐尔'],
    'phono-island': ['malay', '盘陀诃罗'],
    'phono-roman': ['latin', '近卫军长官'],
    'phono-germanic': ['germanic', '宫相'],
    'phono-slavic': ['slavic', '大贵族'],
    'phono-celtic': ['celtic', '王室总管'],
    'phono-savanna': ['savanna', '王庭总管'],
    'phono-cordillera': ['cordillera', '大总管'],
    'east-hybrid': ['japanese', '关白']
};
const CE = g.CultureExt;
function snapshot(id) {
    return JSON.parse(JSON.stringify(g.CULTURE_LIBRARIES.find((l) => l.id === id)));
}
function history(lib, key) {
    const q = {
        id: 0,
        born: 0,
        died: 60,
        civ: 0,
        initialCiv: 0,
        rulingCulture: [[0, 0]],
        dyn: [],
        lin: 0,
        parents: [],
        children: [],
        republic: key === 'republic'
    };
    const libAt = () => lib;
    const rnd = g.Life.random(lib.id);
    g.HistoryPolity.buildDynastyHouses(q, [q], libAt, rnd, CE);
    g.HistoryPolity.buildDynastyRulers(q, {
        CE,
        libAt,
        rnd,
        end: 60,
        govKey: () => key,
        formAt: () => 'kingdom',
        religions: [],
        regCount: new Map(),
        firstOf: new Map()
    });
    return q;
}
test('表音库的姓、名与地名同音系，分池无重名，快照与传姓保留原值', () => {
    assert.equal(Object.keys(g.PhonoEngine.providers).length, Object.keys(expected).length);
    for (const id of Object.keys(expected)) {
        const lib = snapshot(id);
        g.HumanRules.validateLibrary(lib, 'culture');
        const { people, family } = CE.ext(lib);
        const seen = new Set(Object.values(lib.n).flat());
        assert.ok(people.surnames.length >= 16 && people.given.length >= 48, id);
        for (const name of [...people.surnames, ...people.given]) {
            assert.ok(g.PhonoEngine.providers[id].allowed(name), id + name);
            assert.ok(!seen.has(name), id + name);
            seen.add(name);
        }
        const cfg = { cultureSelection: [], customLibraries: [lib] };
        const [normalized] = g.NameGen.libraries(cfg);
        const roll = () => g.Life.rollName({ civs: [{ libId: id }] }, cfg, 0, 123, 'm');
        const full = roll();
        assert.equal(roll(), full);
        assert.equal(full.includes('·'), family !== 'japanese', id);
        assert.ok(people.given.some((n) => full.includes(n)) && people.surnames.some((s) => full.includes(s)), full);
        const child = CE.personName(normalized, () => 0, { surname: people.surnames[3] });
        assert.equal(child.surname, people.surnames[3]);
        assert.equal(child.given, people.given[0]);
    }
});
test('君主、王朝、国号、政府、官阶按族系，执政者和起义首领沿用当地姓名顺序', () => {
    for (const [id, [family, minister]] of Object.entries(expected)) {
        const lib = snapshot(id);
        const x = CE.ext(lib);
        assert.equal(x.family, family);
        assert.equal(x.gov.minister, minister);
        assert.equal(g.LifePaths.rankTitle('official', 6, { family, govKey: 'king' }), minister);
        assert.equal(x.regnal === 'temple', false);
        assert.doesNotMatch(JSON.stringify([lib.t, x.gov, x.ruler]), /郡县|丞相|都护府|三省六部|羁縻州|单于/);
        const q = history(lib, 'king');
        assert.equal(q.gov[0][1], x.gov.org.king);
        assert.ok(q.houseName.includes(q.house));
        assert.ok(x.people.surnames.includes(q.house));
        for (const r of q.rulers) {
            assert.equal(r[2], x.ruler.king);
            assert.ok(x.people.given.includes(r[5]));
            assert.doesNotMatch(r[1], /太祖|太宗|末帝/);
        }
        for (const key of ['republic', 'rebel']) {
            const r = history(lib, key).rulers[0];
            assert.ok(
                x.people.surnames.some((surname) => r[1] === CE.fullName(family, { given: r[5], surname })),
                r[1]
            );
        }
    }
});
test('用户姓名与官制覆盖优先，古典汉语仍用庙号，新版默认启用 12 库', () => {
    const custom = snapshot('phono-desert');
    custom.x.people = { surnames: ['自定家名'], given: ['自定名'] };
    custom.x.gov = { minister: '自定首席', org: { king: '自定会议' } };
    custom.t.monarchy = ['自定国号'];
    const [lib] = g.NameGen.libraries({ cultureSelection: [custom.id], customLibraries: [custom] });
    assert.equal(CE.ext(lib).gov.minister, '自定首席');
    assert.equal(lib.t.monarchy[0], '自定国号');
    const q = history(lib, 'king');
    assert.equal(q.gov[0][1], '自定会议');
    assert.equal(q.house, '自定家名');
    assert.equal(q.rulers[0][5], '自定名');
    assert.equal(g.NameGen.libraries({}).length, 12);
    assert.match(history(snapshot('han-classical'), 'king').rulers[0][1], /^太祖 /);
});

test('同样的行政区划按文化命名，封臣从家族池取名', () => {
    const W = 24;
    const cells = new Int32Array(W);
    const NB = new Int32Array(W * 8).fill(-1);
    for (let i = 1; i < W; i++) {
        NB[i * 8 + 3] = i - 1;
        NB[(i - 1) * 8 + 4] = i;
    }
    function provinces(lib, kind) {
        const settlements = [2, 20].map((i, j) => ({ name: lib.n.cities[j], x: 2 * i, y: 0, pop: 500 }));
        return g.RegimeProvinces.partition({
            h: {
                W,
                N: W,
                NB,
                civLib: [lib],
                settlements,
                gdist: (a, b) => Math.abs(a - b),
                domain: new Uint8Array(W).fill(1),
                biome: cells,
                Pr: cells,
                e: cells,
                order: cells,
                slopeN: cells
            },
            pop: new Float32Array(W).fill(100),
            state: cells,
            countryF: new Int32Array(W * 4),
            countries: [{ civ: 0 }],
            cities: settlements,
            capital: [0],
            classOf: () => kind,
            seed: 42
        }).provinces;
    }
    for (const [id, ranks] of [
        ['phono-roman', ['首都区', '行省']],
        ['phono-desert', ['王庭直辖区', '瓦利辖区']],
        ['han-classical', ['府', '郡']]
    ]) {
        const result = provinces(snapshot(id), 'admin');
        assert.deepEqual(
            Array.from(result, (p) => p.rank),
            ranks
        );
    }
    const lib = snapshot('phono-germanic');
    const holder = provinces(lib, 'feudal').find((p) => !p.royal).holder;
    assert.ok(CE.ext(lib).people.surnames.includes(holder));
});
