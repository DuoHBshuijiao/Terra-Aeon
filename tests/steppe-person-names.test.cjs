'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const words = require('../src/society/steppe-person-names.json');
const store = new Map();
const g = vm.createContext({ localStorage: { getItem: (k) => store.get(k), setItem: (k, v) => store.set(k, v) } });
g.self = g.window = g;
for (const file of [
    'libraries',
    'toponymy',
    'han-toponymy',
    'phono-toponymy',
    'anthroponymy',
    'culture-ext',
    'naming',
    'human-rules',
    '../app/home'
]) {
    vm.runInContext(fs.readFileSync(path.resolve(__dirname, '../site/engine/core/' + file + '.js'), 'utf8'), g, {
        filename: file
    });
}
const lib = g.CULTURE_LIBRARIES.find((l) => l.id === 'phono-steppe');
const profile = g.PhonoEngine.providers[lib.id];
const names = g.Anthroponymy;
const draw = (i, options = {}) => names.draw(lib, { histV: 10, seed: 'sample/' + i, ...options });

test('草原独立人名表可拼读，词根不重复，个人名及氏族与地名分离', () => {
    const roots = [...Object.values(words.groups).flat(), ...words.clanRoots];
    const suffixes = [...Object.values(words.givenSuffixes).flat(), ...words.clanSuffixes, words.fatherSuffix];
    assert.equal(new Set(roots).size, roots.length);
    assert.equal(new Set(suffixes).size, suffixes.length);
    for (const token of [...roots, ...suffixes]) {
        assert.ok(profile.isValidRaw(token), token);
        assert.match(token, /^(?:[btkgdmnrlshq]?[aeiou][nrltkg]?)+$/);
    }
    const places = new Set(Object.values(lib.n).flat());
    const given = new Set(),
        clans = new Set();
    for (let i = 0; i < 1200; i++) {
        const name = draw(i);
        assert.deepEqual(name, draw(i));
        assert.equal(name.full, name.given + '·' + name.surname);
        for (const part of [name.given, name.surname]) {
            assert.ok(profile.allowed(part) && !places.has(part));
        }
        given.add(name.given);
        clans.add(name.surname);
    }
    assert.ok(given.size > 200 && clans.size > 40);
    assert.ok([...clans].every((x) => !given.has(x)));
    const a = draw(0);
    assert.notEqual(draw(0, { used: new Set([a.full]) }).full, a.full);
    assert.notEqual(draw(0, { ancestors: [a.given] }).given, a.given);
});

test('词表覆盖、旧版本和其余表音文化沿用各自规则', () => {
    const req = { histV: 10, seed: 'test' };
    assert.equal(draw(0, { histV: 9 }), undefined);
    assert.equal(names.draw({ id: 'phono-maritime' }, req), undefined);
    const copy = structuredClone(lib);
    const { given, surnames } = copy.x.people;
    copy.x.people = { given, surnames };
    assert.deepEqual(names.draw(copy, req), names.draw(lib, req));
    copy.x.people.given[0] = '自定';
    assert.equal(names.draw(copy, req), undefined);
});

test('君主按本支父子和兄弟派生，隔代、幼侄、换支不借前任作父名', () => {
    const q = {
        id: 1,
        houses: [
            [0, '阿兰'],
            [65, '苏伦']
        ],
        rulers: ['found', 'son', 'brother', 'regency', 'regency', 'son', 'son', 'abdicated'].map((r, i) => [
            i * 10,
            '旧名',
            '可汗',
            +(i >= 6),
            1,
            '旧名',
            r
        ])
    };
    names.rulers(q, () => lib, 10, 23, new Set([3]), new Set([4]));
    const segments = q.rulers.map((r) => r[1].split('·'));
    assert.deepEqual(
        segments.map((s) => s.length),
        [2, 3, 3, 2, 2, 3, 2, 3]
    );
    assert.ok(segments[1][1].startsWith(q.rulers[0][5]));
    assert.equal(segments[1][1], segments[2][1]);
    assert.ok(segments[7][1].startsWith(q.rulers[6][5]));
    q.rulers.forEach((row, i) => {
        assert.equal(row[5], segments[i][0]);
        assert.equal(segments[i].at(-1), q.houses[row[3]][1]);
    });
});

test('新建世界默认选择 12 库，原版、混选、旧版回退及快照相互独立', async () => {
    await g.Home.loadBuiltin();
    const desk = g.Home.desk;
    assert.deepEqual(
        desk
            .list()
            .slice(0, 12)
            .map((l) => l.id),
        g.NameGen.builtinIds()
    );
    const saved = g.Home.snapshot();
    assert.equal(saved.custom.length, 12);
    assert.ok(saved.custom.every((l) => g.Toponymy.get(l.id)));
    assert.ok(
        names.steppe(
            saved.custom.find((l) => l.id === lib.id),
            10
        )
    );
    assert.equal(g.Home.snapshot(true).custom.length, 32);
    desk.enablePreset(true);
    assert.equal(g.Home.selectedCount(), 32);
    assert.ok(g.Home.snapshot().custom.every((l) => !g.Toponymy.get(l.id)));
    assert.equal(
        g.NameGen.libraries({ histV: 9, cultureSelection: saved.ids, customLibraries: saved.custom }).length,
        12
    );
    desk.enableOnly(lib.id);
    desk.setEnabled('realistic-00', true);
    assert.deepEqual([...desk.enabled()], [lib.id, 'realistic-00']);
    assert.equal(g.Home.snapshot().custom.length, 2);
    desk.enablePreset(false);
    assert.deepEqual(desk.enabled(), g.NameGen.builtinIds());
});
