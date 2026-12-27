'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const g = { console };
g.self = g;
vm.createContext(g);
for (const file of [
    'libraries',
    'toponymy',
    'han-toponymy',
    'phono-toponymy',
    'anthroponymy',
    'historical-names',
    'culture-ext',
    'naming'
]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../site/engine/core', file + '.js'), 'utf8'), g, {
        filename: file
    });
}
const library = (id) => g.CULTURE_LIBRARIES.find((l) => l.id === id);
const rules = require('../src/society/historical-name-rules.json');
function sample(seed, id = 'han-classical') {
    const lib = library(id);
    const realm = {
        id: 0,
        born: 10,
        died: null,
        parents: [],
        caps: [{ year: 10, city: 0, r: 1 }],
        vas: [],
        houses: [[10, '周', '周氏', 0, 10, 0, false]],
        houseName: '周氏',
        rulers: [[10, '太祖 周景', '王', 0, 0, '景', 'found']]
    };
    const cities = [
        {
            idx: 0,
            r: 1,
            founded: 0,
            names: [
                [0, '清河', 'found', -1],
                [80, '后称', 'alien', 1]
            ],
            name: '后称'
        },
        {
            idx: 1,
            r: 2,
            founded: 30,
            names: [
                [30, '原邑', 'found', 0],
                [100, '今称', 'alien', 1]
            ],
            name: '今称'
        }
    ];
    return {
        seed,
        histV: 12,
        cities,
        realms: [realm],
        owner: (_r, y) => (y >= 10 ? 0 : -1),
        placeLib: () => id,
        library: () => lib,
        riverByRegion: new Map(),
        locked: () => false,
        vassal: () => false,
        used: new Set()
    };
}
function findSample(id, setup, match) {
    for (let i = 0; i < 500; i++) {
        const c = sample(i, id);
        setup(c);
        g.HistoricalNames.link(c);
        if (match(c)) return c;
    }
    assert.fail('未生成预期关联 ' + id);
}
test('普通姓、宗室姓与封地姓都能从家族地名取回，复姓不截断，修饰字只认已核定的词根', () => {
    const lib = library('han-classical');
    const data = require('../src/society/han-person-names.json');
    const rule = rules[lib.id];
    const ordinary = data.surnames.join(' ').replace(/[a-z0-9]/g, '').split(' ');
    const houses = g.CultureExt.ext(lib).people.surnames;
    const lookup = (place) => {
        for (let i = 0; i < 100; i++) {
            const surname = g.HistoricalNames.domain(lib, 12, 'home-' + i, place);
            if (surname) return surname;
        }
    };
    for (const surname of new Set([...ordinary, ...houses, ...rule.surnames])) {
        for (const end of rule.townEndings) {
            if (!g.Anthroponymy.allowsHanJoin(surname, end, 'town')) continue;
            assert.equal(lookup(surname + end), surname, surname + end);
        }
    }
    for (const [city, surname] of [
        ['桓台', '桓'], ['晏垣', '晏'], ['新棠县', '棠'], ['故尹', '尹'], ['大裴', '裴'],
        ['欧阳家堡县', '欧阳'], ['司马氏里', '司马'], ['夏侯家集', '夏侯'],
        ['新金', undefined], ['新棠岭', undefined], ['欧某家庄', undefined]
    ]) assert.equal(lookup(city), surname, city);
    const available = lib.n.cities.map(lookup).filter(Boolean);
    assert.ok(available.length > lib.n.cities.length * 0.2);
    assert.ok(new Set(available).size >= 60);
});

const clanLib = library('han-classical');
const clan = (h, seed, options = {}) => g.HistoricalNames.hanClan(clanLib, 12, h, {
    world: 73, culture: 0, region: 1, time: 120, background: 'learned', seed: String(seed), ...options
});
const clanSamples = (h, options) => Array.from({ length: 600 }, (_, i) => clan(h, i, options)).filter(Boolean);
const town = (r, name) => ({ r, founded: 0, names: [[0, name]] });

test('独立地域库的姓氏均有读音，同文明共享大姓，地域优势姓按古地名分布', () => {
    const data = require('../src/society/han-regional-clans.json');
    const roots = new Set();
    for (const district of data.districts) for (const ch of district.roots) {
        assert.ok(!roots.has(ch), ch);
        roots.add(ch);
    }
    for (const row of [...data.civilizations, ...data.districts.map((d) => d.families)]) {
        const names = row.split(' ');
        assert.equal(new Set(names).size, names.length);
        for (const surname of names)
            assert.equal(g.Anthroponymy.hanPlaceSurname(surname + '家庄', rules[clanLib.id].surnames, ['家庄']), surname);
    }
    const h = { cities: [town(1, '祁台'), town(2, '棠邑')] };
    const names = (region, kind, culture = 0) => new Set(clanSamples(h, { region, culture })
        .filter((c) => c.origin.kind === kind).map((c) => c.origin.surname));
    assert.deepEqual(names(1, '文明'), names(2, '文明'));
    assert.notDeepEqual(names(1, '文明'), names(1, '文明', 1));
    assert.notDeepEqual(names(1, '地方'), names(2, '地方'));
    for (const [region, root] of [[1, '祁'], [2, '棠']]) {
        const local = names(region, '地方');
        assert.equal(local.size, 4);
        const list = data.districts.find((d) => d.roots.includes(root)).families.split(' ');
        for (const surname of local) assert.ok(list.includes(surname));
    }
    assert.ok(clanSamples(h, {}).length < 500);
    assert.equal(clan(h, 1, { culture: -1 }), undefined);
    for (const [lib, hv] of [[clanLib, 11], [library('phono-steppe'), 12], [{...clanLib, x: { people: {} }}, 12]])
        assert.equal(g.HistoricalNames.hanClan(lib, hv, h, {}), undefined);
});

test('地方望族按建城与在都年限兴起，迁都后旧支逐渐淡出，未来改名不影响过去', () => {
    const h = { cities: [town(1, '祁台'), town(2, '金麟')], polities: [{
        caps: [[10, 0, 1], [70, 1, 2]], houses: [[10, '司马氏', 0, 0, '司马', false]], died: null
    }] };
    h.cities[0].names.push([100, '新号']);
    const prominent = (time, region = 1, background = 'learned') => clanSamples(h, { time, region, background })
        .map((c) => c.origin).filter((o) => o.kind === '望族');
    assert.equal(prominent(34).length, 0);
    assert.ok(prominent(35).some((o) => o.surname === '司马' && o.source === '祁台'));
    assert.ok(prominent(65).some((o) => o.surname === '祁'));
    assert.ok(!prominent(90, 2).some((o) => o.surname === '司马'));
    assert.ok(prominent(100, 2).some((o) => o.surname === '司马'));
    assert.ok(prominent(120).length > prominent(120, 1, 'labor').length);
    assert.ok(prominent(120).some((o) => o.surname === '司马' && o.source === '新号'));
    assert.ok(!prominent(221).some((o) => o.surname === '司马'));
    const earlier = { cities: [town(1, '祁台')], polities: [{ ...h.polities[0], caps: [[10, 0, 1]] }] };
    assert.deepEqual(clanSamples(h, { time: 60 }), clanSamples(earlier, { time: 60 }));
});

test('迁入只沿同文明已发生的路线传姓，保留旧地名和谱序，淡出后不再派生', () => {
    const ledger = g.HistoricalNames.hanLedger([0]);
    ledger.record(5, 2, 1, 0, 2);
    ledger.record(7, 2, 1, 1, 1000);
    ledger.record(10, 3, 1, 0, 70);
    ledger.record(10, 2, 1, 0, 500);
    ledger.record(20, 3, 1, 0, 900);
    ledger.record(50, 1, 4, 0, 600);
    assert.deepEqual(Array.from(ledger.pack()), [10, 2, 1, 0, 500, 50, 1, 4, 0, 600]);
    const h = { cities: [town(1, '金麟'), { ...town(2, '祁台'), names: [[0, '祁台'], [20, '后名']] }],
        human: { peoples: { hanSettlements: ledger.pack() } } };
    const branches = (time, region = 1, culture = 0) => clanSamples(h, { time, region, culture })
        .filter((c) => c.origin.kind === '迁入');
    assert.equal(branches(9).length, 0);
    assert.equal(branches(10, 1, 1).length, 0);
    assert.ok(branches(11).length > branches(160).length);
    assert.equal(branches(190).length, 0);
    const first = branches(11)[0];
    assert.equal(first.origin.source, '祁台');
    assert.equal(first.lineage, branches(39)[0].lineage);
    assert.equal(first.generation + 1, branches(39)[0].generation);
    const settled = (region, time) => Array.from({ length: 80 }, (_, i) =>
        clan(h, i, { world: 71, region, time })).find((c) => c?.origin.kind === '迁入');
    const midway = settled(1, 32);
    const onward = settled(4, 60);
    assert.equal(settled(4, 49), undefined);
    assert.equal(onward.origin.route.length, 2);
    assert.equal(onward.origin.source, '祁台');
    assert.equal(onward.origin.surname, midway.origin.surname);
    assert.equal(onward.lineage, midway.lineage);
    assert.equal(onward.generation, midway.generation + 1);
    const old = { human: { migration: [{ year: 10, culture: 0, population: 500, from: 2, to: 1, reason: '冰缘越冬' }] } };
    assert.ok(!clanSamples(old, {}).some((c) => c.origin.kind === '迁入'));
});

test('出生地派生的姓与谱字之间也排除跨调同音', () => {
    const lib = library('han-classical');
    for (const [seed, city, conflict] of [
        ['try144/family/0', '洪郭', '弘'],
        ['try31/family/0', '樊闾', '范']
    ]) {
        const surname = g.HistoricalNames.domain(lib, 12, seed, city);
        assert.equal(surname, city[0]);
        const p = g.Anthroponymy.draw(lib, { histV: 12, seed, lineage: seed, sex: '男', background: 'craft', surname });
        assert.equal(p.surname, surname);
        assert.notEqual(p.given[0], conflict);
    }
});

test('封地改姓逐位检查，任一君主冲突时保留全支原名', () => {
    for (const given of ['弘涉', '承禹']) {
        const c = sample(chain().seed);
        c.cities[0].names[0][1] = '洪郭';
        const realm = c.realms[0];
        realm.rulers.push([20, '周' + given, '王', 0, 0, given, 'son']);
        g.HistoricalNames.link(c);
        const expected = given === '弘涉' ? '周' : '洪';
        assert.equal(realm.houses[0][1], expected);
        assert.equal(realm.houseName, expected + '氏');
        assert.equal(realm.rulers[0][1], '太祖 ' + expected + '景');
        assert.equal(realm.rulers[1][1], expected + given);
        assert.equal(!!realm.houseOrigins, expected === '洪');
    }
});

test('家族命名避开贾家连读，冲突时换用可用后缀', () => {
    const c = sample(chain().seed);
    c.cities[0].names[0][1] = '无名';
    const realm = c.realms[0];
    realm.houses[0][1] = '贾';
    realm.houses[0][2] = realm.houseName = '贾氏';
    realm.rulers[0][1] = '太祖 贾景';
    g.HistoricalNames.link(c);
    assert.equal(c.cities[1].names[0][1], '贾氏里');
});

function chain() {
    return findSample(
        'han-classical',
        () => {},
        (c) => c.realms[0].houseOrigins && c.cities[1].dedication
    );
}
test('十二套默认文化各用自己的地名派生规则，旧版和覆盖词库保持原状', () => {
    assert.deepEqual(Object.keys(rules).sort(), Array.from(g.NameGen.builtinIds()).sort());
    for (const [id, rule] of Object.entries(rules)) {
        const lib = library(id);
        const city = id === 'han-classical' ? '清河县' : id === 'east-hybrid' ? '松野' : '布伦堡';
        const draw = (i, v = 12) => g.HistoricalNames.domain(lib, v, String(i), city);
        const seed = Array.from({ length: 200 }, (_, i) => i).find((i) => draw(i));
        assert.notEqual(seed, undefined, id);
        const name = draw(seed);
        assert.equal(draw(seed, 11), undefined);
        assert.equal(draw(seed), name);
        if (rule.surnames) assert.equal(name, '清');
        else if (id === 'east-hybrid') assert.equal(name, '松野');
        else
            assert.ok(
                rule.houseEndings.some((end) => (rule.prefix ? name.startsWith(end) : name.endsWith(end))),
                id
            );
        assert.equal(
            g.HistoricalNames.domain({ ...lib, x: { ...lib.x, people: { surnames: ['手'] } } }, 12, String(seed), city),
            undefined
        );
        assert.equal(g.HistoricalNames.domain(lib, 12, String(seed), '未命名'), undefined);
    }
});
test('旧都地名传给家族，后建城市可沿用家名，保留庙号与后世更名', () => {
    const {
        realms: [q],
        cities: [capital, city]
    } = chain();
    assert.equal(q.houseOrigins[0].source, '清河');
    assert.equal(q.houseName, '清氏');
    assert.equal(q.rulers[0][1], '太祖 清景');
    assert.equal(q.rulers[0][5], '景');
    assert.equal(city.dedication.source, '清氏');
    assert.match(city.names[0][1], /^清(家庄|家集|家堡|氏里)$/);
    assert.equal(city.name, '今称');
    assert.equal(capital.name, '后称');
    const c = sample(chain().seed);
    c.histV = 11;
    g.HistoricalNames.link(c);
    assert.equal(c.realms[0].houseOrigins, undefined);
    assert.equal(c.cities[1].names[0][1], '原邑');
});
test('同月建都、废城、异国和异文化不派生家名，手工名与山水名、复建旧称受保护', () => {
    const { seed } = chain();
    for (const change of [
        (c) => (c.cities[0].founded = 10),
        (c) => (c.cities[0].ruined = 10),
        (c) => (c.owner = () => 1),
        (c) => (c.placeLib = () => 'other'),
        (c) => (c.cities[0].names[0][0] = 10)
    ]) {
        const c = sample(seed);
        change(c);
        g.HistoricalNames.link(c);
        assert.equal(c.realms[0].houseOrigins, undefined);
    }
    for (const change of [
        (c) => (c.locked = () => true),
        (c) => (c.cities[1].origin = ['山侧', '清山']),
        (c) => (c.cities[0].origin = ['复建', '原邑']),
        (c) => (c.cities[1].lost = true),
        (c) => (c.realms[0].rulers[0][0] = 31),
        (c) => (c.realms[0].died = 30),
        (c) => (c.used = new Set(rules['han-classical'].townEndings.map((end) => '清' + end)))
    ]) {
        const c = sample(seed);
        change(c);
        g.HistoricalNames.link(c);
        assert.equal(c.cities[1].dedication, undefined);
    }
});
test('封地取姓后复国仍传原支，不从新都重新派生', () => {
    const c = sample(chain().seed);
    c.vassal = () => true;
    const next = structuredClone(c.realms[0]);
    c.realms[0].died = 50;
    next.id = 1;
    next.born = 60;
    next.houses[0][0] = next.houses[0][4] = next.rulers[0][0] = 60;
    next.houses[0][6] = true;
    next.parents = [{ kind: 'restore', id: 0 }];
    next.caps = [{ year: 60, r: 2, city: 1 }];
    c.realms.push(next);
    c.owner = (_, y) => (y >= 60 ? 1 : 0);
    g.HistoricalNames.link(c);
    assert.equal(next.houseOrigins[0].kind, '封地');
    assert.equal(next.houseOrigins[0].polity, 0);
    assert.equal(next.houseName, '清氏');
    assert.equal(next.rulers[0][1], '太祖 清景');
});
test('草原以河流取氏族，帝国纪念在位者，殖民城可记推定开拓者', () => {
    const steppe = findSample(
        'phono-steppe',
        (c) => c.riverByRegion.set(1, '鄂尔河'),
        (c) => c.realms[0].houseOrigins
    );
    assert.equal(steppe.realms[0].houseOrigins[0].kind, '河流');
    assert.match(steppe.realms[0].houses[0][1], /^鄂尔/);
    const roman = findSample(
        'phono-roman',
        (c) =>
            (c.realms[0].rulers = [
                [10, '马库斯·维奥·安东', '帝', 0, 0, '马库斯', 'found'],
                [40, '后人', '帝', 0, 0, '后人', 'son']
            ]),
        (c) => c.cities[1].dedication?.kind === '君主'
    );
    assert.equal(roman.cities[1].dedication.source, '马库斯·维奥·安东');
    assert.match(roman.cities[1].names[0][1], /^马库/);
    const colony = findSample(
        'phono-maritime',
        (c) => (c.cities[1].colonial = 0),
        (c) => c.cities[1].dedication?.kind === '开拓者'
    );
    assert.equal(colony.cities[1].dedication.ruler, -1);
    assert.ok(colony.cities[1].dedication.source);
    assert.equal(colony.realms[0].rulers.length, 1);
});
test('11 份独立音系覆盖所有地名原音、词缀与译写，不再静默漏音', () => {
    assert.equal(Object.keys(g.PhonoEngine.providers).length, 11);
    for (const [id, p] of Object.entries(g.PhonoEngine.providers)) {
        const file = id.replace(/^phono-/, '') + '-phonology.json';
        const profile = require('../src/society/' + file);
        assert.equal(profile.id, id);
        for (const [from, to] of Object.entries(profile.voicing)) {
            assert.ok(profile.consonants.includes(from) && profile.consonants.includes(to), id);
        }
        const { sounds, near } = profile.links;
        for (const end of [...rules[id].houseEndings, ...rules[id].townEndings])
            assert.ok(Object.hasOwn(sounds, end), id + end);
        for (const raw of Object.values(sounds)) if (raw !== null) assert.ok(p.isValidRaw(raw), id + raw);
        for (const pair of near) assert.ok(p.junction(pair[0], pair[1]) > 0, id + pair);
        for (const text of Object.values(library(id).n).flat()) {
            const raw = p.rawFor(text);
            assert.ok(raw && p.isValidRaw(raw), id + text + raw);
            assert.equal(p.transliterate(raw, 32, {}), text, id + raw);
        }
        for (const root of p.roots) {
            for (const end of p.suffixes[root.cat] ?? []) {
                const { raw, text } = p.compose(root.raw, end, 'modern', 32);
                if (!text) continue;
                assert.ok(p.isValidRaw(raw), id + raw);
                assert.equal(p.transliterate(raw, 32, {}), text, id + raw);
            }
        }
    }
    const p = g.PhonoEngine.providers;
    assert.equal(p['phono-island'].compose('tumi', 'ko').raw, 'tumiko');
    assert.equal(p['phono-island'].transliterate('tumigo'), '');
    assert.equal(p['phono-cordillera'].compose('qata', 'pan').raw, 'qatapan');
    assert.equal(p['east-hybrid'].compose('tani', 'ka').raw, 'tanika');
    assert.equal(p['phono-slavic'].isValidRaw('bezagrad'), true);
    assert.equal(p['phono-roman'].transliterate('pradodo'), '普拉多');
    assert.equal(p['phono-germanic'].transliterate('dahlton'), '达赫勒顿');
});

test('由地取姓照顾元音和谐、跨字同音和跨界叠音，保留词库内的有意重叠', () => {
    const p = g.PhonoEngine.providers;
    const steppe = library('phono-steppe');
    assert.equal(g.HistoricalNames.domain(steppe, 12, 'place2-2/family/0', '库兰巴'), '库兰巴昆');
    assert.equal(g.HistoricalNames.domain(steppe, 12, 'place88-2/family/0', '滕格伯'), '滕格伯金');
    assert.equal(p['phono-desert'].linkWord('纳赫利', '里', false, true), undefined);
    assert.equal(p['phono-savanna'].linkWord('纳戈纳', '戈', false, true), undefined);
    assert.equal(p['phono-island'].linkWord('纳卢纳卢', '瓦卡', false, false), '纳卢纳卢瓦卡');
    assert.equal(p['phono-island'].linkWord('内瓦卡', '瓦卡', false, false), undefined);
    assert.equal(p['phono-cordillera'].linkWord('卢帕塔', '帕塔', false, false), undefined);
    assert.equal(p['phono-celtic'].linkWord('阿兰', '邓', true, false), '邓阿兰');
    assert.equal(g.Anthroponymy.acceptsFamily('phono-slavic', '齐马斯维奇'), false);
});

test('传承姓名按实际顺序检查相邻名素，东洲按原音识别异字重复', () => {
    const names = g.Anthroponymy;
    assert.ok(names.joinCost('east-hybrid', '滨野', '宪斗'));
    assert.ok(names.joinCost('phono-roman', '德基穆拉', '穆拉尔提乌斯'));
    assert.ok(names.joinCost('phono-maritime', '多梅内罗', '内罗加诺'));
    for (const [seed, city] of [
        ['place52-1/family/0', '鲁兰巴'],
        ['place54-5/family/0', '卢兰']
    ]) {
        const lib = library('phono-steppe');
        const surname = g.HistoricalNames.domain(lib, 12, seed, city);
        const first = names.draw(lib, { histV: 12, seed, sex: '男', surname });
        const father = names.draw(lib, {
            histV: 12,
            seed: seed + '/parent/0',
            surname,
            sex: '男',
            ancestors: [first.given]
        });
        const child = names.draw(lib, { histV: 12, seed, surname, fatherGiven: father.given });
        const [, middle, inherited] = child.full.split('·');
        assert.ok(middle.startsWith(father.given));
        assert.equal(inherited, surname);
        assert.equal(names.joinCost(lib.id, middle, inherited), 0);
    }
});

test('表音王朝改姓逐位复核，冠名城市遇到重复后缀另选通名', () => {
    const id = 'phono-island';
    const c = findSample(
        id,
        (c) => {
            c.cities[0].names[0][1] = '无名';
            c.cities[1].type = 'port';
            const q = c.realms[0];
            q.houses[0][1] = '内瓦卡';
            q.houseName = q.houses[0][2] = '内瓦卡王朝';
            q.rulers[0][1] = '马努·内瓦卡';
            q.rulers[0][5] = '马努';
        },
        (c) => c.cities[1].dedication?.kind === '家族'
    );
    assert.equal(c.cities[1].names[0][1], '内瓦卡湾');
    const setup = (c) => {
        c.cities[0].names[0][1] = '滨真';
        const q = c.realms[0];
        q.houses[0][1] = '松川';
        q.houses[0][2] = q.houseName = '松川氏';
        q.rulers[0][1] = '松川清和';
        q.rulers[0][5] = '清和';
    };
    const linked = findSample('east-hybrid', setup, (c) => c.realms[0].houseName === '滨野氏');
    const blocked = sample(linked.seed, 'east-hybrid');
    setup(blocked);
    blocked.realms[0].rulers.push([20, '松川宪斗', '王', 0, 0, '宪斗', 'son']);
    g.HistoricalNames.link(blocked);
    assert.equal(blocked.realms[0].houseName, '松川氏');
    assert.equal(blocked.realms[0].rulers[0][1], '松川清和');
    assert.equal(blocked.realms[0].houseOrigins, undefined);
});

test('十一种文化的城市可派生不同支系，同一家系重复查询稳定，词尾均有合法原音', () => {
    for (const [id, p] of Object.entries(g.PhonoEngine.providers)) {
        const lib = library(id);
        const profile = require('../src/society/' + id.replace(/^phono-/, '') + '-phonology.json');
        const { homeShare, preferredLength, branches } = profile.links.family;
        assert.ok(homeShare > 0 && homeShare < 100 && preferredLength >= 2, id);
        assert.equal(branches.length, new Set(branches).size);
        for (const ending of branches) assert.ok(p.isValidRaw(profile.links.sounds[ending]), id + ending);
        const all = new Set();
        let diverse = 0;
        for (const [k, place] of lib.n.cities.entries()) {
            const local = new Set();
            for (let i = 0; i < 32; i++) {
                const seed = 'P3/' + k + '/' + i + '/family/0';
                const surname = g.HistoricalNames.domain(lib, 12, seed, place);
                if (!surname) continue;
                assert.ok(p.naturalSurname(surname) && p.allowed(surname), id + surname);
                assert.ok(!p.isPlace(surname) || place === surname, id + place + surname);
                if (!local.size) assert.equal(g.HistoricalNames.domain(lib, 12, seed, place), surname);
                local.add(surname);
                all.add(surname);
            }
            if (local.size > 1) diverse++;
        }
        assert.ok(diverse > lib.n.cities.length * 0.8, id + ' 同城派生不足 ' + diverse);
        assert.ok(all.size > lib.n.cities.length * 1.5, id + ' 姓氏过度集中 ' + all.size);
    }
});

test('支系保留地名词根，北港手工地名保留既有形式，东洲沿用双字姓', () => {
    const id = 'phono-germanic',
        lib = library(id),
        derived = new Set();
    for (let i = 0; i < 200; i++) {
        const seed = 'branches/' + i;
        const native = g.HistoricalNames.domain(lib, 12, seed, '梅尔贝克');
        if (native) derived.add(native);
        const old = g.HistoricalNames.domain(lib, 12, seed, '布伦堡');
        if (old) assert.equal(old, '冯布伦');
        const east = g.HistoricalNames.domain(library('east-hybrid'), 12, seed, '松野');
        if (east) assert.equal(east, '松野');
    }
    assert.ok(derived.has('冯梅尔贝克'));
    assert.ok([...derived].some((s) => s.startsWith('梅尔') && !s.includes('贝克')));
});

const phonographicIds = Object.keys(g.PhonoEngine.providers);
const regionalData = (id) => require('../src/society/' + id.replace(/^phono-/, '') + '-regional-clans.json');
function regionalSample(id, h, opts = {}, count = 240) {
    const lib = library(id);
    return Array.from({ length: count }, (_, i) => g.HistoricalNames.clan(lib, 12, h, {
        world: 73, culture: 0, region: 1, time: 120, seed: 'sample/' + i, background: 'learned', ...opts
    })).filter(Boolean);
}

test('表音地域库覆盖本族地名原音，只引用有效传承姓，跨区共享文明姓', () => {
    assert.equal(phonographicIds.length, 11);
    for (const id of phonographicIds) {
        const lib = library(id), data = regionalData(id), sounds = g.PhonoEngine.providers[id];
        assert.equal(data.id, id);
        const pool = new Set(g.Anthroponymy.surnamePool(lib, 12));
        const roots = data.districts.flatMap((d) => d.roots);
        assert.equal(new Set(roots).size, roots.length);
        const towns = new Map(sounds.cities.map((name) => [sounds.placeStem(name)?.raw, name]));
        towns.delete(undefined);
        assert.deepEqual(new Set(roots), new Set(towns.keys()), id);
        const families = [...data.districts.flatMap((d) => d.families), ...data.civilizations.flat()];
        assert.equal(new Set(families).size, families.length);
        assert.ok(families.length >= 80);
        for (const name of families) {
            assert.ok(pool.has(name) && sounds.naturalSurname(name) && g.Anthroponymy.acceptsFamily(id, name), id + name);
        }
        const h = { cities: data.districts.map((d, i) => town(i + 1, towns.get(d.roots[0]))) };
        let common;
        for (const [i, district] of data.districts.entries()) {
            const all = regionalSample(id, h, { region: i + 1 });
            assert.ok(all.length < 240);
            const names = (kind) => new Set(all.filter((c) => c.origin.kind === kind).map((c) => c.origin.surname));
            assert.equal(names('地方').size, data.regional.districtCount, id);
            for (const name of names('地方')) assert.ok(district.families.includes(name), id + name);
            common ??= names('文明');
            assert.equal(common.size, data.regional.cultureCount, id);
            assert.deepEqual(names('文明'), common);
            assert.ok(names('望族').size);
        }
        const req = { world: 73, culture: 0, region: 1, time: 120, background: 'learned', seed: 'sample/0' };
        assert.equal(g.HistoricalNames.clan(lib, 11, h, req), undefined);
        assert.equal(g.HistoricalNames.clan({ ...lib, x: { people: {} } }, 12, h, req), undefined);
        assert.equal(g.HistoricalNames.clan(lib, 12, h, { ...req, culture: -1 }), undefined);
    }
});

test('表音旧都望族受在都年限、文明与衰减时间限制，聚落望族另计', () => {
    for (const id of phonographicIds) {
        const { houses, civilizations } = regionalData(id);
        const name = civilizations[0][0];
        const h = { polities: [{ caps: [[10, 0, 1], [80, 1, 2]], houses: [[10, name, 0, 0, name, false]], died: null }] };
        const prominent = (time, culture = 0, region = 1, history = h) => regionalSample(id, history, { time, culture, region })
            .filter((c) => c.origin.kind === '望族');
        assert.equal(prominent(9 + houses.seatYears).length, 0);
        assert.ok(prominent(10 + houses.seatYears).some((c) => c.origin.surname === name), id);
        assert.equal(prominent(70, 1).length, 0);
        assert.equal(prominent(80 + houses.legacyYears).length, 0);
        assert.ok(prominent(80 + houses.seatYears, 0, 2).length);
        const village = { cities: [town(1, g.PhonoEngine.providers[id].cities[0])] };
        assert.equal(prominent(houses.settlementYears - 1, 0, 1, village).length, 0);
        assert.ok(prominent(houses.settlementYears, 0, 1, village).length);
    }
});

test('表音迁徙按文明编号区分同库、古文明及汉语记录，逐段回溯且不使用未来地名', () => {
    for (const id of phonographicIds) {
        const m = regionalData(id).migration;
        const ledger = g.HistoricalNames.phonoLedger(new Map([[0, id], [1, id], [-2, id]]));
        ledger.record(1, 3, 1, 0, m.minimumPeople - 1);
        ledger.record(2, 3, 1, 3, 1000);
        ledger.record(3, 3, 1, 0, m.minimumPeople);
        ledger.record(3, 2, 1, 0, 1000);
        ledger.record(4, 3, 1, 0, 1200);
        ledger.record(10, 1, 4, 0, 1000);
        ledger.record(10, 1, 4, -2, 1000);
        assert.deepEqual(Array.from(ledger.pack()), [3,2,1,0,1000, 10,1,4,0,1000, 10,1,4,-2,1000]);
        const name = g.PhonoEngine.providers[id].cities[0];
        const h = { cities: [{ ...town(2, name), names: [[0, name], [4, '新号']] }],
            human: { peoples: { phonoSettlements: ledger.pack(), hanSettlements: new Float64Array() } } };
        const migrated = (time, region = 1, culture = 0, world = 73, history = h) =>
            regionalSample(id, history, { time, region, culture, world }, 80).find((c) => c.origin.kind === '迁入');
        assert.equal(migrated(2), undefined);
        assert.equal(migrated(4, 1, 1), undefined);
        assert.equal(migrated(3 + m.memoryYears), undefined);
        assert.equal(migrated(9, 4), undefined);
        assert.ok(migrated(11, 4, -2));
        let relay;
        for (let world = 1; world <= 40; world++) {
            relay = migrated(11, 4, 0, world);
            if (relay?.origin.route.length !== 2) continue;
            const first = migrated(5, 1, 0, world);
            assert.equal(first.origin.source, name);
            assert.equal(relay.origin.surname, first.origin.surname);
            assert.equal(relay.lineage, first.lineage);
            assert.equal(relay.generation, 0);
            break;
        }
        assert.equal(relay?.origin.route.length, 2, id);
        const legacy = (reason) => ({ human: { peoples: { hanSettlements: [] },
            migration: [{ year: 3, from: 2, to: 1, culture: 0, population: 1000, reason }] } });
        assert.ok(migrated(4, 1, 0, 73, legacy('移民')));
        assert.equal(migrated(4, 1, 0, 73, legacy('冰缘越冬')), undefined);
    }
});

test('P1 地域组可借同区下一座存续聚落的初名，不借未来城名或已废聚落', () => {
    const later = { ...town(1, '汀洲'), founded: 80, ruined: 150, names: [[80, '汀洲'], [100, '松原']] };
    const records = { cities: [town(1, '无名'), later] };
    const local = (h, time) => new Set(clanSamples(h, { time }).filter(x => x.origin.kind === '地方').map(x => x.origin.surname));
    const alone = local({ cities: [town(1, '无名')] }, 70);
    assert.deepEqual(local(records, 79), alone);
    assert.deepEqual(local(records, 150), alone);
    assert.deepEqual(local(records, 120), local({ cities: [town(1, '汀洲')] }, 120));
    assert.deepEqual(local(records, 120), local({ cities: [town(1, '新汀洲')] }, 120));
    assert.notDeepEqual(local(records, 120), alone);
});

test('P1 单一地名派生姓及无原音的方位前缀按概率抑制，完整词根优先', () => {
    const lib = library('phono-germanic');
    const draw = (place) => Array.from({ length: 2000 }, (_, i) => g.HistoricalNames.domain(lib, 12, 'guard/' + i, place)).filter(Boolean);
    const single = draw('布伦堡'), marked = draw('新莫塞内斯'), native = draw('梅尔贝克');
    assert.ok(single.length > 0 && single.length < native.length * 0.65);
    assert.ok(marked.length > 0 && marked.length < single.length);
    assert.ok(draw('新梅尔贝克').every(name => !name.includes('新')));
    for (const id of phonographicIds) {
        const spread = regionalData(id).spread;
        assert.ok(spread.reach > 0 && spread.reach <= 100 && spread.singleKeep <= 100);
        assert.ok(spread.road > 1 && spread.river > 1 && spread.border < 1 && spread.sea < 1);
        assert.equal(g.HistoricalNames.domain(library(id), 12, 'empty', ''), undefined);
    }
});

test('P1 在都时间和旧支退出以月份为准，避免非整年日期残留极小权重', () => {
    const lib = library('phono-maritime');
    const name = regionalData(lib.id).civilizations[0][0], end = 2027 + 10 / 12;
    const h = { polities: [{ caps: [[1700, 0, 1]], houses: [[1700, name, 0, 0, name, false]], died: end }] };
    const prominent = (time) => regionalSample(lib.id, h, { time }).some(x => x.origin.kind === '望族');
    assert.ok(prominent(end + 120 - 1 / 12));
    assert.ok(!prominent(end + 120));
    assert.ok(!prominent(end + 120 + 1 / 12));
});

test('P2 同文明邻区共享少量姓氏，河谷和平原强于山地、海峡、旱区及跨文化传播', () => {
    const lib = library('phono-roman'), data = regionalData(lib.id), sounds = g.PhonoEngine.providers[lib.id];
    const cities = data.districts.slice(0, 2).map((d,i) => ({
        ...town(i + 1, sounds.cities.find(x => sounds.placeStem(x)?.raw === d.roots[0])), idx: i, ruined: i === 1 ? 300 : null
    }));
    const run = (edge, foreign = false, route = null, time = 120) => {
        const geo = g.HistoricalNames.geography({ edges: edge ? [{ a: 1, b: 2, km: 100, ...edge }] : [],
            arid: [0, 0, edge?.dry || 0] }, new Map());
        const h = { cities, human: { peoples: { clanGeography: geo } }, roads: route ? [route] : [],
            cultLog: { off: [0,0,1,2], year: [0,0], val: [0,foreign ? 1 : 0] } };
        const other = new Set(data.districts[1].families);
        let borrowed = 0;
        for (let world = 0; world < 80; world++) {
            const list = regionalSample(lib.id, h, { time, world }, 100).filter(c => c.origin.kind === '地方');
            const names = new Set(list.map(c => c.origin.surname));
            const shared = [...names].filter(n => other.has(n));
            assert.ok(shared.length <= 1);
            if (shared.length) borrowed++;
        }
        return borrowed;
    };
    const plain = run({}), river = run({ river: 1 });
    for (const barrier of [{ rough: 8 }, { sea: 1 }, { dry: 1 }]) assert.ok(run(barrier) < plain);
    assert.ok(run({}, true) < plain && plain < river);
    const road = { sa: 0, sb: 1, year: 80 };
    assert.equal(run(null, false, road, 79), 0);
    assert.ok(run(null, false, road, 80) > 0);
    assert.equal(run(null, false, road, 300), 0);
});

test('P2 迁出时缺少城镇可取历史省名、河名，多段路线保留中转时地名', () => {
    const h = { cities: [{ ...town(1, '金麟'), names: [[0,'金麟'],[20,'后名']] }],
        provLog: { off: [0,0,0,1], year: [1], val: [0] },
        provinces: [{ created: 1, names: [[1,'汀州'],[11,'今名']] }],
        human: { peoples: { hanSettlements: new Float64Array([10,2,1,0,500,50,1,4,0,600]),
            clanGeography: { rivers: { 2:'清河' }, edges: [] } } } };
    const settled = (history,region,time) => clanSamples(history, { world: 71, region, time })
        .find(c => c.origin.kind === '迁入');
    const first = settled(h,1,32), second = settled(h,4,60);
    assert.equal(first.origin.source,'汀州');
    assert.equal(second.origin.source,'汀州');
    assert.equal(second.origin.route[0].via,'金麟');
    assert.equal(second.lineage,first.lineage);
    assert.equal(settled({ ...h, provinces: [] },1,32).origin.source,'清河沿岸');
    assert.equal(settled({ ...h, provinces: [], human: { peoples: { hanSettlements: h.human.peoples.hanSettlements } } },1,32).origin.source,'第2地区');
});
