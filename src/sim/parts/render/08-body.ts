declare const surfaceWork: SurfaceWorkRen | undefined;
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
            type RenderStyleDef = {
                land?: typeof RAMPS.land; sea?: typeof RAMPS.sea; lake?: string; lakeDepth?: typeof STYLES.default.lakeDepth; lakeEdge?: string; lakeEdgeA?: number;
                coast?: string; coastA?: number; contour?: string; contourA?: number; glow?: string;
                cross?: string; crossDeep?: string; shade?: number; shMin?: number; shMax?: number;
                bg?: string; post?: string; seaSmooth?: boolean; political?: boolean;
            };
            const ST: RenderStyleDef = analytical ? thematicStyle : (STYLES as Record<string, RenderStyleDef>)[aux.style] || STYLES.default;
            const CROSSD = ST.crossDeep ? hexRen(ST.crossDeep) : null, lakeDF = ST.lakeDepth ? (waterRen?.depth || lakeDFget()) : null, CROSS = ST.cross ? hexRen(ST.cross) : null, LKR = ST.lakeDepth || null, COASTA = ST.coastA || 0.9, LEC = ST.lakeEdge ? hexRen(ST.lakeEdge) : [92, 140, 176], LEA = ST.lakeEdgeA || 0.75, CTA = ST.contourA ?? 1, GLOWC: number[] | null = ST.glow ? hexRen(ST.glow) : null, GLOWF = GLOWC ? glowField() : null, SHMIN = ST.shMin || 0.55, SHMAX = ST.shMax || 1.2, LINEK = Math.max(1, Math.min(6, +aux.lineK || 1)), LANDR = ST.land || RAMPS.land, SEAR = ST.sea || RAMPS.sea, LAKEC = ST.lake ? hexRen(ST.lake) : LAKE, COASTC = ST.coast ? hexRen(ST.coast) : COAST, SHK = ST.shade || 0.62, BG = ST.bg ? hexRen(ST.bg) : [236, 242, 245];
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
            const fullOverview = !edit && !wind && !magic && req.overview && !req.preview && !firstFrame &&
                !req.sharpOverview && req.terrainBudget > 0 && req.h <= 64 && !lightRadius;
            const cacheableTile = !edit && !wind && !firstFrame && !fullOverview && detail && req.w <= 256 && req.h <= 256 && pad <= 37;
            const overviewBudget = fullOverview
                ? Math.min(8 * 1024 * 1024, req.terrainBudget - (firstFrameTerrain?.bytes || 0)) : 0;
            if (firstFrame) {
                const g = firstFrame, key = [g.x0, g.y0, g.s, g.w, g.h, pad, aux.lakes !== false].join('/');
                if (firstFrameTerrain?.key !== key) {
                    if (firstFrameTerrain) for (const band of firstFrameTerrain.bands.values()) dropShade(band);
                    firstFrameTerrain = { key, bands: new Map(), bytes: 0 };
                }
                bandKey = y0 + '/' + hRen;
                terrainBand = firstFrameTerrain.bands.get(bandKey);
            } else if (fullOverview) {
                const grid = [x0, s, w, pad, aux.lakes !== false, detail && aux.elev !== false,
                    detail ? aux.detail || 1 : 1, minLake, !!lakeGrid].join('/');
                if (overviewGrid !== grid || overviewBytes > overviewBudget) {
                    clearOverviewBands();
                    overviewGrid = grid;
                }
                bandKey = y0 + '/' + hRen;
                terrainBand = overviewBands.get(bandKey);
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
            const tileWorkRen = cacheableTile && !terrainBand ? surfaceWork : undefined;
            const partial = tileWorkRen?.partial?.key === tileKey ? tileWorkRen.partial : undefined;
            const er: Float32Array = terrainBand?.er || partial?.data.er || new Float32Array(w * hRen);
            const cs = terrainBand?.cs || partial?.data.cs || new Float32Array(w * hRen), lb = terrainBand?.lb || partial?.data.lb || new Float32Array(w * hRen);
            const physicalLakes = terrainBand ? terrainBand.physicalLakes : partial ? partial.data.physicalLakes : (hasPhysicalLakes ? new Uint8Array(w * hRen) : null);
            const gyA = partial?.gy || new Float32Array(hRen);
            const boundsRen = partial?.bounds || (cacheableTile && !terrainBand && req.nativeBands && pad > 0 &&
                req.w === 256 && req.h === 256 && !authoredLakes && !PRen.surveyedRelief && !PRen.surveyedLake
                ? reuseSurfaceEdges(tileKey, x0, y0, s, pad, { er, cs, lb, physicalLakes })
                : { left: 0, right: w, top: 0, bottom: hRen });
            // 每列只做一次经度环绕。格心与世界坐标分别按原算式取模，保留双精度。
            const rawX = new Float64Array(w), worldX = wind ? wind.worldX : new Float64Array(w);
            const surfaceX = wind ? wind.surfaceX : terrainBand ? null : new Float64Array(w);
            for (let px = 0; px < w; px++) {
                const gx = rawX[px] = x0 + (px + 0.5) * s;
                if (!wind) {
                    worldX[px] = ((gx % WRen) + WRen) % WRen;
                    if (surfaceX) surfaceX[px] = (((gx - 0.5) % WRen) + WRen) % WRen;
                }
            }
            const sampleRows: ((y: number) => (i: number) => number) | null =
                !terrainBand && octsProx && !edit && LR && s <= 0.5
                    ? G.Noise.surfaceRows(elevDRenB, WRen, HRen, rawX) : null;
            const lakeNearRen = waterRen?.lakeNear ?? LNR;
            const canSkipShore = octs && !edit && !authoredLakes && !PRen.surveyedLake && !PRen.surveyedRelief && s < 0.05;
            const LV = lakeVis; // 湖泊场在整趟渲染中不变，提出循环
            // 地表与着色各自按行执行，让引擎在首块内就能分别优化两个热点循环。
            // 保持先完成整块地表再着色，坡度与光照需要相邻行。
            const allowCoastRen =
                tileWorkRen && !partial && naturalRelief && flatMaskRen && sampleRows && lightKm < 12 &&
                aux.elev !== false && req.nativeBands && req.topic === 'terrain';
            let coastTileRen: CoastResultSim | undefined = allowCoastRen
                ? G.Noise.takeCoastTile?.(tileWorkRen, req, pad, marine, elevDRenB, flatMaskRen, WRen, HRen, cellKmRen, world.cfg.seed, HyRen.lake)
                : undefined;
            const detailScale = aux.detail || 1;
            const terrainDetail = octs && aux.elev !== false;
            let resumeColumnRen = boundsRen.left;
            const sampleSurfaceRow = (py: number): void => {
                const gy = y0 + (py + 0.5) * s;
                gyA[py] = gy;
                if (!surfaceX || terrainBand || py < boundsRen.top || py >= boundsRen.bottom) return;
                let lastCol = -1, inland = false;
                let lakeCol = -1, farLake = false;
                const rawRow = sampleRows?.(gy);
                let lastProxCol = -1, proxZone = 0, proxDeepInland = false, noWarp = false;
                const rowInBounds = gy >= 0.001 && gy <= HRen - 0.001;
                const rowCosLat = octsProx ? Math.cos((0.5 - gy / HRen) * Math.PI) : 0;
                const sy = Math.min(HRen - 1.001, Math.max(0, gy - 0.5)), yi = sy | 0, ty = sy - yi, r0 = yi * WRen, r1 = Math.min(HRen - 1, yi + 1) * WRen;
                const canDeepInlandRow = !!octsProx && rowInBounds && yi >= 4 && yi + 5 < HRen && rowCosLat >= 0.7;
                const rTop = canDeepInlandRow ? (yi - 2) * WRen : 0;
                const rBot = canDeepInlandRow ? (yi + 3) * WRen : 0;
                for (let px = resumeColumnRen; px < boundsRen.right; px++) {
                    const gx = rawX[px], sx = surfaceX[px];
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
                        // 饱和的内陆邻域没有海岸扭曲，四角也无平地遮罩时高程坐标不变。
                        noWarp = proxZone > 0 && !!flatMaskRen && !flatMaskRen[r0 + xi] && !flatMaskRen[r0 + xj]
                            && !flatMaskRen[r1 + xi] && !flatMaskRen[r1 + xj];
                    }
                    let e: number, lv: number, rawBase: number | undefined;
                    if (rawRow && (proxZone < 0 || (noWarp && !coastTileRen))) {
                        e = rawRow(px);
                        lv = 0;
                        rawBase = e;
                    } else if (coastTileRen && rawRow && Number.isFinite(coastTileRen.elevation[py * w + px])) {
                        e = coastTileRen.elevation[py * w + px];
                        // The helper already subtracted the raw height from its ridge residual.
                        lv = 0;
                    } else if (octs) {
                        const wq = (faithful || (proxZone < 0 && !edit)) ? null : G.Noise.elevPos(marine, WRen, HRen, gx, gy);
                        const unwarped = !wq || (wq[0] === gx && wq[1] === gy);
                        if (unwarped && rawRow) {
                            e = rawRow(px);
                            lv = 0;
                        } else if (wq) {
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
                        if (unwarped && elevDRenB === elevDRen) rawBase = e;
                        else if (rawRow && ridgeWarp && e > 450) rawBase = rawRow(px);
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
                    let cv = inland || proxZone > 0 ? 100 : proxZone < 0 ? -100 : coastTileRen ? coastTileRen.shore[py * w + px] : surveyedRen || octs || atShore ? G.Noise.coastSurface(marine, WRen, HRen, gx, gy, true) : e; // 海陆判断
                    const o = py * w + px;
                    // 同一格的湖岸邻近性不变，湖面值仍按每个像素的双线性权重计算。
                    if (LR && lakeNearRen && lakeCol !== xi) {
                        lakeCol = xi;
                        farLake = lakeNearRen[r0 + xi] > 4 && lakeNearRen[r0 + xj] > 4
                            && lakeNearRen[r1 + xi] > 4 && lakeNearRen[r1 + xj] > 4;
                    }
                    if (lakeGrid && !atShore && farLake) {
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
                    } else if (LR && !physicalLake && farLake) {
                        lkv = lakePlane(LR, xi, xj, r0, r1, tx, ty);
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
                    if (terrainDetail && cv > 0 && !physicalLake && !edit && !(nearLk && lkv <= 0)) {
                        const floor = nearLk ? Math.max(0, lkFloor) * lkw * aw : 0;
                        // A cold meso sample can suspend before this pixel is complete.
                        if (lightKm < 4.5 && tileWorkRen) resumeColumnRen = px;
                        e = uplandHeight(gx, gy, lightKm, e, floor, detailScale, rawBase, coastTileRen?.ridge[o], coastTileRen?.mountain, o * 3);
                    }
                    if (terrainDetail && cv > 0) {
                        const amp = (e > 0 ? 16 + Math.min(200, e * 0.04) : Math.min(60, 16 + (-e) * 0.02)) * (e > 0 ? detailScale : 1);
                        const d = tileWorkRen
                            ? (tileReliefWeight ? tileReliefWeight * legacyRelief(gx, gy, octs, amp) : 0)
                            : wrappedReliefNoise(gx, gy, octs, amp, lightKm);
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
            };
            // 暂停时保留整块扩边与原始坐标，未完成的地表只归当前任务所有。
            let nextRow = partial?.next || 0;
            const mesoRen = tileWorkRen && octs && lightKm < 4.5 && aux.elev !== false ? ensureMeso() : null;
            // Tile scale and the meso binding stay fixed across resumptions.
            const tileReliefWeight = mesoRen && G.MesoTerrain?.sampleMeso ? reliefFade((lightKm - 1) / 3.5) : 1;
            const mesoStepsRen = G.MesoTerrain as {
                sampleSlice?(cache: object, owner: object, deadline: number, sample: () => void): boolean;
                prepareStreams?(cache: object, x: number, y: number, s: number, w: number, h: number): void;
            } | undefined;
            const adaptiveRen = !!(mesoRen && tileWorkRen && req.nativeBands && req.topic === 'terrain');
            if (adaptiveRen && terrainTiming.scale !== s) {
                terrainTiming.scale = s;
                terrainTiming.rowMs = 0.25;
                terrainTiming.shadeMs = 28;
            }
            let checkRowsRen = 8, checkedAtRen = 0, checkedRowRen = 0;
            let deadlineRen = Infinity;
            const sampleRowsRen = (): void => {
                while (nextRow < hRen) {
                    sampleSurfaceRow(nextRow);
                    resumeColumnRen = boundsRen.left;
                    nextRow++;
                    if (tileWorkRen && nextRow - checkedRowRen >= checkRowsRen) {
                        const now = performance.now();
                        if (adaptiveRen) {
                            const cost = (now - checkedAtRen) / (nextRow - checkedRowRen);
                            terrainTiming.rowMs += (Math.min(2, cost) - terrainTiming.rowMs) * 0.25;
                            checkRowsRen = terrainTiming.rowMs > 0.6 ? 4 : terrainTiming.rowMs < 0.2 ? 16 : 8;
                        }
                        checkedRowRen = nextRow;
                        checkedAtRen = now;
                        if (now >= deadlineRen) return;
                    }
                }
                // River drawing can touch a block outside the land samples. Prepare it
                // before shading so a yield never replays the colour pass.
                if (mesoRen && lightKm < 0.7 && aux.rivers && !ST.political && !aux.gray)
                    mesoStepsRen?.prepareStreams?.(mesoRen, x0, y0, s, w, hRen);
            };
            const advanceSurfaceRen = (): boolean => {
                const start = nextRow;
                // A cold first block can spend several slices waiting for erosion.
                if (allowCoastRen && !coastTileRen) coastTileRen = G.Noise.pollCoastTile?.(req);
                if (tileWorkRen) {
                    // The worker supplies a 20 ms base deadline. Limit expensive batches
                    // and spend a little more of the frame on cheap rows to avoid a yield.
                    checkedAtRen = performance.now();
                    checkedRowRen = start;
                    const extra = adaptiveRen ? Math.max(11, Math.min(22, 25 - 23 * terrainTiming.rowMs)) : mesoRen ? 16 : 0;
                    deadlineRen = tileWorkRen.deadline + extra;
                }
                if (mesoRen && tileWorkRen && mesoStepsRen?.sampleSlice) {
                    if (!mesoStepsRen.sampleSlice(mesoRen, tileWorkRen, deadlineRen, sampleRowsRen)) return false;
                } else sampleRowsRen();
                if (!tileWorkRen || start === hRen) return true;
                if (nextRow < hRen) return false;
                const shadeDeadline = adaptiveRen
                    ? Math.min(deadlineRen, tileWorkRen.deadline + 27 - Math.min(42, terrainTiming.shadeMs))
                    : deadlineRen - (mesoRen ? 22 : 0);
                return performance.now() < shadeDeadline;
            };
            const paused = !partial && !advanceSurfaceRen();
            if (tileWorkRen) tileWorkRen.partial = paused ? {
                key: tileKey, get next() { return nextRow; }, gy: gyA, bounds: boundsRen,
                data: { er, cs, lb, physicalLakes }, request: req, resume: advanceSurfaceRen
            } : undefined;
            if (firstFrame && !terrainBand && firstFrameTerrain) {
                const bytes = er.byteLength + cs.byteLength + lb.byteLength + (physicalLakes?.byteLength || 0);
                if (firstFrameTerrain.bytes + bytes <= req.terrainBudget) {
                    if (firstFrameTerrain.bytes + bytes + overviewBytes > req.terrainBudget) clearOverviewBands();
                    firstFrameTerrain.bands.set(bandKey, { er, cs, lb, physicalLakes, bytes });
                    firstFrameTerrain.bytes += bytes;
                }
            } else if (fullOverview && !terrainBand) {
                const bytes = er.byteLength + cs.byteLength + lb.byteLength + (physicalLakes?.byteLength || 0);
                if (overviewBytes + bytes <= overviewBudget && overviewBands.size < 64) {
                    overviewBands.set(bandKey, { er, cs, lb, physicalLakes, bytes });
                    overviewBytes += bytes;
                }
            } else if (cacheableTile && !terrainBand && !paused) {
                const bytes = er.byteLength + cs.byteLength + lb.byteLength + (physicalLakes?.byteLength || 0);
                putSurfaceTile(tileKey, { er, cs, lb, physicalLakes, bytes });
            }
            // 导出：直接交出同一张连续地表（缩放细节、海岸与湖岸收口都已算入）的高程与湖面，不设色
            // 海底取地图海色所用的同一张平滑水深（陆架渐变、外海去斑驳），不沿网格走出台阶
            function heightFieldRen(): { height: Float32Array; lake: Uint8Array } {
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
                return { height, lake };
            }
            if (paused || req.field === 'height') {
                // @ts-ignore 段内 return 在拼装后回到函数内，单独成段时是顶层 return
                return paused ? null : heightFieldRen();
            }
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
            const gp08 = snowWind || calmLight ? ensureGeomorph() : null;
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
                        let faceX = dzdx, faceY = dzdy, cavity = 0, ridge = 0, blend = 0;
                        if (lightRow && nearLight && broadLight && px >= reach && px < w-reach) {
                            blend = lightBlend * reliefFade(e / 160);
                            const ax = (nearLight[o+1] - nearLight[o-1]) / fullDx;
                            const ay = (nearLight[o+w] - nearLight[o-w]) / fullDy;
                            const bx = (broadLight[o+1] - broadLight[o-1]) / fullDx;
                            const by = (broadLight[o+w] - broadLight[o-w]) / fullDy;
                            faceX += blend * (broadWeight * (bx - dzdx) + 0.28 * (ax - dzdx));
                            faceY += blend * (broadWeight * (by - dzdy) + 0.28 * (ay - dzdy));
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
