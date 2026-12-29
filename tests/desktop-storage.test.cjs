'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

function desktop(fetch, scripts) {
    const ctx = vm.createContext({
        document: { querySelector: (selector) => selector.includes('planet-storage') },
        location: { search: '?build=test&storage=desktop&root=chosen' },
        PlanetPreferenceSeed: { values: {}, skipBrowser: false, unavailable: false, storageID: 'chosen' },
        indexedDB: { open: () => assert.fail('desktop must not create a browser fallback') },
        BuiltinEarth: { record: { key: 'earth', builtin: true }, matches: (k) => k === 'earth', newSeed: () => 1 },
        crypto: webcrypto,
        fetch,
        console,
        AbortSignal,
        AbortController,
        TextEncoder,
        URLSearchParams,
        Event,
        Blob,
        Response,
        CompressionStream,
        DecompressionStream,
        Uint8Array,
        Uint8ClampedArray,
        ArrayBuffer,
        setTimeout,
        clearTimeout
    });
    ctx.self = ctx.parent = ctx.window = ctx;
    for (const name of scripts) {
        const file = path.resolve(__dirname, '../site', name + '.js');
        vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
    }
    return ctx;
}

test('桌面瓦片只访问所选数据根，压力回收、清空屏障与关闭配额不会堆积写任务', async () => {
    const pixels = new Uint8ClampedArray(256 * 256 * 4).fill(59);
    const disk = new Map();
    const sent = [];
    let release;
    const wait = new Promise((resolve) => (release = resolve));
    const ctx = desktop(
        async (url, init) => {
            assert.equal(init.headers['X-Planet-Storage'], 'chosen');
            if (url.split('/').length === 4) return Response.json({ keys: [...disk.keys()], enabled: true });
            const key = decodeURIComponent(url.split('/').pop());
            if (init.method === 'PUT') {
                sent.push(key);
                await wait;
                disk.set(key, init.body);
                return new Response(null, { status: 201 });
            }
            return disk.has(key) ? new Response(disk.get(key)) : new Response(null, { status: 404 });
        },
        ['engine/app/tile-store']
    );
    const cache = ctx.TileStore;
    const store = await cache.forWorld('地形', 2176, 1088);
    const key = (i) => store.prefix + ',"自然"|relief1|5|' + i + '|0';
    for (let i = 0; i < 20; i++) store.write(key(i), pixels);
    assert.equal(sent.length, 2);
    cache.setPressure('critical');
    assert.equal(store.has(key(3)), false);
    store.write(key(21), pixels);
    const paused = cache.pauseDisk();
    release();
    await paused;
    assert.equal(disk.size, 2);
    cache.configureDisk(false, true);
    cache.resumeDisk();
    cache.setPressure('normal');
    store.write(key(22), pixels);
    assert.equal(sent.length, 2);
    assert.equal(store.has(key(0)), false);
    const loaded = await cache.forWorld('地形', 2176, 1088);
    assert.equal((await loaded.read(key(0)))[0], 59);
    disk.delete(key(1));
    assert.equal(await loaded.read(key(1)), null);
    assert.equal(loaded.has(key(1)), false);
});

test('数据盘断开时存档、快照、原图和瓦片不会回退到浏览器', async () => {
    const ctx = desktop(
        async () => new Response('offline', { status: 503 }),
        [
            'engine/app/world-store',
            'engine/app/world-repository',
            'engine/app/world-assets',
            'engine/core/world-snapshot',
            'engine/app/tile-store'
        ]
    );
    await assert.rejects(ctx.WorldStore.init(), /数据目录不可用/);
    await assert.rejects(ctx.WorldAssets.put(new Blob(['map'])), /无法保存原始地图/);
    await assert.rejects(ctx.WorldSnapshot.save('world', { K: { W: 2, H: 1 } }), /完整快照写入失败/);
    assert.equal(await ctx.TileStore.forWorld('world', 2, 1), null);
});

test('直接切库保留空世界列表，不回灌浏览器的旧索引和草稿', async () => {
    const db = new Map([['world-store/earth-seed', '123']]);
    const ctx = desktop(
        async (url, init) => {
            if (url.endsWith('/ping')) return new Response('ok', { headers: { 'X-Planet-Browser-Import': 'skip' } });
            const key = url.split('/kv/')[1];
            assert.equal(init.headers['X-Planet-Storage'], 'chosen');
            if (init.method === 'PUT') db.set(key, init.body);
            return db.has(key) ? new Response(db.get(key)) : new Response(null, { status: 404 });
        },
        ['engine/app/world-store', 'engine/app/world-repository']
    );
    ctx.localStorage = { getItem: () => assert.fail('old root') };
    await ctx.WorldStore.init();
    assert.equal(ctx.WorldStore.isNative(), true);
    assert.equal(ctx.WorldRepository.draftMeta('planet-creation-list-v1'), null);
    assert.equal(db.size, 1);
    await ctx.WorldRepository.setDraftMeta('planet-creation-list-v1', '[{"id":"one"}]');
    assert.equal(db.get('meta/planet-creation-list-v1'), '[{"id":"one"}]');
});

test('桌面偏好按键读取旧值，同一键连续修改时最后一次写入生效', async () => {
    const db = new Map();
    const ctx = desktop(
        async (url, init) => {
            await Promise.resolve();
            assert.equal(init.headers['X-Planet-Storage'], 'chosen');
            db.set(url, init.body);
            return new Response(null, { status: 204 });
        },
        ['app/desktop-preferences']
    );
    ctx.localStorage = { getItem: () => 'old' };
    assert.equal(ctx.PlanetPreferences.getItem('atlas-theme'), 'old');
    ctx.PlanetPreferences.setItem('atlas-theme', 'light');
    ctx.PlanetPreferences.setItem('atlas-theme', 'dark');
    await ctx.PlanetPreferences.flush();
    assert.equal(db.get('/__planet_data__/kv/preferences/atlas-theme'), 'dark');
    assert.equal(ctx.PlanetPreferences.getItem('atlas-theme'), 'dark');
});
