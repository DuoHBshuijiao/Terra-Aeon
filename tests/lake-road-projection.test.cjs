'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const read = (name) => fs.readFileSync(path.join(__dirname, '../site/engine/core', name + '.js'), 'utf8');

function scenario() {
    const W = 16,
        H = 8,
        lakeView = new Float32Array(W * H);
    lakeView[3 * W + 5] = 0.49;
    lakeView[3 * W] = 0.49;
    const line = Float32Array.of(4.5, 3.5, 5.5, 3.5, 6.5, 3.5);
    const cross = Float32Array.of(4.5, 3.5, 6.5, 3.5);
    const roads = {
        trunk: [line, cross],
        regional: [Float32Array.of(6.5, 3.5, 5.5, 3.5, 4.5, 3.5)],
        local: [cross],
        sea: [line]
    };
    const world = {
        P: { W, H, elev: new Float32Array(W * H).fill(100) },
        Hy: { lakeView },
        cfg: { radius: 5200 },
        Cv: {
            cities: [
                { x: 4.5, y: 3.5, pop: 100 },
                { x: 6.5, y: 3.5, pop: 100 }
            ],
            roads,
            bridges: [],
            roadSources: { local: [{ src: 'edited' }] }
        }
    };
    const g = {
        Float32Array,
        Society: { roadBridges: (_p, _hy, r) => [[0, 0, 0, 0, 1, 1, 1, r.trunk[1].length - 2]] },
        NavigationOverland: { surface: () => ({ segment: () => true }) }
    };
    g.self = g;
    vm.createContext(g);
    for (const name of ['noise-core', 'noise', 'city-input', 'road-display']) vm.runInContext(read(name), g);
    const worker = read('worker');
    vm.runInContext(
        worker.slice(worker.indexOf('const projectedGrades ='), worker.indexOf('function climateLegend(')),
        g
    );
    function assertDry(a) {
        for (let i = 2; i < a.length; i += 2)
            for (let j = 0; j <= 1024; j++) {
                const x = a[i - 2] + ((a[i] - a[i - 2]) * j) / 1024,
                    y = a[i - 1] + ((a[i + 1] - a[i - 1]) * j) / 1024;
                assert.ok(g.Noise.surface(lakeView, W, H, x, y) < 0.45, 'wet at ' + [x, y]);
            }
    }
    return { world, g, assertDry };
}
test('湖岸投影保留反向共用路口、自动路等级和桥段偏移，不改原始线、手绘路和航线', () => {
    const { world, g, assertDry } = scenario(),
        before = structuredClone(world);
    const view = g.CityInput.projectSites(world),
        r = view.Cv.roads;
    assert.deepEqual(world, before);
    assert.equal(r.sea[0], world.Cv.roads.sea[0]);
    assert.equal(r.local[0], world.Cv.roads.local[0]);
    const reversed = [];
    for (let i = r.regional[0].length - 2; i >= 0; i -= 2) reversed.push(r.regional[0][i], r.regional[0][i + 1]);
    assert.deepEqual([...r.trunk[0]], reversed);
    assert.ok(r.trunk[1].length > 4);
    assert.equal(view.Cv.bridges[0][7], r.trunk[1].length - 2);
    for (const a of [...r.trunk, ...r.regional]) assertDry(a);
    const layers = g.roadDisplay(view);
    const shown = layers.flatMap((l) => l.trunk);
    assert.ok(shown.length);
    shown.forEach(assertDry);
});
test('跨日期线的湖岸绕行沿用路段所在的经度副本', () => {
    const { world, g, assertDry } = scenario();
    const r = world.Cv.roads;
    r.trunk[0] = Float32Array.of(15.5, 3.5, 17.5, 3.5);
    const line = g.CityInput.projectSites(world).Cv.roads.trunk[0];
    assertDry(line);
    assert.equal(line[0], 15.5);
    assert.equal(line.at(-2), 17.5);
    assert.ok(line.every((n, i) => i % 2 === 1 || (n > 15 && n < 18)));
});
test('快照恢复实际绕湖折线与桥段，旧版或损坏的投影缓存退回重新投影', () => {
    const { world, g } = scenario(),
        view = g.CityInput.projectSites(world);
    const cache = structuredClone(g.extractProjectedDisplay(world, view));
    const restored = g.restoreProjectedDisplay(world, cache);
    assert.deepEqual([...restored.Cv.roads.trunk[1]], [...view.Cv.roads.trunk[1]]);
    assert.equal(restored.Cv.bridges[0][7], restored.Cv.roads.trunk[1].length - 2);
    assert.equal(world.Cv.roads.trunk[1].length, 4);
    assert.equal(g.restoreProjectedDisplay(world, { ...cache, version: 1 }), null);
    cache.changedLines[0][2][0] = NaN;
    assert.equal(g.restoreProjectedDisplay(world, cache), null);
});
