        // Brush previews call the same renderer as published map tiles. The worker
        // reuses immutable climate fields and two scratch elevation rasters; no
        // brush operation or exception can mutate the displayed world's terrain.
        const baseDepth = depthSoftRen;
        let scratch: any;
        interface RenderBrushPatch {
            x: number; y: number; w: number; h: number;
            values: ArrayLike<number>;
        }
        interface BrushViewRen {
            x0: number; y0: number; w: number; h: number; s: number;
            topic: string; pad?: number; preview?: boolean;
            aux?: { style?: keyof typeof STYLES; depth?: boolean; coast?: boolean; dpr?: number; lakes?: boolean };
        }
        interface BrushWaterRen {
            lake: Uint8Array; surface: Float32Array; rel: Float32Array; lakeNear: Uint8Array;
            lakeLv: Float32Array; depth: Float32Array; outlineLakes?: Uint8Array | null;
        }
        function renderTerrainPatch(req: BrushViewRen, patch: RenderBrushPatch, projection: BrushWaterRen | null) {
            return G.Noise.withCoastContext(coastCtx, () => renderTerrainPatchBody(req, patch, projection));
        }
        function renderTerrainPatchBody(req: BrushViewRen, patch: RenderBrushPatch, projection: BrushWaterRen | null) {
            G.Noise.setCoastVersion(coastV);
            const { x, y, w, h, values } = patch;
            if (!scratch) {
                scratch = { physical: elevRen.slice(), marine: liftedBeds ? marineElev.slice() : null, display: elevDRen.slice(), sea: depthSoftRen.slice(), buffers: Object.create(null) };
                if (faithful) {
                    for (const field of [scratch.physical, scratch.display, scratch.marine])
                        if (field) G.Noise.bindTerrain(field, PRen.terrainImport);
                    if (surveyedRen && scratch.marine)
                        G.Noise.bindSurveyedShore(scratch.marine, PRen.surveyedShore);
                }
            }
            if (projection && !scratch.marine) {
                scratch.marine = marineElev.slice();
                if (faithful) {
                    G.Noise.bindTerrain(scratch.marine, PRen.terrainImport);
                    if (surveyedRen) G.Noise.bindSurveyedShore(scratch.marine, PRen.surveyedShore);
                }
            }
            const modified = new Uint8Array(w * h);
            const water: {
                [field: string]: Uint8Array | Int32Array | Float32Array;
                lake?: Uint8Array; lakeRel?: Float32Array; lakeSize?: Int32Array; lakeView?: Float32Array;
                rel?: Float32Array; view?: Float32Array; depth?: Float32Array;
            } = scratch.water = projection?.outlineLakes ? { outlineLakes: projection.outlineLakes } : {}, restored: [{ [index: number]: number }, ArrayLike<number>][] = [];
            let hasWater = false, changed = false;
            function project(name: string, field: Uint8Array | Int32Array | Float32Array | null | undefined, k: number, value: number) {
                if (!field || field[k] === value)
                    return;
                if (!water[name]) {
                    water[name] = scratch.buffers[name] || (scratch.buffers[name] = field.slice());
                    restored.push([water[name], field]);
                }
                water[name][k] = value;
            }
            function visit(fn: (k: number, i: number) => void) {
                for (let j = 0; j < h; j++)
                    for (let i = 0; i < w; i++)
                        fn((y + j) * WRen + ((x + i) % WRen + WRen) % WRen, j * w + i);
            }
            try {
                visit((k: number, i: number) => {
                    const z = values[i], before = elevRen[k];
                    const projectedWet = projection && !!projection.lake[k];
                    const shifted = projection && (projectedWet !== !!HyRen.lake[k] || projectedWet && projection.surface[k] !== elevDRen[k]);
                    if (z === before && !shifted)
                        return;
                    changed = true;
                    modified[i] = 1;
                    scratch.physical[k] = z;
                    const wet = !!HyRen.lake[k], surface = HyRen.lakeLv?.[k] ?? elevDRen[k];
                    const keepLake = projection ? projectedWet : wet && (z <= 0 || G.TerrainImport.retainsLake(before, z, wet, surface));
                    scratch.display[k] = projectedWet ? projection.surface[k] : wet && !keepLake ? z : G.TerrainImport.editedDisplay(before, z, elevDRen[k], wet, keepLake);
                    if (scratch.marine)
                        scratch.marine[k] = z <= 0 && keepLake ? Math.max(.5, projection ? projection.surface[k] : surface) : z;
                    if (!projection && keepLake !== wet) {
                        project('lake', HyRen.lake, k, +keepLake);
                        project('lakeView', LAKE_VIEW, k, 0);
                        project('lakeRel', LREL, k, 300);
                        project('lakeNear', LNR, k, 255);
                        project('lakeLv', LLV, k, 0);
                        project('lakeSize', HyRen.lakeSize, k, 0);
                    }
                    project('inputLakes', inputLakesRen, k, +(z <= 0 && keepLake));
                    if ((before > 0) !== (z > 0)) {
                        project('wetSoft', HyRen.wetSoft, k, 0);
                        project('deltaSoft', HyRen.deltaSoft, k, 0);
                    }
                    if (z <= 0 || before <= 0)
                        hasWater = true;
                });
                if (!changed)
                    return null;
                if (hasWater) {
                    const at = seaDepthSampler((xx: number, yy: number) => scratch.physical[yy * WRen + xx], WRen, HRen);
                    visit((k: number) => { scratch.sea[k] = at(k % WRen, Math.floor(k / WRen)); });
                }
                const style = STYLES[req.aux?.style || 'default'] || STYLES.default;
                const openWater = hasWater && (('seaSmooth' in style && style.seaSmooth) || req.topic === 'compo') && req.aux?.depth !== false;
                scratch.open = null;
                if (openWater) {
                    scratch.open = scratch.openBuffer || (scratch.openBuffer = new Float32Array(WRen * HRen));
                    refreshOpenDepth(scratch.sea, scratch.open, WRen, HRen, req);
                }
                const compoMargin = req.topic === 'compo' && req.aux?.coast !== false ? Math.ceil(19 * Math.min(3, Math.max(1, req.aux?.dpr || 1))) + 2 : 0;
                const pad = (compoMargin + (req.pad || 0)) * req.s + 4;
                const left = Math.floor(req.x0 - pad), top = Math.max(0, Math.floor(req.y0 - pad));
                const width = Math.min(WRen, Math.ceil(req.x0 + req.w * req.s + pad) - left), height = Math.min(HRen, Math.ceil(req.y0 + req.h * req.s + pad)) - top;
                if ((water.lake || water.lakeRel) && req.aux?.lakes !== false) {
                    const zr = WRen / (req.s * 1400), minLake = zr < 2.5 ? 40 : zr < 7 ? 8 : 0;
                    const lakes = water.lake || HyRen.lake, size = water.lakeSize || HyRen.lakeSize, view = water.lakeView || LAKE_VIEW;
                    water.view = view;
                    if (!LREL && minLake && size) {
                        const field = scratch.buffers.filteredView || (scratch.buffers.filteredView = new Float32Array(WRen * HRen));
                        for (let j = top; j < top + height; j++)
                            for (let i = left; i < left + width; i++) {
                                const k = j * WRen + ((i % WRen) + WRen) % WRen;
                                field[k] = visibleLake(k, minLake, lakes, size, view);
                            }
                        water.view = field;
                    }
                    if (water.lakeRel) {
                        water.rel = water.lakeRel;
                        if (minLake && size) {
                            const key = 'filteredRel' + minLake;
                            const base = lakeRels[minLake] || (lakeRels[minLake] = hideRel(minLake));
                            water.rel = scratch.buffers[key] || (scratch.buffers[key] = base.slice());
                            restored.push([water.rel!, base]);
                            visit((k: number) => { water.rel![k] = lakes[k] && size[k] < minLake ? 300 : water.lakeRel![k]; });
                            G.Hydro.bindLakeGeometry(water.rel);
                        }
                        else
                            G.Hydro.bindLakeGeometry(water.rel);
                    }
                    if ('lakeDepth' in style && style.lakeDepth && water.lake) {
                        water.depth = scratch.buffers.depth || (scratch.buffers.depth = new Float32Array(WRen * HRen));
                        patchLakeDepth(water.depth, lakes, size, left, top, width, height);
                    }
                }
                if (projection) {
                    Object.assign(water, { lake: projection.lake, rel: projection.rel, lakeNear: projection.lakeNear, lakeLv: projection.lakeLv });
                    if ('lakeDepth' in style && style.lakeDepth)
                        water.depth = projection.depth;
                    // 预览的湖岸几何在渲染器私有 coastCtx 下也要登记，否则采样不到 LAKE_WARP 扭曲（工人侧在默认上下文的绑定不适用）。
                    if (projection.rel)
                        G.Hydro.bindLakeGeometry(projection.rel);
                }
                if (!faithful && !req.preview && req.s < .9) {
                    // 写入范围要覆盖 buildCoastDT 分块采样范围（16 格块 + 2.5 边距 + 双线性模板约 20.5 格），
                    // 首次建缓存从基准派生场拷贝而非零填充，避免块边界外出现伪岸线。外扩 24 格写入。
                    const coastPad = 24;
                    G.Noise.prepareCoastPatch(scratch.marine || scratch.physical, WRen, HRen, left - coastPad, top - coastPad, width + coastPad * 2, height + coastPad * 2, scratch.marine ? marineElev : elevRen);
                    if (water.rel)
                        G.Noise.prepareCoastPatch(water.rel, WRen, HRen, left - coastPad, top - coastPad, width + coastPad * 2, height + coastPad * 2, LREL);
                }
                const pixels = render(req, scratch);
                // Leave untouched vectors and labels on the original map. Where the
                // physical sampling stencil changed, the native raster replaces it.
                const prefix = new Uint32Array((w + 1) * (h + 1)), stride = w + 1;
                for (let j = 0; j < h; j++) {
                    let sum = 0;
                    for (let i = 0; i < w; i++) {
                        sum += modified[j * w + i];
                        prefix[(j + 1) * stride + i + 1] = prefix[j * stride + i + 1] + sum;
                    }
                }
                const radius = Math.ceil((openWater || water.lake ? 12 : 3) + req.s);
                for (let j = 0; j < req.h; j++) {
                    const gy = Math.floor(req.y0 + (j + .5) * req.s) - y, top = Math.max(0, gy - radius), bottom = Math.min(h, gy + radius + 1);
                    for (let i = 0; i < req.w; i++) {
                        const gx = Math.floor(req.x0 + (i + .5) * req.s) - x, left = Math.max(0, gx - radius), right = Math.min(w, gx + radius + 1);
                        if (bottom <= top || right <= left || prefix[bottom * stride + right] - prefix[top * stride + right] - prefix[bottom * stride + left] + prefix[top * stride + left] === 0)
                            pixels[(j * req.w + i) * 4 + 3] = 0;
                    }
                }
                return pixels;
            }
            finally {
                visit((k: number) => { scratch.physical[k] = elevRen[k]; if (scratch.marine)
                    scratch.marine[k] = marineElev[k]; scratch.display[k] = elevDRen[k]; if (hasWater)
                    scratch.sea[k] = depthSoftRen[k]; for (const [local, base] of restored)
                    local[k] = base[k]; });
                // 还原 scratch 后清理 coastCtx 中以复用数组为键的局部派生缓存，避免后续远景/preview/撤销命中脏缓存。
                if (G.Noise.clearCoastCache) {
                    G.Noise.clearCoastCache(scratch.physical);
                    if (scratch.marine) G.Noise.clearCoastCache(scratch.marine);
                    if (water.rel) G.Noise.clearCoastCache(water.rel);
                }
            }
        }
        // 与 render 相同的带细节起伏的地表高程（城市图等高线用，保证与晕渲一致）
        // A caller-owned scratch pair keeps city and regional sampling on the
        // same coast context as the terrain tiles, without allocating per pixel.
        interface ShoreSampleRen { sea: number; bank: number }
        function sampleElev(gx: number, gy: number, s: number, detail: number, shore?: ShoreSampleRen): number {
            return G.Noise.withCoastContext(coastCtx, () => sampleElevBody(gx, gy, s, detail, undefined, 0, shore));
        }
        function sampleElevBody(gx: number, gy: number, s: number, detail: number, water?: Uint8Array, index = 0,
            shore?: ShoreSampleRen): number {
            G.Noise.setCoastVersion(coastV);
            const physical = inputLakeAt(inputLakesRen, gx, gy);
            if (PRen.surveyedRelief || faithful) {
                const e = PRen.surveyedRelief ? PRen.surveyedRelief(gx, gy) : G.Noise.terrainSurface(elevDRen, WRen, HRen, gx, gy);
                if (shore || water) {
                    const lake = PRen.surveyedLake ? -PRen.surveyedLake(gx, gy) : lakeAt(LREL, gx, gy, true)[0];
                    if (shore) {
                        shore.sea = physical && e <= 0 ? .5 : e;
                        shore.bank = physical ? (e <= 0 ? Math.min(-.001, e) : 100) : lake;
                    }
                    if (water && (e <= 0 || (!physical && lake < 0))) water[index] = 255;
                }
                return e;
            }
            const cv = G.Noise.coastSurface(marineElev, WRen, HRen, gx, gy, true);
            const q = lakeAt(physical ? null : LREL, gx, gy, true), Lp = q[1], nearLk = q[2] === 1;
            const lkv = LREL && !physical && lakePorts.size ? portBank(gx, gy, q[0]) : q[0];
            const bank = !physical && !LREL && LAKE_VIEW
                ? (0.5 - G.Noise.surfaceRaw(LAKE_VIEW, WRen, HRen, gx, gy)) * 200 : lkv;
            const lake = bank < 0 && (cv > 0 || q[4] || !oceanCell(gx, gy));
            if (shore) {
                shore.sea = lake ? Math.max(.5, cv) : cv;
                shore.bank = bank;
            }
            if (lake && LREL) {
                if (water) water[index] = 255;
                return Lp;
            }
            if (water) {
                if (cv <= 0 || lake) water[index] = 255;
                // The globe requests the upper surface, not bathymetry.
                if (cv <= 0) return 0;
            }
            const wq = G.Noise.elevPos(marineElev, WRen, HRen, gx, gy);
            const raw = wq ? G.Noise.surfaceRaw(elevDRen, WRen, HRen, wq[0], wq[1]) : G.Noise.surfaceRaw(elevDRen, WRen, HRen, gx, gy);
            // Match the planar sampler's coastal floor. A low inland depression
            // is not subject to the 1 m marine bank envelope.
            const inland = raw < 1 && cv > 0 && s < 0.05 && !authoredLakes && !PRen.surveyedLake &&
                farInland(Math.floor(((gx - 0.5) % WRen + WRen) % WRen), Math.floor(gy - 0.5));
            let e = inland ? (raw > 0 ? raw : 0.5) : G.Noise.coastElev(raw, cv, marineElev, WRen, HRen, gx, gy);
            const octs = Math.min(5, Math.ceil(Math.log2(1 / s)) + 1);
            const aboveL = nearLk && cv > 0 && e > Lp - 0.5, lkFloor = Lp + 0.5 - (1 - q[3]) * 60, aw = nearLk && cv > 0 ? lakeLiftW(e, Lp) : 0;
            if (q[4] && cv > 0)
                e = G.Noise.drawnBankHeight(e, Lp, lkv / 100);
            else {
                if (aboveL)
                    e = Lp + G.Noise.coastLimit(e - Lp, lkv, LREL, WRen, HRen, gx, gy);
                if (aw > 0 && lkv > 0 && e < lkFloor)
                    e += (lkFloor - e) * aw;
            }
            const terrain = cv > 0 && octs > 0 && !physical && !(nearLk && lkv <= 0);
            if (terrain)
                e = uplandHeight(gx, gy, s * cellKmRen, e, nearLk ? Math.max(0, lkFloor) * q[3] * aw : 0, detail || 1);
            const amp = (e > 0 ? 16 + Math.min(200, e * 0.04) : Math.min(60, 16 + (-e) * 0.02)) * (e > 0 ? (detail || 1) : 1);
            const d = wrappedReliefNoise(gx, gy, octs, amp, s * cellKmRen);
            if (LREL) {
                if (cv > 0 && e > 0) {
                    const E0 = amp * 2.2, e1 = lowDetail(e, d, E0);
                    const lw = q[3] * aw;
                    e = lw > 0 ? e1 + (Lp + lowDetail(e - Lp, d, E0) - e1) * lw : e1;
                }
                else
                    e += d * Math.min(1, Math.abs(e) / (amp * 2.2));
                if (aw > 0 && lkv > 0 && e < lkFloor)
                    e += (lkFloor - e) * aw * q[3];
            } else {
                e += d * Math.min(1, Math.abs(e) / (amp * 2.2)) * (1 - Math.min(1, G.Noise.surfaceRaw(LAKE_VIEW, WRen, HRen, gx, gy) * 3));
            }
            if (cv > 0 && octs > 0 && e < 0.5) e = 0.5;
            return terrain && valleys?.near(gx, gy) ? valleys.apply(gx, gy, e) : e;
        }
        interface GlobeRiversRen {
            pts: Float32Array;
            offs: ArrayLike<number>;
            widths?: Float32Array | null;
        }
        // Main channels use the same shore-clipped vertices and measured edits as
        // MP.riverPaths. Index by latitude once per renderer, not once per zoom.
        let globeReaches: { rivers: GlobeRiversRen; bands: number[][]; maxWidth: number } | undefined;
        function globeRiverMask(water: Uint8Array, x0: number, y0: number, sx: number, sy: number, w: number, h: number): void {
            const rivers: GlobeRiversRen | undefined = HyRen.riversView || HyRen.rivers;
            if (!rivers?.pts || !rivers.offs) return;
            const { pts, offs, widths } = rivers;
            const band = (y: number): number => Math.min(HRen - 1, Math.max(0, Math.floor(y)));
            if (globeReaches?.rivers !== rivers) {
                const bands: number[][] = Array.from({ length: HRen }, () => []);
                let maxWidth = 0;
                for (let r = 0; r + 1 < offs.length; r++) {
                    for (let k = offs[r]; k + 1 < offs[r + 1]; k++) {
                        const i = k * 7, a = band(pts[i + 1]), b = band(pts[i + 8]);
                        for (let j = Math.min(a, b); j <= Math.max(a, b); j++) bands[j].push(i);
                        maxWidth = Math.max(maxWidth, widths?.[k] || Math.max(G.Hydro.riverWidthMetres(pts[i+2]), G.Hydro.riverWidthMetres(pts[i+9])));
                    }
                }
                globeReaches = { rivers, bands, maxWidth };
            }
            const metresPerPixel = sy * cellKmRen * 1000;
            const measured = (m: number): number => G.Hydro.riverWidthPixels(m, metresPerPixel);
            // Measured widths live in metres. Convert horizontal offsets to
            // north-south pixel units on each parallel, including across changes
            // of longitude stride. Unmeasured symbols keep their map pen size.
            const metresRatio = globeReaches.maxWidth > 0
                ? Float64Array.from({ length: h }, (_, y) => Math.max(0, Math.sin(Math.PI * (y0 + y * sy) / HRen)) * sx / sy)
                : null;
            const zr = WRen / (sy * 1400);
            const weight = Math.min(2.4, 0.85 + 0.35 * Math.log2(Math.max(1, zr)));
            const qth = HyRen.qth || 1;
            const pad = 0.5 + 0.5 * Math.max(2.3 * weight, globeReaches.maxWidth > 0 ? measured(globeReaches.maxWidth) : 0);
            const start = band(y0 - pad * sy), end = band(y0 + (h - 1 + pad) * sy);
            for (let j = start; j <= end; j++) {
                for (const i of globeReaches.bands[j]) {
                    // Count a segment intersecting several bands only at its first visible band.
                    if (j !== start && band(Math.min(pts[i + 1], pts[i + 8])) < j) continue;
                    const ratio = pts[i + 9] / qth;
                    const cls = ratio < 3 ? 0.55 : ratio < 10 ? 0.8 : ratio < 40 ? 1.15 : ratio < 150 ? 1.6 : 2.3;
                    const metres = widths?.[i / 7] || 0;
                    // Use the same discharge profile as the town survey at close range.
                    const pen = cls * weight;
                    const a = metres || G.Hydro.riverWidthMetres(pts[i + 2]);
                    const b = metres || G.Hydro.riverWidthMetres(pts[i + 9]);
                    const physical = Math.max(a, b) / metresPerPixel;
                    const metric = metres > 0 || physical > pen;
                    const edge = 0.5 + 0.5 * (metres > 0 ? measured(metres) : Math.max(pen, physical));
                    const dy = (pts[i + 8] - pts[i + 1]) / sy, ay = (pts[i + 1] - y0) / sy;
                    const yMin = Math.max(0, Math.ceil(ay + Math.min(0, dy) - edge));
                    const yMax = Math.min(h - 1, Math.floor(ay + Math.max(0, dy) + edge));
                    if (yMin > yMax) continue;
                    // Unwrap first, then clip copies, including tiles crossing the date line.
                    const span = pts[i + 7] - pts[i];
                    const dx = (span - WRen * Math.round(span / WRen)) / sx;
                    if (!dx && !dy) continue;
                    // The smallest longitudinal spacing is at one of the end
                    // rows. A half-world is enough even next to a pole.
                    const scaleX = metric ? metresRatio : null;
                    const reachX = scaleX ? Math.min(WRen / (2 * sx), edge / Math.min(scaleX[yMin], scaleX[yMax])) : edge;
                    const left = x0 - (reachX + Math.max(0, dx)) * sx;
                    const right = x0 + (w - 1 + reachX - Math.min(0, dx)) * sx;
                    for (let copy = Math.ceil((left - pts[i]) / WRen); copy <= (right - pts[i]) / WRen; copy++) {
                        const ax = (pts[i] + copy * WRen - x0) / sx;
                        for (let y = yMin; y <= yMax; y++) {
                            if (y0 + y * sy <= 0 || y0 + y * sy >= HRen) continue;
                            const ratioX = scaleX ? scaleX[y] : 1;
                            const xMin = Math.max(0, Math.ceil(ax + Math.min(0, dx) - edge / ratioX));
                            const xMax = Math.min(w - 1, Math.floor(ax + Math.max(0, dx) + edge / ratioX));
                            const vx = dx * ratioX, norm = vx * vx + dy * dy;
                            for (let x = xMin; x <= xMax; x++) {
                                const k = y * w + x;
                                if (water[k] >= 254) continue;
                                const px = (x - ax) * ratioX;
                                const t = Math.max(0, Math.min(1, (px * vx + (y - ay) * dy) / norm));
                                const radius = !metres && metric ? .5 + .5 * Math.max(pen, (a + (b-a)*t) / metresPerPixel) : edge;
                                const coverage = radius - Math.hypot(px - t * vx, y - ay - t * dy);
                                if (coverage > 0) water[k] = Math.max(water[k], Math.min(254, Math.round(254 * coverage)));
                            }
                        }
                    }
                }
            }
        }
        interface GlobeSliceRen {
            deadline: number;
            channelScale?: number;
            meso?: GlobeMesoMetricsWor;
            row?: number;
            elevation?: Float32Array;
            water?: Uint8Array;
        }
        // x0,y0 are sample centres. Keep geographic spacing separate from the
        // physical bandwidth of the terrain so neighbouring grids can overlap.
        function sampleGlobeGrid(x0: number, y0: number, step: number, width: number, rows: number, km: number,
            stepX = step, slice?: GlobeSliceRen): { elevation: Float32Array; water: Uint8Array; channels?: Uint8Array } | null {
            if (!Number.isFinite(x0 + y0 + step + stepX + km) || !(step > 0 && stepX > 0 && km > 0)
                || !Number.isInteger(width) || !Number.isInteger(rows) || width < 1 || rows < 1)
                throw new RangeError('无效的球体地表采样范围');
            const elevation = slice?.elevation ?? new Float32Array(width * rows);
            const water = slice?.water ?? new Uint8Array(width * rows);
            if (slice) { slice.elevation = elevation; slice.water = water; }
            const s = km / cellKmRen;
            return G.Noise.withCoastContext(coastCtx, () => {
                G.Noise.setCoastVersion(coastV);
                const streams = step * cellKmRen < 0.7;
                const cache = streams || km < 4.5 ? ensureMeso() : null;
                const mt = G.MesoTerrain as {
                    chunkBudget?(cache: object, x: number, y: number): GlobeMesoMetricsWor | undefined;
                    sampleSlice?(cache: object, owner: object, deadline: number, sample: () => void): boolean;
                    streamMask?(cache: object, x: number, y: number, step: number, w: number, h: number, sx: number): Uint8Array;
                } | undefined;
                let complete = false;
                let channels: Uint8Array | undefined;
                function sample(): void {
                    for (let y = slice?.row ?? 0; y < rows; y++) {
                        const gy = Math.max(0, Math.min(HRen, y0 + y * step));
                        const pole = gy === 0 || gy === HRen;
                        for (let x = 0; x < width; x++) {
                            const raw = x0 + x * stepX;
                            const gx = pole ? 0 : raw - Math.floor(raw / WRen) * WRen;
                            const k = y * width + x;
                            const z = sampleElevBody(gx, gy, s, 1, water, k);
                            elevation[k] = Math.max(0, z);
                            if (z <= 0) water[k] = 255;
                        }
                        if (slice) {
                            slice.row = y + 1;
                            if (performance.now() >= slice.deadline) return;
                        }
                    }
                    if (water.includes(0)) {
                        const scale = slice?.channelScale || 1;
                        // Same geographic rectangle, aligned texel centres. Reuse
                        // the Meso links instead of re-solving at screen density.
                        const w = width * scale, h = rows * scale, sx = stepX / scale, sy = step / scale;
                        const left = x0 - stepX / 2, top = y0 - step / 2;
                        const mask = streams && cache && mt?.streamMask
                            ? mt.streamMask(cache, left, top, sy, w, h, sx) : new Uint8Array(w * h);
                        const first = top + sy / 2;
                        for (let y = 0; y < h; y++) {
                            if (first + y * sy <= 0 || first + y * sy >= HRen) mask.fill(0, y * w, (y + 1) * w);
                        }
                        globeRiverMask(mask, left + sx / 2, first, sx, sy, w, h);
                        if (scale === 1) {
                            for (let i = 0; i < mask.length; i++)
                                if (!water[i]) water[i] = Math.min(254, mask[i]);
                        } else if (mask.some(v => v > 0)) channels = mask;
                    }
                    complete = true;
                }
                if (slice && cache && mt?.sampleSlice) mt.sampleSlice(cache, slice, slice.deadline, sample);
                else sample();
                if (!complete) return null;
                if (slice && cache) {
                    const centre = mt?.chunkBudget?.(cache, x0 + (width - 1) * stepX / 2, y0 + (rows - 1) * step / 2);
                    if (centre) slice.meso = centre;
                }
                return channels ? { elevation, water, channels } : { elevation, water };
            });
        }
        // @ts-ignore 段内 return 在拼装后回到函数内，单独成段时是顶层 return
        return { render, renderTerrainPatch, setCacheBudget, pal, sampleElev, sampleGlobeGrid, samplePopulation, political, setLakePorts, marineField: marineElev };
