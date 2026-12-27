/* 噪声与随机数内核：mulberry32、置换表、simplex 2D/3D、fbm、ridged。
 * 纯函数层，只吃种子与坐标、只吐数值，不碰海岸状态（那部分在 noise.js 的 CoastContext）。 */

type Mulberry32 = (() => number) & { getState(): number; setState(v: number): void };

interface NoiseCoreApi {
    mulberry32(seed: number): Mulberry32;
    simplex2(seed: number): (x: number, y: number) => number;
    simplex3(seed: number): (x: number, y: number, z: number) => number;
    fbm3(n: (x: number, y: number, z: number) => number, x: number, y: number, z: number, oct: number, lac?: number, gain?: number): number;
    ridged3(n: (x: number, y: number, z: number) => number, x: number, y: number, z: number, oct: number): number;
    fbm2(n: (x: number, y: number) => number, x: number, y: number, oct: number): number;
}

interface NoiseCoreScope {
    NoiseCore: NoiseCoreApi;
}

(function (G: object) {
    'use strict';
    function mulberry32(a: number): (() => number) & { getState(): number; setState(v: number): void } {
        let state = a | 0;
        const next = function () {
            state = (state + 0x6d2b79f5) | 0;
            let t = Math.imul(state ^ (state >>> 15), 1 | state);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        } as (() => number) & { getState(): number; setState(v: number): void };
        // 状态读写口：给 Rust 内核续用同一条随机流（erode 按状态分段推进，跑完写回）。
        next.getState = () => state;
        next.setState = v => { state = v | 0; };
        return next;
    }
    function perm(seed: number): Uint8Array {
        const r = mulberry32(seed), p = new Uint8Array(256);
        for (let i = 0; i < 256; i++)
            p[i] = i;
        for (let i = 255; i > 0; i--) {
            const j = (r() * (i + 1)) | 0;
            const t = p[i];
            p[i] = p[j];
            p[j] = t;
        }
        const q = new Uint8Array(512);
        for (let i = 0; i < 512; i++)
            q[i] = p[i & 255];
        return q;
    }
    const F2 = 0.5 * (Math.sqrt(3) - 1), G2 = (3 - Math.sqrt(3)) / 6;
    const GX = [1, -1, 1, -1, 1, -1, 0, 0], GY = [1, 1, -1, -1, 0, 0, 1, -1];
    function simplex2(seed: number): (x: number, y: number) => number {
        const P = perm(seed);
        // 置换表的末次查表直接给出梯度分量；分量只有 -1、0、1，直接存为双精度以免每个角点再做整数转换。
        const gx = new Float64Array(512), gy = new Float64Array(512);
        for (let i = 0; i < P.length; i++) {
            gx[i] = GX[P[i] & 7];
            gy[i] = GY[P[i] & 7];
        }
        return function (x, y) {
            const s = (x + y) * F2, i = Math.floor(x + s), j = Math.floor(y + s), t = (i + j) * G2;
            const x0 = x - (i - t), y0 = y - (j - t);
            const i1 = x0 > y0 ? 1 : 0, j1 = 1 - i1;
            const x1 = x0 - i1 + G2, y1 = y0 - j1 + G2, x2 = x0 - 1 + 2 * G2, y2 = y0 - 1 + 2 * G2;
            const ii = i & 255, jj = j & 255;
            // 支撑半径外的贡献为零。非有限坐标沿用旧实现的零返回值。
            if (!Number.isFinite(t)) return 0;
            let n = 0, tt, g;
            tt = Math.max(0, 0.5 - x0 * x0 - y0 * y0);
            g = ii + P[jj];
            tt *= tt;
            n += tt * tt * (gx[g] * x0 + gy[g] * y0);
            tt = Math.max(0, 0.5 - x1 * x1 - y1 * y1);
            g = ii + i1 + P[jj + j1];
            tt *= tt;
            n += tt * tt * (gx[g] * x1 + gy[g] * y1);
            tt = Math.max(0, 0.5 - x2 * x2 - y2 * y2);
            g = ii + 1 + P[jj + 1];
            tt *= tt;
            n += tt * tt * (gx[g] * x2 + gy[g] * y2);
            return 70 * n;
        };
    }
    const F3 = 1 / 3, G3 = 1 / 6;
    const g3 = [1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 0, 1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, -1, 0, 1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1];
    function simplex3(seed: number): (x: number, y: number, z: number) => number {
        const P = perm(seed);
        const gx = new Float64Array(512), gy = new Float64Array(512), gz = new Float64Array(512);
        for (let i = 0; i < P.length; i++) {
            const g = (P[i] % 12) * 3;
            gx[i] = g3[g];
            gy[i] = g3[g + 1];
            gz[i] = g3[g + 2];
        }
        return function (x, y, z) {
            const s = (x + y + z) * F3;
            const i = Math.floor(x + s), j = Math.floor(y + s), k = Math.floor(z + s);
            const t = (i + j + k) * G3;
            const x0 = x - (i - t), y0 = y - (j - t), z0 = z - (k - t);
            // 三次比较直接给出最大轴和前两轴。相等时仍按 x、y、z 顺序优先。
            const xy = +(x0 >= y0), xz = +(x0 >= z0), yz = +(y0 >= z0);
            const i1 = xy & xz, j1 = (1 - xy) & yz, k1 = 1 - i1 - j1;
            const i2 = xy | xz, j2 = (1 - xy) | yz, k2 = 2 - i2 - j2;
            const x1 = x0 - i1 + G3, y1 = y0 - j1 + G3, z1 = z0 - k1 + G3;
            const x2 = x0 - i2 + 2 * G3, y2 = y0 - j2 + 2 * G3, z2 = z0 - k2 + 2 * G3;
            const x3 = x0 - 1 + 3 * G3, y3 = y0 - 1 + 3 * G3, z3 = z0 - 1 + 3 * G3;
            const ii = i & 255, jj = j & 255, kk = k & 255;
            // 支撑半径外的贡献为零。非有限坐标沿用旧实现的零返回值。
            if (!Number.isFinite(t)) return 0;
            let n = 0, tt, g;
            tt = Math.max(0, 0.6 - x0 * x0 - y0 * y0 - z0 * z0);
            g = ii + P[jj + P[kk]];
            tt *= tt;
            n += tt * tt * (gx[g] * x0 + gy[g] * y0 + gz[g] * z0);
            tt = Math.max(0, 0.6 - x1 * x1 - y1 * y1 - z1 * z1);
            g = ii + i1 + P[jj + j1 + P[kk + k1]];
            tt *= tt;
            n += tt * tt * (gx[g] * x1 + gy[g] * y1 + gz[g] * z1);
            tt = Math.max(0, 0.6 - x2 * x2 - y2 * y2 - z2 * z2);
            g = ii + i2 + P[jj + j2 + P[kk + k2]];
            tt *= tt;
            n += tt * tt * (gx[g] * x2 + gy[g] * y2 + gz[g] * z2);
            tt = Math.max(0, 0.6 - x3 * x3 - y3 * y3 - z3 * z3);
            g = ii + 1 + P[jj + 1 + P[kk + 1]];
            tt *= tt;
            n += tt * tt * (gx[g] * x3 + gy[g] * y3 + gz[g] * z3);
            return 32 * n;
        };
    }
    function fbm3(n: (x: number, y: number, z: number) => number, x: number, y: number, z: number, oct: number, lac = 2.0, gain = 0.5): number {
        let s = 0, a = 1, f = 1, norm = 0;
        for (let o = 0; o < oct; o++) {
            s += a * n(x * f, y * f, z * f);
            norm += a;
            a *= gain;
            f *= lac;
        }
        return s / norm;
    }
    function ridged3(n: (x: number, y: number, z: number) => number, x: number, y: number, z: number, oct: number): number {
        let s = 0, a = 0.5, f = 1, w = 1, norm = 0;
        for (let o = 0; o < oct; o++) {
            let v = 1 - Math.abs(n(x * f, y * f, z * f));
            v *= v;
            v *= w;
            w = Math.min(1, v * 1.8);
            s += a * v;
            norm += a;
            a *= 0.5;
            f *= 2.1;
        }
        return s / norm;
    }
    function fbm2(n: (x: number, y: number) => number, x: number, y: number, oct: number): number {
        let s = 0, a = 1, f = 1, norm = 0;
        for (let o = 0; o < oct; o++) {
            s += a * n(x * f, y * f);
            norm += a;
            a *= 0.5;
            f *= 2.03;
        }
        return s / norm;
    }
    Object.assign(G, { NoiseCore: { mulberry32, simplex2, simplex3, fbm3, ridged3, fbm2 } } satisfies NoiseCoreScope);
})(typeof self !== 'undefined' ? self : this);
