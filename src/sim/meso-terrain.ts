/* L2 中尺度分水岭侵蚀内核（FastScape 河流水力下切）+ 世界对齐分块 LRU 缓存。
 * 优先调用 Rust WASM meso_* 内核，缺失导出或运行时 trap 时自动降级到等价 JS 实现。 */
(function (G: { WorldSnapshot?: { markMeso?(owner: object): void }; MesoTerrain?: unknown; console?: Console; MessageChannel?: typeof MessageChannel }) {
    'use strict';

    const CHUNK_CELLS = 16;
    const HALO_CELLS = 4;
    const SUB = 16;
    const CORE_SIZE = CHUNK_CELLS * SUB; // 256
    const HALO_SUB = HALO_CELLS * SUB; // 64
    const PAD_SIZE = (CHUNK_CELLS + HALO_CELLS * 2) * SUB; // 384
    // Neighbouring padded chunks overlap by 128 subcells. Exclude both
    // outermost rows/columns, whose fixed boundary depends on the chunk.
    const OVERLAP = 2 * HALO_SUB;
    const SHARED = OVERLAP - 2;
    const MAX_PATCHES = 24; // 24 × 126² × 17 bytes, under 6.2 MiB per renderer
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
        meso_incision: ((
            w: number, h: number, kIncision: number, mExp: number, nExp: number, diffCoeff: number, maxDrop: number
        ) => void) | undefined;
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

    // One budget per *owned* rectangle, before rendering/half-metre quantisation.
    // The halo participates in the solve but is never included in the totals.
    interface SedimentBudget {
        erodedM3: number;
        depositedM3: number;
        importedM3: number;
        exportedM3: number;
        outletM3: number;
        suspendedM3: number;
        diffusionRoundoffM3: number;
        incomingM3s: number;
        outgoingM3s: number;
    }

    type SedimentStep = (source: Float32Array, bed: Float32Array, receiver: Int32Array) => void;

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
        snapshot?: () => object | null;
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
    interface BendSurvey {
        bends: number;
        cutoffs: number;
        bend?: { gx: number; gy: number };
        oxbow?: { gx: number; gy: number };
    }
    interface MesoChunk {
        sediment?: SedimentBudget;
        // In-memory geometry only. The saved routing graph and its five knots never change.
        meanders?: BendSurvey;
        curves?: Map<number, Float32Array>;
        oxbows?: Map<number, Float32Array>;
        // Resolved links use the two spare slots for wetted radius (1/256 subcell)
        // and floodplain mobility. The original knots live only in RiverBlock.
        lines: Float32Array;
        beds?: { pages: Uint32Array; heads: Uint32Array; links: Uint32Array };
        cx: number;
        cy: number;
        deltaH: Int16Array;
        order: Uint8Array;
        step: Int16Array;
        channel: Uint8Array;
    }

    interface MesoInputs {
        base: Float32Array;
        initial: Float32Array;
        runoff: Float32Array;
        sink: Uint8Array;
        discharge: Float32Array;
    }

    interface InputPatchLocation {
        key: number;
        start: number;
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
        // One scratch pad per renderer. A synchronous export may take the pad
        // between slices, invalidating only the interrupted, unpublished chunk.
        padVersion: number;
        slice?: { owner: object; deadline: number; neighbour?: MesoChunk | undefined; swapped?: boolean } | undefined;
        readonly chunks: Map<number, MesoChunk>;
        readonly patches: Map<number, MesoInputs>;
        readonly sparePatches: MesoInputs[];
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
        // Optional display channel. Callers requesting it keep the raw order as well.
        valleyOrder?: number;
        // Unit-depth mountain valley, evaluated only for callers requesting the banks.
        valleyProfile?: number;
        gradX: number;
        gradY: number;
    }

    interface MesoTerrainApi {
        enableParallel: typeof enableParallel;
        serveChunks: typeof serveChunks;
        takeParallelStats: typeof takeParallelStats;
        stopParallel(): void;
        waitingForChunk(owner: object): boolean;
        offerRegions(owner: object): void;
        cancelWait(owner: object): void;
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
        sampleSlice: typeof sampleSlice;
        chunkBudget: typeof chunkBudget;
        prepareStreams: typeof prepareStreams;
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
        const incision = exp['meso_incision'];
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
            meso_incision: typeof incision === 'function' ? incision as MesoErodeWasmExports['meso_incision'] : undefined,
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
        const steps = erosionSteps(elev, runoff, sinkMask, w, h, options, settle);
        let result = steps.next();
        while (!result.done) result = steps.next();
        return result.value;
    }

    function* erosionSteps(
        elev: Float32Array,
        runoff: Float32Array,
        sinkMask: Uint8Array,
        w: number,
        h: number,
        options?: MesoErodeOptions,
        settle?: (z: Float32Array) => void,
        transport?: SedimentStep
    ): Generator<void, MesoErodeResult> {
        const opts = resolveErodeOptions(options);
        let z = elev;
        for (let i = 0; i < opts.iterations; i++) {
            const source = z;
            // Read the isolated hydraulic loss before slope diffusion. The
            // sediment pass performs symmetric hillslope transport afterwards.
            const pass = erodePass(source, runoff, sinkMask, w, h,
                { ...opts, diffCoeff: transport ? 0 : opts.diffCoeff, iterations: 1 }, !!transport);
            z = pass.outElev;
            if (opts.maxDrop > 0)
                for (let p = 0; p < z.length; p++) z[p] = Math.max(z[p], sanitizeF32(elev[p]) - opts.maxDrop);
            if (transport && pass.receiver) transport(source, z, pass.receiver);
            // Only JS-owned copies survive a yield, never a WASM memory view.
            yield;
        }
        if (opts.iterations) settle?.(z);
        return erodePass(z, runoff, sinkMask, w, h, { ...opts, iterations: 0 });
    }

    function erodePass(
        elev: Float32Array, runoff: Float32Array, sinkMask: Uint8Array, w: number, h: number,
        options: Required<MesoErodeOptions> & { iterations: 0 }
    ): MesoErodeResult;
    function erodePass(
        elev: Float32Array, runoff: Float32Array, sinkMask: Uint8Array, w: number, h: number,
        options: Required<MesoErodeOptions> & { iterations: 1 }, retainReceiver: boolean
    ): { outElev: Float32Array; receiver?: Int32Array };
    function erodePass(
        elev: Float32Array,
        runoff: Float32Array,
        sinkMask: Uint8Array,
        w: number,
        h: number,
        opts: Required<MesoErodeOptions>,
        retainReceiver = false
    ): MesoErodeResult | { outElev: Float32Array; receiver?: Int32Array } {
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

                    const { iterations, kIncision, mExp, nExp, diffCoeff, maxDrop } = opts;
                    if (iterations === 1 && wasm.meso_incision)
                        wasm.meso_incision(w, h, kIncision, mExp, nExp, diffCoeff, maxDrop);
                    else wasm.meso_run(w, h, iterations, kIncision, mExp, nExp, diffCoeff, maxDrop);

                    // Re-read memory.buffer after meso_run in case WASM memory grew.
                    const outBuf = wasm.memory.buffer;
                    const pOutElev = wasm.meso_buffer(MesoErodeBuffer.OutElev);
                    const outElev = new Float32Array(outBuf, pOutElev, cells).slice();
                    if (iterations === 1 && !retainReceiver) return { outElev };
                    const receiver = new Int32Array(outBuf, pReceiver, cells).slice();
                    if (iterations === 1) return { outElev, receiver };
                    const pOutOrder = wasm.meso_buffer(MesoErodeBuffer.OutOrder);
                    const outOrder = new Uint8Array(outBuf, pOutOrder, cells).slice();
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
        if (v >= 0 && v < period) return v;
        const r = v % period;
        return r < 0 ? r + period : r;
    }

    function clampY(y: number, h: number): number {
        return y < 0 ? 0 : y > h - 1e-6 ? h - 1e-6 : y;
    }

    function sampleGridBilinear(
        field: ArrayLike<number>, x0: number, x1: number, r0: number, r1: number, fx: number, fy: number
    ): number {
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

    // The two unit-frequency offsets in buildChunk use the same horizontal
    // samples for SUB consecutive rows. Keep the exact lattice interpolation
    // order of periodicNoise2, including the wrapped final column.
    function warpRow(columns: Float64Array, width: number, y: number, seed: number, out: Float64Array): void {
        let last = -1, left = 0, right = 0;
        for (let i = 0; i < columns.length; i++) {
            const x = columns[i], ix = Math.floor(x);
            if (ix !== last) {
                left = hash2i(ix, y, seed);
                right = hash2i(ix + 1 === width ? 0 : ix + 1, y, seed);
                last = ix;
            }
            const f = x - ix;
            out[i] = left + (right - left) * (f * f * (3 - 2 * f));
        }
    }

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

    // A subcell row shares four source rows with the next samples in the same grid cell.
    // Keep the horizontal results in double precision before applying the original vertical cubic.
    function baseRows(world: MesoWorldInput, columns: Float64Array, y: number, out: Float64Array): void {
        const { W, H, elev } = world;
        for (let sx = 0; sx < PAD_SIZE; sx++) {
            const gx = columns[sx], x = Math.floor(gx - 0.5), u = gx - 0.5 - x;
            const a = wrapCoord(x - 1, W), b = wrapCoord(x, W), c = wrapCoord(x + 1, W), d = wrapCoord(x + 2, W);
            for (let j = 0; j < 4; j++) {
                const i = W * Math.max(0, Math.min(H - 1, y - 1 + j));
                out[sx * 4 + j] = cubic(elev[i + a], elev[i + b], elev[i + c], elev[i + d], u);
            }
        }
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
        // D8 links in the same row share their physical distances. Keep
        // Math.hypot and the original units, including for non-D8 test inputs.
        const diagonal = Float64Array.from(rowCos, (cos) => cellKm * Math.hypot(cos, 1));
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
            const row = Math.floor(i / w), cos = rowCos[row],
                dy = Math.round((j - i) / w),
                dx = j - i - dy * w;
            const distance = Math.abs(dx) === 1 && Math.abs(dy) === 1 ? diagonal[row]
                : cellKm * Math.hypot(dx * cos, dy);
            area[i] += cellKm * cellKm * cos;
            length[i] += distance;
            const q = (discharge[i] = Math.max(discharge[i], ports[i]));
            // Only a candidate headwater or a boundary port needs a bank test.
            let accepted = strahler[i] !== 0;
            if (!accepted && ((area[i] >= 55 && q >= 0.4) || ports[i] > 0)) {
                const width = area[i] / length[i];
                const offset = dx * w - dy;
                const banks = i % w >= 2 && i % w < w - 2 && i >= 2 * w && i < n - 2 * w;
                const depth = banks ? Math.min(z[i + 2 * offset], z[i - 2 * offset]) - z[i] : 0;
                const convergence = width / ((cellKm * cellKm * cos) / distance);
                const valley = depth > Math.max(0.6, cellKm) && convergence > 2.2;
                accepted = (area[i] >= 55 && q >= 0.4 && width >= 3 &&
                    (valley || convergence > 6) && supportedReach(i)) ||
                    (ports[i] > 0 && depth > 0 && (convergence > 2 || supportedReach(i)));
            }
            if (accepted) {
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
            padVersion: 0,
            chunks: new Map<number, MesoChunk>(),
            patches: new Map<number, MesoInputs>(),
            sparePatches: [],
            padBaseElev: new Float32Array(padCells),
            padInitElev: new Float32Array(padCells),
            padRunoff: new Float32Array(padCells),
            padSinkMask: new Uint8Array(padCells),
            padValleyNear: new Uint8Array(padWorldSpan * padWorldSpan)
        };
    }

    // A parent edge owns one supply of mobile rock. Resolve it before the
    // first fine pass, from the common (unincised) surface at its crossing.
    // Both owners see exactly the same pair, including a diagonal or the
    // longitude wrap. Its debit and credit are counted only at their owners.
    function parentSediment(
        cache: MesoCache, x0: number, y0: number, region: Uint32Array, area: Float64Array,
        start: Float32Array, load: Float64Array, budget: SedimentBudget
    ): void {
        const { world, W, H, erodeOpts, padInitElev: z, padSinkMask: sink } = cache;
        const { down, q } = world;
        if (!down || !q || !(erodeOpts.kIncision > 0)) return;
        const span = PAD_SIZE / SUB;
        for (let y = 1; y < span - 1; y++) {
            const row = y0 - HALO_CELLS + y;
            if (row < 0 || row >= H) continue;
            for (let x = 1; x < span - 1; x++) {
                const col = wrapCoord(x0 - HALO_CELLS + x, W);
                const i: number = row * W + col, j: number = down[i], flow: number = q[i];
                if (j < 0 || j >= W * H || !(flow > 0) || !Number.isFinite(flow)) continue;
                const dx = wrapCoord(j % W - col + W / 2, W) - W / 2;
                const dy: number = Math.floor(j / W) - row;
                if (Math.max(Math.abs(dx), Math.abs(dy)) !== 1) continue;
                const px = (x + 0.5 + dx / 2) * SUB - (dx > 0 ? 1 : 0);
                const py: number = (y + 0.5 + dy / 2) * SUB - (dy > 0 ? 1 : 0);
                const p = py * PAD_SIZE + px, r = p + dy * PAD_SIZE + dx;
                const crossing = (region[p] === 0) !== (region[r] === 0);
                if (crossing) {
                    if (!region[p]) budget.outgoingM3s += flow;
                    else budget.incomingM3s += flow;
                }
                // Never cut an existing trunk, lake or divide. A small first
                // incision uses Hydro discharge in equivalent 300 mm/yr cells.
                if (sink[p] || sink[r] || z[p] <= z[r] || z[p] <= 0.1) continue;
                const rock = world.erodibility?.[i] ?? 1;
                const a = area[py];
                const power = erodeOpts.kIncision * rock * Math.pow(flow * 105120000 / a, erodeOpts.mExp);
                const cut = Math.min(2, erodeOpts.maxDrop > 0 ? erodeOpts.maxDrop : Infinity,
                    (z[p] - z[r]) * 0.1 * power / (1 + power));
                if (!(cut > 0)) continue;
                start[p] = Math.max(0.1, z[p] - cut);
                const volume = (z[p] - start[p]) * a;
                load[r] += volume;
                if (!region[p]) budget.erodedM3 += volume;
                if (crossing) {
                    if (!region[p]) budget.exportedM3 += volume;
                    else budget.importedM3 += volume;
                }
            }
        }
    }

    // The fine solver carries solid volume (m³ per evolution step), not a
    // height or a second copy of the accumulated parent discharge. Every
    // scratch array is local to this resumable solve, never a WASM view.
    function sedimentTransport(
        cache: MesoCache, x0: number, y0: number, rowCos: Float32Array, discharge: Float32Array
    ): { start: Float32Array; step: SedimentStep; budget: SedimentBudget } {
        const { padInitElev: initial, padSinkMask: sink, erodeOpts } = cache;
        const w = PAD_SIZE, n = initial.length, metres = ((cache.world.cellKm || 36) * 1000) / SUB;
        const area = Float64Array.from(rowCos, c => c * metres * metres);
        const diagonal = Float64Array.from(rowCos, c => metres * Math.sqrt(1 + c * c));
        const budget: SedimentBudget = {
            erodedM3: 0, depositedM3: 0, exportedM3: 0, importedM3: 0, suspendedM3: 0,
            outletM3: 0, diffusionRoundoffM3: 0, incomingM3s: 0, outgoingM3s: 0
        };
        // Zero denotes the single owned core. Label the surrounding blocks
        // separately so two neighbouring halos also see the same corner
        // boundaries, even when the final block has only one column.
        const region = new Uint32Array(n);
        const width = Math.min(CORE_SIZE, (cache.W - x0) * SUB);
        const height = Math.min(CORE_SIZE, (cache.H - y0) * SUB);
        for (let y = 0; y < w; y++) {
            const row = Math.floor(clampY(y0 - HALO_CELLS + y / SUB, cache.H) / CHUNK_CELLS);
            for (let x = 0; x < w; x += SUB) {
                if (x >= HALO_SUB && y >= HALO_SUB && x < HALO_SUB + width && y < HALO_SUB + height) continue;
                const col = Math.floor(wrapCoord(x0 - HALO_CELLS + x / SUB, cache.W) / CHUNK_CELLS);
                region.fill(1 + row * cache.chunksX + col, y * w + x, y * w + x + SUB);
            }
        }
        const degree = new Uint8Array(n), queue = new Int32Array(n);
        const water = new Float32Array(n), bank = new Float32Array(n), load = new Float64Array(n);
        const start = initial.slice();
        parentSediment(cache, x0, y0, region, area, start, load, budget);
        const maxDrop = erodeOpts.maxDrop > 0 ? erodeOpts.maxDrop : Infinity;
        const diffusion = Math.min(0.5, Math.max(0, erodeOpts.diffCoeff));

        function step(source: Float32Array, z: Float32Array, receiver: Int32Array): void {
            degree.fill(0);
            bank.fill(Infinity);
            water.set(discharge);
            let end = 0;
            for (let i = 0; i < n; i++) {
                const r = receiver[i];
                if (r < 0) continue;
                degree[r]++;
                z[i] = Math.max(Math.min(0.1, initial[i]), initial[i] - maxDrop, z[i]);
            }
            for (let i = 0; i < n; i++) if (!degree[i]) queue[end++] = i;
            for (let k = 0; k < end; k++) {
                const i = queue[k], j = receiver[i];
                if (j < 0) {
                    if (!region[i]) budget.outletM3 += load[i];
                    continue;
                }
                const row = Math.floor(i / w), a = area[row];
                const erosion = (source[i] - z[i]) * a;
                if (!region[i]) budget.erodedM3 += erosion;
                let sediment = load[i] + erosion;
                if (load[i] > 0 && bank[i] > z[i]) {
                    const offset = Math.abs(j - i);
                    const length = offset === 1 ? metres * rowCos[row] : offset === w ? metres : diagonal[row];
                    const slope = Math.max(0, (z[i] - z[j]) / length);
                    // Subcell carrying capacity increases with water and grade.
                    // Only incoming excess settles; do not plug the shallowest
                    // inflowing tributary or re-deposit in the eroding cell.
                    const capacity = a * Math.sqrt(water[i]) * 160 * slope;
                    const excess = Math.min(load[i], sediment - capacity);
                    if (excess > 0) {
                        const rise = Math.min(0.5 * (bank[i] - z[i]), 4, 0.55 * excess / a);
                        const next = Math.fround(z[i] + rise);
                        const deposit = (next - z[i]) * a;
                        if (deposit <= sediment) {
                            z[i] = next;
                            sediment -= deposit;
                            if (!region[i]) budget.depositedM3 += deposit;
                        }
                    }
                }
                // Water is integrated on the whole padded catchment. For
                // solids the parent link already paid the shared transfer.
                // Unresolved fine load remains suspended on the owning side.
                water[j] += water[i];
                if (region[j] === region[i]) {
                    load[j] += sediment;
                    bank[j] = Math.min(bank[j], z[i]);
                } else if (!region[i]) budget.suspendedM3 += sediment;
                if (!--degree[j]) queue[end++] = j;
            }
            if (end !== n) throw Error('中尺度输沙出现循环流向');
            load.fill(0);
            if (!(diffusion > 0)) return;
            // Equal and opposite face fluxes (east and south once each).
            // Reuse the empty load buffer for temporary volume differences.
            // Bound each donor's four possible transfers before any debit.
            for (let i = 0; i < n; i++) {
                const floor = Math.max(Math.min(0.1, initial[i]), initial[i] - maxDrop);
                bank[i] = Math.max(0, z[i] - floor) * area[Math.floor(i / w)] * 0.25;
            }
            for (let y = 1; y < w - 1; y++) {
                const c = rowCos[y];
                const east = diffusion * area[y] / (2 * (1 + c * c));
                const south = east * c * c;
                for (let i = y * w + 1; i < y * w + w - 1; i++) {
                    if (sink[i]) continue;
                    if (!sink[i + 1] && region[i] === region[i + 1]) {
                        const flux = Math.min(bank[i], Math.max(-bank[i + 1], (z[i] - z[i + 1]) * east));
                        load[i] -= flux;
                        load[i + 1] += flux;
                    }
                    if (!sink[i + w] && region[i] === region[i + w]) {
                        const flux = Math.min(bank[i], Math.max(-bank[i + w], (z[i] - z[i + w]) * south));
                        load[i] -= flux;
                        load[i + w] += flux;
                    }
                }
            }
            for (let i = 0; i < n; i++) {
                if (!load[i]) continue;
                const a = area[Math.floor(i / w)];
                const floor = Math.max(Math.min(0.1, initial[i]), initial[i] - maxDrop);
                const next = Math.fround(Math.max(floor, z[i] + load[i] / a));
                if (!region[i]) budget.diffusionRoundoffM3 += (next - z[i]) * a - load[i];
                z[i] = next;
            }
            load.fill(0);
        }
        return { start, step, budget };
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

    function copyInputs(src: MesoInputs, from: number, dst: MesoInputs, to: number): void {
        for (let i = 0; i < SHARED; i++) {
            dst.base[to + i] = src.base[from + i];
            dst.initial[to + i] = src.initial[from + i];
            dst.runoff[to + i] = src.runoff[from + i];
            dst.sink[to + i] = src.sink[from + i];
            dst.discharge[to + i] = src.discharge[from + i];
        }
    }

    // Edge patches have one other possible consumer, corners have three.
    // Once they are resident the buffer is more useful on the frontier.
    function needsPatch(cache: MesoCache, cx: number, cy: number, dx: number, dy: number): boolean {
        const { chunks, chunksX, chunksY } = cache;
        const nx = wrapCoord(cx + dx, chunksX), ny = cy + dy;
        if (dx && !chunks.has(cy * chunksX + nx)) return true;
        if (!dy || ny < 0 || ny >= chunksY) return false;
        return !chunks.has(ny * chunksX + cx) || (!!dx && !chunks.has(ny * chunksX + nx));
    }

    // The padded domain consists of 3 × 3 patches. Only the outside eight
    // can recur. Keys use un-clamped latitude and periodic longitude; a
    // partial final chunk must never alias an unaligned first chunk.
    function sharedInputs(
        cache: MesoCache, x0: number, y0: number, pad: MesoInputs
    ): { skip: Uint8Array; missing: InputPatchLocation[] } {
        const { patches, W } = cache;
        const skip = new Uint8Array(PAD_SIZE * 3);
        const missing: InputPatchLocation[] = [];
        for (let py = 0; py < 3; py++) {
            for (let px = 0; px < 3; px++) {
                if (px === 1 && py === 1) continue;
                const x = wrapCoord(x0 + px * OVERLAP / SUB, W);
                const key = (y0 + py * OVERLAP / SUB) * W + x;
                const y = py * OVERLAP + 1;
                const start = y * PAD_SIZE + px * OVERLAP + 1;
                const patch = patches.get(key);
                const retain = needsPatch(cache, x0 / CHUNK_CELLS, y0 / CHUNK_CELLS, px - 1, py - 1);
                if (!patch) {
                    if (retain) missing.push({ key, start });
                    continue;
                }
                patches.delete(key);
                if (retain) patches.set(key, patch);
                else cache.sparePatches.push(patch);
                for (let j = 0; j < SHARED; j++) {
                    copyInputs(patch, j * SHARED, pad, start + j * PAD_SIZE);
                    skip[(y + j) * 3 + px] = 1;
                }
            }
        }
        return { skip, missing };
    }

    function rememberInputs(cache: MesoCache, pad: MesoInputs, missing: InputPatchLocation[]): void {
        const { patches } = cache;
        const n = SHARED * SHARED;
        for (const { key, start } of missing) {
            if (patches.has(key)) continue;
            let patch = cache.sparePatches.pop();
            if (patches.size >= MAX_PATCHES) {
                const oldest = patches.keys().next();
                if (!oldest.done) {
                    patch = patches.get(oldest.value);
                    patches.delete(oldest.value);
                }
            }
            patch ??= {
                base: new Float32Array(n), initial: new Float32Array(n), runoff: new Float32Array(n),
                sink: new Uint8Array(n), discharge: new Float32Array(n)
            };
            for (let j = 0; j < SHARED; j++) copyInputs(pad, start + j * PAD_SIZE, patch, j * SHARED);
            patches.set(key, patch);
        }
    }

    function* buildChunk(cache: MesoCache, cx: number, cy: number): Generator<void, ChunkResult> {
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
        const pad = { base: padBaseElev, initial: padInitElev, runoff: padRunoff, sink: padSinkMask, discharge };
        const { skip, missing } = sharedInputs(cache, x0, y0, pad);
        const ports = new Float32Array(discharge.length);
        const columns = new Float64Array(PAD_SIZE);
        for (let sx = 0; sx < PAD_SIZE; sx++) columns[sx] = wrapCoord(x0 - HALO_CELLS + (sx + 0.5) / SUB, W);
        const horizontal = new Float64Array(PAD_SIZE * 4);
        let baseY = -2, warpY = -2;
        const warpXRows = [new Float64Array(PAD_SIZE), new Float64Array(PAD_SIZE)];
        const warpYRows = [new Float64Array(PAD_SIZE), new Float64Array(PAD_SIZE)];
        // Keep the arithmetic-heavy inner loop outside the generator.
        const fillRow = (sy: number): void => {
            const wy = (sy / SUB) | 0;
            const gy = clampY(y0 - HALO_CELLS + (sy + 0.5) / SUB, H);
            rowCos[sy] = Math.max(0.15, Math.cos(Math.PI * (0.5 - gy / H)));
            const iyWarp = Math.floor(gy), fWarp = gy - iyWarp, uyWarp = fWarp * fWarp * (3 - 2 * fWarp);
            if (warpY !== iyWarp) {
                for (let j = warpY + 1 === iyWarp ? 1 : 0; j <= 1; j++) {
                    const y = iyWarp + j;
                    warpRow(columns, W, y, seed ^ 812, warpXRows[y & 1]);
                    warpRow(columns, W, y, seed ^ 1901, warpYRows[y & 1]);
                }
                warpY = iyWarp;
            }
            const tx0 = warpXRows[iyWarp & 1], tx1 = warpXRows[1 - (iyWarp & 1)];
            const ty0 = warpYRows[iyWarp & 1], ty1 = warpYRows[1 - (iyWarp & 1)];
            const row = sy * PAD_SIZE;
            const borderY = sy === 0 || sy + 1 === PAD_SIZE;
            const nearRow = wy * padWorldSpan;
            const by = Math.floor(gy - 0.5), t = gy - 0.5 - by;
            if (!baseElevAt && by !== baseY) {
                baseRows(world, columns, by, horizontal);
                baseY = by;
            }
            const y = Math.max(0, Math.min(H - 1, gy - 0.5)), iy = Math.floor(y), fy = y - iy;
            const r0 = iy * W, r1 = Math.min(iy + 1, H - 1) * W;

            for (let sx = 0; sx < PAD_SIZE; sx++) {
                if (sx % OVERLAP === 1 && skip[sy * 3 + Math.floor(sx / OVERLAP)]) {
                    sx += SHARED - 1;
                    continue;
                }
                const i = row + sx;
                const wx = (sx / SUB) | 0;
                const gx = columns[sx], h = sx * 4;
                const rawBase = baseElevAt ? baseElevAt(gx, gy) :
                    cubic(horizontal[h], horizontal[h + 1], horizontal[h + 2], horizontal[h + 3], t);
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

                // All geomorph fields are sampled at the same subcell centre.
                const x = wrapCoord(gx - 0.5, W), left = Math.floor(x), fx = x - left;
                const right = left + 1 >= W ? 0 : left + 1;
                const tect = tectField
                    ? Math.max(0, Math.min(1, sampleGridBilinear(tectField, left, right, r0, r1, fx, fy) * tectScale))
                    : 0.5;
                const locRun = runoffField
                    ? Math.max(0, sampleGridBilinear(runoffField, left, right, r0, r1, fx, fy) * runoffScale)
                    : 1.0;
                const oroRaw = oroField ? sampleGridBilinear(oroField, left, right, r0, r1, fx, fy) * oroScale : 0.0;
                const oro = Math.max(-0.5, Math.min(2, oroRaw));
                const aggr = aggrField
                    ? Math.max(0, Math.min(1, sampleGridBilinear(aggrField, left, right, r0, r1, fx, fy) * aggrScale))
                    : 0.0;
                const fan = fanField ? Math.max(0, Math.min(1, sampleGridBilinear(fanField, left, right, r0, r1, fx, fy))) : 0.0;

                // Deterministic periodic micro-seed to break grid symmetry and seed realistic dendritic/trellis valleys.
                const nx = gx + 0.22 * ((tx0[sx] + (tx1[sx] - tx0[sx]) * uyWarp) * 2 - 1);
                const ny = gy + 0.22 * ((ty0[sx] + (ty1[sx] - ty0[sx]) * uyWarp) * 2 - 1);
                let n1: number;
                let n2: number;
                if (strikeField || (strikeCos2Field && strikeSin2Field)) {
                    let cs = 0;
                    let sn = 0;
                    if (strikeField) {
                        const theta = sampleGridBilinear(strikeField, left, right, r0, r1, fx, fy);
                        cs = Math.cos(theta) * 0.12;
                        sn = Math.sin(theta) * 0.12;
                    } else {
                        const c2 = sampleGridBilinear(strikeCos2Field!, left, right, r0, r1, fx, fy) * (1 / 127);
                        const s2 = sampleGridBilinear(strikeSin2Field!, left, right, r0, r1, fx, fy) * (1 / 127);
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

                const rock = world.erodibility ? sampleGridBilinear(world.erodibility, left, right, r0, r1, fx, fy) : 1;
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
        };
        for (let sy = 0; sy < PAD_SIZE; sy++) {
            fillRow(sy);
            if ((sy & 63) === 63) yield;
        }

        // Save before distance feathering, upstream inflow and erosion modify these fields.
        rememberInputs(cache, pad, missing);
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
        // A bare height map has no parent flux boundary. Retain its original
        // erosion path, including the standalone kernel contract.
        const sediment = world.down && world.q && runoffField && cache.erodeOpts.iterations > 0
            ? sedimentTransport(cache, x0, y0, rowCos, discharge) : null;
        const { outElev, outOrder, receiver } = yield* erosionSteps(
            sediment?.start ?? padInitElev,
            padRunoff,
            padSinkMask,
            PAD_SIZE,
            PAD_SIZE,
            {
                ...cache.erodeOpts,
                rowCos
            },
            sediment ? undefined : (z) => settleLowlands(cache, z),
            sediment?.step
        );

        yield;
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

        const chunk: MesoChunk = { cx, cy, deltaH, order, step, channel, lines: new Float32Array() };
        if (sediment) chunk.sediment = sediment.budget;
        const key = cy * cache.chunksX + cx;
        return { chunk, block: cache.layer.blocks[key] ?? freezeRivers(cache, chunk, receiver, network.channel) };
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

    // Short loops may fold back during migration even when they are too
    // small for a cutoff. Never commit a self-crossing river or pond.
    function curvesCross(p: Float64Array, first: number, end: number, q = p): boolean {
        const qEnd = p === q ? end : q.length;
        for (let i = first; i < end - 2; i += 2) {
            const ax = p[i + 2] - p[i], ay = p[i + 3] - p[i + 1];
            const xmin = Math.min(p[i], p[i + 2]), xmax = Math.max(p[i], p[i + 2]);
            for (let j = p === q ? i + 4 : 0; j < qEnd - 2; j += 2) {
                if (Math.max(q[j], q[j + 2]) < xmin || Math.min(q[j], q[j + 2]) > xmax) continue;
                const bx = q[j + 2] - q[j], by = q[j + 3] - q[j + 1];
                const det = ax * by - ay * bx;
                if (!det) continue;
                const x = q[j] - p[i], y = q[j + 1] - p[i + 1];
                const t = (x * by - y * bx) / det, u = (x * ay - y * ax) / det;
                if (t > 0 && t < 1 && u > 0 && u < 1) return true;
            }
        }
        return false;
    }

    // Use both a normal error bound and an angular bound. A short tangent at
    // a cutoff can turn sharply even when its control points lie near the chord.
    function flattenArc(out: number[], radius: number, level: number,
        ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): void {
        const x = dx - ax, y = dy - ay, length2 = x * x + y * y;
        const u = ((bx - ax) * y - (by - ay) * x) ** 2;
        const v = ((dx - cx) * y - (dy - cy) * x) ** 2;
        const error = (0.08 * radius) ** 2;
        if (level === 0 || (Math.max(u, v) <= error * length2 && (length2 < error * 8 ||
            u <= 0.012 * length2 * ((bx - ax) ** 2 + (by - ay) ** 2) &&
            v <= 0.012 * length2 * ((dx - cx) ** 2 + (dy - cy) ** 2)))) {
            out.push(dx, dy);
            return;
        }
        const ex = (ax + bx) / 2, ey = (ay + by) / 2, fx = (cx + dx) / 2, fy = (cy + dy) / 2;
        const mx = (bx + cx) / 2, my = (by + cy) / 2;
        const gx = (ex + mx) / 2, gy = (ey + my) / 2, hx = (fx + mx) / 2, hy = (fy + my) / 2;
        const qx = (gx + hx) / 2, qy = (gy + hy) / 2;
        flattenArc(out, radius, level - 1, ax, ay, ex, ey, gx, gy, qx, qy);
        flattenArc(out, radius, level - 1, qx, qy, hx, hy, fx, fy, dx, dy);
    }

    // Interpolate migrated knots in metres. A common bisector at each knot
    // preserves tangent continuity. Scale both handles by the current chord
    // so a short breach cannot pinch a long neighbouring reach into a corner.
    function roundChannel(p: Float64Array, radius: number): { line: Float64Array; middle: number } {
        const out = [p[0], p[1]];
        const first = Math.hypot(p[2] - p[0], p[3] - p[1]) || 1;
        let tx = (p[2] - p[0]) / first, ty = (p[3] - p[1]) / first, middle = 0;
        for (let i = 2; i < p.length; i += 2) {
            const ax = p[i - 2], ay = p[i - 1], bx = p[i], by = p[i + 1];
            const dx = bx - ax, dy = by - ay, length = Math.hypot(dx, dy) || 1;
            const vx = ax + length * tx / 3, vy = ay + length * ty / 3;
            tx = dx / length;
            ty = dy / length;
            if (i + 2 < p.length) {
                const nx = p[i + 2] - bx, ny = p[i + 3] - by, next = Math.hypot(nx, ny) || 1;
                tx += nx / next;
                ty += ny / next;
                const norm = Math.hypot(tx, ty) || 1;
                tx /= norm;
                ty /= norm;
            }
            flattenArc(out, radius, 5, ax, ay, vx, vy, bx - length * tx / 3, by - length * ty / 3, bx, by);
            // Survey probes stay on the same input knot regardless of subdivision.
            if (i === ((p.length / 2) & ~1)) middle = out.length - 2;
        }
        return { line: Float64Array.from(out), middle };
    }

    // Resolve a bankfull channel within a single frozen link. Coordinates for
    // migration are in metres, including the east-west latitude correction.
    // The first/last two samples pin both position and tangent at every node.
    function migrateBend(cache: MesoCache, chunk: MesoChunk, j: number, id: number, next: number): void {
        const { geomorphPack: pack, world, totalSubX: W, totalSubY: H } = cache;
        const l = chunk.lines, rank = l[j + 2];
        // A standalone height field has neither parent flow nor boundary
        // conditions. Preserve its original frozen cross-section unchanged.
        if (!pack?.localRunoff || !world.down || !world.q || rank < 55) return;
        const x = id % W, y = Math.floor(id / W), nx = next % W, ny = Math.floor(next / W);
        const cell = Math.floor(y / SUB) * cache.W + Math.floor(x / SUB);
        const end = Math.floor(ny / SUB) * cache.W + Math.floor(nx / SUB);
        if (world.lake?.[cell] || world.lake?.[end] || world.elev[cell] <= 0 || world.elev[end] <= 0) return;
        const scale = (world.cellKm || 36) * 1000 / (SUB * 256);
        const cos = Math.max(0.15, Math.sin(Math.PI * (y + 0.5) / H));
        // Invert the frozen discharge rank as a bankfull width proxy. The
        // Strahler bonus is deliberately retained at confluences.
        const flow = 0.4 * (2 ** ((rank - 38) / 22) - 1);
        const radius = Math.min(0.22 * l[j + 4] * scale * cos, 3.8 * flow ** 0.44);
        l[j] = radius / scale;
        // Keep the face links and shoreline buffers intact. The same pinned
        // geometry is available before loading either neighbouring block.
        if (x % CORE_SIZE < 2 || y % CORE_SIZE < 2 || x % CORE_SIZE >= CORE_SIZE - 2 ||
            y % CORE_SIZE >= CORE_SIZE - 2 || x + 2 >= W || y + 2 >= H ||
            Math.max(Math.abs(nx - x), Math.abs(ny - y)) !== 1) return;
        const a = j + 5, b = j + STRIDE - 2;
        const dx = (l[b] - l[a]) * scale * cos, dy = (l[b + 1] - l[a + 1]) * scale;
        const length = Math.hypot(dx, dy);
        if (length < Math.max(140, radius * 10) || length > 1.8 * scale * 256) return;
        const height = (u: number, v: number): number => {
            const gx = wrapCoord((u + 0.5) / SUB - 0.5, cache.W), ix = Math.floor(gx);
            const gy = Math.max(0, (v + 0.5) / SUB - 0.5), iy = Math.floor(gy);
            const base = sampleGridBilinear(world.elev, ix, (ix + 1) % cache.W, iy * cache.W,
                Math.min(iy + 1, cache.H - 1) * cache.W, gx - ix, gy - iy);
            return base + INV_DELTA_QUANT * chunk.deltaH[(v % CORE_SIZE) * CORE_SIZE + u % CORE_SIZE];
        };
        const z0 = height(x, y), z1 = height(nx, ny);
        if (Math.min(z0, z1) < 4 || z1 - z0 > 0.75) return;
        const plain = Math.max(0, 1 - Math.abs(z1 - z0) / (0.006 * length));
        const runoff = pack.localRunoff instanceof Uint8Array
            ? 18 * Math.expm1(pack.localRunoff[cell] * Math.log(101) / 255) : pack.localRunoff[cell] * 300;
        const wet = Math.min(1, Math.sqrt(Math.max(0, runoff) / 420));
        const alluvium = (pack.aggradation?.[cell] ?? 0) / (pack.aggradation instanceof Uint8Array ? 255 : 1);
        const rock = Math.max(0, Math.min(1.3, world.erodibility?.[cell] ?? 1));
        const mobility = plain * wet * rock * (0.65 + 0.45 * alluvium) * Math.min(1, rank / 135);
        if (!(mobility > 0.08)) return;
        // Spatially fixed bank resistance seeds weak asymmetry. Advance
        // through a fixed geomorphic interval, independent of calendar or LOD.
        // The packed P2 knots already carry the world's seed. A restored
        // block must survive a new renderer seed, including after import.
        let salt = rank;
        for (let k = a; k <= b; k += 8) {
            salt = Math.imul(salt ^ l[k], 16777619);
            salt = Math.imul(salt ^ l[k + 1], 16777619);
        }
        const seed = hash2i(id, next, salt);
        const iterations = Math.min(23, Math.floor(mobility * (2 + 29 * seed ** 4)));
        if (iterations < 2) return;
        const path = new Float64Array(34), velocity = new Float64Array(34), turn = new Float64Array(17);
        const bank = hash2i(next, id, salt), side = bank < 0.5 ? -1 : 1;
        const centre = 6 + 4 * hash2i(id, next, salt ^ 0x1642);
        const spread = 2.2 + 1.5 * Math.abs(bank * 2 - 1);
        for (let k = 0; k <= 16; k++) {
            const t = (k - centre) / spread;
            const bias = k > 1 && k < 15 ? side * Math.exp(-t * t) * 0.05 * Math.min(1, mobility) : 0;
            path[2 * k] = (l[a + 2 * k] - l[a]) * scale * cos - dy * bias;
            path[2 * k + 1] = (l[a + 2 * k + 1] - l[a + 1]) * scale + dx * bias;
        }
        let abandon = 0, rejoin = 0;
        const neck = Math.min(0.10 * length, Math.max(3 * radius, length * 0.018));
        for (let step = 0; step < iterations; step++) {
            for (let i = 2; i < 32; i += 2) {
                const ax = path[i] - path[i - 2], ay = path[i + 1] - path[i - 1];
                const bx = path[i + 2] - path[i], by = path[i + 3] - path[i + 1];
                turn[i / 2] = (ay * bx - ax * by) / Math.max(1, Math.sqrt((ax * ax + ay * ay) * (bx * bx + by * by)));
            }
            let upstream = 0;
            for (let k = 2; k < 15; k++) {
                const i = k * 2;
                const ax = path[i] - path[i - 2], ay = path[i + 1] - path[i - 1];
                const bx = path[i + 2] - path[i], by = path[i + 3] - path[i + 1];
                const span = Math.max(1, Math.hypot(ax + bx, ay + by));
                // Curvature-driven outer-bank erosion with downstream lag.
                // Local curvature regularises short waves. Tangential motion
                // redistributes nodes without moving the two anchors.
                upstream = 0.15 * upstream + 0.85 * (turn[k - 1] + 2 * turn[k] + turn[k + 1]) * 0.25;
                const normal = 0.023 * length * Math.tanh(5 * (upstream - 0.45 * turn[k])) * Math.min(1, k / 4, (16 - k) / 4);
                const along = 0.3 * (Math.hypot(bx, by) - Math.hypot(ax, ay));
                velocity[i] = ((ax + bx) * along - (ay + by) * normal) / span;
                velocity[i + 1] = ((ay + by) * along + (ax + bx) * normal) / span;
            }
            for (let i = 4; i < 30; i++) path[i] += velocity[i];
            // A cutoff needs two non-adjacent, opposing limbs close enough
            // to breach. Project onto the other limb so coarse knots cannot
            // miss a short neck between samples.
            if (step < 6) continue;
            let closest = neck * neck;
            for (let i = 4; i <= 28; i += 2) for (let k = 4; k <= 26; k += 2) {
                if (Math.abs(k + 1 - i) < 9) continue;
                const vx = path[k + 2] - path[k], vy = path[k + 3] - path[k + 1];
                if (vx * (path[i + 2] - path[i - 2]) + vy * (path[i + 3] - path[i - 1]) >= 0) continue;
                const ex = path[i] - path[k], ey = path[i + 1] - path[k + 1];
                const t = Math.min(1, Math.max(0, (ex * vx + ey * vy) / (vx * vx + vy * vy || 1)));
                const d = (ex - t * vx) ** 2 + (ey - t * vy) ** 2;
                if (d >= closest) continue;
                const other = k + (t > 0.5 ? 2 : 0);
                abandon = Math.min(i, other);
                rejoin = Math.max(i, other);
                closest = d;
            }
            if (abandon) break;
        }
        let lake: Float64Array | undefined, channel = path, lakeMiddle = 0;
        if (abandon) {
            // Leave dry plugs on both banks and retain the actual former arc.
            if (curvesCross(path, abandon + 2, rejoin)) return;
            lake = path.slice(abandon + 2, rejoin);
            // A breach has only two knots. Keep the original fixed-size
            // samples for compatibility, without pinching the new tangent
            // against the closely spaced placeholders along the bridge.
            channel = new Float64Array(path.length - lake.length);
            channel.set(path.subarray(0, abandon + 2));
            channel.set(path.subarray(rejoin), abandon + 2);
            for (let i = abandon + 2; i < rejoin; i += 2) {
                const f = (i - abandon) / (rejoin - abandon);
                for (let axis = 0; axis < 2; axis++)
                    path[i + axis] = (1 - f) * path[abandon + axis] + f * path[rejoin + axis];
            }
        }
        if (curvesCross(path, 0, path.length)) return;
        // Stay inside the frozen corridor. Reject a diversion into a fixed
        // Hydro bed, sea or lake rather than punching through the boundary.
        function allowed(u: number, v: number): boolean {
            const gx = u / (256 * SUB), gy = v / (256 * SUB);
            if (gx < 0 || gx >= cache.W || gy < 0 || gy >= cache.H) return false;
            const c = Math.floor(gy) * cache.W + Math.floor(gx);
            return world.elev[c] > 0 && !world.lake?.[c] && !cache.valleyKit?.bed?.(gx, gy);
        }
        if (lake) for (let i = 0; i < lake.length; i += 2) {
            const k = a + abandon + 2 + i;
            if (Math.abs(l[a] + lake[i] / (scale * cos) - l[k]) > 128 ||
                Math.abs(l[a + 1] + lake[i + 1] / scale - l[k + 1]) > 128) return;
        }
        for (let i = 4; i < 30; i += 2) {
            const u = l[a] + path[i] / (scale * cos), v = l[a + 1] + path[i + 1] / scale;
            if (Math.abs(u - l[a + i]) > 128 || Math.abs(v - l[a + i + 1]) > 128 || !allowed(u, v)) return;
            velocity[i] = u;
            velocity[i + 1] = v;
        }
        const { line: active, middle } = roundChannel(channel, radius);
        if (curvesCross(active, 0, active.length)) return;
        if (lake) {
            ({ line: lake, middle: lakeMiddle } = roundChannel(lake, radius));
            if (curvesCross(lake, 0, lake.length) || curvesCross(active, 0, active.length, lake)) return;
            // Recheck both banks after interpolation. A chord between two
            // valid knots can still pass too close to the active channel.
            const gap = (2.6 * radius) ** 2;
            for (let i = 0; i < lake.length; i += 2)
                if (curveDistance2(active, 0, active.length, lake[i], lake[i + 1]) < gap) return;
            for (let i = 0; i < active.length; i += 2)
                if (curveDistance2(lake, 0, lake.length, active[i], active[i + 1]) < gap) return;
        }
        function project(p: Float64Array): Float32Array | undefined {
            const line = new Float32Array(p.length);
            for (let i = 0; i < p.length; i += 2) {
                line[i] = l[a] + p[i] / (scale * cos);
                line[i + 1] = l[a + 1] + p[i + 1] / scale;
                if (!allowed(line[i], line[i + 1])) return;
            }
            return line;
        }
        const curve = project(active), pond = lake && project(lake);
        if (!curve || (lake && !pond)) return;
        l.set(velocity.subarray(4, 30), a + 4);
        l[j + 1] = Math.min(1, mobility);
        (chunk.curves ??= new Map()).set(j, curve);
        const survey = chunk.meanders ??= { bends: 0, cutoffs: 0 };
        const point = (p: Float32Array, i: number) => ({ gx: p[i] / (256 * SUB), gy: p[i + 1] / (256 * SUB) });
        survey.bends++;
        if (pond) {
            (chunk.oxbows ??= new Map()).set(j, pond);
            survey.cutoffs++;
            survey.oxbow ??= point(pond, lakeMiddle);
        }
        survey.bend ??= point(curve, middle);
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
        if (!lines.length) return;
        // Reserve 8 cells on each side (knots extend at most 4, banks at most 2).
        // A page covers 8x8 cells. Only occupied pages need per-cell list heads.
        const pages = new Uint32Array(BED_COLS * BED_COLS);
        const rects = new Uint16Array(knots.length / STORED_STRIDE * 4);
        let pageCount = 0, linkCount = 0, cursor = 0;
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
            }
            migrateBend(cache, chunk, j, id, knots[src + 1]);
            const old = chunk.oxbows?.get(j);
            const curve = chunk.curves?.get(j), active = curve ?? lines;
            for (let k = curve ? 0 : j + 5, end = curve ? curve.length : j + STRIDE; k < end; k += 2) {
                const u = active[k] / 256 - left, v = active[k + 1] / 256 - top;
                xmin = Math.min(xmin, u); xmax = Math.max(xmax, u);
                ymin = Math.min(ymin, v); ymax = Math.max(ymax, v);
            }
            if (old) for (let k = 0; k < old.length; k += 2) {
                const u = old[k] / 256 - left, v = old[k + 1] / 256 - top;
                xmin = Math.min(xmin, u); xmax = Math.max(xmax, u);
                ymin = Math.min(ymin, v); ymax = Math.max(ymax, v);
            }
            const radius = Math.max(lines[j + 4] / 256, valleyWidth(lines[j + 2]));
            const x0 = Math.floor(xmin - radius) + 8, x1 = Math.floor(xmax + radius) + 8;
            const y0 = Math.floor(ymin - radius) + 8, y1 = Math.floor(ymax + radius) + 8;
            rects[cursor++] = x0; rects[cursor++] = x1;
            rects[cursor++] = y0; rects[cursor++] = y1;
            linkCount += (x1 - x0 + 1) * (y1 - y0 + 1);
            for (let row = y0 >> 3; row <= (y1 >> 3); row++)
                for (let col = x0 >> 3; col <= (x1 >> 3); col++) {
                    const page = row * BED_COLS + col;
                    if (!pages[page]) pages[page] = 1 + 64 * pageCount++;
                }
        }
        const heads = new Uint32Array(1 + pageCount * 64), links = new Uint32Array(2 * linkCount + 2);
        // Insert in reverse so overlapping tributaries are visited in their original order.
        let link = 2;
        for (let i = cursor - 4; i >= 0; i -= 4) {
            for (let row = rects[i + 2]; row <= rects[i + 3]; row++)
                for (let col = rects[i]; col <= rects[i + 1]; col++) {
                    const cell = bedCell(pages, col, row);
                    links[link] = i / 4 * STRIDE;
                    links[link + 1] = heads[cell];
                    heads[cell] = link;
                    link += 2;
                }
        }
        chunk.beds = { pages, heads, links };
    }

    const BED_COLS = (CORE_SIZE + 16) / 8;
    function bedCell(pages: Uint32Array, col: number, row: number): number {
        const page = pages[(row >> 3) * BED_COLS + (col >> 3)];
        return page ? page + (row & 7) * 8 + (col & 7) : 0;
    }
    function valleyWidth(rank: number): number {
        return 1 + Math.min(1, rank / 190);
    }

    function curveDistance2(
        l: Float32Array | Float64Array, start: number, end: number, x: number, y: number, cos = 1
    ): number {
        let distance2 = Infinity;
        for (let k = start; k < end - 2; k += 2) {
            const dx = (l[k + 2] - l[k]) * cos, dy = l[k + 3] - l[k + 1];
            const px = (x - l[k]) * cos, py = y - l[k + 1];
            const t = Math.max(0, Math.min(1, (dx * px + dy * py) / (dx * dx + dy * dy || 1)));
            distance2 = Math.min(distance2, (px - t * dx) ** 2 + (py - t * dy) ** 2);
        }
        return distance2;
    }
    function localBedDepth(chunk: MesoChunk, x: number, y: number, ground: number, totalY: number, profile?: MesoSample): number {
        const beds = chunk.beds;
        if (!beds) return 0;
        const col = Math.floor(x) - chunk.cx * CORE_SIZE + 8, row = Math.floor(y) - chunk.cy * CORE_SIZE + 8;
        let link = beds.heads[bedCell(beds.pages, col, row)];
        if (!link) return 0;
        const l = chunk.lines;
        let depth = 0, fill = 0, cos = 0;
        for (; link; link = beds.links[link + 1]) {
            const j = beds.links[link], radius = l[j + 4];
            const curve = l[j + 1] ? chunk.curves?.get(j) : undefined, active = curve ?? l;
            const first = curve ? 0 : j + 5, end = curve ? curve.length : j + STRIDE;
            const distance2 = curveDistance2(active, first, end, x * 256, y * 256);
            const f = Math.max(0, 1 - distance2 / (radius * radius));
            let cut = f * f * l[j + 3] / 100;
            if (l[j] > 0) {
                // The stored width describes the whole valley, not the wetted
                // thalweg. Concentrate the incision under the bankfull channel.
                const width = l[j] * 2.5;
                cos ||= Math.max(0.15, Math.sin(Math.PI * y / totalY));
                const local = distance2 < (2.1 * width / cos) ** 2
                    ? curveDistance2(active, first, end, x * 256, y * 256, cos) : Infinity;
                const bed = Math.max(0, 1 - local / (width * width));
                cut = 0.75 * cut + 0.25 * bed * bed * l[j + 3] / 100;
                const mobility = l[j + 1];
                if (mobility) {
                    // Reduce local relief on the active floodplain. Sediment
                    // fills hollows and builds low levees outside the channel.
                    const plain = Math.max(0, 1 - distance2 / (4 * radius * radius));
                    const bank = Math.max(0, 1 - Math.abs(Math.sqrt(local) / width - 1.1));
                    const level = mobility * plain * plain * Math.max(-1.5, Math.min(2, 0.55 * ground));
                    fill = Math.max(fill, 0.65 * mobility * bank + Math.max(0, -level));
                    cut += Math.max(0, level);
                    const lake = chunk.oxbows?.get(j);
                    if (lake) {
                        const d2 = curveDistance2(lake, 0, lake.length, x * 256, y * 256, cos);
                        const basin = Math.max(0, 1 - d2 / (width * width));
                        cut += Math.min(3, l[j + 3] / 250) * basin * basin;
                    }
                }
            }
            depth = Math.max(depth, cut);
            if (profile && profile.valleyProfile !== undefined) {
                // A broad valley follows the same spline as its narrow riverbed. At
                // junctions the deepest connected reach wins, so depth never stacks.
                const rank = l[j + 2], width = 256 * valleyWidth(rank);
                if (distance2 >= width * width) continue;
                const t = 1 - Math.sqrt(distance2) / width;
                const strength = Math.min(1, rank / 180);
                profile.valleyProfile = Math.max(profile.valleyProfile, strength * t * t * (2 - t));
            }
        }
        return depth - fill;
    }

    // Evaluate the frozen cross-section once. Overlapping tributaries take the
    // deepest profile, never the sum. Adjacent owners cover banks across a face.
    function bedDepth(cache: MesoCache, x: number, y: number, ground: number, profile?: MesoSample): number {
        const cx = Math.floor(x / CORE_SIZE), cy = Math.floor(y / CORE_SIZE);
        let depth = -Infinity;
        // Broad banks can extend another subcell beyond the narrow bed across a chunk face.
        const reach = profile?.valleyProfile !== undefined ? 4 : 3;
        const x0 = x - cx * CORE_SIZE < reach ? cx - 1 : cx;
        const x1 = Math.min(cache.totalSubX, (cx + 1) * CORE_SIZE) - x < reach ? cx + 1 : cx;
        const y0 = cy && y - cy * CORE_SIZE < reach ? cy - 1 : cy;
        const y1 = cy + 1 < cache.chunksY && (cy + 1) * CORE_SIZE - y < reach ? cy + 1 : cy;
        for (let b = y0; b <= y1; b++) for (let a = x0; a <= x1; a++) {
            const col = wrapCoord(a, cache.chunksX);
            const chunk = getChunk(cache, col, b);
            const u = x + (a < 0 ? cache.totalSubX : a >= cache.chunksX ? -cache.totalSubX : 0);
            const local = localBedDepth(chunk, u, y, ground, cache.totalSubY, profile);
            if (local) depth = Math.max(depth, local);
        }
        return depth === -Infinity ? 0 : depth;
    }

    // Helpers only see immutable inputs. The renderer owns the LRU, saved river
    // layer and snapshot revision, and publishes a result only on actual demand.
    interface ChunkResult { chunk: MesoChunk; block: RiverBlock }
    interface ChunkInputs {
        // Private, single-use handoff for the first cold demand only.
        startup?: MessagePort;
        module?: WebAssembly.Module | undefined;
        world: MesoWorldInput;
        pack: MesoGeomorphPack;
        valleys: object | null;
        options: MesoCacheOptions;
    }
    type Region = { x0: number; y0: number; s: number; w: number; h: number; pad?: number };
    type HelperPort = {
        onmessage: (event: MessageEvent<ChunkInputs | number>) => void;
        postMessage(data: ChunkResult | null, transfers?: Transferable[]): void;
    };
    function serveChunks(
        port: HelperPort, load: () => Promise<{ instance: unknown }>,
        restore: (w: number, h: number, snapshot: object) => MesoValleyKit
    ): void {
        let ready: Promise<MesoCache>;
        let startup: MessagePort | undefined;
        port.onmessage = async ({ data }) => {
            if (typeof data !== 'number') {
                const { world, pack, valleys, options } = data;
                startup = data.startup;
                const loaded = data.module ? WebAssembly.instantiate(data.module).then(instance => ({ instance })).catch(load) : load();
                ready = loaded.then(({ instance }) => {
                    if (!bindMesoErode(instance)) throw Error('meso kernel unavailable');
                    return createCache(world, pack, valleys && restore(world.W, world.H, valleys), options);
                });
                ready.catch(() => port.postMessage(null));
                return;
            }
            try {
                const gate = startup;
                startup = undefined;
                if (gate) {
                    // The renderer can reclaim a demand before this helper starts.
                    // Never construct an abandoned block, even if its request was delayed.
                    const granted = await new Promise<boolean>(resolve => {
                        gate.onmessage = event => resolve(event.data === true);
                        gate.postMessage(data);
                    });
                    gate.close();
                    if (!granted) return;
                }
                // Instantiation began on the input message. Let it overlap the
                // cold claim rather than waiting for two serial round trips.
                const cache = await ready;
                const steps = buildChunk(cache, data % cache.chunksX, Math.floor(data / cache.chunksX));
                let step = steps.next();
                while (!step.done) step = steps.next();
                const { chunk, block } = step.value;
                if (!isWasmBound()) return port.postMessage(null);
                port.postMessage(step.value, [chunk.deltaH.buffer, chunk.order.buffer, chunk.channel.buffer,
                    chunk.step.buffer, block.ground.buffer, block.lines.buffer]);
            } catch {
                port.postMessage(null);
            }
        };
    }

    interface HelperPool {
        startup?: { port: MessagePort; key: number; expired: boolean; timer?: ReturnType<typeof setTimeout> } | undefined;
        cache: MesoCache;
        owner: object;
        helpers: Worker[];
        running: Set<number>;
        busy: Set<Worker>;
        expand?: (() => void) | undefined;
        predictions: WeakMap<Region, number[]>;
        ready: Map<number, ChunkResult>;
        local: number;
        waiting?: { key: number; owner: object; wake: (ready: boolean) => void; timeout: ReturnType<typeof setTimeout> } | undefined;
        last: Map<Worker, number>;
        timer?: ReturnType<typeof setTimeout>;
    }
    let pool: HelperPool | undefined;
    let parallel: { spawn: () => Worker; regions: (owner: object) => Region[]; count: number; wake: ((ready: boolean) => void) | undefined; compiled?: (() => WebAssembly.Module | undefined) | undefined } | undefined;
    const stats = { started: 0, sent: 0, used: 0, local: 0, failed: 0, inputBytes: 0, joined: 0, timedOut: 0, adjacent: 0, reclaimed: 0, rescued: 0 };
    function takeParallelStats(): typeof stats {
        const result = { ...stats };
        stats.started = stats.sent = stats.used = stats.local = stats.failed = stats.inputBytes = stats.joined = stats.timedOut = stats.adjacent = stats.reclaimed = stats.rescued = 0;
        return result;
    }
    function enableParallel(spawn: () => Worker, regions: (owner: object) => Region[], cores: number, wake?: (ready: boolean) => void,
        compiled?: () => WebAssembly.Module | undefined): void {
        if (cores >= 6) parallel = { spawn, regions, wake, compiled, count: cores >= 16 && wake ? 4 : cores >= 12 ? 3 : cores >= 10 ? 2 : 1 };
    }
    function stopPool(p: HelperPool, failed = false): void {
        if (p !== pool) return;
        pool = undefined;
        resumeWaiting(p);
        clearTimeout(p.timer);
        clearTimeout(p.startup?.timer);
        p.startup?.port.close();
        for (const worker of p.helpers) worker.terminate();
        if (failed) {
            stats.failed++;
            parallel = undefined;
        }
    }
    function resumeWaiting(p: HelperPool, ready = false): void {
        const waiting = p.waiting;
        if (!waiting) return;
        clearTimeout(waiting.timeout);
        p.waiting = undefined;
        // Only the requested result can use a priority continuation.
        // A timeout, cancellation or failed helper must take a normal turn.
        waiting.wake(ready);
    }

    // Only predict land within the part of the block that intersects this tile.
    // A missed prediction never suppresses demand sampling (including small islands).
    function likelyLand(cache: MesoCache, left: number, right: number, top: number, bottom: number): boolean {
        const { W, H, world } = cache;
        const start = Math.floor(left) - 1, end = Math.ceil(right) + 1;
        for (let y = Math.max(0, Math.floor(top) - 1); y < Math.min(H, Math.ceil(bottom) + 1); y++) {
            for (let x = start; x < end; x++) {
                if (world.elev[y * W + wrapCoord(x, W)] > 0) return true;
            }
        }
        return false;
    }

    function predictChunks(cache: MesoCache, { x0, y0, w, h, s, pad = 0 }: Region): number[] {
        const candidates: number[] = [];
        // Include illumination padding and subcell interpolation at the seam.
        const km = s * (cache.world.cellKm || 36);
        if (!(km > 0 && km < 4.5)) return candidates;
        const radius = km < 2.5 ? Math.min(18, Math.max(2, Math.round(1.35 / km))) : 0;
        const margin = Math.max(pad, 2 * radius + 1) * s + 5 / SUB;
        const top = Math.max(0, Math.floor((y0 - margin) / CHUNK_CELLS));
        const bottom = Math.min(cache.H, y0 + h * s + margin);
        for (let cy = top; cy * CHUNK_CELLS < bottom; cy++) {
            for (let x = Math.floor((x0 - margin) * SUB) / SUB; x < x0 + w * s + margin;) {
                const wx = wrapCoord(x, cache.W);
                const cx = Math.floor(wx / CHUNK_CELLS);
                const key = cy * cache.chunksX + cx;
                const span = Math.min((cx + 1) * CHUNK_CELLS, cache.W) - wx;
                if (km < 0.7 || likelyLand(cache, wx, wx + Math.min(span, x0 + w * s + margin - x),
                        Math.max(cy * CHUNK_CELLS, y0 - margin), Math.min((cy + 1) * CHUNK_CELLS, bottom)))
                    candidates.push(key);
                x += span;
            }
        }
        return candidates;
    }

    // Land-heavy chunks spend longer in erosion. Sample a sparse grid for
    // scheduling only; missing small islands here never drops a candidate.
    function chunkLoad(cache: MesoCache, key: number): number {
        const x0 = key % cache.chunksX * CHUNK_CELLS;
        const y0 = Math.floor(key / cache.chunksX) * CHUNK_CELLS;
        let land = 0;
        for (let y = y0 + 2; y < y0 + CHUNK_CELLS; y += 4) {
            const row = Math.min(cache.H - 1, y) * cache.W;
            for (let x = x0 + 2; x < x0 + CHUNK_CELLS; x += 4)
                if (cache.world.elev[row + x % cache.W] > 0) land++;
        }
        return land;
    }

    function scheduleChunks(p: HelperPool, demand?: number): void {
        if (p !== pool || !parallel || (!p.expand && p.busy.size === p.helpers.length)) return;
        const { cache } = p;
        const keys = new Map<number, number>();
        let rank = 0;
        if (demand !== undefined) keys.set(demand, rank);
        for (const region of demand === undefined ? parallel.regions(p.owner) : []) {
            // Requests are immutable for the lifetime of a strip job. Only
            // cache geometric candidates, never availability or queue order.
            let candidates = p.predictions.get(region);
            if (!candidates) {
                candidates = predictChunks(cache, region);
                p.predictions.set(region, candidates);
            }
            for (const key of candidates) {
                if (key === p.local || cache.chunks.has(key) || p.running.has(key)) continue;
                if (!keys.has(key)) keys.set(key, rank);
            }
            rank++;
        }
        if (!keys.size) return;
        for (const key of p.ready.keys()) {
            // The fallback key was excluded above to avoid redispatch.
            // Preserve its late result for the next local slice even at capacity.
            if (!keys.delete(key) && key !== p.local && p.ready.size >= 10) p.ready.delete(key);
        }
        // Scale out only for a visible backlog. Keep the next block on the
        // render thread's queue, where it can still be cancelled or reordered.
        if (p.expand && keys.size >= 5 && p.ready.size + p.running.size < 8) {
            const expand = p.expand;
            p.expand = undefined;
            try { expand(); } catch { /* The original three helpers are sufficient. */ }
        }
        for (const worker of p.helpers) {
            if (p.busy.has(worker) || p.ready.size + p.running.size >= 12) continue;
            // Start expensive dependencies early on whichever helper is free.
            // While the renderer is asleep, a heavy successor may overtake a
            // cheap fringe block. An explicit demand always runs alone.
            const first = keys.entries().next().value;
            if (!first) break;
            const [head, priority] = first;
            const last = p.last.get(worker);
            // During a cold wait, reduce the next tile's penalty only when
            // it directly follows the current tile's last unassigned block.
            // Other candidates keep the usual locality and ordering scores.
            const cold = priority === 0 && !cache.chunks.size && p.helpers.length >= 3;
            let key = head, best = -Infinity, adjacent = false, examined = 0;
            for (const [candidate, position] of keys) {
                const later = position !== priority;
                if (later && (!p.waiting || position !== priority + 1)) break;
                let near = false;
                if (last !== undefined) {
                    const dx = Math.abs(candidate % cache.chunksX - last % cache.chunksX);
                    const dy = Math.abs(Math.floor(candidate / cache.chunksX) - Math.floor(last / cache.chunksX));
                    near = dy + Math.min(dx, cache.chunksX - dx) === 1;
                }
                // The land score spans 0..16. A shared halo covers about a
                // third of the padded block. Preserve scan order on ties.
                const penalty = cold && examined === 1 ? 1 : 6;
                const score = chunkLoad(cache, candidate) + (near ? 5 : 0) - 2 * examined - (later ? penalty : 0);
                if (score > best) { key = candidate; adjacent = near; best = score; }
                if (++examined >= p.helpers.length) break;
            }
            if (adjacent) stats.adjacent++;
            keys.delete(key);
            p.running.add(key);
            p.busy.add(worker);
            worker.onmessage = ({ data }: MessageEvent<ChunkResult | null>) => {
                if (p !== pool) return;
                if (!data || data.chunk.cy * cache.chunksX + data.chunk.cx !== key) return stopPool(p, true);
                p.running.delete(key);
                p.busy.delete(worker);
                p.last.set(worker, key);
                // A timeout may have started a sliced local build. Its next slice
                // can still adopt this complete result instead of finishing twice.
                if (!cache.chunks.has(key)) p.ready.set(key, data);
                if (p.waiting?.key === key) resumeWaiting(p, p.ready.has(key));
                scheduleChunks(p);
            };
            stats.sent++;
            try { worker.postMessage(key); } catch { stopPool(p, true); return; }
        }
    }
    function reclaimDemand(p: HelperPool, key: number): void {
        if (p !== pool || p.waiting?.key !== key) return;
        stats.timedOut++;
        p.local = key;
        resumeWaiting(p);
    }

    // A stalled startup is distinct from expensive erosion. Give the first
    // helper a bounded time to claim its job; once claimed, keep the full
    // computation timeout. No extra thread, polling or second result queue.
    function startColdHelper(p: HelperPool, worker: Worker, inputs: ChunkInputs, key: number): void {
        if (!G.MessageChannel) return worker.postMessage(inputs);
        const { port1, port2 } = new G.MessageChannel();
        p.startup = { port: port1, key, expired: false };
        const startup = p.startup;
        port1.onmessage = ({ data }: MessageEvent<unknown>) => {
            if (p !== pool || p.startup !== startup) return;
            if (data !== key) return stopPool(p, true);
            clearTimeout(startup.timer);
            p.startup = undefined;
            port1.postMessage(!startup.expired);
            port1.close();
            if (startup.expired) {
                // The declined job produces no reply. Release exactly its slot.
                p.running.delete(key);
                p.busy.delete(worker);
                stats.reclaimed++;
                scheduleChunks(p);
            }
        };
        worker.postMessage({ ...inputs, startup: port2 }, [port2]);
    }

    function pickFields<T extends object>(source: T, fields: (keyof T)[]): Partial<T> {
        const out: Partial<T> = {};
        for (const key of fields) if (source[key] !== undefined) out[key] = source[key];
        return out;
    }
    function prefetch(cache: MesoCache, owner: object, key: number): ChunkResult | undefined {
        if (!parallel || cache.baseElevAt || !isWasmBound() || (cache.valleyKit && !cache.valleyKit.snapshot)) return;
        if (pool && pool.cache !== cache) stopPool(pool);
        if (!pool) {
            if (!parallel.regions(owner).length) return;
            const { W, H, elev } = cache.world;
            const pack = pickFields<MesoGeomorphPack>(cache.geomorphPack ?? {}, ['strike', 'strikeCos2',
                'strikeSin2', 'tectonicActivity', 'localRunoff', 'orographicWet', 'aggradation']);
            if (cache.geomorphPack?.fans instanceof Float32Array) pack.fans = cache.geomorphPack.fans;
            const inputs: ChunkInputs = {
                module: parallel.compiled?.(),
                world: { W, H, elev, ...pickFields(cache.world, ['cellKm', 'qth', 'erodibility', 'lake', 'lakeLv', 'down', 'q']) },
                pack,
                valleys: cache.valleyKit?.snapshot?.() ?? null,
                options: { ...cache.erodeOpts, seed: cache.seed }
            };
            const buffers = new Set<ArrayBufferLike>();
            for (const group of [inputs.world, inputs.pack, inputs.valleys ?? {}])
                for (const v of Object.values(group)) if (ArrayBuffer.isView(v)) buffers.add(v.buffer);
            let bytes = 0;
            for (const buffer of buffers) bytes += buffer.byteLength;
            const count = Math.min(3, parallel.count, Math.floor(128 * 1024 * 1024 / bytes));
            if (!count) return;
            const p: HelperPool = { cache, owner, helpers: [], running: new Set(), busy: new Set(), predictions: new WeakMap(), ready: new Map(), last: new Map(), local: key };
            pool = p;
            const spawn = parallel.spawn;
            const addHelper = (): void => {
                const worker = spawn();
                worker.onerror = (e) => { e.preventDefault(); stopPool(p, true); };
                worker.onmessageerror = () => stopPool(p, true);
                try {
                    if (!p.helpers.length && count === 3 && parallel?.wake)
                        startColdHelper(p, worker, inputs, key);
                    else worker.postMessage(inputs);
                } catch (error) {
                    worker.terminate();
                    throw error;
                }
                p.helpers.push(worker);
                stats.inputBytes += bytes;
                stats.started++;
            };
            try {
                for (let i = 0; i < count; i++) {
                    addHelper();
                    // Start the visible block before cloning the next two input
                    // sets. Only then admit predicted neighbours to the pool.
                    if (i === 0 && count === 3 && parallel.wake) {
                        p.local = -1;
                        scheduleChunks(p, key);
                        if (p !== pool) return;
                    }
                }
                if (count === 3 && parallel.wake) {
                    // Reserve input headroom for the coast worker and scratch arrays.
                    if (parallel.count === 4 && bytes * 4 <= 96 * 1024 * 1024) p.expand = addHelper;
                    scheduleChunks(p);
                    if (p !== pool) return;
                }
            } catch {
                stopPool(p, true);
                return;
            }
        }
        const p = pool;
        clearTimeout(p.timer);
        p.timer = setTimeout(() => stopPool(p), 15000);
        p.owner = owner;
        // Join an in-flight build without polling. Synchronous exports still run locally.
        // If a child stops responding the next slice takes the local path.
        if (parallel.wake && p.helpers.length > 1 && p.local !== key && p.running.has(key) &&
            !(p.startup?.key === key && p.startup.expired)) {
            p.local = -1;
            if (!p.waiting || p.waiting.owner !== owner || p.waiting.key !== key) {
                if (p.waiting) clearTimeout(p.waiting.timeout);
                const timeout = setTimeout(() => {
                    if (p !== pool || p.waiting?.timeout !== timeout) return;
                    // A slow reply under contention is not a worker failure. Stop waiting
                    // for this demand only, retaining the other workers and completed blocks.
                    reclaimDemand(p, key);
                }, 1500);
                p.waiting = { key, owner, wake: parallel.wake, timeout };
                const startup = p.startup;
                if (startup?.key === key && startup.timer === undefined && !startup.expired) {
                    startup.timer = setTimeout(() => {
                        delete startup.timer;
                        if (p.startup !== startup || p.waiting?.key !== key) return;
                        startup.expired = true;
                        reclaimDemand(p, key);
                    }, 500);
                }
                stats.joined++;
            }
            throw pausedChunk;
        }
        p.local = key;
        const result = p.ready.get(key);
        p.ready.delete(key);
        scheduleChunks(p);
        if (result) stats.used++;
        else stats.local++;
        return result;
    }

    // Suspend only a cache miss. The job owns the continuation, so cancelling
    // the job drops it without leaving a partial result in the renderer LRU.
    const pausedChunk = Symbol('pausedChunk');
    const pendingBuilds = new WeakMap<object, {
        cache: MesoCache; version: number; cx: number; cy: number; steps: Generator<void, ChunkResult>;
    }>();

    function sampleSlice(cache: MesoCache, owner: object, deadline: number, sample: () => void): boolean {
        // A cache hit can still advance the visible queue by one tile.
        if (pool?.cache === cache) {
            if (pool.waiting) {
                // More submissions may wake the scheduler before the result arrives.
                if (pool.waiting.owner === owner) return false;
                clearTimeout(pool.waiting.timeout);
                pool.waiting = undefined;
            }
            pool.owner = owner;
            scheduleChunks(pool);
        }
        const prior = cache.slice;
        cache.slice = { owner, deadline };
        try {
            const pending = pendingBuilds.get(owner);
            if (pending) {
                if (pending.cache === cache && pending.version === cache.padVersion) {
                    getChunk(cache, pending.cx, pending.cy);
                    if (performance.now() >= deadline) return false;
                } else pendingBuilds.delete(owner);
            }
            sample();
            return true;
        } catch (error) {
            if (error === pausedChunk) return false;
            throw error;
        } finally {
            flushChunkOrder(cache);
            cache.slice = prior;
        }
    }

    function getChunk(cache: MesoCache, cx: number, cy: number): MesoChunk {
        const recent = cache.recent;
        if (recent?.cx === cx && recent.cy === cy) return recent;
        // The 4x4 footprint can alternate between two owners many times per pixel.
        // Keep their order locally until a third access or the end of the slice.
        const slice = cache.slice;
        if (!slice) return lookupChunk(cache, cx, cy);
        const neighbour = slice.neighbour;
        if (neighbour?.cx === cx && neighbour.cy === cy) {
            slice.neighbour = recent;
            slice.swapped = !slice.swapped;
            return (cache.recent = neighbour);
        }
        flushChunkOrder(cache);
        const next = lookupChunk(cache, cx, cy);
        slice.neighbour = recent;
        return next;
    }

    function flushChunkOrder(cache: MesoCache): void {
        const slice = cache.slice, recent = cache.recent;
        if (!slice?.swapped || !recent) return;
        const key = recent.cy * cache.chunksX + recent.cx;
        cache.chunks.delete(key);
        cache.chunks.set(key, recent);
        slice.swapped = false;
    }

    function lookupChunk(cache: MesoCache, cx: number, cy: number): MesoChunk {
        const key = cy * cache.chunksX + cx;
        const existing = cache.chunks.get(key);
        if (existing) {
            // Refresh LRU order
            cache.chunks.delete(key);
            cache.chunks.set(key, existing);
            return (cache.recent = existing);
        }
        const slice = cache.slice;
        const pending = slice && pendingBuilds.get(slice.owner);
        if (slice && pending) pendingBuilds.delete(slice.owner);
        const arrived = pending && pool?.cache === cache && pool.ready.has(key);
        const ready = slice && (!pending || arrived) && prefetch(cache, slice.owner, key);
        if (ready && pending) stats.rescued++;
        const result = ready || finishChunk(cache, cx, cy, slice, pending?.steps);
        const created = result.chunk;
        if (!cache.layer.blocks[key]) {
            cache.layer.blocks[key] = result.block;
            G.WorldSnapshot?.markMeso?.(cache.world.owner ?? cache.world);
        }
        restoreRivers(cache, created, cache.layer.blocks[key]);
        cache.chunks.set(key, created);
        while (cache.chunks.size > cache.maxChunks) {
            const oldestKey = cache.chunks.keys().next().value;
            if (oldestKey === undefined) break;
            cache.chunks.delete(oldestKey);
        }
        return (cache.recent = created);
    }

    function finishChunk(cache: MesoCache, cx: number, cy: number, slice: MesoCache['slice'],
        pending?: Generator<void, ChunkResult>): ChunkResult {
        const steps = pending ?? buildChunk(cache, cx, cy);
        if (!pending) cache.padVersion++;
        let result = steps.next();
        while (!result.done) {
            if (slice && performance.now() >= slice.deadline) {
                pendingBuilds.set(slice.owner, { cache, version: cache.padVersion, cx, cy, steps });
                throw pausedChunk;
            }
            result = steps.next();
        }
        return result.value;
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

    // Positive cubic B-spline weights soften the D8 routing grid without extrapolating
    // discharge beyond the four sampled cells. Only the terrain detail pass opts in.
    function smoothOrder(a: number, b: number, c: number, d: number, t: number): number {
        const u = 1 - t;
        return (a * u * u * u + b * (4 - 6 * t * t + 3 * t * t * t) +
            c * (4 - 6 * u * u + 3 * u * u * u) + d * t * t * t) / 6;
    }

    function sampleMeso(cache: MesoCache, gx: number, gy: number, out?: MesoSample, heightOnly = false): MesoSample {
        const res: MesoSample = out ?? { deltaH: 0, order: 0, gradX: 0, gradY: 0 };
        if (res.valleyProfile !== undefined) res.valleyProfile = 0;
        const wx = wrapCoord(gx, cache.W);
        const wy = clampY(gy, cache.H);

        const sx = wx * SUB - 0.5;
        const sy = wy * SUB - 0.5;
        const ix0 = Math.floor(sx);
        const iy0 = Math.floor(sy);
        const fx = sx - ix0;
        const fy = sy - iy0;

        // A 4×4 footprint wholly inside one chunk needs one lookup and no edge blending.
        // Keep the exact feathered sampler for seams, poles and partial final chunks.
        const cx = Math.floor(ix0 / CORE_SIZE), cy = Math.floor(iy0 / CORE_SIZE);
        const lx = ix0 - cx * CORE_SIZE, ly = iy0 - cy * CORE_SIZE;
        const border = FEATHER_SUB + (res.valleyProfile !== undefined ? 1 : 0);
        const margin = border + 2;
        const interior = ix0 >= 0 && iy0 >= 0 && lx > border && ly > border &&
            lx + margin < CORE_SIZE && ly + margin < CORE_SIZE &&
            ix0 + margin < cache.totalSubX && iy0 + margin < cache.totalSubY;
        const chunk = interior ? getChunk(cache, cx, cy) : null;
        // At scales above the fine gully threshold, only the elevation is consumed.
        // Across a seam the original feathering and adjacent river owners still apply.
        if (heightOnly && chunk) {
            const z = chunk.deltaH;
            let start = (ly - 1) * CORE_SIZE + lx - 1;
            for (let j = 0; j < 4; j++, start += CORE_SIZE) {
                rows[j] = cubic(z[start] * INV_DELTA_QUANT, z[start + 1] * INV_DELTA_QUANT,
                    z[start + 2] * INV_DELTA_QUANT, z[start + 3] * INV_DELTA_QUANT, fx);
            }
            const cell = Math.floor(wy) * cache.W + Math.floor(wx);
            // The interior test excludes adjacent river owners, including wider banks.
            const ground = cubic(rows[0], rows[1], rows[2], rows[3], fy);
            const cut = cache.world.lake?.[cell] || cache.world.elev[cell] <= 0 ? 0
                : localBedDepth(chunk, wx * SUB, wy * SUB, ground, cache.totalSubY, res);
            res.deltaH = ground - cut;
            res.gradX = res.gradY = res.order = 0;
            if (res.valleyOrder !== undefined) res.valleyOrder = 0;
            return res;
        }
        for (let j = 0; j < 4; j++) {
            if (chunk) {
                const start = (ly + j - 1) * CORE_SIZE + lx - 1;
                for (let i = 0; i < 4; i++) {
                    heights[j * 4 + i] = chunk.deltaH[start + i] * INV_DELTA_QUANT;
                    orders[j * 4 + i] = chunk.order[start + i];
                }
            } else {
                for (let i = 0; i < 4; i++) {
                    sampleSubcellFeathered(cache, ix0 + i - 1, iy0 + j - 1, samplePair);
                    heights[j * 4 + i] = samplePair[0];
                    orders[j * 4 + i] = samplePair[1];
                }
            }
            const k = j * 4;
            rows[j] = cubic(heights[k], heights[k + 1], heights[k + 2], heights[k + 3], fx);
        }
        for (let i = 0; i < 4; i++) cols[i] = cubic(heights[i], heights[i + 4], heights[i + 8], heights[i + 12], fy);
        const cell = Math.floor(wy) * cache.W + Math.floor(wx);
        const ground = cubic(rows[0], rows[1], rows[2], rows[3], fy);
        const cut = cache.world.lake?.[cell] || cache.world.elev[cell] <= 0 ? 0 : bedDepth(cache, wx * SUB, wy * SUB, ground, res);
        res.deltaH = ground - cut;
        res.order = (orders[5] * (1 - fx) + orders[6] * fx) * (1 - fy) + (orders[9] * (1 - fx) + orders[10] * fx) * fy;
        if (res.valleyOrder !== undefined) {
            for (let i = 0; i < 16; i += 4)
                orders[i] = smoothOrder(orders[i], orders[i + 1], orders[i + 2], orders[i + 3], fx);
            res.valleyOrder = smoothOrder(orders[0], orders[4], orders[8], orders[12], fy);
        }
        res.gradX = SUB * 0.5 * ((cols[2] - cols[0]) * (1 - fx) + (cols[3] - cols[1]) * fx);
        res.gradY = SUB * 0.5 * ((rows[2] - rows[0]) * (1 - fy) + (rows[3] - rows[1]) * fy);
        return res;
    }

    function visitStreamChunks(
        cache: MesoCache, x0: number, y0: number, s: number, w: number, h: number,
        sx: number, visit?: (chunk: MesoChunk, x: number, ix: number) => void
    ): void {
        const left = Math.floor((x0 - 2 * sx) * SUB) - 5, right = Math.ceil((x0 + (w + 2) * sx) * SUB) + 5;
        const top = Math.max(0, Math.floor((y0 - 2 * s) * SUB) - 5);
        const bottom = Math.min(cache.totalSubY, Math.ceil((y0 + (h + 2) * s) * SUB) + 5);
        for (let y = Math.floor(top / CORE_SIZE); y * CORE_SIZE < bottom; y++) {
            for (let x = left; x < right;) {
                const ix = wrapCoord(x, cache.totalSubX);
                const chunk = getChunk(cache, Math.floor(ix / CORE_SIZE), y);
                visit?.(chunk, x, ix);
                x += Math.min(CORE_SIZE - ix % CORE_SIZE, cache.totalSubX - ix);
            }
        }
    }

    function prepareStreams(cache: MesoCache, x: number, y: number, s: number, w: number, h: number, sx = s): void {
        visitStreamChunks(cache, x, y, s, w, h, sx);
    }

    // Draw each D8 link once. Maximum coverage keeps joins independent of draw order.
    function streamMask(cache: MesoCache, x0: number, y0: number, s: number, w: number, h: number, sx = s): Uint8Array {
        const mask = new Uint8Array(w * h);
        const km = s * (cache.world.cellKm || 36);
        if (!(km > 0 && km < 0.7 && sx > 0 && Number.isFinite(sx))) return mask;
        const fade = Math.min(1, (0.7 - km) / 0.25);
        const threshold = 36 + 23 * Math.log2(Math.max(1, km / 0.05));
        const unit = 1 / (s * SUB), unitX = 1 / (sx * SUB);
        visitStreamChunks(cache, x0, y0, s, w, h, sx, (chunk, x, ix) => {
            const l = chunk.lines;
            const shift = (x - ix) * unitX - x0 / sx - 0.5;
            for (let j = 0; j < l.length; j += STRIDE) {
                const excess = l[j + 2] - threshold;
                if (excess <= 0) continue;
                const t = Math.min(1, excess / 36), alpha = fade * t * t * (3 - 2 * t);
                const radius = l[j] * unit / 256;
                const cos = Math.max(0.15, Math.sin(Math.PI * l[j + 6] / (256 * cache.totalSubY)));
                const radiusX = l[j] * unitX / (256 * cos);
                const minWidth = 0.8 + Math.min(0.68, excess * 0.005);
                const width = Math.max(minWidth, radius + 0.5), widthX = Math.max(minWidth, radiusX + 0.5);
                const curve = chunk.curves?.get(j), active = curve ?? l;
                for (let k = curve ? 0 : j + 5, end = curve ? curve.length : j + STRIDE; k < end - 2; k += 2) {
                    stroke(active[k] / 256 * unitX + shift, active[k + 1] / 256 * unit - y0 / s - 0.5,
                        (active[k + 2] - active[k]) / 256 * unitX, (active[k + 3] - active[k + 1]) / 256 * unit,
                        width, widthX, alpha);
                }
                const lake = chunk.oxbows?.get(j);
                if (lake) for (let k = 0; k < lake.length - 2; k += 2) {
                    stroke(lake[k] / 256 * unitX + shift, lake[k + 1] / 256 * unit - y0 / s - 0.5,
                        (lake[k + 2] - lake[k]) / 256 * unitX, (lake[k + 3] - lake[k + 1]) / 256 * unit,
                        Math.max(0.9, 1.15 * radius + 0.5), Math.max(0.9, 1.15 * radiusX + 0.5),
                        alpha * Math.min(1, 0.15 / km));
                }
            }
        });

        function stroke(ax: number, ay: number, vx: number, vy: number, width: number, widthX: number, alpha: number): void {
            if (vx === 0 && vy === 0) return;
            const xMin = Math.max(0, Math.ceil(ax + Math.min(0, vx) - widthX));
            const xMax = Math.min(w - 1, Math.floor(ax + Math.max(0, vx) + widthX));
            if (xMin > xMax) return;
            const aspect = width / widthX;
            vx *= aspect;
            for (
                let py = Math.max(0, Math.ceil(ay + Math.min(0, vy) - width));
                py <= Math.min(h - 1, ay + Math.max(0, vy) + width);
                py++
            ) {
                for (let px = xMin; px <= xMax; px++) {
                    const dx = (px - ax) * aspect;
                    const u = Math.max(0, Math.min(1, (dx * vx + (py - ay) * vy) / (vx * vx + vy * vy)));
                    const coverage = width - Math.hypot(dx - u * vx, py - ay - u * vy);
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

    // Read diagnostics without building a new chunk or changing LRU order.
    function chunkBudget(cache: MesoCache, gx: number, gy: number): {
        cx: number; cy: number; cellMeters: number; sediment: SedimentBudget | undefined; meanders?: BendSurvey;
    } | undefined {
        const cx = Math.floor(wrapCoord(gx, cache.W) / CHUNK_CELLS);
        const cy = Math.floor(clampY(gy, cache.H) / CHUNK_CELLS);
        const chunk = cache.chunks.get(cy * cache.chunksX + cx);
        if (!chunk) return;
        return { cx, cy, cellMeters: (cache.world.cellKm || 36) * 1000 / SUB,
            sediment: chunk.sediment && { ...chunk.sediment }, ...(chunk.meanders && { meanders: chunk.meanders }) };
    }

    const api: MesoTerrainApi = {
        CHUNK_CELLS,
        HALO_CELLS,
        SUB,
        CORE_SIZE,
        PAD_SIZE,
        enableParallel, serveChunks, takeParallelStats,
        stopParallel() { if (pool) stopPool(pool); },
        offerRegions(owner) {
            if (pool?.waiting?.owner === owner && pool.owner === owner) scheduleChunks(pool);
        },
        waitingForChunk(owner) { return pool?.waiting?.owner === owner; },
        cancelWait(owner) {
            if (pool?.waiting?.owner === owner) resumeWaiting(pool);
        },
        bindMesoErode,
        bindMesoErodeFallback,
        isWasmBound,
        runMesoErode,
        createCache,
        extractChannels,
        streamMask,
        sampleSlice,
        chunkBudget,
        prepareStreams,
        sampleMeso
    };
    G.MesoTerrain = api;
})(typeof self !== 'undefined' ? self : window);
