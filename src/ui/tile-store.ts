// Rebuildable map pixels only. Keep these out of the world and draft databases.
interface TileStoreInstance {
    prefix: string;
    has(key: IDBValidKey): boolean;
    read(key: IDBValidKey): Promise<Uint8ClampedArray | null>;
    write(key: IDBValidKey, pixels: Uint8ClampedArray): void;
}
interface TileStoreScope {
    document?: Document;
    fetch?: typeof fetch;
    AtlasViewport?: { android?: boolean };
    crypto?: Crypto;
    indexedDB?: IDBFactory;
    TileStore?: {
        setPressure(pressure: 'normal' | 'low' | 'critical'): void;
        pauseDisk(): Promise<void>;
        resumeDisk(): void;
        configureDisk(enabled: boolean, cleared: boolean): void;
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

    // Only the Go launcher sets this marker. A disconnected drive must never redirect writes to IndexedDB.
    const desktop = !!G.document?.querySelector?.('meta[name="planet-storage"][content="desktop"]');
    let queueLimit = 32;
    let paused = false;
    const writes = new Set<Promise<void>>();
    async function pauseDisk(): Promise<void> {
        paused = true;
        active?.pending.clear();
        await Promise.allSettled(writes);
    }
    function resumeDisk(): void { paused = false; }
    let active: { enabled: boolean; keys: Set<string>; pending: Map<string, Uint8ClampedArray>; epoch: number } | null = null;

    function configureDisk(enabled: boolean, cleared: boolean): void {
        if (!active) return;
        active.enabled = enabled;
        if (!enabled || cleared) {
            active.epoch++;
            active.pending.clear();
            active.keys.clear();
        }
    }
    function setPressure(pressure: 'normal' | 'low' | 'critical'): void {
        queueLimit = pressure === 'critical' ? 0 : pressure === 'low' ? 4 : 32;
        if (active) {
            for (const k of active.pending.keys()) {
                if (active.pending.size <= queueLimit) break;
                active.pending.delete(k);
            }
        }
    }

    let generation = 0;
    async function desktopStore(prefix: string, requestId: number): Promise<TileStoreInstance | null> {
        const url = '/__planet_data__/cache/' + prefix;
        const send = async (suffix: string, init: RequestInit = {}): Promise<Response> => {
            if (!G.fetch) throw new Error('本机缓存服务不可用');
            const storageID = window.PlanetPreferenceSeed?.storageID;
            const headers: HeadersInit = storageID ? { 'X-Planet-Storage': storageID } : {};
            return G.fetch(url + suffix, { ...init, headers, cache: 'no-store', signal: AbortSignal.timeout(10000) });
        };
        const response = await send('');
        if (!response.ok) return null;
        const index: unknown = await response.json();
        if (requestId !== generation || !index || typeof index !== 'object' || !('keys' in index) ||
            !Array.isArray(index.keys) || !('enabled' in index)) return null;
        const state = {
            enabled: index.enabled === true,
            keys: new Set<string>(index.keys.filter((k): k is string => typeof k === 'string' && k.startsWith(prefix))),
            pending: new Map<string, Uint8ClampedArray>(),
            epoch: 0
        };
        active = state;
        let running = 0;
        let retryAfter = 0;
        const inFlight = new Map<string, Uint8ClampedArray>();
        // Two outstanding writes and at most 8 MiB waiting. A slow disk can drop work without stalling rendering.
        async function drain(): Promise<void> {
            if (running >= 2) return;
            running++;
            try {
                while (active === state && state.enabled && state.pending.size) {
                    const next = state.pending.entries().next().value;
                    if (!next) break;
                    const [key, data] = next;
                    const epoch = state.epoch;
                    state.pending.delete(key);
                    inFlight.set(key, data);
                    try {
                        const res = await send('/' + encodeURIComponent(key), { method: 'PUT', body: new Uint8Array(data) });
                        if (epoch !== state.epoch) continue;
                        if (!res.ok) throw new Error('瓦片未缓存');
                        const evicted = res.headers.get('X-Evicted-Key');
                        if (evicted) state.keys.delete(decodeURIComponent(evicted));
                        state.keys.add(key);
                        if (state.keys.size > 262144) {
                            const first = state.keys.values().next().value;
                            if (first) state.keys.delete(first);
                        }
                    } catch {
                        retryAfter = Date.now() + 15000;
                        state.pending.clear();
                    } finally { inFlight.delete(key); }
                }
            } finally { running--; }
        }
        return {
            prefix,
            has(key) {
                return state.enabled && typeof key === 'string' &&
                    (state.pending.has(key) || inFlight.has(key) || state.keys.has(key));
            },
            async read(key) {
                if (!state.enabled || typeof key !== 'string') return null;
                const pixels = state.pending.get(key) ?? inFlight.get(key);
                if (pixels) return pixels;
                if (!state.keys.has(key)) return null;
                try {
                    const res = await send('/' + encodeURIComponent(key));
                    if (res.ok) {
                        const data = await res.arrayBuffer();
                        if (data.byteLength === byteLength) return new Uint8ClampedArray(data);
                    }
                } catch { /* A missing or evicted tile is regenerated by the renderer. */ }
                state.keys.delete(key);
                return null;
            },
            write(key, pixels) {
                if (paused || !state.enabled || active !== state || state.pending.size >= queueLimit || Date.now() < retryAfter ||
                    typeof key !== 'string' || !key.startsWith(prefix) || pixels.length !== byteLength || inFlight.has(key)) return;
                state.pending.set(key, pixels);
                const job = drain();
                writes.add(job);
                void job.finally(() => writes.delete(job));
            }
        };
    }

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
        const requestId = ++generation;
        active?.pending.clear();
        active = null;
        if (!worldKey || !G.crypto?.subtle || (!desktop && !G.indexedDB)) return null;
        // Include the renderer revision, imported assets and applied edit hash.
        const source = JSON.stringify(['1711r144', width, height, worldKey]);
        const digest = await G.crypto.subtle.digest('SHA-256', new TextEncoder().encode(source));
        const prefix = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
        if (desktop) return desktopStore(prefix, requestId).catch(() => null);
        if (!opening) opening = openStore();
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
    G.TileStore = { forWorld, configureDisk, setPressure, pauseDisk, resumeDisk };
})(window);
