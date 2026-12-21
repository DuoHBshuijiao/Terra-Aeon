// sv=2 按基岩、搬运覆被、气候和水文派生土壤，旧世界保留原有查表模型。
(function (G: { Climate: { isPolar(k: number): boolean; KOPPEN: string[][] }; Soil?: unknown }) {
    'use strict';
    // [键, 名称, 配色, 基础肥力 0–1, pH, 典型土层厚度 cm, 简介]
    const TYPES: [string,string,string,number,number,number,string][] = [
        ['ice', '冰原与裸岩', '#eef2f5', 0, 0, 0, '冰盖与常年积雪之下没有成形的土壤'],
        ['cryosol', '冻土（冰沼土）', '#b7c2d6', 0.18, 5.6, 40, '多年冻土上的薄层土，夏季表层融化、排水不畅'],
        ['leptosol', '石质薄土', '#a9a196', 0.38, 6.6, 25, '陡坡与高山上的粗骨薄土，岩石近地表'],
        ['fluvisol', '冲积土', '#7fb7b0', 1, 7.1, 160, '河漫滩与三角洲上河水年年淤积的新土，深厚肥沃'],
        ['andosol', '火山灰土', '#9b6f8f', 0.95, 6.0, 110, '火山灰风化而成，疏松多孔，矿质养分丰富'],
        ['histosol', '泥炭沼泽土', '#5f6f5e', 0.38, 4.4, 130, '积水洼地里植物残体堆积成的泥炭，酸而贫瘠，需排水才能耕种'],
        ['solonchak', '盐碱土', '#e3b3cf', 0.14, 9.0, 60, '干旱区盐湖、洼地与海滨，蒸发把盐分留在表层'],
        ['aridisol', '荒漠土', '#ecd49a', 0.34, 8.3, 45, '干旱区的砂砾与钙积层土，有水灌溉才能种植'],
        ['kastanozem', '栗钙土', '#c99a64', 0.74, 7.8, 75, '半干旱草原土，腐殖质层较薄，宜牧，雨水足的年份可耕'],
        ['chernozem', '黑钙土（黑土）', '#4f3f33', 1, 7.1, 130, '温带草原下深厚的黑色腐殖质层，世上最肥的旱作土'],
        ['luvisol', '棕壤（淋溶土）', '#c7a27a', 0.86, 6.2, 110, '温带落叶林与地中海地区的棕色土，黏粒下移，耕性良好'],
        ['podzol', '灰化土', '#cfc3d3', 0.48, 4.5, 60, '寒湿针叶林下强烈淋洗的酸性土，表层灰白'],
        ['acrisol', '红壤', '#e3a061', 0.6, 5.0, 170, '亚热带湿润区的红色酸性土，铁铝富集，需施肥改良'],
        ['ferralsol', '砖红壤', '#c4573c', 0.5, 4.8, 320, '热带雨林下长期风化的铁铝土，深厚而养分少'],
        ['vertisol', '变性土（黑黏土）', '#7d6a83', 0.8, 7.6, 110, '干湿季分明的平原上的胀缩黏土，干裂湿黏，肥力较高']
    ];
    const T = Object.fromEntries(TYPES.map((t: [string, ...unknown[]], i: number) => [t[0], i]));
    const NONE = 255;
    interface SoilWorld {
        P: {
            W: number;
            H: number;
            elev: Float32Array;
            lithology?: Uint8Array;
            volcanoes?: number[][];
            sedimentDepth?: Float32Array;
            erosionRate?: Float32Array;
            glacialErosion?: Float32Array;
        };
        Cl: {
            Tann: Float32Array;
            Pann: Float32Array;
            koppen: Uint8Array;
            snow: Uint8Array;
            frost: Uint8Array;
            dryStress: Uint8Array;
            wetStress: Uint8Array;
            thermalStress: Uint8Array;
            snowLine?: Float32Array;
            biome: Uint8Array;
            veg: Uint8Array;
            weather?: { cW: number; cH: number; U: Float32Array[]; V: Float32Array[] };
        };
        Hy: {
            lake: Uint8Array;
            q: Float32Array;
            qth: number;
            filled: Float32Array;
            down?: Int32Array;
            wetland?: Uint8Array;
            deltaSoft?: Float32Array;
        };
        cfg?: { radius?: number; soilV?: number };
        soloSoil?: SoilData;
    }
    interface SoilData {
        W: number;
        H: number;
        type: Uint8Array;
        fert: Uint8Array;
        depth: Uint16Array;
        ph: Uint8Array;
        used: Float64Array;
        mineral?: Float32Array;
        organic?: Float32Array;
        salinity?: Float32Array;
        clay?: Float32Array;
        tephra?: Float32Array;
        loess?: Float32Array;
        floodplain?: Float32Array;
    }
    const clamp = (v: number): number => Math.max(0, Math.min(1, v));
    const modern = (w: SoilWorld): boolean => (w.cfg?.soilV ?? 0) >= 2;
    const cache = new WeakMap<
        SoilWorld['Cl'],
        WeakMap<
            SoilWorld['Hy'],
            {
                P: SoilWorld['P'];
                radius: number;
                modern: boolean;
                data: SoilData;
            }
        >
    >();

    const smooth = (a: number, b: number, x: number) => {
        const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
        return t * t * (3 - 2 * t);
    };
    // 旧规则（1.6.2 及以前的世界）：农业潜力里的“土壤”只按柯本带粗估
    const legacyFactor = (k: number) => (k === 0 ? 0.6 : G.Climate.isPolar(k) ? 0.2 : 1);
    // 两种物源共用同一季风场。每步沉降一部分，其余沿风双线性分配，跨日界线循环。
    function deposits(world: SoilWorld, land: Uint8Array, cosL: Float32Array, km: number) {
        const { P, Cl, Hy } = world,
            { W, H } = P,
            n = W * H;
        const tephra = new Float32Array(n),
            loess = new Float32Array(n);
        const till = new Float32Array(n);
        const weather = Cl.weather;
        const cw = weather?.cW || W,
            ch = weather?.cH || H;
        const U = weather?.U ?? [], V = weather?.V ?? [];
        const seasons = Math.min(U.length, V.length);
        const vx = new Float32Array(cw * ch),
            vy = new Float32Array(cw * ch);
        for (let j = 0; j < cw * ch && seasons; j++) {
            let u = 0,
                v = 0;
            for (let s = 0; s < seasons; s++) {
                u += U[s][j];
                v -= V[s][j]; // 北风分量转成向南递增的行坐标
            }
            const scale = Math.max(seasons, Math.hypot(u, v));
            vx[j] = u / scale;
            vy[j] = v / scale;
        }
        const wrap = (x: number): number => ((x % W) + W) % W;
        const ice = P.glacialErosion;
        const scour = (j: number): number => (ice ? smooth(1, 80, ice[j]) : Number(Cl.snow[j] === 2));
        for (let i = 0; i < n; i++) {
            if (!land[i]) continue;
            const x = i % W,
                row = i - x;
            const edge = Math.max(
                scour(row + wrap(x - 1)),
                scour(row + wrap(x + 1)),
                scour(i < W ? i : i - W),
                scour(i + W < n ? i + W : i)
            );
            till[i] = edge * (1 - scour(i));
            const basin = Math.max(
                smooth(0, 15, (Hy.filled?.[i] ?? P.elev[i]) - P.elev[i]),
                Hy.down?.[i] === -1 ? 1 : 0,
                0.25 * (1 - smooth(200, 1200, P.elev[i]))
            );
            loess[i] = 0.75 * basin * smooth(0.42, 0.92, Cl.dryStress[i] / 255) + 0.8 * till[i];
        }
        for (const [x, y] of P.volcanoes || []) {
            if (y >= 0 && y < H) tephra[Math.floor(y) * W + wrap(Math.floor(x))] += 3;
        }
        const steps = Math.min(18, Math.max(3, Math.ceil(500 / km)));
        const a = new Float32Array(n),
            b = new Float32Array(n);
        function advect(out: Float32Array, reach: number): void {
            let src = a,
                dst = b;
            src.set(out);
            out.fill(0);
            const fall = 1 - Math.exp(-km / reach);
            for (let step = 0; step < steps; step++) {
                dst.fill(0);
                for (let i = 0; i < n; i++) {
                    if (!src[i]) continue;
                    const x = i % W,
                        y = (i - x) / W;
                    const j = Math.floor(((y + 0.5) * ch) / H) * cw + Math.floor(((x + 0.5) * cw) / W);
                    const settle = step === steps - 1 ? 1 : fall + (1 - fall) * 0.15 * smooth(600, 2400, Cl.Pann[i]);
                    out[i] += src[i] * settle;
                    const mass = src[i] * (1 - settle);
                    if (!mass) continue;
                    const u = x + vx[j] / Math.max(0.3, cosL[y]),
                        v = Math.max(0, Math.min(H - 1, y + vy[j]));
                    const l = Math.floor(u),
                        top = Math.floor(v),
                        fx = u - l,
                        fy = v - top;
                    const left = wrap(l),
                        right = wrap(l + 1),
                        r0 = top * W,
                        r1 = Math.min(top + 1, H - 1) * W;
                    dst[r0 + left] += mass * (1 - fx) * (1 - fy);
                    dst[r0 + right] += mass * fx * (1 - fy);
                    dst[r1 + left] += mass * (1 - fx) * fy;
                    dst[r1 + right] += mass * fx * fy;
                }
                [src, dst] = [dst, src];
            }
        }
        advect(tephra, 110);
        advect(loess, 220);
        return { tephra, loess, till };
    }
    // M5。覆被厚度用米，土层输出沿用厘米和十分之一 pH。灰尘厚度为稳态等效量。
    function clorpt(
        world: SoilWorld,
        land: Uint8Array,
        cosL: Float32Array,
        km: number,
        slope: Float32Array,
        plain: Int8Array,
        coastal: (x: number, y: number) => boolean
    ): SoilData {
        const { P, Cl, Hy } = world,
            { W, H } = P,
            n = W * H;
        const { tephra, loess, till } = deposits(world, land, cosL, km);
        const type = new Uint8Array(n).fill(NONE),
            fert = new Uint8Array(n);
        const depth = new Uint16Array(n),
            ph = new Uint8Array(n);
        const mineral = new Float32Array(n),
            organic = new Float32Array(n);
        const salinity = new Float32Array(n),
            clay = new Float32Array(n),
            floodplain = new Float32Array(n);
        const baseMineral = [0.44, 0.94, 0.74, 0.67],
            baseClay = [0.12, 0.46, 0.32, 0.29];
        const basePh = [6.2, 7.3, 8.1, 6.9],
            weathering = [0.53, 0.85, 0.77, 1.05];
        for (let i = 0; i < n; i++) {
            if (!land[i]) continue;
            const h = P.elev[i],
                t = Cl.Tann[i],
                rain = Cl.Pann[i],
                s = slope[i];
            const dry = Cl.dryStress[i] / 255,
                excess = Cl.wetStress[i] / 255;
            const warmth = smooth(-8, 23, t),
                water = smooth(80, 1350, rain);
            const moist = smooth(0.35, 1.8, rain / (400 + 19 * Math.max(0, t)));
            const leach = moist * (0.55 + 0.45 * warmth) * (1 - 0.4 * dry);
            const rock = P.lithology?.[i] ?? (h > 1600 || s > 14 ? 0 : 3);
            const wear = Math.max(0, P.erosionRate?.[i] ?? 0);
            const erosion = smooth(2, 35, s);
            const ice = smooth(1, 100, P.glacialErosion?.[i] ?? 0);
            const cold = Math.max(
                1 - smooth(-10, 4, t),
                Cl.snowLine ? smooth(-1300, 80, h - Cl.snowLine[i]) : Number(Cl.snow[i] === 2)
            );
            const flood = (floodplain[i] = clamp(
                Math.max(Hy.deltaSoft?.[i] ?? 0, plain[i] >= 0 ? 0.65 + 0.17 * plain[i] : 0) * (1 - smooth(3, 13, s))
            ));
            const wet = Hy.wetland?.[i] ? 1 : 0;
            const y = Math.floor(i / W),
                x = i % W;
            let lake = 0;
            for (let dy = -1; dy <= 1; dy++)
                for (let dx = -1; dx <= 1; dx++) {
                    if (y + dy >= 0 && y + dy < H && Hy.lake[(y + dy) * W + ((x + dx + W) % W)]) lake = 1;
                }
            const terminal = Hy.down?.[i] === -1 && !coastal(x, y);
            const saltSource = Math.max(
                lake * 0.82,
                terminal ? 1 : 0,
                h < 25 && coastal(x, y) ? 1 - smooth(1, 25, h) : 0,
                smooth(0, 8, (Hy.filled?.[i] ?? h) - h),
                0.6 * wet,
                0.25 * flood
            );
            salinity[i] = saltSource * smooth(0.25, 0.9, dry) * (1 - 0.8 * moist);
            // M2 的末步剥蚀率按 0.1 个演化周期折算，避免重新覆盖已经出露的岩石。
            const sediment = Math.max(0, (P.sedimentDepth?.[i] ?? 0) - 0.1 * wear);
            const alluvium = Math.min(3, sediment + 1.3 * flood);
            const ash = Math.min(2, tephra[i]),
                dust = Math.min(2, loess[i]),
                drift = 0.65 * till[i];
            const cover = alluvium + ash + dust + drift;
            const mix = smooth(0, 1.8, cover);
            const blend = (bed: number, river: number, volcanic: number, wind: number, glacial: number): number =>
                cover
                    ? bed * (1 - mix) +
                      (mix * (alluvium * river + ash * volcanic + dust * wind + drift * glacial)) / cover
                    : bed;
            const carbonate = rock === 2 ? 1 - mix : 0;
            const karst = carbonate * moist * warmth;
            const weather = (0.12 + 1.7 * water * (0.25 + 0.75 * warmth)) * weathering[rock];
            const shield = (1 - 0.88 * ice) * (1 - 0.84 * erosion) * (1 - 0.55 * smooth(1, 60, wear));
            const layer = (weather * shield * (1 - 0.52 * karst) + cover * (1 - 0.68 * erosion)) * (1 - 0.95 * cold);
            depth[i] = Math.round(100 * Math.min(5, layer));
            const refresh = clamp(
                0.8 * flood + 0.6 * smooth(0, 1, sediment) + ash + 0.24 * smooth(0, 10, wear) * (1 - erosion)
            );
            mineral[i] = clamp(blend(baseMineral[rock], 0.85, 0.98, 0.83, 0.65) * (1 - 0.77 * leach) + refresh * 0.43);
            // 气候限定的植被生产力不读取校正后的 veg，保证冷读快照派生结果一致。
            const npp = Math.min(1 / (1 + Math.exp(1.315 - 0.119 * t)), 1 - Math.exp(-0.000664 * rain));
            const growth = Math.max(npp * (1 - 0.45 * dry), smooth(-7, 12, t) * Math.max(0.8 * flood, 0.85 * wet));
            organic[i] = clamp(
                (growth * (1 - 0.76 * smooth(9, 27, t)) + 0.35 * wet + 0.23 * dust) *
                    (1 - 0.8 * cold) *
                    (1 - 0.6 * erosion)
            );
            const acidity =
                blend(basePh[rock], 7.1, 6.5, 7.45, 6.8) -
                (2.15 * leach + 0.8 * wet) * (1 - 0.8 * carbonate) +
                dry * (1 - moist) +
                1.3 * salinity[i];
            ph[i] = Math.round(10 * Math.max(3.5, Math.min(10, acidity)));
            clay[i] = clamp(
                blend(baseClay[rock], 0.31, 0.35, 0.28, 0.19) +
                    0.16 * warmth * water * (1 - mix) +
                    0.14 * wet +
                    0.09 * (Hy.deltaSoft?.[i] ?? 0) -
                    0.13 * erosion
            );
            const chemistry = 0.13 + 0.62 * mineral[i] + 0.38 * organic[i];
            const texture = 0.65 + 0.35 * smooth(0.05, 0.24, clay[i]);
            const retention = texture * (1 - 0.45 * karst) * (1 - 0.52 * wet);
            const response = 1 - 0.65 * smooth(0.75, 2.9, Math.abs(acidity - 6.65));
            const productive =
                chemistry * retention * response * smooth(0, 0.85, layer) * (1 - 0.95 * salinity[i]) * (1 - cold);
            fert[i] = Math.round(255 * clamp(productive));

            // 诊断标签不反向查表调节肥力。
            let key: string;
            if (Cl.snow[i] === 2 || Cl.koppen[i] === 21) key = 'ice';
            else if (Cl.frost[i] === 2 || t < -4) key = 'cryosol';
            else if (salinity[i] > 0.52) key = 'solonchak';
            else if (layer < 0.22 || (ice > 0.8 && cover < 0.3)) key = 'leptosol';
            else if (wet && organic[i] > 0.52) key = 'histosol';
            else if (ash > 0.12 && ash > 0.35 * cover) key = 'andosol';
            else if (flood > 0.4 || alluvium > 0.75) key = 'fluvisol';
            else if (clay[i] > 0.44 && dry > 0.32 && excess > 0.18 && s < 6) key = 'vertisol';
            else if (rain < 260 || (dry > 0.85 && rain < 450)) key = 'aridisol';
            else if (leach > 0.78 && t > 20) key = 'ferralsol';
            else if (leach > 0.58 && t > 13) key = 'acrisol';
            else if (t < 9 && acidity < 5.6 && carbonate < 0.3) key = 'podzol';
            else if (organic[i] > 0.42 && acidity > 6 && rain < 1250) key = 'chernozem';
            else if (dry > 0.42 && rain < 650) key = 'kastanozem';
            else key = 'luvisol';
            type[i] = T[key];
        }
        return {
            W,
            H,
            type,
            fert,
            depth,
            ph,
            mineral,
            organic,
            salinity,
            clay,
            tephra,
            loess,
            floodplain,
            used: shares(type, W, cosL)
        };
    }

    function compute(world: SoilWorld): SoilData {
        const { P, Cl, Hy } = world, W = P.W, H = P.H, N = W * H, e = P.elev;
        const radius = world.cfg?.radius || 6400, cellKm = 2 * Math.PI * radius / W;
        const lake = Hy.lake, q = Hy.q, qth = Hy.qth || 1, filled = Hy.filled, wet = Hy.wetland, delta = Hy.deltaSoft;
        const land = new Uint8Array(N);
        for (let i = 0; i < N; i++)
            land[i] = e[i] > 0 && !lake[i] && Cl.koppen[i] !== NONE ? 1 : 0;
        const cosL = new Float32Array(H);
        for (let y = 0; y < H; y++)
            cosL[y] = Math.max(0.05, Math.cos((90 - (y + 0.5) / H * 180) * Math.PI / 180));
        const at = (x: number, y: number) => y < 0 || y >= H ? -1 : y * W + ((x % W) + W) % W;
        // 坡度（米/公里）
        const slope = new Float32Array(N);
        for (let y = 0; y < H; y++)
            for (let x = 0; x < W; x++) {
                const i = y * W + x;
                if (!land[i])
                    continue;
                const l = e[at(x - 1, y)], r = e[at(x + 1, y)], u = e[at(x, Math.max(0, y - 1))], d = e[at(x, Math.min(H - 1, y + 1))];
                const gx = (Math.max(0, r) - Math.max(0, l)) / (2 * cellKm * cosL[y]), gy = (Math.max(0, d) - Math.max(0, u)) / (2 * cellKm);
                slope[i] = Math.hypot(gx, gy);
            }
        // 河漫滩：河道两侧低平处（大河更宽），只铺到不高出河面太多、坡度平缓的地方
        const plain = new Int8Array(N).fill(-1), ref = new Float32Array(N);
        let front = [];
        for (let i = 0; i < N; i++) {
            if (!land[i] || q[i] < qth * 1.5)
                continue;
            const r = q[i] >= qth * 30 ? 2 : q[i] >= qth * 6 ? 1 : 0;
            plain[i] = r;
            ref[i] = e[i];
            front.push(i);
        }
        for (let step = 0; step < 2 && front.length; step++) {
            const next = [];
            for (const i of front) {
                const b = plain[i] - 1;
                if (b < 0)
                    continue;
                const y = (i / W) | 0, x = i - y * W;
                for (let dy = -1; dy <= 1; dy++)
                    for (let dx = -1; dx <= 1; dx++) {
                        const j = at(x + dx, y + dy);
                        if (j < 0 || !land[j] || plain[j] >= b || slope[j] > 7 || e[j] > ref[i] + 60)
                            continue;
                        plain[j] = b;
                        ref[j] = ref[i];
                        next.push(j);
                    }
            }
            front = next;
        }
        if (modern(world)) return clorpt(world, land, cosL, cellKm, slope, plain, coastal);
        // 火山：俯冲带火山弧约 260 km 内的火山灰（火山多落在岸外的海沟一侧，火山灰随风落到岸上的山地与平原）
        const volc = new Uint8Array(N), vr = Math.max(3, Math.round(260 / cellKm));
        for (const [vx, vy] of P.volcanoes || []) {
            const cy = Math.floor(vy);
            for (let dy = -vr; dy <= vr; dy++) {
                const y = cy + dy;
                if (y < 0 || y >= H)
                    continue;
                const rx = Math.min(W / 2, Math.ceil(vr / cosL[y]));
                for (let dx = -rx; dx <= rx; dx++) {
                    const ky = dy, kx = dx * cosL[y];
                    if (kx * kx + ky * ky <= vr * vr)
                        volc[at(Math.floor(vx) + dx, y)] = 1;
                }
            }
        }
        // 干旱区的湖滨（盐湖）
        const nearLake = new Uint8Array(N);
        for (let y = 0; y < H; y++)
            for (let x = 0; x < W; x++) {
                const i = y * W + x;
                if (!lake[i])
                    continue;
                for (let dy = -2; dy <= 2; dy++)
                    for (let dx = -2; dx <= 2; dx++) {
                        const j = at(x + dx, y + dy);
                        if (j >= 0)
                            nearLake[j] = 1;
                    }
            }
        const type = new Uint8Array(N).fill(NONE), fert = new Uint8Array(N), depth = new Uint16Array(N), ph = new Uint8Array(N);
        const Ta = Cl.Tann, Pa = Cl.Pann, K = Cl.koppen, B = Cl.biome, snow = Cl.snow, frost = Cl.frost;
        for (let i = 0; i < N; i++) {
            if (!land[i])
                continue;
            const k = K[i], code = G.Climate.KOPPEN[k][0], t = Ta[i], p = Pa[i], s = slope[i], h = e[i], y = (i / W) | 0, x = i - y * W;
            const dry = Cl.dryStress[i] / 255, excess = Cl.wetStress[i] / 255;
            const arid = k === 3 || k === 4 || p < 260, semi = k === 5 || k === 6;
            let c;
            if (snow[i] === 2 || k === 21)
                c = T['ice'];
            else if (k === 20 || (code[0] === 'D' && code[2] === 'd') || frost[i] === 2)
                c = T['cryosol'];
            else if (s > 12 || (h > 3000 && (s > 5 || B[i] === 12)))
                c = T['leptosol'];
            else if (wet && wet[i] && (t < 8 || p > 1800) && dry < 0.55)
                c = T['histosol'];
            else if (plain[i] >= 0 || (wet && wet[i]) || (delta && delta[i] > 0.35))
                c = T['fluvisol'];
            else if ((arid || semi && p < 380) && (nearLake[i] || (filled && filled[i] - h > 3 && s < 3) || (h < 40 && s < 2 && coastal(x, y))))
                c = T['solonchak'];
            else if (volc[i] && p >= 350)
                c = T['andosol'];
            else if (t > -3 && t < 7 && p > 550 && dry < 0.32 && s < 1.2 && h < 400)
                c = T['histosol'];
            else if (arid)
                c = T['aridisol'];
            else if (k === 5)
                c = s < 3 && p >= 450 && dry > 0.42 && excess > 0.28 ? T['vertisol'] : p >= 350 ? T['kastanozem'] : T['aridisol'];
            else if (k === 6)
                c = T['kastanozem'];
            else if (t > 14 && s < 2.5 && p >= 550 && p <= 2000 && dry > 0.48 && excess > 0.42)
                c = T['vertisol'];
            else if (k === 0)
                c = T['ferralsol'];
            else if (k === 1)
                c = p > 2000 ? T['ferralsol'] : T['acrisol'];
            else if (k === 2)
                c = s < 2.5 && p >= 650 && p < 1200 && dry > 0.42 && excess > 0.28 ? T['vertisol'] : p > 1600 ? T['ferralsol'] : T['acrisol'];
            else if ((code[0] === 'D' || code[0] === 'C') && code[2] === 'c')
                c = T['podzol'];
            else if (code[0] === 'D')
                c = B[i] === 2 ? T['podzol'] : B[i] === 3 ? T['chernozem'] : T['luvisol'];
            else if (k === 9 || k === 11)
                c = t >= 15 && p >= 1000 ? T['acrisol'] : B[i] === 3 ? T['chernozem'] : T['luvisol'];
            else
                c = B[i] === 3 ? T['chernozem'] : T['luvisol'];
            const D = TYPES[c], thin = c === T['leptosol'] ? 1 - 0.3 * smooth(12, 40, s) : 1 - 0.35 * smooth(4, 12, s);
            type[i] = c;
            // 湿季盈水在坡地侵蚀表土，在湿热、少旱的老土上加重淋洗。
            const erosion = excess * smooth(1, 12, s) * 0.17;
            const leaching = excess * (1 - dry) * (c === T['acrisol'] || c === T['ferralsol'] || c === T['podzol'] ? 0.13 : 0);
            const salt = c === T['solonchak'] || c === T['aridisol'] ? dry * 0.16 : 0;
            fert[i] = Math.round(255 * D[3] * thin * (1 - erosion - leaching - salt));
            depth[i] = Math.round(D[5] * thin * (1 - erosion));
            // Surface pH responds to climatic leaching and base accumulation even within one soil group.
            // Parent material remains a first-order influence in peat, saline soils and volcanic ash.
            if (c !== T['ice']) {
                const moistureRatio = p / (400 + 19 * Math.max(0, t));
                const regionalPh = 7.8 - 2.45 * smooth(0.30, 1.65, moistureRatio);
                const material = c === T['histosol'] || c === T['solonchak'] || c === T['andosol'] ? 0.56 : 0.36;
                ph[i] = Math.round(10 * (material * D[4] + (1 - material) * regionalPh + salt * 0.55 - leaching));
            }
        }
        function coastal(x: number, y: number) {
            for (let dy = -1; dy <= 1; dy++)
                for (let dx = -1; dx <= 1; dx++) {
                    const j = at(x + dx, y + dy);
                    if (j >= 0 && e[j] <= 0 && !lake[j])
                        return true;
                }
            return false;
        }
        return { W,H,type,fert,depth,ph,used:shares(type,W,cosL) };
    }
    function shares(type: Uint8Array, W: number, cosL: Float32Array): Float64Array {
        const N = type.length;
        // 各土类按真实面积（纬度加权）所占陆地份额
        const used = new Float64Array(TYPES.length);
        let area = 0;
        for (let i = 0; i < N; i++)
            if (type[i] !== NONE) {
                const a = cosL[(i / W) | 0];
                used[type[i]] += a;
                area += a;
            }
        for (let c = 0; c < used.length; c++) used[c] = area ? used[c] / area : 0;
        return used;
    }
    function of(world: SoilWorld): SoilData {
        if (world.soloSoil) return world.soloSoil;
        const radius = world.cfg?.radius || 6400;
        let byHydro = cache.get(world.Cl);
        if (!byHydro) {
            byHydro = new WeakMap();
            cache.set(world.Cl, byHydro);
        }
        const old = byHydro.get(world.Hy);
        if (old && old.P === world.P && old.radius === radius && old.modern === modern(world)) return old.data;
        const data = compute(world);
        byHydro.set(world.Hy, { P: world.P, radius, modern: modern(world), data });
        return data;
    }
    function reconcile(world: SoilWorld): void {
        if (!modern(world)) return;
        const soil = of(world);
        if (!soil.salinity || !soil.floodplain) return;
        const { Cl, Hy } = world;
        for (let i = 0; i < soil.type.length; i++) {
            if (soil.type[i] === NONE || Cl.snow[i] === 2 || Cl.frost[i] === 2) continue;
            const t = Cl.Tann[i],
                salt = soil.salinity[i],
                flood = soil.floodplain[i];
            if (salt > 0.52) {
                Cl.biome[i] = t > 16 ? 8 : 7;
                Cl.veg[i] = Math.min(Cl.veg[i], Math.round(65 * (1 - salt)));
            } else if (soil.depth[i] < 12 && (world.P.glacialErosion?.[i] ?? 0) > 30) {
                Cl.biome[i] = 12;
                Cl.veg[i] = Math.min(Cl.veg[i], 22);
            } else if (t > 3 && soil.depth[i] > 30 && (flood > 0.4 || Hy.wetland?.[i])) {
                const wet = Hy.wetland?.[i] ? 1 : flood;
                Cl.veg[i] = Math.max(Cl.veg[i], Math.round(215 * wet * (1 - salt) * smooth(2, 13, t)));
                if (Cl.biome[i] === 7 || Cl.biome[i] === 8 || Cl.biome[i] === 3 || Cl.biome[i] === 9)
                    Cl.biome[i] = wet > 0.8 ? (t > 18 ? 10 : 4) : t > 18 ? 9 : 3;
            }
        }
    }
    function tillage(clay: number, iron: boolean): number {
        return 1 - (iron ? 0.08 : 0.48) * smooth(0.32, 0.59, clay);
    }
    // 人文网格（世界网格的一半）上的土壤肥力：取 2×2 原格中陆地格的平均
    function coarseFertility(world: SoilWorld, cw: number, ch: number, iron = false): Float32Array {
        const S = of(world),
            out = new Float32Array(cw * ch),
            FW = S.W;
        for (let y = 0; y < ch; y++)
            for (let x = 0; x < cw; x++) {
                let sum = 0,
                    n = 0;
                for (let k = 0; k < 4; k++) {
                    const j = (2 * y + (k >> 1)) * FW + 2 * x + (k & 1);
                    if (S.type[j] !== NONE) {
                        sum += S.fert[j] * (S.clay ? tillage(S.clay[j], iron) : 1);
                        n++;
                    }
                }
                out[y * cw + x] = n ? sum / n / 255 : 0;
            }
        return out;
    }
    function ironGain(world: SoilWorld, W: number, H: number, pot: Float32Array, regions: Int32Array, count: number) {
        const early = coarseFertility(world, W, H);
        const iron = coarseFertility(world, W, H, true);
        const cell = new Float32Array(W * H),
            region = new Float32Array(count + 1),
            weight = new Float64Array(count + 1);
        const response = (value: number): number => Math.min(1, 0.15 + 0.95 * value) ** 0.78;
        for (let i = 0; i < cell.length; i++) {
            const r = regions[i];
            if (r <= 0 || !(pot[i] > 0)) continue;
            // 与 Society 的农业响应曲线保持一致，不对原有水利改良重复加成。
            const gain = Math.max(0, Math.min(1 - pot[i], pot[i] * (response(iron[i]) / response(early[i]) - 1)));
            cell[i] = gain / Math.max(1e-6, 1 - pot[i]);
            region[r] += gain;
            weight[r] += pot[i];
        }
        for (let r = 1; r <= count; r++) region[r] = weight[r] ? (0.5 * region[r]) / weight[r] : 0;
        return { cell, region };
    }
    function sample(world: SoilWorld, fi: number) {
        const S = of(world),
            c = S.type[fi];
        if (c === NONE) return null;
        const { Cl } = world;
        return {
            ...(S.clay
                ? {
                      clay: S.clay[fi],
                      mineral: S.mineral?.[fi],
                      organic: S.organic?.[fi],
                      salinity: S.salinity?.[fi],
                      tephra: S.tephra?.[fi],
                      loess: S.loess?.[fi],
                      tillage: tillage(S.clay[fi], false)
                  }
                : {}),
            type: c,
            fert: S.fert[fi] / 255,
            depth: S.depth[fi],
            ph: S.ph[fi] / 10,
            dryStress: Cl.dryStress[fi] / 255,
            wetStress: Cl.wetStress[fi] / 255,
            thermalStress: Cl.thermalStress[fi] / 255
        };
    }
    G.Soil = { TYPES, NONE, of, reconcile, ironGain, coarseFertility, sample, legacyFactor };
})(
    (typeof self === 'undefined' ? globalThis : self) as typeof globalThis & {
        Climate: { isPolar(k: number): boolean; KOPPEN: string[][] };
    }
);
