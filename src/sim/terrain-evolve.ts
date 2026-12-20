/* M2 全星耦合地貌演化模块（气候-植被-冰川-构造回流）：
 * 优先调用 Rust WASM global_erode_* 内核（Yuan 2019 隐式侵蚀-沉积 FastScape + 子步扩散 + 休止角 + 挠曲均衡 + 冰川两段式刨蚀），
 * 缺失导出或运行时 trap 时自动降级到等价 JS 实现。 */
(function (G: { TerrainEvolve?: unknown; console?: Console }) {
    'use strict';

    const DX = [1, 1, 0, -1, -1, -1, 0, 1] as const;
    const DY = [0, 1, 1, 1, 0, -1, -1, -1] as const;

    const GlobalErodeBuffer = {
        Elev: 0,
        Uplift: 1,
        Erodibility: 2,
        Runoff: 3,
        VegProtect: 4,
        PaleoGlacial: 5,
        Evap: 6,
        OutElev: 7,
        OutSediment: 8,
        OutErosionRate: 9,
        OutGlacialErosion: 10,
        Duration: 11,
        Budget: 12
    } as const;

    interface GlobalErodeWasmExports {
        memory: WebAssembly.Memory;
        global_erode_prepare(w: number, h: number): number;
        global_erode_buffer(slot: number): number;
        global_erode_run(
            w: number,
            h: number,
            steps: number,
            cellKm: number,
            kBase: number,
            mExp: number,
            nExp: number,
            gDep: number,
            diffBase: number,
            maxSlopeTan: number,
            glacialK: number,
            flexuralR: number,
            finalGlacialPass: number
        ): void;
    }

    interface GlobalErodeOptions {
        steps?: number;
        duration?: number;
        cellKm?: number;
        kBase?: number;
        mExp?: number;
        nExp?: number;
        gDep?: number;
        diffBase?: number;
        maxSlopeTan?: number;
        glacialK?: number;
        flexuralR?: number;
        finalGlacialPass?: boolean;
        accumulateOutputs?: boolean;
    }

    interface GlobalErodeResult {
        outElev: Float32Array;
        outSediment: Float32Array;
        outErosionRate: Float32Array;
        outGlacialErosion: Float32Array;
        budget: Float64Array; // 河流剥蚀、沉积、出海、内流截留 (m·km²)
    }

    interface DrivingFields {
        runoff: Float32Array;
        vegProtect: Float32Array;
        paleoGlacial: Float32Array;
        evap: Float32Array;
        aeolian: Float32Array;
    }

    interface EvolvePlanetInput {
        W: number;
        H: number;
        elev: Float32Array;
        upliftRate?: Float32Array;
        erodibility?: Float32Array;
        maxE?: number;
        minE?: number;
        aeolian?: Float32Array;
        sedimentDepth?: Float32Array;
        erosionRate?: Float32Array;
        glacialErosion?: Float32Array;
    }

    interface EvolveClimateInput {
        Pann: ArrayLike<number>;
        Ts?: ReadonlyArray<ArrayLike<number>>;
        weather?: { cW: number; cH: number; U: ReadonlyArray<ArrayLike<number>>; V: ReadonlyArray<ArrayLike<number>> };
        Ps?: ReadonlyArray<ArrayLike<number>>;
        veg?: ArrayLike<number>;
        biome?: ArrayLike<number>;
        snowLine?: ArrayLike<number>;
        Tann?: ArrayLike<number>;
        dryStress?: ArrayLike<number>;
    }

    interface EvolveConfigInput {
        radius?: number;
        activity?: number;
    }

    interface TerrainEvolveApi {
        readonly GlobalErodeBuffer: typeof GlobalErodeBuffer;
        bindGlobalErode(instance: unknown): boolean;
        bindGlobalErodeFallback(): void;
        isWasmBound(): boolean;
        buildDrivingFields(P: EvolvePlanetInput, Cl: EvolveClimateInput): DrivingFields;
        runGlobalErode(
            w: number,
            h: number,
            elev: Float32Array,
            uplift: Float32Array,
            erodibility: Float32Array,
            runoff: Float32Array,
            vegProtect: Float32Array,
            paleoGlacial: Float32Array,
            evap: Float32Array,
            options?: GlobalErodeOptions
        ): GlobalErodeResult;
        evolve(
            P: EvolvePlanetInput,
            Cl: EvolveClimateInput,
            cfg?: EvolveConfigInput,
            options?: GlobalErodeOptions
        ): GlobalErodeResult;
    }

    let kernel: GlobalErodeWasmExports | null = null;

    const trapMap: WeakMap<object, Set<() => void>> = (() => {
        const g = globalThis as Record<string, unknown>;
        let m = g['__atlasWasmTraps'];
        if (!(m instanceof WeakMap)) {
            m = new WeakMap<object, Set<() => void>>();
            g['__atlasWasmTraps'] = m;
        }
        return m as WeakMap<object, Set<() => void>>;
    })();

    function registerTrap(ex: object, fb: () => void): void {
        let set = trapMap.get(ex);
        if (!set) {
            set = new Set<() => void>();
            trapMap.set(ex, set);
        }
        set.add(fb);
    }

    function poisonKernel(ex: object, fb: () => void): void {
        const set = trapMap.get(ex);
        if (set) {
            trapMap.delete(ex);
            for (const fn of set) {
                try {
                    fn();
                } catch {
                    // 忽略单个回退回调异常，保证其余内核解绑完成
                }
            }
        }
        fb();
    }

    function isGlobalErodeExports(v: unknown): v is GlobalErodeWasmExports {
        if (!v || typeof v !== 'object') return false;
        const o = v as Record<string, unknown>;
        return (
            o['memory'] instanceof WebAssembly.Memory &&
            typeof o['global_erode_prepare'] === 'function' &&
            typeof o['global_erode_buffer'] === 'function' &&
            typeof o['global_erode_run'] === 'function'
        );
    }

    function bindGlobalErodeFallback(): void {
        kernel = null;
    }

    function bindGlobalErode(instance: unknown): boolean {
        const ex = instance && typeof instance === 'object' ? (instance as { exports?: unknown }).exports : null;
        if (!isGlobalErodeExports(ex)) {
            bindGlobalErodeFallback();
            return false;
        }
        kernel = ex;
        registerTrap(ex, () => {
            if (kernel === ex) bindGlobalErodeFallback();
        });
        return true;
    }

    function isWasmBound(): boolean {
        return kernel !== null;
    }

    function clamp(v: number, lo: number, hi: number): number {
        if (!Number.isFinite(v)) return lo;
        return v < lo ? lo : v > hi ? hi : v;
    }

    function sanitize(v: number): number {
        return Number.isFinite(v) ? v : 0;
    }

    function wrapX(x: number, w: number): number {
        const m = x % w;
        return m < 0 ? m + w : m;
    }

    function boxBlurInPlace(src: Float32Array, tmp: Float32Array, dst: Float32Array, w: number, h: number, radius: number, passes: number): void {
        dst.set(src);
        if (radius <= 0 || passes <= 0 || w <= 0 || h <= 0) return;
        const rx = Math.min(radius, Math.floor(Math.max(0, w - 1) / 2));
        const ry = Math.min(radius, Math.max(0, h - 1));
        const invX = Math.fround(1 / (2 * rx + 1));
        const invY = Math.fround(1 / (2 * ry + 1));

        for (let p = 0; p < passes; p++) {
            for (let y = 0; y < h; y++) {
                const row = y * w;
                let sum = 0;
                for (let dx = -rx; dx <= rx; dx++) {
                    sum = Math.fround(sum + Math.fround(dst[row + wrapX(dx, w)]));
                }
                tmp[row] = sum * invX;
                for (let x = 1; x < w; x++) {
                    const rem = wrapX(x - 1 - rx, w);
                    const add = wrapX(x + rx, w);
                    sum = Math.fround(sum + Math.fround(dst[row + add] - dst[row + rem]));
                    tmp[row + x] = sum * invX;
                }
            }
            for (let x = 0; x < w; x++) {
                let sum = 0;
                for (let dy = -ry; dy <= ry; dy++) {
                    const yy = dy < 0 ? 0 : dy >= h ? h - 1 : dy;
                    sum = Math.fround(sum + Math.fround(tmp[yy * w + x]));
                }
                dst[x] = sum * invY;
                for (let y = 1; y < h; y++) {
                    const rem = y - 1 - ry < 0 ? 0 : y - 1 - ry >= h ? h - 1 : y - 1 - ry;
                    const add = y + ry < 0 ? 0 : y + ry >= h ? h - 1 : y + ry;
                    sum = Math.fround(sum + Math.fround(tmp[add * w + x] - tmp[rem * w + x]));
                    dst[y * w + x] = sum * invY;
                }
            }
        }
    }

    function smoothField(src: Float32Array, w: number, h: number, radius: number): Float32Array {
        const tmp = new Float32Array(w * h);
        const dst = new Float32Array(w * h);
        boxBlurInPlace(src, tmp, dst, w, h, radius, 1);
        return dst;
    }

    /** 将气候与粗植被场统一映射为 5 张有界平滑的外营力驱动场（解耦 Climate 与侵蚀内核）。 */
    function buildDrivingFields(P: EvolvePlanetInput, Cl: EvolveClimateInput): DrivingFields {
        const W = P.W;
        const H = P.H;
        const N = W * H;
        const elev = P.elev;
        const Pann = Cl.Pann;
        const Ps = Cl.Ps;
        const veg = Cl.veg;
        const snowLine = Cl.snowLine;
        const Tann = Cl.Tann;
        const dryStress = Cl.dryStress;

        const runoffRaw = new Float32Array(N);
        const vegRaw = new Float32Array(N);
        const glacialRaw = new Float32Array(N);
        const windRaw = new Float32Array(N);
        const evapRaw = new Float32Array(N);

        const nSeasons = Ps ? Ps.length : 0;

        for (let i = 0; i < N; i++) {
            const z = sanitize(elev[i]);
            const pa = Math.max(0, sanitize(Pann[i]));

            // 1. runoff: 年降水 + 季风暴雨集中度合成有效侵蚀径流
            let peakSeason = 0;
            let driest = Infinity, drySeason = 0, snowfall = 0;
            if (Ps && nSeasons > 0) {
                for (let s = 0; s < nSeasons; s++) {
                    const v = Math.max(0, sanitize(Ps[s][i]));
                    if (v > peakSeason) peakSeason = v;
                    if (v < driest) {
                        driest = v;
                        drySeason = s;
                    }
                    // Ts 为海平面季温，恢复高程递减并施加约 1 km 的冰期雪线偏置。
                    const temp = Cl.Ts?.[s]?.[i];
                    if (temp !== undefined) snowfall += v * clamp((8.5 - temp + 0.0065 * Math.max(0, z)) / 4, 0, 1);
                }
            }
            const stormFactor = pa > 20 ? clamp((peakSeason * 4) / pa, 0.85, 2.2) : 1.0;
            runoffRaw[i] = clamp((pa / 900) * (0.7 + 0.3 * stormFactor), 0.02, 4.0);

            // 2. vegProtect ∈ [0.25, 1.0]
            const vNorm = veg ? clamp(sanitize(veg[i]) / 255, 0, 1) : 0.45;
            vegRaw[i] = clamp(0.25 + 0.75 * vNorm, 0.25, 1.0);

            // 3. paleoGlacial ∈ [0, 1]: 古冰期雪线压低 1000 m + 冷湿降雪供给
            const sl = snowLine ? sanitize(snowLine[i]) : 4200;
            const ta = Tann ? sanitize(Tann[i]) : 10;
            const paleoSnowLine = Math.max(100, sl - 1000);
            const abovePaleo = z > 0 ? clamp((z - paleoSnowLine + 350) / 1400, 0, 1) : 0;
            const coldBonus = ta < 4 ? clamp((4 - ta) / 14, 0, 1) : 0;
            const precipSupply = Ps && Cl.Ts ? clamp(snowfall / 225, 0, 1) : clamp(pa / 450, 0, 1);
            glacialRaw[i] = clamp(Math.max(abovePaleo, coldBonus * 0.85) * precipSupply, 0, 1);

            // 4. evap ∈ [0, 1.5]: 干旱胁迫与低植被决定内流盆地蒸发截留
            const dry = dryStress ? clamp(sanitize(dryStress[i]) / 255, 0, 1) : clamp(1 - pa / 400, 0, 1);
            evapRaw[i] = clamp(dry * (1.35 - 0.5 * vNorm), 0, 1.5);
            const weather = Cl.weather;
            if (weather && z > 0) {
                const col = Math.floor(((i % W) + 0.5) * weather.cW / W);
                const row = Math.floor((Math.floor(i / W) + 0.5) * weather.cH / H);
                const j = row * weather.cW + col;
                const speed = Math.hypot(weather.U[drySeason]?.[j] ?? 0, weather.V[drySeason]?.[j] ?? 0);
                windRaw[i] = clamp((speed - 2) / 10, 0, 1) * dry * (1 - vNorm);
            }
        }

        const r = W >= 360 ? 1 : 0;
        const runoff = r > 0 ? smoothField(runoffRaw, W, H, r) : runoffRaw;
        const vegProtect = r > 0 ? smoothField(vegRaw, W, H, r) : vegRaw;
        const paleoGlacial = r > 0 ? smoothField(glacialRaw, W, H, r) : glacialRaw;
        const aeolian = r > 0 ? smoothField(windRaw, W, H, r) : windRaw;
        const evap = r > 0 ? smoothField(evapRaw, W, H, r) : evapRaw;

        for (let i = 0; i < N; i++) {
            runoff[i] = clamp(runoff[i], 0.02, 4.0);
            vegProtect[i] = clamp(vegProtect[i], 0.25, 1.0);
            paleoGlacial[i] = clamp(paleoGlacial[i], 0.0, 1.0);
            evap[i] = clamp(evap[i], 0.0, 1.5);
        }
        return { runoff, vegProtect, paleoGlacial, evap, aeolian };
    }

    function runGlobalErodeJs(
        w: number,
        h: number,
        elev: Float32Array,
        uplift: Float32Array,
        erodibility: Float32Array,
        runoff: Float32Array,
        vegProtect: Float32Array,
        paleoGlacial: Float32Array,
        evap: Float32Array,
        steps: number,
        cellKm: number,
        kBase: number,
        mExp: number,
        _nExp: number,
        gDep: number,
        diffBase: number,
        maxSlopeTan: number,
        glacialK: number,
        flexuralR: number,
        finalGlacialPass: number,
        duration: number
    ): GlobalErodeResult {
        const cells = w * h;
        const budget = new Float64Array(4);
        const outElev = new Float32Array(cells);
        const outSediment = new Float32Array(cells);
        const outErosionRate = new Float32Array(cells);
        const outGlacialErosion = new Float32Array(cells);

        for (let i = 0; i < cells; i++) {
            outElev[i] = sanitize(elev[i]);
        }
        if (steps <= 0 || cells === 0 || duration === 0) {
            return { outElev, outSediment, outErosionRate, outGlacialErosion, budget };
        }

        const cosLat = new Float64Array(h);
        const polarDamp = new Float64Array(h);
        for (let y = 0; y < h; y++) {
            const latDeg = 90 - ((y + 0.5) / h) * 180;
            const absLat = Math.abs(latDeg);
            cosLat[y] = Math.max(0.08, Math.cos((latDeg * Math.PI) / 180));
            if (absLat > 82) {
                const t = clamp((absLat - 82) / 8, 0, 1);
                polarDamp[y] = 1 - 0.85 * t * t * (3 - 2 * t);
            } else {
                polarDamp[y] = 1;
            }
        }

        const cellKmF = clamp(cellKm, 1, 500);
        const kBaseF = clamp(kBase, 0, 20);
        const mExpF = clamp(mExp, 0.1, 1.5);
        const gDepF = clamp(gDep, 0, 5);
        const diffBaseF = clamp(diffBase, 0, 5);
        const maxSlopeMPerKm = clamp(maxSlopeTan, 0.02, 2) * 1000;
        const glacialKF = clamp(glacialK, 0, 2);
        const flexR = Math.min(12, Math.max(0, flexuralR | 0));
        const dt = duration / steps;
        const areaScale = (cellKmF / 30) ** 2;

        const filled = new Float32Array(cells);
        const visited = new Uint8Array(cells);
        const receiver = new Int32Array(cells);
        const receiverDist = new Float32Array(cells);
        const stack = new Uint32Array(cells);
        const q = new Float64Array(cells);
        const sedFlux = new Float64Array(cells);
        const alpha = new Float64Array(cells);
        const loadDelta = new Float32Array(cells);
        const blurTmp = new Float32Array(cells);
        const blurOut = new Float32Array(cells);
        const tmpElev = new Float32Array(cells);

        const heapIdx = new Uint32Array(cells + 4);
        const heapVal = new Float32Array(cells + 4);
        let heapLen = 0;

        const heapPush = (idx: number, val: number): void => {
            let i = heapLen++;
            heapIdx[i] = idx;
            heapVal[i] = val;
            while (i > 0) {
                const p = (i - 1) >> 1;
                if (heapVal[i] > heapVal[p] || (heapVal[i] === heapVal[p] && heapIdx[i] >= heapIdx[p])) break;
                const ti = heapIdx[i];
                const tv = heapVal[i];
                heapIdx[i] = heapIdx[p];
                heapVal[i] = heapVal[p];
                heapIdx[p] = ti;
                heapVal[p] = tv;
                i = p;
            }
        };

        const heapPop = (): number => {
            const top = heapIdx[0];
            heapLen--;
            if (heapLen > 0) {
                heapIdx[0] = heapIdx[heapLen];
                heapVal[0] = heapVal[heapLen];
                let i = 0;
                for (;;) {
                    const l = (i << 1) + 1;
                    if (l >= heapLen) break;
                    const r = l + 1;
                    const best =
                        r < heapLen &&
                        (heapVal[r] < heapVal[l] || (heapVal[r] === heapVal[l] && heapIdx[r] < heapIdx[l]))
                            ? r
                            : l;
                    if (heapVal[best] > heapVal[i] || (heapVal[best] === heapVal[i] && heapIdx[best] >= heapIdx[i])) {
                        break;
                    }
                    const ti = heapIdx[i];
                    const tv = heapVal[i];
                    heapIdx[i] = heapIdx[best];
                    heapVal[i] = heapVal[best];
                    heapIdx[best] = ti;
                    heapVal[best] = tv;
                    i = best;
                }
            }
            return top;
        };

        for (let step = 0; step < steps; step++) {
            loadDelta.fill(0);
            visited.fill(0);
            receiver.fill(-1);
            receiverDist.fill(cellKmF);
            heapLen = 0;
            let stackLen = 0;

            for (let i = 0; i < cells; i++) {
                const u = sanitize(uplift[i]);
                if (u !== 0 && (outElev[i] > -250 || u > 0)) {
                    const du = Math.fround(u * dt * 0.22);
                    outElev[i] = Math.fround(outElev[i] + du);
                    loadDelta[i] = Math.fround(loadDelta[i] + du);
                }
            }

            for (let y = 0; y < h; y++) {
                const row = y * w;
                for (let x = 0; x < w; x++) {
                    const i = row + x;
                    const z = outElev[i];
                    if (z <= 0) {
                        visited[i] = 1;
                        filled[i] = z;
                        // 仅沿岸海格需要入堆，深海不会接收陆地输沙。
                        for (let d = 0; d < 8; d++) {
                            const ny = y + DY[d];
                            if (ny >= 0 && ny < h && outElev[ny * w + wrapX(x + DX[d], w)] > 0) {
                                heapPush(i, z);
                                break;
                            }
                        }
                    } else {
                        const ev = sanitize(evap[i]);
                        const ro = sanitize(runoff[i]);
                        if (ev > 0.68 && ro < 0.28 && z > 15) {
                            let isMin = true;
                            for (let d = 0; d < 8; d++) {
                                const ny = y + DY[d];
                                if (ny < 0 || ny >= h) continue;
                                const nx = wrapX(x + DX[d], w);
                                if (outElev[ny * w + nx] < z) {
                                    isMin = false;
                                    break;
                                }
                            }
                            if (isMin) {
                                visited[i] = 1;
                                filled[i] = z;
                                heapPush(i, z);
                            }
                        }
                    }
                }
            }

            // 全陆地且无干旱内流点时，以最低格为封闭出口。
            if (!heapLen) {
                let low = 0;
                for (let i = 1; i < cells; i++) if (outElev[i] < outElev[low]) low = i;
                visited[low] = 1;
                filled[low] = outElev[low];
                heapPush(low, filled[low]);
            }
            while (heapLen > 0) {
                const i = heapPop();
                stack[stackLen++] = i;
                const y = (i / w) | 0;
                const x = i - y * w;
                const zCur = filled[i];
                const dxKm = cellKmF * cosLat[y];
                const dyKm = cellKmF;
                const diagKm = Math.hypot(dxKm, dyKm);

                for (let d = 0; d < 8; d++) {
                    const ny = y + DY[d];
                    if (ny < 0 || ny >= h) continue;
                    const nx = wrapX(x + DX[d], w);
                    const nb = ny * w + nx;
                    if (visited[nb] !== 0) continue;
                    visited[nb] = 1;
                    receiver[nb] = i;
                    receiverDist[nb] = DX[d] === 0 ? dyKm : DY[d] === 0 ? dxKm : diagKm;
                    const zNb = outElev[nb];
                    const fNb = Math.max(zNb, Math.fround(zCur + Math.fround(1e-3)));
                    filled[nb] = fNb;
                    heapPush(nb, fNb);
                }
            }

            for (let y = 0; y < h; y++) {
                const row = y * w;
                const area = cosLat[y] * areaScale;
                for (let x = 0; x < w; x++) {
                    const i = row + x;
                    q[i] = outElev[i] > 0 ? clamp(runoff[i], 0.02, 4.0) * area : 0;
                    sedFlux[i] = 0;
                }
            }

            for (let k = stackLen - 1; k >= 0; k--) {
                const i = stack[k];
                const rec = receiver[i];
                if (rec < 0) continue;
                const y = (i / w) | 0;
                const area = cosLat[y] * areaScale;
                const ev = clamp(evap[i], 0, 2);
                const qEff = Math.max(0, q[i] - ev * 0.16 * area);
                q[i] = qEff;
                if (outElev[rec] > 0) q[rec] += qEff;
                const erod = clamp(erodibility[i], 0.25, 1.85);
                const veg = clamp(vegProtect[i], 0.25, 1.0);
                const dist = Math.max(1, receiverDist[i]);
                alpha[i] = Math.min(4, kBaseF * erod * (1.18 - 0.58 * veg) * polarDamp[y] * dt * qEff ** mExpF * 30 / dist);
            }

            // 与 Rust 共用相同扫掠顺序。填洼高程在完成路由后复用为当步试算值。
            filled.set(outElev);
            for (let sweep = 0; sweep < 5; sweep++) {
                const upstreamFirst = sweep % 2 === 0;
                const commit = sweep === 4;
                if (upstreamFirst) sedFlux.fill(0);
                for (let k = 0; k < stackLen; k++) {
                    const i = stack[upstreamFirst ? stackLen - 1 - k : k];
                    const z = outElev[i];
                    const incoming = sedFlux[i];
                    if (z <= 0) {
                        if (commit) budget[2] += incoming * 900;
                        continue;
                    }
                    const area = cosLat[(i / w) | 0] * areaScale;
                    const rec = receiver[i];
                    let dz: number;
                    if (rec < 0) {
                        dz = gDepF > 0 ? Math.min(incoming / area, 120 * dt) : 0;
                    } else {
                        const a = alpha[i];
                        const drop = z - Math.max(0, filled[rec]);
                        const dep = gDepF > 0 ? Math.min(incoming * gDepF / (q[i] + gDepF * area), 180 * dt) : 0;
                        dz = Math.max(dep - a / (1 + a) * Math.max(0, drop + dep), -650 * dt, -0.999 * z);
                    }
                    filled[i] = z + dz;
                    const outgoing = Math.max(0, incoming - dz * area);
                    if (upstreamFirst && rec >= 0) sedFlux[rec] += outgoing;
                    if (commit) {
                        outElev[i] = filled[i];
                        loadDelta[i] += Math.fround(dz);
                        if (rec < 0) budget[3] += outgoing * 900;
                        if (dz > 0) {
                            budget[1] += dz * area * 900;
                            outSediment[i] += Math.fround(dz);
                        } else {
                            budget[0] -= dz * area * 900;
                            if (step + 1 === steps) outErosionRate[i] = -dz / dt;
                        }
                    }
                }
            }

            const subSteps = 4;
            const subDt = dt / subSteps;
            for (let s = 0; s < subSteps; s++) {
                tmpElev.set(outElev);
                for (let y = 0; y < h; y++) {
                    const row = y * w;
                    const damp = polarDamp[y];
                    const dxKm = cellKmF * cosLat[y];
                    const dyKm = cellKmF;
                    const wxBase = (30 / dxKm) ** 2;
                    const wyBase = (30 / dyKm) ** 2;
                    const wNorm = 2 * (wxBase + wyBase);
                    const yUp = y > 0 ? y - 1 : 0;
                    const yDn = y + 1 < h ? y + 1 : h - 1;
                    for (let x = 0; x < w; x++) {
                        const i = row + x;
                        const z = tmpElev[i];
                        if (z <= 0) continue;
                        const xl = x === 0 ? w - 1 : x - 1;
                        const xr = x + 1 === w ? 0 : x + 1;
                        const zl = tmpElev[row + xl];
                        const zr = tmpElev[row + xr];
                        const zu = tmpElev[yUp * w + x];
                        const zd = tmpElev[yDn * w + x];

                        const veg = clamp(vegProtect[i], 0.25, 1.0);
                        const gl = clamp(paleoGlacial[i], 0, 1);
                        const dEff = diffBaseF * (0.35 + 0.65 * veg) * damp;
                        const lap = wxBase * (zl + zr - 2 * z) + wyBase * (zu + zd - 2 * z);
                        const diffusion = Math.min(dEff * subDt * 0.35, 0.18 / wNorm) * lap;
                        const j = receiver[i];
                        let ice = 0;
                        if (gl > 0.12 && j >= 0 && glacialKF > 0) {
                            const crossX = ((j / w) | 0) === y ? 0 : j % w === x ? 1 : 1 / (1 + cosLat[y] ** 2);
                            const wall = crossX * Math.max(0, z - Math.min(zl, zr)) * wxBase
                                + (1 - crossX) * Math.max(0, z - Math.min(zu, zd)) * wyBase;
                            const channel = Math.min(1, Math.log1p(q[i]) / 4);
                            ice = Math.min(glacialKF * gl * damp * subDt * (0.35 * wall + 60 * channel), 240 * subDt, 0.15 * z);
                        }
                        let dz = diffusion - ice;

                        const maxDx = maxSlopeMPerKm * dxKm;
                        const maxDy = maxSlopeMPerKm * dyKm;
                        let talus = 0;
                        if (z - zl > maxDx) talus -= (z - zl - maxDx) * 0.12;
                        if (z - zr > maxDx) talus -= (z - zr - maxDx) * 0.12;
                        if (z - zu > maxDy) talus -= (z - zu - maxDy) * 0.12;
                        if (z - zd > maxDy) talus -= (z - zd - maxDy) * 0.12;
                        dz += talus * Math.min(1, subDt * 40);

                        const zNext = Math.max(Math.min(z, 0.2), z + dz);
                        const dActual = Math.fround(zNext - z);
                        outElev[i] = Math.fround(zNext);
                        loadDelta[i] = Math.fround(loadDelta[i] + dActual);
                        outGlacialErosion[i] += Math.fround(Math.min(ice, Math.max(0, -dActual)));
                    }
                }
            }

            if (flexR > 0) {
                boxBlurInPlace(loadDelta, blurTmp, blurOut, w, h, flexR, 2);
                const maxFlex = Math.fround(180 * Math.fround(dt));
                for (let i = 0; i < cells; i++) {
                    const z = outElev[i];
                    if (z > -300) {
                        const flexDz = clamp(Math.fround(Math.fround(-0.42) * blurOut[i]), -maxFlex, maxFlex);
                        const zn = z + flexDz;
                        outElev[i] = z > 0 ? Math.max(Math.min(z, 0.5), zn) : Math.min(Math.max(z, -0.5), zn);
                    }
                }
            }
        }

        if (finalGlacialPass !== 0 && glacialKF > 0) {
            tmpElev.set(outElev);
            for (let y = 0; y < h; y++) {
                const row = y * w;
                const yUp = y > 0 ? y - 1 : 0;
                const yDn = y + 1 < h ? y + 1 : h - 1;
                for (let x = 0; x < w; x++) {
                    const i = row + x;
                    const z = tmpElev[i];
                    if (z <= 0) continue;
                    const gl = clamp(paleoGlacial[i], 0, 1);
                    if (gl < 0.3) continue;
                    const xl = x === 0 ? w - 1 : x - 1;
                    const xr = x + 1 === w ? 0 : x + 1;
                    const avgNb = 0.25 * (tmpElev[row + xl] + tmpElev[row + xr] + tmpElev[yUp * w + x] + tmpElev[yDn * w + x]);
                    const concavity = Math.max(0, avgNb - z);
                    const qFac = clamp(Math.log1p(q[i]) / 4, 0, 1);
                    const trough = Math.max(clamp(concavity / 120, 0, 1), qFac * 0.65);
                    if (trough > 0.08) {
                        const cut = Math.min(220, glacialKF * 140 * (gl - 0.25) * trough);
                        outElev[i] = Math.fround(z - cut);
                        outGlacialErosion[i] = Math.fround(outGlacialErosion[i] + cut);
                    }
                }
            }
        }

        return { outElev, outSediment, outErosionRate, outGlacialErosion, budget };
    }

    function runGlobalErode(
        w: number,
        h: number,
        elev: Float32Array,
        uplift: Float32Array,
        erodibility: Float32Array,
        runoff: Float32Array,
        vegProtect: Float32Array,
        paleoGlacial: Float32Array,
        evap: Float32Array,
        options?: GlobalErodeOptions
    ): GlobalErodeResult {
        const duration = Math.fround(clamp(options?.duration ?? 1, 0, 1));
        const steps = Math.max(0, Math.floor(options?.steps ?? 6));
        const cellKm = Math.fround(options?.cellKm ?? 30);
        const kBase = Math.fround(options?.kBase ?? 0.36);
        const mExp = Math.fround(options?.mExp ?? 0.48);
        const nExp = Math.fround(options?.nExp ?? 1.0);
        const gDep = Math.fround(options?.gDep ?? 0.85);
        const diffBase = Math.fround(options?.diffBase ?? 0.42);
        const maxSlopeTan = Math.fround(options?.maxSlopeTan ?? 0.55);
        const glacialK = Math.fround(options?.glacialK ?? 0.65);
        const flexuralR = Math.max(0, Math.floor(options?.flexuralR ?? Math.round(180 / Math.max(10, cellKm))));
        const finalGlacialPass = options?.finalGlacialPass ? 1 : 0;

        const cells = w * h;
        const valid =
            Number.isInteger(w) &&
            w > 0 &&
            Number.isInteger(h) &&
            h > 0 &&
            elev.length === cells &&
            uplift.length === cells &&
            erodibility.length === cells &&
            runoff.length === cells &&
            vegProtect.length === cells &&
            paleoGlacial.length === cells &&
            evap.length === cells;

        if (kernel && valid) {
            const k = kernel;
            try {
                if (k.global_erode_prepare(w, h)) {
                    const ptrs: number[] = [];
                    for (let slot = 0; slot <= GlobalErodeBuffer.Budget; slot++) {
                        const ptr = k.global_erode_buffer(slot) >>> 0;
                        if (ptr === 0) {
                            bindGlobalErodeFallback();
                            return runGlobalErodeJs(
                                w,
                                h,
                                elev,
                                uplift,
                                erodibility,
                                runoff,
                                vegProtect,
                                paleoGlacial,
                                evap,
                                steps,
                                cellKm,
                                kBase,
                                mExp,
                                nExp,
                                gDep,
                                diffBase,
                                maxSlopeTan,
                                glacialK,
                                flexuralR,
                                finalGlacialPass,
                                duration
                            );
                        }
                        ptrs.push(ptr);
                    }
                    const bufIn = k.memory.buffer;
                    new Float32Array(bufIn, ptrs[GlobalErodeBuffer.Duration], 1)[0] = duration;
                    new Float32Array(bufIn, ptrs[GlobalErodeBuffer.Elev], cells).set(elev);
                    new Float32Array(bufIn, ptrs[GlobalErodeBuffer.Uplift], cells).set(uplift);
                    new Float32Array(bufIn, ptrs[GlobalErodeBuffer.Erodibility], cells).set(erodibility);
                    new Float32Array(bufIn, ptrs[GlobalErodeBuffer.Runoff], cells).set(runoff);
                    new Float32Array(bufIn, ptrs[GlobalErodeBuffer.VegProtect], cells).set(vegProtect);
                    new Float32Array(bufIn, ptrs[GlobalErodeBuffer.PaleoGlacial], cells).set(paleoGlacial);
                    new Float32Array(bufIn, ptrs[GlobalErodeBuffer.Evap], cells).set(evap);

                    k.global_erode_run(
                        w,
                        h,
                        steps,
                        cellKm,
                        kBase,
                        mExp,
                        nExp,
                        gDep,
                        diffBase,
                        maxSlopeTan,
                        glacialK,
                        flexuralR,
                        finalGlacialPass
                    );

                    const bufOut = k.memory.buffer;
                    const budget = new Float64Array(bufOut, ptrs[GlobalErodeBuffer.Budget], 4).slice();
                    const outElev = new Float32Array(bufOut, k.global_erode_buffer(GlobalErodeBuffer.OutElev) >>> 0, cells).slice();
                    const outSediment = new Float32Array(
                        bufOut,
                        k.global_erode_buffer(GlobalErodeBuffer.OutSediment) >>> 0,
                        cells
                    ).slice();
                    const outErosionRate = new Float32Array(
                        bufOut,
                        k.global_erode_buffer(GlobalErodeBuffer.OutErosionRate) >>> 0,
                        cells
                    ).slice();
                    const outGlacialErosion = new Float32Array(
                        bufOut,
                        k.global_erode_buffer(GlobalErodeBuffer.OutGlacialErosion) >>> 0,
                        cells
                    ).slice();
                    return { outElev, outSediment, outErosionRate, outGlacialErosion, budget };
                }
            } catch {
                poisonKernel(k, () => {
                    if (kernel === k) bindGlobalErodeFallback();
                });
            }
        }

        return runGlobalErodeJs(
            w,
            h,
            elev,
            uplift,
            erodibility,
            runoff,
            vegProtect,
            paleoGlacial,
            evap,
            steps,
            cellKm,
            kBase,
            mExp,
            nExp,
            gDep,
            diffBase,
            maxSlopeTan,
            glacialK,
            flexuralR,
            finalGlacialPass,
            duration
        );
    }

    function evolve(
        P: EvolvePlanetInput,
        Cl: EvolveClimateInput,
        cfg?: EvolveConfigInput,
        options?: GlobalErodeOptions
    ): GlobalErodeResult {
        const W = P.W;
        const H = P.H;
        const N = W * H;
        const radius = cfg?.radius && cfg.radius > 0 ? cfg.radius : 6371;
        const cellKm = (2 * Math.PI * radius) / Math.max(1, W);

        const uplift = P.upliftRate && P.upliftRate.length === N ? P.upliftRate : new Float32Array(N);
        const erodibility = P.erodibility && P.erodibility.length === N ? P.erodibility : new Float32Array(N).fill(1.0);
        const fields = buildDrivingFields(P, Cl);

        const res = runGlobalErode(
            W,
            H,
            P.elev,
            uplift,
            erodibility,
            fields.runoff,
            fields.vegProtect,
            fields.paleoGlacial,
            fields.evap,
            {
                ...options,
                cellKm: options?.cellKm ?? cellKm
            }
        );

        let maxE = -Infinity;
        let minE = Infinity;
        for (let i = 0; i < N; i++) {
            let e = res.outElev[i];
            if (options?.finalGlacialPass !== false && e > 6500) e = 6500 + (e - 6500) * 0.4;
            else if (options?.finalGlacialPass !== false && e < -8500) e = -8500 + (e + 8500) * 0.4;
            P.elev[i] = e;
            if (e > maxE) maxE = e;
            if (e < minE) minE = e;
        }
        if (options?.finalGlacialPass !== false) P.aeolian = fields.aeolian;
        P.maxE = maxE;
        P.minE = minE;

        if (options?.accumulateOutputs && P.sedimentDepth && P.sedimentDepth.length === N) {
            for (let i = 0; i < N; i++) {
                P.sedimentDepth[i] += res.outSediment[i];
            }
        } else {
            P.sedimentDepth = res.outSediment;
        }
        P.erosionRate = res.outErosionRate;
        if (options?.accumulateOutputs && P.glacialErosion && P.glacialErosion.length === N) {
            for (let i = 0; i < N; i++) {
                P.glacialErosion[i] += res.outGlacialErosion[i];
            }
        } else {
            P.glacialErosion = res.outGlacialErosion;
        }

        return res;
    }

    const api: TerrainEvolveApi = {
        GlobalErodeBuffer,
        bindGlobalErode,
        bindGlobalErodeFallback,
        isWasmBound,
        buildDrivingFields,
        runGlobalErode,
        evolve
    };

    G.TerrainEvolve = api;
})(globalThis as { TerrainEvolve?: unknown; console?: Console });
