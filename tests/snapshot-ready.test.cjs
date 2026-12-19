'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

// 使用构建后的真实生成入口，只替换计算、存储与消息边界，独立控制两份清单的提交时间。
const worker = fs.readFileSync(path.join(__dirname, '../site/engine/core/worker.js'), 'utf8');
const start = worker.indexOf('function hasSoloRolls(');
const end = worker.indexOf('function soloFields(', start);
assert.ok(start >= 0 && end > start);
const readLayers = worker.slice(worker.indexOf('function readReadyLayers('), worker.indexOf('function canalCityIds('));
const layers = {
    version: 1,
    roads: [{ cityRoads: new Int16Array(), zoom: 2.5, trunk: [], regional: [], local: [], bridges: [] }],
    weather: {
        winds: [],
        currents: {
            xy: new Float32Array(),
            offsets: new Uint32Array(),
            tier: new Uint8Array(),
            lane: new Uint8Array(),
            smooth: new Uint8Array(),
            anomaly: new Float32Array(),
            speed: new Float32Array()
        }
    }
};

function scenario(base = null) {
    const history = Promise.withResolvers();
    const terrain = Promise.withResolvers();
    const writes = [];
    const ready = [];
    const display = { Cv: { cities: [] } };
    const context = {
        genEpoch: 1,
        editorNature: null,
        boundNature: null,
        abortStripJobs() {},
        stageConfig: (cfg) => cfg,
        prepareMagicTerrain() {},
        naturalWorld: (P, cfg) => ({ fields: { P, cfg, Hy: {}, Cl: {} } }),
        riversForView: () => [],
        simulateHumanHistory: () => ({ Cv: {}, Hc: {} }),
        generatedSocieties: new WeakMap(),
        humanConfigKey: () => '',
        populationDensityScale() {},
        applySoloRolls() {},
        weatherVectors: () => ({}),
        restoreProjectedDisplay: (_, cache) => cache && display,
        Int16Array,
        Uint8Array,
        Uint32Array,
        Float32Array,
        extractProjectedDisplay: () => ({ version: 1 }),
        publishWorld(world, post, type, id, renderer, reuse, prepared) {
            ready.push({ type, warning: world.cacheWarning, prepared: prepared?.display });
        },
        GWor: {
            Noise: { setCoastVersion() {} },
            HumanRules: { species: () => [1] },
            Planet: { build: () => ({ W: 8, H: 4 }) },
            Society: { gridDistance: () => 0 },
            HistoryRegions: {},
            HistoryDawn: { stageNamesFor: () => [] },
            CityInput: { projectSites: () => display },
            roadDisplay: () => [],
            WorldSnapshot: {
                save() {
                    writes.push('history');
                    return history.promise;
                },
                saveTerrain() {
                    writes.push('terrain');
                    return terrain.promise;
                }
            }
        }
    };
    vm.runInNewContext(readLayers + worker.slice(start, end), context);
    const checkpoint = { key: 'test', snapshot: true, epoch: 1, base };
    const done = context.generateWor({}, () => {}, null, null, null, null, null, checkpoint);
    return { history, terrain, ready, writes, display, context, done };
}

test('首次推演等待两份清单提交，只发布一次并复用已计算的聚落投影', async () => {
    const s = scenario();
    assert.deepEqual(s.writes, ['history', 'terrain']);
    s.history.resolve();
    await new Promise(setImmediate);
    assert.equal(s.ready.length, 0);
    s.terrain.resolve();
    await s.done;
    assert.deepEqual(s.ready, [{ type: 'ready', warning: undefined, prepared: s.display }]);
});

test('地形写入失败仍等待历史提交，随后携带警告打开世界', async () => {
    const s = scenario();
    s.terrain.reject('写入失败');
    await new Promise(setImmediate);
    assert.equal(s.ready.length, 0);
    s.history.resolve();
    await s.done;
    assert.equal(s.ready[0].warning, '写入失败');
});

test('旧快照只补存地形，切换世界后不发布过期结果', async () => {
    const s = scenario({ Cv: { hist: {} }, Hy: {}, Hc: { R: {}, D: {} } });
    assert.deepEqual(s.writes, ['terrain']);
    assert.equal(s.ready.length, 0);
    s.context.genEpoch++;
    s.terrain.resolve();
    await s.done;
    assert.equal(s.ready.length, 0);
});

test('旧投影缺少道路与洋流时只补写附属快照', async () => {
    const s = scenario({ P: {}, projectedDisplay: {}, Cv: { hist: {} }, Hy: {}, Hc: { R: {}, D: {} } });
    assert.deepEqual(s.writes, ['terrain']);
    assert.equal(s.ready.length, 0);
    s.terrain.resolve();
    await s.done;
    assert.equal(s.ready.length, 1);
});

test('完整命中直接发布，无写入等待', () => {
    const s = scenario({ P: {}, projectedDisplay: { layers }, Cv: { hist: {} }, Hy: {}, Hc: { R: {}, D: {} } });
    assert.deepEqual(s.writes, []);
    assert.equal(s.ready.length, 1);
    assert.equal(s.context.readReadyLayers({ layers: { ...layers, version: 2 } }), undefined);
    assert.equal(s.context.readReadyLayers({ layers: { ...layers, weather: {} } }), undefined);
});
