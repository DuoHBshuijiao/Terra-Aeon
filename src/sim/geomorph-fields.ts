// 地貌控制场（L1 连续物理控制网格 + L1.5 稀疏冲积扇图元）：
// 从行星构造（P）、气候（Cl）与水文（Hy）预计算紧凑 TypedArray 控制场与冲积扇空间索引，
// 供高倍放大地形细节合成按局部地质、气候与水文过程驱动侵蚀、堆积、冰川与风成地貌。
// 坐标约定：网格坐标 +x 向东（经度循环）、+y 向南（两极钳制）；
// 风场 wetWind/aeolian 均已转换到网格坐标系（+x = +U 东向，+y = -V 南向），
// 因此 orographicWet 正值表示迎风坡抬升增湿，负值表示背风坡雨影。

interface GeomorphGridMeta {
    cosLat?: ArrayLike<number>;
    lat?: ArrayLike<number>;
}

interface GeomorphPlanetInput {
    W: number;
    H: number;
    cW?: number;
    cH?: number;
    elev: ArrayLike<number>;
    bSegs?: ReadonlyArray<ArrayLike<number>>;
    tectonicStrikeCos2?: ArrayLike<number>;
    tectonicStrikeSin2?: ArrayLike<number>;
    upliftRate?: ArrayLike<number>;
    orogenAge?: ArrayLike<number>;
    F?: GeomorphGridMeta;
    C?: GeomorphGridMeta;
}

interface GeomorphWeatherInput {
    cW: number;
    cH: number;
    U?: ReadonlyArray<ArrayLike<number>>;
    V?: ReadonlyArray<ArrayLike<number>>;
}

interface GeomorphClimateInput {
    Tann: ArrayLike<number>;
    Pann: ArrayLike<number>;
    snow?: ArrayLike<number>;
    snowLine?: ArrayLike<number>;
    veg?: ArrayLike<number>;
    dryStress?: ArrayLike<number>;
    wetStress?: ArrayLike<number>;
    Ts?: ReadonlyArray<ArrayLike<number>>;
    Ps?: ReadonlyArray<ArrayLike<number>>;
    weather?: GeomorphWeatherInput;
}

interface GeomorphRiverInput {
    pts: ArrayLike<number>;
    offs: ArrayLike<number>;
    cells?: ArrayLike<number>;
}

interface GeomorphHydroInput {
    q?: ArrayLike<number>;
    qth?: number;
    down?: ArrayLike<number>;
    filled?: ArrayLike<number>;
    lake?: ArrayLike<number>;
    deltaSoft?: ArrayLike<number>;
    wetSoft?: ArrayLike<number>;
    rivers?: GeomorphRiverInput;
}

interface GeomorphConfigInput {
    radius?: number;
    seed?: number;
}

interface GeomorphWorldInput {
    P: GeomorphPlanetInput;
    Cl?: GeomorphClimateInput;
    Hy?: GeomorphHydroInput;
    cfg?: GeomorphConfigInput;
}

interface AlluvialFanKit {
    count: number;
    stride: number;
    /** 8 个 Float64/扇：apexX, apexY, dirX, dirY, radiusGrid, halfAngle, apexLiftM, seed */
    records: Float64Array;
    /** CSR 空间桶前缀和，长度 W * H + 1 */
    cnt: Int32Array;
    /** CSR 空间桶扇编号索引 */
    ids: Int32Array;
}

interface GeomorphFieldPack {
    W: number;
    H: number;
    cellKm: number;
    strikeCos2: Int8Array;
    strikeSin2: Int8Array;
    tectonicActivity: Uint8Array;
    wetWindX: Int8Array;
    wetWindY: Int8Array;
    orographicWet: Int8Array;
    localRunoff: Uint8Array;
    throughflow: Uint8Array;
    glacialIndex: Uint8Array;
    aggradation: Uint8Array;
    aeolianX: Int8Array;
    aeolianY: Int8Array;
    sandSupply: Uint8Array;
    fans: AlluvialFanKit;
}

interface GeomorphFieldSample {
    strikeCos2: number;
    strikeSin2: number;
    tectonicActivity: number;
    wetWindX: number;
    wetWindY: number;
    orographicWet: number;
    localRunoff: number;
    throughflow: number;
    glacialIndex: number;
    aggradation: number;
    aeolianX: number;
    aeolianY: number;
    sandSupply: number;
}

interface AlluvialFanSample {
    lift: number;
    channelCut: number;
    fanMask: number;
}

interface GeomorphFieldsApi {
    build(world: GeomorphWorldInput): GeomorphFieldPack;
    sampleFields(pack: GeomorphFieldPack, gx: number, gy: number, out?: GeomorphFieldSample): GeomorphFieldSample;
    sampleFanDelta(pack: GeomorphFieldPack, gx: number, gy: number, out?: AlluvialFanSample): AlluvialFanSample;
}

interface GeomorphFieldsScope {
    GeomorphFields?: GeomorphFieldsApi;
    Math: Math;
}

(function (G: GeomorphFieldsScope) {
    'use strict';

    const INV_127 = 1 / 127;
    const INV_255 = 1 / 255;
    const FAN_STRIDE = 8;
    const MAX_FANS = 2048;
    const EARTH_RADIUS_KM = 6371;
    const LOG_RUNOFF_MAX = Math.log1p(1800 / 18);
    const LOG_FLOW_MAX = Math.log1p(80);
    const BUDYKO_OMEGA = 2.2;
    const INV_BUDYKO_OMEGA = 1 / BUDYKO_OMEGA;

    function clamp(v: number, lo: number, hi: number): number {
        if (!(v >= lo)) return lo;
        return v > hi ? hi : v;
    }

    function smoothstep(a: number, b: number, x: number): number {
        if (b === a) return x >= b ? 1 : 0;
        const t = clamp((x - a) / (b - a), 0, 1);
        return t * t * (3 - 2 * t);
    }

    function toU8(v01: number): number {
        return Math.round(clamp(v01, 0, 1) * 255);
    }

    function toI8(vSigned: number): number {
        return Math.round(clamp(vSigned, -1, 1) * 127);
    }

    function wrapX(x: number, W: number): number {
        const m = x % W;
        return m < 0 ? m + W : m;
    }

    function shortestDx(x0: number, x1: number, W: number): number {
        let dx = x1 - x0;
        if (dx > W * 0.5) dx -= W;
        else if (dx < -W * 0.5) dx += W;
        return dx;
    }

    function hashSeed(a: number, b: number, c: number): number {
        let h = (a * 374761393 + b * 668265263 + c * 2147483647) | 0;
        h = Math.imul(h ^ (h >>> 13), 1274126177);
        h = (h ^ (h >>> 16)) >>> 0;
        return h / 4294967296;
    }

    /** 经度循环、两极钳制的可分离盒滤波（单遍 O(W*H)）。 */
    function boxBlur(src: Float32Array, W: number, H: number, radius: number, passes: number): Float32Array {
        const N = W * H;
        let cur = Float32Array.from(src);
        if (radius <= 0 || passes <= 0 || W <= 0 || H <= 0) return cur;
        const tmp = new Float32Array(N);
        const rx = Math.min(radius, Math.max(0, Math.floor((W - 1) / 2)));
        const ry = Math.min(radius, Math.max(0, H - 1));
        const invX = 1 / (2 * rx + 1);
        const invY = 1 / (2 * ry + 1);

        for (let p = 0; p < passes; p++) {
            // 横向（经度循环）
            if (rx > 0) {
                for (let y = 0; y < H; y++) {
                    const row = y * W;
                    let sum = 0;
                    for (let dx = -rx; dx <= rx; dx++) sum += cur[row + wrapX(dx, W)];
                    tmp[row] = sum * invX;
                    for (let x = 1; x < W; x++) {
                        sum += cur[row + wrapX(x + rx, W)] - cur[row + wrapX(x - rx - 1, W)];
                        tmp[row + x] = sum * invX;
                    }
                }
            } else {
                tmp.set(cur);
            }
            // 纵向（两极钳制）
            if (ry > 0) {
                for (let x = 0; x < W; x++) {
                    let sum = 0;
                    for (let dy = -ry; dy <= ry; dy++) {
                        const yy = dy < 0 ? 0 : dy >= H ? H - 1 : dy;
                        sum += tmp[yy * W + x];
                    }
                    cur[x] = sum * invY;
                    for (let y = 1; y < H; y++) {
                        const yAdd = y + ry >= H ? H - 1 : y + ry;
                        const ySub = y - ry - 1 < 0 ? 0 : y - ry - 1;
                        sum += tmp[yAdd * W + x] - tmp[ySub * W + x];
                        cur[y * W + x] = sum * invY;
                    }
                }
            } else {
                cur.set(tmp);
            }
        }
        return cur;
    }

    /** 双线性采样任意粗/细网格（经度循环、两极钳制，格心偏移 -0.5）。 */
    function sampleCoarseBilinear(
        grid: ArrayLike<number>,
        cW: number,
        cH: number,
        fx: number,
        fy: number
    ): number {
        const cy = clamp(fy, 0, cH - 1);
        const ix = Math.floor(fx);
        const iy = Math.floor(cy);
        const tx = fx - ix;
        const ty = cy - iy;
        const x0 = wrapX(ix, cW);
        const x1 = x0 + 1 === cW ? 0 : x0 + 1;
        const y0 = iy < 0 ? 0 : iy >= cH ? cH - 1 : iy;
        const y1 = y0 + 1 < cH ? y0 + 1 : cH - 1;
        const r0 = y0 * cW;
        const r1 = y1 * cW;
        const v00 = grid[r0 + x0];
        const v10 = grid[r0 + x1];
        const v01 = grid[r1 + x0];
        const v11 = grid[r1 + x1];
        const top = v00 + (v10 - v00) * tx;
        const bot = v01 + (v11 - v01) * tx;
        return top + (bot - top) * ty;
    }

    /** 两遍倒角距离变换（单位：公里），支持经度循环。 */
    function chamferKm(seed: Uint8Array, W: number, H: number, cellKm: number, cosLat: Float32Array): Float32Array {
        const N = W * H;
        const INF = 1e9;
        const D = new Float32Array(N);
        for (let i = 0; i < N; i++) D[i] = seed[i] ? 0 : INF;

        // 正向扫描
        for (let y = 0; y < H; y++) {
            const row = y * W;
            const dxKm = cellKm * cosLat[y];
            const diagKm = Math.hypot(dxKm, cellKm);
            for (let x = 0; x < W; x++) {
                const i = row + x;
                let v = D[i];
                if (v === 0) continue;
                const xl = x === 0 ? W - 1 : x - 1;
                const xr = x + 1 === W ? 0 : x + 1;
                if (D[row + xl] + dxKm < v) v = D[row + xl] + dxKm;
                if (y > 0) {
                    const up = (y - 1) * W;
                    if (D[up + x] + cellKm < v) v = D[up + x] + cellKm;
                    if (D[up + xl] + diagKm < v) v = D[up + xl] + diagKm;
                    if (D[up + xr] + diagKm < v) v = D[up + xr] + diagKm;
                }
                D[i] = v;
            }
            // 同行再回扫一次处理经度绕回
            for (let x = W - 1; x >= 0; x--) {
                const i = row + x;
                const xr = x + 1 === W ? 0 : x + 1;
                if (D[row + xr] + dxKm < D[i]) D[i] = D[row + xr] + dxKm;
            }
        }
        // 反向扫描
        for (let y = H - 1; y >= 0; y--) {
            const row = y * W;
            const dxKm = cellKm * cosLat[y];
            const diagKm = Math.hypot(dxKm, cellKm);
            for (let x = W - 1; x >= 0; x--) {
                const i = row + x;
                let v = D[i];
                if (v === 0) continue;
                const xl = x === 0 ? W - 1 : x - 1;
                const xr = x + 1 === W ? 0 : x + 1;
                if (D[row + xr] + dxKm < v) v = D[row + xr] + dxKm;
                if (y + 1 < H) {
                    const dn = (y + 1) * W;
                    if (D[dn + x] + cellKm < v) v = D[dn + x] + cellKm;
                    if (D[dn + xl] + diagKm < v) v = D[dn + xl] + diagKm;
                    if (D[dn + xr] + diagKm < v) v = D[dn + xr] + diagKm;
                }
                D[i] = v;
            }
            for (let x = 0; x < W; x++) {
                const i = row + x;
                const xl = x === 0 ? W - 1 : x - 1;
                if (D[row + xl] + dxKm < D[i]) D[i] = D[row + xl] + dxKm;
            }
        }
        return D;
    }

    interface FanCandidate {
        apexX: number;
        apexY: number;
        dirX: number;
        dirY: number;
        radiusGrid: number;
        halfAngle: number;
        apexLiftM: number;
        seed: number;
        score: number;
    }

    function buildFans(
        W: number,
        H: number,
        cellKm: number,
        cosLat: Float32Array,
        elev: ArrayLike<number>,
        slope: Float32Array,
        aggradation: Uint8Array,
        dryStress: ArrayLike<number> | undefined,
        Hy: GeomorphHydroInput | undefined,
        worldSeed: number
    ): AlluvialFanKit {
        const N = W * H;
        const candidates: FanCandidate[] = [];
        const qth = Math.max(1, Hy?.qth ?? 1);
        const lake = Hy?.lake;
        const maxRadius = Math.max(1.8, Math.min(6.5, Math.min(W, H) * 0.08));

        const cellOf = (gx: number, gy: number): number => {
            const y = clamp(Math.floor(gy), 0, H - 1);
            const x = wrapX(Math.floor(gx), W);
            return y * W + x;
        };

        const evalDry = (cell: number): number => (dryStress ? dryStress[cell] / 255 : 0);

        const tryPushCandidate = (
            apexX: number,
            apexY: number,
            dx: number,
            dy: number,
            slopeUp: number,
            slopeDown: number,
            qVal: number,
            apexCell: number,
            downCell: number
        ): void => {
            if (elev[apexCell] <= 30 || elev[downCell] <= 2) return;
            if (lake && (lake[apexCell] || lake[downCell])) return;
            if (qVal < qth * 0.35) return;
            if (slopeUp < 6.5) return;
            if (slopeDown > slopeUp * 0.55 || slopeDown > 6.5) return;

            const aggDown = aggradation[downCell] * INV_255;
            const dryDown = evalDry(downCell);
            const basinSuitability = Math.max(aggDown, dryDown * 0.9);
            if (basinSuitability < 0.25) return;

            const dirLen = Math.hypot(dx, dy);
            if (dirLen < 1e-5) return;
            const dirX = dx / dirLen;
            const dirY = dy / dirLen;

            const lq = Math.log1p(qVal / qth);
            const breakRatio = clamp((slopeUp - slopeDown) / Math.max(6, slopeUp), 0, 1);
            const radiusGrid = clamp(1.7 + 0.85 * lq + 1.25 * basinSuitability * breakRatio, 1.8, maxRadius);
            const halfAngle = clamp(0.55 + 0.32 * basinSuitability, 0.5, 0.92);
            const apexLiftM = clamp(
                (18 + 26 * lq + 1.2 * Math.min(slopeUp, 60)) *
                    (0.45 + 0.55 * basinSuitability) *
                    (0.5 + 0.5 * breakRatio),
                18,
                160
            );
            const axWrap = wrapX(apexX, W);
            const ayClamp = clamp(apexY, 0, H - 0.001);
            const seed = hashSeed(Math.round(axWrap * 16), Math.round(ayClamp * 16), worldSeed);
            candidates.push({
                apexX: axWrap,
                apexY: ayClamp,
                dirX,
                dirY,
                radiusGrid,
                halfAngle,
                apexLiftM,
                seed,
                score: apexLiftM * radiusGrid
            });
        };

        // 优先从 Hy.rivers 矢量河段检测山口冲积扇
        const rivers = Hy?.rivers;
        if (rivers && rivers.pts && rivers.offs && rivers.offs.length >= 2) {
            const { pts, offs } = rivers;
            const nR = offs.length - 1;
            for (let r = 0; r < nR; r++) {
                const a = offs[r];
                const n = offs[r + 1] - a;
                if (n < 3) continue;
                for (let k = 1; k < n - 1; k++) {
                    const kUp = Math.max(0, k - 2);
                    const kDn = Math.min(n - 1, k + 2);
                    const i0 = (a + kUp) * 7;
                    const i1 = (a + k) * 7;
                    const i2 = (a + kDn) * 7;
                    const xUp = pts[i0];
                    const yUp = pts[i0 + 1];
                    const xMid = pts[i1];
                    const yMid = pts[i1 + 1];
                    const qMid = pts[i1 + 2];
                    const xDn = pts[i2];
                    const yDn = pts[i2 + 1];

                    const cUp = cellOf(xUp, yUp);
                    const cMid = cellOf(xMid, yMid);
                    const cDn = cellOf(xDn, yDn);

                    const dxUp = shortestDx(xUp, xMid, W);
                    const dyUp = yMid - yUp;
                    const rowMid = clamp(Math.floor(yMid), 0, H - 1);
                    const distUpKm = Math.max(cellKm * 0.25, Math.hypot(dxUp * cosLat[rowMid], dyUp) * cellKm);

                    const dxDn = shortestDx(xMid, xDn, W);
                    const dyDn = yDn - yMid;
                    const distDnKm = Math.max(cellKm * 0.25, Math.hypot(dxDn * cosLat[rowMid], dyDn) * cellKm);

                    const dropUp = (elev[cUp] - elev[cMid]) / distUpKm;
                    const dropDn = Math.max(0, elev[cMid] - elev[cDn]) / distDnKm;
                    const effSlopeUp = Math.max(dropUp, slope[cUp] * 0.85);
                    const effSlopeDown = Math.min(slope[cDn], Math.max(dropDn, slope[cDn] * 0.6));

                    tryPushCandidate(xMid, yMid, dxDn, dyDn, effSlopeUp, effSlopeDown, qMid, cMid, cDn);
                }
            }
        } else if (Hy?.down && Hy?.q) {
            // 兜底：无矢量河段时，沿 Hy.down / Hy.q 流向网格检测山口
            const down = Hy.down;
            const qArr = Hy.q;
            for (let y = 1; y < H - 1; y++) {
                const row = y * W;
                for (let x = 0; x < W; x++) {
                    const i = row + x;
                    const qVal = qArr[i];
                    if (qVal < qth * 0.5) continue;
                    const d1 = down[i];
                    if (d1 < 0 || d1 >= N) continue;
                    const d2 = down[d1] >= 0 && down[d1] < N ? down[d1] : d1;

                    const x1 = d1 % W;
                    const y1 = (d1 / W) | 0;
                    const x2 = d2 % W;
                    const y2 = (d2 / W) | 0;

                    const dx1 = shortestDx(x, x1, W);
                    const dy1 = y1 - y;
                    const dist1Km = Math.max(cellKm * 0.5, Math.hypot(dx1 * cosLat[y], dy1) * cellKm);
                    const dropUp = (elev[i] - elev[d1]) / dist1Km;
                    const effSlopeUp = Math.max(dropUp, slope[i] * 0.85);

                    const dx2 = shortestDx(x1, x2, W);
                    const dy2 = y2 - y1;
                    const dist2Km = Math.max(cellKm * 0.5, Math.hypot(dx2 * cosLat[y1], dy2) * cellKm);
                    const dropDn = d2 !== d1 ? Math.max(0, elev[d1] - elev[d2]) / dist2Km : slope[d1];
                    const effSlopeDown = Math.min(slope[d2], Math.max(dropDn, slope[d2] * 0.6));

                    const dirX = dx2 * dx2 + dy2 * dy2 > 1e-4 ? dx2 : dx1;
                    const dirY = dx2 * dx2 + dy2 * dy2 > 1e-4 ? dy2 : dy1;
                    tryPushCandidate(x1 + 0.5, y1 + 0.5, dirX, dirY, effSlopeUp, effSlopeDown, qVal, i, d2);
                }
            }
        }

        // 按强度降序非极大值抑制，避免同一山口重复生成重叠扇体
        candidates.sort((a, b) => b.score - a.score);
        const accepted: FanCandidate[] = [];
        for (let i = 0; i < candidates.length && accepted.length < MAX_FANS; i++) {
            const c = candidates[i];
            let tooClose = false;
            for (let j = 0; j < accepted.length; j++) {
                const a = accepted[j];
                const dx = shortestDx(a.apexX, c.apexX, W);
                const dy = c.apexY - a.apexY;
                const minDist = Math.max(1.5, 0.55 * Math.max(a.radiusGrid, c.radiusGrid));
                if (dx * dx + dy * dy < minDist * minDist) {
                    tooClose = true;
                    break;
                }
            }
            if (!tooClose) accepted.push(c);
        }

        const count = accepted.length;
        const records = new Float64Array(count * FAN_STRIDE);
        for (let i = 0; i < count; i++) {
            const f = accepted[i];
            const o = i * FAN_STRIDE;
            records[o] = f.apexX;
            records[o + 1] = f.apexY;
            records[o + 2] = f.dirX;
            records[o + 3] = f.dirY;
            records[o + 4] = f.radiusGrid;
            records[o + 5] = f.halfAngle;
            records[o + 6] = f.apexLiftM;
            records[o + 7] = f.seed;
        }

        // 构建 CSR 空间桶索引（与 render/02-body.ts buildKit 同构，处理经度循环）
        const cnt = new Int32Array(N + 1);
        const forEachFanCell = (fn: (cell: number, fanId: number) => void): void => {
            for (let i = 0; i < count; i++) {
                const o = i * FAN_STRIDE;
                const ax = records[o];
                const ay = records[o + 1];
                const rad = records[o + 4] + 0.5;
                const ya = Math.max(0, Math.floor(ay - rad));
                const yb = Math.min(H - 1, Math.floor(ay + rad));
                let xa = Math.floor(ax - rad);
                let xb = Math.floor(ax + rad);
                if (xb - xa >= W) {
                    xa = 0;
                    xb = W - 1;
                }
                for (let y = ya; y <= yb; y++) {
                    const row = y * W;
                    for (let x = xa; x <= xb; x++) {
                        fn(row + wrapX(x, W), i);
                    }
                }
            }
        };

        forEachFanCell((cell) => {
            cnt[cell + 1]++;
        });
        for (let i = 0; i < N; i++) cnt[i + 1] += cnt[i];
        const fill = Int32Array.from(cnt.subarray(0, N));
        const ids = new Int32Array(cnt[N]);
        forEachFanCell((cell, fanId) => {
            ids[fill[cell]++] = fanId;
        });

        return { count, stride: FAN_STRIDE, records, cnt, ids };
    }

    function build(world: GeomorphWorldInput): GeomorphFieldPack {
        const P = world.P;
        const Cl = world.Cl;
        const Hy = world.Hy;
        const cfg = world.cfg;
        const W = P.W;
        const H = P.H;
        const N = W * H;
        const elev = P.elev;
        const radius = cfg?.radius && cfg.radius > 0 ? cfg.radius : EARTH_RADIUS_KM;
        const cellKm = (2 * Math.PI * radius) / W;
        const worldSeed = cfg?.seed ?? 1;

        const cosLat = new Float32Array(H);
        const metaCos = P.F?.cosLat;
        for (let y = 0; y < H; y++) {
            const c = metaCos ? metaCos[y] : Math.cos(((90 - ((y + 0.5) / H) * 180) * Math.PI) / 180);
            cosLat[y] = Math.max(0.05, Number.isFinite(c) ? c : 0.05);
        }

        // 1. 高程梯度与坡度（m/km）及中尺度平滑高程（用于盆地凹度）
        const elevF32 = new Float32Array(N);
        for (let i = 0; i < N; i++) {
            const v = elev[i];
            elevF32[i] = Number.isFinite(v) ? v : 0;
        }
        const elevSmooth = boxBlur(elevF32, W, H, 1, 1);
        const basinBlurR = Math.max(2, Math.round(Math.min(W, H) * 0.035));
        const elevMacro = boxBlur(elevF32, W, H, basinBlurR, 2);

        const gradX = new Float32Array(N);
        const gradY = new Float32Array(N);
        const slope = new Float32Array(N);
        const ridgeC2Raw = new Float32Array(N);
        const ridgeS2Raw = new Float32Array(N);

        for (let y = 0; y < H; y++) {
            const row = y * W;
            const north = (y > 0 ? y - 1 : 0) * W;
            const south = (y + 1 < H ? y + 1 : H - 1) * W;
            const invDx = 1 / (2 * cellKm * cosLat[y]);
            const invDy = y > 0 && y + 1 < H ? 1 / (2 * cellKm) : 1 / cellKm;
            for (let x = 0; x < W; x++) {
                const i = row + x;
                const xl = x === 0 ? W - 1 : x - 1;
                const xr = x + 1 === W ? 0 : x + 1;
                const gx = (elevF32[row + xr] - elevF32[row + xl]) * invDx;
                const gy = (elevF32[south + x] - elevF32[north + x]) * invDy;
                gradX[i] = gx;
                gradY[i] = gy;
                slope[i] = Math.hypot(gx, gy);
                // 山脊走向垂直于高程梯度：2θ_strike = 2θ_grad + π
                ridgeC2Raw[i] = gy * gy - gx * gx;
                ridgeS2Raw[i] = -2 * gx * gy;
            }
        }

        // 2. 板块边界走向扩散 + 山脊结构张量混合 -> strikeCos2/Sin2 & tectonicActivity
        const pStrikeC2 = P.tectonicStrikeCos2;
        const pStrikeS2 = P.tectonicStrikeSin2;
        const hasContinuousStrike = Boolean(
            pStrikeC2 && pStrikeS2 && pStrikeC2.length === N && pStrikeS2.length === N
        );
        const pUpliftRate = P.upliftRate && P.upliftRate.length === N ? P.upliftRate : null;
        const bC2Raw = new Float32Array(N);
        const bS2Raw = new Float32Array(N);
        const convSeed = new Uint8Array(N);
        let hasConvBoundary = false;

        if (hasContinuousStrike && pStrikeC2 && pStrikeS2) {
            for (let i = 0; i < N; i++) {
                bC2Raw[i] = pStrikeC2[i] * INV_127;
                bS2Raw[i] = pStrikeS2[i] * INV_127;
            }
        }
        const bSegs = P.bSegs;
        if (bSegs && bSegs.length > 0) {
            const segTypes: ReadonlyArray<readonly [number, number]> = [
                [0, 1.0], // 汇聚边界
                [2, 0.6] // 转换边界
            ];
            for (let st = 0; st < segTypes.length; st++) {
                const typeIdx = segTypes[st][0];
                const weight = segTypes[st][1];
                const seg = bSegs[typeIdx];
                if (!seg || seg.length < 4) continue;
                for (let k = 0; k + 3 < seg.length; k += 4) {
                    const x0 = seg[k];
                    const y0 = seg[k + 1];
                    const x1 = seg[k + 2];
                    const y1 = seg[k + 3];
                    const dx = shortestDx(x0, x1, W);
                    const dy = y1 - y0;
                    const len = Math.hypot(dx, dy);
                    if (len < 1e-5) continue;
                    const tx = dx / len;
                    const ty = dy / len;
                    const c2 = (tx * tx - ty * ty) * weight;
                    const s2 = 2 * tx * ty * weight;
                    const steps = Math.max(1, Math.ceil(len));
                    for (let s = 0; s <= steps; s++) {
                        const t = s / steps;
                        const cx = wrapX(Math.floor(x0 + dx * t), W);
                        const cy = clamp(Math.floor(y0 + dy * t), 0, H - 1);
                        const idx = cy * W + cx;
                        if (!hasContinuousStrike) {
                            bC2Raw[idx] += c2;
                            bS2Raw[idx] += s2;
                        }
                        if (typeIdx === 0) {
                            convSeed[idx] = 1;
                            hasConvBoundary = true;
                        }
                    }
                }
            }
        }

        const strikeBlurR = Math.max(2, Math.round(Math.min(W, H) * 0.03));
        const bC2 = hasContinuousStrike ? bC2Raw : boxBlur(bC2Raw, W, H, strikeBlurR, 2);
        const bS2 = hasContinuousStrike ? bS2Raw : boxBlur(bS2Raw, W, H, strikeBlurR, 2);
        const ridgeBlurR = Math.max(1, Math.round(Math.min(W, H) * 0.014));
        const ridgeC2 = boxBlur(ridgeC2Raw, W, H, ridgeBlurR, 2);
        const ridgeS2 = boxBlur(ridgeS2Raw, W, H, ridgeBlurR, 2);
        const convDistKm = hasConvBoundary ? chamferKm(convSeed, W, H, cellKm, cosLat) : null;

        const strikeCos2 = new Int8Array(N);
        const strikeSin2 = new Int8Array(N);
        const tectonicActivity = new Uint8Array(N);

        for (let i = 0; i < N; i++) {
            const bm = Math.hypot(bC2[i], bS2[i]);
            const rm = Math.hypot(ridgeC2[i], ridgeS2[i]);
            let c2 = 0;
            let s2 = 0;
            if (bm > 1e-6) {
                const bw = (hasContinuousStrike ? clamp(bm, 0, 1) : clamp(bm * 4, 0, 1)) * 0.65;
                c2 += (bC2[i] / bm) * bw;
                s2 += (bS2[i] / bm) * bw;
            }
            if (rm > 1e-6) {
                const rw = smoothstep(1.0, 9.0, slope[i]);
                c2 += (ridgeC2[i] / rm) * rw;
                s2 += (ridgeS2[i] / rm) * rw;
            }
            const cm = Math.hypot(c2, s2);
            if (cm > 1e-6) {
                // 保留方向置信度：弱坡/平缓区平滑衰减到 (0, 0)，避免放大噪声并在单格内产生相位奇点
                const conf = smoothstep(0.05, 0.45, cm);
                strikeCos2[i] = toI8((c2 / cm) * conf);
                strikeSin2[i] = toI8((s2 / cm) * conf);
            }

            const slopeFactor = smoothstep(2.0, 22.0, slope[i]);
            const elevFactor = smoothstep(500, 3200, elevF32[i]);
            const macroRelief = clamp(0.65 * slopeFactor + 0.35 * elevFactor, 0, 1);
            let act: number;
            if (pUpliftRate) {
                const activeUplift = smoothstep(150, 2200, Math.abs(pUpliftRate[i]));
                const convProx = convDistKm ? Math.exp(-convDistKm[i] / 380) : 0;
                const tectSignal = Math.max(activeUplift, convProx * 0.55);
                act = clamp(0.6 * tectSignal + 0.4 * macroRelief + 0.2 * tectSignal * macroRelief, 0, 1);
                if (elevF32[i] <= 0) act *= 0.4;
            } else if (convDistKm) {
                const convProx = Math.exp(-convDistKm[i] / 380);
                act = clamp(0.55 * convProx + 0.45 * macroRelief + 0.25 * convProx * macroRelief, 0, 1);
                if (elevF32[i] <= 0) act *= 0.4;
            } else {
                act = elevF32[i] > 0 ? macroRelief : 0;
            }
            tectonicActivity[i] = toU8(act);
        }

        // 3. 湿季加权风场、干季稳定风场（网格坐标系：+x = +U, +y = -V）与地形雨影
        const wetWindX = new Int8Array(N);
        const wetWindY = new Int8Array(N);
        const orographicWet = new Int8Array(N);
        const aeolianX = new Int8Array(N);
        const aeolianY = new Int8Array(N);

        const weather = Cl?.weather;
        const UArr = weather?.U;
        const VArr = weather?.V;
        const hasWind = Boolean(
            weather &&
                weather.cW > 0 &&
                weather.cH > 0 &&
                UArr &&
                VArr &&
                UArr.length > 0 &&
                VArr.length > 0
        );
        const nSeasons = hasWind && UArr && VArr ? Math.min(UArr.length, VArr.length) : 0;
        const Ps = Cl?.Ps;

        if (hasWind && weather && UArr && VArr && nSeasons > 0) {
            const cW = weather.cW;
            const cH = weather.cH;
            for (let y = 0; y < H; y++) {
                const row = y * W;
                const north = (y > 0 ? y - 1 : 0) * W;
                const south = (y + 1 < H ? y + 1 : H - 1) * W;
                const invDx = 1 / (2 * cellKm * cosLat[y]);
                const invDy = y > 0 && y + 1 < H ? 1 / (2 * cellKm) : 1 / cellKm;
                const fy = ((y + 0.5) / H) * cH - 0.5;

                for (let x = 0; x < W; x++) {
                    const i = row + x;
                    const fx = ((x + 0.5) / W) * cW - 0.5;

                    let wetSumX = 0;
                    let wetSumY = 0;
                    let wetW = 0;
                    let drySumX = 0;
                    let drySumY = 0;
                    let drySpeedSum = 0;
                    let dryW = 0;

                    for (let s = 0; s < nSeasons; s++) {
                        const u = sampleCoarseBilinear(UArr[s], cW, cH, fx, fy);
                        const v = sampleCoarseBilinear(VArr[s], cW, cH, fx, fy);
                        // 转换到网格坐标：+x 向东（+u），+y 向南（-v）
                        const gxW = u;
                        const gyW = -v;
                        const spd = Math.hypot(gxW, gyW);
                        const pSeason = Ps && Ps[s] ? Math.max(0, Ps[s][i]) : 50;

                        const ww = Math.max(0.5, pSeason);
                        wetSumX += ww * gxW;
                        wetSumY += ww * gyW;
                        wetW += ww;

                        const dw = 1 / (20 + pSeason);
                        drySumX += dw * gxW;
                        drySumY += dw * gyW;
                        drySpeedSum += dw * spd;
                        dryW += dw;
                    }

                    const wMeanX = wetW > 0 ? wetSumX / wetW : 0;
                    const wMeanY = wetW > 0 ? wetSumY / wetW : 0;
                    const wMag = Math.hypot(wMeanX, wMeanY);
                    if (wMag > 1e-4) {
                        const ux = wMeanX / wMag;
                        const uy = wMeanY / wMag;
                        wetWindX[i] = toI8(ux);
                        wetWindY[i] = toI8(uy);

                        if (elevF32[i] > 0) {
                            const xl = x === 0 ? W - 1 : x - 1;
                            const xr = x + 1 === W ? 0 : x + 1;
                            const gxSm = (elevSmooth[row + xr] - elevSmooth[row + xl]) * invDx;
                            const gySm = (elevSmooth[south + x] - elevSmooth[north + x]) * invDy;
                            const egx = 0.5 * (gradX[i] + gxSm);
                            const egy = 0.5 * (gradY[i] + gySm);
                            // 迎风坡：气流沿上坡方向运动 -> ∇elev · wind_grid > 0；背风坡 < 0
                            const liftDot = egx * ux + egy * uy;
                            const windGain = clamp(wMag / 2.0, 0.35, 1.0);
                            orographicWet[i] = toI8(Math.tanh(liftDot / 12) * windGain);
                        }
                    }

                    if (drySpeedSum > 1e-4 && dryW > 0) {
                        const meanDrySpeed = drySpeedSum / dryW;
                        const speedScale = smoothstep(0.05, 1.5, meanDrySpeed);
                        // 矢量和 / 标量和 直接编码风向稳定性 [0, 1]
                        aeolianX[i] = toI8((drySumX / drySpeedSum) * speedScale);
                        aeolianY[i] = toI8((drySumY / drySpeedSum) * speedScale);
                    }
                }
            }
        }

        // 4. 局部径流、过境水通量、冰川指数、堆积夷平掩膜
        const localRunoff = new Uint8Array(N);
        const throughflow = new Uint8Array(N);
        const glacialIndex = new Uint8Array(N);
        const aggradation = new Uint8Array(N);

        const Pann = Cl?.Pann;
        const Tann = Cl?.Tann;
        const dryStress = Cl?.dryStress;
        const snow = Cl?.snow;
        const snowLine = Cl?.snowLine;
        const Ts = Cl?.Ts;
        const qArr = Hy?.q;
        const qth = Math.max(1, Hy?.qth ?? 1);
        const filled = Hy?.filled;
        const deltaSoft = Hy?.deltaSoft;
        const wetSoft = Hy?.wetSoft;
        const lake = Hy?.lake;

        for (let i = 0; i < N; i++) {
            const h = elevF32[i];
            if (h <= 0) continue;

            // localRunoff: Budyko 有效降水盈余的对数编码
            if (Pann && Tann) {
                const pa = Math.max(0, Pann[i]);
                const ta = Tann[i];
                const dryFrac = dryStress ? dryStress[i] * INV_255 : 0;
                const pet = Math.max(120, 260 + 28 * Math.max(0, ta + 4));
                const aridity = pet / Math.max(1, pa);
                const evapRatio = Math.pow(1 + Math.pow(aridity, -BUDYKO_OMEGA), -INV_BUDYKO_OMEGA);
                const qEff = Math.max(0, pa * (1 - evapRatio)) * (1 - 0.85 * dryFrac);
                localRunoff[i] = toU8(Math.log1p(qEff / 18) / LOG_RUNOFF_MAX);
            }

            // throughflow: log1p(Hy.q / max(1, Hy.qth))
            if (qArr) {
                const qRatio = Math.max(0, qArr[i] / qth);
                throughflow[i] = toU8(Math.log1p(qRatio) / LOG_FLOW_MAX);
            }

            // glacialIndex: elev - snowLine + snow + 冷季降水
            if (snowLine || snow) {
                let coldPrecip = Pann ? Math.max(0, Pann[i]) * 0.35 : 0;
                if (Ts && Ps && Ts.length > 0 && Ps.length > 0) {
                    const ns = Math.min(Ts.length, Ps.length);
                    const lapse = 0.0065 * h;
                    let cp = 0;
                    for (let s = 0; s < ns; s++) {
                        if (Ts[s][i] - lapse < 2) cp += Math.max(0, Ps[s][i]);
                    }
                    coldPrecip = cp;
                }
                const sl = snowLine ? snowLine[i] : 4500;
                const altTerm = smoothstep(-350, 900, h - sl);
                const precipFactor = smoothstep(30, 450, coldPrecip);
                const sn = snow ? snow[i] : 0;
                const snowBoost = sn === 2 ? 0.35 : sn === 1 ? 0.08 : 0;
                const gIdx = altTerm * (0.25 + 0.75 * precipFactor) + snowBoost * (0.4 + 0.6 * precipFactor);
                glacialIndex[i] = toU8(gIdx);
            }

            // aggradation: 洼地填平深度 + 低坡内陆盆地 + 三角洲/河漫滩；陡峻基岩山地归零
            const slp = slope[i];
            const bedrockCutoff = 1 - smoothstep(4.5, 11.0, slp);
            if (bedrockCutoff > 0) {
                const flatness = 1 - smoothstep(1.2, 8.0, slp);
                const fillDepth = filled ? Math.max(0, filled[i] - h) : 0;
                const fillSignal = smoothstep(1, 90, fillDepth);
                const basinConcavity = smoothstep(30, 350, elevMacro[i] - h);
                const basinTerm = clamp(0.65 * fillSignal + 0.45 * basinConcavity + 0.35 * flatness, 0, 1);
                const delta = deltaSoft ? clamp(deltaSoft[i], 0, 1) : 0;
                const wet = wetSoft ? clamp(wetSoft[i], 0, 1) : 0;
                const flowFlat = throughflow[i] * INV_255 * flatness;
                const fluvialDep = clamp(delta + 0.4 * wet + 0.35 * flowFlat, 0, 1);
                const rawAgg = Math.max(basinTerm * flatness, fluvialDep) * bedrockCutoff;
                aggradation[i] = toU8(rawAgg);
            }
        }

        // 5. sandSupply: 干旱、低植被、低坡堆积盆地（山地背风/下风侧增强）
        const sandSupply = new Uint8Array(N);
        const veg = Cl?.veg;
        const upwindStep1 = Math.max(1, Math.round(Math.min(W, H) * 0.015));
        const upwindStep2 = Math.max(2, Math.round(Math.min(W, H) * 0.04));

        for (let y = 0; y < H; y++) {
            const row = y * W;
            for (let x = 0; x < W; x++) {
                const i = row + x;
                const h = elevF32[i];
                if (h <= 0 || (lake && lake[i])) continue;
                const aridity = dryStress ? smoothstep(0.45, 0.88, dryStress[i] * INV_255) : 0;
                if (aridity <= 0) continue;
                const bareness = veg ? 1 - smoothstep(0.08, 0.45, veg[i] * INV_255) : 1;
                const flatMask = 1 - smoothstep(2.5, 10.0, slope[i]);
                const depBasin = 0.35 + 0.65 * (aggradation[i] * INV_255);

                let upwindRelief = 0;
                const ax = aeolianX[i] * INV_127;
                const ay = aeolianY[i] * INV_127;
                const am = Math.hypot(ax, ay);
                if (am > 0.1) {
                    const ux = ax / am;
                    const uy = ay / am;
                    const x1 = wrapX(Math.round(x - ux * upwindStep1), W);
                    const y1 = clamp(Math.round(y - uy * upwindStep1), 0, H - 1);
                    const x2 = wrapX(Math.round(x - ux * upwindStep2), W);
                    const y2 = clamp(Math.round(y - uy * upwindStep2), 0, H - 1);
                    upwindRelief = Math.max(0, elevF32[y1 * W + x1] - h, elevF32[y2 * W + x2] - h);
                } else {
                    upwindRelief = Math.max(0, elevMacro[i] - h);
                }
                const downwindBoost = 0.65 + 0.35 * smoothstep(200, 1800, upwindRelief);
                sandSupply[i] = toU8(aridity * bareness * flatMask * depBasin * downwindBoost);
            }
        }

        // 6. L1.5 稀疏冲积扇图元与 CSR 空间桶索引
        const fans = buildFans(W, H, cellKm, cosLat, elevF32, slope, aggradation, dryStress, Hy, worldSeed);

        return {
            W,
            H,
            cellKm,
            strikeCos2,
            strikeSin2,
            tectonicActivity,
            wetWindX,
            wetWindY,
            orographicWet,
            localRunoff,
            throughflow,
            glacialIndex,
            aggradation,
            aeolianX,
            aeolianY,
            sandSupply,
            fans
        };
    }

    function sampleFields(
        pack: GeomorphFieldPack,
        gx: number,
        gy: number,
        out?: GeomorphFieldSample
    ): GeomorphFieldSample {
        const res: GeomorphFieldSample = out ?? {
            strikeCos2: 0,
            strikeSin2: 0,
            tectonicActivity: 0,
            wetWindX: 0,
            wetWindY: 0,
            orographicWet: 0,
            localRunoff: 0,
            throughflow: 0,
            glacialIndex: 0,
            aggradation: 0,
            aeolianX: 0,
            aeolianY: 0,
            sandSupply: 0
        };
        const W = pack.W;
        const H = pack.H;
        const sx = Number.isFinite(gx) ? gx : 0;
        const sy = Number.isFinite(gy) ? gy : 0;
        const fx = sx - 0.5;
        const fy = clamp(sy - 0.5, 0, H - 1);
        const ix = Math.floor(fx);
        const iy = Math.floor(fy);
        const tx = fx - ix;
        const ty = fy - iy;
        const x0 = wrapX(ix, W);
        const x1 = x0 + 1 === W ? 0 : x0 + 1;
        const y0 = iy < 0 ? 0 : iy >= H ? H - 1 : iy;
        const y1 = y0 + 1 < H ? y0 + 1 : H - 1;
        const r0 = y0 * W;
        const r1 = y1 * W;
        const i00 = r0 + x0;
        const i10 = r0 + x1;
        const i01 = r1 + x0;
        const i11 = r1 + x1;
        const w00 = (1 - tx) * (1 - ty);
        const w10 = tx * (1 - ty);
        const w01 = (1 - tx) * ty;
        const w11 = tx * ty;

        res.strikeCos2 =
            (pack.strikeCos2[i00] * w00 +
                pack.strikeCos2[i10] * w10 +
                pack.strikeCos2[i01] * w01 +
                pack.strikeCos2[i11] * w11) *
            INV_127;
        res.strikeSin2 =
            (pack.strikeSin2[i00] * w00 +
                pack.strikeSin2[i10] * w10 +
                pack.strikeSin2[i01] * w01 +
                pack.strikeSin2[i11] * w11) *
            INV_127;
        res.tectonicActivity =
            (pack.tectonicActivity[i00] * w00 +
                pack.tectonicActivity[i10] * w10 +
                pack.tectonicActivity[i01] * w01 +
                pack.tectonicActivity[i11] * w11) *
            INV_255;
        res.wetWindX =
            (pack.wetWindX[i00] * w00 +
                pack.wetWindX[i10] * w10 +
                pack.wetWindX[i01] * w01 +
                pack.wetWindX[i11] * w11) *
            INV_127;
        res.wetWindY =
            (pack.wetWindY[i00] * w00 +
                pack.wetWindY[i10] * w10 +
                pack.wetWindY[i01] * w01 +
                pack.wetWindY[i11] * w11) *
            INV_127;
        res.orographicWet =
            (pack.orographicWet[i00] * w00 +
                pack.orographicWet[i10] * w10 +
                pack.orographicWet[i01] * w01 +
                pack.orographicWet[i11] * w11) *
            INV_127;
        res.localRunoff =
            (pack.localRunoff[i00] * w00 +
                pack.localRunoff[i10] * w10 +
                pack.localRunoff[i01] * w01 +
                pack.localRunoff[i11] * w11) *
            INV_255;
        res.throughflow =
            (pack.throughflow[i00] * w00 +
                pack.throughflow[i10] * w10 +
                pack.throughflow[i01] * w01 +
                pack.throughflow[i11] * w11) *
            INV_255;
        res.glacialIndex =
            (pack.glacialIndex[i00] * w00 +
                pack.glacialIndex[i10] * w10 +
                pack.glacialIndex[i01] * w01 +
                pack.glacialIndex[i11] * w11) *
            INV_255;
        res.aggradation =
            (pack.aggradation[i00] * w00 +
                pack.aggradation[i10] * w10 +
                pack.aggradation[i01] * w01 +
                pack.aggradation[i11] * w11) *
            INV_255;
        res.aeolianX =
            (pack.aeolianX[i00] * w00 +
                pack.aeolianX[i10] * w10 +
                pack.aeolianX[i01] * w01 +
                pack.aeolianX[i11] * w11) *
            INV_127;
        res.aeolianY =
            (pack.aeolianY[i00] * w00 +
                pack.aeolianY[i10] * w10 +
                pack.aeolianY[i01] * w01 +
                pack.aeolianY[i11] * w11) *
            INV_127;
        res.sandSupply =
            (pack.sandSupply[i00] * w00 +
                pack.sandSupply[i10] * w10 +
                pack.sandSupply[i01] * w01 +
                pack.sandSupply[i11] * w11) *
            INV_255;
        return res;
    }

    function sampleFanDelta(
        pack: GeomorphFieldPack,
        gx: number,
        gy: number,
        out?: AlluvialFanSample
    ): AlluvialFanSample {
        const res: AlluvialFanSample = out ?? { lift: 0, channelCut: 0, fanMask: 0 };
        res.lift = 0;
        res.channelCut = 0;
        res.fanMask = 0;

        const fans = pack.fans;
        if (!fans || fans.count === 0) return res;
        const W = pack.W;
        const H = pack.H;
        const sx = Number.isFinite(gx) ? gx : 0;
        const sy = Number.isFinite(gy) ? gy : 0;
        const cell = clamp(Math.floor(sy), 0, H - 1) * W + wrapX(Math.floor(sx), W);
        const start = fans.cnt[cell];
        const end = fans.cnt[cell + 1];
        if (start >= end) return res;

        const rec = fans.records;
        const ids = fans.ids;
        let totalLift = 0;
        let totalCut = 0;
        let remainMask = 1;

        for (let k = start; k < end; k++) {
            const o = ids[k] * FAN_STRIDE;
            const apexX = rec[o];
            const apexY = rec[o + 1];
            const dirX = rec[o + 2];
            const dirY = rec[o + 3];
            const radiusGrid = rec[o + 4];
            const halfAngle = rec[o + 5];
            const apexLiftM = rec[o + 6];
            const seed = rec[o + 7];

            const px = shortestDx(apexX, sx, W);
            const py = sy - apexY;
            const r = Math.hypot(px, py);
            if (r <= 1e-6 || r >= radiusGrid) continue;

            const along = px * dirX + py * dirY;
            const across = px * -dirY + py * dirX;
            const ang = Math.atan2(across, along);
            const absAng = Math.abs(ang);
            if (absAng >= halfAngle) continue;

            const u = r / radiusGrid;
            const aNorm = absAng / halfAngle;
            const angEnv = 1 - smoothstep(0.15, 1.0, aNorm);
            const apexFade = smoothstep(0.0, 0.14, u);
            const outerFade = 1 - smoothstep(0.12, 1.0, u);
            const radialCone = apexFade * outerFade * (1 - 0.35 * u);
            const mask = radialCone * angEnv;
            if (mask <= 0) continue;

            totalLift += apexLiftM * mask;
            remainMask *= 1 - mask;

            // 放射状辫状分流细沟：在扇顶和扇缘平滑归零
            const nRills = 5 + (Math.floor(seed * 7) % 4);
            const phase = (ang / halfAngle) * Math.PI * nRills + seed * Math.PI * 2;
            const wave = 0.65 * Math.sin(phase) + 0.35 * Math.sin(phase * 1.9 + u * 4.5 + seed * 11.3);
            if (wave > 0) {
                const rillEnv = smoothstep(0.05, 0.22, u) * (1 - smoothstep(0.65, 1.0, u)) * angEnv;
                totalCut += wave * rillEnv * Math.min(28, apexLiftM * 0.22);
            }
        }

        res.lift = totalLift;
        res.channelCut = totalCut;
        res.fanMask = clamp(1 - remainMask, 0, 1);
        return res;
    }

    G.GeomorphFields = { build, sampleFields, sampleFanDelta };
})(typeof self !== 'undefined' ? self : window);
