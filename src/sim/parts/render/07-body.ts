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
            // 小湖抽稀和港口修岸只影响制图。高程导出与球体使用完整湖岸，
            // nativeBands 读取的是屏幕瓦片本身的高程，仍须与相邻瓦片共享显示规则。
            const heightExport = req.field === 'height' && !req.nativeBands;
            const zr0 = WRen / (s * 1400), minLake = heightExport ? 0 : zr0 < 2.5 ? 40 : zr0 < 7 ? 8 : 0;
            // 对照工具需要水位；常规高程导出仍按原规则保留湖底。
            const surveySurface = heightExport && req.surveySurface === true;
            const drawPorts = (!heightExport || surveySurface) && !minLake && !edit && !waterRen && lakePorts.size > 0 && aux.lakes !== false;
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
                const g = firstFrame, key = [g.x0, g.y0, g.s, g.w, g.h, pad, aux.lakes !== false, minLake, drawPorts].join('/');
                if (firstFrameTerrain?.key !== key) {
                    if (firstFrameTerrain) for (const band of firstFrameTerrain.bands.values()) dropShade(band);
                    firstFrameTerrain = { key, bands: new Map(), bytes: 0 };
                }
                bandKey = y0 + '/' + hRen;
                terrainBand = firstFrameTerrain.bands.get(bandKey);
            } else if (fullOverview) {
                const grid = [x0, s, w, pad, aux.lakes !== false, detail && aux.elev !== false,
                    detail ? aux.detail || 1 : 1, minLake, drawPorts, !!lakeGrid].join('/');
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
                    minLake, drawPorts,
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
                    if (drawPorts && !physicalLake)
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
                        lake[k] = aux.lakes !== false && (inland ? !land : land && lb[o] > 0.5) ? 1 : 0;
                        if (surveySurface && lake[k] && LR && !inland && !PRen.surveyedLake && !PRen.surveyedRelief && !faithful) {
                            const gx = ((x0 + (x + pad + 0.5) * s) % WRen + WRen) % WRen;
                            e = lakeAt(LR, gx, gy, true)[1];
                        }
                        height[k] = e;
                    }
                }
                return { height, lake };
            }
