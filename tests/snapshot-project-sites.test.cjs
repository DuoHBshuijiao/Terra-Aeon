'use strict';
// 回归：
// 1. WorldSnapshot.saveTerrain / readGenerated 的 projectedDisplay 持久化与老快照（仅 { terrain }）向后兼容；
// 2. WorldRepository 删除含 soloRolls 的世界时，同时回收精确前缀与去 soloRolls 基础前缀的快照。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const snapSrc = fs.readFileSync(path.join(root, 'site/engine/core/world-snapshot.js'), 'utf8');
const repoSrc = fs.readFileSync(path.join(root, 'site/engine/app/world-repository.js'), 'utf8');

function fakeSnapshotIndexedDB() {
    const stores = new Map();
    function makeStore(name) {
        if (!stores.has(name)) stores.set(name, new Map());
        const data = stores.get(name);
        return {
            _pending: 0,
            _tx: null,
            put(value, key) {
                this._run(() => {
                    data.set(key, value);
                });
            },
            get(key) {
                const req = { result: undefined, onsuccess: null, onerror: null };
                this._run(() => {
                    req.result = data.get(key);
                    if (req.onsuccess) req.onsuccess();
                });
                return req;
            },
            delete(key) {
                this._run(() => {
                    data.delete(key);
                });
            },
            _run(fn) {
                const tx = this._tx;
                tx._pending++;
                setTimeout(() => {
                    fn();
                    tx._pending--;
                    if (tx._pending === 0 && tx.oncomplete) tx.oncomplete();
                }, 0);
            }
        };
    }
    return {
        open() {
            const req = { result: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
            req.result = {
                objectStoreNames: { contains: (n) => stores.has(n) },
                createObjectStore: (n) => {
                    makeStore(n);
                },
                transaction: (name) => {
                    const tx = { _pending: 0, oncomplete: null, onerror: null, onabort: null, error: null };
                    const store = makeStore(name);
                    store._tx = tx;
                    tx.objectStore = () => store;
                    return tx;
                },
                close() {}
            };
            setTimeout(() => {
                if (req.onupgradeneeded) req.onupgradeneeded();
                if (req.onsuccess) req.onsuccess();
            }, 0);
            return req;
        }
    };
}

function loadSnapshot() {
    const sandbox = {
        indexedDB: fakeSnapshotIndexedDB(),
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
        console,
        setTimeout,
        clearTimeout,
        queueMicrotask,
        WeakMap,
        WeakSet,
        Map,
        Set,
        ArrayBuffer,
        Object,
        JSON,
        Promise,
        Error
    };
    sandbox.self = sandbox;
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(snapSrc, sandbox, { filename: 'world-snapshot.js' });
    return sandbox.WorldSnapshot;
}

function sampleTerrain(W, H) {
    const N = W * H;
    const elev = new Float32Array(N);
    elev[0] = 123.5;
    const plate = new Uint8Array(N);
    plate[0] = 2;
    const crust = new Float32Array(N);
    crust[0] = 1.0;
    return { W, H, elev, F: { ok: true }, C: { ok: true }, bSegs: [], plate, crust };
}

function sampleBaseWorld() {
    return {
        K: { hE: 1 },
        Cl: { temp: [10] },
        Hy: { qth: 50 },
        Cv: { cities: [{ x: 1, y: 2 }], roads: { sea: [] }, naturals: [] },
        Hc: { Pol: { military: { campaigns: [], effects: [], armies: [] } } },
        generationMs: 12
    };
}

test('长战史合并写入，跨块恢复保留尾段与事件顺序', async () => {
    const snap = loadSnapshot();
    const campaigns = Array.from({ length: 2051 }, (_, seq) => ({ seq }));
    await snap.save('long-history', { Hc: { Pol: { military: { campaigns } } } });
    const restored = await snap.read('long-history');
    const military = restored.Hc.Pol.military;
    assert.equal(snap.archiveStats(military).campaignChunks, 3);
    assert.equal(military.campaigns.length, 0);
    await snap.history(military);
    assert.equal(military.campaigns.length, campaigns.length);
    for (const [i, row] of military.campaigns.entries()) assert.equal(row.seq, i);
});

test('saveTerrain/readGenerated 向后兼容：仅 { terrain } 的旧快照无 projectedDisplay 时正常装载', async () => {
    const snap = loadSnapshot();
    const W = 8,
        H = 4;
    await snap.save('sig-legacy', sampleBaseWorld());
    await snap.saveTerrain('sig-legacy', sampleTerrain(W, H));
    const back = await snap.readGenerated('sig-legacy', W, H);
    assert.ok(back, '应命中基础快照');
    assert.ok(back.P, '应挂载地形 P');
    assert.equal(back.P.W, W);
    assert.equal(back.P.H, H);
    assert.equal(back.P.elev[0], 123.5);
    assert.equal(back.projectedDisplay, undefined, '旧 terrain-v1 不含 projectedDisplay');
});

test('saveTerrain/readGenerated 往返：含 projectedDisplay 时完整还原；尺寸不匹配时不挂载', async () => {
    const snap = loadSnapshot();
    const W = 8,
        H = 4;
    const projectedDisplay = {
        version: 1,
        W,
        H,
        cityCount: 1,
        canalCities: [0],
        naturalCount: 1,
        movedCities: [[0, 1.25, 2.5]],
        bridges: [{ x: 3, y: 4 }],
        naturals: [{ proto: 'nat-summit', x: 5, y: 2 }]
    };
    await snap.save('sig-v2', sampleBaseWorld());
    await snap.saveTerrain('sig-v2', sampleTerrain(W, H), projectedDisplay);

    const back = await snap.readGenerated('sig-v2', W, H);
    assert.ok(back && back.P, '应命中基础快照并挂载地形');
    assert.deepEqual(JSON.parse(JSON.stringify(back.projectedDisplay)), projectedDisplay);

    await snap.save('sig-v2-mismatch', sampleBaseWorld());
    await snap.saveTerrain('sig-v2-mismatch', sampleTerrain(W, H), projectedDisplay);
    const wrongSize = await snap.readGenerated('sig-v2-mismatch', W + 2, H);
    assert.ok(wrongSize, '尺寸不匹配时基础快照仍返回');
    assert.equal(wrongSize.P, undefined, '尺寸不匹配时不挂载 P');
    assert.equal(wrongSize.projectedDisplay, undefined, '地形未挂载时不挂载 projectedDisplay');
});

function createFakeRepoIndexedDB() {
    const dbs = new Map();
    const ensureDb = (name) => {
        let state = dbs.get(name);
        if (!state) {
            state = { name, stores: new Map() };
            dbs.set(name, state);
        }
        return state;
    };
    const makeHandle = (state) => ({
        name: state.name,
        objectStoreNames: { contains: (n) => state.stores.has(n) },
        createObjectStore(n) {
            if (!state.stores.has(n)) state.stores.set(n, new Map());
        },
        close() {},
        transaction(storeName) {
            if (!state.stores.has(storeName)) state.stores.set(storeName, new Map());
            const map = state.stores.get(storeName);
            const tx = { oncomplete: null, onerror: null, onabort: null, error: null };
            const ops = [];
            let scheduled = false;
            const schedule = () => {
                if (scheduled) return;
                scheduled = true;
                queueMicrotask(() => {
                    for (const op of ops) op();
                    queueMicrotask(() => tx.oncomplete && tx.oncomplete());
                });
            };
            tx.objectStore = () => ({
                put(value, key) {
                    const req = { result: key, onsuccess: null, onerror: null };
                    ops.push(() => {
                        map.set(key, value);
                        if (req.onsuccess) queueMicrotask(() => req.onsuccess());
                    });
                    schedule();
                    return req;
                },
                delete(key) {
                    const req = { result: undefined, onsuccess: null, onerror: null };
                    ops.push(() => {
                        map.delete(key);
                        if (req.onsuccess) queueMicrotask(() => req.onsuccess());
                    });
                    schedule();
                    return req;
                },
                get(key) {
                    const req = { result: undefined, onsuccess: null, onerror: null };
                    ops.push(() => {
                        req.result = map.get(key);
                        if (req.onsuccess) queueMicrotask(() => req.onsuccess());
                    });
                    schedule();
                    return req;
                },
                getAllKeys() {
                    const req = { result: [], onsuccess: null, onerror: null };
                    ops.push(() => {
                        req.result = [...map.keys()];
                        if (req.onsuccess) queueMicrotask(() => req.onsuccess());
                    });
                    schedule();
                    return req;
                }
            });
            return tx;
        }
    });
    const open = (name) => {
        const req = { result: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
        queueMicrotask(() => {
            const existed = dbs.has(name);
            const state = ensureDb(name);
            req.result = makeHandle(state);
            if (!existed && req.onupgradeneeded) req.onupgradeneeded();
            if (req.onsuccess) req.onsuccess();
        });
        return req;
    };
    return {
        dbs,
        indexedDB: { open },
        openDb: (name, _ver, storeName) => {
            const state = ensureDb(name);
            if (!state.stores.has(storeName)) state.stores.set(storeName, new Map());
            return Promise.resolve(makeHandle(state));
        }
    };
}

function loadRepoWithConfig(fakeIdb) {
    const Config = {
        decode(hash) {
            const parts = String(hash).split('~m');
            return { base: parts[0], soloRolls: parts[1] ? { raw: parts[1] } : {} };
        },
        encode(state) {
            const sr = state.soloRolls || {};
            return Object.keys(sr).length ? `${state.base}~m${sr.raw || '1'}` : String(state.base);
        }
    };
    const sandbox = {
        indexedDB: fakeIdb.indexedDB,
        WorldStore: { openDb: fakeIdb.openDb },
        Config,
        console,
        Map,
        Set,
        Object,
        JSON,
        Promise,
        Error,
        Array,
        Number,
        String,
        Date,
        RegExp,
        Math,
        queueMicrotask
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(repoSrc, sandbox, { filename: 'world-repository.js' });
    return sandbox.WorldRepository;
}

test('WorldRepository 删除含 soloRolls 的世界时同时回收精确前缀与去 soloRolls 基础前缀快照', async () => {
    const fakeIdb = createFakeRepoIndexedDB();
    const Repo = loadRepoWithConfig(fakeIdb);

    const soloRec = { key: 'w=1&s=42~mkoppen:1', engineVersion: '1.6.7', rulesVersion: 'r4' };
    const otherRec = { key: 'w=2&s=99', engineVersion: '1.6.7', rulesVersion: 'r4' };
    const exactId = Repo.legacyIdentity(soloRec);
    const baseId = ['w=1&s=42', '1.6.7', 'r4'].join('\0');
    const otherId = Repo.legacyIdentity(otherRec);

    const plan = Repo.planDeletion([soloRec, otherRec], soloRec);
    assert.ok(plan.snapshotKeys.includes(exactId), '删除计划应包含精确 identity');
    assert.ok(plan.snapshotKeys.includes(baseId), '删除计划应包含去 soloRolls 后的基础 identity');

    // 写入快照库：包含精确键、基础键、基础键 terrain-v1、以及无关世界快照
    const snapDb = await fakeIdb.openDb('planet-world-snapshots-v1', 1, 'snapshots');
    const snapMap = fakeIdb.dbs.get('planet-world-snapshots-v1').stores.get('snapshots');
    snapMap.set(exactId + '|2|1|8|4|{}', { v: 'exact' });
    snapMap.set(baseId + '|2|1|8|4|{}', { v: 'base' });
    snapMap.set(baseId + '|2|1|8|4|{}|terrain-v1', { v: 'base-terrain' });
    snapMap.set(otherId + '|2|1|8|4|{}', { v: 'other' });
    assert.ok(snapDb);

    await Repo.executeDeletion(plan);

    assert.equal(snapMap.has(exactId + '|2|1|8|4|{}'), false, '应删除精确前缀快照');
    assert.equal(snapMap.has(baseId + '|2|1|8|4|{}'), false, '应删除去 soloRolls 基础前缀快照');
    assert.equal(snapMap.has(baseId + '|2|1|8|4|{}|terrain-v1'), false, '应删除去 soloRolls 基础前缀 terrain-v1 快照');
    assert.equal(snapMap.has(otherId + '|2|1|8|4|{}'), true, '不应误删其他世界快照');
});

test('WorldRepository 当基础世界仍存活时，删除 soloRolls 变体不误删共享的基础快照', async () => {
    const fakeIdb = createFakeRepoIndexedDB();
    const Repo = loadRepoWithConfig(fakeIdb);

    const baseRec = { key: 'w=1&s=42', engineVersion: '1.6.7', rulesVersion: 'r4' };
    const soloRec = { key: 'w=1&s=42~mkoppen:1', engineVersion: '1.6.7', rulesVersion: 'r4' };
    const baseId = Repo.legacyIdentity(baseRec);
    const exactId = Repo.legacyIdentity(soloRec);

    // 两个世界都在 versions 中登记
    await Repo.mirrorRecords([baseRec, soloRec]);

    const plan = Repo.planDeletion([baseRec, soloRec], soloRec);
    assert.ok(plan.snapshotKeys.includes(exactId), '删除计划应包含变体自身 identity');
    assert.equal(plan.snapshotKeys.includes(baseId), false, '基础世界仍存活时删除计划不应包含共享基础 identity');

    await fakeIdb.openDb('planet-world-snapshots-v1', 1, 'snapshots');
    const snapMap = fakeIdb.dbs.get('planet-world-snapshots-v1').stores.get('snapshots');
    snapMap.set(exactId + '|2|1|8|4|{}', { v: 'exact' });
    snapMap.set(baseId + '|2|1|8|4|{}', { v: 'base' });
    snapMap.set(baseId + '|2|1|8|4|{}|terrain-v1', { v: 'base-terrain' });

    await Repo.executeDeletion(plan);

    assert.equal(snapMap.has(exactId + '|2|1|8|4|{}'), false, '应删除变体自身快照');
    assert.equal(snapMap.has(baseId + '|2|1|8|4|{}'), true, '基础世界仍存活时应保留共享基础快照');
    assert.equal(
        snapMap.has(baseId + '|2|1|8|4|{}|terrain-v1'),
        true,
        '基础世界仍存活时应保留共享基础 terrain-v1 快照'
    );
});
