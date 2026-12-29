// 六个立方体面共用一个球固坐标场。nx,ny,nz 是单位方向，+Y 朝北，+X 对应零经线，−Z 对应东经 90°。
// 只在建场时分配小型噪声表。经纬度格网为格心采样，日界线周期延拓，两极各收敛至唯一值。
const clampByte = (v) => Math.min(255, Math.max(0, v + 0.5)) | 0;
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (t) => t * t * (3 - t * 2);

function makeNoise(seed) {
    const table = new Float32Array(65536);
    let s = seed ^ 0x86d5167b || 1;
    for (let i = 0; i < table.length; i++) {
        s ^= s << 13;
        s ^= s >>> 17;
        s ^= s << 5;
        table[i] = s / 2147483648;
    }
    return (x, y, z) => {
        const i = Math.floor(x),
            j = Math.floor(y),
            k = Math.floor(z);
        const u = smooth(x - i),
            v = smooth(y - j),
            w = smooth(z - k);
        const p = i + 443 * j + 15557 * k;
        const a = mix(table[p & 65535], table[(p + 1) & 65535], u);
        const b = mix(table[(p + 443) & 65535], table[(p + 444) & 65535], u);
        const c = mix(table[(p + 15557) & 65535], table[(p + 15558) & 65535], u);
        const d = mix(table[(p + 16000) & 65535], table[(p + 16001) & 65535], u);
        return mix(mix(a, b, v), mix(c, d, v), w);
    };
}

export function createField({ width, height: rows, elevation: e, colors, radiusKm, seed }) {
    if (
        !Number.isInteger(width) ||
        !Number.isInteger(rows) ||
        width < 1 ||
        rows < 1 ||
        !(radiusKm > 0) ||
        !Number.isFinite(radiusKm) ||
        !(e instanceof Int16Array) ||
        e.length !== width * rows ||
        !(colors instanceof Uint8Array) ||
        colors.length !== e.length * 4
    ) {
        throw new Error('无效的球面地形格网');
    }
    const noise = makeNoise(seed);
    const radius = radiusKm * 1000;
    const cell = (Math.PI * radius) / rows;

    function pole(start) {
        let h = 0,
            r = 0,
            g = 0,
            b = 0,
            lakeArea = 0,
            lakeMeters = 0;
        for (let i = start; i < start + width; i++) {
            h += e[i];
            r += colors[i * 4];
            g += colors[i * 4 + 1];
            b += colors[i * 4 + 2];
            if (e[i] > 0 && !colors[i * 4 + 3]) {
                lakeArea++;
                lakeMeters += e[i];
            }
        }
        return {
            h: h / width,
            r: r / width,
            g: g / width,
            b: b / width,
            lakeArea: lakeArea / width,
            lakeMeters: lakeMeters / width
        };
    }
    const north = pole(0),
        south = pole((rows - 1) * width);

    // 采样暂存量只在一次同步调用内有效。湖面与海底保留各自的物理边界，水陆交界不混色。
    let a, b, c, d, wa, wb, wc, wd, polar, cap, h, lake, roughness;
    function locate(x, y, z) {
        let u = (Math.atan2(-z, x) / (Math.PI * 2) + 0.5) * width - 0.5;
        if (u < 0) u += width;
        if (u >= width) u = 0;
        const v = (0.5 - Math.atan2(y, Math.sqrt(x * x + z * z)) / Math.PI) * rows - 0.5;
        const col = Math.floor(u),
            row = Math.max(0, Math.min(rows - 1, Math.floor(v)));
        const tx = u - col,
            ty = Math.max(0, v - row);
        const step = row + 1 < rows ? width : 0;
        a = row * width + col;
        b = row * width + (col + 1 === width ? 0 : col + 1);
        c = a + step;
        d = b + step;
        wa = (1 - tx) * (1 - ty);
        wb = tx * (1 - ty);
        wc = (1 - tx) * ty;
        wd = tx * ty;
        polar = Math.max(0, -2 * v, 2 * (v + 1 - rows));
        cap = y > 0 ? north : south;
        h = mix(e[a] * wa + e[b] * wb + e[c] * wc + e[d] * wd, cap.h, polar);
        lake = 0;
        if (h <= 0 && e[a] <= 0 && e[b] <= 0 && e[c] <= 0 && e[d] <= 0 && !polar) return 0;
        // 正高程水体为湖泊。湖内用水位，岸外渐变为地表高程，衰减到岸线时位移归零。
        const la = e[a] > 0 && !colors[a * 4 + 3] ? wa : 0;
        const lb = e[b] > 0 && !colors[b * 4 + 3] ? wb : 0;
        const lc = e[c] > 0 && !colors[c * 4 + 3] ? wc : 0;
        const ld = e[d] > 0 && !colors[d * 4 + 3] ? wd : 0;
        const wet = la + lb + lc + ld;
        lake = mix(wet, cap.lakeArea, polar);
        if (lake > 0) {
            const level = mix(e[a] * la + e[b] * lb + e[c] * lc + e[d] * ld, cap.lakeMeters, polar) / lake;
            h = mix(h, level, smooth(Math.min(1, 2 * lake)));
            // 直接毗邻海面的湖泊，过渡带也应保持水色。
            if (!polar && !(colors[a * 4 + 3] | colors[b * 4 + 3] | colors[c * 4 + 3] | colors[d * 4 + 3])) lake = 1;
        }
        return Math.max(0, h);
    }

    // 仅依据格网约束控制起伏，不依赖相机、贴图分辨率与四叉树级数。保留每个原始格心和海岸线。
    function relief() {
        const delta =
            wa * Math.abs(e[a] - h) + wb * Math.abs(e[b] - h) + wc * Math.abs(e[c] - h) + wd * Math.abs(e[d] - h);
        roughness = Math.min(1, delta / (cell * 0.013));
        return Math.min(h * 0.18, cell * 0.035, delta * 0.62) * (1 - polar) * Math.max(0, 1 - lake * 2);
    }

    // 在倾斜的三维格网上逐级细化，先生成山脊，再补入到米级的风化粗糙度。
    const ridgeMeters = Math.max(100, Math.min(7500, cell * 0.38));
    const scale = radius / ridgeMeters;
    function height(x, y, z) {
        locate(x, y, z);
        if (h <= 0 || lake >= 0.5) return Math.max(0, h);
        const amplitude = relief();
        const u = ((2 * x - y + 2 * z) * scale) / 3;
        const v = ((2 * x + 2 * y - z) * scale) / 3;
        const w = ((-x + 2 * y + 2 * z) * scale) / 3;
        const crest = 0.27 - Math.abs(noise(u, v, w));
        const outcrop = noise(w * 3.79, u * 3.79, v * 3.79);
        const grit =
            noise(v * 14.3, w * 14.3, u * 14.3) * 0.12 +
            noise(u * 54.1, v * 54.1, w * 54.1) * 0.04 +
            noise(w * 204.7, u * 204.7, v * 204.7) * 0.013 +
            noise(v * 774.2, w * 774.2, u * 774.2) * 0.004;
        return h + amplitude * (crest * 1.4 + outcrop * 0.34 + grit);
    }

    function paint(x, y, z, out, index, footprintMeters = 0, coastSoil = false) {
        const dry = locate(x, y, z) > 0 && lake < 0.5;
        const land = dry || coastSoil;
        const alpha = land ? 255 : 0;
        const i = a * 4,
            j = b * 4,
            k = c * 4,
            l = d * 4;
        const ai = colors[i + 3] === alpha ? wa : 0;
        const aj = colors[j + 3] === alpha ? wb : 0;
        const ak = colors[k + 3] === alpha ? wc : 0;
        const al = colors[l + 3] === alpha ? wd : 0;
        const wt = ai + aj + ak + al;
        // Fine riverbanks can expose soil under the coarser water mask.
        // Use exactly the same dry neighbours and grain as the adjacent land.
        if (coastSoil && (wt <= 0 || (dry && wt > 0.9999))) return false;
        const norm = wt > 0 ? (1 - polar) / wt : 0;
        const capWeight = wt > 0 ? polar : 1;
        let r = (colors[i] * ai + colors[j] * aj + colors[k] * ak + colors[l] * al) * norm + cap.r * capWeight;
        let g =
            (colors[i + 1] * ai + colors[j + 1] * aj + colors[k + 1] * ak + colors[l + 1] * al) * norm +
            cap.g * capWeight;
        let b0 =
            (colors[i + 2] * ai + colors[j + 2] * aj + colors[k + 2] * ak + colors[l + 2] * al) * norm +
            cap.b * capWeight;
        if (land) {
            relief();
            const u = ((2 * x - y + 2 * z) * radius) / 3;
            const v = ((2 * x + 2 * y - z) * radius) / 3;
            const w = ((-x + 2 * y + 2 * z) * radius) / 3;
            // 按像素足迹平滑滤掉高频，避免远景闪烁。色差反映植被密度、碎石露出，不预烘焙太阳方向。
            let grain = 0,
                exposedRidge = 0;
            for (
                let wavelength = ridgeMeters, weight = 0.12;
                wavelength > Math.max(0.015, footprintMeters);
                wavelength *= 0.19, weight *= 0.9
            ) {
                const f = 1 / wavelength;
                const texture = noise(u * f, v * f, w * f);
                const fade = Math.min(1, 2 - 2 * footprintMeters * f);
                grain += texture * weight * fade;
                if (wavelength === ridgeMeters) exposedRidge = (0.27 - Math.abs(texture)) * fade;
            }
            const snow = Math.min(1, Math.max(0, (b0 - 185) / 50));
            const cover = Math.min(1, Math.max(0, (g - b0) / 35));
            // 近地才解析碎石和土粒。纹理锚定在球体上，极区也无需经度展开。
            if (footprintMeters < 0.13) {
                const scale = Math.min(1, 2 - (2 * footprintMeters) / 0.13);
                const fissures = Math.abs(noise(w * 7, u * 7, v * 7));
                grain += scale * (0.035 - 0.16 * Math.max(0, 1 - 5 * fissures)) * (0.35 + 0.65 * roughness);
            }
            const t = grain * (1 - 0.72 * snow);
            r *= 1 + t;
            g *= 1 + t * (1 + cover * 0.22);
            b0 *= 1 + t * (1 - cover * 0.16);
            const bare =
                Math.min(0.38, Math.max(0, roughness * (0.27 + exposedRidge * 0.35) + (h - 2200) / 18000 + t * 1.8)) *
                (1 - snow);
            r += (132 - r) * bare;
            g += (124 - g) * bare;
            b0 += (115 - b0) * bare;
        } else if (h < -25 && footprintMeters < 25) {
            // 水面几何保持等高，在近距离给未结冰的水面保留细微反射纹理。
            const f = Math.min(1, (-h - 25) / 100, 2 - (2 * footprintMeters) / 25) * Math.max(0, 1 - r / 150);
            const swell = noise((x * radius) / 25, (y * radius) / 9, (z * radius) / 12);
            let ripple = 0;
            if (footprintMeters < 1) {
                ripple = noise(z * radius, x * radius * 2, y * radius * 3) * (1 - footprintMeters);
            }
            const value = f * (swell * 8 + ripple * 5);
            r += value * 0.4;
            g += value;
            b0 += value;
        }
        out[index] = clampByte(r);
        out[index + 1] = clampByte(g);
        out[index + 2] = clampByte(b0);
        out[index + 3] = alpha;
        return !dry;
    }

    return { height, baseHeight: locate, paint };
}
