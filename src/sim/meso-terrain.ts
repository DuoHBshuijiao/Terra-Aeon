/* L2 中尺度分水岭侵蚀内核（FastScape 河流水力下切）+ 世界对齐分块 LRU 缓存。
 * 优先调用 Rust WASM meso_* 内核，缺失导出或运行时 trap 时自动降级到等价 JS 实现。 */
(function (G: { MesoTerrain?: unknown; console?: Console }) {
    'use strict';

    const CHUNK_CELLS = 16;
    const HALO_CELLS = 4;
    const SUB = 16;
    const CORE_SIZE = CHUNK_CELLS * SUB; // 256
    const HALO_SUB = HALO_CELLS * SUB; // 64
    const PAD_SIZE = (CHUNK_CELLS + HALO_CELLS * 2) * SUB; // 384
    const DELTA_QUANT = 2; // 0.5 m per Int16 step
    const INV_DELTA_QUANT = 0.5;
    const DEFAULT_MAX_CHUNKS = 48;
    const FEATHER_SUB = 2;
    const ORDER_SCALE = 255 / 12;

    const MesoErodeBuffer = {
        Elev: 0,
        Runoff: 1,
        SinkMask: 2,
        OutElev: 3,
        OutOrder: 4
    } as const;

    const DX = [1, 1, 0, -1, -1, -1, 0, 1] as const;
    const DY = [0, 1, 1, 1, 0, -1, -1, -1] as const;
    const DIST = [1, Math.SQRT2, 1, Math.SQRT2, 1, Math.SQRT2, 1, Math.SQRT2] as const;

    interface MesoErodeWasmExports {
        memory: WebAssembly.Memory;
        meso_prepare(w: number, h: number): number;
        meso_buffer(slot: number): number;
        meso_run(
            w: number,
            h: number,
            iterations: number,
            kIncision: number,
            mExp: number,
            nExp: number,
            diffCoeff: number,
            maxDrop: number
        ): void;
    }

    interface MesoErodeOptions {
        iterations?: number;
        kIncision?: number;
        mExp?: number;
        nExp?: number;
        diffCoeff?: number;
        maxDrop?: number;
    }

    interface MesoErodeResult {
        outElev: Float32Array;
        outOrder: Uint8Array;
    }

    interface MesoWorldInput {
        W: number;
        H: number;
        elev: Float32Array;
        seed?: number;
        cellKm?: number;
    }

    interface MesoGeomorphPack {
        strike?: Float32Array | null;
        strikeCos2?: Int8Array | null;
        strikeSin2?: Int8Array | null;
        tectonicActivity?: Float32Array | Uint8Array | null;
        localRunoff?: Float32Array | Uint8Array | null;
        orographicWet?: Float32Array | Int8Array | null;
        aggradation?: Float32Array | Uint8Array | null;
        fans?: Float32Array | { count: number } | null;
    }

    interface MesoValleyKit {
        near?: (gx: number, gy: number) => boolean;
        apply?: (gx: number, gy: number, elevation: number) => number;
    }

    interface MesoCacheOptions extends MesoErodeOptions {
        maxChunks?: number;
        seed?: number;
        baseElevAt?: (gx: number, gy: number) => number;
    }

    interface MesoChunk {
        cx: number;
        cy: number;
        deltaH: Int16Array;
        order: Uint8Array;
    }

    interface MesoCache {
        readonly world: MesoWorldInput;
        readonly geomorphPack: MesoGeomorphPack | null;
        readonly valleyKit: MesoValleyKit | null;
        readonly W: number;
        readonly H: number;
        readonly chunksX: number;
        readonly chunksY: number;
        readonly totalSubX: number;
        readonly totalSubY: number;
        readonly maxChunks: number;
        readonly seed: number;
        readonly erodeOpts: Required<MesoErodeOptions>;
        readonly baseElevAt: ((gx: number, gy: number) => number) | null;
        readonly chunks: Map<number, MesoChunk>;
        // Reusable padded scratch buffers to avoid per-chunk allocation churn
        readonly padBaseElev: Float32Array;
        readonly padInitElev: Float32Array;
        readonly padRunoff: Float32Array;
        readonly padSinkMask: Uint8Array;
        readonly padValleyNear: Uint8Array;
    }

    interface MesoSample {
        deltaH: number;
        order: number;
        gradX: number;
        gradY: number;
    }

    interface MesoTerrainApi {
        readonly CHUNK_CELLS: number;
        readonly HALO_CELLS: number;
        readonly SUB: number;
        readonly CORE_SIZE: number;
        readonly PAD_SIZE: number;
        bindMesoErode(instance: unknown): boolean;
        bindMesoErodeFallback(): void;
        isWasmBound(): boolean;
        runMesoErode(
            elev: Float32Array,
            runoff: Float32Array,
            sinkMask: Uint8Array,
            w: number,
            h: number,
            options?: MesoErodeOptions
        ): MesoErodeResult;
        createCache(
            world: MesoWorldInput,
            geomorphPack?: MesoGeomorphPack | null,
            valleyKit?: MesoValleyKit | null,
            options?: MesoCacheOptions
        ): MesoCache;
        sampleMeso(cache: MesoCache, gx: number, gy: number, out?: MesoSample): MesoSample;
    }

    let wasmKernel: MesoErodeWasmExports | null = null;

    function isRecord(v: unknown): v is Record<string, unknown> {
        return typeof v === 'object' && v !== null;
    }

    function extractExports(instance: unknown): MesoErodeWasmExports | null {
        if (!isRecord(instance)) return null;
        const exp = instance['exports'];
        if (!isRecord(exp)) return null;
        const memory = exp['memory'];
        const meso_prepare = exp['meso_prepare'];
        const meso_buffer = exp['meso_buffer'];
        const meso_run = exp['meso_run'];
        if (
            !(memory instanceof WebAssembly.Memory) ||
            typeof meso_prepare !== 'function' ||
            typeof meso_buffer !== 'function' ||
            typeof meso_run !== 'function'
        ) {
            return null;
        }
        return {
            memory,
            meso_prepare: meso_prepare as (w: number, h: number) => number,
            meso_buffer: meso_buffer as (slot: number) => number,
            meso_run: meso_run as (
                w: number,
                h: number,
                iterations: number,
                kIncision: number,
                mExp: number,
                nExp: number,
                diffCoeff: number,
                maxDrop: number
            ) => void
        };
    }

    function bindMesoErodeFallback(): void {
        wasmKernel = null;
    }

    function bindMesoErode(instance: unknown): boolean {
        const exportsObj = extractExports(instance);
        if (!exportsObj) {
            bindMesoErodeFallback();
            return false;
        }
        wasmKernel = exportsObj;
        return true;
    }

    function isWasmBound(): boolean {
        return wasmKernel !== null;
    }

    function sanitizeF32(v: number): number {
        return Number.isFinite(v) ? Math.fround(v) : 0;
    }

    function resolveErodeOptions(options?: MesoErodeOptions): Required<MesoErodeOptions> {
        return {
            iterations: options && typeof options.iterations === 'number' ? Math.max(0, options.iterations | 0) : 4,
            kIncision: options && typeof options.kIncision === 'number' ? options.kIncision : 0.06,
            mExp: options && typeof options.mExp === 'number' ? options.mExp : 0.45,
            nExp: options && typeof options.nExp === 'number' ? options.nExp : 1.0,
            diffCoeff: options && typeof options.diffCoeff === 'number' ? options.diffCoeff : 0.15,
            maxDrop: options && typeof options.maxDrop === 'number' ? options.maxDrop : 320.0
        };
    }

    // Exact JS mirror of src/terrain-analysis/src/meso_erode.rs
    function runMesoErodeJs(
        elev: Float32Array,
        runoff: Float32Array,
        sinkMask: Uint8Array,
        w: number,
        h: number,
        opts: Required<MesoErodeOptions>
    ): MesoErodeResult {
        const cells = w * h;
        const outElev = new Float32Array(cells);
        const outOrder = new Uint8Array(cells);
        if (w <= 0 || h <= 0 || cells === 0 || elev.length < cells) {
            return { outElev, outOrder };
        }

        const filled = new Float32Array(cells);
        const visited = new Uint8Array(cells);
        const isFixed = new Uint8Array(cells);
        const receiver = new Int32Array(cells).fill(-1);
        const receiverDir = new Uint8Array(cells);
        const stack = new Uint32Array(cells);
        const area = new Float32Array(cells);
        const tmpElev = new Float32Array(cells);

        // Parallel binary min-heap (val asc, tie-break idx asc)
        let heapCap = Math.min(cells, 1 << 18);
        if (heapCap < 64) heapCap = 64;
        let heapIdx = new Uint32Array(heapCap);
        let heapVal = new Float32Array(heapCap);
        let heapLen = 0;

        function ensureHeapCap(needed: number): void {
            if (needed <= heapCap) return;
            const nextCap = Math.max(needed, heapCap * 2);
            const nextIdx = new Uint32Array(nextCap);
            const nextVal = new Float32Array(nextCap);
            nextIdx.set(heapIdx.subarray(0, heapLen));
            nextVal.set(heapVal.subarray(0, heapLen));
            heapIdx = nextIdx;
            heapVal = nextVal;
            heapCap = nextCap;
        }

        function heapPush(idx: number, val: number): void {
            ensureHeapCap(heapLen + 1);
            let i = heapLen++;
            heapIdx[i] = idx;
            heapVal[i] = val;
            while (i > 0) {
                const p = (i - 1) >> 1;
                const pv = heapVal[p] ?? 0;
                const pi = heapIdx[p] ?? 0;
                if (!(val < pv || (val === pv && idx < pi))) {
                    break;
                }
                heapIdx[i] = pi;
                heapVal[i] = pv;
                heapIdx[p] = idx;
                heapVal[p] = val;
                i = p;
            }
        }

        function heapPop(): number {
            const top = heapIdx[0] ?? 0;
            heapLen--;
            if (heapLen > 0) {
                const lastIdx = heapIdx[heapLen] ?? 0;
                const lastVal = heapVal[heapLen] ?? 0;
                heapIdx[0] = lastIdx;
                heapVal[0] = lastVal;
                let i = 0;
                while (true) {
                    const l = (i << 1) + 1;
                    if (l >= heapLen) break;
                    const r = l + 1;
                    let best = l;
                    let bestVal = heapVal[l] ?? 0;
                    let bestIdx = heapIdx[l] ?? 0;
                    if (r < heapLen) {
                        const rv = heapVal[r] ?? 0;
                        const ri = heapIdx[r] ?? 0;
                        if (rv < bestVal || (rv === bestVal && ri < bestIdx)) {
                            best = r;
                            bestVal = rv;
                            bestIdx = ri;
                        }
                    }
                    if (!(bestVal < lastVal || (bestVal === lastVal && bestIdx < lastIdx))) {
                        break;
                    }
                    heapIdx[i] = bestIdx;
                    heapVal[i] = bestVal;
                    heapIdx[best] = lastIdx;
                    heapVal[best] = lastVal;
                    i = best;
                }
            }
            return top;
        }

        // Step 1: Seed Priority-Flood from all SinkMask != 0 cells and outer boundary.
        for (let y = 0; y < h; y++) {
            const row = y * w;
            const borderY = y === 0 || y + 1 === h;
            for (let x = 0; x < w; x++) {
                const i = row + x;
                const e = sanitizeF32(elev[i] ?? 0);
                outElev[i] = e;
                const isSink = borderY || x === 0 || x + 1 === w || (sinkMask[i] ?? 0) !== 0;
                if (isSink) {
                    isFixed[i] = 1;
                    visited[i] = 1;
                    filled[i] = e;
                    receiver[i] = -1;
                    heapPush(i, e);
                }
            }
        }

        let stackLen = 0;
        while (heapLen > 0) {
            const u = heapPop();
            stack[stackLen++] = u;
            const level = filled[u] ?? 0;
            const ux = u % w;
            const uy = (u / w) | 0;

            for (let dir = 0; dir < 8; dir++) {
                const nx = ux + (DX[dir] ?? 0);
                const ny = uy + (DY[dir] ?? 0);
                if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
                const v = ny * w + nx;
                if ((visited[v] ?? 0) !== 0) continue;
                visited[v] = 1;
                const ev = outElev[v] ?? 0;
                const nextLevel = ev > level ? ev : level;
                filled[v] = nextLevel;
                receiver[v] = u;
                receiverDir[v] = dir;
                heapPush(v, nextLevel);
            }
        }

        // Step 2: Accumulate drainage area weighted by runoff (upstream -> downstream).
        for (let i = 0; i < cells; i++) {
            const r = runoff[i] ?? 0;
            area[i] = Number.isFinite(r) && r > 0 ? Math.fround(r) : 0;
        }
        for (let k = stackLen - 1; k >= 0; k--) {
            const i = stack[k] ?? 0;
            const r = receiver[i] ?? -1;
            if (r >= 0) {
                area[r] = (area[r] ?? 0) + (area[i] ?? 0);
            }
        }

        // Step 3: FastScape implicit stream-power incision + 1-pass 3x3 hillslope diffusion.
        const kInc = Number.isFinite(opts.kIncision) && opts.kIncision > 0 ? Math.fround(opts.kIncision) : 0;
        const mExp = Number.isFinite(opts.mExp) ? Math.fround(opts.mExp) : 0.45;
        const nExp = Number.isFinite(opts.nExp) && opts.nExp > 0 ? Math.fround(opts.nExp) : 1.0;
        const diff = Number.isFinite(opts.diffCoeff) && opts.diffCoeff > 0 ? Math.min(0.5, Math.fround(opts.diffCoeff)) : 0;
        const maxDrop = Number.isFinite(opts.maxDrop) && opts.maxDrop > 0 ? Math.fround(opts.maxDrop) : 0;
        const linearN = Math.abs(nExp - 1.0) <= 1e-4;
        const sqrtM = Math.abs(mExp - 0.5) <= 1e-6;
        const coeff = new Float64Array(cells);

        if (kInc > 0 && opts.iterations > 0) {
            for (let s = 0; s < stackLen; s++) {
                const i = stack[s] ?? 0;
                if ((isFixed[i] ?? 0) !== 0 || (receiver[i] ?? -1) < 0) continue;
                const a = area[i] ?? 0;
                if (a <= 0) continue;
                const am = sqrtM ? Math.sqrt(a) : Math.pow(a, mExp);
                const dx = DIST[receiverDir[i] ?? 0] ?? 1;
                coeff[i] = linearN ? (kInc * am) / dx : (kInc * am) / Math.pow(dx, nExp);
            }
        }

        for (let iter = 0; iter < opts.iterations; iter++) {
            if (kInc > 0) {
                for (let s = 0; s < stackLen; s++) {
                    const i = stack[s] ?? 0;
                    if ((isFixed[i] ?? 0) !== 0) continue;
                    const r = receiver[i] ?? -1;
                    if (r < 0) continue;
                    const hOld = outElev[i] ?? 0;
                    const hR = outElev[r] ?? 0;
                    if (hOld <= hR) continue;
                    const c = coeff[i] ?? 0;
                    if (c <= 0) continue;
                    let hNew: number;
                    if (linearN) {
                        hNew = (hOld + c * hR) / (1 + c);
                    } else {
                        let hCur = hOld;
                        for (let it = 0; it < 3; it++) {
                            const dh = Math.max(hCur - hR, 1e-6);
                            const p = c * Math.pow(dh, nExp - 1);
                            const f = hCur - hOld + p * dh;
                            const df = 1 + nExp * p;
                            const next = hCur - f / df;
                            hCur = next < hR ? hR : next > hOld ? hOld : next;
                        }
                        hNew = hCur;
                    }
                    if (maxDrop > 0) {
                        const minH = sanitizeF32(elev[i] ?? 0) - maxDrop;
                        if (hNew < minH) hNew = minH;
                    }
                    outElev[i] = hNew;
                }
            }

            if (diff > 0 && w >= 3 && h >= 3) {
                tmpElev.set(outElev);
                for (let y = 1; y < h - 1; y++) {
                    const row = y * w;
                    for (let x = 1; x < w - 1; x++) {
                        const i = row + x;
                        if ((isFixed[i] ?? 0) !== 0) continue;
                        const sum =
                            (outElev[i - w - 1] ?? 0) +
                            (outElev[i - w] ?? 0) +
                            (outElev[i - w + 1] ?? 0) +
                            (outElev[i - 1] ?? 0) +
                            (outElev[i] ?? 0) +
                            (outElev[i + 1] ?? 0) +
                            (outElev[i + w - 1] ?? 0) +
                            (outElev[i + w] ?? 0) +
                            (outElev[i + w + 1] ?? 0);
                        const avg = sum * (1 / 9);
                        const h0 = outElev[i] ?? 0;
                        let hNext = h0 + diff * (avg - h0);
                        if (maxDrop > 0) {
                            const minH = sanitizeF32(elev[i] ?? 0) - maxDrop;
                            if (hNext < minH) hNext = minH;
                        }
                        tmpElev[i] = hNext;
                    }
                }
                outElev.set(tmpElev);
            }
        }

        // Step 4: Quantize log1p(area) to 0..255.
        for (let i = 0; i < cells; i++) {
            const a = Math.max(0, area[i] ?? 0);
            const q = Math.floor(Math.log1p(a) * ORDER_SCALE + 0.5);
            outOrder[i] = q < 0 ? 0 : q > 255 ? 255 : q;
        }

        return { outElev, outOrder };
    }

    function runMesoErode(
        elev: Float32Array,
        runoff: Float32Array,
        sinkMask: Uint8Array,
        w: number,
        h: number,
        options?: MesoErodeOptions
    ): MesoErodeResult {
        const opts = resolveErodeOptions(options);
        const cells = w * h;
        if (w <= 0 || h <= 0 || cells <= 0 || elev.length < cells) {
            return { outElev: new Float32Array(Math.max(0, cells)), outOrder: new Uint8Array(Math.max(0, cells)) };
        }

        const wasm = wasmKernel;
        if (wasm !== null) {
            try {
                const ok = wasm.meso_prepare(w, h);
                if (ok) {
                    // Re-read memory.buffer after meso_prepare in case WASM memory grew.
                    const inBuf = wasm.memory.buffer;
                    const pElev = wasm.meso_buffer(MesoErodeBuffer.Elev);
                    const pRunoff = wasm.meso_buffer(MesoErodeBuffer.Runoff);
                    const pSink = wasm.meso_buffer(MesoErodeBuffer.SinkMask);
                    new Float32Array(inBuf, pElev, cells).set(elev.subarray(0, cells));
                    new Float32Array(inBuf, pRunoff, cells).set(runoff.subarray(0, cells));
                    new Uint8Array(inBuf, pSink, cells).set(sinkMask.subarray(0, cells));

                    wasm.meso_run(
                        w,
                        h,
                        opts.iterations,
                        opts.kIncision,
                        opts.mExp,
                        opts.nExp,
                        opts.diffCoeff,
                        opts.maxDrop
                    );

                    // Re-read memory.buffer after meso_run in case WASM memory grew.
                    const outBuf = wasm.memory.buffer;
                    const pOutElev = wasm.meso_buffer(MesoErodeBuffer.OutElev);
                    const pOutOrder = wasm.meso_buffer(MesoErodeBuffer.OutOrder);
                    const outElev = new Float32Array(cells);
                    const outOrder = new Uint8Array(cells);
                    outElev.set(new Float32Array(outBuf, pOutElev, cells));
                    outOrder.set(new Uint8Array(outBuf, pOutOrder, cells));
                    return { outElev, outOrder };
                }
            } catch {
                // Unbind poisoned WASM instance on trap and transparently retry via JS fallback.
                bindMesoErodeFallback();
            }
        }

        return runMesoErodeJs(elev, runoff, sinkMask, w, h, opts);
    }

    // ---- World-aligned Meso-Chunk LRU Cache ----

    function wrapCoord(v: number, period: number): number {
        const r = v % period;
        return r < 0 ? r + period : r;
    }

    function clampY(y: number, h: number): number {
        return y < 0 ? 0 : y > h - 1e-6 ? h - 1e-6 : y;
    }

    function sampleGridBilinear(field: ArrayLike<number>, W: number, H: number, gx: number, gy: number): number {
        const x = wrapCoord(gx - 0.5, W);
        const y = Math.max(0, Math.min(H - 1, gy - 0.5));
        const x0 = Math.floor(x);
        const y0 = Math.floor(y);
        const x1 = x0 + 1 >= W ? 0 : x0 + 1;
        const y1 = y0 + 1 >= H ? H - 1 : y0 + 1;
        const fx = x - x0;
        const fy = y - y0;
        const r0 = y0 * W;
        const r1 = y1 * W;
        const v00 = field[r0 + x0] ?? 0;
        const v10 = field[r0 + x1] ?? 0;
        const v01 = field[r1 + x0] ?? 0;
        const v11 = field[r1 + x1] ?? 0;
        const top = v00 + (v10 - v00) * fx;
        const bot = v01 + (v11 - v01) * fx;
        return top + (bot - top) * fy;
    }

    function hash2i(ix: number, iy: number, seed: number): number {
        let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(seed, 1442695041);
        h = Math.imul(h ^ (h >>> 13), 1274126177);
        return ((h ^ (h >>> 16)) >>> 0) * (1 / 4294967296);
    }

    // Smooth value noise periodic in X with period = W (exact longitude wrap).
    function periodicNoise2(gx: number, gy: number, freq: number, W: number, seed: number): number {
        const periodX = Math.max(1, W * freq);
        const sx = wrapCoord(gx * freq, periodX);
        const sy = gy * freq;
        const ix0 = Math.floor(sx);
        const iy0 = Math.floor(sy);
        const ix1 = ix0 + 1 >= periodX ? 0 : ix0 + 1;
        const iy1 = iy0 + 1;
        const fx = sx - ix0;
        const fy = sy - iy0;
        const ux = fx * fx * (3 - 2 * fx);
        const uy = fy * fy * (3 - 2 * fy);
        const n00 = hash2i(ix0, iy0, seed);
        const n10 = hash2i(ix1, iy0, seed);
        const n01 = hash2i(ix0, iy1, seed);
        const n11 = hash2i(ix1, iy1, seed);
        const top = n00 + (n10 - n00) * ux;
        const bot = n01 + (n11 - n01) * ux;
        return (top + (bot - top) * uy) * 2 - 1;
    }

    function createCache(
        world: MesoWorldInput,
        geomorphPack?: MesoGeomorphPack | null,
        valleyKit?: MesoValleyKit | null,
        options?: MesoCacheOptions
    ): MesoCache {
        const W = Math.max(1, world.W | 0);
        const H = Math.max(1, world.H | 0);
        const chunksX = Math.max(1, Math.ceil(W / CHUNK_CELLS));
        const chunksY = Math.max(1, Math.ceil(H / CHUNK_CELLS));
        const maxChunks =
            options && typeof options.maxChunks === 'number'
                ? Math.max(4, options.maxChunks | 0)
                : DEFAULT_MAX_CHUNKS;
        const seed =
            options && typeof options.seed === 'number'
                ? options.seed | 0
                : typeof world.seed === 'number'
                  ? world.seed | 0
                  : 1337;
        const padCells = PAD_SIZE * PAD_SIZE;
        const padWorldSpan = CHUNK_CELLS + HALO_CELLS * 2;

        return {
            world,
            geomorphPack: geomorphPack ?? null,
            valleyKit: valleyKit ?? null,
            W,
            H,
            chunksX,
            chunksY,
            totalSubX: W * SUB,
            totalSubY: H * SUB,
            maxChunks,
            seed,
            erodeOpts: resolveErodeOptions(options),
            baseElevAt: options && typeof options.baseElevAt === 'function' ? options.baseElevAt : null,
            chunks: new Map<number, MesoChunk>(),
            padBaseElev: new Float32Array(padCells),
            padInitElev: new Float32Array(padCells),
            padRunoff: new Float32Array(padCells),
            padSinkMask: new Uint8Array(padCells),
            padValleyNear: new Uint8Array(padWorldSpan * padWorldSpan)
        };
    }

    function buildChunk(cache: MesoCache, cx: number, cy: number): MesoChunk {
        const { W, H, world, geomorphPack, valleyKit, seed, baseElevAt } = cache;
        const { padBaseElev, padInitElev, padRunoff, padSinkMask, padValleyNear } = cache;
        const x0 = cx * CHUNK_CELLS;
        const y0 = cy * CHUNK_CELLS;
        const padWorldSpan = CHUNK_CELLS + HALO_CELLS * 2;

        const hasValley =
            valleyKit !== null && typeof valleyKit.near === 'function' && typeof valleyKit.apply === 'function';
        if (hasValley && valleyKit.near) {
            for (let wy = 0; wy < padWorldSpan; wy++) {
                const gyCell = clampY(y0 - HALO_CELLS + wy + 0.5, H);
                const row = wy * padWorldSpan;
                for (let wx = 0; wx < padWorldSpan; wx++) {
                    const gxCell = wrapCoord(x0 - HALO_CELLS + wx + 0.5, W);
                    padValleyNear[row + wx] = valleyKit.near(gxCell, gyCell) ? 1 : 0;
                }
            }
        } else {
            padValleyNear.fill(0);
        }

        const strikeField = geomorphPack?.strike ?? null;
        const strikeCos2Field = geomorphPack?.strikeCos2 ?? null;
        const strikeSin2Field = geomorphPack?.strikeSin2 ?? null;
        const tectField = geomorphPack?.tectonicActivity ?? null;
        const tectScale = tectField instanceof Uint8Array ? 1 / 255 : 1;
        const runoffField = geomorphPack?.localRunoff ?? null;
        const runoffScale = runoffField instanceof Uint8Array ? 1 / 255 : 1;
        const oroField = geomorphPack?.orographicWet ?? null;
        const oroScale = oroField instanceof Int8Array ? 1 / 127 : 1;
        const aggrField = geomorphPack?.aggradation ?? null;
        const aggrScale = aggrField instanceof Uint8Array ? 1 / 255 : 1;
        const fanField = geomorphPack?.fans instanceof Float32Array ? geomorphPack.fans : null;

        for (let sy = 0; sy < PAD_SIZE; sy++) {
            const wy = (sy / SUB) | 0;
            const gy = clampY(y0 - HALO_CELLS + (sy + 0.5) / SUB, H);
            const row = sy * PAD_SIZE;
            const borderY = sy === 0 || sy + 1 === PAD_SIZE;
            const nearRow = wy * padWorldSpan;

            for (let sx = 0; sx < PAD_SIZE; sx++) {
                const i = row + sx;
                const wx = (sx / SUB) | 0;
                const gx = wrapCoord(x0 - HALO_CELLS + (sx + 0.5) / SUB, W);

                const rawBase = baseElevAt ? baseElevAt(gx, gy) : sampleGridBilinear(world.elev, W, H, gx, gy);
                let baseE = Number.isFinite(rawBase) ? rawBase : 0;
                let sink = borderY || sx === 0 || sx + 1 === PAD_SIZE || baseE <= 0 ? 1 : 0;

                if (hasValley && valleyKit.apply && (padValleyNear[nearRow + wx] ?? 0) !== 0 && baseE > 0) {
                    const ve = valleyKit.apply(gx, gy, baseE);
                    if (Number.isFinite(ve) && ve < baseE - 0.5) {
                        if (baseE - ve > 2.0 || ve <= 0) {
                            sink = 1;
                        }
                        baseE = ve;
                    }
                }

                padBaseElev[i] = baseE;
                padSinkMask[i] = sink;

                if (sink !== 0 || baseE <= 0) {
                    padInitElev[i] = baseE;
                    padRunoff[i] = 0;
                    continue;
                }

                const tect = tectField ? Math.max(0, Math.min(1, sampleGridBilinear(tectField, W, H, gx, gy) * tectScale)) : 0.5;
                const locRun = runoffField ? Math.max(0, sampleGridBilinear(runoffField, W, H, gx, gy) * runoffScale) : 1.0;
                const oroRaw = oroField ? sampleGridBilinear(oroField, W, H, gx, gy) * oroScale : 0.0;
                const oro = Math.max(-0.5, Math.min(2, oroRaw));
                const aggr = aggrField ? Math.max(0, Math.min(1, sampleGridBilinear(aggrField, W, H, gx, gy) * aggrScale)) : 0.0;
                const fan = fanField ? Math.max(0, Math.min(1, sampleGridBilinear(fanField, W, H, gx, gy))) : 0.0;

                // Deterministic periodic micro-seed to break grid symmetry and seed realistic dendritic/trellis valleys.
                let n1: number;
                let n2: number;
                if (strikeField || (strikeCos2Field && strikeSin2Field)) {
                    let cs = 0;
                    let sn = 0;
                    if (strikeField) {
                        const theta = sampleGridBilinear(strikeField, W, H, gx, gy);
                        cs = Math.cos(theta) * 0.12;
                        sn = Math.sin(theta) * 0.12;
                    } else {
                        const c2 = sampleGridBilinear(strikeCos2Field!, W, H, gx, gy) * (1 / 127);
                        const s2 = sampleGridBilinear(strikeSin2Field!, W, H, gx, gy) * (1 / 127);
                        const conf = Math.min(1, Math.hypot(c2, s2));
                        if (conf > 1e-3) {
                            const theta = 0.5 * Math.atan2(s2, c2);
                            cs = Math.cos(theta) * 0.12 * conf;
                            sn = Math.sin(theta) * 0.12 * conf;
                        }
                    }
                    n1 =
                        0.55 * periodicNoise2(gx + cs, gy + sn, 2, W, seed ^ 0x51f15e) +
                        0.45 * periodicNoise2(gx - cs, gy - sn, 2, W, seed ^ 0x51f15e);
                    n2 = periodicNoise2(gx, gy, 5, W, seed ^ 0x2c1b3c);
                } else {
                    n1 = periodicNoise2(gx, gy, 2, W, seed ^ 0x51f15e);
                    n2 = periodicNoise2(gx, gy, 5, W, seed ^ 0x2c1b3c);
                }

                const landFade = baseE < 80 ? baseE * (1 / 80) : 1;
                const reliefAmp = (6 + 16 * tect) * Math.max(0.2, 1 - 0.6 * aggr - 0.5 * fan) * landFade;
                const perturb = (n1 * 0.65 + n2 * 0.35) * reliefAmp;

                padInitElev[i] = Math.max(0.1, baseE + perturb);
                const effRunoff =
                    locRun * (1 + 0.5 * oro) * (1 + 0.35 * tect) * Math.max(0.15, 1 - 0.55 * aggr - 0.45 * fan);
                padRunoff[i] = effRunoff < 0.05 ? 0.05 : effRunoff > 4.0 ? 4.0 : effRunoff;
            }
        }

        const { outElev, outOrder } = runMesoErode(
            padInitElev,
            padRunoff,
            padSinkMask,
            PAD_SIZE,
            PAD_SIZE,
            cache.erodeOpts
        );

        const coreCells = CORE_SIZE * CORE_SIZE;
        const deltaH = new Int16Array(coreCells);
        const order = new Uint8Array(coreCells);

        for (let cySub = 0; cySub < CORE_SIZE; cySub++) {
            const padRow = (cySub + HALO_SUB) * PAD_SIZE + HALO_SUB;
            const coreRow = cySub * CORE_SIZE;
            for (let cxSub = 0; cxSub < CORE_SIZE; cxSub++) {
                const pi = padRow + cxSub;
                const ci = coreRow + cxSub;
                const baseE = padBaseElev[pi] ?? 0;
                if (baseE <= 0) {
                    deltaH[ci] = 0;
                } else {
                    const dh = (outElev[pi] ?? baseE) - baseE;
                    const q = Math.round(dh * DELTA_QUANT);
                    deltaH[ci] = q < -32767 ? -32767 : q > 32767 ? 32767 : q;
                }
                order[ci] = outOrder[pi] ?? 0;
            }
        }

        return { cx, cy, deltaH, order };
    }

    function getChunk(cache: MesoCache, cx: number, cy: number): MesoChunk {
        const key = cy * cache.chunksX + cx;
        const existing = cache.chunks.get(key);
        if (existing) {
            // Refresh LRU order
            cache.chunks.delete(key);
            cache.chunks.set(key, existing);
            return existing;
        }
        const created = buildChunk(cache, cx, cy);
        cache.chunks.set(key, created);
        while (cache.chunks.size > cache.maxChunks) {
            const oldestKey = cache.chunks.keys().next().value;
            if (oldestKey === undefined) break;
            cache.chunks.delete(oldestKey);
        }
        return created;
    }

    function readRawSubcell(cache: MesoCache, ix: number, iy: number, pair: [number, number]): void {
        const cx = (ix / CORE_SIZE) | 0;
        const cy = (iy / CORE_SIZE) | 0;
        const lx = ix - cx * CORE_SIZE;
        const ly = iy - cy * CORE_SIZE;
        const chunk = getChunk(cache, cx, cy);
        const idx = ly * CORE_SIZE + lx;
        pair[0] = (chunk.deltaH[idx] ?? 0) * INV_DELTA_QUANT;
        pair[1] = chunk.order[idx] ?? 0;
    }

    const tmpPair: [number, number] = [0, 0];
    const tmpNb: [number, number] = [0, 0];

    function smoothEdgeWeight(distSub: number): number {
        const t = 1 - distSub / FEATHER_SUB;
        if (t <= 0) return 0;
        return 0.5 * t * t * (3 - 2 * t);
    }

    // Sample a single global subcell with 2-subcell smooth feathering across chunk boundaries & longitude wrap.
    function sampleSubcellFeathered(cache: MesoCache, ixRaw: number, iyRaw: number, outPair: [number, number]): void {
        const totalSubX = cache.totalSubX;
        const totalSubY = cache.totalSubY;
        const ix = ((ixRaw % totalSubX) + totalSubX) % totalSubX;
        const iy = iyRaw < 0 ? 0 : iyRaw >= totalSubY ? totalSubY - 1 : iyRaw;

        const cx = (ix / CORE_SIZE) | 0;
        const cy = (iy / CORE_SIZE) | 0;
        const lx = ix - cx * CORE_SIZE;
        const ly = iy - cy * CORE_SIZE;

        readRawSubcell(cache, ix, iy, tmpPair);
        let d = tmpPair[0];
        let o = tmpPair[1];

        const chunkSubW = cx === cache.chunksX - 1 ? totalSubX - cx * CORE_SIZE : CORE_SIZE;
        const chunkSubH = cy === cache.chunksY - 1 ? totalSubY - cy * CORE_SIZE : CORE_SIZE;

        // X-edge 2-subcell feathering (wraps across longitude seam)
        if (cache.chunksX > 1) {
            if (lx < FEATHER_SUB) {
                const w = smoothEdgeWeight(lx + 0.5);
                const nx = (ix - lx - 1 + totalSubX) % totalSubX;
                readRawSubcell(cache, nx, iy, tmpNb);
                d = d * (1 - w) + tmpNb[0] * w;
                o = o * (1 - w) + tmpNb[1] * w;
            } else if (lx >= chunkSubW - FEATHER_SUB) {
                const w = smoothEdgeWeight(chunkSubW - 1 - lx + 0.5);
                const nx = (ix - lx + chunkSubW) % totalSubX;
                readRawSubcell(cache, nx, iy, tmpNb);
                d = d * (1 - w) + tmpNb[0] * w;
                o = o * (1 - w) + tmpNb[1] * w;
            }
        }

        // Y-edge 2-subcell feathering (clamped at poles)
        if (cache.chunksY > 1) {
            if (ly < FEATHER_SUB && cy > 0) {
                const w = smoothEdgeWeight(ly + 0.5);
                const ny = iy - ly - 1;
                readRawSubcell(cache, ix, ny, tmpNb);
                d = d * (1 - w) + tmpNb[0] * w;
                o = o * (1 - w) + tmpNb[1] * w;
            } else if (ly >= chunkSubH - FEATHER_SUB && cy + 1 < cache.chunksY) {
                const w = smoothEdgeWeight(chunkSubH - 1 - ly + 0.5);
                const ny = iy - ly + chunkSubH;
                readRawSubcell(cache, ix, ny, tmpNb);
                d = d * (1 - w) + tmpNb[0] * w;
                o = o * (1 - w) + tmpNb[1] * w;
            }
        }

        outPair[0] = d;
        outPair[1] = o;
    }

    const c00: [number, number] = [0, 0];
    const c10: [number, number] = [0, 0];
    const c01: [number, number] = [0, 0];
    const c11: [number, number] = [0, 0];

    function sampleMeso(cache: MesoCache, gx: number, gy: number, out?: MesoSample): MesoSample {
        const res: MesoSample = out ?? { deltaH: 0, order: 0, gradX: 0, gradY: 0 };
        const wx = wrapCoord(gx, cache.W);
        const wy = clampY(gy, cache.H);

        const sx = wx * SUB - 0.5;
        const sy = wy * SUB - 0.5;
        const ix0 = Math.floor(sx);
        const iy0 = Math.floor(sy);
        const fx = sx - ix0;
        const fy = sy - iy0;

        sampleSubcellFeathered(cache, ix0, iy0, c00);
        sampleSubcellFeathered(cache, ix0 + 1, iy0, c10);
        sampleSubcellFeathered(cache, ix0, iy0 + 1, c01);
        sampleSubcellFeathered(cache, ix0 + 1, iy0 + 1, c11);

        const h00 = c00[0];
        const h10 = c10[0];
        const h01 = c01[0];
        const h11 = c11[0];

        const topH = h00 + (h10 - h00) * fx;
        const botH = h01 + (h11 - h01) * fx;
        res.deltaH = topH + (botH - topH) * fy;

        const topO = c00[1] + (c10[1] - c00[1]) * fx;
        const botO = c01[1] + (c11[1] - c01[1]) * fx;
        res.order = topO + (botO - topO) * fy;

        const dhDsx = (h10 - h00) * (1 - fy) + (h11 - h01) * fy;
        const dhDsy = (h01 - h00) * (1 - fx) + (h11 - h10) * fx;
        res.gradX = dhDsx * SUB;
        res.gradY = dhDsy * SUB;
        return res;
    }

    const api: MesoTerrainApi = {
        CHUNK_CELLS,
        HALO_CELLS,
        SUB,
        CORE_SIZE,
        PAD_SIZE,
        bindMesoErode,
        bindMesoErodeFallback,
        isWasmBound,
        runMesoErode,
        createCache,
        sampleMeso
    };
    G.MesoTerrain = api;
})(typeof self !== 'undefined' ? self : window);
