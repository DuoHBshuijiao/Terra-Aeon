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
    load('toponymy');
    load('han-toponymy');
    load('phono-toponymy');
    return g;
}

const g = engine();
const T = g.Toponymy;

test('未注册语系与同语系之间不触发跨语适配', () => {
    assert.equal(T.adapt({ libId: 'han-classical', name: '棠阳' }, 'han-classical', 3), undefined);
    assert.equal(T.adapt({ libId: 'han-classical', name: '棠阳' }, 'realistic-01', 3), undefined);
    assert.equal(T.adapt({ libId: 'realistic-00', name: '洛阳' }, undefined, 3), undefined);
});

test('han-classical -> phono-maritime 支持保留、半音半意与拼音投影音译', () => {
    const retained = T.adapt({ libId: 'han-classical', name: '棠阳' }, 'phono-maritime', 0);
    assert.equal(retained.strategy, 'retain');
    assert.equal(retained.name, '棠阳');

    const hybrid = T.adapt({ libId: 'han-classical', name: '舒邑' }, 'phono-maritime', 3);
    assert.equal(hybrid.strategy, 'hybrid');
    assert.ok(hybrid.name.startsWith('舒'), hybrid.name);
    assert.ok(hybrid.name.length >= 2 && hybrid.name.length <= 4, hybrid.name);
    assert.equal(T.allowed('phono-maritime', hybrid.name), true);

    const translit = T.adapt({ libId: 'han-classical', name: '棠阳' }, 'phono-maritime', 8);
    assert.equal(translit.strategy, 'transliterate');
    assert.ok(translit.raw && translit.raw.length >= 2, translit.raw);
    assert.ok(translit.name.length >= 2 && translit.name.length <= 4, translit.name);
    assert.equal(T.allowed('phono-maritime', translit.name), true);

    // 确定性
    assert.deepEqual(
        T.adapt({ libId: 'han-classical', name: '棠阳' }, 'phono-maritime', 8),
        translit
    );
});

test('phono-maritime -> han-classical 支持保留、半音半意与短音节留根', () => {
    const retained = T.adapt({ libId: 'phono-maritime', name: '塔加敦' }, 'han-classical', 1);
    assert.equal(retained.strategy, 'retain');
    assert.equal(retained.name, '塔加敦');

    const hybrid = T.adapt({ libId: 'phono-maritime', name: '萨利加勒' }, 'han-classical', 4);
    assert.equal(hybrid.strategy, 'hybrid');
    assert.ok(hybrid.name.startsWith('萨利'), hybrid.name);
    assert.match(hybrid.name, /[城邑堡津镇]$/);
    assert.equal(T.allowed('han-classical', hybrid.name), true);

    const translit = T.adapt({ libId: 'phono-maritime', name: '纳维多尔' }, 'han-classical', 9);
    assert.equal(translit.strategy, 'transliterate');
    assert.equal(translit.name, '纳维');
    assert.equal(T.allowed('han-classical', translit.name), true);
});
