'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const g = vm.createContext({});
g.self = g;
for (const file of [
    'libraries',
    'toponymy',
    'han-toponymy',
    'phono-toponymy',
    'anthroponymy',
    'culture-ext',
    'naming',
    'history/date',
    'history/polity',
    'life'
]) {
    vm.runInContext(fs.readFileSync(path.resolve(__dirname, '../site/engine/core/' + file + '.js'), 'utf8'), g, {
        filename: file
    });
}
const ids = Object.keys(g.PhonoEngine.providers).filter((id) => id !== 'phono-steppe');
const names = g.Anthroponymy;
const libOf = (id) => g.CULTURE_LIBRARIES.find((l) => l.id === id);
const bookOf = (id) => require('../src/society/' + id.replace(/^phono-/, '') + '-person-names.json');
const draw = (id, i, options = {}) => names.draw(libOf(id), { histV: 11, seed: 'sample/' + i, ...options });

test('十个表音人名文件均独立装载，模板和译写可扩充', () => {
    assert.equal(ids.length, 10);
    for (const id of ids) {
        const book = bookOf(id);
        assert.equal(book.id, id);
        assert.ok(book.givenRoots.length >= 24 && book.clanRoots.length >= 12, id);
        for (const row of [
            book.givenRoots,
            book.clanRoots,
            book.clanEndings,
            ...Object.values(book.givenEndings),
            book.branches,
            book.echoRoots
        ].filter(Boolean)) {
            assert.ok(row.length);
            assert.equal(new Set(row.map((s) => s.split('=')[0])).size, row.length, id);
            for (const token of row) {
                if (id === 'phono-desert' && row === book.givenRoots) assert.match(token, /^[btkdmnsrlzhqgf]{3}$/);
                else if (id === 'phono-desert' && Object.values(book.givenEndings).includes(row))
                    assert.match(token, /^[a-z]*1[a-z]*2[a-z]*3[a-z]*$/);
                else assert.match(token, /^[a-z]+(=\p{Script=Han}+)?$/u);
            }
        }
        // 回填扩词表时逐个检查，避免某一词根或词尾因为非法音节被整批跳过。
        const profile = g.PhonoEngine.providers[id];
        for (const [roots, endings] of [
            [book.givenRoots, Object.values(book.givenEndings).flat()],
            [book.clanRoots, book.clanEndings]
        ]) {
            const accepted = new Set();
            const personal = roots === book.givenRoots;
            for (const root of roots)
                for (const end of endings) {
                    const [a, left] = root.split('=');
                    const [b, right] = end.split('=');
                    const raw =
                        personal && id === 'phono-desert'
                            ? b.replace(/[123]/g, (n) => a[Number(n) - 1])
                            : personal && id === 'phono-savanna'
                              ? b + a
                              : a + b;
                    if (!profile.isValidRaw(raw)) continue;
                    const text = left && right ? left + right : profile.transliterate(raw, 32, book.codas ?? {});
                    assert.ok(text, id + ' 漏音 ' + raw);
                    if (profile.allowed(text) && text.length <= 6) {
                        accepted.add(root);
                        accepted.add(end);
                    }
                }
            for (const token of [...roots, ...endings]) assert.ok(accepted.has(token), id + ' 不可组合 ' + token);
        }
        const lib = structuredClone(libOf(id));
        assert.ok(names.tradition(lib, 11), id);
        assert.equal(names.draw(lib, { histV: 10, seed: 'old' }), undefined);
        lib.x.people.given[0] = '手定';
        assert.equal(names.draw(lib, { histV: 11, seed: 'edit' }), undefined);
        delete lib.x.people;
        lib.x.regnal = 'temple';
        assert.equal(names.tradition(lib, 11), undefined);
    }
});

test('每库抽样保留音系、姓名结构和独立随机流，个人名和氏族不撞地名', () => {
    for (const id of ids) {
        const lib = libOf(id);
        const places = new Set(Object.values(lib.n).flat());
        const given = new Set(),
            surnames = new Set();
        for (let i = 0; i < 1200; i++) {
            const name = draw(id, i);
            assert.equal(name.source, id);
            assert.ok(name.full.length <= 24);
            if (id === 'east-hybrid') assert.equal(name.full, name.surname + name.given);
            else if (id === 'phono-roman')
                assert.deepEqual(name.full.split('·').slice(0, 2), [name.given, name.surname]);
            else assert.equal(name.full, name.given + '·' + name.surname);
            for (const segment of [name.given, name.surname]) {
                assert.ok(g.PhonoEngine.providers[id].allowed(segment) && !places.has(segment), id + segment);
            }
            given.add(name.given);
            surnames.add(name.surname);
        }
        assert.ok(given.size > 190 && surnames.size >= 35, id);
        assert.ok(
            [...given].every((n) => !surnames.has(n)),
            id
        );
        const a = draw(id, 1);
        assert.deepEqual(a, draw(id, 1));
        assert.notEqual(a.full, draw(id, 1, { used: new Set([a.full]) }).full);
        assert.notEqual(a.given, draw(id, 1, { ancestors: [a.given] }).given);
    }
});

test('父名采用各库的前后缀，支系名随家族，林原姓氏变体保留传承基本形', () => {
    for (const id of ['phono-desert', 'phono-celtic', 'phono-slavic']) {
        const { father } = bookOf(id);
        for (const sex of ['男', '女']) {
            const child = draw(id, 0, { fatherGiven: '塔伦', sex });
            const marker = sex === '男' ? father.male : father.female;
            assert.equal(child.full.split('·')[1], father.position === 'before' ? marker + '塔伦' : '塔伦' + marker);
        }
    }
    const line = { lineage: 'family1', surname: '梅伦斯' };
    const branch = draw('phono-roman', 0, line).full.split('·')[2];
    assert.ok(branch);
    assert.equal(draw('phono-roman', 1, line).full.split('·')[2], branch);
    const a = draw('phono-slavic', 1, { sex: '女', surname: '伊瓦诺夫' });
    assert.equal(a.surname, '伊瓦诺夫');
    assert.equal(a.full.split('·').at(-1), '伊瓦诺瓦');
});

function court(id, histV, key) {
    const lib = libOf(id);
    const q = {
        id: 2,
        born: 0,
        died: 3000,
        civ: 0,
        rulingCulture: [[0, 0]],
        dyn: [],
        lin: 0,
        parents: [],
        children: [],
        republic: key === 'republic'
    };
    const rnd = g.Life.random('court');
    const libAt = () => lib;
    g.HistoryPolity.buildDynastyHouses(q, [q], libAt, rnd, g.CultureExt);
    g.HistoryPolity.buildDynastyRulers(q, {
        histV,
        seed: 65,
        CE: g.CultureExt,
        libAt,
        rnd,
        end: q.died,
        govKey: () => key,
        formAt: () => 'kingdom',
        religions: [],
        regCount: new Map(),
        firstOf: new Map()
    });
    return { rows: q.rulers, next: rnd() };
}
test('君主序号以新个人名为准，共和领袖用全名，各库的继承和推演随机流不变', () => {
    for (const id of ids) {
        for (const key of ['king', 'republic']) {
            const old = court(id, 10, key),
                now = court(id, 11, key);
            assert.equal(now.next, old.next, id);
            const events = (rows) => rows.map(([y, , title, h, c, , ...life]) => [y, title, h, c, ...life]);
            assert.deepEqual(events(now.rows), events(old.rows), id);
            assert.notEqual(now.rows[0][1], old.rows[0][1], id);
            if (key === 'king' && names.tradition(libOf(id), 11).numbered) {
                const counts = new Map();
                for (const r of now.rows) counts.set(r[5], (counts.get(r[5]) || 0) + 1);
                assert.ok(
                    [...counts.values()].some((n) => n > 1),
                    id
                );
                const indices = new Map();
                for (const r of now.rows) {
                    const n = (indices.get(r[5]) || 0) + 1;
                    indices.set(r[5], n);
                    assert.equal(r[1], r[5] + (counts.get(r[5]) > 1 ? g.CultureExt.NUM[n] : ''), id);
                }
            } else if (id !== 'east-hybrid') {
                assert.ok(
                    now.rows.every((r) => r[1].startsWith(r[5] + '·')),
                    id
                );
            } else
                assert.ok(
                    now.rows.every((r) => r[1].endsWith(r[5]) && r[1].length > r[5].length),
                    id
                );
        }
    }
});

test('新版王朝使用完整自然姓池，保留复国、旧版和自定义词表路径', () => {
    for (const [id, sounds] of Object.entries(g.PhonoEngine.providers)) {
        const lib = libOf(id);
        const pool = names.surnamePool(lib, 12);
        assert.ok(pool.length > 500, id);
        assert.equal(new Set(pool).size, pool.length);
        assert.ok(
            pool.every((name) => sounds.naturalSurname(name) && !sounds.isPlace(name)),
            id
        );
        assert.equal(names.surnamePool(lib, 11), undefined);
        const custom = structuredClone(lib);
        custom.x.people.surnames = ['手填'];
        assert.equal(names.surnamePool(custom, 12), undefined);
        const build = (lib, histV, parent) => {
            const q = {
                born: parent ? 20 : 0,
                died: parent ? null : 10,
                civ: 0,
                dyn: [],
                parents: parent ? [{ kind: 'restore', id: 0 }] : [],
                restoreYear: 20
            };
            g.HistoryPolity.buildDynastyHouses(
                q,
                parent ? [parent, q] : [q],
                () => lib,
                () => 0.5,
                g.CultureExt,
                histV
            );
            return q;
        };
        const q = build(lib, 12);
        assert.equal(q.house, pool[Math.floor(pool.length / 2)]);
        q.house = '旧支';
        q.houses[0][1] = '旧支';
        assert.equal(build(lib, 12, q).house, '旧支');
        assert.equal(build(custom, 12).house, '手填');
        assert.ok(lib.x.people.surnames.includes(build(lib, 11).house));
    }
});

test('普通人名减少姓与名整段重叠，保留给定家名和林原支系阴性写法', () => {
    for (const id of Object.keys(g.PhonoEngine.providers)) {
        const p = g.PhonoEngine.providers[id];
        for (let i = 0; i < 180; i++) {
            const { surname, given } = draw(id, i, { histV: 12 });
            assert.ok(p.naturalSurname(surname), id + surname);
            assert.notEqual(given.slice(0, 2), surname.slice(0, 2), id + given + surname);
        }
    }
    const n = draw('phono-slavic', 0, { histV: 12, sex: '女', surname: '贝扎奥夫' });
    assert.equal(n.surname, '贝扎奥夫');
    assert.ok(n.full.endsWith('·贝扎奥娃'));
    assert.equal(draw('phono-germanic', 0, { histV: 12, surname: '格伦格伦' }).surname, '格伦格伦');
});
