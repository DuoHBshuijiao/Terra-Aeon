'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const g = vm.createContext({});
g.self = g;
for (const file of [
    'noise-core',
    'noise',
    'libraries',
    'toponymy',
    'han-toponymy',
    'phono-toponymy',
    'culture-ext',
    'naming',
    'history/polity'
]) {
    vm.runInContext(fs.readFileSync(path.resolve(__dirname, '../site/engine/core', file + '.js'), 'utf8'), g);
}

test('新地名库注册和按生计匹配使用同一分类，冻结的自定义选择优先', () => {
    const groups = {
        agrarian: ['han-classical', 'phono-roman', 'phono-germanic', 'phono-slavic', 'east-hybrid'],
        maritime: ['phono-maritime', 'phono-island'],
        pastoral: ['phono-steppe', 'phono-desert'],
        highland: ['phono-celtic'],
        tribal: ['phono-savanna'],
        'new-world': ['phono-cordillera']
    };
    const cultureSelection = Object.values(groups).flat();
    const libs = g.NameGen.libraries({ cultureSelection });
    assert.equal(libs.length, 12);
    for (const [subsistence, ids] of Object.entries(groups)) {
        for (const id of ids) {
            assert.equal(g.CULTURE_LIBRARIES.find((l) => l.id === id).cat, subsistence, id);
        }
        const selected = g.NameGen.draftLibrary({ id: 7, name: '测试', subsistence }, libs, 137);
        assert.ok(ids.includes(selected.id), selected.id);
    }
    const frozen = { ...libs.find((l) => l.id === 'phono-steppe'), cat: 'agrarian' };
    const edited = g.NameGen.libraries({ cultureSelection, customLibraries: [frozen] });
    assert.equal(edited.find((l) => l.id === frozen.id).cat, 'agrarian');
});

test('两条国名抽取路径均避让邻国近名，保留跳过的候选，不额外消耗随机数', () => {
    const states = Object.freeze(['伯兰', '伯兰塔乌', '都兰', '索库勒']);
    const lib = { id: 'phono-steppe', n: { states } };
    for (const history of [false, true]) {
        const used = new Set();
        let calls = 0;
        const random = () => {
            calls++;
            return 0;
        };
        const drawer = g.NameGen.drawer(used, random);
        const draw = (nearby) =>
            history
                ? g.HistoryPolity.drawRulingName(lib, 'state', used, random, nearby)
                : drawer(lib, 'states', undefined, nearby);
        assert.equal(draw(), '伯兰');
        assert.equal(draw(['伯兰']), '索库勒');
        assert.equal(draw(), '伯兰塔乌');
        assert.equal(draw(['伯兰']), '都兰');
        assert.equal(used.size, states.length);
        assert.equal(calls, history ? 0 : 1);
    }
});

test('同语系允许共享词尾，近名优先避让，候选不足时不制造重名', () => {
    const list = ['诺纳洛', '帕拉瓦', '索朗纳'];
    const used = new Set(['索朗纳']);
    assert.equal(g.NameGen.stateIndex(list, 0, used, ['诺纳瓦']), 1);
    assert.equal(g.NameGen.stateIndex(list, 0, used, []), 0);
    assert.equal(g.NameGen.stateIndex(list, 0, new Set(list), ['诺纳瓦']), -1);
    assert.equal(g.NameGen.stateIndex(['卡里纳', '波斯兰'], 0, used, ['卡纳']), 1);
});

test('表音库耗尽后仍按本语系合成国名，同种子可复现，编辑过的词根不替换', () => {
    for (const provider of g.Toponymy.list().filter((p) => p.mode === 'phonographic')) {
        const lib = structuredClone(g.CULTURE_LIBRARIES.find((l) => l.id === provider.id));
        const draw = () => {
            const used = new Set(lib.n.states);
            const rnd = g.Noise.mulberry32(137);
            const result = [];
            for (let i = 0; i < 150; i++) {
                const name = g.HistoryPolity.drawRulingName(lib, 'state', used, rnd, result.slice(-3));
                assert.ok(provider.allowed(name), provider.id + ' ' + name);
                assert.equal(used.size, lib.n.states.length + i + 1);
                result.push(name);
            }
            return result;
        };
        assert.deepEqual(draw(), draw());
        const used = new Set(lib.n.states);
        const choices = provider.compoundStates(lib, used, () => 137 / 2 ** 32, 12);
        assert.ok(choices.length > 1, lib.id);
        const name = g.HistoryPolity.drawRulingName(lib, 'state', used, () => 137 / 2 ** 32, [choices[0] + '亚']);
        assert.ok(choices.includes(name) && name !== choices[0], lib.id);
        lib.c.roots = ['自定'];
        assert.equal(provider.compoundStates(lib, used, () => assert.fail('自定义词根不消耗随机数'), 12).length, 0);
    }
});
