'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;
const source = fs.readFileSync(path.join(__dirname, '../site/engine/app/map.js'), 'utf8');

async function desktopMap(total, desktop = true) {
    const pending = [];
    const budgets = [];
    const pressure = [];
    const requests = [];
    let memory = { memoryTotalBytes: total, memoryAvailableBytes: total / 2 };
    const G = {
        AtlasViewport: { android: false },
        MapIcons: {},
        Noise: {},
        MapDetail: class {},
        TileStore: { setPressure: (level) => pressure.push(level) },
        document: {
            querySelector: (selector) => desktop && selector === 'meta[name="planet-storage"][content="desktop"]'
        }
    };
    vm.runInNewContext(source, {
        window: G,
        self: G,
        AbortSignal,
        matchMedia: () => ({ matches: false }),
        setTimeout: (fn, ms) => pending.push({ fn, ms }),
        async fetch(url, init) {
            requests.push([url, init.cache]);
            if (memory instanceof Error) throw memory;
            return { ok: true, json: async () => memory };
        }
    });
    G.MapView.prototype.bindInput = () => {};
    const map = new G.MapView(
        { getContext: () => ({}) },
        { call: async (type, payload) => budgets.push([type, payload.limitBytes]) }
    );
    map.vw = 1200;
    map.overviewPreviews = new Map();
    await new Promise(setImmediate);
    async function poll(free) {
        memory = free instanceof Error ? free : { memoryTotalBytes: total, memoryAvailableBytes: free };
        assert.equal(pending.length, 1);
        const { fn, ms } = pending.shift();
        assert.equal(ms, 10000);
        await fn();
    }
    return { map, poll, budgets, pressure, requests, pending };
}

test('desktop memory tiers use physical memory and leave web mode unchanged', async () => {
    for (const [total, budget] of [
        [8, 256],
        [15.5, 512],
        [31.75, 2048],
        [63, 4096]
    ]) {
        const { map, requests, budgets } = await desktopMap(total * GiB);
        assert.equal(map.memoryStats().limitBytes, budget * MiB);
        assert.deepEqual(requests, [['/__planet_data__/cache/memory', 'no-store']]);
        assert.deepEqual(budgets, [['mapCacheBudget', budget * MiB]]);
    }
    const { map, pending, requests } = await desktopMap(32 * GiB, false);
    assert.equal(map.memoryStats(), null);
    assert.equal(pending.length, 0);
    assert.equal(requests.length, 0);
});

test('pressure immediately trims inactive pixels, retaining view, export, and overview pins', async () => {
    const { map, poll, pressure, budgets } = await desktopMap(32 * GiB);
    const canvas = (width = 256, height = 256) => ({ width, height });
    map.surfaceEnabled = true;
    for (let i = 0; i < 200; i++) map.tiles.set(i, { img: canvas(), mask: canvas() });
    map.tilePins.add(0);
    map.exportPins = new Set([1]);
    const evicted = map.tiles.get(2);
    map.texKey = 'preview';
    const old = canvas(4096, 2048);
    map.retainPreview('preview', canvas(2048, 1024));
    map.retainPreview('old', old);
    map.overlayCacheCanvas = canvas();
    const overlay = map.overlayCacheCanvas;
    await poll(3 * GiB);
    assert.equal(map.memoryStats().pressure, 'low');
    assert.equal(map.tiles.size, 192);
    await poll(GiB);
    assert.equal(map.memoryStats().pressure, 'critical');
    assert.equal(map.tiles.size, 96);
    assert.equal(map.tiles.get(0).img.width, 256);
    assert.equal(map.tiles.get(1).mask.height, 256);
    assert.equal(evicted.img.width, 0);
    assert.equal(evicted.mask.height, 0);
    assert.equal(old.width, 0);
    assert.equal(overlay.width, 0);
    assert.equal(map.overviewPreviews.get('preview').width, 2048);
    assert.equal(map.memoryStats().pixelBytes, (48 + 8) * MiB);
    assert.deepEqual(pressure, ['normal', 'low', 'critical']);
    assert.deepEqual(
        budgets.map(([, bytes]) => bytes / MiB),
        [2048, 256, 128]
    );
});

test('memory pressure recovers with hysteresis and rejects invalid or offline readings', async () => {
    const { map, poll, pressure } = await desktopMap(16 * GiB);
    await poll(0);
    for (const free of [GiB * 3, GiB * 3, new Error('offline'), NaN, -1, 32 * GiB, GiB * 1.1, GiB * 4, GiB * 4]) {
        await poll(free);
        assert.equal(map.memoryStats().pressure, 'critical');
    }
    assert.equal(map.tileLimit, 192);
    await poll(4 * GiB);
    assert.equal(map.memoryStats().pressure, 'normal');
    assert.equal(map.tileLimit, 768);
    assert.deepEqual(pressure, ['normal', 'critical', 'normal']);
});
