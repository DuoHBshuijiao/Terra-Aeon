declare const edit: {
    physical?: Float32Array; display?: Float32Array; marine?: Float32Array; sea?: Float32Array; open?: Float32Array;
    water?: {
        outlineLakes?: Uint8Array; lake?: Uint8Array; wetSoft?: Float32Array; deltaSoft?: Float32Array;
        inputLakes?: Uint8Array; lakeLv?: Float32Array; depth?: Float32Array; view?: Float32Array;
        rel?: Float32Array; lakeNear?: Uint8Array;
    };
} | undefined;
            G.Noise.setCoastVersion(coastV);
            const elevRenB = edit?.physical || PRen.elev, elevDRenB = edit?.display || HyRen.dispElev || PRen.elev;
            const marine = edit?.marine || (edit ? elevRenB : marineElev);
            const depthSoftRenB = edit?.sea || baseDepth, waterRen = edit?.water;
            const outlineRen = waterRen?.outlineLakes || PRen.outlineLakes;
            const drawnShore = edit ? drawnSampler(elevRenB, waterRen?.lake || HyRen.lake, outlineRen) : baseDrawnShore;
            const wetF = waterRen?.wetSoft || HyRen.wetSoft, deltaF = waterRen?.deltaSoft || HyRen.deltaSoft;
            const inputLakeField = waterRen?.inputLakes || inputLakesRen;
            const s = req.s, lightKm = s * cellKmRen;
            const lightRadius = req.topic === 'terrain' && !req.preview && !edit && !faithful && !surveyedRen &&
                !PRen.surveyedRelief && req.aux?.elev !== false && lightKm < 2.5 && s < 0.9 && ensureMeso()
                ? Math.min(18, Math.max(2, Math.round(1.35 / lightKm))) : 0;
            const pad = Math.max(req.pad || 0, lightRadius ? 2*lightRadius+1 : 0), w = req.w + 2 * pad, hRen = req.h + 2 * pad, x0 = req.x0 - pad * s, y0 = req.y0 - pad * s;
            const { topic, season = 0, aux = {}, transparentWater } = req;
            const transparentSea = transparentWater?.sea === true, transparentLakes = transparentWater?.lakes === true;
            const magic = topic === 'magic' && world.M;
            const realms = world.M?.surface && !edit && !aux.gray &&
                (topic === 'compo' || topic === 'terrain') && world.M;
            const paintRealm = realms && realmPainter(world,topic), tint = [0,0,0];
            const forest=realms && aux.landform!==false && PRen.ancient?.tree && forestSurface(PRen.ancient.tree,topic);
            const wind = magic && magicSampler(PRen, magic, aux.magicMode, x0, s, w);
            const manaColor = wind && wind.paint;
            const flowField = topic === 'smonsoon' ? KRen.monsoon[season] : topic === 'scurrent' ? KRen.coastalAnomaly : null;
            const seasonal = !!flowField || topic === 'stemp' || topic === 'sprecip';
            const seasonLake = waterRen?.lake || HyRen.lake, seasonLakeSurface = waterRen?.lakeLv || HyRen.lakeLv || elevDRenB;
            let openDepthField = edit?.open;
            const currentOpenDepth = () => openDepthField || (openDepthField = depthOpen());
            const analytical = analyticalTopics.has(topic);
            const blendTopic = topic === 'compo' && aux.humA > 0.001 ? aux.hum : topic;
            const influenceRen = blendTopic === 'culture' || blendTopic === 'language' || blendTopic === 'religion' || blendTopic === 'species';
            const classes = topic === 'koppen' ? ClRen.koppen : topic === 'biome' ? ClRen.biome :
              topic === 'soil' ? G.Soil.of(world).type : topic === 'basin' ? HyRen.basinId : influenceRen ? Cv[blendTopic + 'F'] : null;
            const classColors = topic === 'koppen' ? KC : topic === 'biome' ? BC : topic === 'soil' ? SC : pal[blendTopic];
            const colorsRen = topic === 'soil' ? soilSampler(classes, SC, WRen, HRen, elevRenB, seasonLake, n2Ren, s) :
              classes ? classSampler(classes, classColors, WRen, HRen, elevRenB, seasonLake, influenceRen ? WILD : null) : null;
            const ST = analytical ? thematicStyle : (STYLES as any)[aux.style] || STYLES.default, CROSSD = ST.crossDeep ? hexRen(ST.crossDeep) : null, lakeDF = ST.lakeDepth ? (waterRen?.depth || lakeDFget()) : null, CROSS = ST.cross ? hexRen(ST.cross) : null, LKR = ST.lakeDepth || null, COASTA = ST.coastA || 0.9, LEC = ST.lakeEdge ? hexRen(ST.lakeEdge) : [92, 140, 176], LEA = ST.lakeEdgeA || 0.75, CTA = ST.contourA ?? 1, GLOWC: number[] | null = ST.glow ? hexRen(ST.glow) : null, GLOWF = GLOWC ? glowField() : null, SHMIN = ST.shMin || 0.55, SHMAX = ST.shMax || 1.2, LINEK = Math.max(1, Math.min(6, +aux.lineK || 1)), LANDR = ST.land || RAMPS.land, SEAR = ST.sea || RAMPS.sea, LAKEC = ST.lake ? hexRen(ST.lake) : LAKE, COASTC = ST.coast ? hexRen(ST.coast) : COAST, SHK = ST.shade || 0.62, BG = ST.bg ? hexRen(ST.bg) : [236, 242, 245];
            // 综合地图：群系水彩表；人文叠图（不透明度 humA）把底图褶成暖灰并以正片叠底叠上人文颜色
            const compo = topic === 'compo', dprK = compo ? Math.max(1, Math.min(3, aux.dpr || 1)) : 1, bioT = compo ? table('compoBio') : null;
            let HLRen: Int32Array | null = null;
            const humEnabled = compo && typeof aux.hum === 'string' && Object.prototype.hasOwnProperty.call(HUM_OK, aux.hum) && aux.humA > 0.001;
            const humT = humEnabled && !colorsRen ? table(aux.hum === 'dejure' && aux.djRoot && Cv.dejureRootF ? 'dejureRoot' : aux.hum) : null, humA = humEnabled ? Math.min(1, aux.humA) : 0, humCrisp = !!(humT && FULL[aux.hum] && Cv.countryF && humT.lab);
            if (humT && humCrisp) {
                HLRen = new Int32Array(w * hRen).fill(-9);
            }
            const detail = !req.preview && s < 0.9; // preview：跳过缩放细节（渐进瓦片的预览帧）
            const fastCoast: Float32Array | null = req.sharpOverview && s < 0.9 && !faithful ? G.Noise.coastProx(marine, WRen, HRen) : null;
            const octs = detail && !faithful ? Math.min(5, Math.ceil(Math.log2(1 / s)) + 1) : 0;
            const octsProx: Float32Array | null = octs && !surveyedRen && !wind ? (fastCoast || G.Noise.coastProx(marine, WRen, HRen)) : null;
            // 湖泊分级显示：全图只画大湖（≥ 40 格），区域级 ≥ 8 格，再放大全部
            const zr0 = WRen / (s * 1400), minLake = zr0 < 2.5 ? 40 : zr0 < 7 ? 8 : 0;
            const lakeVis = waterRen?.view || (LREL ? LAKE_VIEW : minLake ? (lakeMasks[minLake] || (lakeMasks[minLake] = hideLakes(minLake))) : LAKE_VIEW);
            const LR = aux.lakes !== false ? waterRen?.rel || (LREL && minLake ? (lakeRels[minLake] || (lakeRels[minLake] = hideRel(minLake))) : LREL) : null;
            if (LR && waterRen?.rel && waterRen.lakeNear)
                G.Noise.setLakeNear(LR, waterRen.lakeNear);
            const hasPhysicalLakes = !!(inputLakeField && aux.lakes !== false);
            const lakeGrid = magic && !octs && !edit && !surveyedRen && !hasPhysicalLakes && !PRen.surveyedLake && LR && LNR;
            // Consecutive topics share the same projection and physical shore. Retain one screen of
            // fast terrain bands for firstFrame, and a renderer-scoped LRU cache for zoomed-in tiles.
            let terrainBand: SurfaceTileEntry | undefined, bandKey = '', tileKey = '';
            const firstFrame = !edit && req.sharpOverview && req.firstFrame;
            const cacheableTile = !edit && !wind && !firstFrame && detail && req.w <= 256 && req.h <= 256 && pad <= 37;
            if (firstFrame) {
                const g = firstFrame, key = [g.x0, g.y0, g.s, g.w, g.h, pad, aux.lakes !== false].join('/');
                if (firstFrameTerrain?.key !== key) firstFrameTerrain = { key, bands: new Map(), bytes: 0 };
                bandKey = y0 + '/' + hRen;
                terrainBand = firstFrameTerrain.bands.get(bandKey);
            } else if (cacheableTile) {
                tileKey = [
                    x0, y0, s, w, hRen,
                    aux.elev !== false ? 1 : 0,
                    aux.lakes !== false ? 1 : 0,
                    aux.detail || 1,
                    minLake,
                    PRen.surveyedRelief ? 1 : 0,
                    PRen.surveyedLake ? 1 : 0,
                    lakeGrid ? 1 : 0
                ].join('/');
                terrainBand = getSurfaceTile(tileKey);
            }
            // 设色、晕渲、等高线和导出共用完成河谷下切后的地表。
            const er: Float32Array = terrainBand?.er || new Float32Array(w * hRen);
            const cs = terrainBand?.cs || new Float32Array(w * hRen), lb = terrainBand?.lb || new Float32Array(w * hRen);
            const physicalLakes = terrainBand ? terrainBand.physicalLakes : (hasPhysicalLakes ? new Uint8Array(w * hRen) : null);
            const gyA = new Float32Array(hRen);
            const canSkipShore = octs && !edit && !authoredLakes && !PRen.surveyedLake && !PRen.surveyedRelief && s < 0.05;
            const LV = lakeVis; // 湖泊场在整趟渲染中不变，提出循环
            // 1) 高程（双线性 + 缩放细节）与湖泊连续场
            for (let py = 0; py < hRen; py++) {
                const gy = y0 + (py + 0.5) * s;
                gyA[py] = gy;
                if (terrainBand) continue;
                let lastCol = -1, inland = false;
                let lastProxCol = -1, proxZone = 0, proxDeepInland = false;
                const rowInBounds = gy >= 0.001 && gy <= HRen - 0.001;
                const rowCosLat = octsProx ? Math.cos((0.5 - gy / HRen) * Math.PI) : 0;
                const sy = Math.min(HRen - 1.001, Math.max(0, gy - 0.5)), yi = sy | 0, ty = sy - yi, r0 = yi * WRen, r1 = Math.min(HRen - 1, yi + 1) * WRen;
                const canDeepInlandRow = !!octsProx && rowInBounds && yi >= 4 && yi + 5 < HRen && rowCosLat >= 0.7;
                const rTop = canDeepInlandRow ? (yi - 2) * WRen : 0;
                const rBot = canDeepInlandRow ? (yi + 3) * WRen : 0;
                for (let px = 0; px < w; px++) {
                    const gx = x0 + (px + 0.5) * s;
                    const sx = wind ? wind.surfaceX[px] : (((gx - 0.5) % WRen) + WRen) % WRen;
                    const xi = sx | 0, tx = sx - xi, xj = xi + 1 === WRen ? 0 : xi + 1;
                    if (octsProx && lastProxCol !== xi) {
                        lastProxCol = xi;
                        proxZone = 0;
                        proxDeepInland = false;
                        if (rowInBounds) {
                            const p00 = octsProx[r0 + xi], p01 = octsProx[r0 + xj], p10 = octsProx[r1 + xi], p11 = octsProx[r1 + xj];
                            if (p00 <= -1 && p01 <= -1 && p10 <= -1 && p11 <= -1) {
                                const xl = xi === 0 ? WRen - 1 : xi - 1, xr = xj + 1 === WRen ? 0 : xj + 1;
                                if (octsProx[r0 + xl] <= -1 && octsProx[r0 + xr] <= -1 && octsProx[r1 + xl] <= -1 && octsProx[r1 + xr] <= -1)
                                    proxZone = -1;
                            } else if (p00 >= 1 && p01 >= 1 && p10 >= 1 && p11 >= 1) {
                                const xl = xi === 0 ? WRen - 1 : xi - 1, xr = xj + 1 === WRen ? 0 : xj + 1;
                                if (octsProx[r0 + xl] >= 1 && octsProx[r0 + xr] >= 1 && octsProx[r1 + xl] >= 1 && octsProx[r1 + xr] >= 1) {
                                    proxZone = 1;
                                    if (canDeepInlandRow) {
                                        const xl3 = (xi - 3 + WRen) % WRen, xr3 = (xj + 3) % WRen;
                                        if (octsProx[rTop + xl3] >= 1 && octsProx[rTop + xi] >= 1 && octsProx[rTop + xr3] >= 1
                                            && octsProx[rBot + xl3] >= 1 && octsProx[rBot + xi] >= 1 && octsProx[rBot + xr3] >= 1)
                                            proxDeepInland = true;
                                    }
                                }
                            }
                        }
                    }
                    let e: number, lv: number;
                    if (octs) {
                        const wq = (faithful || (proxZone < 0 && !edit)) ? null : G.Noise.elevPos(marine, WRen, HRen, gx, gy);
                        if (wq) {
                            e = G.Noise.surfaceRaw(elevDRenB, WRen, HRen, wq[0], wq[1]);
                            lv = LR ? 0 : G.Noise.surfaceRaw(LV, WRen, HRen, gx, gy);
                        } else if (LR) {
                            e = G.Noise.surfaceRaw(elevDRenB, WRen, HRen, gx, gy);
                            lv = 0;
                        } else {
                            const e2 = G.Noise.surfaceRaw2(elevDRenB, LV, WRen, HRen, gx, gy);
                            e = e2[0];
                            lv = e2[1];
                        }
                    }
                    else {
                        e = (elevDRenB[r0 + xi] * (1 - tx) + elevDRenB[r0 + xj] * tx) * (1 - ty) + (elevDRenB[r1 + xi] * (1 - tx) + elevDRenB[r1 + xj] * tx) * ty;
                        lv = LR ? 0 : (LV[r0 + xi] * (1 - tx) + LV[r0 + xj] * tx) * (1 - ty) + (LV[r1 + xi] * (1 - tx) + LV[r1 + xj] * tx) * ty;
                    }
                    if (PRen.surveyedRelief && !edit && s < 1.5) {
                        const blend = Math.min(1, 1.5 - s);
                        e += (PRen.surveyedRelief(gx, gy) - e) * blend;
                    }
                    if (canSkipShore && lastCol !== xi) {
                        lastCol = xi;
                        inland = farInland(xi, yi);
                    }
                    const atShore = fastCoast && (Math.abs(fastCoast[r0 + xi]) < 1 || Math.abs(fastCoast[r0 + xj]) < 1
                      || Math.abs(fastCoast[r1 + xi]) < 1 || Math.abs(fastCoast[r1 + xj]) < 1);
                    let cv = inland || proxZone > 0 ? 100 : proxZone < 0 ? -100 : surveyedRen || octs || atShore ? G.Noise.coastSurface(marine, WRen, HRen, gx, gy, true) : e; // 海陆判断
                    const o = py * w + px;
                    // 平面专题远离海湖时无需再定位湖岸、校正岸坡；仍保留原有的连续湖面场。
                    if (lakeGrid && !atShore && lakeGrid[r0 + xi] > 4 && lakeGrid[r0 + xj] > 4
                        && lakeGrid[r1 + xi] > 4 && lakeGrid[r1 + xj] > 4) {
                        cs[o] = er[o] = e;
                        const lkv = lakePlane(LR, xi, xj, r0, r1, tx, ty);
                        lb[o] = Math.max(0, Math.min(1, 0.5 - lkv / 200));
                        continue;
                    }
                    // 校准高度图的海拔零线直接给出水岸；有水文湖面的世界使用相对湖面。
                    const physicalLake = physicalLakes && (physicalLakes[o] = inputLakeAt(inputLakeField, gx, gy) ? 1 : 0);
                    let lkv = 100, Lp = 0, nearLk = false, lkw = 0, signedShore = false;
                    if (PRen.surveyedLake && !edit) {
                        lkv = -PRen.surveyedLake(gx, gy);
                        if (lkv < 0) cv = Math.max(.5, cv);
                    } else if (LR && !physicalLake) {
                        const q = lakeAt(LR, gx, gy, octs > 0 || !!fastCoast, waterRen?.lakeNear, waterRen?.lakeLv, edit || authoredLakes ? elevRenB : null, waterRen?.lake, drawnShore, outlineRen);
                        lkv = q[0];
                        Lp = q[1];
                        nearLk = q[2] === 1;
                        lkw = q[3];
                        signedShore = q[4] === 1;
                        // 湖面优先：低平湖底（与海同生的湖底只高出海面一两米）在近海处会被海岸地表判成“海”，湖里冒出一块块浅色海水
                        if (nearLk && lkv <= 0 && cv <= 0 && (q[4] || !oceanCell(gx, gy, elevRenB, waterRen?.lake)))
                            cv = 0.5;
                    }
                    if (!minLake && !edit && !waterRen && !physicalLake && lakePorts.size && aux.lakes !== false)
                        lkv = portBank(gx,gy,lkv);
                    cs[py * w + px] = cv;
                    if (octs && !inland) {
                        if (proxZone < 0 && cv <= 0)
                            e = e > -0.5 ? -0.5 : e;
                        else if (proxDeepInland && cv > 0)
                            e = e > 1 ? e : 1;
                        else
                            e = G.Noise.coastElev(e, cv, marine, WRen, HRen, gx, gy); // 近岸高程收口：海岸线处归零、向内沿岸坡平滑回升（不再按海陆硬裁）
                    }
                    else if (cv > 0 && e <= 0)
                        e = 0.5;
                    else if (cv <= 0 && e > 0)
                        e = -0.5;
                    // 湖岸收口：与海岸同法——湖岸处恰为湖面高度、向外沿岸坡平滑回升，色带与等高线绕湖而行
                    // 湖岸 2 格内地表不低于湖面 + 0.5 m，2–4 格连续放开；低于湖面的陆地（出湖河谷）不抬升
                    const aboveL = nearLk && cv > 0 && e > Lp - 0.5, lkFloor = Lp + 0.5 - (1 - lkw) * 60, aw = nearLk && cv > 0 ? lakeLiftW(e, Lp) : 0;
                    if (signedShore && cv > 0)
                        e = G.Noise.drawnBankHeight(e, Lp, lkv / 100);
                    else {
                        if (aboveL && octs)
                            e = Lp + G.Noise.coastLimit(e - Lp, lkv, LR, WRen, HRen, gx, gy);
                        if (aw > 0 && lkv > 0 && e < lkFloor)
                            e += (lkFloor - e) * aw;
                    }
                    if (octs && cv > 0 && !physicalLake && !edit && aux.elev !== false && !(nearLk && lkv <= 0)) {
                        const floor = nearLk ? Math.max(0, lkFloor) * lkw * aw : 0;
                        e = uplandHeight(gx, gy, s * cellKmRen, e, floor, aux.detail || 1);
                    }
                    if (octs && cv > 0 && aux.elev !== false) {
                        const amp = (e > 0 ? 16 + Math.min(200, e * 0.04) : Math.min(60, 16 + (-e) * 0.02)) * (e > 0 ? (aux.detail || 1) : 1);
                        const d = wrappedReliefNoise(gx, gy, octs, amp, s * cellKmRen);
                        // 细节只改变起伏，不改变海陆：近岸按 |高程| 收敛，海岸线与河口始终落在同一连续地表上
                        if (LR) { // 新规则：陆上低地细节按比例起伏（不越过海面 / 湖面），湖边以湖面为基准，两者按离湖远近连续过渡
                            if (cv > 0 && e > 0) {
                                const E0 = amp * 2.2, e1 = lowDetail(e, d, E0);
                                const lw = lkw * aw; // 湖边细节以湖面为基准的比例：随托底权重连续过渡
                                e = lw > 0 ? e1 + (Lp + lowDetail(e - Lp, d, E0) - e1) * lw : e1;
                            }
                            else
                                e += d * Math.min(1, Math.abs(e) / (amp * 2.2));
                            if (cv > 0 ? e < 0.5 : e > -0.5)
                                e = cv > 0 ? 0.5 : -0.5;
                            if (aw > 0 && lkv > 0 && e < lkFloor)
                                e += (lkFloor - e) * aw * lkw;
                        }
                        else {
                            const nearL = aux.lakes !== false ? Math.min(1, Math.max(0, lv) * 3) : 0; // 湖边不加细节起伏：否则岸上会起伏出比湖面还低的小洼圈
                            e += d * Math.min(1, Math.abs(e) / (amp * 2.2)) * (1 - nearL);
                            if (cv > 0 ? e < 0.5 : e > -0.5)
                                e = cv > 0 ? 0.5 : -0.5;
                        }
                    }
                    if (octs && valleys && cs[o] > 0 && !edit && !physicalLake && !(nearLk && lkv <= 0) && valleys.near(gx, gy)) {
                        e = valleys.apply(gx, gy, e);
                    }
                    er[o] = e;
                    lb[o] = PRen.surveyedLake && !edit ? Math.max(0,Math.min(1,.5-lkv/200)) : physicalLake ? 0 : LR ? Math.max(0, Math.min(1, 0.5 - lkv / 200)) : lv > 0.02 ? lv : 0;
                }
            }
            if (firstFrame && !terrainBand) {
                const bytes = er.byteLength + cs.byteLength + lb.byteLength + (physicalLakes?.byteLength || 0);
                if (firstFrameTerrain.bytes + bytes <= req.terrainBudget) {
                    firstFrameTerrain.bands.set(bandKey, { er, cs, lb, physicalLakes, bytes });
                    firstFrameTerrain.bytes += bytes;
                }
            } else if (cacheableTile && !terrainBand) {
                const bytes = er.byteLength + cs.byteLength + lb.byteLength + (physicalLakes?.byteLength || 0);
                putSurfaceTile(tileKey, { er, cs, lb, physicalLakes, bytes });
            }
            // 导出：直接交出同一张连续地表（缩放细节、海岸与湖岸收口都已算入）的高程与湖面，不设色
            // 海底取地图海色所用的同一张平滑水深（陆架渐变、外海去斑驳），不沿网格走出台阶
            if (req.field === 'height') {
                const height = new Float32Array(req.w * req.h), lake = new Uint8Array(req.w * req.h);
                for (let y = 0; y < req.h; y++) {
                    const gy = gyA[y + pad], rp = rowP(gy, WRen, HRen);
                    for (let x = 0; x < req.w; x++) {
                        const o = (y + pad) * w + x + pad, k = y * req.w + x, land = cs[o] > 0, inland = !!physicalLakes?.[o];
                        let e = er[o];
                        if (!land && !inland && aux.depth !== false) {
                            const gx = (((x0 + (x + pad + 0.5) * s) % WRen) + WRen) % WRen;
                            e = Math.min(-1, bilinR(depthSoftRenB, gx, rp, WRen));
                            if (ST.seaSmooth && e < -700) {
                                const o2 = Math.min(-1, bilinR(currentOpenDepth(), gx, rp, WRen)), t = Math.min(1, (-700 - e) / 1300);
                                e += (o2 - e) * t * 0.85;
                            }
                        }
                        height[k] = e;
                        lake[k] = aux.lakes !== false && (inland ? !land : land && lb[o] > 0.5) ? 1 : 0;
                    }
                }
                // @ts-ignore 段内 return 在拼装后回到函数内，单独成段时是顶层 return
                return { height, lake };
            }
            const outRen = new Uint8ClampedArray(w * hRen * 4), surfaceRen = req.surfaceMask ? new Uint8ClampedArray(w * hRen * 4) : null;
            const lx = -0.5, ly = -0.5, lz = 0.7071, lx2 = 0.34, ly2 = -0.68, lz2 = 0.6495, Z = 12 * Math.pow(Math.min(1, Math.max(0.04, s)), 0.6) * (aux.relief || 1);
            const smoothSnow = naturalRelief && !edit;
            const snowLineField: Float32Array | undefined = ClRen.snowLine;
            const pannField: Float32Array | undefined = ClRen.Pann;
            // 只从最终显示高程取光照。外扩 2R+1 覆盖宽滤波及差分，也覆盖窄滤波和谷壁采样。
            const nearRadius = Math.max(1, Math.floor(lightRadius / 4));
            const broadLight = lightRadius ? terrainLightField(er, w, hRen, lightRadius) : null;
            const nearLight = lightRadius ? terrainLightField(er, w, hRen, nearRadius) : null;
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
            for (let py = 0; py < hRen; py++) {
                const gy = gyA[py], inMap = gy >= 0 && gy < HRen;
                if (colorsRen && inMap) colorsRen.setRow(gy);
                const latR = (90 - gy / HRen * 180) * Math.PI / 180, cl = Math.max(0.05, Math.cos(latR)), sinLat = Math.sin(latR);
                const pxKmX = s * cellKmRen * cl, pxKmY = s * cellKmRen;
                const cellM = Math.max(10, Math.sqrt(pxKmX * pxKmY) * 1000);
                const tide = magic ? magicTide(magic, gy / HRen, season) : 1;
                const Ys = Math.floor(gy / s), rpW = rowP(gy, WRen, HRen), rpC = rowP(gy, cWRen, cHRen), rpV = rowP(gy, vW, vH);
                for (let px = 0; px < w; px++) {
                    const o = py * w + px, oo = o * 4;
                    if (!inMap) {
                        outRen[oo] = BG[0];
                        outRen[oo + 1] = BG[1];
                        outRen[oo + 2] = BG[2];
                        outRen[oo + 3] = 255;
                        continue;
                    }
                    const gxr = x0 + (px + 0.5) * s;
                    const gx = wind ? wind.worldX[px] : ((gxr % WRen) + WRen) % WRen;
                    const e = er[o], land = cs[o] > 0;
                    const isLake = aux.lakes !== false && (physicalLakes?.[o] ? !land : land && lb[o] > 0.5);
                    const temp = seasonal && !isLake && (topic === 'stemp' || aux.snow)
                        ? seasonalTemperature(KRen.T0[season], gx, WRen, rpC, cWRen, elevRenB, seasonLake, seasonLakeSurface, (gy | 0) * WRen + (gx | 0), rpW) : 0;
                    if (surfaceRen && land && !isLake) {
                        surfaceRen[oo] = surfaceRen[oo + 1] = surfaceRen[oo + 2] = 255;
                        surfaceRen[oo + 3] = 255;
                    }
                    // 轻微扰动采样位置，使分类过渡更有机
                    let jx = gx, jy = gy;
                    if (catTopic && jit) {
                        jx = gx + j2(gx * 0.21, gy * 0.21) * jit * (WRen / vW);
                        jy = gy + j2(gy * 0.21 + 50, gx * 0.21) * jit * (HRen / vH);
                    }
                    let r: number, g: number, b: number, whirlpool=false;
                    if (land && !isLake) {
                        if (polT) {
                            const c = crispRen(polT, gx, gy);
                            r = c[0];
                            g = c[1];
                            b = c[2];
                        }
                        else if (compo) {
                            const c = bl3(bioT, gx + j2(gx * 0.21, gy * 0.21) * 0.7, gy + j2(gy * 0.21 + 50, gx * 0.21) * 0.7);
                            const vv = Math.min(1, bilinR(ClRen.veg, gx, rpW, WRen) / 255 * 1.25), k = 0.62 + 0.38 * vv; // 植被越密，水彩越浓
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
                                v = bilinR(ClRen.veg, gx, rpW, WRen) / 255;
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
                        let dzdx = 0, dzdy = 0, slopeDeg = 0, warmAspect = 0, curv = 0, nx = 0, ny = 0;
                        if (aux.elev !== false || aux.snow) {
                            const el = Math.max(0, px > 0 ? er[o - 1] : e);
                            const erR = Math.max(0, px < w - 1 ? er[o + 1] : e);
                            const eu = Math.max(0, py > 0 ? er[o - w] : e);
                            const ed = Math.max(0, py < hRen - 1 ? er[o + w] : e);
                            const e0 = Math.max(0, e);
                            const dxM = (px > 0 && px < w - 1 ? 2000 : 1000) * pxKmX;
                            const dyM = (py > 0 && py < hRen - 1 ? 2000 : 1000) * pxKmY;
                            dzdx = (erR - el) / dxM;
                            dzdy = (ed - eu) / dyM;
                            const gradSq = dzdx * dzdx + dzdy * dzdy;
                            const gradMag = Math.sqrt(gradSq);
                            slopeDeg = Math.atan(gradMag) * 57.2957795;
                            // 表面法向水平分量：北半球朝南坡（eu > ed, dzdy < 0）ny > 0 受阳更暖、抬高雪线；南半球相反
                            const invNorm = 1 / Math.sqrt(gradSq + 1);
                            nx = -dzdx * invNorm;
                            ny = -dzdy * invNorm;
                            warmAspect = ny * sinLat;
                            const curvM = e0 - 0.25 * (el + erR + eu + ed);
                            curv = Math.max(-1, Math.min(1, curvM / Math.max(35, cellM * 0.14)));
                        }
                        // 对向的两侧高差相加，匀坡相消。四个方向分别取正凹度，避免斜谷被脊线抵消。
                        let faceX = dzdx, faceY = dzdy, cavity = 0, ridge = 0, blend = 0;
                        if (nearLight && broadLight && !polT && px >= reach && px < w-reach && py >= reach && py < hRen-reach) {
                            blend = lightBlend * reliefFade(e / 160);
                            const ax = (nearLight[o+1] - nearLight[o-1]) / (2000 * pxKmX);
                            const ay = (nearLight[o+w] - nearLight[o-w]) / (2000 * pxKmY);
                            const bx = (broadLight[o+1] - broadLight[o-1]) / (2000 * pxKmX);
                            const by = (broadLight[o+w] - broadLight[o-w]) / (2000 * pxKmY);
                            faceX += blend * (broadWeight * (bx - dzdx) + 0.28 * (ax - dzdx));
                            faceY += blend * (broadWeight * (by - dzdy) + 0.28 * (ay - dzdy));
                            const z = nearLight[o], v = reach * w, d = reach * pxKmY * 1000;
                            const across = Math.max(0, nearLight[o-reach] + nearLight[o+reach] - 2*z) / cl;
                            const along = Math.max(0, nearLight[o-v] + nearLight[o+v] - 2*z);
                            const diagonal = (Math.max(0, nearLight[o-v-reach] + nearLight[o+v+reach] - 2*z) +
                                Math.max(0, nearLight[o-v+reach] + nearLight[o+v-reach] - 2*z)) / Math.sqrt(1 + cl*cl);
                            cavity = Math.tanh((across + along + diagonal) / (0.52 * d));
                            ridge = Math.tanh((z - broadLight[o]) / Math.max(6, lightKm * lightRadius * 38));
                            curv += blend * (ridge - curv);
                            warmAspect += blend * (-faceY * sinLat / Math.sqrt(1 + faceX*faceX + faceY*faceY) - warmAspect);
                        }
                        // L1 气流与沉积调制（若已初始化地貌控制场）
                        let windSnowShift = 0, plainCalm = 1;
                        const gp08 = ensureGeomorph();
                        if (gp08) {
                            const mod = G.GeomorphFields as GeomorphFieldsApi;
                            mod.sampleFields(gp08, gx, gy, geoSampleRen);
                            const windFace = nx * (-geoSampleRen.wetWindX) + ny * (-geoSampleRen.wetWindY);
                            windSnowShift = -(windFace * 220 + geoSampleRen.orographicWet * 240);
                            plainCalm = 1 - 0.85 * geoSampleRen.aggradation;
                        }
                        // 微地形积雪：在光照前混入反照率，使积雪与裸岩共用同一套山体阴影
                        let snowMix = 0;
                        if (aux.snow) {
                            let amt: number;
                            if (seasonal) {
                                const winter = smoothSnow
                                    ? reliefFade(G.Noise.bspline(ClRen.snow, WRen, HRen, gx, gy) - 1)
                                    : Number(bilinR(ClRen.snow, gx, rpW, WRen) >= 1.5);
                                amt = Math.max(0.86 * winter, 0.34 * Math.min(1, Math.max(0, (-1 - temp) / 4)));
                            }
                            else {
                                amt = smoothSnow ? G.Noise.bspline(snowField, WRen, HRen, gx, gy) : bilinR(snowField, gx, rpW, WRen);
                            }
                            if (snowLineField) {
                                const sl = smoothSnow ? G.Noise.bspline(snowLineField, WRen, HRen, gx, gy) : bilinR(snowLineField, gx, rpW, WRen);
                                if (Number.isFinite(sl)) {
                                    const effSL = sl + warmAspect * 750 + curv * 180 + windSnowShift;
                                    const relH = Math.max(0, e) - effSL;
                                    const cap = reliefFade((relH + 220) / 520);
                                    const persistent = amt * (0.12 + 0.88 * cap) * reliefFade((relH + 520) / 240);
                                    const localCap = 0.86 * reliefFade(relH / 320);
                                    const rain = localCap && pannField ? bilinR(pannField, gx, rpW, WRen) : 240;
                                    const legacy = amt > 0.34 ? persistent
                                        : amt > 0.02 || rain > 120 ? Math.max(amt, localCap) : amt;
                                    if (smoothSnow || blend) {
                                        // 雪线两侧连续过渡，避免粗格雪量刚好越过分类阈值时切出直边。
                                        const supply = Math.max(reliefFade(amt / 0.12), reliefFade((rain - 60) / 180));
                                        const permanent = reliefFade((amt - 0.16) / 0.42);
                                        const cover = Math.max(localCap * supply, amt + permanent * (persistent - amt));
                                        amt = smoothSnow ? cover : legacy + blend * (cover - legacy);
                                    } else amt = legacy;
                                }
                            }
                            if (amt > 0.01) {
                                // 风吹重分布（凸脊略吹散、凹谷略积聚）与陡坡滑落（悬崖裸露深色岩石）
                                amt *= Math.max(0.75, Math.min(1.18, 1 - curv * 0.16));
                                amt *= snowSlopeRetention(slopeDeg);
                            }
                            if (amt > 0.01) {
                                const glacial = realms && realms.surface.zone[(gy | 0) * WRen + (gx | 0)] === 3;
                                snowMix = Math.min(0.92, amt) * (glacial ? 1 - 0.82 * bilinR(realms.surface.strength, gx, rpW, WRen) / 255 : 1);
                                const sr = compo ? 246 : 248, sg = compo ? 245 : 250, sb = compo ? 240 : 252;
                                r += (sr - r) * snowMix;
                                g += (sg - g) * snowMix;
                                b += (sb - b) * snowMix;
                            }
                        }
                        // 统一多向晕渲 + 曲率环境光遮蔽 + 积雪冷暖光影（作用于裸岩与积雪）
                        if (aux.elev !== false) {
                            // 只增强低山明暗，沉积平原通过 plainCalm 保持平缓反差。
                            const boost = octs && !faithful && !surveyedRen && !edit && topic === 'terrain'
                                ? reliefFade(1 - pxKmY / 3) * (1 - reliefFade((e - 2000) / 2700)) * 1.2 * plainCalm : 0;
                            const mountainBoost = topic === 'terrain' && octs && !edit && pxKmY < 3 && ensureMeso()
                                ? 1.5 * reliefFade(1-pxKmY/3) * reliefFade((e-1200)/2000) : 0;
                            const vertical = Z + (boost+mountainBoost) * (aux.relief || 1);
                            // 低坡度保留大坡面方向，陡坡限制垂直夸张，避免背光面整片触底。
                            const slope = Math.sqrt(faceX*faceX + faceY*faceY);
                            const strength = 0.32 + 0.68 * Math.max(plainCalm, reliefFade((e-500)/1800));
                            const gain = vertical + blend * ((aux.relief || 1) * strength * (8 + 14 * closeLight) / (1 + (8 + 10 * closeLight) * slope) - vertical);
                            const sx = faceX * gain, sy = faceY * gain;
                            let reliefShade = blend * strength * (0.52 + 0.48 * closeLight) * (0.14 * ridge - 0.30 * cavity);
                            // 裸岩只增强已有高程中的短波残差，深土、植被、积雪、沉积区共同抑制。
                            if (soilDepth && nearLight && blend && slope > 0.035 && snowMix < 0.9) {
                                const thin = 1 - reliefFade(bilinR(soilDepth, gx, rpW, WRen) / 65);
                                const cover = ClRen.veg ? bilinR(ClRen.veg, gx, rpW, WRen) / 255 : 0;
                                const bare = thin * (1-cover) * (1-snowMix) * plainCalm * reliefFade((slope-0.035)/0.15);
                                reliefShade += blend * fineBlend * bare * 0.11 *
                                    Math.tanh((e-nearLight[o]) / Math.max(0.6, cellM * nearRadius * 0.025));
                            }
                            // 近景降低光源仰角并同步缩小法线夸张，避免缓坡尚未过渡到陡坡就越过受光峰值。
                            const nl = Math.sqrt((1 - 0.5 * blend) * (sx * sx + sy * sy) + 1);
                            const sh1 = ((-sx) * lx + (-sy) * ly + lz) / nl / lz;
                            const sh2 = ((-sx) * lx2 + (-sy) * ly2 + lz2) / nl / lz2;
                            const ao = curv < 0 ? 1 + curv * 0.12 : 1 + curv * 0.04;
                            let sh = (sh1 * 0.80 + sh2 * 0.20) * ao + reliefShade;
                            sh = 1 + (sh - 1) * (topic === 'terrain' ? SHK : compo ? 0.78 : 0.4 * SHK / 0.62);
                            if (blend) {
                                const range = sh > 1 ? SHMAX - 1 : 1 - SHMIN;
                                if (range > 0) sh += blend * (1 + range * Math.tanh((sh-1)/range) - sh);
                            }
                            if (sh < SHMIN)
                                sh = SHMIN;
                            if (sh > SHMAX)
                                sh = SHMAX;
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
                                if (snowMix > 0.01) {
                                    const cool = Math.max(0, 1 - sh) * snowMix;
                                    const warm = Math.max(0, sh - 1) * snowMix;
                                    const rockSh = sh < 1 ? sh : 1 + (sh - 1) * (1 - snowMix);
                                    const lit = Math.min(0.06, warm * 0.35);
                                    const baseR = sh < 1 ? r * sh * (1 - 0.16 * cool) : Math.min(255, r * rockSh * (1 + lit * 1.15));
                                    const baseG = sh < 1 ? g * sh * (1 - 0.04 * cool) : Math.min(254, g * rockSh * (1 + lit * 0.95));
                                    const baseB = sh < 1 ? b * sh * (1 + 0.14 * cool) : Math.min(250, b * rockSh * (1 + lit * 0.45));
                                    // 给雪面预留高光余量。按最亮通道压缩，保持三通道比例与受光坡折。
                                    if (blend) {
                                        const exposure = sh * (1 - 0.075 * snowMix);
                                        const red = r * exposure * (1 - 0.14 * cool + 0.08 * warm);
                                        const green = g * exposure * (1 - 0.03 * cool);
                                        const blue = b * exposure * (1 + 0.13 * cool - 0.10 * warm);
                                        const peak = Math.max(red, green, blue);
                                        const scale = peak > 221 ? (221 - 34 * Math.expm1((221 - peak) / 34)) / peak : 1;
                                        r = baseR + blend * (red * scale - baseR);
                                        g = baseG + blend * (green * scale - baseG);
                                        b = baseB + blend * (blue * scale - baseB);
                                    } else {
                                        r = baseR;
                                        g = baseG;
                                        b = baseB;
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
                            const X = Math.floor(gxr / s), Y = Ys;
                            const wv = wetF ? bilinR(wetF, gx, rpW, WRen) : 0, dv = deltaF ? bilinR(deltaF, gx, rpW, WRen) : 0;
                            if (dv > 0.42) {
                                const a = Math.min(1, (dv - 0.42) * 6);
                                r += (222 - r) * 0.3 * a;
                                g += (210 - g) * 0.3 * a;
                                b += (160 - b) * 0.3 * a;
                                if (dash(X, Y, 1)) {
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
                                if (dash(X, Y, 0)) {
                                    const k = 0.55 * a;
                                    r += (68 - r) * k;
                                    g += (125 - g) * k;
                                    b += (140 - b) * k;
                                }
                            }
                        }
                        if (aux.frost) {
                            const fr = bilinR(frostField, gx, rpW, WRen);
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
                            const t = Math.max(0, Math.min(1, bilinR(lakeDF, gx, rpW, WRen))), k = Math.min(255, (t * 255) | 0) * 3;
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
                            const ee = aux.depth !== false ? Math.min(-1, bilinR(currentOpenDepth(), gx, rpW, WRen) * 0.6 + bilinR(depthSoftRenB, gx, rpW, WRen) * 0.4) : -200, k = Math.max(0, Math.min(255, ((ee + 7000) / 7000 * 255) | 0)) * 3;
                            r = COMPO.sea.out[k];
                            g = COMPO.sea.out[k + 1];
                            b = COMPO.sea.out[k + 2];
                            const mt = n2Ren(gx * 0.03 + 5, gy * 0.03 + 11) * 0.7 + n2Ren(gx * 0.12, gy * 0.12) * 0.3, mk = 1 + mt * 0.04;
                            r *= mk;
                            g *= mk;
                            b *= mk;
                        }
                        else if (aux.depth !== false) {
                            let ee = Math.min(-1, bilinR(depthSoftRenB, gx, rpW, WRen));
                            if (ST.seaSmooth && ee < -700) {
                                const o2 = Math.min(-1, bilinR(currentOpenDepth(), gx, rpW, WRen)), t = Math.min(1, (-700 - ee) / 1300);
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
                            const gl = Math.min(1, 2 * bilinR(GLOWF, gx, rpW, WRen));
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
                                amt = smoothSnow ? G.Noise.bspline(snowField, WRen, HRen, gx, gy) : bilinR(snowField, gx, rpW, WRen);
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
                        const dp = bilinR(depthSoftRenB, gx, rpW, WRen), a = crossAt(Math.floor(gxr / s), Ys, dp);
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
            }
