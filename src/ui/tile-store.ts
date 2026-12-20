// Rebuildable map pixels only. Keep these out of the world and draft databases.
interface TileStoreInstance {
    prefix: string;
    has(key: IDBValidKey): boolean;
    read(key: IDBValidKey): Promise<Uint8ClampedArray | null>;
    write(key: IDBValidKey, pixels: Uint8ClampedArray): void;
}
interface TileStoreScope {
    AtlasViewport?: { android?: boolean };
    crypto?: Crypto;
    indexedDB?: IDBFactory;
    TileStore?: {
        forWorld(worldKey: string, width: number, height: number): Promise<TileStoreInstance | null>;
    };
}
(function (G: TileStoreScope) {
    'use strict';
    const byteLength = 256 * 256 * 4;
    const maxTiles = G.AtlasViewport?.android ? 128 : 1024;
    const FLUSH_DEBOUNCE_MS = 200;
    type TileStoreHandle = { db: IDBDatabase; keys: Set<IDBValidKey> };
    let opening: Promise<TileStoreHandle | null> | null = null;

    function openStore(): Promise<TileStoreHandle | null> {
        const idb = G.indexedDB;
        if (!idb) return Promise.resolve(null);
        const p = new Promise<TileStoreHandle | null>(resolve => {
            let rejectedByBlock = false;
            const request = idb.open('atlas-map-tiles', 1);
            request.onupgradeneeded = () => {
                const tiles = request.result.createObjectStore('tiles');
                tiles.createIndex('written', 'written');
            };
            request.onerror = () => resolve(null);
            request.onblocked = () => { rejectedByBlock = true; resolve(null); };
            request.onsuccess = () => {
                const db = request.result;
                if (rejectedByBlock) {
                    db.close();
                    return;
                }
                db.onversionchange = () => { db.close(); if (opening === p) opening = null; };
                db.onclose = () => { if (opening === p) opening = null; };
                const keys = db.transaction('tiles').objectStore('tiles').getAllKeys();
                keys.onerror = () => { db.close(); resolve(null); };
                keys.onsuccess = () => resolve({ db, keys: new Set(keys.result) });
            };
        }).then(store => {
            if (!store && opening === p) opening = null;
            return store;
        }, () => {
            if (opening === p) opening = null;
            return null;
        });
        return p;
    }

    async function forWorld(worldKey: string, width: number, height: number): Promise<TileStoreInstance | null> {
        if (!worldKey || !G.crypto?.subtle || !G.indexedDB) return null;
        if (!opening) opening = openStore();
        // Include the renderer revision, imported assets and applied edit hash.
        const source = JSON.stringify(['1711r25', width, height, worldKey]);
        const digest = await G.crypto.subtle.digest('SHA-256', new TextEncoder().encode(source));
        const prefix = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
        const store = await opening;
        if (!store) return null;
        const { db, keys } = store;
        let writable = true;
        let pendingWrites = new Map<IDBValidKey, Uint8ClampedArray>();
        let flushing: Map<IDBValidKey, Uint8ClampedArray> | null = null;
        let flushTimer: ReturnType<typeof setTimeout> | 0 = 0;

        function flush(): void {
            flushTimer = 0;
            if (!writable || !pendingWrites.size || flushing) return;
            const batch = pendingWrites;
            pendingWrites = new Map<IDBValidKey, Uint8ClampedArray>();
            flushing = batch;
            try {
                const tx = db.transaction('tiles', 'readwrite');
                const tiles = tx.objectStore('tiles');
                const removed: IDBValidKey[] = [];
                tx.onabort = () => {
                    writable = false;
                    pendingWrites.clear();
                    if (flushing === batch) flushing = null;
                };
                tx.oncomplete = () => {
                    for (const k of batch.keys()) keys.add(k);
                    for (const old of removed) keys.delete(old);
                    if (flushing === batch) flushing = null;
                    if (writable && pendingWrites.size && !flushTimer) flush();
                };
                let ts = Date.now();
                for (const [k, pixels] of batch) {
                    tiles.put({ written: ts++, pixels }, k);
                }
                const count = tiles.count();
                count.onsuccess = () => {
                    if (count.result <= maxTiles) return;
                    const oldest = tiles.index('written').openKeyCursor();
                    oldest.onsuccess = () => {
                        const cursor = oldest.result;
                        if (!cursor) return;
                        removed.push(cursor.primaryKey);
                        tiles.delete(cursor.primaryKey);
                        if (removed.length < count.result - maxTiles) cursor.continue();
                    };
                };
            } catch {
                // Storage may be revoked while the world is open.
                writable = false;
                if (flushing === batch) flushing = null;
            }
        }

        return {
            prefix,
            has: (key: IDBValidKey) => pendingWrites.has(key) || (flushing?.has(key) ?? false) || keys.has(key),
            read(key: IDBValidKey) {
                const mem = pendingWrites.get(key) || flushing?.get(key);
                if (mem) return Promise.resolve(mem);
                return new Promise<Uint8ClampedArray | null>(resolve => {
                    const request = db.transaction('tiles').objectStore('tiles').get(key);
                    request.onerror = () => resolve(null);
                    request.onsuccess = () => {
                        const pixels = request.result?.pixels;
                        if (pixels instanceof Uint8ClampedArray && pixels.length === byteLength)
                            return resolve(pixels);
                        keys.delete(key);
                        resolve(null);
                    };
                }).catch(() => null);
            },
            write(key: IDBValidKey, pixels: Uint8ClampedArray) {
                if (!writable || pixels.length !== byteLength) return;
                pendingWrites.set(key, pixels);
                if (typeof setTimeout !== 'function') {
                    flush();
                    return;
                }
                if (flushTimer && typeof clearTimeout === 'function') clearTimeout(flushTimer);
                flushTimer = setTimeout(flush, FLUSH_DEBOUNCE_MS);
            }
        };
    }
    G.TileStore = { forWorld };
})(window);
