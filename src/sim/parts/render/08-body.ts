            const shadeStartRen = adaptiveRen ? performance.now() : 0;
            const outRen: Uint8ClampedArray & { surfaceMask?: Uint8ClampedArray } = new Uint8ClampedArray(w * hRen * 4), surfaceRen = req.surfaceMask ? new Uint8ClampedArray(w * hRen * 4) : null;
            const lx = -0.5, ly = -0.5, lz = 0.7071, lx2 = 0.34, ly2 = -0.68, lz2 = 0.6495, Z = 12 * Math.pow(Math.min(1, Math.max(0.04, s)), 0.6) * (aux.relief || 1);
            const smoothSnow = naturalRelief && !edit;
            const permanentSnowStart = 0.16;
            const snowLineField: Float32Array | undefined = ClRen.snowLine;
            const pannField: Float32Array | undefined = ClRen.Pann;
            const cacheSnow = smoothSnow && aux.snow && s < 0.9 ? snowColumns(worldX) : null;
            const snowSplineAt = cacheSnow ? snowSpline(seasonal ? ClRen.snow : snowField, cacheSnow) : null;
            const snowLineAt = cacheSnow && snowLineField ? snowSpline(snowLineField, cacheSnow) : null;
            // 只从最终显示高程取光照。外扩 2R+1 覆盖宽滤波及差分，也覆盖窄滤波和谷壁采样。
            const nearRadius = Math.max(1, Math.floor(lightRadius / 4));
            const broadLight = lightRadius && (!req.nativeBands || cs.some(value => value > 0)) ? terrainLightField(er, w, hRen, lightRadius) : null;
            const nearLight = broadLight ? terrainLightField(er, w, hRen, nearRadius) : null;
            const reach = 2 * (lightRadius - nearRadius);
            const lightBlend = reliefFade((2.5 - lightKm) / 2);
            // 中景每像素已接近侵蚀子格，逐渐减弱局部反差，避免强化网格走向。
            const closeLight = reliefFade((0.55 - lightKm) / 0.48);
            const broadWeight = 0.46 + 0.11 * closeLight;
            const fineBlend = reliefFade((0.10 - lightKm) / 0.075);
            const soilDepth: Uint16Array | undefined = nearLight && fineBlend && aux.landform !== false &&
                (world.soloSoil || (ClRen.koppen && ClRen.dryStress && ClRen.wetStress))
                ? G.Soil.of(world).depth : undefined;
            const snowSlopeRetention = (deg: number): number => {
                if (deg <= 15) return 1;
                if (deg <= 30) return 1 - 0.10 * reliefFade((deg - 15) / 15);
                if (deg <= 40) return 0.90 - 0.25 * reliefFade((deg - 30) / 10);
                if (deg <= 50) return 0.65 - 0.30 * reliefFade((deg - 40) / 10);
                if (deg <= 65) return 0.35 - 0.25 * reliefFade((deg - 50) / 15);
                return Math.max(0.03, 0.10 - 0.07 * reliefFade((deg - 65) / 15));
            };
            const isHuman = topic === 'country' || topic === 'province' || topic === 'culture' || topic === 'species' || topic === 'language' || topic === 'religion' || topic === 'govern' || topic === 'heritage' || topic === 'poi' || topic === 'system' || topic === 'dejure';
            const zoomR = WRen / (s * 1400), lfOn = aux.landform !== false && zoomR >= 2.2 && topic !== 'plates' && topic !== 'compo' && !ST.political;
            const polT = ST.political && topic === 'terrain' && Cv.countryF ? table('atlas') : null; // 政区图：底图陆地改用国家粉彩
            // 原版地貌面状图式：8×8 短线纹（屏幕像素对齐，跨瓦片连续）
            // 霜冻点阵与宣称斜纹按屏幕绝对坐标取相位（+2·pad 与原整帧相位一致），条带、瓦片之间连续
            const dash = (X: number, Y: number, k: number) => { const u = ((X % 10) + 10) % 10, v = ((Y % 10) + 10) % 10; return k === 0 ? ((v === 2 && u >= 1 && u <= 3) || (v === 6 && u >= 5 && u <= 8) || (v === 3 && u >= 2 && u <= 3)) : ((v === 2 && u >= 1 && u <= 4) || (v === 6 && u >= 5 && u <= 8)); };
            const softOn = (topic === 'country' || topic === 'province') && Cv.countryF && !!softLayer() && !!political();
            const jit = FULL[topic] && Cv.countryF ? 0 : 0.35, catTopic = (isHuman || topic === 'plates') && !colorsRen, catT = catTopic ? table(topic === 'dejure' && aux.djRoot && Cv.dejureRootF ? 'dejureRoot' : topic) : null;
            const snowWind = !!(aux.snow && snowLineField);
            const boostFade = aux.elev !== false && topic === 'terrain' && octs && !edit && lightKm < 3
                ? reliefFade(1 - lightKm / 3) : 0;
            const lowBoost = !faithful && !surveyedRen ? boostFade : 0;
            const calmLight = !!(lowBoost || nearLight);
            const shadeStrength = topic === 'terrain' ? SHK : compo ? 0.78 : 0.4 * SHK / 0.62;
            const regionalMix = terrainDetail && naturalRelief && !edit && topic === 'terrain' &&
                !ST.political && !aux.gray && ST !== STYLES.relief && ST !== STYLES.reliefGray &&
                lightKm > 0.06 && lightKm < 8 && cs.some(value => value > 0) && ensureMeso() &&
                geomorphPack?.W === WRen && geomorphPack?.H === HRen
                ? reliefFade((8 - lightKm) / 3.5) * reliefFade((lightKm - 0.06) / 0.09) : 0;
            const gp08 = snowWind || calmLight || regionalMix ? ensureGeomorph() : null;
            const gpW08 = gp08 ? gp08.W : 0, gpH08 = gp08 ? gp08.H : 0;
            const gpWetX08 = gp08?.wetWindX, gpWetY08 = gp08?.wetWindY, gpOro08 = gp08?.orographicWet, gpAgg08 = gp08?.aggradation;
            const GP_INV_127 = 1 / 127, GP_INV_255 = 1 / 255;
            // Terrain padding contributes to the light fields, but its colour is cropped away.
            const shadeInset = lightRadius && !polT && !HLRen && req.nativeBands ? pad : 0;
            // Keep sampleGrid's divide/multiply order at grid boundaries. Longitude
            // weights repeat across every row for depth, wetlands, snow and frost.
            const shadeX = new Int32Array(w), shadeTX = new Float64Array(w);
            for (let px = shadeInset; px < w - shadeInset; px++) {
                const fx = worldX[px] / WRen * WRen - 0.5, base = Math.floor(fx);
                shadeX[px] = ((base % WRen) + WRen) % WRen;
                shadeTX[px] = fx - base;
            }
            const shadeSample = (field: ArrayLike<number>, px: number, row: { r0: number; r1: number; ty: number }): number => {
                const left = shadeX[px], right = left + 1 === WRen ? 0 : left + 1, tx = shadeTX[px];
                return (field[row.r0 + left] * (1 - tx) + field[row.r0 + right] * tx) * (1 - row.ty)
                     + (field[row.r1 + left] * (1 - tx) + field[row.r1 + right] * tx) * row.ty;
            };
            // The symbol threshold is 0.42. Four corners <= 0.4 cannot reach it by bilinear interpolation.
            const hasSymbol = (field: ArrayLike<number>, left: number, top: number, bottom: number): boolean => {
                const right = left + 1 === WRen ? 0 : left + 1;
                return field[top + left] > 0.4 || field[top + right] > 0.4 ||
                    field[bottom + left] > 0.4 || field[bottom + right] > 0.4;
            };
            const reliefScale = aux.relief || 1;
            // A surface entry fixes the padded coordinates, sampling scale, lake
            // policy and land mask. Exclude near-field and mountain lighting.
            // Snow needs the original geometry but can still produce raw shade.
            // Default to second-touch admission during motion. One bounded
            // exception covers the first zoom after reusing an overview.
            if (fullOverview && terrainBand && topic !== 'terrain') {
                warmScale = 0;
                warmBytes = SHADE_BUDGET;
                warmTiles = 64;
            }
            const nativeTile = cacheableTile && req.nativeBands;
            if (nativeTile && warmBytes > 0) {
                if (topic !== 'terrain' || (warmScale && warmScale !== s)) warmBytes = 0;
                else warmScale = s;
            }
            const warming = nativeTile && !terrainBand && warmBytes > 0 && warmTiles > 0;
            let shadeTile: SurfaceTileEntry | undefined;
            if (!lightRadius && !boostFade && aux.elev !== false) {
                if (terrainBand) shadeTile = terrainBand;
                else if (fullOverview) shadeTile = overviewBands.get(bandKey);
                else if (firstFrame) shadeTile = firstFrameTerrain?.bands.get(bandKey);
                else if (cacheableTile && (!req.nativeBands || warming)) shadeTile = surfaceTileCache.get(tileKey);
            }
            const storedShade = shadeTile && shadeTiles.get(shadeTile);
            const matchingShade = storedShade?.relief === reliefScale ? storedShade?.values : undefined;
            const readShade = !aux.snow ? matchingShade : undefined;
            const writeShade = shadeTile && !matchingShade && !(storedShade && aux.snow)
                ? reserveShade(shadeTile, warming ? warmBytes : SHADE_BUDGET) : undefined;
            if (warming) {
                warmTiles--;
                warmBytes -= writeShade?.byteLength || 0;
            }
            let shadeIndex = 0;
            if (matchingShade && shadeTile && storedShade) {
                shadeTiles.delete(shadeTile);
                shadeTiles.set(shadeTile, storedShade);
            }
            // On a cached analytical tile the only land operations left are
            // classification and the normal (non-snow, non-close-up) shade.
            const simpleClass = readShade && (topic === 'koppen' || topic === 'biome') &&
                !polT && !paintRealm && !forest && !lfOn && !aux.frost && !humEnabled &&
                !ST.post && !aux.gray && !nearLight ? colorsRen : null;
            const mountainGain = boostFade && (mesoRen || (cs.some(value => value > 0) && ensureMeso()))
                ? 1.5 * boostFade : 0;
            const ridgeScale = Math.max(6, lightKm * lightRadius * 38);
            const reachOffset = reach * w, cavityScale = 0.52 * (reach * lightKm * 1000);
            const slopeGain = 8 + 14 * closeLight, slopeFalloff = 8 + 10 * closeLight;
            const shadeContrast = 0.52 + 0.48 * closeLight;
            // A common footprint across zoom levels. Measure neighbouring dry cells on the
            // drainage-aligned surface, before zoom noise, so a filled basin stays flat.
            const hillWeights = regionalMix ? new Uint8Array(w * hRen) : null;
            // Compensate most around 1–2 km/px, between overview and close-range lighting.
            const hillGain = 1.65 + 4.8 * reliefFade((lightKm - 0.12) / 0.95) -
                4.15 * reliefFade((lightKm - 2.3) / 2.8);
            const lightCell = { dx: 0, dy: 0, relief: 0 };
            const reliefAtCell = (x: number, row: number): number => {
                slopeCellRen(lightCell, x, row);
                const deposits = gpAgg08 ? gpAgg08[row + x] * GP_INV_255 : 0;
                return reliefFade((lightCell.relief - 0.35) / 1.25) * (1 - reliefFade((deposits - 0.4) / 0.5));
            };
            const shadeRow = (py: number): void => {
                const gy = gyA[py], inMap = gy >= 0 && gy < HRen;
                if (colorsRen && inMap) colorsRen.setRow(gy);
                const latR = (90 - gy / HRen * 180) * Math.PI / 180, cl = Math.max(0.05, Math.cos(latR)), sinLat = Math.sin(latR);
                const pxKmX = s * cellKmRen * cl, pxKmY = s * cellKmRen;
                const cellM = Math.max(10, Math.sqrt(pxKmX * pxKmY) * 1000);
                const diagonalScale = Math.sqrt(1 + cl * cl), curvScale = Math.max(35, cellM * 0.14);
                const fullDx = 2000 * pxKmX, fullDy = 2000 * pxKmY;
                const dyM = py > 0 && py < hRen - 1 ? fullDy : 1000 * pxKmY;
                const rockScale = Math.max(0.6, cellM * nearRadius * 0.025);
                const lightRow = !!(nearLight && !polT && py >= reach && py < hRen - reach);
                const tide = magic ? magicTide(magic, gy / HRen, season) : 1;
                const Ys = Math.floor(gy / s), rpW = rowP(gy, WRen, HRen), rpC = rowP(gy, cWRen, cHRen), rpV = rowP(gy, vW, vH);
                let symbolColumn = -1, wetCell = false, deltaCell = false;
                let hillColumn = -1, hillLeft = 0, hillRight = 0;
                let gpR0 = 0, gpR1 = 0, gpTy = 0, gpOmTy = 1;
                if (gp08) {
                    const fy = Math.min(gpH08 - 1, Math.max(0, gy - 0.5));
                    const iy = Math.floor(fy);
                    gpTy = fy - iy;
                    gpOmTy = 1 - gpTy;
                    const y0g = iy < 0 ? 0 : iy >= gpH08 ? gpH08 - 1 : iy;
                    const y1g = y0g + 1 < gpH08 ? y0g + 1 : gpH08 - 1;
                    gpR0 = y0g * gpW08;
                    gpR1 = y1g * gpW08;
                }
                for (let px = shadeInset; px < w - shadeInset; px++) {
                    const o = py * w + px, oo = o * 4;
                    if (!inMap) {
                        outRen[oo] = BG[0];
                        outRen[oo + 1] = BG[1];
                        outRen[oo + 2] = BG[2];
                        outRen[oo + 3] = 255;
                        continue;
                    }
                    const gxr = rawX[px], gx = worldX[px];
                    const e = er[o], land = cs[o] > 0;
                    const isLake = aux.lakes !== false && (physicalLakes?.[o] ? !land : land && lb[o] > 0.5);
                    const temp = seasonal && !isLake && (topic === 'stemp' || aux.snow)
                        ? seasonalTemperature(KRen.T0[season], gx, WRen, rpC, cWRen, elevRenB, seasonLake, seasonLakeSurface, (gy | 0) * WRen + (gx | 0), rpW) : 0;
                    if (surfaceRen && land && !isLake) {
                        surfaceRen[oo] = surfaceRen[oo + 1] = surfaceRen[oo + 2] = 255;
                        surfaceRen[oo + 3] = 255;
                    }
                    if (simpleClass && readShade && land && !isLake) {
                        const color = simpleClass.sample(gx, acc);
                        const sh = Math.min(SHMAX, Math.max(SHMIN, 1 + (readShade[shadeIndex++] - 1) * shadeStrength));
                        outRen[oo] = color[0] * sh;
                        outRen[oo + 1] = color[1] * sh;
                        outRen[oo + 2] = color[2] * sh;
                        outRen[oo + 3] = 255;
                        continue;
                    }
                    // 轻微扰动采样位置，使分类过渡更有机
                    let jx = gx, jy = gy;
                    if (catTopic && jit) {
                        jx = gx + j2(gx * 0.21, gy * 0.21) * jit * (WRen / vW);
                        jy = gy + j2(gy * 0.21 + 50, gx * 0.21) * jit * (HRen / vH);
                    }
                    let r: number, g: number, b: number, whirlpool=false, softDepth: number | undefined;
                    if (land && !isLake) {
                        if (polT) {
                            const c = crispRen(polT, gx, gy);
                            r = c[0];
                            g = c[1];
                            b = c[2];
                        }
                        else if (compo) {
                            const c = bl3(bioT, gx + j2(gx * 0.21, gy * 0.21) * 0.7, gy + j2(gy * 0.21 + 50, gx * 0.21) * 0.7);
                            const vv = Math.min(1, shadeSample(ClRen.veg, px, rpW) / 255 * 1.25), k = 0.62 + 0.38 * vv; // 植被越密，水彩越浓
                            r = CPAPER[0] + (c[0] - CPAPER[0]) * k;
                            g = CPAPER[1] + (c[1] - CPAPER[1]) * k;
                            b = CPAPER[2] + (c[2] - CPAPER[2]) * k;
                            if (e > CHYP[0][0]) {
                                let j = 1;
                                while (j < CHYP.length - 1 && e > CHYP[j][0])
                                    j++;
                                const lo = CHYP[j - 1], hi = CHYP[j], t = Math.max(0, Math.min(1, (e - lo[0]) / (hi[0] - lo[0]))), tt = t * t * (3 - 2 * t), A2 = 0.62;
                                const c0 = lo[1] || [r, g, b], c1 = hi[1], cr = c0[0] + (c1[0] - c0[0]) * tt, cg = c0[1] + (c1[1] - c0[1]) * tt, cb = c0[2] + (c1[2] - c0[2]) * tt, aa = j === 1 ? A2 * tt : A2;
                                r += (cr - r) * aa;
                                g += (cg - g) * aa;
                                b += (cb - b) * aa;
                            } // 分层设色：一眼看出哪里高
                            if (Cv.cultivated) {
                                const gain = bilinR(Cv.cultivated, gx, rpV, vW);
                                const cover = Math.min(.66, gain * 2.7);
                                r += (124 - r) * cover;
                                g += (157 - g) * cover;
                                b += (85 - b) * cover;
                            }
                            const mt = n2Ren(gx * 0.03 + 17, gy * 0.03) * 0.55 + n2Ren(gx * 0.11, gy * 0.11 + 9) * 0.3 + n2Ren(gx * 0.4 + 3, gy * 0.4) * 0.15, mk = 1 + mt * 0.045;
                            r *= mk;
                            g *= mk;
                            b *= mk; // 水彩的浓淡不匀
                        }
                        else if (topic === 'terrain') {
                            if (aux.elev !== false) {
                                // 连续色带在相邻两档之间线性插值（不再按档截断）
                                const f = Math.max(0, Math.min(254.999, e / 6000 * 255)), k0 = f | 0, t = f - k0, k = k0 * 3;
                                r = LANDR.out[k] + (LANDR.out[k + 3] - LANDR.out[k]) * t;
                                g = LANDR.out[k + 1] + (LANDR.out[k + 4] - LANDR.out[k + 1]) * t;
                                b = LANDR.out[k + 2] + (LANDR.out[k + 5] - LANDR.out[k + 2]) * t;
                            }
                            else {
                                r = LANDFLAT[0];
                                g = LANDFLAT[1];
                                b = LANDFLAT[2];
                            }
                        }
                        else if (colorsRen) {
                            const color = colorsRen.sample(gx, acc);
                            r = color[0];
                            g = color[1];
                            b = color[2];
                        }
                        else if (topic === 'plates') {
                            const c = bl3(catT, jx, jy);
                            r = c[0];
                            g = c[1];
                            b = c[2];
                        }
                        else if (isHuman) {
                            const c = FULL[topic] && Cv.countryF ? crispRen(catT, gx, gy) : bl3(catT, jx, jy);
                            r = c[0];
                            g = c[1];
                            b = c[2];
                            if (softOn) {
                                const lab = crispLab, k = lab >= 0 ? POL.topicOf(lab) : -9; // 松散国家与无主陆地：叠软层（由都城向外渐淡，与邻近部族之地晕开）
                                if ((k >= 0 && GRADK[k] && (topic === 'country' || lab >= 2000000)) || lab === -1 || lab === -3) {
                                    const a = softAt(gx, rpV);
                                    if (a > 0 || k >= 0) {
                                        const base = k >= 0 || lab === -1 ? TRIBAL : WILD;
                                        r = base[0] + (softC[0] - base[0]) * a;
                                        g = base[1] + (softC[1] - base[1]) * a;
                                        b = base[2] + (softC[2] - base[2]) * a;
                                    }
                                }
                            }
                            if (aux.nominal && (topic === 'country' || topic === 'govern' || topic === 'province')) {
                                const vi = Math.min(vH - 1, (jy / HRen * vH) | 0) * vW + (((jx / WRen * vW) | 0) + vW) % vW;
                                const nom = Cv.nominal[vi];
                                if (Cv.country[vi] < 0 && nom >= 0 && ((Math.floor(gxr / s) + Ys + 2 * pad) % 7 + 7) % 7 < 2) {
                                    r = r * 0.5 + pal.country[nom * 3] * 0.5;
                                    g = g * 0.5 + pal.country[nom * 3 + 1] * 0.5;
                                    b = b * 0.5 + pal.country[nom * 3 + 2] * 0.5;
                                }
                            }
                        }
                        else if (topic === 'agri' || topic === 'habit' || topic === 'pop' || topic === 'veg') {
                            let v: number;
                            const L = RAMPS[topic as keyof typeof RAMPS];
                            if (topic === 'veg')
                                v = shadeSample(ClRen.veg, px, rpW) / 255;
                            else if (topic === 'pop') {
                                const local = samplePopulation(gx, rpV, acc);
                                const coverage = Math.max(0, Math.min(1, (local[1] - 0.15) / 0.7));
                                v = popPosition(local[0]) * coverage * coverage * (3 - 2 * coverage);
                            } else {
                                v = bilinR(topic === 'agri' ? Cv.agri : Cv.hab, gx, rpV, vW);
                            }
                            const color = rampColor(L, v, acc);
                            r = color[0];
                            g = color[1];
                            b = color[2];
                        }
                        else if (magic) {
                            const tint = manaColor(px, rpC, tide);
                            r = tint[0]; g = tint[1]; b = tint[2];
                        }
                        else if (seasonal) {
                            const v = flowField ? bilinR(flowField, gx, rpC, cWRen) : topic === 'sprecip' ? bilinR(KRen.Ps[season], gx, rpC, cWRen) : temp;
                            const L = RAMPS[topic as keyof typeof RAMPS];
                            const color = rampColor(L, v, acc);
                            r = color[0];
                            g = color[1];
                            b = color[2];
                        }
                        else {
                            r = LANDFLAT[0];
                            g = LANDFLAT[1];
                            b = LANDFLAT[2];
                        }
                        if (paintRealm) {
                            tint[0]=r; tint[1]=g; tint[2]=b;
                            if (paintRealm(gx,gy,rpW,true,tint,e)) [r,g,b]=tint;
                        }
                        if (forest) {
                            tint[0]=r; tint[1]=g; tint[2]=b;
                            if (forest(gx,gy,tint)) [r,g,b]=tint;
                        }
                        // 附庸不再画斜纹：同色系已能看出宗藩关系
                        // 局部几何：从最终高程场 er 计算真实坡度、坡向与曲率，供微地形积雪与统一多向晕渲共用
                        let dzdx = 0, dzdy = 0, gradSq = 0, warmAspect = 0, curv = 0, nx = 0, ny = 0;
                        if (!readShade && (aux.elev !== false || aux.snow)) {
                            const el = Math.max(0, px > 0 ? er[o - 1] : e);
                            const erR = Math.max(0, px < w - 1 ? er[o + 1] : e);
                            const eu = Math.max(0, py > 0 ? er[o - w] : e);
                            const ed = Math.max(0, py < hRen - 1 ? er[o + w] : e);
                            const e0 = Math.max(0, e);
                            const dxM = (px > 0 && px < w - 1 ? 2000 : 1000) * pxKmX;
                            dzdx = (erR - el) / dxM;
                            dzdy = (ed - eu) / dyM;
                            gradSq = dzdx * dzdx + dzdy * dzdy;
                            // 表面法向水平分量：北半球朝南坡（eu > ed, dzdy < 0）ny > 0 受阳更暖、抬高雪线；南半球相反
                            if (snowWind) {
                                const invNorm = 1 / Math.sqrt(gradSq + 1);
                                nx = -dzdx * invNorm;
                                ny = -dzdy * invNorm;
                                warmAspect = ny * sinLat;
                            }
                            const curvM = e0 - 0.25 * (el + erR + eu + ed);
                            curv = Math.max(-1, Math.min(1, curvM / curvScale));
                        }
                        // 对向的两侧高差相加，匀坡相消。四个方向分别取正凹度，避免斜谷被脊线抵消。
                        let hillWeight = 0, mountain = 0;
                        if (hillWeights && (e < 1800 || lightRow)) {
                            const left = shadeX[px];
                            if (left !== hillColumn) {
                                const right = left + 1 === WRen ? 0 : left + 1;
                                hillLeft = reliefAtCell(left, gpR0) * gpOmTy + reliefAtCell(left, gpR1) * gpTy;
                                hillRight = reliefAtCell(right, gpR0) * gpOmTy + reliefAtCell(right, gpR1) * gpTy;
                                hillColumn = left;
                            }
                            hillWeight = (hillLeft + (hillRight - hillLeft) * shadeTX[px]) * reliefFade(e / 90);
                        }
                        let faceX = dzdx, faceY = dzdy, cavity = 0, ridge = 0, blend = 0;
                        if (lightRow && nearLight && broadLight && px >= reach && px < w-reach) {
                            blend = lightBlend * reliefFade(e / 160);
                            const ax = (nearLight[o+1] - nearLight[o-1]) / fullDx;
                            const ay = (nearLight[o+w] - nearLight[o-w]) / fullDy;
                            const bx = (broadLight[o+1] - broadLight[o-1]) / fullDx;
                            const by = (broadLight[o+w] - broadLight[o-w]) / fullDy;
                            // 保留短支脊的坡向，平原仍沿用宽窗口的平滑法线。
                            mountain = regionalMix * hillWeight * reliefFade((e - 1200) / 1050) * (1 - reliefFade((e - 3900) / 1200));
                            const weight = broadWeight - (0.30 * regionalMix * hillWeight + 0.11 * mountain);
                            faceX += blend * (weight * (bx - dzdx) + 0.28 * (ax - dzdx));
                            faceY += blend * (weight * (by - dzdy) + 0.28 * (ay - dzdy));
                            const z = nearLight[o], v = reachOffset;
                            const across = Math.max(0, nearLight[o-reach] + nearLight[o+reach] - 2*z) / cl;
                            const along = Math.max(0, nearLight[o-v] + nearLight[o+v] - 2*z);
                            const diagonal = (Math.max(0, nearLight[o-v-reach] + nearLight[o+v+reach] - 2*z) +
                                Math.max(0, nearLight[o-v+reach] + nearLight[o+v-reach] - 2*z)) / diagonalScale;
                            cavity = Math.tanh((across + along + diagonal) / cavityScale);
                            ridge = Math.tanh((z - broadLight[o]) / ridgeScale);
                            curv += blend * (ridge - curv);
                            if (snowWind)
                                warmAspect += blend * (-faceY * sinLat / Math.sqrt(1 + faceX*faceX + faceY*faceY) - warmAspect);
                        }
                        // L1 气流与沉积调制：仅内联双线性采样实际使用的 4 个字段（行下标已外提，与 sampleFields 数学等价）
                        let windSnowShift = 0, plainCalm = 1;
                        if (gpWetX08 && gpWetY08 && gpOro08 && gpAgg08) {
                            const fx = gx - 0.5;
                            const ix = Math.floor(fx);
                            const tx = fx - ix;
                            let x0g = ix >= 0 && ix < gpW08 ? ix : ix % gpW08;
                            if (x0g < 0) x0g += gpW08;
                            const x1g = x0g + 1 === gpW08 ? 0 : x0g + 1;
                            const i00 = gpR0 + x0g, i10 = gpR0 + x1g, i01 = gpR1 + x0g, i11 = gpR1 + x1g;
                            const w00 = (1 - tx) * gpOmTy, w10 = tx * gpOmTy, w01 = (1 - tx) * gpTy, w11 = tx * gpTy;
                            if (snowWind) {
                                const wetWindX = (gpWetX08[i00] * w00 + gpWetX08[i10] * w10 + gpWetX08[i01] * w01 + gpWetX08[i11] * w11) * GP_INV_127;
                                const wetWindY = (gpWetY08[i00] * w00 + gpWetY08[i10] * w10 + gpWetY08[i01] * w01 + gpWetY08[i11] * w11) * GP_INV_127;
                                const orographicWet = (gpOro08[i00] * w00 + gpOro08[i10] * w10 + gpOro08[i01] * w01 + gpOro08[i11] * w11) * GP_INV_127;
                                const windFace = nx * (-wetWindX) + ny * (-wetWindY);
                                windSnowShift = -(windFace * 220 + orographicWet * 240);
                            }
                            if (calmLight) {
                                const aggradation = (gpAgg08[i00] * w00 + gpAgg08[i10] * w10 + gpAgg08[i01] * w01 + gpAgg08[i11] * w11) * GP_INV_255;
                                plainCalm = 1 - 0.85 * aggradation;
                            }
                        }
                        // 微地形积雪：在光照前混入反照率，使积雪与裸岩共用同一套山体阴影
                        let snowMix = 0;
                        if (aux.snow) {
                            let amt: number;
                            if (seasonal) {
                                const winter = smoothSnow
                                    ? reliefFade((snowSplineAt ? snowSplineAt(px, gy) : G.Noise.bspline(ClRen.snow, WRen, HRen, gx, gy)) - 1)
                                    : Number(shadeSample(ClRen.snow, px, rpW) >= 1.5);
                                amt = Math.max(0.86 * winter, 0.34 * Math.min(1, Math.max(0, (-1 - temp) / 4)));
                            }
                            else {
                                amt = snowSplineAt ? snowSplineAt(px, gy) : smoothSnow ? G.Noise.bspline(snowField, WRen, HRen, gx, gy) : shadeSample(snowField, px, rpW);
                            }
                            if (snowLineField) {
                                const sl = snowLineAt ? snowLineAt(px, gy) : smoothSnow ? G.Noise.bspline(snowLineField, WRen, HRen, gx, gy) : shadeSample(snowLineField, px, rpW);
                                if (Number.isFinite(sl)) {
                                    const effSL = sl + warmAspect * 750 + curv * 180 + windSnowShift;
                                    const relH = Math.max(0, e) - effSL;
                                    const cap = reliefFade((relH + 220) / 520);
                                    const persistent = amt * (0.12 + 0.88 * cap) * reliefFade((relH + 520) / 240);
                                    const localCap = 0.86 * reliefFade(relH / 320);
                                    const rain = localCap && pannField ? shadeSample(pannField, px, rpW) : 240;
                                    const legacy = amt > 0.34 ? persistent
                                        : amt > 0.02 || rain > 120 ? Math.max(amt, localCap) : amt;
                                    if (smoothSnow || blend) {
                                        // 雪线两侧连续过渡，避免粗格雪量刚好越过分类阈值时切出直边。
                                        const supply = Math.max(reliefFade(amt / 0.12), reliefFade((rain - 60) / 180));
                                        const permanent = reliefFade((amt - permanentSnowStart) / 0.42);
                                        const cover = Math.max(localCap * supply, amt + permanent * (persistent - amt));
                                        amt = smoothSnow ? cover : legacy + blend * (cover - legacy);
                                    } else amt = legacy;
                                }
                            }
                            if (amt > 0) {
                                // 风吹重分布（凸脊略吹散、凹谷略积聚）与陡坡滑落（悬崖裸露深色岩石）
                                amt *= Math.max(0.75, Math.min(1.18, 1 - curv * 0.16));
                                amt *= snowSlopeRetention(Math.atan(Math.sqrt(gradSq)) * 57.2957795);
                                const glacial = realms && realms.surface.zone[(gy | 0) * WRen + (gx | 0)] === 3;
                                snowMix = Math.min(0.92, amt) * (glacial ? 1 - 0.82 * shadeSample(realms.surface.strength, px, rpW) / 255 : 1);
                                const sr = compo ? 246 : 248, sg = compo ? 245 : 250, sb = compo ? 240 : 252;
                                r += (sr - r) * snowMix;
                                g += (sg - g) * snowMix;
                                b += (sb - b) * snowMix;
                            }
                        }
                        // 统一多向晕渲 + 曲率环境光遮蔽 + 积雪冷暖光影（作用于裸岩与积雪）
                        if (aux.elev !== false) {
                            let sh: number;
                            if (readShade) sh = readShade[shadeIndex++];
                            else {
                                let gain = Z, reliefShade = 0;
                                if (boostFade || blend) {
                                    // 只增强低山明暗，沉积平原通过 plainCalm 保持平缓反差。
                                    const boost = lowBoost ? lowBoost * (1 - reliefFade((e - 2000) / 2700)) * 1.2 * plainCalm : 0;
                                    const mountainBoost = mountainGain && e > 1200 ? mountainGain * reliefFade((e-1200)/2000) : 0;
                                    const vertical = Z + (boost+mountainBoost) * reliefScale;
                                    // 低坡度保留大坡面方向，陡坡限制垂直夸张，避免背光面整片触底。
                                    const slope = blend ? Math.sqrt(faceX*faceX + faceY*faceY) : 0;
                                    const strength = blend ? 0.32 + 0.68 * Math.max(plainCalm, reliefFade((e-500)/1800)) : 0;
                                    gain = blend ? vertical + blend * (reliefScale * strength * slopeGain / (1 + slopeFalloff * slope) - vertical) : vertical;
                                    reliefShade = blend * strength * shadeContrast * (0.14 * ridge - 0.30 * cavity);
                                    // 裸岩只增强已有高程中的短波残差，深土、植被、积雪、沉积区共同抑制。
                                    if (soilDepth && nearLight && blend && slope > 0.035 && snowMix < 0.9) {
                                        const thin = 1 - reliefFade(shadeSample(soilDepth, px, rpW) / 65);
                                        const cover = ClRen.veg ? shadeSample(ClRen.veg, px, rpW) / 255 : 0;
                                        const bare = thin * (1-cover) * (1-snowMix) * plainCalm * reliefFade((slope-0.035)/0.15);
                                        reliefShade += blend * fineBlend * bare * 0.11 *
                                            Math.tanh((e-nearLight[o]) / rockScale);
                                    }
                                }
                                const sx = faceX * gain, sy = faceY * gain;
                                // 近景降低光源仰角并同步缩小法线夸张，避免缓坡尚未过渡到陡坡就越过受光峰值。
                                const nl = Math.sqrt((1 - 0.5 * blend) * (sx * sx + sy * sy) + 1);
                                const sh1 = ((-sx) * lx + (-sy) * ly + lz) / nl / lz;
                                const sh2 = ((-sx) * lx2 + (-sy) * ly2 + lz2) / nl / lz2;
                                const ao = curv < 0 ? 1 + curv * 0.12 : 1 + curv * 0.04;
                                sh = (sh1 * 0.80 + sh2 * 0.20) * ao + reliefShade;
                                if (writeShade) writeShade[shadeIndex++] = sh;
                            }
                            sh = 1 + (sh - 1) * shadeStrength;
                            // Apply only to the terrain pass, after the shared cross-topic shade cache.
                            // The same regional weight controls minor contours. Bound extra contrast
                            // on steep slopes and fade to the original highlights in high mountains.
                            if (hillWeights && e < 1800) {
                                const weight = hillWeight * reliefFade((1800 - e) / 900);
                                hillWeights[o] = Math.round(255 * weight);
                                const extra = (sh - 1) * hillGain;
                                sh += regionalMix * weight * extra / Math.sqrt(1 + 65 * extra * extra);
                            }
                            if (blend) {
                                sh += mountain * blend * (1 - snowMix) * (0.26 * (sh - 1) + 0.12 * ridge + 0.10 * Math.max(0, ridge));
                                const range = sh > 1 ? SHMAX - 1 : 1 - SHMIN;
                                if (range > 0) sh += blend * (1 + range * Math.tanh((sh-1)/range) - sh);
                            }
                            if (sh < SHMIN)
                                sh = SHMIN;
                            if (sh > SHMAX)
                                sh = SHMAX;
                            // 高山的向阳坡保留高光，阴坡保留天光。积雪沿用原有的高光压缩。
                            if (mountain && blend && snowMix < 1) {
                                const sky = mountain * blend * (1 - snowMix) * (0.045 + 0.20 * Math.max(0, ridge));
                                r += (249 - r) * sky;
                                g += (249 - g) * sky;
                                b += (245 - b) * sky;
                            }
                            if (compo) {
                                const w2 = sh < 1 ? 1 - sh : 0;
                                const rockK = 1 - snowMix;
                                const coolSh = w2 * snowMix;
                                if (sh < 1) {
                                    r *= sh * (1 - 0.16 * coolSh);
                                    g *= sh * (1 - w2 * 0.06 * rockK - 0.04 * coolSh);
                                    b *= sh * (1 - w2 * 0.20 * rockK + 0.14 * coolSh);
                                } else {
                                    const rockSh = 1 + (sh - 1) * rockK;
                                    const litB = Math.min(0.06, (sh - 1) * snowMix * 0.35);
                                    r = Math.min(255, r * rockSh * (1 + litB * 1.15));
                                    g = Math.min(254, g * rockSh * (1 + litB * 0.95));
                                    b = Math.min(250, b * rockSh * (1 + litB * 0.45));
                                }
                            } // 暖褐阴影（裸岩）与冰蓝冷影（积雪）
                            else {
                                if (topic === 'terrain' && !polT && (edit || PRen.terrainImport?.editor || PRen.editedLakes))
                                    sh = reliefLight(sh, Math.max(r, g, b), e);
                                if (snowMix > 0) {
                                    const cool = Math.max(0, 1 - sh) * snowMix;
                                    const warm = Math.max(0, sh - 1) * snowMix;
                                    const rockSh = sh < 1 ? sh : 1 + (sh - 1) * (1 - snowMix);
                                    const lit = Math.min(0.06, warm * 0.35);
                                    let snowR = sh < 1 ? r * sh * (1 - 0.16 * cool) : Math.min(255, r * rockSh * (1 + lit * 1.15));
                                    let snowG = sh < 1 ? g * sh * (1 - 0.04 * cool) : Math.min(254, g * rockSh * (1 + lit * 0.95));
                                    let snowB = sh < 1 ? b * sh * (1 + 0.14 * cool) : Math.min(250, b * rockSh * (1 + lit * 0.45));
                                    // 给雪面预留高光余量。按最亮通道压缩，保持三通道比例与受光坡折。
                                    if (blend) {
                                        const exposure = sh * (1 - 0.075 * snowMix);
                                        const red = r * exposure * (1 - 0.14 * cool + 0.08 * warm);
                                        const green = g * exposure * (1 - 0.03 * cool);
                                        const blue = b * exposure * (1 + 0.13 * cool - 0.10 * warm);
                                        const peak = Math.max(red, green, blue);
                                        const scale = peak > 221 ? (221 - 34 * Math.expm1((221 - peak) / 34)) / peak : 1;
                                        snowR += blend * (red * scale - snowR);
                                        snowG += blend * (green * scale - snowG);
                                        snowB += blend * (blue * scale - snowB);
                                    }
                                    // 薄雪已混入底色，雪面限亮和高光压缩也要渐入，否则亮坡会沿雪量等值线突暗。
                                    if (snowMix < permanentSnowStart) {
                                        const weight = reliefFade(snowMix / permanentSnowStart);
                                        r = r * sh * (1 - weight) + snowR * weight;
                                        g = g * sh * (1 - weight) + snowG * weight;
                                        b = b * sh * (1 - weight) + snowB * weight;
                                    } else {
                                        r = snowR;
                                        g = snowG;
                                        b = snowB;
                                    }
                                } else {
                                    r *= sh;
                                    g *= sh;
                                    b *= sh;
                                }
                            }
                        }
                        // 地貌符号：湿地范围、三角洲平原（面状短线纹 + 极淡底色）
                        if (lfOn) {
                            if (symbolColumn !== shadeX[px]) {
                                symbolColumn = shadeX[px];
                                wetCell = !!wetF && hasSymbol(wetF, symbolColumn, rpW.r0, rpW.r1);
                                deltaCell = !!deltaF && hasSymbol(deltaF, symbolColumn, rpW.r0, rpW.r1);
                            }
                            const dv = deltaCell ? shadeSample(deltaF, px, rpW) : 0;
                            const wv = wetCell && dv <= 0.42 ? shadeSample(wetF, px, rpW) : 0;
                            if (dv > 0.42) {
                                const a = Math.min(1, (dv - 0.42) * 6);
                                r += (222 - r) * 0.3 * a;
                                g += (210 - g) * 0.3 * a;
                                b += (160 - b) * 0.3 * a;
                                if (dash(Math.floor(gxr / s), Ys, 1)) {
                                    const k = 0.62 * a;
                                    r += (154 - r) * k;
                                    g += (133 - g) * k;
                                    b += (86 - b) * k;
                                }
                            }
                            else if (wv > 0.42) {
                                const a = Math.min(1, (wv - 0.42) * 6);
                                r += (150 - r) * 0.1 * a;
                                g += (186 - g) * 0.1 * a;
                                b += (170 - b) * 0.1 * a;
                                if (dash(Math.floor(gxr / s), Ys, 0)) {
                                    const k = 0.55 * a;
                                    r += (68 - r) * k;
                                    g += (125 - g) * k;
                                    b += (140 - b) * k;
                                }
                            }
                        }
                        if (aux.frost) {
                            const fr = shadeSample(frostField, px, rpW);
                            if (fr > .05) {
                                const tint = Math.min(1,fr/2) * .27;
                                r += (111-r)*tint; g += (123-g)*tint; b += (155-b)*tint;
                            }
                        }
                        if (humEnabled) { // 人文叠图：不透明度越高，底图越褶成暖灰（山体明暗保留），人文颜色越浓；拉满即灰度底图上的人文图
                            const hc = colorsRen ? colorsRen.sample(gx, acc) : humCrisp ? crispRen(humT, gx, gy) : bl3(humT, gx, gy);
                            if (HLRen)
                                HLRen[o] = humCrisp ? crispLab : -9;
                            const hcx = hc, hl = 0.3 * hcx[0] + 0.59 * hcx[1] + 0.11 * hcx[2], h0 = hcx[0] + (hl + 6 - hcx[0]) * 0.28, h1 = hcx[1] + (hl + 2 - hcx[1]) * 0.28, h2 = hcx[2] + (hl - 8 - hcx[2]) * 0.28; // 人文色收成旧地图集的淡彩
                            const L = 0.3 * r + 0.59 * g + 0.11 * b, gv = L * 0.86 + 30;
                            r += (gv + 4 - r) * humA;
                            g += (gv + 2 - g) * humA;
                            b += (gv - 4 - b) * humA;
                            r += (r * h0 / 226 - r) * humA;
                            g += (g * h1 / 226 - g) * humA;
                            b += (b * h2 / 226 - b) * humA;
                        }
                    }
                    else if (isLake) {
                        if (compo) {
                            r = CLAKE[0];
                            g = CLAKE[1];
                            b = CLAKE[2];
                        }
                        else if (LKR && lakeDF) {
                            const t = Math.max(0, Math.min(1, shadeSample(lakeDF, px, rpW))), k = Math.min(255, (t * 255) | 0) * 3;
                            r = LKR.out[k];
                            g = LKR.out[k + 1];
                            b = LKR.out[k + 2];
                        }
                        else {
                            r = LAKEC[0];
                            g = LAKEC[1];
                            b = LAKEC[2];
                        }
                    }
                    else {
                        if (seasonal) {
                            const v = flowField ? bilinR(flowField, gx, rpC, cWRen) : topic === 'sprecip' ? bilinR(KRen.Ps[season], gx, rpC, cWRen) : temp;
                            const L = RAMPS[topic as keyof typeof RAMPS];
                            const color = rampColor(L, v, acc);
                            r = color[0];
                            g = color[1];
                            b = color[2];
                            if (topic === 'smonsoon') {
                                // 海面保留浅灰蓝底，强季风处仍使用同一色标。
                                const tint = 0.82 / (1 + 2 * Math.abs(v));
                                r += (203 - r) * tint;
                                g += (219 - g) * tint;
                                b += (226 - b) * tint;
                            }
                        }
                        else if (magic) {
                            const tint = manaColor(px, rpC, tide);
                            const sea = 0.82 + Math.max(-0.24, e / 26000);
                            r = tint[0] * sea; g = tint[1] * sea; b = tint[2] * sea + 12;
                        }
                        else if (topic === 'plates') {
                            const c = bl3(catT, jx, jy);
                            r = c[0] * 0.75 + 42;
                            g = c[1] * 0.75 + 51;
                            b = c[2] * 0.75 + 57;
                        }
                        else if (compo) {
                            const ee = aux.depth !== false ? Math.min(-1, shadeSample(currentOpenDepth(), px, rpW) * 0.6 + shadeSample(depthSoftRenB, px, rpW) * 0.4) : -200, k = Math.max(0, Math.min(255, ((ee + 7000) / 7000 * 255) | 0)) * 3;
                            r = COMPO.sea.out[k];
                            g = COMPO.sea.out[k + 1];
                            b = COMPO.sea.out[k + 2];
                            const mt = n2Ren(gx * 0.03 + 5, gy * 0.03 + 11) * 0.7 + n2Ren(gx * 0.12, gy * 0.12) * 0.3, mk = 1 + mt * 0.04;
                            r *= mk;
                            g *= mk;
                            b *= mk;
                        }
                        else if (aux.depth !== false) {
                            softDepth = shadeSample(depthSoftRenB, px, rpW);
                            let ee = Math.min(-1, softDepth);
                            if (ST.seaSmooth && ee < -700) {
                                const o2 = Math.min(-1, shadeSample(currentOpenDepth(), px, rpW)), t = Math.min(1, (-700 - ee) / 1300);
                                ee += (o2 - ee) * t * 0.85;
                            }
                            const banded = ST.post === 'bands', k = seaRampIndex(banded ? e : ee, banded);
                            r = SEAR.out[k];
                            g = SEAR.out[k + 1];
                            b = SEAR.out[k + 2];
                        }
                        else {
                            r = SEAFLAT[0];
                            g = SEAFLAT[1];
                            b = SEAFLAT[2];
                        }
                        if (paintRealm) {
                            tint[0]=r; tint[1]=g; tint[2]=b;
                            whirlpool=paintRealm(gx,gy,rpW,false,tint,e);
                            if (whirlpool) [r,g,b]=tint;
                        }
                        if (GLOWF && GLOWC) {
                            const gl = Math.min(1, 2 * shadeSample(GLOWF, px, rpW));
                            if (gl > 0.002) {
                                const a = gl * (0.75 + 0.25 * gl);
                                r += (GLOWC[0] - r) * a;
                                g += (GLOWC[1] - g) * a;
                                b += (GLOWC[2] - b) * a;
                            }
                        }
                        // （水下三角洲沉积前缘不在海面上画，避免像误画的地貌符号）
                        if (aux.snow) {
                            let amt: number;
                            if (seasonal) {
                                amt = 0.4 * Math.min(1, Math.max(0, (-1.5 - temp) / 3));
                            }
                            else
                                amt = snowSplineAt ? snowSplineAt(px, gy) : smoothSnow ? G.Noise.bspline(snowField, WRen, HRen, gx, gy) : shadeSample(snowField, px, rpW);
                            if (amt > 0.01) {
                                const a = Math.min(0.8, amt);
                                r += (244 - r) * a;
                                g += (249 - g) * a;
                                b += (252 - b) * a;
                            }
                        }
                    }
                    if (compo) {
                        const X = Math.floor(gxr / s), gn = n2Ren(X * 0.9, Ys * 0.9) * 0.4 + n2Ren(X * 0.012 + 7, Ys * 0.9) * 0.6, k = 1 + gn * 0.035;
                        r *= k;
                        g *= k;
                        b *= k;
                    } // 纸纹：细颗粒 + 横向纤维
                    else if (CROSS && !aux.gray && !land && !isLake && !whirlpool && topic !== 'plates') {
                        const dp = softDepth ?? shadeSample(depthSoftRenB, px, rpW), a = crossAt(Math.floor(gxr / s), Ys, dp);
                        if (a > 0) {
                            const C = CROSSD && dp > -2200 ? CROSSD : CROSS, k = C === CROSS ? a * 0.95 : a * 0.8;
                            r += (C[0] - r) * k;
                            g += (C[1] - g) * k;
                            b += (C[2] - b) * k;
                        }
                    }
                    if (ST.post && stylePost(ST, r, g, b, land, Math.floor(gxr / s), Ys)) {
                        r = acc[0];
                        g = acc[1];
                        b = acc[2];
                    }
                    if (aux.gray) {
                        // 历史图保留山脊与浅滩明暗，降低等高线和深海色带的对比。
                        const light = .3 * r + .59 * g + .11 * b;
                        const tint = land ? 156 + light * .36 : 141 + light * .28;
                        r = land ? tint + 5 : tint;
                        g = land ? tint + 3 : tint + 21;
                        b = land ? tint - 4 : tint + 34;
                    }
                    outRen[oo] = r;
                    outRen[oo + 1] = g;
                    outRen[oo + 2] = b;
                    outRen[oo + 3] = (transparentLakes && isLake || transparentSea && !isLake && !land) ? 0 : 255;
                }
            };
            for (let py = shadeInset; py < hRen - shadeInset; py++) shadeRow(py);
            if (writeShade && shadeTile) {
                shadeTiles.set(shadeTile, { relief: reliefScale, values: writeShade });
                shadeBytes += writeShade.byteLength;
            }
            if (adaptiveRen) terrainTiming.shadeMs += (Math.min(80, performance.now() - shadeStartRen) - terrainTiming.shadeMs) * 0.3;
