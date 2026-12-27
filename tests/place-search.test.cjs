'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const test = require('node:test');
const scope = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, '../site/engine/app/place-search.js'), 'utf8'), scope);
const { coordinates, select } = scope.PlaceSearch;
test('坐标接受地表复制格式、十进制、命名经纬方向、半角与全角', () => {
    for (const value of [
        '22.16°S, 113.20°E',
        '-22.16,113.2',
        '113.2E 22.16S',
        '−22.16，113.2',
        '南纬22.16° 东经113.2°',
        'S22.16, E113.20'
    ]) {
        assert.deepEqual({ ...coordinates(value) }, { lat: -22.16, lon: 113.2 }, value);
    }
    assert.deepEqual({ ...coordinates('0, 180') }, { lat: 0, lon: 180 });
    assert.deepEqual({ ...coordinates('90°N 180°W') }, { lat: 90, lon: -180 });
    assert.equal(coordinates('2947'), null);
    assert.equal(coordinates('东河第2省'), null);
});
test('颠倒、越界、方位冲突不能被猜成其他坐标', () => {
    assert.match(coordinates('113, 22'), /颠倒/);
    assert.match(coordinates('91, 172'), /纬度/);
    assert.match(coordinates('12, 181'), /经度/);
    assert.match(coordinates('32N, 33S'), /方向/);
    assert.match(coordinates('-12S, 31E'), /正负号/);
});
test('原名可搜，精确优先，过滤和继续显示仍按对象标识定位', () => {
    let picked;
    const hits = Array.from({ length: 45 }, (_, i) => ({
        key: 'city:' + i,
        name: i === 34 ? '梁' : '梁城' + i,
        kind: '地名',
        group: i < 20 ? '城市' : '地理',
        aliases: i === 10 ? ['河东'] : [],
        visit() {
            picked = i;
        }
    }));
    const result = select(hits, '梁', '', 20);
    assert.equal(result.total, 45);
    assert.equal(result.items.length, 20);
    assert.equal(result.items[0].key, 'city:34');
    assert.equal(result.counts['城市'], 20);
    assert.equal(select(hits, '梁', '地理', 40).items.length, 25);
    const expanded = select(hits.slice().reverse(), '梁', '', 40);
    expanded.actions.get(result.items[0].key)();
    assert.equal(picked, 34);
    const original = select(hits, '河东', '', 20);
    assert.equal(original.items[0].name, '梁城10');
    assert.match(original.items[0].kind, /河东/);
});
