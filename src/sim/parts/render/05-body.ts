        const { P: PRen, Cl: ClRen, K: KRen, Hy: HyRen, Cv } = world;
        const popPosition = (value: number) => {
            if (!(value > 0))
                return 0;
            if (Cv.stats.populationDensityUniform)
                return 2.5;
            const cuts = Cv.stats.populationDensityBreaks;
            let c = 0;
            while (c < cuts.length && (c === 0 ? value > cuts[c] : value >= cuts[c]))
                c++;
            const lo = c ? cuts[c - 1] : 0, hi = c < cuts.length ? cuts[c] : Cv.stats.populationDensityHigh;
            return c + (hi > lo ? (lo > 0 ? Math.max(0, Math.min(1, Math.log(value / lo) / Math.log(hi / lo))) : Math.max(0, Math.min(1, (value - lo) / (hi - lo)))) : 0.5); // 档内按对数插值：密度是等比变化的
        };
        const WRen = PRen.W, HRen = PRen.H, cWRen = PRen.cW, cHRen = PRen.cH, vW = Cv.W, vH = Cv.H;
        const elevRen = PRen.elev, elevDRen = HyRen.dispElev || PRen.elev; // elevD：与水系对齐的显示地表（湖面齐平、洼地填平、湖口开谷），只用于设色、晕渲与等高线
        const faithful = !!(PRen.terrainImport && !PRen.terrainImport.editor); // 上传图纸：逐像素忠实；编辑器地形：按程序世界渲染
        const surveyedRen = !!PRen.surveyedShore;
        const authoredLakes = surveyedRen || !!(PRen.editedLakes || PRen.terrainImport?.editor);
        // Negative authored lake samples encode depth below their local water surface.
        // Only the marine field may be tested against sea level to draw the ocean.
        const liftedBeds = authoredLakes && HyRen.lakeLv && HyRen.lake.some((wet: number, i: number) => wet && elevRen[i] <= 0);
        const marineElev = liftedBeds ? Float32Array.from(elevRen, (z: number, i: number) => z <= 0 && HyRen.lake[i] ? Math.max(.5, HyRen.lakeLv[i]) : z) : elevRen;
        const inputLakesRen = authoredLakes && HyRen.lakeRel ? null : PRen.editedLakes || PRen.terrainImport?.lakes;
        if (faithful) {
            G.TerrainImport.bind(PRen);
            for (const field of [elevDRen, marineElev, HyRen.lakeSoft, HyRen.lakeView])
                G.Noise.bindTerrain(field, PRen.terrainImport);
            if (surveyedRen) G.Noise.bindSurveyedShore(marineElev, PRen.surveyedShore);
        }
        const n2Ren = G.Noise.simplex2(world.cfg.seed + 4242), j2 = G.Noise.simplex2(world.cfg.seed + 4343);
        const legacyRelief = G.Noise.reliefSampler(WRen,n2Ren,j2);
        function wrappedReliefNoise(gx: number, gy: number, octs: number, amp: number, km: number): number {
            const weight = km < 4.5 && G.MesoTerrain?.sampleMeso && ensureMeso() ? reliefFade((km-1)/3.5) : 1;
            return weight ? weight * legacyRelief(gx,gy,octs,amp) : 0;
        }
        const KC = Uint8Array.from(G.Climate.KOPPEN.flatMap((k: [unknown, unknown, string]) => hexRen(k[2])));
        const BC = Uint8Array.from(G.Climate.BIOMES.flatMap((b: [unknown, string]) => hexRen(b[1])));
        const SC = Uint8Array.from(G.Soil.TYPES.flatMap((t: [unknown, unknown, string]) => hexRen(t[2])));
        const provCountry = Int16Array.from(Cv.provinces.map((p: { country: number }) => p.country));
        const pal: any = {
            ...humanPalette(Cv, provCountry),
            species: Uint8Array.from(Cv.speciesLibraries.flatMap((s: { color: number[] }) => s.color)),
            plate: catPalette(PRen.plates.length, 0.4, 0.78, 6),
            basin: catPalette(HyRen.basinCount + 1, 0.45, 0.76, 7),
            dejure: Uint8Array.from((Cv.dejureTitles || []).flatMap((t: { rgb: number[] }) => t.rgb)) // 法理头衔：配色与历史时间线同一套
        };
        pal.basin.set([236, 232, 222], 0);
        // 行政制度：每个国家按制度类着色（行政制 / 封建制 / 游牧制……），同一制度的相邻国家靠国界区分
        pal.system = new Uint8Array(Math.max(1, Cv.countries.length) * 3);
        // 一种制度一种颜色（参考 CK3 政体地图），同制度的国家连成一片；附庸保留本国制度色、略浅
        if (G.AdminSys) {
            const A = G.AdminSys, top = (i: number) => { let x = i; for (let g = 0; g < 8; g++) {
                const l = Cv.countries[x].liege;
                if (l === undefined || l < 0 || l === x || !Cv.countries[l])
                    break;
                x = l;
            } return x; };
            Cv.countries.forEach((k: { sys: number }) => { k.sys = A.mapClass(k); });
            Cv.countries.forEach((k: any, i: number) => { const t = top(i), cl = k.sys, c = A.COL[cl], w = t !== i ? 0.5 : 0.36; for (let j = 0; j < 3; j++)
                pal.system[i * 3 + j] = Math.round(c[j] * (1 - w) + 255 * w); });
        }
        const cellKmRen = 2 * Math.PI * world.cfg.radius / WRen;
        interface SurfaceTileEntry {
            er: Float32Array;
            cs: Float32Array;
            lb: Float32Array;
            physicalLakes: Uint8Array | null;
            bytes: number;
        }
        const SURFACE_TILE_BUDGET = 32 * 1024 * 1024;
        const surfaceTileCache = new Map<string, SurfaceTileEntry>();
        let surfaceTileBytes = 0;
        // One packed Float64 per land pixel, before applying topic strength.
        // Bound this LRU separately so switching topics cannot evict a surface.
        const SHADE_BUDGET = 6 * 1024 * 1024;
        // Full-resolution overview strips use spare preview space only. Keep
        // a fixed prefix if the grid is too large, avoiding a full LRU churn.
        const overviewBands = new Map<string, SurfaceTileEntry>();
        let overviewBytes = 0, overviewGrid = '';
        function clearOverviewBands(): void {
            for (const band of overviewBands.values()) dropShade(band);
            overviewBands.clear();
            overviewBytes = 0;
        }
        const shadeTiles = new Map<SurfaceTileEntry, { relief: number; values: Float64Array }>();
        let shadeBytes = 0;
        // A real topic switch in the overview predicts another at the next
        // zoom level. Stop warming on the first switch or change of scale.
        let warmScale = 0, warmBytes = 0, warmTiles = 0;
        function dropShade(tile: SurfaceTileEntry): void {
            const hit = shadeTiles.get(tile);
            if (!hit) return;
            shadeBytes -= hit.values.byteLength;
            shadeTiles.delete(tile);
        }
        function reserveShade(tile: SurfaceTileEntry, limit: number): Float64Array | undefined {
            // Lakes and out-of-map rows can only reduce the land count.
            const cs = tile.cs;
            let count = 0;
            for (let i = 0; i < cs.length; i++) if (cs[i] > 0) count++;
            const bytes = count * Float64Array.BYTES_PER_ELEMENT;
            if (!count || bytes > limit) return;
            dropShade(tile);
            while (shadeBytes + bytes > SHADE_BUDGET || shadeTiles.size >= 64) {
                const oldest = shadeTiles.keys().next().value;
                if (!oldest) break;
                dropShade(oldest);
            }
            return new Float64Array(count);
        }
        function getSurfaceTile(key: string): SurfaceTileEntry | undefined {
            const hit = surfaceTileCache.get(key);
            if (!hit) return undefined;
            surfaceTileCache.delete(key);
            surfaceTileCache.set(key, hit);
            return hit;
        }
        function putSurfaceTile(key: string, entry: SurfaceTileEntry): void {
            if (entry.bytes > SURFACE_TILE_BUDGET) return;
            const prev = surfaceTileCache.get(key);
            if (prev) {
                dropShade(prev);
                surfaceTileBytes -= prev.bytes;
                surfaceTileCache.delete(key);
            }
            while (surfaceTileBytes + entry.bytes > SURFACE_TILE_BUDGET && surfaceTileCache.size > 0) {
                const oldestKey = surfaceTileCache.keys().next().value;
                if (oldestKey === undefined) break;
                const oldest = surfaceTileCache.get(oldestKey);
                surfaceTileCache.delete(oldestKey);
                if (oldest) {
                    dropShade(oldest);
                    surfaceTileBytes -= oldest.bytes;
                }
            }
            surfaceTileCache.set(key, entry);
            surfaceTileBytes += entry.bytes;
        }
        // L1/L1.5 地貌控制场与 L2 中观 FastScape 水系缓存（惰性派生，零存档改动，供渲染与 sampleElev 共用）
        let geomorphPack: GeomorphFieldPack | null | undefined;
        let mesoCache: {
            readonly W: number;
            readonly H: number;
        } | null | undefined;
        const geoSampleRen: GeomorphFieldSample = {
            strikeCos2: 1, strikeSin2: 0, tectonicActivity: 0.5,
            wetWindX: 0, wetWindY: 0, orographicWet: 0,
            localRunoff: 0.5, throughflow: 0, glacialIndex: 0,
            aggradation: 0, aeolianX: 0, aeolianY: 0, sandSupply: 0
        };
        const fanSampleRen: AlluvialFanSample = { lift: 0, channelCut: 0, fanMask: 0 };
        const mesoSampleRen = { deltaH: 0, order: 0, gradX: 0, gradY: 0 };
        function ensureGeomorph(): GeomorphFieldPack | null {
            if (geomorphPack !== undefined) return geomorphPack;
            const mod = G.GeomorphFields as GeomorphFieldsApi | undefined;
            geomorphPack = !faithful && !surveyedRen && !PRen.surveyedRelief && mod?.build
                ? mod.build(world)
                : null;
            return geomorphPack;
        }
        function ensureMeso(): typeof mesoCache {
            if (mesoCache !== undefined) return mesoCache;
            const gp = ensureGeomorph();
            const mt = G.MesoTerrain as {
                createCache?: (
                    w: { W: number; H: number; owner: object; elev: Float32Array; seed?: number; cellKm?: number;
                        qth?: number; erodibility?: Float32Array; lake?: Uint8Array; lakeLv?: Float32Array; down?: Int32Array; q?: Float32Array },
                    gp?: GeomorphFieldPack | null,
                    vk?: { near?: (gx: number, gy: number) => boolean; apply?: (gx: number, gy: number, e: number) => number } | null
                ) => { readonly W: number; readonly H: number };
            } | undefined;
            mesoCache = gp && mt?.createCache
                ? mt.createCache({ owner: HyRen, W: WRen, H: HRen, elev: elevDRen, seed: world.cfg.seed, cellKm: cellKmRen,
                    qth: HyRen.qth, erodibility: PRen.erodibility, lake: HyRen.lake, lakeLv: HyRen.lakeLv, down: HyRen.down, q: HyRen.q }, gp, valleys)
                : null;
            return mesoCache;
        }
        // 波长用公里表示。相邻瓦片、逐点取样和导出共享同一组世界坐标。
        function reliefFade(t: number): number {
            t = Math.max(0, Math.min(1, t));
            return t * t * (3 - 2 * t);
        }
        // Renderer-local moving costs for native terrain only. No state from an
        // interrupted tile (including its CoastContext) is shared across jobs.
        const terrainTiming = { rowMs: 0.25, shadeMs: 28, scale: 0 };
        // Keep the Float32 rounding after each horizontal/vertical pass. Once a
        // row is in the ring, the next pass can safely overwrite its input row.
        function terrainLightField(z: Float32Array, w: number, h: number, radius: number): Float32Array {
            const span = radius * 2 + 1, capacity = span + 1;
            const ring = new Float32Array(w * capacity), sums = new Float64Array(w);
            const scan = new Float32Array(w + 2 * radius), out = new Float32Array(z.length);
            function horizontal(input: Float32Array, y: number, dest: number): void {
                const src = y * w;
                for (let x = 0; x < w; x++) scan[x + radius] = Math.max(0, input[src + x]);
                for (let k = 0; k < radius; k++) {
                    scan[k] = scan[radius];
                    scan[w + radius + k] = scan[w + radius - 1];
                }
                let sum = 0;
                for (let k = 0; k < span; k++) sum += scan[k];
                for (let x = 0; x < w - 1; x++) {
                    ring[dest + x] = sum / span;
                    sum += scan[x + span] - scan[x];
                }
                ring[dest + w - 1] = sum / span;
            }
            for (let pass = 0; pass < 2; pass++) {
                const input = pass ? out : z;
                sums.fill(0);
                for (let k = 0; k < span; k++) {
                    const row = k * w;
                    if (k && k <= radius) ring.copyWithin(row, 0, w);
                    else horizontal(input, Math.min(h - 1, Math.max(0, k - radius)), row);
                    for (let x = 0; x < w; x++) sums[x] += ring[row + x];
                }
                for (let y = 0; y < h; y++) {
                    const row = y * w, enter = ((y + span) % capacity) * w, leave = (y % capacity) * w;
                    horizontal(input, Math.min(h - 1, y + radius + 1), enter);
                    for (let x = 0; x < w; x++) {
                        out[row + x] = sums[x] / span;
                        sums[x] += ring[enter + x] - ring[leave + x];
                    }
                }
            }
            return out;
        }
        const INV_SQRT2_REN = 0.7071067811865475;
        function ridgeBasis(along: number, across: number, invWave: number): number {
            const spine = j2((along + across * 0.32) * invWave * 0.54, (across - along * 0.22) * invWave * 1.6);
            const r = 1.035 - Math.sqrt(spine * spine + 0.0064);
            return r * r;
        }
        const mountainScratch = new Float64Array(3);
        function uplandNoise(x: number, y: number, km: number, elevation: number, strikeC2: number, strikeS2: number,
            tect: number, inputs?: Float64Array, i = 0): number {
            if (!inputs || !Number.isFinite(inputs[i])) {
                inputs = mountainScratch;
                i = 0;
                G.Noise.mountainInputs(n2Ren, j2, x, y, inputs, i);
            }
            const zone = inputs[i];
            const hills = reliefFade((zone + 0.35) * 1.55);
            const plateau = reliefFade((elevation - 650) / 1600);
            const rugged = Math.min(1, reliefFade((elevation - 950) / 2300 + zone * 0.55) * (0.72 + 0.56 * tect));
            // 低地保留连片平原。高原面与侵蚀带交替，扭曲场同时控制局部山势。
            const amp = 12 + 105 * hills + plateau * (75 + 85 * hills);
            const dx = inputs[i + 1], dy = inputs[i + 2];
            // Zero ridge weight needs no strike basis. The first three wavelengths all have unit bend.
            // Keep the original octave order and multiplications, including the fade at the last octave.
            if (rugged === 0) {
                let sum = 0, gain = 1;
                const cutoff = 4 * km, ux = x + dx, uy = y + dy;
                for (let wave = 48; wave > 0.09 && wave > cutoff; wave *= 0.40625) {
                    const bend = Math.min(1, 0.22 + wave / 10), invW = 1 / wave;
                    const wx = bend === 1 ? ux : x + dx * bend, wy = bend === 1 ? uy : y + dy * bend;
                    sum += gain * reliefFade(wave / cutoff - 1) * n2Ren(wx * invW, wy * invW);
                    gain *= wave > 2 ? 0.49 : 0.40;
                }
                return amp * sum;
            }
            // 固定 4 方向基（0°/90°/45°/135°）按 (cos2θ, sin2θ) 做 C1 平滑混合：
            // 彻底消除空间变角旋转全局坐标产生的原点杠杆条纹、粗网格折缝与山峰奇点。
            const c2 = Math.max(-1, Math.min(1, strikeC2));
            const s2 = Math.max(-1, Math.min(1, strikeS2));
            const m2 = Math.min(1, c2 * c2 + s2 * s2);
            const iso = (1 - m2) * 0.25;
            const w0 = iso + (c2 > 0 ? c2 * c2 : 0);
            const w90 = iso + (c2 < 0 ? c2 * c2 : 0);
            const w45 = iso + (s2 > 0 ? s2 * s2 : 0);
            const w135 = iso + (s2 < 0 ? s2 * s2 : 0);
            const d45 = (x + y) * INV_SQRT2_REN, d135 = (y - x) * INV_SQRT2_REN;
            const dd45 = (dx + dy) * INV_SQRT2_REN, dd135 = (dy - dx) * INV_SQRT2_REN;
            let sum = 0, weight = 1, gain = 1;
            // 长轴沿构造走向的主脊与交错支脉。逐级衰减，屏幕不足以分辨的频段不采样。
            for (let wave = 48; wave > 0.09 && wave > 4 * km; wave *= 0.40625) {
                const bend = Math.min(1, 0.22 + wave / 10);
                const invW = 1 / wave;
                const wx = x + dx * bend, wy = y + dy * bend;
                const n = n2Ren(wx * invW, wy * invW);
                let ridgeBase = 0;
                if (w0 > 0.001) ridgeBase += w0 * ridgeBasis(wx, wy, invW);
                if (w90 > 0.001) ridgeBase += w90 * ridgeBasis(wy, -wx, invW);
                if (w45 > 0.001 || w135 > 0.001) {
                    const wd45 = d45 + dd45 * bend, wd135 = d135 + dd135 * bend;
                    if (w45 > 0.001) ridgeBase += w45 * ridgeBasis(wd45, wd135, invW);
                    if (w135 > 0.001) ridgeBase += w135 * ridgeBasis(wd135, -wd45, invW);
                }
                const ridge = ridgeBase * weight;
                sum += gain * reliefFade(wave / (4 * km) - 1) *
                    (n * (1 - 0.68 * rugged) + rugged * 1.65 * (ridge - 0.33));
                weight = 0.35 + 0.65 * reliefFade(1.8 * ridge);
                gain *= wave > 2 ? 0.49 : 0.40;
            }
            return amp * sum;
        }
        // 地貌和流域共享格心定位。地貌用原始双线性权重，流域仍用平滑权重。
        function reliefFields(gp: GeomorphFieldPack | null, gx: number, gy: number, e: number, km: number): number {
            const ids: Uint8Array | undefined = HyRen.basinId;
            const flow: Float32Array | undefined = HyRen.q;
            if (!gp && (!ids || !flow)) return 1;
            const x = gx - 0.5, y = Math.max(0, Math.min(HRen - 1, gy - 0.5));
            const ix = Math.floor(x), iy = Math.floor(y);
            const left = ix >= 0 && ix < WRen ? ix : ((ix % WRen) + WRen) % WRen, right = left + 1 === WRen ? 0 : left + 1;
            const row = iy * WRen, next = Math.min(iy + 1, HRen - 1) * WRen;
            const a = row + left, b = row + right, c = next + left, d = next + right;
            const fx = x - ix, fy = y - iy;
            if (gp && gp.W === WRen && gp.H === HRen) {
                // 与 GeomorphFields.sampleFields 的乘加次序、归一化保持一致。
                const wa = (1 - fx) * (1 - fy), wb = fx * (1 - fy), wc = (1 - fx) * fy, wd = fx * fy;
                const C = gp.strikeCos2, S = gp.strikeSin2, T = gp.tectonicActivity, A = gp.aggradation;
                geoSampleRen.strikeCos2 = (C[a]*wa + C[b]*wb + C[c]*wc + C[d]*wd) * (1 / 127);
                geoSampleRen.strikeSin2 = (S[a]*wa + S[b]*wb + S[c]*wc + S[d]*wd) * (1 / 127);
                geoSampleRen.tectonicActivity = (T[a]*wa + T[b]*wb + T[c]*wc + T[d]*wd) * (1 / 255);
                geoSampleRen.aggradation = (A[a]*wa + A[b]*wb + A[c]*wc + A[d]*wd) * (1 / 255);
                geoSampleRen.sandSupply = 0;
                if (km < 2.5 && geoSampleRen.aggradation > 0.3) {
                    const sand = gp.sandSupply;
                    geoSampleRen.sandSupply = (sand[a]*wa + sand[b]*wb + sand[c]*wc + sand[d]*wd) * (1 / 255);
                    if (geoSampleRen.sandSupply > 0.15) {
                        const X = gp.aeolianX, Y = gp.aeolianY;
                        geoSampleRen.aeolianX = (X[a]*wa + X[b]*wb + X[c]*wc + X[d]*wd) * (1 / 127);
                        geoSampleRen.aeolianY = (Y[a]*wa + Y[b]*wb + Y[c]*wc + Y[d]*wd) * (1 / 127);
                    }
                }
            } else if (gp) {
                (G.GeomorphFields as GeomorphFieldsApi).sampleFields(gp, gx, gy, geoSampleRen);
            }
            if (!ids || !flow) return 1;
            const tx = reliefFade(fx), ty = reliefFade(fy);
            const q = e >= 900 ? 0 : (flow[a] * (1 - tx) + flow[b] * tx) * (1 - ty) + (flow[c] * (1 - tx) + flow[d] * tx) * ty;
            const flood = q > 0 ? reliefFade(q / Math.max(1, HyRen.qth || 1)) * (1 - reliefFade(e / 900)) : 0;
            const horizontal = (ids[a] !== ids[b] ? 1 - ty : 0) + (ids[c] !== ids[d] ? ty : 0);
            const vertical = (ids[a] !== ids[c] ? 1 - tx : 0) + (ids[b] !== ids[d] ? tx : 0);
            const divide = Math.max(horizontal * tx * (1 - tx), vertical * ty * (1 - ty));
            return (1 - 0.76 * flood) * (1 + 1.6 * divide);
        }
        // 海岸包络只延伸 2.2 格。留足域扭曲和三次插值余量，整段内陆像素共用判定。
        function farInland(col: number, row: number): boolean {
            if (row < 5 || row + 5 >= HRen) return false;
            for (let y = row - 5; y <= row + 5; y++)
                for (let x = col - 5; x <= col + 5; x++)
                    if (!(marineElev[y * WRen + (x + WRen) % WRen] > 0)) return false;
            return true;
        }
        const naturalRelief = world.cfg.terrainV >= 2 && !world.cfg.earthReference && !world.cfg.terrainInput &&
            !PRen.terrainImport && !PRen.editedLakes && !faithful && !surveyedRen && !PRen.surveyedRelief;
        const ridgeWarp: ((x: number, y: number, rawBase?: number) => number) | null = naturalRelief
            ? G.Noise.ridgeSampler(WRen, HRen, world.cfg.seed, elevDRen, HyRen.lake) : null;
        function ridgeOffset(gx: number, gy: number, km: number, e: number, rawBase?: number, prepared?: number): number {
            if (!ridgeWarp || e <= 450) return 0;
            const residual = prepared !== undefined && Number.isFinite(prepared) ? prepared : ridgeWarp(gx, gy, rawBase);
            // 陡坡上固定的米数上限会把等高线钉回格边。随高程放宽上限，保留低山的保护。
            const limit = 520 + 0.6 * Math.max(0, e - 1000);
            return limit * Math.tanh(residual / limit) *
                reliefFade((e - 450) / 1200) * reliefFade((12 - km) / 6);
        }
        function uplandHeight(gx: number, gy: number, km: number, e: number, floor: number, strength: number, rawBase?: number,
            prepared?: number, inputs?: Float64Array, index = 0): number {
            if (km >= 12 || e <= floor + 2 || faithful || surveyedRen || PRen.surveyedRelief) return e;
            const x = (gx - Math.floor(gx / WRen) * WRen) * cellKmRen, y = gy * cellKmRen;
            const circumference = WRen * cellKmRen;
            const gp = ensureGeomorph();
            const drainage = reliefFields(gp, gx, gy, e, km);
            let strikeC2 = 0.28, strikeS2 = 0.96, tect = 0.5, aggr = 0, sand = 0, aeolX = 0, aeolY = 0;
            let fanDelta = 0;
            if (gp) {
                const mod = G.GeomorphFields as GeomorphFieldsApi;
                strikeC2 = geoSampleRen.strikeCos2;
                strikeS2 = geoSampleRen.strikeSin2;
                tect = geoSampleRen.tectonicActivity;
                aggr = geoSampleRen.aggradation;
                sand = geoSampleRen.sandSupply;
                aeolX = geoSampleRen.aeolianX;
                aeolY = geoSampleRen.aeolianY;
                mod.sampleFanDelta(gp, gx, gy, fanSampleRen);
                if (fanSampleRen.fanMask > 0)
                    fanDelta = (fanSampleRen.lift - fanSampleRen.channelCut) * reliefFade(1 - km / 12);
            }
            const bedrockMask = Math.max(0.06, 1 - 0.92 * aggr);
            const mc = km < 4.5 ? ensureMeso() : null;
            const serial = mc && G.MesoTerrain?.sampleMeso ? reliefFade((4.5-km)/3.5) : 0;
            let d = serial === 1 ? 0 : uplandNoise(x, y, km, e, strikeC2, strikeS2, tect, inputs, index);
            const seam = Math.min(200, circumference * 0.25);
            if (serial < 1 && x > circumference - seam)
                d += (uplandNoise(x - circumference, y, km, e, strikeC2, strikeS2, tect) - d) * reliefFade((x - circumference + seam) / seam);
            // 保留宏观峰顶轮廓，同时在高海拔维持脊线与河谷下切细节；仅对极高处上冲尖峰做平滑封顶。
            const high = reliefFade((e - 4000) / 2000);
            const scale = d >= 0 ? 1 - 0.30 * high : 1 - 0.20 * high;
            d = (d * drainage + Math.max(0, drainage - 1) * 110 * reliefFade(1 - km / 12)) * bedrockMask;
            // L2 中观 FastScape 树枝状侵蚀 + L3 顺坡微冲沟（近景 km < 4.5 渐入）
            let mesoDelta = 0;
            if (serial > 0) {
                const mt = G.MesoTerrain as {
                    sampleMeso?: (cache: unknown, gx: number, gy: number, out: typeof mesoSampleRen, heightOnly?: boolean) => typeof mesoSampleRen;
                } | undefined;
                if (mc && mt?.sampleMeso) {
                    const wave = Math.min(2.5, cellKmRen / 16);
                    mt.sampleMeso(mc, gx, gy, mesoSampleRen, km >= wave / 3);
                    const mesoFade = serial;
                    mesoDelta = mesoSampleRen.deltaH * mesoFade;
                    // Band-limit fine relief below the erosion grid: fold-free warp on octave 1
                    // with C1 4-direction downslope elongation, and decoupled isotropic fine octaves.
                    if (km < wave / 3) {
                        const gMag = Math.hypot(mesoSampleRen.gradX, mesoSampleRen.gradY);
                        const steep = reliefFade(gMag / cellKmRen / 65);
                        const cut = steep * (1 - aggr) * (1 - reliefFade(mesoSampleRen.order / 95));
                        if (cut > 0 && gMag > 1e-6) {
                            const gnx = mesoSampleRen.gradX / gMag;
                            const gny = mesoSampleRen.gradY / gMag;
                            const c2g = gnx * gnx - gny * gny;
                            const s2g = 2 * gnx * gny;
                            const wa = c2g * c2g;
                            const wd = s2g * s2g;
                            const w1 = reliefFade(2 - 6 * km / wave);
                            const w2 = reliefFade(2 - 14 * km / wave);
                            const w3 = reliefFade(2 - 30 * km / wave);
                            const fine = (xx: number): number => {
                                const u = xx / wave;
                                const v = y / wave;
                                let sum = 0;
                                if (w1 > 0) {
                                    const a = u + 0.14 * j2(u * 0.35, v * 0.35);
                                    const b = v + 0.14 * n2Ren(u * 0.35, v * 0.35);
                                    let oct1 = 0;
                                    if (wa > 0.001) {
                                        oct1 += wa * (c2g >= 0 ? n2Ren(a * 0.65, b * 1.35) : n2Ren(b * 0.65, -a * 1.35));
                                    }
                                    if (wd > 0.001) {
                                        const d1 = (a + b) * INV_SQRT2_REN;
                                        const d2 = (b - a) * INV_SQRT2_REN;
                                        oct1 += wd * (s2g >= 0 ? n2Ren(d1 * 0.65, d2 * 1.35) : n2Ren(d2 * 0.65, -d1 * 1.35));
                                    }
                                    sum += 7 * oct1 * w1;
                                }
                                if (w2 > 0) sum += 1.6 * j2(2.4 * u + 13.7, 2.4 * v - 8.3) * w2;
                                if (w3 > 0) sum += 0.35 * n2Ren(5 * u - 4.1, 5 * v + 19.3) * w3;
                                return wave * sum;
                            };
                            let value = fine(x);
                            if (x > circumference - seam) {
                                value += (fine(x - circumference) - value) * reliefFade((x - circumference + seam) / seam);
                            }
                            mesoDelta += cut * value;
                        }
                    }
                }
            }
            // L3 干旱盆地风成沙丘（固定主轴波基按风向分量加权，消除风向偏转造成的全局坐标条纹）
            let duneDelta = 0;
            if (km < 2.5 && sand > 0.15 && aggr > 0.3) {
                const windMag = Math.hypot(aeolX, aeolY);
                if (windMag > 0.12) {
                    const wx = aeolX / windMag, wy = aeolY / windMag;
                    const warp = 0.85 * n2Ren(x / 6.5, y / 6.5);
                    const wx2 = wx * wx, wy2 = wy * wy;
                    let asym = 0;
                    if (wx2 > 0.001) {
                        const px = (wx >= 0 ? x : -x) / 1.6 + warp;
                        asym += wx2 * (Math.sin(px * Math.PI * 2) + 0.28 * Math.sin(px * Math.PI * 4 - 0.6));
                    }
                    if (wy2 > 0.001) {
                        const py = (wy >= 0 ? y : -y) / 1.6 + warp;
                        asym += wy2 * (Math.sin(py * Math.PI * 2) + 0.28 * Math.sin(py * Math.PI * 4 - 0.6));
                    }
                    duneDelta = asym * 14 * sand * aggr * reliefFade(1 - km / 2.5) * Math.min(1, windMag);
                }
            }
            const headroom = e - floor;
            let delta = (ridgeOffset(gx, gy, km, e, rawBase, prepared) * bedrockMask + (d * scale + fanDelta) * (1 - serial) + mesoDelta + duneDelta) * strength * reliefFade(headroom / 130);
            if (delta > 0) {
                const capBlend = reliefFade((e - 4600) / 1200);
                if (capBlend > 0) {
                    const cap = Math.max(160, (PRen.maxE || 6000) + 400 - e);
                    const capped = delta * cap / (delta + cap);
                    delta += (capped - delta) * capBlend;
                }
            }
            return e + Math.max(-0.75 * headroom, delta);
        }
        G.Noise.setCoastScale(cellKmRen);
        // 地形 v2 的海岸（新世界）；旧存档为 v1；编辑器与上传图纸的海岸是作者画定的，不加扭曲。
        // Worker 里可能同时有多个渲染器（地形预览），每次出图前重设一次
        const coastV = world.cfg.earthReference || world.cfg.terrainInput ? 1 : world.cfg.terrainV;
        G.Noise.setCoastVersion(coastV);
        // 陆地等高线层（与 worker 中 23 层 hypsometry 相同：档界按平方递增，低地加密）
        const CLV = contourLevels(PRen.maxE || 6000);
        const CPAPER = hexRen(COMPO.paper), CBIO = COMPO.bio.map(hexRen), CHYP: any = COMPO.hyp.map(([e, c]) => [e, c && hexRen(c as any)]), CLAKE = hexRen(COMPO.lake), CCOAST = hexRen(COMPO.coast), CWAVE = hexRen(COMPO.wave), CSHORE = hexRen(COMPO.shore), CLIFT = hexRen(COMPO.lift);
        const TRIBAL = hexRen('#efe6d2'), WILD = hexRen('#f3efe6'), LAKE = hexRen('#a7d3ea'), COAST = hexRen('#3d5a73'), SEAFLAT = hexRen('#b9dcec'), LANDFLAT = hexRen('#e9e4d2');
        // 分类数据的颜色：四邻格按双线性权重混合 → 自然渐变（不出现方块）
        const SNOW_AMT = [0, 0.34, 0.86, 0.22, 0.8];
        const civCol = (topic: string, vi: number, out: number[]) => {
            let id = -1, arr: any = null;
            if (topic === 'country' || topic === 'govern' || topic === 'heritage' || topic === 'poi') {
                id = Cv.country[vi];
                arr = pal.country;
            }
            else if (topic === 'system') {
                id = Cv.country[vi];
                arr = pal.system;
            }
            else if (topic === 'province') {
                id = Cv.province[vi];
                arr = pal.province;
            }
            else if (topic === 'culture') {
                id = Cv.culture[vi];
                arr = pal.culture;
            }
            else if (topic === 'species') {
                id = Cv.species[vi];
                arr = pal.species;
            }
            else if (topic === 'language') {
                id = Cv.language[vi];
                arr = pal.language;
            }
            else if (topic === 'religion') {
                id = Cv.religion[vi];
                arr = pal.religion;
            }
            if (id >= 0 && (topic === 'culture' || topic === 'language') && (topic === 'culture' ? Cv.civInf : Cv.langInf)) { // 与实际治理同样的晕染：核心浓、外围淡
                const g = (topic === 'culture' ? Cv.civInf : Cv.langInf)[vi] / 255;
                out[0] = 246 + (arr[id * 3] - 246) * g;
                out[1] = 241 + (arr[id * 3 + 1] - 241) * g;
                out[2] = 230 + (arr[id * 3 + 2] - 230) * g;
                return;
            }
            if (id >= 0) {
                out[0] = arr[id * 3];
                out[1] = arr[id * 3 + 1];
                out[2] = arr[id * 3 + 2];
                if (topic === 'govern') {
                    const g = Cv.gov[vi] / 255;
                    out[0] = 246 + (out[0] - 246) * g;
                    out[1] = 241 + (out[1] - 241) * g;
                    out[2] = 230 + (out[2] - 230) * g;
                }
                return;
            }
            const c = Cv.nominal[vi] >= 0 || Cv.country[vi] >= 0 ? TRIBAL : WILD;
            out[0] = c[0];
            out[1] = c[1];
            out[2] = c[2];
        };
        const tmpC = [0, 0, 0], acc = [0, 0, 0];
        // 国家 / 实际治理 / 省份：使用全分辨率细化疆界（与矢量国界、省界完全一致）
        const FULL: Record<string, number> = { country: 1, govern: 1, province: 1, heritage: 1, poi: 1, atlas: 1, system: 1, dejure: 1 };
        // 法理疆域：全分辨率区块编号图上的最高法理头衔；有国家而无法理头衔的土地画浅灰褐，无主之地沿用部族 / 荒野底色
        const DJ_NONE = hexRen('#e4ddcf');
        const dejureCol = (f: number, out: number[], A?: ArrayLike<number>) => {
            const t = (A || Cv.dejureF)[f];
            if (t >= 0) {
                out[0] = pal.dejure[t * 3];
                out[1] = pal.dejure[t * 3 + 1];
                out[2] = pal.dejure[t * 3 + 2];
                return;
            }
            const k = Cv.countryF ? Cv.countryF[f] : -1, c = k >= 0 ? DJ_NONE : k === -1 ? TRIBAL : WILD;
            out[0] = c[0];
            out[1] = c[1];
            out[2] = c[2];
        };
        // 附庸国 → 直接宗主（-1 为独立）；地图上附庸只用同色系，不画斜纹
        const VAS = (() => { const v = new Int16Array(Cv.countries.length).fill(-1); let any = false; Cv.countries.forEach((k: { liege?: number }, i: number) => { if (k.liege !== undefined && k.liege >= 0 && k.liege !== i) {
            v[i] = k.liege;
            any = true;
        } }); return any ? v : null; })();
        const fullCol = (topic: string, f: number, out: any) => {
            const y = (f / WRen) | 0, x = f - y * WRen, vi = Math.min(vH - 1, y >> 1) * vW + Math.min(vW - 1, x >> 1);
            // 标签取政区标签场（与显示用湖岸一致）：显示为陆地的湖岸格也有国家，显示为湖面的格不画国界
            const m = POL ? POL.MF[f] : null, k = m === null ? Cv.countryF[f] : m >= 2000000 ? m - 2000000 : m >= 1000000 ? provCountry[m - 1000000] : m < -1 ? -2 : m;
            if (k >= 0) {
                let arr = topic === 'atlas' ? pal.atlas : topic === 'system' ? pal.system : pal.country, id = k;
                if (topic === 'province') {
                    const p = m === null ? Cv.provinceF[f] : m >= 1000000 && m < 2000000 ? m - 1000000 : -1;
                    if (p >= 0) {
                        arr = pal.province;
                        id = p;
                    }
                    else if (world.authoredGeography) {
                        out[0] = WILD[0];
                        out[1] = WILD[1];
                        out[2] = WILD[2];
                        return;
                    }
                }
                if (topic === 'dejure' && world.authoredGeography) {
                    out[0] = DJ_NONE[0];
                    out[1] = DJ_NONE[1];
                    out[2] = DJ_NONE[2];
                    return;
                }
                out[0] = arr[id * 3];
                out[1] = arr[id * 3 + 1];
                out[2] = arr[id * 3 + 2];
                if (topic === 'govern') {
                    const g = G.HistoryAdministration.presentValue(world, f, vi, false) / 255;
                    out[0] = 246 + (out[0] - 246) * g;
                    out[1] = 241 + (out[1] - 241) * g;
                    out[2] = 230 + (out[2] - 230) * g;
                }
                if (topic === 'heritage' || topic === 'poi') {
                    out[0] = 244 + (out[0] - 244) * 0.22;
                    out[1] = 238 + (out[1] - 238) * 0.22;
                    out[2] = 226 + (out[2] - 226) * 0.22;
                } // 遗迹地图：淡化的国家疆域作底
                return;
            }
            const c = (m === null ? k !== -4 && Cv.nominal[vi] >= 0 : m === -1) ? TRIBAL : WILD;
            out[0] = c[0];
            out[1] = c[1];
            out[2] = c[2];
        };
        // 疆界松散的国家（apply.js 标出 gradKm）：与历史时间线一样由都城向外渐淡、与相邻的部族之地相互晕开，不画硬边。
        // 软层在半分辨率网格上：松散国家的格记“预乘透明度的颜色”，无主陆地记透明（参与平均、使边缘淡出），疆界清晰的国家与水面不参与；
        // 两遍方框模糊后逐像素双线性取样，叠在部族底色上
        const GRADK = Cv.countries.map((k: { gradKm: number }) => k.gradKm > 0 ? k.gradKm : 0), anyGrad = GRADK.some((v: number) => v > 0);
        let SOFT: any = null;
        function softLayer() {
            if (SOFT || !anyGrad)
                return SOFT;
            const N0 = vW * vH, Rk = (Cv.hist && Cv.hist.R) || world.cfg.radius || 6371;
            const L = [new Float32Array(N0), new Float32Array(N0), new Float32Array(N0), new Float32Array(N0), new Float32Array(N0)]; // R·a, G·a, B·a, a, 覆盖
            const unit = (i: number) => { const y = (i / vW) | 0, x = i - y * vW, lon = (x + 0.5) / vW * 2 * Math.PI, lat = (0.5 - (y + 0.5) / vH) * Math.PI; return [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)]; };
            const capU = Cv.countries.map((k: { gradCell: number }, i: number) => GRADK[i] ? unit(k.gradCell >= 0 ? k.gradCell : 0) : null);
            for (let i = 0; i < N0; i++) {
                if (!Cv.land[i] || Cv.ice[i])
                    continue;
                const k = Cv.country[i];
                if (k >= 0 && !GRADK[k])
                    continue; // 疆界清晰的国家：不参与
                L[4][i] = 1;
                if (k < 0)
                    continue;
                const u = unit(i), c = capU[k], dx = u[0] - c[0], dy = u[1] - c[1], dz = u[2] - c[2], km = Math.sqrt(dx * dx + dy * dy + dz * dz) * Rk;
                const t = Math.max(0.3, Math.min(1, 1.25 - km / GRADK[k])); // 与时间线同式：都城一带最浓，远处淡到三成
                L[0][i] = pal.country[k * 3] * t;
                L[1][i] = pal.country[k * 3 + 1] * t;
                L[2][i] = pal.country[k * 3 + 2] * t;
                L[3][i] = t;
            }
            const T = new Float32Array(N0), Rb = 2;
            const pass = (A: Float32Array) => {
                for (let y = 0; y < vH; y++) {
                    const row = y * vW;
                    let v = 0;
                    for (let k = -Rb; k <= Rb; k++)
                        v += A[row + ((k % vW) + vW) % vW];
                    for (let x = 0; x < vW; x++) {
                        T[row + x] = v;
                        v += A[row + (x + Rb + 1) % vW] - A[row + ((x - Rb) % vW + vW) % vW];
                    }
                }
                for (let x = 0; x < vW; x++) {
                    let v = 0;
                    for (let k = 0; k <= Rb && k < vH; k++)
                        v += T[k * vW + x];
                    for (let y = 0; y < vH; y++) {
                        A[y * vW + x] = v;
                        const a = y - Rb, b = y + Rb + 1;
                        if (b < vH)
                            v += T[b * vW + x];
                        if (a >= 0)
                            v -= T[a * vW + x];
                    }
                }
            };
            for (const A of L)
                for (let it = 0; it < 2; it++)
                    pass(A);
            SOFT = L;
            return SOFT;
        }
        // 软层取样：返回透明度（0 表示不覆盖），颜色写入 softC
        const softC = [0, 0, 0];
        function softAt(gx: number, rp: any) {
            const L = SOFT, cov = bilinR(L[4], gx, rp, vW);
            if (!(cov > 1e-4))
                return 0;
            const a = bilinR(L[3], gx, rp, vW);
            if (!(a > 1e-4))
                return 0;
            softC[0] = bilinR(L[0], gx, rp, vW) / a;
            softC[1] = bilinR(L[1], gx, rp, vW) / a;
            softC[2] = bilinR(L[2], gx, rp, vW) / a;
            return Math.min(1, a / cov);
        }
        // 文明 / 语言影响：核心浓、边缘淡，交界处两侧颜色相互渗透（与实际治理同样的渐变表达）
        function gradient(name: string, arr: any, gw: number, gh: number) {
            const id = name === 'culture' ? Cv.culture : Cv.language, N0 = gw * gh;
            // 到异族（或无主地）边界的距离 → 影响强度
            const dd = new Float32Array(N0).fill(1e9), qq = new Int32Array(N0);
            let h = 0, t = 0;
            for (let i = 0; i < N0; i++) {
                if (id[i] < 0)
                    continue;
                const y = (i / gw) | 0, x = i - y * gw;
                const ns = [y > 0 ? i - gw : -1, y + 1 < gh ? i + gw : -1, y * gw + (x + 1) % gw, y * gw + (x - 1 + gw) % gw];
                if (ns.some(j => j >= 0 && Cv.land[j] && id[j] !== id[i])) {
                    dd[i] = 0;
                    qq[t++] = i;
                }
            }
            while (h < t) {
                const i = qq[h++], y = (i / gw) | 0, x = i - y * gw;
                for (const j of [y > 0 ? i - gw : -1, y + 1 < gh ? i + gw : -1, y * gw + (x + 1) % gw, y * gw + (x - 1 + gw) % gw])
                    if (j >= 0 && id[j] === id[i] && dd[j] > dd[i] + 1) {
                        dd[j] = dd[i] + 1;
                        qq[t++] = j;
                    }
            }
            // 颜色渗透：只在陆地上做两次可分离盒滤波（半径 5 半格）
            let A = Float32Array.from(arr), Wt = new Float32Array(N0);
            for (let i = 0; i < N0; i++)
                Wt[i] = id[i] >= 0 ? 1 : 0;
            for (let i = 0; i < N0; i++) {
                A[i * 3] *= Wt[i];
                A[i * 3 + 1] *= Wt[i];
                A[i * 3 + 2] *= Wt[i];
            }
            const R = 5;
            const pass = (S: any, ch: number, horiz: boolean) => {
                const O = new Float32Array(S.length);
                if (horiz)
                    for (let y = 0; y < gh; y++) {
                        for (let c = 0; c < ch; c++) {
                            let acc2 = 0;
                            for (let k = -R; k <= R; k++)
                                acc2 += S[(y * gw + ((k % gw) + gw) % gw) * ch + c];
                            for (let x = 0; x < gw; x++) {
                                O[(y * gw + x) * ch + c] = acc2;
                                acc2 += S[(y * gw + (x + R + 1) % gw) * ch + c] - S[(y * gw + ((x - R) % gw + gw) % gw) * ch + c];
                            }
                        }
                    }
                else
                    for (let x = 0; x < gw; x++)
                        for (let c = 0; c < ch; c++) {
                            for (let y = 0; y < gh; y++) {
                                let acc2 = 0;
                                for (let k = -R; k <= R; k++) {
                                    const yy = Math.min(gh - 1, Math.max(0, y + k));
                                    acc2 += S[(yy * gw + x) * ch + c];
                                }
                                O[(y * gw + x) * ch + c] = acc2;
                            }
                        }
                return O;
            };
            for (let it = 0; it < 2; it++) {
                A = pass(pass(A, 3, true), 3, false);
                Wt = pass(pass(Wt, 1, true), 1, false);
            }
            for (let i = 0; i < N0; i++) {
                if (id[i] < 0 || !Wt[i])
                    continue;
                const d = dd[i], core = Math.min(1, d / 9), mixB = 0.75 * (1 - Math.min(1, d / 5)); // 交界 5 格内渗透邻族颜色
                const br = A[i * 3] / Wt[i], bg = A[i * 3 + 1] / Wt[i], bb = A[i * 3 + 2] / Wt[i];
                let r = arr[i * 3] + (br - arr[i * 3]) * mixB, g = arr[i * 3 + 1] + (bg - arr[i * 3 + 1]) * mixB, b = arr[i * 3 + 2] + (bb - arr[i * 3 + 2]) * mixB;
                const fade = 0.42 * (1 - core); // 影响由核心向外减弱
                arr[i * 3] = r + (244 - r) * fade;
                arr[i * 3 + 1] = g + (240 - g) * fade;
                arr[i * 3 + 2] = b + (230 - b) * fade;
            }
        }
        // 预计算每格颜色表（RGB），渲染时只做无闭包的双线性混合
        const tables = new Map();
        function table(name: string) {
            if (tables.has(name))
                return tables.get(name);
            let gw: number, gh: number, fn: any;
            if (name === 'compoBio') {
                gw = WRen;
                gh = HRen;
                fn = (i: number, o: any) => { const k = ClRen.biome[i], c = k === 255 || !CBIO[k] ? CPAPER : CBIO[k]; o[0] = c[0]; o[1] = c[1]; o[2] = c[2]; };
            }
            else if (name === 'plates') {
                gw = cWRen;
                gh = cHRen;
                fn = plateAt;
            }
            else if (name === 'dejure' && Cv.dejureF) {
                gw = WRen;
                gh = HRen;
                fn = dejureCol;
            }
            else if (name === 'dejureRoot' && Cv.dejureRootF) {
                gw = WRen;
                gh = HRen;
                fn = (f: number, o: any) => dejureCol(f, o, Cv.dejureRootF);
            }
            else if (FULL[name] && Cv.countryF) {
                gw = WRen;
                gh = HRen;
                political();
                fn = (f: number, o: any) => fullCol(name, f, o);
            }
            else {
                gw = vW;
                gh = vH;
                fn = (i: number, o: any) => civCol(name, i, o);
            }
            const arr = new Uint8Array(gw * gh * 3);
            for (let i = 0; i < gw * gh; i++) {
                fn(i, tmpC);
                arr[i * 3] = tmpC[0];
                arr[i * 3 + 1] = tmpC[1];
                arr[i * 3 + 2] = tmpC[2];
            }
            if (name === 'compoBio') { // 群系水彩：在陆地上模糊约 2.5 格，交界处颜色晕开，不留硬边
                const N0 = gw * gh, Wt = new Float32Array(N0), A = new Float32Array(N0 * 3);
                for (let i = 0; i < N0; i++)
                    if (ClRen.biome[i] !== 255 && elevRen[i] > 0) {
                        Wt[i] = 1;
                        A[i * 3] = arr[i * 3];
                        A[i * 3 + 1] = arr[i * 3 + 1];
                        A[i * 3 + 2] = arr[i * 3 + 2];
                    }
                const R = 2, T = new Float32Array(N0 * 3), T1 = new Float32Array(N0);
                const pass = (S3: any, S1: any) => {
                    for (let y = 0; y < gh; y++)
                        for (let x = 0; x < gw; x++) {
                            let r = 0, g2 = 0, b2 = 0, w2 = 0;
                            for (let k = -R; k <= R; k++) {
                                const j = y * gw + ((x + k) % gw + gw) % gw;
                                r += S3[j * 3];
                                g2 += S3[j * 3 + 1];
                                b2 += S3[j * 3 + 2];
                                w2 += S1[j];
                            }
                            const i = y * gw + x;
                            T[i * 3] = r;
                            T[i * 3 + 1] = g2;
                            T[i * 3 + 2] = b2;
                            T1[i] = w2;
                        }
                    for (let y = 0; y < gh; y++)
                        for (let x = 0; x < gw; x++) {
                            let r = 0, g2 = 0, b2 = 0, w2 = 0;
                            for (let k = -R; k <= R; k++) {
                                const j = Math.min(gh - 1, Math.max(0, y + k)) * gw + x;
                                r += T[j * 3];
                                g2 += T[j * 3 + 1];
                                b2 += T[j * 3 + 2];
                                w2 += T1[j];
                            }
                            const i = y * gw + x;
                            S3[i * 3] = r;
                            S3[i * 3 + 1] = g2;
                            S3[i * 3 + 2] = b2;
                            S1[i] = w2;
                        }
                };
                pass(A, Wt);
                pass(A, Wt);
                for (let i = 0; i < N0; i++)
                    if (Wt[i] > 1e-3) {
                        arr[i * 3] = A[i * 3] / Wt[i];
                        arr[i * 3 + 1] = A[i * 3 + 1] / Wt[i];
                        arr[i * 3 + 2] = A[i * 3 + 2] / Wt[i];
                    }
            }
            const t: any = { arr, gw, gh };
            if (name === 'dejure' && Cv.dejureF && gw === WRen)
                t.lab = Cv.dejureF; // 法理：按头衔取清晰边缘
            else if (name === 'dejureRoot' && Cv.dejureRootF && gw === WRen)
                t.lab = Cv.dejureRootF;
            else if (FULL[name] && Cv.countryF && gw === WRen) { // 标签：省份图按省，其余按国；无国家的陆地区分名义宣称与荒野
                const M = political().MF, toLab = name === 'province' ? ((m: number) => m) : topicOf;
                t.lab = name === 'province' ? M : Int32Array.from(M, topicOf);
                t.map = toLab;
            }
            tables.set(name, t);
            return t;
        }
        // 政区标签（全分辨率）：1000000+省 / 2000000+无省的国家 / -1 名义宣称的无主地 / -3 荒野 / -4 冰盖 / -2 水
        const topicOf = (m: number) => m >= 2000000 ? m - 2000000 : m >= 1000000 ? provCountry[m - 1000000] : m;
        // 政区界线：所有陆地标签之间的界线只算一次（edges.js，与历史时间线同一套算法），国界、省界、边疆线与政区填色都取自这里
        let POL: any = null;
        function political() {
            if (POL || !Cv.countryF)
                return POL;
            const M = new Int32Array(WRen * HRen), LV = HyRen.lakeView || HyRen.lakeSoft, NEED = -9;
            // 湖岸以显示用湖面（闭运算、平滑后的形状）为准：显示为湖面的格不属任何国家（国界不会伸进湖里），
            // 显示为陆地、而逐格湖泊掩膜算作湖面的格，取最近的陆上政区（湖湾尽头不会留下未填色的空白）
            const dispLake = (f: number) => LV && HyRen.lake[f] ? LV[f] > 0.5 : !!(LV && LV[f] > 0.5 && PRen.elev[f] > 0);
            for (let f = 0; f < WRen * HRen; f++) {
                const k = Cv.countryF[f];
                if (k === -2) {
                    M[f] = HyRen.lake[f] && PRen.elev[f] > 0 && LV && !(LV[f] > 0.5) ? NEED : -2;
                    continue;
                }
                if (k !== -4 && dispLake(f)) {
                    M[f] = -2;
                    continue;
                }
                if (k >= 0) {
                    const p = Cv.provinceF[f];
                    M[f] = p >= 0 ? 1000000 + p : 2000000 + k;
                }
                else if (k === -4)
                    M[f] = -4;
                else {
                    const vi = Math.min(vH - 1, ((f / WRen) | 0) >> 1) * vW + Math.min(vW - 1, (f % WRen) >> 1);
                    M[f] = Cv.nominal[vi] >= 0 ? -1 : -3;
                }
            }
            {
                const qq: number[] = [], nb4 = (f: number, fn: (cell: number) => void) => { const y = (f / WRen) | 0, x = f - y * WRen; if (y > 0)
                    fn(f - WRen); if (y < HRen - 1)
                    fn(f + WRen); fn(y * WRen + (x + 1) % WRen); fn(y * WRen + (x - 1 + WRen) % WRen); };
                const ok = (m: number) => m !== -2 && m !== -4 && m !== NEED;
                for (let f = 0; f < WRen * HRen; f++)
                    if (M[f] === NEED) {
                        let lab = NEED;
                        nb4(f, (j: number) => { if (lab === NEED && ok(M[j]))
                            lab = M[j]; });
                        if (lab !== NEED)
                            qq.push(f, lab);
                    }
                for (let i = 0; i < qq.length; i += 2) {
                    const f = qq[i];
                    if (M[f] !== NEED)
                        continue;
                    M[f] = qq[i + 1];
                    nb4(f, (j: number) => { if (M[j] === NEED)
                        qq.push(j, M[f]); });
                }
                for (let f = 0; f < WRen * HRen; f++)
                    if (M[f] === NEED)
                        M[f] = -3;
            }
            // 填色用的标签：湖面格也带上最近的陆上政区（低缩放时小湖隐去、显示为陆地，也不会露出空白）；界线仍用 M
            const MF = Int32Array.from(M);
            {
                const qq: number[] = [];
                for (let f = 0; f < WRen * HRen; f++)
                    if (MF[f] === -2 && HyRen.lake[f]) {
                        const y = (f / WRen) | 0, x = f - y * WRen;
                        for (const j of [y > 0 ? f - WRen : -1, y < HRen - 1 ? f + WRen : -1, y * WRen + (x + 1) % WRen, y * WRen + (x - 1 + WRen) % WRen])
                            if (j >= 0 && MF[j] !== -2 && MF[j] !== -4) {
                                qq.push(f, MF[j]);
                                break;
                            }
                    }
                for (let i = 0; i < qq.length; i += 2) {
                    const f = qq[i];
                    if (MF[f] !== -2)
                        continue;
                    MF[f] = qq[i + 1];
                    const y = (f / WRen) | 0, x = f - y * WRen;
                    for (const j of [y > 0 ? f - WRen : -1, y < HRen - 1 ? f + WRen : -1, y * WRen + (x + 1) % WRen, y * WRen + (x - 1 + WRen) % WRen])
                        if (j >= 0 && MF[j] === -2 && HyRen.lake[j])
                            qq.push(j, MF[f]);
                }
            }
            const C = G.Edges.chains(M, WRen, HRen, (a: number, b: number) => a !== -2 && b !== -2);
            POL = { M, MF, C, I: G.Edges.index(C, WRen, HRen), topicOf };
            return POL;
        }
        const snowField = new Float32Array(WRen * HRen);
        for (let i = 0; i < WRen * HRen; i++)
            snowField[i] = ClRen.snow[i] === 1 ? .08 + .14 * Math.max(0, Math.min(1, -ClRen.Tann[i]/12)) :
                SNOW_AMT[ClRen.snow[i]] || 0;
        const frostField = Float32Array.from(ClRen.frost);
        // 与 Noise.bspline 一样先横向再纵向累加。放大时相邻像素行反复读取同一组
        // 四行，按源行号循环保存横向结果；只在实际读取积雪或雪线时填充。
        // The two snow fields use the same columns. Compute the cubic weights
        // once per tile and keep the original sum order in both directions.
        function snowColumns(columns: Float64Array): { left: Int32Array; weights: Float64Array } {
            const left = new Int32Array(columns.length), weights = new Float64Array(columns.length * 4);
            for (let px = 0; px < columns.length; px++) {
                const fx = columns[px] - 0.5, ix = Math.floor(fx), t = fx - ix, u = 1 - t;
                left[px] = ((ix - 1) % WRen + WRen) % WRen;
                weights[4*px] = u*u*u / 6;
                weights[4*px+1] = (3*t*t*t - 6*t*t + 4) / 6;
                weights[4*px+2] = (-3*t*t*t + 3*t*t + 3*t + 1) / 6;
                weights[4*px+3] = t*t*t / 6;
            }
            return { left, weights };
        }
        function snowSpline(field: ArrayLike<number>, grid: ReturnType<typeof snowColumns>): (px: number, gy: number) => number {
            const columns = grid.left, weights = grid.weights;
            const rows = Array.from({ length: 4 }, () => new Float64Array(columns.length));
            const source = [-1, -1, -1, -1];
            function horizontal(y: number): Float64Array<ArrayBuffer> {
                const slot = y & 3, row = rows[slot];
                if (source[slot] === y) return row;
                source[slot] = y;
                const start = y * WRen;
                for (let px = 0; px < columns.length; px++) {
                    const a = columns[px], b = a + 1 === WRen ? 0 : a + 1;
                    const c = b + 1 === WRen ? 0 : b + 1, d = c + 1 === WRen ? 0 : c + 1;
                    row[px] = field[start + a] * weights[4*px] + field[start + b] * weights[4*px+1] +
                        field[start + c] * weights[4*px+2] + field[start + d] * weights[4*px+3];
                }
                return row;
            }
            let lastY = NaN, a = rows[0], b = rows[1], c = rows[2], d = rows[3];
            let wa = 0, wb = 0, wc = 0, wd = 0;
            return (px, gy) => {
                if (gy !== lastY) {
                    lastY = gy;
                    const fy = Math.min(HRen - 1, Math.max(0, gy - 0.5)), iy = Math.floor(fy);
                    const t = fy - iy, u = 1 - t;
                    a = horizontal(Math.max(0, iy - 1));
                    b = horizontal(iy);
                    c = horizontal(Math.min(HRen - 1, iy + 1));
                    d = horizontal(Math.min(HRen - 1, iy + 2));
                    wa = u*u*u / 6;
                    wb = (3*t*t*t - 6*t*t + 4) / 6;
                    wc = (-3*t*t*t + 3*t*t + 3*t + 1) / 6;
                    wd = t*t*t / 6;
                }
                return wa * a[px] + wb * b[px] + wc * c[px] + wd * d[px];
            };
        }
        function bl3(t: { gw: number; gh: number; arr: ArrayLike<number> }, gx: number, gy: number) {
            const gw = t.gw, gh = t.gh, A = t.arr;
            const fx = gx / WRen * gw - 0.5, fy = Math.min(gh - 1.001, Math.max(0, gy / HRen * gh - 0.5));
            const x0 = Math.floor(fx), y0 = fy | 0, tx = fx - x0, ty = fy - y0;
            const xa = ((x0 % gw) + gw) % gw, xb = xa + 1 === gw ? 0 : xa + 1, r0 = y0 * gw, r1 = (y0 + 1 < gh ? y0 + 1 : y0) * gw;
            const a = (r0 + xa) * 3, b = (r0 + xb) * 3, c = (r1 + xa) * 3, d = (r1 + xb) * 3;
            const w0 = (1 - tx) * (1 - ty), w1 = tx * (1 - ty), w2 = (1 - tx) * ty, w3 = tx * ty;
            acc[0] = A[a] * w0 + A[b] * w1 + A[c] * w2 + A[d] * w3;
            acc[1] = A[a + 1] * w0 + A[b + 1] * w1 + A[c + 1] * w2 + A[d + 1] * w3;
            acc[2] = A[a + 2] * w0 + A[b + 2] * w1 + A[c + 2] * w2 + A[d + 2] * w3;
            return acc;
        }
        // 国家 / 省份硬边填色：界线附近按最近一段政区界线（edges.js 的曲线）判断点在哪一侧——填色边界与矢量国界、省界是同一条线；
        // 查不到界线时（如只有海岸）退回 4×4 邻格按 B 样条权重取多数标签。同一标签内部（治理强度等）仍做平滑插值。
        const cIds = new Int32Array(16), cWt = new Float64Array(16), wx4 = new Float64Array(4), wy4 = new Float64Array(4);
        const bspW = (t: number, o4: { [index: number]: number }) => { const u = 1 - t; o4[0] = u * u * u / 6; o4[1] = (3 * t * t * t - 6 * t * t + 4) / 6; o4[2] = (-3 * t * t * t + 3 * t * t + 3 * t + 1) / 6; o4[3] = t * t * t / 6; };
        let crispLab = -9; // 最近一次 crisp() 取到的标签（松散国家的软层要知道这一像素归谁）
        function crispRen(t: any, gx: number, gy: number) {
            if (surveyedRen) {
                const at = Math.floor(gy) * WRen + ((Math.floor(gx) % WRen + WRen) % WRen);
                if (elevRen[at] <= 0 || HyRen.lake[at]) {
                    const f = PRen.surveyedAnchor(gx,gy);
                    if (f >= 0) { crispLab=t.lab[f]; for(let j=0;j<3;j++) acc[j]=t.arr[3*f+j]; return acc; }
                }
            }
            const fx = gx - 0.5, fy = Math.min(HRen - 1.001, Math.max(0, gy - 0.5)), x0 = Math.floor(fx), y0 = Math.floor(fy), L = t.lab, A = t.arr;
            bspW(fx - x0, wx4);
            bspW(fy - y0, wy4);
            for (let j = 0; j < 4; j++) {
                const yy = Math.min(HRen - 1, Math.max(0, y0 - 1 + j));
                for (let k = 0; k < 4; k++) {
                    const n = j * 4 + k;
                    cIds[n] = yy * WRen + ((x0 - 1 + k) % WRen + WRen) % WRen;
                    cWt[n] = wy4[j] * wx4[k];
                }
            }
            // 快路径：16 格标签一致时跳过多数标签扫描（累加项与顺序和慢路径一致，结果相同）
            const l0 = L[cIds[0]];
            let uni = l0 !== -2;
            for (let n = 1; uni && n < 16; n++)
                if (L[cIds[n]] !== l0)
                    uni = false;
            let best: any, bw: any;
            if (uni) {
                best = l0;
                bw = 1;
            }
            else {
                best = -9;
                bw = -1;
                // 先看离这里最近的界线：点在线的哪一侧就取哪一侧的颜色（填色与界线是同一条曲线）
                const m = t.map && POL ? G.Edges.side(POL.I, gx, gy, 1) : undefined;
                if (m !== undefined) {
                    const lab = t.map ? t.map(m) : m;
                    for (let n = 0; n < 16; n++)
                        if (L[cIds[n]] === lab) {
                            best = lab;
                            bw = 1;
                            break;
                        }
                }
                if (best === -9)
                    for (let n = 0; n < 16; n++) {
                        const lab = L[cIds[n]];
                        if (lab === -2 || lab === best)
                            continue;
                        let sw = 0;
                        for (let m = 0; m < 16; m++)
                            if (L[cIds[m]] === lab)
                                sw += cWt[m];
                        if (sw > bw) {
                            bw = sw;
                            best = lab;
                        }
                    }
            }
            crispLab = best;
            if (best === -9) {
                acc[0] = WILD[0];
                acc[1] = WILD[1];
                acc[2] = WILD[2];
                return acc;
            }
            let sr = 0, sg = 0, sb = 0, sw = 0;
            for (let n = 0; n < 16; n++) {
                const f = cIds[n];
                if (L[f] !== best)
                    continue;
                const o = f * 3;
                sr += A[o] * cWt[n];
                sg += A[o + 1] * cWt[n];
                sb += A[o + 2] * cWt[n];
                sw += cWt[n];
            }
            if (!(sw > 0)) {
                // 格心正落在 B 样条零权重边格时该标签的权重全为 0：退回取该标签任意一格的颜色，避免 0/0 = NaN 写成黑噪点。
                for (let n = 0; n < 16; n++) {
                    const f = cIds[n];
                    if (L[f] === best) {
                        acc[0] = A[f * 3];
                        acc[1] = A[f * 3 + 1];
                        acc[2] = A[f * 3 + 2];
                        break;
                    }
                }
                return acc;
            }
            acc[0] = sr / sw;
            acc[1] = sg / sw;
            acc[2] = sb / sw;
            return acc;
        }
        // 在 (gx, gy) 处对“格 → 颜色”函数做双线性混合；gw/gh 为该数据网格尺寸
        function blend(gx: number, gy: number, gw: number, gh: number, colorAt: any) {
            const fx = gx / WRen * gw - 0.5, fy = Math.min(gh - 1.001, Math.max(0, gy / HRen * gh - 0.5));
            const x0 = Math.floor(fx), y0 = fy | 0, tx = fx - x0, ty = fy - y0;
            const xa = ((x0 % gw) + gw) % gw, xb = (xa + 1) % gw, ya = y0, yb = Math.min(gh - 1, y0 + 1);
            acc[0] = acc[1] = acc[2] = 0;
            colorAt(ya * gw + xa, tmpC);
            let w = (1 - tx) * (1 - ty);
            acc[0] += tmpC[0] * w;
            acc[1] += tmpC[1] * w;
            acc[2] += tmpC[2] * w;
            colorAt(ya * gw + xb, tmpC);
            w = tx * (1 - ty);
            acc[0] += tmpC[0] * w;
            acc[1] += tmpC[1] * w;
            acc[2] += tmpC[2] * w;
            colorAt(yb * gw + xa, tmpC);
            w = (1 - tx) * ty;
            acc[0] += tmpC[0] * w;
            acc[1] += tmpC[1] * w;
            acc[2] += tmpC[2] * w;
            colorAt(yb * gw + xb, tmpC);
            w = tx * ty;
            acc[0] += tmpC[0] * w;
            acc[1] += tmpC[1] * w;
            acc[2] += tmpC[2] * w;
            return acc;
        }
