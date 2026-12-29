/* On-demand overland A* on the unchanged full physical raster.
 * Navigation owns transport speeds and world-day conversion; this module only
 * supplies terrain/gradient measurements and minimizes that shared day cost.
 */
type OverlandSignProbe = (cell: number, x: number, y: number) => number;
interface OverlandNoiseApi {
    coastVersionOf(): number;
    coastClearance: {
        (field: ArrayLike<number>, W: number, H: number, x: number, y: number, signOnly?: boolean): number;
        signProbe?(field: ArrayLike<number>, W: number, H: number): OverlandSignProbe | null;
    };
    surfaceRaw(field: ArrayLike<number>, W: number, H: number, x: number, y: number): number;
}
interface OverlandHeap {
    n: number;
    push(id: number, key: number): void;
    pop(): number;
}
interface OverlandGlobal {
    Noise: OverlandNoiseApi;
    Hydro: { Heap: new (cap: number) => OverlandHeap };
    NavigationOverland?: unknown;
}
interface OverlandPlanet {
    W: number;
    H: number;
    elev: ArrayLike<number>;
}
interface OverlandHydro {
    lake: ArrayLike<number>;
    lakeView?: ArrayLike<number>;
    lakeSoft?: ArrayLike<number>;
    lakeRel?: ArrayLike<number>;
}
interface OverlandPoint {
    x: number;
    y: number;
}
interface OverlandWorld {
    P: OverlandPlanet;
    Cl: { biome: ArrayLike<number> };
    Hy: OverlandHydro;
    cfg: { radius: number };
    _soloBackup?: { biome?: ArrayLike<number>[][] };
}
interface OverlandSegmentMetrics {
    km: number;
    climb: number;
    descent: number;
    grade: number;
    terrainFactor: number;
}
type OverlandCellPenalty = ((i: number) => number) & { max?: number };
interface OverlandRouteOptions {
    from: OverlandPoint;
    to: OverlandPoint;
    segmentCost: (metrics: OverlandSegmentMetrics) => number;
    maxKmPerDay: number;
    maxDays?: number;
    cellPen?: OverlandCellPenalty | null;
    distanceOnly?: boolean;
}

(function (root: unknown) {
    'use strict';
    const G = root as OverlandGlobal;
    // Relative ground resistance: ice, tundra, taiga, grassland, broadleaf forest,
    // temperate rainforest, scrub, cool/hot desert, savanna, seasonal/rain forest, alpine.
    const GROUND = [3, 1.6, 1.8, 1, 1.6, 2, 1.35, 1.5, 1.65, 1.15, 1.8, 2.2, 1.8];
    const DX = [1, 1, 0, -1, -1, -1, 0, 1], DY = [0, 1, 1, 1, 0, -1, -1, -1];
    const KOF = [5, 6, 7, 4, -1, 0, 3, 2, 1];
    // One synchronous human simulation owns the immutable terrain and coast context.
    // Never retain the bitmaps on world objects or in a long-lived route planner.
    interface GenerationEdges {
        P: OverlandPlanet;
        Hy: OverlandHydro;
        version: number;
        seen: Uint8Array;
        open: Uint8Array;
        signs?: OverlandSignProbe | null;
        lakeSigns?: OverlandSignProbe | null;
    }
    let generation: GenerationEdges | undefined;
    function withGeneration<T>(P: OverlandPlanet, Hy: OverlandHydro, run: () => T): T {
        const previous = generation;
        const size = P.W * P.H;
        generation = { P, Hy, version: G.Noise.coastVersionOf(), seen: new Uint8Array(size), open: new Uint8Array(size) };
        try {
            return run();
        } finally {
            generation = previous;
        }
    }
    // Require agreement across the physical cell, interpolated elevation and
    // the detailed bank's clearance. The displayed shore lies in that envelope.
    function surface(P: OverlandPlanet, Hy: OverlandHydro, landAllowed?: (i: number) => boolean) {
        const { W, H, elev } = P, lake = Hy.lake, lv = Hy.lakeView || Hy.lakeSoft || lake, rel = Hy.lakeRel;
        const active = generation?.P === P && generation.Hy === Hy ? generation : undefined;
        // Lazily create the two bounded sign grids within one generation only.
        function detail(field: ArrayLike<number>, i: number, x: number, y: number): number {
            if (active && active === generation && active.version === G.Noise.coastVersionOf()) {
                const sea = field === elev;
                let probe = sea ? active.signs : active.lakeSigns;
                if (probe === undefined) {
                    probe = G.Noise.coastClearance.signProbe?.(field, W, H) ?? null;
                    if (sea) active.signs = probe;
                    else active.lakeSigns = probe;
                }
                const sign = probe?.(i, x, y);
                if (sign) return sign;
            }
            return G.Noise.coastClearance(field, W, H, x, y, true);
        }
        const wrap = (x: number) => {
            // Keep the original +W rounding, even when it rounds up to 2W.
            if (x < 0 || x >= W) return ((x % W) + W) % W;
            const shifted = x + W;
            return shifted === 2 * W ? 0 : shifted - W;
        };
        const index = (x: number, y: number) => Math.floor(y) * W + (x >= 0 && x < W ? Math.floor(x) : wrap(Math.floor(x)));
        const physical = (i: number) => lake[i] ? 2 : elev[i] > 0 ? (landAllowed && !landAllowed(i) ? 3 : 0) : 1;
        const uniform = new Uint8Array(W * H);
        // 路径通常沿海，离湖很远。湖面插值及岸线扭曲的取样区全为同一干地值时，
        // 湖岸判定恒为干地。把该事实存到已有的岸格标记，海岸细节照常逐点判定。
        // 7×7 覆盖四个双线性格点及其两轮 3×3 平滑，符号一致时扭曲幅度为零。
        function noLake(cx: number, cy: number) {
            const field = rel || lv, empty = rel ? 300 : 0;
            for (let dy = -3; dy <= 3; dy++) {
                const row = Math.max(0, Math.min(H - 1, cy + dy)) * W;
                for (let dx = -3; dx <= 3; dx++) if (field[row + wrap(cx + dx)] !== empty) return false;
            }
            return true;
        }
        function ensureUniform(i: number, m: number): number {
            let u = uniform[i];
            if (!u) {
                u = 1;
                const cx = i % W, cy = Math.floor(i / W);
                for (let dy = -2; dy <= 2 && u === 1; dy++) {
                    const row = Math.max(0, Math.min(H - 1, cy + dy)) * W;
                    for (let dx = -2; dx <= 2; dx++)
                        if (physical(row + wrap(cx + dx)) !== m) {
                            u = 2;
                            break;
                        }
                }
                if (u === 2 && noLake(cx, cy)) u = 3;
                uniform[i] = u;
            }
            return u;
        }
        function medium(x: number, y: number) {
            if (y < 0 || y >= H)
                return -1;
            const i = index(x, y), m = physical(i);
            if (m === 3)
                return 3;
            const u = ensureUniform(i, m);
            if (u === 1)
                return m;
            const sx = wrap(x - .5), sy = Math.max(0, Math.min(H - 1, y - .5));
            const xi = Math.floor(sx), yi = Math.floor(sy), xj = xi + 1 === W ? 0 : xi + 1, yj = yi + 1 < H ? yi + 1 : yi;
            const tx = sx - xi, ty = sy - yi, omt = 1 - tx, omy = 1 - ty, a = yi * W, b = yj * W;
            const checkLake = u === 2;
            let overviewLake = false;
            if (checkLake) {
                if (rel) {
                    const rv = (rel[a + xi] * omt + rel[a + xj] * tx) * omy + (rel[b + xi] * omt + rel[b + xj] * tx) * ty;
                    overviewLake = rv < 0;
                } else {
                    const lvv = (lv[a + xi] * omt + lv[a + xj] * tx) * omy + (lv[b + xi] * omt + lv[b + xj] * tx) * ty;
                    overviewLake = lvv > .5;
                }
            }
            if (overviewLake) {
                if (2 !== m) return -1;
            } else {
                const ev = (elev[a + xi] * omt + elev[a + xj] * tx) * omy + (elev[b + xi] * omt + elev[b + xj] * tx) * ty;
                if ((ev > 0 ? 0 : 1) !== m) return -1;
            }
            if (checkLake) {
                const detailLake = rel ? detail(rel, i, x, y) < 0 : G.Noise.surfaceRaw(lv, W, H, x, y) > .5;
                if (detailLake || m === 2) return detailLake && m === 2 ? 2 : -1;
            }
            return (detail(elev, i, x, y) > 0 ? 0 : 1) === m ? m : -1;
        }
        const delta = (x: number) => x - Math.round(x / W) * W;
        // Exact, directed centre-to-centre tests only. Reversing even a diagonal
        // can change rounding. Do not canonicalize wrapped longitudes or arbitrary
        // city endpoints, or reuse a test with a culture-specific land mask.
        function segment(ax: number, ay: number, bx: number, by: number, m: number): boolean {
            return directed(ax, ay, bx, by, m, false);
        }
        function bothLand(ax: number, ay: number, bx: number, by: number): boolean {
            return directed(ax, ay, bx, by, 0, false) && directed(bx, by, ax, ay, 0, true);
        }
        function directed(ax: number, ay: number, bx: number, by: number, m: number, reverse: boolean): boolean {
            const cache = generation;
            if (!cache || landAllowed || m !== 0 || cache.P !== P || cache.Hy !== Hy ||
                ax < 0 || ax >= W || ay < 0 || ay >= H || by < 0 || by >= H ||
                ax !== (ax | 0) + .5 || ay !== (ay | 0) + .5 ||
                cache.version !== G.Noise.coastVersionOf())
                return checkSegment(ax, ay, bx, by, m, reverse);
            const dx = bx - ax, dy = by - ay;
            if (Math.abs(dx) > 1 || Math.abs(dy) > 1 || !Number.isInteger(dx) || !Number.isInteger(dy) ||
                (!dx && !dy) || bx !== ax + dx || by !== ay + dy)
                return checkSegment(ax, ay, bx, by, m, reverse);
            const i = (ay | 0) * W + (ax | 0);
            const bit = 1 << KOF[(dy + 1) * 3 + dx + 1];
            if (cache.seen[i] & bit) return !!(cache.open[i] & bit);
            const ok = checkSegment(ax, ay, bx, by, m, reverse);
            cache.seen[i] |= bit;
            if (ok) cache.open[i] |= bit;
            return ok;
        }
        function checkSegment(ax: number, ay: number, bx: number, by: number, m: number, reverse: boolean): boolean {
            if (medium(ax, ay) !== m || medium(bx, by) !== m)
                return false;
            const dx = delta(bx - ax), dy = by - ay, length = Math.hypot(dx, dy), n = Math.max(1, Math.ceil(length * 32));
            let x = Math.floor(ax), y = Math.floor(ay);
            const sx = Math.sign(dx), sy = Math.sign(dy), tx = Math.floor(ax + dx), ty = Math.floor(by);
            const startIdx = index(ax, ay);
            if (uniform[startIdx] === 1 && Math.abs(tx - x) <= 1 && Math.abs(ty - y) <= 1)
                return true;
            // Visit every physical cell cut by the chord, including both flanks of a
            // diagonal corner. A needle-thin wet crossing can fall between samples.
            let allUniform = uniform[startIdx] === 1;
            const cellOK = (xx: number, yy: number) => {
                if (yy < 0 || yy >= H) return false;
                const ci = yy * W + wrap(xx);
                if (physical(ci) !== m) return false;
                if (allUniform && ensureUniform(ci, m) !== 1) allUniform = false;
                return true;
            };
            const stepX = dx ? 1 / Math.abs(dx) : Infinity, stepY = dy ? 1 / Math.abs(dy) : Infinity;
            let nextX = dx ? (sx > 0 ? x + 1 - ax : ax - x) * stepX : Infinity;
            let nextY = dy ? (sy > 0 ? y + 1 - ay : ay - y) * stepY : Infinity;
            while (x !== tx || y !== ty) {
                const crossX = x !== tx && (y === ty || nextX <= nextY + 1e-12);
                const crossY = y !== ty && (x === tx || nextY <= nextX + 1e-12);
                if (crossX && crossY && (!cellOK(x + sx, y) || !cellOK(x, y + sy)))
                    return false;
                if (crossX) {
                    x += sx;
                    nextX += stepX;
                }
                if (crossY) {
                    y += sy;
                    nextY += stepY;
                }
                if (!cellOK(x, y))
                    return false;
            }
            if (allUniform)
                return true;
            // Leave a small subcell clearance on both sides of the centreline.
            // A smoothed curve tangent to a bay can graze the bank between samples.
            // Endpoints k=0 and k=n already passed medium() above; check their flanks
            // and test interior points in binary-subdivision order so blocked chords
            // reject in O(1) coastClearance calls while clear chords verify every sample.
            const nx = length ? -.035 * dy / length : 0, ny = length ? .035 * dx / length : 0;
            if (uniform[startIdx] >= 2 && (medium(ax + nx, ay + ny) !== m || medium(ax - nx, ay - ny) !== m))
                return false;
            const endX = ax + dx, endY = ay + dy;
            if (uniform[index(endX, endY)] >= 2 && (medium(endX + nx, endY + ny) !== m || medium(endX - nx, endY - ny) !== m))
                return false;
            if (n > 1) {
                // Only reuse samples from a completed forward pass. A uniform
                // start can bypass sampling entirely. Exclude wrapped chords
                // and half-world ties, and compare actual positions because
                // opposite interpolation orders can round differently.
                const reuse = reverse && !landAllowed && uniform[index(bx, by)] >= 2 &&
                    Math.abs(bx - ax) < W / 2 && ax + dx === bx && ay + dy === by &&
                    bx - dx === ax && by - dy === ay;
                let step = 1;
                while ((step << 1) < n) step <<= 1;
                for (let s = step; s >= 1; s >>= 1) {
                    const stride = s << 1;
                    for (let k = s; k < n; k += stride) {
                        const px = ax + dx * k / n, py = ay + dy * k / n;
                        if (reuse && px === bx - dx * (n - k) / n && py === by - dy * (n - k) / n)
                            continue; // the two flank offsets also swap exactly
                        if (medium(px, py) !== m)
                            return false;
                    }
                }
                for (let s = step; s >= 1; s >>= 1) {
                    const stride = s << 1;
                    for (let k = s; k < n; k += stride) {
                        const px = ax + dx * k / n, py = ay + dy * k / n;
                        if (reuse && px === bx - dx * (n - k) / n && py === by - dy * (n - k) / n)
                            continue;
                        if (uniform[index(px, py)] >= 2 && (medium(px + nx, py + ny) !== m || medium(px - nx, py - ny) !== m))
                            return false;
                    }
                }
            }
            return true;
        }
        // A berth may leave dry ground only at its own harbour. The connector is
        // short and can enter its water body once; crossing another bank is invalid.
        function berth(ax: number, ay: number, bx: number, by: number, m: number) {
            const dx = delta(bx - ax), dy = by - ay, len = Math.hypot(dx, dy);
            if (len > 3 || medium(ax, ay) === m || medium(bx, by) !== m)
                return false;
            const n = Math.max(1, Math.ceil(len * 16));
            let afloat = false;
            for (let k = 0; k <= n; k++) {
                const v = medium(ax + dx * k / n, ay + dy * k / n);
                if (v === m)
                    afloat = true;
                else if (afloat || (v !== 0 && v !== -1) || len * k / n > 1.6)
                    return false;
            }
            return true;
        }
        return { medium, segment, bothLand, berth };
    }
    function create(world: OverlandWorld) {
        const { P, Cl, Hy, cfg } = world;
        const { W, H, elev } = P, N = W * H, radius = cfg.radius, biome = (world._soloBackup?.biome?.[0]?.[0]) || Cl.biome, lake = Hy.lake;
        if (!Number.isInteger(W) || W < 2 || !Number.isInteger(H) || H < 2 || !(radius > 0) || elev.length !== N || biome.length !== N || lake.length !== N)
            throw Error('越野寻路缺少完整物理网格');
        const wrap = (x: number) => ((x % W) + W) % W, cell = (x: number, y: number) => y * W + wrap(x);
        const point = (p: OverlandPoint | null | undefined) => p && Number.isFinite(p.x) && Number.isFinite(p.y) && p.y >= 0 && p.y < H ? { x: wrap(p.x), y: p.y, i: cell(Math.floor(p.x), Math.floor(p.y)) } : null;
        const hardDry = (i: number) => i >= 0 && i < N && Number.isFinite(elev[i]) && elev[i] > 0 && !lake[i];
        const center = (i: number) => ({ x: i % W + .5, y: Math.floor(i / W) + .5 });
        let pass: Uint8Array | undefined, edgeKnown: Uint8Array | undefined, edgeDry: Uint8Array | undefined;
        function passability() { if (!pass) {
            pass = new Uint8Array(N);
            edgeKnown = new Uint8Array(N);
            edgeDry = new Uint8Array(N);
        } }
        const terrain = surface(P, Hy);
        function surfaceDry(p: OverlandPoint | null | undefined) {
            const q = point(p);
            return !!q && hardDry(q.i) && terrain.medium(q.x, q.y) === 0;
        }
        function dry(i: number) { if (!hardDry(i))
            return false; passability(); if (!pass![i])
            pass![i] = surfaceDry(center(i)) ? 1 : 2; return pass![i] === 1; }
        const delta = (x: number) => x > W / 2 ? x - W : x < -W / 2 ? x + W : x;
        function distance(a: OverlandPoint, b: OverlandPoint) {
            const lat1 = (.5 - a.y / H) * Math.PI, lat2 = (.5 - b.y / H) * Math.PI;
            const dlon = delta(wrap(b.x) - wrap(a.x)) * 2 * Math.PI / W;
            const h = Math.sin((lat2 - lat1) / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dlon / 2) ** 2;
            return radius * 2 * Math.asin(Math.sqrt(Math.max(0, Math.min(1, h))));
        }
        function dryLine(from: OverlandPoint, to: OverlandPoint) {
            const a = point(from), b = point(to);
            return !!a && !!b && dry(a.i) && dry(b.i) && terrain.segment(a.x, a.y, b.x, b.y, 0);
        }
        function dryLineBoth(from: OverlandPoint, to: OverlandPoint): boolean {
            const a = point(from), b = point(to);
            return !!a && !!b && dry(a.i) && dry(b.i) && terrain.bothLand(a.x, a.y, b.x, b.y);
        }
        function clearEdge(i: number, k: number, j: number) {
            const bit = 1 << k;
            if (!(edgeKnown![i] & bit)) {
                const back = 1 << ((k + 4) % 8), clear = dryLine(center(i), center(j));
                edgeKnown![i] |= bit;
                edgeKnown![j] |= back;
                if (clear) {
                    edgeDry![i] |= bit;
                    edgeDry![j] |= back;
                }
            }
            return !!(edgeDry![i] & bit);
        }
        // Both-way clear test between the centres of two adjacent cells (k = DX/DY
        // direction). Pure in the immutable fields, so memoizing it per cell edge
        // returns exactly what the two dryLine calls would.
        let pairKnown: Uint8Array | undefined, pairDry: Uint8Array | undefined;
        function clearStep(i: number, dx: number, dy: number, j: number) {
            if (!pairKnown) {
                pairKnown = new Uint8Array(N);
                pairDry = new Uint8Array(N);
            }
            const k = KOF[(dy + 1) * 3 + dx + 1], bit = 1 << k;
            if (!(pairKnown[i] & bit)) {
                const ok = dryLineBoth(center(i), center(j)), back = 1 << ((k + 4) % 8);
                pairKnown[i] |= bit;
                pairKnown[j] |= back;
                if (ok) {
                    pairDry![i] |= bit;
                    pairDry![j] |= back;
                }
            }
            return !!(pairDry![i] & bit);
        }
        let dist: Float64Array | undefined, pred: Int32Array | undefined, seen: Uint32Array | undefined, closed: Uint32Array | undefined, epoch = 0, east: Float64Array | undefined, diagonal: Float64Array | undefined;
        const northSouth = radius * Math.PI / H;
        function workspace() {
            if (!dist) {
                // Allocated only when a route is requested, never during world generation.
                dist = new Float64Array(N);
                pred = new Int32Array(N);
                seen = new Uint32Array(N);
                closed = new Uint32Array(N);
                east = new Float64Array(H);
                diagonal = new Float64Array(H - 1);
                for (let y = 0; y < H; y++) {
                    east[y] = distance({ x: .5, y: y + .5 }, { x: 1.5, y: y + .5 });
                    if (y + 1 < H)
                        diagonal[y] = distance({ x: .5, y: y + .5 }, { x: 1.5, y: y + 1.5 });
                }
            }
            if (++epoch >= 0xffffffff) {
                seen!.fill(0);
                closed!.fill(0);
                epoch = 1;
            }
        }
        const ground = (i: number) => GROUND[biome[i]] || 1;
        function metrics(a: number, b: number, km: number): OverlandSegmentMetrics {
            const rise = elev[b] - elev[a], grade = km > 0 ? Math.abs(rise) / (km * 1000) : 0;
            return { km, climb: Math.max(0, rise), descent: Math.max(0, -rise), grade, terrainFactor: (ground(a) + ground(b)) * .5 * (1 + Math.min(6, 12 * grade)) };
        }
        function route({ from, to, segmentCost, maxKmPerDay, maxDays = Infinity, cellPen = null, distanceOnly = false }: OverlandRouteOptions) {
            // cellPen(i)≥1：领土偏好（他国领土加倍计价，只影响选路，不改实际天数）
            const pen = cellPen || (() => 1), penMax = cellPen ? (cellPen.max || 40) : 1, bound = maxDays * penMax;
            const a = point(from), b = point(to);
            if (!a || !b || !dry(a.i) || !dry(b.i) || !surfaceDry(a) || !surfaceDry(b))
                return null;
            if (typeof segmentCost !== 'function' || !Number.isFinite(maxKmPerDay) || maxKmPerDay <= 0 || !(maxDays >= 0))
                throw Error('越野寻路缺少有效统一时间 cost');
            const time = (e: OverlandSegmentMetrics) => { if (!e.km)
                return 0; const value = segmentCost(e); if (value === Infinity)
                return value; if (!Number.isFinite(value) || value <= 0)
                throw Error('越野路径时间 cost 必须为正数或 Infinity'); return value; };
            const stepTime = (i: number, j: number, km: number) => time(metrics(i, j, km));
            const cA = center(a.i), cB = center(b.i);
            // Endpoints in one dry physical cell need no detour through its centre.
            if (a.i === b.i) {
                if (!dryLine(a, b))
                    return null;
                const km = distance(a, b), days = stepTime(a.i, b.i, km);
                if (!Number.isFinite(days) || days > maxDays)
                    return null;
                if (!km)
                    return { pts: Float32Array.from([from.x, from.y]), pointDays: Float64Array.of(0), km: 0, days: 0, cost: 0 };
                return { pts: Float32Array.from([from.x, from.y, from.x + delta(b.x - a.x), to.y]), pointDays: Float64Array.of(0, days), km, days, cost: distanceOnly ? km : days * pen(b.i) };
            }
            if (!dryLine(a, cA) || !dryLine(cB, b))
                return null;
            const startKm = distance(a, cA), endKm = distance(cB, b), startDays = stepTime(a.i, a.i, startKm), endDays = stepTime(b.i, b.i, endKm);
            if (!Number.isFinite(startDays + endDays))
                return null;
            // 仅地图手工查询用里程作权重，仍由原速度模型排除陡坡并回填实际用时。
            const stepCost = distanceOnly ? (i: number, j: number, km: number) =>
                Number.isFinite(stepTime(i, j, km)) ? km : Infinity : stepTime;
            const heuristic = distanceOnly ? (i: number) => distance(center(i), cB) + endKm
                : (i: number) => distance(center(i), cB) / maxKmPerDay + endDays;
            if (startDays + heuristic(a.i) > bound)
                return null;
            workspace();
            const heap = new G.Hydro.Heap(1024);
            dist![a.i] = distanceOnly ? startKm : startDays;
            pred![a.i] = -1;
            seen![a.i] = epoch;
            heap.push(a.i, startDays + heuristic(a.i));
            let found = false;
            while (heap.n) {
                const i = heap.pop();
                if (closed![i] === epoch)
                    continue;
                closed![i] = epoch;
                if (i === b.i) {
                    found = true;
                    break;
                }
                const y = Math.floor(i / W), x = i - y * W;
                for (let k = 0; k < 8; k++) {
                    const yy = y + DY[k];
                    if (yy < 0 || yy >= H)
                        continue;
                    const j = cell(x + DX[k], yy);
                    if (!dry(j) || closed![j] === epoch)
                        continue;
                    if (DX[k] && DY[k] && (!dry(cell(x + DX[k], y)) || !dry(cell(x, yy))))
                        continue;
                    if (!clearEdge(i, k, j))
                        continue;
                    const km = DY[k] ? (DX[k] ? diagonal![Math.min(y, yy)] : northSouth) : east![y];
                    const days = stepCost(i, j, km), next = dist![i] + days * pen(j);
                    if (!Number.isFinite(next) || (seen![j] === epoch && next >= dist![j]))
                        continue;
                    const estimate = next + heuristic(j);
                    if (estimate > bound)
                        continue;
                    seen![j] = epoch;
                    dist![j] = next;
                    pred![j] = i;
                    heap.push(j, estimate);
                }
            }
            if (!found)
                return null;
            const cells = [];
            for (let i = b.i; i >= 0; i = pred![i])
                cells.push(i);
            cells.reverse();
            const pts = [from.x, from.y], pointDays = [0];
            let km = 0, days = 0, cost = 0, previous: OverlandPoint = a;
            function append(p: OverlandPoint, i: number, j: number) {
                const length = distance(previous, p);
                if (!length)
                    return;
                const d = stepTime(i, j, length);
                days += d;
                cost += d * pen(j);
                km += length;
                const last = pts[pts.length - 2], x = last + delta(wrap(p.x) - wrap(last));
                pts.push(x, p.y);
                pointDays.push(days);
                previous = p;
            }
            append(cA, a.i, a.i);
            for (let k = 1; k < cells.length; k++)
                append(center(cells[k]), cells[k - 1], cells[k]);
            append(b, b.i, b.i);
            if (days > maxDays)
                return null;
            return { pts: Float32Array.from(pts), pointDays: Float64Array.from(pointDays), km, days, cost: distanceOnly ? km : cost };
        }
        return { route, dryLine, dryLineBoth, clearStep };
    }
    G.NavigationOverland = { create, surface, withGeneration };
})(typeof self !== 'undefined' ? self : globalThis);
