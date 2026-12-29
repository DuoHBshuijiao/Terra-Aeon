'use strict';

const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const esbuild = require('esbuild');

const MIB = 1024 * 1024;
const pixels = () => new Uint8Array(256 * 256 * 4).fill(83);
const tile = { face: 5, z: 20, x: 1048575, y: 517 };
const signature = 'ab'.repeat(32);
const code = esbuild.transformSync(fs.readFileSync(require.resolve('../src/globe/globe-cache.js'), 'utf8'), {
    format: 'cjs'
}).code;

function cacheFor(parent, id = signature, clock = performance) {
    const mod = {};
    new Function('module', 'window', 'performance', code)(mod, { parent }, clock);
    return mod.exports.createGlobeCache(id);
}

// Use the actual flat map's write queue, reload, and settings barriers. Host
// arrays deliberately come from a different realm, like the globe iframe.
async function desktop(disk) {
    const parent = {
        document: { querySelector: () => true },
        PlanetPreferenceSeed: { storageID: 'data-drive' },
        AbortSignal,
        TextEncoder,
        crypto: webcrypto,
        async fetch(url, init) {
            assert.equal(init.headers['X-Planet-Storage'], 'data-drive');
            const [, , , namespace, encoded] = url.split('/');
            if (!encoded) return Response.json({ enabled: true, keys: [...disk.keys()] });
            const key = decodeURIComponent(encoded);
            assert.ok(key.startsWith(namespace + ','));
            if (init.method === 'PUT') {
                disk.set(key, init.body);
                return new Response(null, { status: 201 });
            }
            return disk.has(key) ? new Response(disk.get(key)) : new Response(null, { status: 404 });
        }
    };
    parent.window = parent;
    vm.runInNewContext(fs.readFileSync(require.resolve('../site/engine/app/tile-store.js'), 'utf8'), parent);
    parent.app = { map: { gen: 1, tileStore: await parent.TileStore.forWorld('地貌', 2176, 1088) } };
    return parent;
}

test('球体材质沿用 P-1 磁盘队列、清空屏障与世界前缀，重启后按签名和立方体面区分', async () => {
    const disk = new Map();
    const host = await desktop(disk);
    const cache = cacheFor(host);
    const prefix = host.app.map.tileStore.prefix;
    const image = pixels();
    cache.write(tile, image);
    structuredClone(image, { transfer: [image.buffer] });
    const hit = await cache.read(tile);
    assert.equal(hit[5], 83);
    structuredClone(hit, { transfer: [hit.buffer] });
    assert.equal((await cache.read(tile))[5], 83);
    await host.TileStore.pauseDisk();
    assert.deepEqual([...disk.keys()], [prefix + ',globe-v1,' + signature + ',5|relief1|20|1048575|517']);
    cache.write({ ...tile, face: 4 }, pixels());
    assert.equal(disk.size, 1);

    const restarted = await desktop(disk);
    const restored = cacheFor(restarted);
    assert.deepEqual(await restored.read(tile), pixels());
    assert.equal(await restored.read({ ...tile, face: 1 }), null);
    assert.equal(await cacheFor(restarted, 'different-world').read(tile), null);
    assert.equal(restored.stats().diskHits, 1);
    await restarted.TileStore.pauseDisk();
    disk.clear();
    restarted.TileStore.configureDisk(false, true);
    restarted.TileStore.resumeDisk();
    restored.write(tile, pixels());
    assert.equal(await restored.read(tile), null);
    assert.equal(disk.size, 0);
    restarted.TileStore.configureDisk(true, false);
    restored.write(tile, pixels());
    await restarted.TileStore.pauseDisk();
    assert.equal(disk.size, 1);
});

test('球体材质写入保护与读回校验覆盖设备离线、工作室、关键压力和世界切换', async () => {
    const writes = [];
    let pending;
    const map = {
        gen: 10,
        tileStore: {
            prefix: 'a'.repeat(64),
            has: () => false,
            write: (key) => writes.push(key),
            read: () => new Promise((resolve) => (pending = resolve))
        }
    };
    const parent = { app: { map } };
    const cache = cacheFor(parent);
    cache.write(tile, new Uint8Array(7));
    cache.write({ ...tile, face: 6 }, pixels());
    cache.write({ ...tile, z: 19 }, pixels());
    parent.Studio = { isOpen: true };
    cache.write(tile, pixels());
    parent.Studio.isOpen = false;
    map.memoryPolicy = { pressure: 'critical', limitBytes: 128 * MIB };
    cache.write(tile, pixels());
    assert.equal(writes.length, 0);
    map.memoryPolicy = { pressure: 'normal', limitBytes: 512 * MIB };
    cache.write(tile, pixels());
    assert.equal(writes.length, 1);
    map.tileStore.has = () => true;
    const invalid = cache.read(tile);
    pending(new Uint8Array(7));
    assert.equal(await invalid, null);
    const cancelled = cache.read(tile);
    cache.clear();
    pending(pixels());
    assert.equal(await cancelled, null);
    const old = cache.read(tile);
    map.gen++;
    pending(pixels());
    assert.equal(await old, null);
    map.tileStore.has = () => false;
    cache.write(tile, pixels());
    assert.equal(writes.length, 1);
    const offline = cacheFor({});
    assert.equal(await offline.read(tile), null);
    offline.set('fallback', 1, 34, 23);
    assert.equal(offline.get('fallback'), 1);
});

test('球体分块按 CPU 与 GPU 两项预算淘汰，保留可见及渐变节点，替换和清空仅释放一次', () => {
    const map = { memoryPolicy: { limitBytes: 512 * MIB, pressure: 'normal' } };
    const cache = cacheFor({ app: { map } });
    const freed = [];
    const release = (value) => freed.push(value);
    const { cpuBytes, gpuBytes } = cache.budget();
    cache.set('a', 'A', 4, 4, release);
    cache.set('a', 'A', 8, 8);
    cache.set('b', 'B', cpuBytes, 0, release);
    cache.set('c', 'C', 0, gpuBytes, release);
    assert.equal(cache.get('a'), 'A');
    cache.prune(new Set(['c']));
    assert.deepEqual(freed, ['B', 'A']);
    assert.equal(cache.stats().cpuBytes, 0);
    assert.equal(cache.stats().gpuBytes, gpuBytes);
    assert.equal(cache.stats().evictions, 2);
    map.memoryPolicy = { pressure: 'critical', limitBytes: 128 * MIB };
    cache.prune(new Set(['c']));
    assert.equal(cache.get('c'), 'C');
    cache.prune();
    assert.equal(cache.get('c'), undefined);
    cache.set('new', 'D', 71, 34, release);
    cache.set('new', 'E', 54, 17, release);
    cache.clear();
    cache.clear();
    assert.deepEqual(freed, ['B', 'A', 'C', 'D', 'E']);
    assert.equal(cache.stats().entries + cache.stats().cpuBytes + cache.stats().gpuBytes, 0);
});

test('球体分块复用 Windows 压力分档，预算收缩立即生效，逐帧取值不遍历平面像素', () => {
    let reads = 0;
    let now = 0;
    let pixelBytes = 0;
    const map = {
        memoryPolicy: { pressure: 'normal', limitBytes: 512 * MIB },
        memoryStats() {
            reads++;
            return { pixelBytes };
        }
    };
    const cache = cacheFor({ app: { map } }, signature, { now: () => now });
    for (let i = 0; i < 90; i++) assert.equal(cache.budget().maxTiles, 184);
    assert.equal(reads, 1);
    map.memoryPolicy = { pressure: 'low', limitBytes: 256 * MIB };
    assert.equal(cache.budget().maxTiles, 60);
    assert.equal(cache.budget().concurrency, 2);
    map.memoryPolicy = { pressure: 'critical', limitBytes: 128 * MIB };
    assert.equal(cache.budget().maxTiles, 30);
    assert.equal(cache.budget().concurrency, 1);
    assert.equal(reads, 3);
    pixelBytes = 82 * MIB;
    now = 1001;
    assert.equal(cache.budget().maxTiles, 24);
    assert.ok(cache.budget().cpuBytes < 4 * MIB);
    assert.equal(reads, 4);
});
