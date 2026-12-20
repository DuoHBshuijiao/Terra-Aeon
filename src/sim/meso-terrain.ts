/* L2 中尺度分水岭侵蚀内核（FastScape 河流水力下切）+ 世界对齐分块 LRU 缓存。
 * 优先调用 Rust WASM meso_* 内核，缺失导出或运行时 trap 时自动降级到等价 JS 实现。 */
(function (G: { WorldSnapshot?: { markMeso?(owner: object): void }; MesoTerrain?: unknown; console?: Console }) {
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
        OutOrder: 4,
        RowCos: 5,
        Receiver: 6
    } as const;

    const DX = [1, 1, 0, -1, -1, -1, 0, 1] as const;
    const DY = [0, 1, 1, 1, 0, -1, -1, -1] as const;
    function distance(dir: number, cos: number): number {
        return DX[dir] === 0 ? 1 : DY[dir] === 0 ? cos : Math.sqrt(1 + cos * cos);
    }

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
        rowCos?: Float32Array | null;
    }

    interface MesoErodeResult {
        outElev: Float32Array;
        outOrder: Uint8Array;
        receiver: Int32Array;
    }

    interface RiverBlock {
        // Per link: global start/end node, rank, depth (cm), radius and five xy pairs (1/256 subcell).
        lines: Int32Array;
        // Local index, signed half metres relative to the cubic base, erosion order.
        ground: Int32Array;
    }
    interface RiverLayer {
        version: 1;
        base: 'r21-cubic';
        grid: number;
        width: number;
        height: number;
        cellKm: number;
        units: 'subcell/256,cm,0.5m';
        blocks: Record<number, RiverBlock>;
    }
    interface MesoWorldInput {
        owner?: { meso?: RiverLayer };
        meso?: RiverLayer;
        W: number;
        H: number;
        elev: Float32Array;
        seed?: number;
        cellKm?: number;
        qth?: number;
        erodibility?: Float32Array;
        lake?: Uint8Array;
        lakeLv?: Float32Array;
        down?: Int32Array;
        q?: Float32Array;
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
        bed?: (gx: number, gy: number, offset?: number[]) => boolean;
        near?: (gx: number, gy: number) => boolean;
        apply?: (gx: number, gy: number, elevation: number) => number;
    }

    interface MesoCacheOptions extends MesoErodeOptions {
        maxChunks?: number;
        seed?: number;
        baseElevAt?: (gx: number, gy: number) => number;
    }

    const STORED_STRIDE = 15;
    const STRIDE = 5 + 2 * 17;
    interface MesoChunk {
        lines: Float32Array;
        bins: Map<number, number[]>;
        cx: number;
        cy: number;
        deltaH: Int16Array;
        order: Uint8Array;
        step: Int16Array;
        channel: Uint8Array;
    }

    interface MesoCache {
        readonly layer: RiverLayer;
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
        recent?: MesoChunk;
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
        extractChannels: typeof extractChannels;
        streamMask: typeof streamMask;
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
            rowCos: options?.rowCos ?? null,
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
        const receiver = new Int32Array(cells).fill(-1);
        if (w <= 0 || h <= 0 || cells === 0 || elev.length < cells) {
            return { outElev, outOrder, receiver };
        }

        const filled = new Float32Array(cells);
        const visited = new Uint8Array(cells);
        const isFixed = new Uint8Array(cells);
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

        const cos = Float32Array.from({ length: h }, (_, y) =>
            Math.max(0.15, Math.min(1, sanitizeF32(opts.rowCos?.[y] ?? 1)))
        );
        for (let i = 0; i < cells; i++) {
            if (isFixed[i]) continue;
            let best = 0;
            for (let d = 0; d < 8; d++) {
                const j = i + DY[d] * w + DX[d];
                const drop = filled[i] - filled[j];
                if (drop <= 0) continue;
                const slope = drop / distance(d, cos[Math.floor(i / w)]);
                if (slope > best) {
                    best = slope;
                    receiver[i] = j;
                    receiverDir[i] = d;
                }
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
        const diff =
            Number.isFinite(opts.diffCoeff) && opts.diffCoeff > 0 ? Math.min(0.5, Math.fround(opts.diffCoeff)) : 0;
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
                const dx = distance(receiverDir[i], cos[Math.floor(i / w)]);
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
                        const extra = 1 / (cos[y] * cos[y]) - 1;
                        const avg = (sum + extra * (outElev[i - 1] + outElev[i + 1])) / (9 + 2 * extra);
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

        return { outElev, outOrder, receiver };
    }

    // One shared driver for WASM and JS. Rebuild the flood tree and stream power
    // between incision passes, then route once more on the final diffused surface.
    function runMesoErode(
        elev: Float32Array,
        runoff: Float32Array,
        sinkMask: Uint8Array,
        w: number,
        h: number,
        options?: MesoErodeOptions,
        settle?: (z: Float32Array) => void
    ): MesoErodeResult {
        const opts = resolveErodeOptions(options);
        let z = elev;
        for (let i = 0; i < opts.iterations; i++) {
            z = erodePass(z, runoff, sinkMask, w, h, { ...opts, iterations: 1 }).outElev;
            if (opts.maxDrop > 0)
                for (let p = 0; p < z.length; p++) z[p] = Math.max(z[p], sanitizeF32(elev[p]) - opts.maxDrop);
        }
        if (opts.iterations) settle?.(z);
        return erodePass(z, runoff, sinkMask, w, h, { ...opts, iterations: 0 });
    }

    function erodePass(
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
            return {
                outElev: new Float32Array(Math.max(0, cells)),
                outOrder: new Uint8Array(Math.max(0, cells)),
                receiver: new Int32Array(Math.max(0, cells)).fill(-1)
            };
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
                    const pCos = wasm.meso_buffer(MesoErodeBuffer.RowCos);
                    const pReceiver = wasm.meso_buffer(MesoErodeBuffer.Receiver);
                    if (!pCos || !pReceiver || !pElev || !pRunoff || !pSink) {
                        bindMesoErodeFallback();
                        return runMesoErodeJs(elev, runoff, sinkMask, w, h, opts);
                    }
                    if (opts.rowCos) new Float32Array(inBuf, pCos, h).set(opts.rowCos.subarray(0, h));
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
                    const receiver = new Int32Array(outBuf, pReceiver, cells).slice();
                    const outElev = new Float32Array(cells);
                    const outOrder = new Uint8Array(cells);
                    outElev.set(new Float32Array(outBuf, pOutElev, cells));
                    outOrder.set(new Uint8Array(outBuf, pOutOrder, cells));
                    return { outElev, outOrder, receiver };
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
        const periodX = Math.max(1, Math.round(W * freq));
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

    // Limit the cubic reconstruction to the range of the two bracketing samples.
    function catmullRom(a: number, b: number, c: number, d: number, t: number): number {
        return b + t * 0.5 * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
    }

    function cubic(a: number, b: number, c: number, d: number, t: number): number {
        const z = catmullRom(a, b, c, d, t);
        return Math.max(Math.min(b, c), Math.min(Math.max(b, c), z));
    }

    function baseCubic(world: MesoWorldInput, gx: number, gy: number): number {
        const { W, H, elev } = world;
        const x = Math.floor(gx - 0.5),
            y = Math.floor(gy - 0.5);
        const u = gx - 0.5 - x;
        const a = wrapCoord(x - 1, W),
            b = wrapCoord(x, W),
            c = wrapCoord(x + 1, W),
            d = wrapCoord(x + 2, W);
        function row(j: number): number {
            const i = W * Math.max(0, Math.min(H - 1, j));
            return cubic(elev[i + a], elev[i + b], elev[i + c], elev[i + d], u);
        }
        return cubic(row(y - 1), row(y), row(y + 1), row(y + 2), gy - 0.5 - y);
    }

    // Intersect Hydro's centre-to-centre edges with the padded domain. Discharge
    // in m³/s is converted to equivalent subcells at 300 mm/yr reference runoff.
    function boundaryFlow(cache: MesoCache, left: number, top: number, discharge: Float32Array): void {
        const { world, W, H, padInitElev, padRunoff, padSinkMask } = cache;
        const { down, q } = world;
        if (!down || !q) return;
        const span = PAD_SIZE / SUB;
        const area = ((world.cellKm || 36) / SUB) ** 2;
        for (let y = -1; y <= span; y++) {
            if (top + y < 0 || top + y >= H) continue;
            for (let x = -1; x <= span; x++) {
                if (x > 0 && x < span - 1 && y > 0 && y < span - 1) continue;
                const col = wrapCoord(left + x, W),
                    i = (top + y) * W + col,
                    j = down[i];
                if (j < 0 || !(q[i] > 0)) continue;
                const dx = wrapCoord((j % W) - col + W / 2, W) - W / 2,
                    dy = Math.floor(j / W) - top - y;
                if (Math.max(Math.abs(dx), Math.abs(dy)) !== 1) continue;
                const incoming = x < 0 || x >= span || y < 0 || y >= span;
                if (incoming === (x + dx < 0 || x + dx >= span || y + dy < 0 || y + dy >= span)) continue;
                const bx = Math.max(0, Math.min(PAD_SIZE - 1, (x + 0.5 + dx / 2) * SUB));
                const by = Math.max(0, Math.min(PAD_SIZE - 1, (y + 0.5 + dy / 2) * SUB));
                const edge = by * PAD_SIZE + bx;
                const inside = edge + (incoming ? 1 : -1) * (dy * PAD_SIZE + dx);
                if (padSinkMask[inside]) continue;
                if (incoming) {
                    discharge[inside] += q[i];
                    padRunoff[inside] += (q[i] * 105.12) / area;
                    padInitElev[edge] = Math.max(padInitElev[edge], padInitElev[inside] + 1);
                } else {
                    padInitElev[edge] = Math.min(
                        padInitElev[edge],
                        padInitElev[inside] - 1,
                        world.lake?.[j] ? (world.lakeLv?.[j] ?? world.elev[j]) : world.elev[j]
                    );
                }
            }
        }
    }

    // Both chunks resolve a Hydro crossing from the same *pre-incision* strip.
    // Follow the steepest actual downslope link through that face. Never force a
    // river over a divide or duplicate the vector trunk. Order is logarithmic.
    function reconcileFlow(
        cache: MesoCache,
        left: number,
        top: number,
        receiver: Int32Array,
        order: Uint8Array,
        finalZ: Float32Array,
        ports: Float32Array
    ): void {
        const { world, W, H, padSinkMask } = cache;
        const { down, q } = world;
        if (!down || !q) return;
        const area = ((world.cellKm || 36) / SUB) ** 2;
        const span = PAD_SIZE / SUB;
        for (let y = 1; y < span - 1; y++)
            for (let x = 1; x < span - 1; x++) {
                const row = top + y;
                if (row < 0 || row >= H) continue;
                const col = wrapCoord(left + x, W),
                    i = row * W + col,
                    j = down[i];
                if (j < 0 || !(q[i] > 0) || q[i] >= (world.qth ?? Infinity)) continue;
                const dx = wrapCoord((j % W) - col + W / 2, W) - W / 2,
                    dy = Math.floor(j / W) - row;
                if (Math.max(Math.abs(dx), Math.abs(dy)) !== 1) continue;
                const crossX = Math.floor(col / CHUNK_CELLS) !== Math.floor((j % W) / CHUNK_CELLS);
                const crossY = Math.floor(row / CHUNK_CELLS) !== Math.floor((row + dy) / CHUNK_CELLS);
                if (!crossX && !crossY) continue;
                const sx = (x + 0.5 + dx / 2) * SUB - (dx > 0 ? 1 : 0);
                const sy = (y + 0.5 + dy / 2) * SUB - (dy > 0 ? 1 : 0);
                let port = -1,
                    low = Infinity;
                for (let k = -SUB / 2; k < SUB / 2; k++) {
                    const p = (sy + (crossX ? k : 0)) * PAD_SIZE + sx + (crossX ? 0 : k);
                    const next = receiver[p];
                    if (next < 0 || padSinkMask[next] || finalZ[next] >= finalZ[p]) continue;
                    const linkY = Math.round((next - p) / PAD_SIZE),
                        linkX = next - p - linkY * PAD_SIZE;
                    if (crossX ? linkX !== dx : linkY !== dy) continue;
                    if (finalZ[p] < low) {
                        low = finalZ[p];
                        port = p;
                    }
                }
                if (port < 0) continue;
                ports[port] = Math.max(ports[port], q[i]);
                const rank = Math.min(255, Math.round(ORDER_SCALE * Math.log1p((q[i] * 105.12) / area)));
                // Use a floor, not a sum: most catchments already contributed inside the halo.
                for (let p = port; p >= 0 && order[p] < rank; p = receiver[p]) order[p] = rank;
                // Taper along the strongest incoming branch to avoid an isolated start at the face.
                for (let n = 1; n <= SUB; n++) {
                    let best = -1;
                    for (let d = 0; d < 8; d++) {
                        const p = port + DY[d] * PAD_SIZE + DX[d];
                        if (receiver[p] === port && (best < 0 || order[p] > order[best])) best = p;
                    }
                    if (best < 0) break;
                    order[best] = Math.max(order[best], Math.round(rank * (1 - n / SUB)));
                    port = best;
                }
            }
    }

    // Accumulate km² and m³/s in upstream order. A long, one-cell-wide
    // flow strip does not become a channel merely by crossing a discharge threshold.
    function extractChannels(
        z: Float32Array,
        receiver: Int32Array,
        w: number,
        cellKm: number,
        rowCos: Float32Array,
        discharge: Float32Array,
        ports: Float32Array
    ) {
        const n = z.length,
            area = new Float32Array(n),
            length = new Float32Array(n);
        const degree = new Uint8Array(n),
            queue = new Int32Array(n),
            channel = new Uint8Array(n);
        const strahler = new Uint8Array(n),
            ties = new Uint8Array(n);
        let end = 0;
        for (let i = 0; i < n; i++) if (receiver[i] >= 0) degree[receiver[i]]++;
        for (let i = 0; i < n; i++) if (!degree[i]) queue[end++] = i;
        // Confirm a sustained valley downstream before accepting a headwater.
        // A single low pixel, a D8 turn or a long flood-filled flat is insufficient.
        function supportedReach(start: number): boolean {
            let p = start,
                hits = 0,
                sampled = 0;
            const span = Math.max(4, Math.min(12, Math.ceil(7 / cellKm)));
            for (let k = 0; k < span && p >= 0; k++) {
                const j = receiver[p];
                if (j < 0) break;
                const dy = Math.round((j - p) / w),
                    dx = j - p - dy * w;
                if (z[j] - z[p] > Math.max(1, cellKm)) return false;
                if (p % w >= 2 && p % w < w - 2 && p >= 2 * w && p < n - 2 * w) {
                    const cross = dx * w - dy;
                    const bank = Math.min(z[p + cross * 2], z[p - cross * 2]);
                    if (bank - z[p] > Math.max(0.6, cellKm)) hits++;
                    sampled++;
                }
                p = j;
            }
            return hits >= Math.max(2, Math.ceil(sampled * 0.5));
        }
        for (let k = 0; k < end; k++) {
            const i = queue[k],
                j = receiver[i];
            if (j < 0) continue;
            const cos = rowCos[Math.floor(i / w)],
                dy = Math.round((j - i) / w),
                dx = j - i - dy * w;
            const distance = cellKm * Math.hypot(dx * cos, dy);
            area[i] += cellKm * cellKm * cos;
            length[i] += distance;
            const q = (discharge[i] = Math.max(discharge[i], ports[i]));
            const width = area[i] / length[i];
            const offset = dx * w - dy;
            const banks = i % w >= 2 && i % w < w - 2 && i >= 2 * w && i < n - 2 * w;
            const depth = banks ? Math.min(z[i + 2 * offset], z[i - 2 * offset]) - z[i] : 0;
            const convergence = width / ((cellKm * cellKm * cos) / distance);
            const valley = depth > Math.max(0.6, cellKm) && convergence > 2.2;
            const source =
                !strahler[i] &&
                area[i] >= 55 &&
                q >= 0.4 &&
                width >= 3 &&
                (valley || convergence > 6) &&
                supportedReach(i);
            const crossing = ports[i] > 0 && depth > 0 && (convergence > 2 || supportedReach(i));
            if (source || crossing || strahler[i]) {
                if (!strahler[i]) strahler[i] = 1;
                else if (ties[i]) strahler[i]++;
                const rank = Math.min(255, Math.round(38 + 22 * Math.log2(1 + q / 0.4) + 9 * (strahler[i] - 1)));
                channel[i] = rank;
                if (strahler[i] > strahler[j]) {
                    strahler[j] = strahler[i];
                    ties[j] = 0;
                } else if (strahler[i] === strahler[j]) ties[j] = 1;
            }
            discharge[j] += q;
            area[j] += area[i];
            length[j] = Math.max(length[j], length[i]);
            if (!--degree[j]) queue[end++] = j;
        }
        return { channel, area, discharge, strahler };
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
            options && typeof options.maxChunks === 'number' ? Math.max(4, options.maxChunks | 0) : DEFAULT_MAX_CHUNKS;
        const seed =
            options && typeof options.seed === 'number'
                ? options.seed | 0
                : typeof world.seed === 'number'
                  ? world.seed | 0
                  : 1337;
        const padCells = PAD_SIZE * PAD_SIZE;
        const padWorldSpan = CHUNK_CELLS + HALO_CELLS * 2;

        const owner = world.owner ?? world;
        const layer = owner.meso ??= {
            version: 1, base: 'r21-cubic', grid: SUB, width: W, height: H,
            cellKm: world.cellKm || 36, units: 'subcell/256,cm,0.5m', blocks: {}
        };
        if (layer.version !== 1 || layer.base !== 'r21-cubic' || layer.grid !== SUB ||
            layer.width !== W || layer.height !== H || layer.cellKm !== (world.cellKm || 36) ||
            layer.units !== 'subcell/256,cm,0.5m' || !isRecord(layer.blocks))
            throw Error('局部河床格网或规则版本不匹配');
        return {
            layer,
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

    // Diffuse the incision residual on lowland slopes, never the underlying
    // valley profile. Keep existing troughs and fixed sea/lake/trunk cells.
    function settleLowlands(cache: MesoCache, z: Float32Array): void {
        const { padInitElev: initial, padSinkMask: sink } = cache;
        const w = PAD_SIZE;
        const tmp = new Float32Array(z.length);
        for (let i = 2; i < z.length - 2; i++) {
            tmp[i] =
                (z[i - 2] -
                    initial[i - 2] +
                    4 * (z[i - 1] - initial[i - 1]) +
                    6 * (z[i] - initial[i]) +
                    4 * (z[i + 1] - initial[i + 1]) +
                    z[i + 2] -
                    initial[i + 2]) /
                16;
        }
        for (let i = 2 * w; i < z.length - 2 * w; i++) {
            if (sink[i] || initial[i] >= 1800 || i % w < 2 || i % w >= w - 2) continue;
            const bank =
                Math.max(Math.min(initial[i - 1], initial[i + 1]), Math.min(initial[i - w], initial[i + w])) -
                initial[i];
            const t = Math.min(1, (1800 - initial[i]) / 900) * Math.max(0, 1 - Math.max(0, bank) / 6);
            const avg = (tmp[i - 2 * w] + 4 * tmp[i - w] + 6 * tmp[i] + 4 * tmp[i + w] + tmp[i + 2 * w]) / 16;
            z[i] += t * t * (3 - 2 * t) * (Math.max(0.1, initial[i] + avg) - z[i]);
        }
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

        const rowCos = new Float32Array(PAD_SIZE);
        const cellKm = (world.cellKm || 36) / SUB;
        const discharge = new Float32Array(PAD_SIZE * PAD_SIZE);
        const ports = new Float32Array(discharge.length);
        for (let sy = 0; sy < PAD_SIZE; sy++) {
            const wy = (sy / SUB) | 0;
            const gy = clampY(y0 - HALO_CELLS + (sy + 0.5) / SUB, H);
            rowCos[sy] = Math.max(0.15, Math.cos(Math.PI * (0.5 - gy / H)));
            const row = sy * PAD_SIZE;
            const borderY = sy === 0 || sy + 1 === PAD_SIZE;
            const nearRow = wy * padWorldSpan;

            for (let sx = 0; sx < PAD_SIZE; sx++) {
                const i = row + sx;
                const wx = (sx / SUB) | 0;
                const gx = wrapCoord(x0 - HALO_CELLS + (sx + 0.5) / SUB, W);

                const rawBase = baseElevAt ? baseElevAt(gx, gy) : baseCubic(world, gx, gy);
                const cell = Math.floor(gy) * W + Math.floor(gx);
                const lake = world.lake?.[cell];
                let baseE = Number.isFinite(rawBase) ? rawBase : 0;
                if (lake) baseE = world.lakeLv?.[cell] ?? baseE;
                let sink = lake || borderY || sx === 0 || sx + 1 === PAD_SIZE || baseE <= 0 ? 1 : 0;

                if (!sink && hasValley && valleyKit.apply && (padValleyNear[nearRow + wx] ?? 0) !== 0 && baseE > 0) {
                    const ve = valleyKit.apply(gx, gy, baseE);
                    if (Number.isFinite(ve)) {
                        if (valleyKit.bed ? valleyKit.bed(gx, gy) : baseE - ve > 2 || ve <= 0) sink = 1;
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

                const tect = tectField
                    ? Math.max(0, Math.min(1, sampleGridBilinear(tectField, W, H, gx, gy) * tectScale))
                    : 0.5;
                const locRun = runoffField
                    ? Math.max(0, sampleGridBilinear(runoffField, W, H, gx, gy) * runoffScale)
                    : 1.0;
                const oroRaw = oroField ? sampleGridBilinear(oroField, W, H, gx, gy) * oroScale : 0.0;
                const oro = Math.max(-0.5, Math.min(2, oroRaw));
                const aggr = aggrField
                    ? Math.max(0, Math.min(1, sampleGridBilinear(aggrField, W, H, gx, gy) * aggrScale))
                    : 0.0;
                const fan = fanField ? Math.max(0, Math.min(1, sampleGridBilinear(fanField, W, H, gx, gy))) : 0.0;

                // Deterministic periodic micro-seed to break grid symmetry and seed realistic dendritic/trellis valleys.
                const nx = gx + 0.22 * periodicNoise2(gx, gy, 1, W, seed ^ 812);
                const ny = gy + 0.22 * periodicNoise2(gx, gy, 1, W, seed ^ 1901);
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
                        0.55 * periodicNoise2(nx + cs, ny + sn, 2, W, seed ^ 0x51f15e) +
                        0.45 * periodicNoise2(nx - cs, ny - sn, 2, W, seed ^ 0x51f15e);
                    n2 = periodicNoise2(nx, ny, 5, W, seed ^ 0x2c1b3c);
                } else {
                    n1 = periodicNoise2(nx, ny, 2, W, seed ^ 0x51f15e);
                    n2 = periodicNoise2(nx, ny, 5, W, seed ^ 0x2c1b3c);
                }

                const rock = world.erodibility ? sampleGridBilinear(world.erodibility, W, H, gx, gy) : 1;
                const mountain = Math.min(1, baseE / 2400);
                const reliefAmp =
                    (18 + mountain * (240 + 260 * tect + 195 * Math.min(1, Math.max(0, (baseE - 1800) / 2000)))) *
                    (1.25 - 0.25 * rock) *
                    Math.max(0.2, 1 - 0.6 * aggr - 0.5 * fan) *
                    Math.min(1, baseE / 180);
                const broad = periodicNoise2(nx, ny, Math.max(1, Math.round(W / 2)) / W, W, seed ^ 0x18371);
                const perturb = (broad * 0.27 + n1 * 0.62 + n2 * 0.21) * reliefAmp;

                padInitElev[i] = Math.max(0.1, baseE + perturb);
                // Invert GeomorphFields' logarithmic encoding (mm/year).
                const mm = runoffField instanceof Uint8Array ? 18 * Math.expm1(locRun * Math.log(101)) : locRun * 300;
                discharge[i] = (mm * cellKm * cellKm * rowCos[sy]) / 31536;
                const effRunoff =
                    locRun * (1 + 0.5 * oro) * (1 + 0.35 * tect) * Math.max(0.15, 1 - 0.55 * aggr - 0.45 * fan);
                padRunoff[i] = rowCos[sy] * Math.max(0, Math.min(4, effRunoff * rock));
            }
        }

        // Three subcell transition around fixed shorelines and channel beds.
        const distance = new Uint8Array(padSinkMask.length).fill(4);
        for (let i = PAD_SIZE + 1; i < distance.length - PAD_SIZE - 1; i++)
            distance[i] = padSinkMask[i] ? 0 : Math.min(4, 1 + distance[i - 1], 1 + distance[i - PAD_SIZE]);
        for (let i = distance.length - PAD_SIZE - 2; i > PAD_SIZE; i--) {
            if (padSinkMask[i]) continue;
            const t = (distance[i] = Math.min(distance[i], 1 + distance[i + 1], 1 + distance[i + PAD_SIZE])) / 4;
            padInitElev[i] = padBaseElev[i] + (padInitElev[i] - padBaseElev[i]) * t * t * (3 - 2 * t);
        }
        boundaryFlow(cache, x0 - HALO_CELLS, y0 - HALO_CELLS, discharge);
        const { outElev, outOrder, receiver } = runMesoErode(
            padInitElev,
            padRunoff,
            padSinkMask,
            PAD_SIZE,
            PAD_SIZE,
            {
                ...cache.erodeOpts,
                rowCos
            },
            (z) => settleLowlands(cache, z)
        );

        reconcileFlow(cache, x0 - HALO_CELLS, y0 - HALO_CELLS, receiver, outOrder, outElev, ports);
        const network = extractChannels(outElev, receiver, PAD_SIZE, cellKm, rowCos, discharge, ports);
        const channel = new Uint8Array(CORE_SIZE * CORE_SIZE);
        const coreCells = CORE_SIZE * CORE_SIZE;
        const deltaH = new Int16Array(coreCells);
        const order = new Uint8Array(coreCells);
        const step = new Int16Array(coreCells);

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
                channel[ci] = network.channel[pi];
                order[ci] = outOrder[pi] ?? 0;
                if (receiver[pi] >= 0) step[ci] = receiver[pi] - pi;
            }
        }

        const chunk: MesoChunk = { cx, cy, deltaH, order, step, channel, lines: new Float32Array(), bins: new Map() };
        const key = cy * cache.chunksX + cx;
        let saved = cache.layer.blocks[key];
        if (!saved) {
            saved = freezeRivers(cache, chunk, receiver, network.channel);
            cache.layer.blocks[key] = saved;
            G.WorldSnapshot?.markMeso?.(world.owner ?? world);
        }
        restoreRivers(cache, chunk, saved);
        return chunk;
    }

    // Split at junctions and faces. A node is the row-major world subcell, including
    // at the dateline. Only the source block owns a link. Endpoints never depend on LRU state.
    function freezeRivers(cache: MesoCache, chunk: MesoChunk, receiver: Int32Array, rank: Uint8Array): RiverBlock {
        const { totalSubX: W, totalSubY: H, seed } = cache;
        const left = chunk.cx * CORE_SIZE, top = chunk.cy * CORE_SIZE;
        const w = Math.min(CORE_SIZE, W - left), h = Math.min(CORE_SIZE, H - top);
        const lines: number[] = [], ground: number[] = [];
        const support = new Uint8Array(CORE_SIZE ** 2);
        const starts: number[] = [];
        const junction = new Uint8Array(rank.length);
        const xAt = (p: number) => p % PAD_SIZE - HALO_SUB;
        const yAt = (p: number) => Math.floor(p / PAD_SIZE) - HALO_SUB;
        const node = (p: number) => (top + yAt(p)) * W + wrapCoord(left + xAt(p), W);
        const inside = (p: number) => xAt(p) >= 0 && xAt(p) < w && yAt(p) >= 0 && yAt(p) < h;
        const edge = (p: number) => xAt(p) <= 0 || xAt(p) >= w - 1 || yAt(p) <= 0 || yAt(p) >= h - 1;
        for (let y = -4; y < h + 4; y++) for (let x = -4; x < w + 4; x++) {
            const p = (y + HALO_SUB) * PAD_SIZE + x + HALO_SUB;
            if (!rank[p] || receiver[p] < 0) continue;
            // Preserve the cubic interpolation stencil on both banks, including halo inflows.
            for (let row = Math.max(0, y - 4); row <= Math.min(h - 1, y + 4); row++)
                support.fill(1, row * CORE_SIZE + Math.max(0, x - 4), row * CORE_SIZE + Math.min(w, x + 5));
            if (!inside(p)) continue;
            let incoming = 0;
            for (let k = 0; k < 8; k++) {
                const q = p + DX[k] + DY[k] * PAD_SIZE;
                if (rank[q] && receiver[q] === p) incoming++;
            }
            if (incoming !== 1 || edge(p)) {
                starts.push(p);
                junction[p] = 1;
            }
        }
        for (let i = 0; i < support.length; i++)
            if (support[i]) ground.push(i, chunk.deltaH[i], chunk.order[i]);

        for (const start of starts) {
            const path = [start];
            let p = start;
            while (rank[p] && receiver[p] >= 0) {
                p = receiver[p];
                if (top + yAt(p) < 0 || top + yAt(p) >= H) break;
                path.push(p);
                if (!inside(p) || junction[p]) break;
            }
            const last = path.length - 1;
            if (!last) continue;
            const phase = hash2i(node(start), node(p), seed) * 2 * Math.PI;
            const points = path.map((q, k) => {
                let x = left + xAt(q) + 0.5, y = top + yAt(q) + 0.5;
                if (k && k < last) {
                    const a = path[k - 1], b = path[k + 1];
                    const dx = xAt(b) - xAt(a), dy = yAt(b) - yAt(a);
                    const bend = 0.24 * Math.sin(phase + k * 0.72) / Math.max(1, Math.hypot(dx, dy));
                    x += 0.28 * (xAt(a) + xAt(b) - 2 * xAt(q)) - bend * dy;
                    y += 0.28 * (yAt(a) + yAt(b) - 2 * yAt(q)) + bend * dx;
                } else if (k === last && receiver[q] < 0) {
                    const offset = [0, 0];
                    if (cache.valleyKit?.bed?.(wrapCoord(x, W) / SUB, y / SUB, offset)) {
                        const scale = Math.min(SUB, 1 / (Math.hypot(offset[0], offset[1]) || 1));
                        x += offset[0] * scale;
                        y += offset[1] * scale;
                    }
                }
                return [x, y];
            });
            // Continue the tangent through the halo. Clamping x/y independently
            // would flatten axis-aligned links and reintroduce D8 corners at faces.
            let prior = start;
            for (let k = 0; k < 8; k++) {
                const q = start + DX[k] + DY[k] * PAD_SIZE;
                if (receiver[q] === start && rank[q] && (prior === start || rank[q] > rank[prior])) prior = q;
            }
            const after = receiver[path[last]];
            const beforePoint = [left + xAt(prior) + 0.5, top + yAt(prior) + 0.5];
            const afterPoint = after < 0 ? points[last] : [left + xAt(after) + 0.5, top + yAt(after) + 0.5];
            for (let k = 0; k < last; k++) {
                const r = rank[path[k]];
                lines.push(node(path[k]), node(path[k + 1]), r, 200 + r * 4, 60 + (r >> 2));
                const a = points[k - 1] ?? beforePoint, b = points[k], c = points[k + 1], d = points[k + 2] ?? afterPoint;
                for (let t = 0; t <= 4; t++) {
                    for (let axis = 0; axis < 2; axis++)
                        lines.push(Math.round(256 * catmullRom(a[axis], b[axis], c[axis], d[axis], t / 4)));
                }
            }
        }
        return { lines: Int32Array.from(lines), ground: Int32Array.from(ground) };
    }

    function restoreRivers(cache: MesoCache, chunk: MesoChunk, block: RiverBlock): void {
        const { lines: knots, ground } = block;
        const n = CORE_SIZE ** 2;
        if (!(knots instanceof Int32Array) || !(ground instanceof Int32Array) ||
            knots.length % STORED_STRIDE || knots.length > n * STORED_STRIDE || ground.length % 3 || ground.length > n * 3)
            throw Error('局部河床分块损坏');
        for (let j = 0; j < ground.length; j += 3) {
            const i = ground[j];
            if (i < 0 || i >= n || Math.abs(ground[j + 1]) > 32767 || ground[j + 2] >>> 8)
                throw Error('局部河床高程越界');
            chunk.deltaH[i] = ground[j + 1];
            chunk.order[i] = ground[j + 2];
        }
        // Resolve the five stored knots once at a fixed resolution. Both the distance
        // queries and the rasterizer use these same segments even at maximum zoom.
        const lines = chunk.lines = new Float32Array(knots.length / STORED_STRIDE * STRIDE);
        const left = chunk.cx * CORE_SIZE, top = chunk.cy * CORE_SIZE;
        const seen = new Set<number>();
        for (let j = 0, src = 0; j < lines.length; j += STRIDE, src += STORED_STRIDE) {
            const id = knots[src];
            const x = id % cache.totalSubX - left, y = Math.floor(id / cache.totalSubX) - top;
            lines.set(knots.subarray(src + 2, src + 5), j + 2);
            if (x < 0 || y < 0 || x >= CORE_SIZE || y >= CORE_SIZE || lines[j + 2] >>> 8 ||
                seen.has(id) || knots[src + 1] < 0 || knots[src + 1] >= cache.totalSubX * cache.totalSubY ||
                lines[j + 3] < 0 || lines[j + 3] > 2000 || lines[j + 4] < 1 || lines[j + 4] > 256)
                throw Error('河段参数越界');
            seen.add(id);
            for (let axis = 0; axis < 2; axis++) {
                const first = src + 5 + axis;
                for (let step = 0; step < 4; step++) {
                    const k = first + step * 2;
                    const b = knots[k], c = knots[k + 2];
                    const a = step ? knots[k - 2] : 3 * (b - c) + knots[k + 4];
                    const d = step < 3 ? knots[k + 4] : 3 * (c - b) + knots[k - 2];
                    for (let t = 0; t < 4; t++)
                        lines[j + 5 + axis + step * 8 + t * 2] = catmullRom(a, b, c, d, t / 4);
                }
                lines[j + STRIDE - 2 + axis] = knots[first + 8];
            }
            let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
            for (let k = j + 5; k < j + STRIDE; k += 2) {
                const u = lines[k] / 256 - left, v = lines[k + 1] / 256 - top;
                if (Math.abs(u - x) > 4 || Math.abs(v - y) > 4) throw Error('河段坐标越界');
                xmin = Math.min(xmin, u); xmax = Math.max(xmax, u);
                ymin = Math.min(ymin, v); ymax = Math.max(ymax, v);
            }
            const radius = lines[j + 4] / 256;
            for (let row = Math.floor(ymin - radius); row <= ymax + radius; row++)
                for (let col = Math.floor(xmin - radius); col <= xmax + radius; col++) {
                    const key = row * (CORE_SIZE + 16) + col;
                    const bin = chunk.bins.get(key);
                    if (bin) bin.push(j);
                    else chunk.bins.set(key, [j]);
                }
        }
    }

    // Evaluate the frozen cross-section once. Overlapping tributaries take the
    // deepest profile, never the sum. Adjacent owners cover banks across a face.
    function bedDepth(cache: MesoCache, x: number, y: number): number {
        const cx = Math.floor(x / CORE_SIZE), cy = Math.floor(y / CORE_SIZE);
        let depth = 0;
        const x0 = x - cx * CORE_SIZE < 3 ? cx - 1 : cx;
        const x1 = Math.min(cache.totalSubX, (cx + 1) * CORE_SIZE) - x < 3 ? cx + 1 : cx;
        const y0 = cy && y - cy * CORE_SIZE < 3 ? cy - 1 : cy;
        const y1 = cy + 1 < cache.chunksY && (cy + 1) * CORE_SIZE - y < 3 ? cy + 1 : cy;
        for (let b = y0; b <= y1; b++) for (let a = x0; a <= x1; a++) {
            const col = wrapCoord(a, cache.chunksX);
            const chunk = getChunk(cache, col, b);
            const u = x + (a < 0 ? cache.totalSubX : a >= cache.chunksX ? -cache.totalSubX : 0);
            const bin = chunk.bins.get((Math.floor(y) - b * CORE_SIZE) * (CORE_SIZE + 16) + Math.floor(u) - col * CORE_SIZE);
            if (!bin) continue;
            const l = chunk.lines;
            for (const j of bin) {
                const radius = l[j + 4];
                for (let k = j + 5; k < j + STRIDE - 2; k += 2) {
                    const dx = l[k + 2] - l[k], dy = l[k + 3] - l[k + 1];
                    const px = u * 256 - l[k], py = y * 256 - l[k + 1];
                    const t = Math.max(0, Math.min(1, (dx * px + dy * py) / (dx * dx + dy * dy || 1)));
                    const f = Math.max(0, 1 - ((px - t * dx) ** 2 + (py - t * dy) ** 2) / (radius * radius));
                    depth = Math.max(depth, f * f * l[j + 3] / 100);
                }
            }
        }
        return depth;
    }

    function getChunk(cache: MesoCache, cx: number, cy: number): MesoChunk {
        if (cache.recent?.cx === cx && cache.recent.cy === cy) return cache.recent;
        const key = cy * cache.chunksX + cx;
        const existing = cache.chunks.get(key);
        if (existing) {
            // Refresh LRU order
            cache.chunks.delete(key);
            cache.chunks.set(key, existing);
            return (cache.recent = existing);
        }
        const created = buildChunk(cache, cx, cy);
        cache.chunks.set(key, created);
        while (cache.chunks.size > cache.maxChunks) {
            const oldestKey = cache.chunks.keys().next().value;
            if (oldestKey === undefined) break;
            cache.chunks.delete(oldestKey);
        }
        return (cache.recent = created);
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

    const samplePair: [number, number] = [0, 0];
    const heights = new Float64Array(16);
    const orders = new Float64Array(16);
    const rows = new Float64Array(4);
    const cols = new Float64Array(4);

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

        for (let j = 0; j < 4; j++) {
            for (let i = 0; i < 4; i++) {
                sampleSubcellFeathered(cache, ix0 + i - 1, iy0 + j - 1, samplePair);
                heights[j * 4 + i] = samplePair[0];
                orders[j * 4 + i] = samplePair[1];
            }
            const k = j * 4;
            rows[j] = cubic(heights[k], heights[k + 1], heights[k + 2], heights[k + 3], fx);
        }
        for (let i = 0; i < 4; i++) cols[i] = cubic(heights[i], heights[i + 4], heights[i + 8], heights[i + 12], fy);
        const cell = Math.floor(wy) * cache.W + Math.floor(wx);
        const cut = cache.world.lake?.[cell] || cache.world.elev[cell] <= 0 ? 0 : bedDepth(cache, wx * SUB, wy * SUB);
        res.deltaH = cubic(rows[0], rows[1], rows[2], rows[3], fy) - cut;
        res.order = (orders[5] * (1 - fx) + orders[6] * fx) * (1 - fy) + (orders[9] * (1 - fx) + orders[10] * fx) * fy;
        res.gradX = SUB * 0.5 * ((cols[2] - cols[0]) * (1 - fx) + (cols[3] - cols[1]) * fx);
        res.gradY = SUB * 0.5 * ((rows[2] - rows[0]) * (1 - fy) + (rows[3] - rows[1]) * fy);
        return res;
    }

    // Draw each D8 link once. Maximum coverage keeps joins independent of draw order.
    function streamMask(cache: MesoCache, x0: number, y0: number, s: number, w: number, h: number): Uint8Array {
        const mask = new Uint8Array(w * h);
        const km = s * (cache.world.cellKm || 36);
        if (!(km > 0 && km < 0.7)) return mask;
        const fade = Math.min(1, (0.7 - km) / 0.25);
        const threshold = 36 + 23 * Math.log2(Math.max(1, km / 0.05));
        const unit = 1 / (s * SUB);
        const left = Math.floor((x0 - 2 * s) * SUB) - 5, right = Math.ceil((x0 + (w + 2) * s) * SUB) + 5;
        const top = Math.max(0, Math.floor((y0 - 2 * s) * SUB) - 5);
        const bottom = Math.min(cache.totalSubY, Math.ceil((y0 + (h + 2) * s) * SUB) + 5);
        for (let y = Math.floor(top / CORE_SIZE); y * CORE_SIZE < bottom; y++) {
            for (let x = left; x < right;) {
                const ix = wrapCoord(x, cache.totalSubX);
                const l = getChunk(cache, Math.floor(ix / CORE_SIZE), y).lines;
                const shift = (x - ix) * unit - x0 / s - 0.5;
                for (let j = 0; j < l.length; j += STRIDE) {
                    const excess = l[j + 2] - threshold;
                    if (excess <= 0) continue;
                    const t = Math.min(1, excess / 36), alpha = fade * t * t * (3 - 2 * t);
                    const width = 0.8 + Math.min(0.68, excess * 0.005);
                    for (let k = j + 5; k < j + STRIDE - 2; k += 2) {
                        stroke(l[k] / 256 * unit + shift, l[k + 1] / 256 * unit - y0 / s - 0.5,
                            (l[k + 2] - l[k]) / 256 * unit, (l[k + 3] - l[k + 1]) / 256 * unit, width, alpha);
                    }
                }
                x += Math.min(CORE_SIZE - ix % CORE_SIZE, cache.totalSubX - ix);
            }
        }
        function stroke(ax: number, ay: number, vx: number, vy: number, width: number, alpha: number): void {
            if (vx === 0 && vy === 0) return;
            const xMin = Math.max(0, Math.ceil(ax + Math.min(0, vx) - width));
            const xMax = Math.min(w - 1, Math.floor(ax + Math.max(0, vx) + width));
            for (
                let py = Math.max(0, Math.ceil(ay + Math.min(0, vy) - width));
                py <= Math.min(h - 1, ay + Math.max(0, vy) + width);
                py++
            ) {
                for (let px = xMin; px <= xMax; px++) {
                    const u = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy)));
                    const coverage = width - Math.hypot(px - ax - u * vx, py - ay - u * vy);
                    if (coverage > 0)
                        mask[py * w + px] = Math.max(
                            mask[py * w + px],
                            Math.round(255 * alpha * Math.min(1, coverage))
                        );
                }
            }
        }
        return mask;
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
        extractChannels,
        streamMask,
        sampleMeso
    };
    G.MesoTerrain = api;
})(typeof self !== 'undefined' ? self : window);
