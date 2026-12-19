'use strict';
// 回归与性能路径验证：
// 1. hydrateArraysInPlace 原地回填（嵌套数组、Map、Set、共享占位对象、循环引用、容器同一性）。
// 2. eachLimit 有界并发上限与乱序完成时的索引保序。
// 3. 原生 fetch 乱序返回时 WorldSnapshot.save -> read -> history 往返的数组与历史分块严格保序。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..');
const tsSource = fs.readFileSync(path.join(root, 'src/sim/world-snapshot.ts'), 'utf8');
const compiledJs = esbuild.transformSync(tsSource, { loader: 'ts', target: 'es2022' }).code;

function loadSnapshot(extra = {}) {
    const sandbox = {
        CompressionStream: globalThis.CompressionStream,
        DecompressionStream: globalThis.DecompressionStream,
        Response: globalThis.Response,
        Blob: globalThis.Blob,
        AbortController: globalThis.AbortController,
        crypto: globalThis.crypto,
        btoa: globalThis.btoa,
        atob: globalThis.atob,
        Float32Array,
        Uint8Array,
        Int32Array,
        Uint16Array,
        DataView,
        console,
        setTimeout,
        clearTimeout,
        queueMicrotask,
        WeakMap,
        WeakSet,
        Map,
        Set,
        ArrayBuffer,
        Date,
        RegExp,
        Object,
        JSON,
        Promise,
        Error,
        ...extra
    };
    sandbox.self = sandbox;
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(compiledJs, sandbox, { filename: 'world-snapshot.ts' });
    return sandbox.WorldSnapshot;
}

test('hydrateArraysInPlace: 嵌套数组、Map、Set、共享占位与循环引用均原地替换且不克隆容器', () => {
    const snap = loadSnapshot();
    const { hydrateArraysInPlace } = snap._internal;

    const arr0 = new Float32Array([1.5, 2.5, 3.5]);
    const arr1 = new Uint8Array([10, 20, 30]);
    const arr2 = new Int32Array([-7, 42]);
    const arrays = [arr0, arr1, arr2];

    const sharedPlaceholder = { worldArray: 0 };
    const nestedArr = [sharedPlaceholder, [{ worldArray: 1 }, 'keep']];
    const setObj = new Set(['first', sharedPlaceholder, { nested: { worldArray: 2 } }, 'last']);
    const mapValOnly = new Map([
        ['a', sharedPlaceholder],
        ['b', { deep: { worldArray: 1 } }]
    ]);
    const mapWithKeyPlaceholder = new Map([
        ['plain', 1],
        [{ worldArray: 2 }, { worldArray: 1 }],
        ['tail', sharedPlaceholder]
    ]);
    const cycleA = { name: 'A', ref: null, slot: sharedPlaceholder };
    const cycleB = { name: 'B', ref: cycleA, arr: [sharedPlaceholder] };
    cycleA.ref = cycleB;

    const rootObj = {
        first: sharedPlaceholder,
        second: sharedPlaceholder,
        nestedArr,
        setObj,
        mapValOnly,
        mapWithKeyPlaceholder,
        cycleA
    };
    rootObj.self = rootObj;

    const out = hydrateArraysInPlace(rootObj, arrays);

    // 原地返回同一根对象及容器，不做深拷贝
    assert.equal(out, rootObj);
    assert.equal(out.nestedArr, nestedArr);
    assert.equal(out.setObj, setObj);
    assert.equal(out.mapValOnly, mapValOnly);
    assert.equal(out.mapWithKeyPlaceholder, mapWithKeyPlaceholder);
    assert.equal(out.cycleA, cycleA);
    assert.equal(out.self, rootObj);
    assert.equal(out.cycleA.ref, cycleB);
    assert.equal(out.cycleA.ref.ref, cycleA);

    // 共享占位在所有父槽位均被替换
    assert.equal(out.first, arr0);
    assert.equal(out.second, arr0);
    assert.equal(out.nestedArr[0], arr0);
    assert.equal(out.nestedArr[1][0], arr1);
    assert.equal(out.nestedArr[1][1], 'keep');
    assert.equal(out.cycleA.slot, arr0);
    assert.equal(out.cycleA.ref.arr[0], arr0);

    // Set 保留迭代顺序并替换内部嵌套
    const setItems = [...out.setObj];
    assert.equal(setItems.length, 4);
    assert.equal(setItems[0], 'first');
    assert.equal(setItems[1], arr0);
    assert.equal(setItems[2].nested, arr2);
    assert.equal(setItems[3], 'last');

    // Map（仅 value 占位）
    assert.equal(out.mapValOnly.get('a'), arr0);
    assert.equal(out.mapValOnly.get('b').deep, arr1);

    // Map（含 key 占位）保留插入顺序并替换 key 与 value
    const mapEntries = [...out.mapWithKeyPlaceholder.entries()];
    assert.equal(mapEntries.length, 3);
    assert.deepEqual(mapEntries[0], ['plain', 1]);
    assert.equal(mapEntries[1][0], arr2);
    assert.equal(mapEntries[1][1], arr1);
    assert.equal(mapEntries[2][0], 'tail');
    assert.equal(mapEntries[2][1], arr0);
});

test('eachLimit: 严格遵守并发上限并在乱序完成时保持结果索引顺序', async () => {
    const snap = loadSnapshot();
    const { eachLimit } = snap._internal;

    const items = Array.from({ length: 18 }, (_, i) => i);
    const results = new Array(items.length);
    let inFlight = 0;
    let peakInFlight = 0;

    await eachLimit(items, 6, async (item, index) => {
        inFlight++;
        if (inFlight > peakInFlight) peakInFlight = inFlight;
        // 靠前的任务故意更慢，强制乱序完成
        const delayMs = ((items.length - index) % 5) * 4;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        results[index] = item * 10;
        inFlight--;
    });

    assert.equal(inFlight, 0);
    assert.ok(peakInFlight > 1, '并发应实际并行执行');
    assert.ok(peakInFlight <= 6, `峰值并发不应超过 6，实际为 ${peakInFlight}`);
    assert.deepEqual(
        results,
        items.map((n) => n * 10)
    );
});

test('大快照子线程复用，单路失败就地降级，结束后释放全部线程', async () => {
    const source = fs.readFileSync(path.join(root, 'src/sim/snapshot-codec.ts'), 'utf8');
    const code = esbuild.transformSync(source, { loader: 'ts', target: 'es2022' }).code;
    let created = 0;
    let closed = 0;
    let tasks = 0;
    class Codec {
        constructor() {
            this.id = created++;
            vm.runInNewContext(code, {
                Blob,
                CompressionStream,
                DecompressionStream,
                Response,
                addEventListener: (_, handler) => (this.handle = handler),
                postMessage: (data) => this.onmessage({ data })
            });
        }
        postMessage(data) {
            tasks++;
            if (this.id === 0) throw new Error('模拟子线程不可用');
            this.handle({ data });
        }
        terminate() {
            closed++;
        }
    }
    const snap = loadSnapshot({ Worker: Codec, navigator: { hardwareConcurrency: 6 } });
    const fields = Array.from({ length: 40 }, (_, i) => new Uint8Array(32768).fill(i));
    const small = await snap.serialize({ K: fields.slice(0, 2) });
    assert.equal(small.packed.length, 2);
    assert.equal(created, 0);
    const parts = await snap.serialize({ K: fields });
    assert.equal(created, 4);
    assert.equal(closed, created);
    assert.ok(tasks > created);
    const restored = await snap.deserialize(parts);
    for (let i = 0; i < fields.length; i++) assert.deepEqual(restored.K[i], fields[i]);
});

test('原生快照 save -> read -> history: 乱序 fetch 返回仍严格按序还原大数组与历史分块', async () => {
    const blobs = new Map();
    const kvs = new Map();
    let getCounter = 0;
    let blobGetInFlight = 0;
    let peakBlobGetInFlight = 0;
    let concurrentWithBody = false;

    const nativeFetch = async (url, init = {}) => {
        const method = (init.method || 'GET').toUpperCase();
        if (url === '/__planet_data__/ping') {
            return new Response('ok', { status: 200 });
        }
        if (url.startsWith('/__planet_data__/blob/')) {
            const hash = url.slice('/__planet_data__/blob/'.length);
            if (method === 'PUT') {
                const buf = Buffer.from(await init.body.arrayBuffer());
                // 随机/逆序延迟 PUT
                await new Promise((resolve) => setTimeout(resolve, (blobs.size % 4) * 3));
                blobs.set(hash, buf);
                return new Response(null, { status: 201 });
            }
            if (method === 'GET') {
                const hit = blobs.get(hash);
                if (!hit) return new Response(null, { status: 404 });
                blobGetInFlight++;
                if (blobGetInFlight > peakBlobGetInFlight) peakBlobGetInFlight = blobGetInFlight;
                const seq = getCounter++;
                // 前面的分块延迟更长，确保后发分块先 resolve
                const delayMs = (7 - (seq % 8) + 1) * 4;
                await new Promise((resolve) => setTimeout(resolve, delayMs));
                if (seq === 0) concurrentWithBody = getCounter > 1;
                blobGetInFlight--;
                return new Response(hit, { status: 200 });
            }
        }
        if (url.startsWith('/__planet_data__/kv/snapshots/')) {
            const key = decodeURIComponent(url.slice('/__planet_data__/kv/snapshots/'.length));
            if (method === 'PUT') {
                kvs.set(key, String(init.body));
                return new Response(null, { status: 201 });
            }
            if (method === 'GET') {
                const hit = kvs.get(key);
                return hit !== undefined ? new Response(hit, { status: 200 }) : new Response(null, { status: 404 });
            }
        }
        return new Response(null, { status: 404 });
    };

    const snapWriter = loadSnapshot({ fetch: nativeFetch });

    // 构造 8 个大 TypedArray（>= 32768 字节），触发并发 packed 压缩/上传/读取
    const bigArrays = Array.from({ length: 8 }, (_, idx) => {
        const a = new Float32Array(10000);
        a[0] = idx + 1;
        a[9999] = (idx + 1) * 100;
        return a;
    });
    // 构造多分块军事历史（campaigns 每 64 条 1 块 -> 5 块；effects 每 1024 条 1 块 -> 4 块；armies -> 3 块）
    const campaigns = Array.from({ length: 300 }, (_, i) => ({ id: 'c' + i, seq: i }));
    const effects = Array.from({ length: 3500 }, (_, i) => ({ id: 'e' + i, seq: i }));
    const armies = Array.from({ length: 2500 }, (_, i) => ({ id: 'a' + i, seq: i }));

    const sharedNode = { tag: 'shared', a0: bigArrays[0] };
    sharedNode.self = sharedNode;

    const world = {
        K: { shared: sharedNode, arrays: bigArrays, lookup: new Map([[bigArrays[0], new Set([bigArrays[1]])]]) },
        Hy: { shared: sharedNode, refA0: bigArrays[0] },
        Cl: { note: 'ok' },
        Cv: { hist: { W: 16 } },
        Hc: { Pol: { military: { campaigns, effects, armies } } },
        generationMs: 123
    };

    await snapWriter.save('sig-perf-order', world);

    const snapReader = loadSnapshot({ fetch: nativeFetch });
    const restored = await snapReader.read('sig-perf-order');
    assert.ok(restored, '应从原生接口读回快照');
    assert.ok(concurrentWithBody, '读取正文时应并行读取数组');
    assert.ok(restored.K.lookup.get(restored.K.arrays[0]).has(restored.K.arrays[1]));
    assert.equal(restored.K.shared, restored.Hy.shared, '共享对象同一性应保持');
    assert.equal(restored.K.shared.self, restored.K.shared, '循环引用应保持');
    assert.equal(restored.K.shared.a0, restored.Hy.refA0, '同一大数组引用应保持同一实例');
    assert.equal(restored.K.arrays.length, 8);
    for (let i = 0; i < 8; i++) {
        assert.ok(restored.K.arrays[i] instanceof Float32Array);
        assert.equal(restored.K.arrays[i][0], i + 1);
        assert.equal(restored.K.arrays[i][9999], (i + 1) * 100);
    }

    // 历史日志懒加载，乱序 fetch 后应严格按 0..N-1 拼接
    assert.equal(restored.Hc.Pol.military.campaigns.length, 0);
    await snapReader.history(restored.Hc.Pol.military);
    assert.equal(restored.Hc.Pol.military.campaigns.length, campaigns.length);
    assert.equal(restored.Hc.Pol.military.effects.length, effects.length);
    assert.equal(restored.Hc.Pol.military.armies.length, armies.length);
    for (let i = 0; i < campaigns.length; i++) assert.equal(restored.Hc.Pol.military.campaigns[i].seq, i);
    for (let i = 0; i < effects.length; i++) assert.equal(restored.Hc.Pol.military.effects[i].seq, i);
    for (let i = 0; i < armies.length; i++) assert.equal(restored.Hc.Pol.military.armies[i].seq, i);
    assert.ok(peakBlobGetInFlight > 1, '原生分块读取应并行执行');
    assert.ok(peakBlobGetInFlight <= 6, `原生分块并发读取上限应为 6，实际为 ${peakBlobGetInFlight}`);
});
