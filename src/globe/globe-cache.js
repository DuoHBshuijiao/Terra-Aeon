// Only the 256-square, unlit RGBA material is persistent. Meshes and WebGL
// resources are local to the globe. Never call TileStore.forWorld here: doing
// that would retire the parent map's active store and its queued writes.
const MIB = 1024 * 1024;
const TILE_BYTES = 256 * 256 * 4;
const MAX_LEVEL = 20;
const TIERS = {
    normal: { cpu: 176, gpu: 208, tiles: 184, jobs: 4 },
    low: { cpu: 48, gpu: 64, tiles: 60, jobs: 2 },
    critical: { cpu: 24, gpu: 32, tiles: 30, jobs: 1 }
};

function hostMap() {
    try {
        return window.parent.app?.map;
    } catch {
        return null;
    }
}

function tileKey(store, signature, { face, z, x, y }) {
    if (!store || !signature || ![face, z, x, y].every(Number.isInteger)) return null;
    if (face < 0 || face > 5 || z < 0 || z > MAX_LEVEL || x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) return null;
    // The desktop server groups by everything before |relief1| and indexes
    // levels and coordinates numerically. Bump globe-v1 with the material model.
    return `${store.prefix},globe-v1,${signature},${face}|relief1|${z}|${x}|${y}`;
}

function isPixels(data) {
    // Values from the host belong to a different JS realm.
    return ArrayBuffer.isView(data) && data.BYTES_PER_ELEMENT === 1 && data.byteLength === TILE_BYTES;
}

function memoryBudget(map, fieldBytes, climateBytes, vegetationBytes, sceneUsage) {
    let lastPolicy,
        previous,
        nextSample = 0;
    return () => {
        const policy = map?.memoryPolicy;
        const now = performance.now();
        // P-1 publishes a fresh policy on each sample. React to pressure changes
        // immediately, but do not walk thousands of flat tiles on every frame.
        if (previous && policy === lastPolicy && now < nextSample) return previous;
        nextSample = now + 1000;
        lastPolicy = policy;
        const p = policy?.pressure;
        const pressure = p === 'critical' || p === 'low' ? p : 'normal';
        const tier = TIERS[pressure];
        const limit = policy?.limitBytes ?? 512 * MIB;
        const pixels = policy ? (map.memoryStats?.()?.pixelBytes ?? 0) : 0;
        // Reserve one third of P-1 for worker surfaces, tables and bands.
        // GPU bytes are a separate estimate, including texture mip levels.
        const grid = fieldBytes * (pressure === 'critical' ? 1 : 2);
        const scene = sceneUsage?.();
        const remaining = Math.max(0, Math.floor((limit * 2) / 3) - pixels - grid - climateBytes - vegetationBytes - (scene?.cpu || 0));
        const cpuBytes = Math.min(tier.cpu * MIB, remaining);
        const gpuBytes = Math.max(0, tier.gpu * MIB - climateBytes - (scene?.gpu || 0));
        // Allow half as many ancestors as visible leaves. Even during a large
        // export keep a minimal visible set while unpinned records are evicted.
        const maxTiles = Math.max(24, Math.min(tier.tiles, Math.floor(cpuBytes / (384 * 1024 * 1.5))));
        previous = { maxTiles, maxLevel: MAX_LEVEL, concurrency: tier.jobs, cpuBytes, gpuBytes, pressure };
        return previous;
    };
}

export function createGlobeCache(viewSignature, fieldBytes = 0, climateBytes = 0, coverBytes = 0, vegetationBytes = 0, sceneUsage = null) {
    const map = hostMap();
    const generation = map?.gen;
    const signature =
        typeof viewSignature === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(viewSignature) ? viewSignature : '';
    const budget = memoryBudget(map, fieldBytes, climateBytes + coverBytes, vegetationBytes, sceneUsage);
    const entries = new Map();
    let cpuBytes = 0,
        gpuBytes = 0,
        epoch = 0,
        diskHits = 0,
        evictions = 0;

    function activeStore() {
        if (!map || map !== hostMap() || generation !== map.gen) return null;
        const studio = window.parent.Studio;
        return studio?.isOpen || studio?.terrainPreview ? null : map.tileStore;
    }

    async function read(tile) {
        const before = epoch;
        try {
            const store = activeStore();
            const key = tileKey(store, signature, tile);
            if (!key || !store.has(key)) return null;
            const pixels = await store.read(key);
            if (before !== epoch || store !== activeStore() || !store.has(key) || !isPixels(pixels)) return null;
            diskHits++;
            // An in-flight map write may still own this array. The terrain
            // worker is free to transfer the returned buffer without detaching it.
            return new Uint8Array(pixels);
        } catch {
            return null;
        }
    }

    function write(tile, pixels) {
        if (!isPixels(pixels) || budget().pressure === 'critical') return;
        try {
            const store = activeStore();
            const key = tileKey(store, signature, tile);
            if (key && !store.has(key)) store.write(key, new Uint8ClampedArray(pixels));
        } catch {
            // A closed store or offline drive must not interrupt rendering.
        }
    }

    function remove(key, entry, release = true) {
        entries.delete(key);
        cpuBytes -= entry.cpu;
        gpuBytes -= entry.gpu;
        if (release) entry.dispose?.(entry.value);
    }

    function set(key, value, cpu, gpu, dispose) {
        if (!Number.isSafeInteger(cpu) || !Number.isSafeInteger(gpu) || cpu < 0 || gpu < 0) {
            throw new RangeError('无效的球体分块缓存字节数');
        }
        const old = entries.get(key);
        if (old) {
            if (old.value === value) dispose ??= old.dispose;
            remove(key, old, old.value !== value);
        }
        entries.set(key, { value, cpu, gpu, dispose });
        cpuBytes += cpu;
        gpuBytes += gpu;
    }

    function get(key) {
        const entry = entries.get(key);
        if (!entry) return undefined;
        entries.delete(key);
        entries.set(key, entry);
        return entry.value;
    }

    // Call after assembling the frame's complete pin set, including any
    // parents still used for geometry morphing or material cross-fades.
    function prune(pinnedKeys) {
        const limits = budget();
        for (const [key, entry] of entries) {
            if (cpuBytes <= limits.cpuBytes && gpuBytes <= limits.gpuBytes) break;
            if (pinnedKeys?.has(key)) continue;
            remove(key, entry);
            evictions++;
        }
    }

    function clear() {
        epoch++;
        for (const [key, entry] of entries) remove(key, entry);
    }

    function stats() {
        return { entries: entries.size, cpuBytes, gpuBytes, climateBytes, diskHits, evictions, budget: budget() };
    }

    return { read, write, budget, get, set, prune, clear, stats };
}
