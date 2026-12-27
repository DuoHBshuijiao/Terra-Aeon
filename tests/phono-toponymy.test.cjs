'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function engine() {
    const g = vm.createContext({});
    g.self = g;
    const load = (name) =>
        vm.runInContext(fs.readFileSync(path.resolve(__dirname, '../site/engine/core/' + name + '.js'), 'utf8'), g, {
            filename: name
        });
    load('libraries');
    const original = g.CULTURE_LIBRARIES.map((l) => l.id);
    load('toponymy');
    load('han-toponymy');
    load('phono-toponymy');
    for (const file of ['culture-ext', 'naming', 'human-rules']) load(file);
    return { g, original };
}

const { g, original } = engine();
const phono = g.PhonoToponymy;

test('默认启用汉语和全部表音库，原版保留 32 库顺序', () => {
    const provider = g.Toponymy.get('phono-maritime');
    assert.ok(provider);
    assert.equal(provider.mode, 'phonographic');
    assert.equal(g.Toponymy.isOptIn('phono-maritime'), false);
    assert.deepEqual(
        g.NameGen.libraries({}).map((l) => l.id),
        g.Toponymy.list().map((l) => l.id)
    );
    assert.deepEqual(g.NameGen.builtinIds(true), original);
    assert.deepEqual(
        g.NameGen.libraries({ histV: 9 }).map((l) => l.id),
        original
    );
    const lib = g.CULTURE_LIBRARIES.find((l) => l.id === 'phono-maritime');
    assert.ok(lib);
    assert.equal(lib.label, '海岭表音语');
    g.HumanRules.validateLibrary(JSON.parse(JSON.stringify(lib)), 'culture');
});

test('历时音变遵守浊化、辅音简化与词尾弱化，且保留古今同源差异', () => {
    assert.equal(phono.evolvePhonology('taka', 'archaic'), 'taka');
    assert.equal(phono.evolvePhonology('taka', 'modern'), 'taga');
    assert.equal(phono.evolvePhonology('pata', 'modern'), 'bada'.replace(/^b/, 'p')); // 词首不浊化
    assert.equal(phono.evolvePhonology('tenre', 'modern'), 'tere'); // nr -> r，且词尾 e 弱化
    assert.equal(phono.evolvePhonology('tamko', 'modern'), 'tank'); // mk -> nk，且 length>=5 词尾 o 脱落

    const oldForm = phono.compose('taka', 'mel', 'archaic', 4);
    const newForm = phono.compose('taka', 'mel', 'modern', 4);
    assert.equal(oldForm.root, newForm.root);
    assert.notEqual(oldForm.raw, newForm.raw);
});

test('音节禁配、音译长度上限 2-7 字（东洲混用 2-4 字）、无连续重字且避免现实撞名', () => {
    assert.equal(phono.isValidRaw('kar'), true);
    assert.equal(phono.isValidRaw('sali'), true);
    assert.equal(phono.isValidRaw('kaa'), false);
    assert.equal(phono.isValidRaw('thala'), false);
    assert.equal(phono.isValidRaw('kab'), false);

    assert.equal(phono.allowed('巴黎'), false);
    assert.equal(phono.allowed('拉拉'), false);
    assert.equal(phono.allowed('卡'), false);
    assert.equal(phono.allowed('卡图纳拉帕萨多拉'), false);

    const data = phono.variant();
    for (const [kind, list] of Object.entries(data.n)) {
        assert.ok(list.length > 0, kind);
        assert.equal(new Set(list).size, list.length, kind + ' 不应重名');
        for (const name of list) {
            assert.ok(name.length >= 2 && name.length <= 7, `${kind}: ${name}`);
            assert.equal(phono.allowed(name), true, `${kind}: ${name}`);
        }
    }
    // 首字分布门禁：前 3 高频首字占比 < 20%
    const freq = new Map();
    for (const city of data.n.cities) {
        const head = city[0];
        freq.set(head, (freq.get(head) ?? 0) + 1);
    }
    const top3 = [...freq.values()]
        .sort((a, b) => b - a)
        .slice(0, 3)
        .reduce((a, b) => a + b, 0);
    assert.ok(top3 / data.n.cities.length < 0.2, `top3 ratio=${top3 / data.n.cities.length}`);
});

test('地理派生按海岸/湖岸/山地/林地/平原选词根并保护手工名称', () => {
    const sites = [
        { cell: 0, name: '原0', type: 'port' },
        { cell: 1, name: '原1', type: 'market' },
        { cell: 2, name: '原2', type: 'market' },
        { cell: 3, name: '原3', type: 'market' },
        { cell: 4, name: '原4', type: 'market' },
        { cell: 5, name: '手工港', type: 'port', editX: 1 }
    ];
    const cities = sites.map((s) => ({ name: s.name }));
    const used = new Set(sites.map((s) => s.name));
    const rows = phono.derive({
        seed: 137,
        sites,
        cities,
        used,
        coast: [1, 0, 0, 0, 0, 1],
        shore: [0, 1, 0, 0, 0, 0],
        slope: [0.02, 0.02, 0.09, 0.02, 0.02, 0.02],
        elevation: [10, 50, 800, 100, 100, 10],
        biome: [0, 0, 0, 4, 3, 0],
        library: () => 'phono-maritime',
        owns: () => true
    });
    assert.equal(rows.length, 5);
    assert.equal(rows[0].cat, 'coast');
    assert.equal(rows[1].cat, 'water');
    assert.equal(rows[2].cat, 'hill');
    assert.equal(rows[3].cat, 'wood');
    assert.equal(rows[4].cat, 'plain');
    assert.equal(sites[5].name, '手工港');
    assert.equal(cities[5].name, '手工港');
    assert.equal(new Set(sites.map((s) => s.name)).size, sites.length);
});

test('PhonoEngine 全部 11 套模板语系（加 han-classical 共 12 原型）均完成注册、通过校验且零重名', () => {
    const ids = [
        'phono-maritime',
        'phono-steppe',
        'phono-desert',
        'phono-island',
        'phono-roman',
        'phono-germanic',
        'phono-slavic',
        'phono-celtic',
        'phono-savanna',
        'phono-cordillera',
        'east-hybrid'
    ];
    for (const id of ids) {
        const provider = g.Toponymy.get(id);
        assert.ok(provider, id);
        assert.equal(provider.mode, 'phonographic');
        assert.equal(g.Toponymy.isOptIn(id), false);
        const lib = g.CULTURE_LIBRARIES.find((l) => l.id === id);
        assert.ok(lib, id);
        g.HumanRules.validateLibrary(JSON.parse(JSON.stringify(lib)), 'culture');
        const engineApi = g.PhonoEngine.providers[id];
        const data = engineApi.variant();
        for (const [kind, list] of Object.entries(data.n)) {
            assert.ok(list.length > 0, `${id}.${kind}`);
            assert.equal(new Set(list).size, list.length, `${id}.${kind} 不应重名`);
            const cap = id === 'east-hybrid' ? 4 : 7;
            for (const name of list) {
                assert.ok(name.length >= 2 && name.length <= cap, `${id}.${kind}: ${name}`);
                assert.equal(engineApi.allowed(name), true, `${id}.${kind}: ${name}`);
            }
        }
    }
    assert.equal(g.Toponymy.list().length, 12);
    // 验证草原黏着语元音和谐：后元音词根 vs 前元音词根
    const steppe = g.PhonoEngine.providers['phono-steppe'];
    const backForm = steppe.compose('kora', 'en', 'archaic', 4);
    const frontForm = steppe.compose('berke', 'ul', 'archaic', 4);
    assert.match(backForm.raw, /an$/);
    assert.match(frontForm.raw, /il$/);
});
