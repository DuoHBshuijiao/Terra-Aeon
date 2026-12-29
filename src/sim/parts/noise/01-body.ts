    // 海岸状态全部收进 context 对象：标量（版本/尺度/快速开关）+ 注册表 + 六个派生缓存。
    // 默认上下文即历史行为（旧 setter 写它）；多世界/多渲染器场景用 createCoastContext
    // 另开一份，采样期间用 withCoastContext(ctx, fn) 进入，返回时自动恢复上一份。
    function makeCoastContext() {
        return {
            coastVersion: 1, coastKm: 24, distFast: false,
            proxCache: new WeakMap(), tCache: new WeakMap(), shoreGradeCache: new WeakMap(),
            rgCache: new WeakMap(), sdCache: new WeakMap(), dtCache: new WeakMap(),
            terrainBindings: new WeakMap(), surveyedShore: new WeakMap(),
            warpAmp: new WeakMap(), roughOf: new WeakMap(), lakeNearOf: new WeakMap(), flatOf: new WeakMap(),
            lastWarpA: null as ArrayLike<number> | null,
            lastWarpW: 0, lastWarpH: 0, lastWarpX: NaN, lastWarpY: NaN, lastWarpAmp: NaN,
            lastWarpOutX: 0, lastWarpOutY: 0,
        };
    }
    let CTX: any = makeCoastContext();
    const DEFAULT_CTX: ReturnType<typeof makeCoastContext> = CTX; // 默认上下文对象（终身不变）：setCoastScale 同步写它，见 02-body 的 setCoastScale。
    function createCoastContext() { return makeCoastContext(); }
    function withCoastContext(ctx: any, fn: any) {
        const prev = CTX;
        CTX = ctx;
        try { return fn(); } finally { CTX = prev; }
    }
    const { mulberry32: mulberry32Sim, simplex2: simplex2Sim, simplex3, fbm3, ridged3, fbm2 } = G.NoiseCore;
    // 三次 B 样条曲面采样（格心坐标 x+0.5），经度环绕：海岸、湖岸与河口共用这一连续地表，岸线为光滑曲线
    function bspline(A: ArrayLike<number>, W: number, H: number, x: number, y: number): number {
        const fx = x - 0.5, fy = Math.min(H - 1, Math.max(0, y - 0.5)), x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
        const ux = 1 - tx, uy = 1 - ty;
        const wx0 = ux * ux * ux / 6, wx1 = (3 * tx * tx * tx - 6 * tx * tx + 4) / 6, wx2 = (-3 * tx * tx * tx + 3 * tx * tx + 3 * tx + 1) / 6, wx3 = tx * tx * tx / 6;
        const wy = [uy * uy * uy / 6, (3 * ty * ty * ty - 6 * ty * ty + 4) / 6, (-3 * ty * ty * ty + 3 * ty * ty + 3 * ty + 1) / 6, ty * ty * ty / 6];
        let xa = x0 - 1;
        xa = ((xa % W) + W) % W;
        const xb = xa + 1 === W ? 0 : xa + 1, xc = xb + 1 === W ? 0 : xb + 1, xd = xc + 1 === W ? 0 : xc + 1;
        let s = 0;
        for (let j = 0; j < 4; j++) {
            let yy = y0 - 1 + j;
            yy = yy < 0 ? 0 : yy >= H ? H - 1 : yy;
            const r = yy * W;
            s += wy[j] * (A[r + xa] * wx0 + A[r + xb] * wx1 + A[r + xc] * wx2 + A[r + xd] * wx3);
        }
        return s;
    }
    // 统一地表：Catmull-Rom 三次插值（经过每个格心原值、格间为圆滑曲线）。海岸、湖岸、分层设色、等高线交点、河口与港口都用它，彼此对齐。
    // 三次插值，但结果夹在两端格心值之间：保留圆滑，不产生过冲（落差大的岸边不会冒出假陆点 / 假水点）
    function cr(p0: number, p1: number, p2: number, p3: number, t: number) { const v = p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0))); const lo = p1 < p2 ? p1 : p2, hi = p1 < p2 ? p2 : p1; return v < lo ? lo : v > hi ? hi : v; }
    const crRaw = (p0: number, p1: number, p2: number, p3: number, t: number) => p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
    const bindSurveyedShore = (elev: any, sample: any) => CTX.surveyedShore.set(elev, sample);
    // Read-only queries over the current context registrations (inheritance/diagnostics).
    const coastWarpOf = (A: any) => { if (!A) return null; const amp = CTX.warpAmp.get(A), rough = CTX.roughOf.get(A); return amp === undefined && rough === undefined ? null : { amp, rough }; };
    const terrainPolicyOf = (A: object | null | undefined) => A ? CTX.terrainBindings.get(A) || null : null;
    const surveyedShoreOf = (A: any) => A ? CTX.surveyedShore.get(A) || null : null;
    function bindTerrain(A: any, policy: any) { if (A && policy)
        CTX.terrainBindings.set(A, policy); }
    function terrainSurface(A: ArrayLike<number>, W: number, H: number, x: number, y: number): number {
        const sx = ((x - 0.5) % W + W) % W, sy = Math.max(0, Math.min(H - 1, y - 0.5));
        const x0 = Math.floor(sx), x1 = (x0 + 1) % W, y0 = Math.floor(sy), y1 = Math.min(H - 1, y0 + 1), tx = sx - x0, ty = sy - y0;
        return (A[y0 * W + x0] * (1 - tx) + A[y0 * W + x1] * tx) * (1 - ty) + (A[y1 * W + x0] * (1 - tx) + A[y1 * W + x1] * tx) * ty;
    }
    // Reconstruct the visible relief between the original height samples. Monotone
    // Hermite slopes keep every sampled summit and valley, with no extra extrema.
    // Four cached columns are enough when scanning a screen row at high zoom.
    function reliefHeightSampler(W: number, H: number, read: (x: number, y: number) => number) {
        const columnId = [-1, -1, -1, -1], z = [0, 0, 0, 0], linear = [0, 0, 0, 0], normal = [0, 0, 0, 0];
        const tangent = (left: number, right: number) => left * right > 0 ? 2 * left * right / (left + right) : 0;
        let row = -1, fy = -1, last = -1, start = 0, span = 0, m0 = 0, m1 = 0, a = 0, b = 0;
        let n0 = 0, n1 = 0, n2 = 0, n3 = 0;
        function column(x: number) {
            const slot = x & 3;
            if (columnId[slot] !== x) {
                columnId[slot] = x;
                const s = read(x, row), e = read(x, Math.min(H - 1, row + 1)), dy = e - s;
                const before = read(x, Math.max(0, row - 1)), after = read(x, Math.min(H - 1, row + 2));
                const up = tangent(s - before, dy), down = tangent(dy, after - e);
                normal[slot] = crRaw(before, s, e, after, fy);
                linear[slot] = s * (1 - fy) + e * fy;
                z[slot] = s + fy * (up + fy * (3 * dy - 2 * up - down + fy * (up + down - 2 * dy)));
            }
            return z[slot];
        }
        function sample(x: number, y: number, tx: number, ty: number) {
            if (row !== y || fy !== ty) {
                row = y;
                fy = ty;
                last = -1;
                columnId.fill(-1);
            }
            if (last !== x) {
                last = x;
                const next = (x + 1) % W, left = (x - 1 + W) % W, right = (next + 1) % W, prev = column(left);
                n0 = normal[left & 3];
                start = column(x);
                a = linear[x & 3];
                n1 = normal[x & 3];
                const end = column(next);
                b = linear[next & 3];
                n2 = normal[next & 3];
                span = end - start;
                m0 = tangent(start - prev, span);
                m1 = tangent(span, column(right) - end);
                n3 = normal[right & 3];
            }
            const original = a * (1 - tx) + b * tx;
            if (original <= 0)
                return original;
            const value = start + tx * (m0 + tx * (3 * span - 2 * m0 - m1 + tx * (m0 + m1 - 2 * span)));
            // The source's bilinear zero line defines the physical land/sea boundary.
            // Fade the correction into that line when it could move it.
            const offset = value - original, width = 2 * Math.abs(offset);
            if (original >= width)
                return value;
            const u = original / width;
            return original + offset * u * u * (3 - 2 * u);
        }
        // Only illumination uses these centred derivatives from the original sampled
        // surface. Slope limiting must not pin normals to each separate grid axis.
        (sample as any).normalHeight = (tx: number, elevation: number) => {
            if (elevation <= 3900)
                return elevation;
            const t = Math.min(1, (elevation - 3900) / 1700);
            return elevation + (crRaw(n0, n1, n2, n3, tx) - elevation) * t * t * (3 - 2 * t);
        };
        return sample;
    }
    function surfaceRaw(A: ArrayLike<number>, W: number, H: number, x: number, y: number): number {
        if (CTX.terrainBindings.has(A))
            return terrainSurface(A, W, H, x, y);
        const fx = x - 0.5, fy = Math.min(H - 1, Math.max(0, y - 0.5)), x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
        let xa = (x0 - 1) % W;
        if (xa < 0)
            xa += W;
        const xb = xa + 1 === W ? 0 : xa + 1, xc = xb + 1 === W ? 0 : xb + 1, xd = xc + 1 === W ? 0 : xc + 1;
        // 先沿四行插值，再按原顺序纵向插值。这里是未限幅的采样，无需扫描中心四格的极值。
        const a = Math.max(0, y0 - 1) * W, b = y0 * W;
        const c = Math.min(H - 1, y0 + 1) * W, d = Math.min(H - 1, y0 + 2) * W;
        return interpolateRaw(A, xa, xb, xc, xd, a, b, c, d, tx, ty);
    }
    function interpolateRaw(A: ArrayLike<number>, xa: number, xb: number, xc: number, xd: number, a: number, b: number, c: number, d: number, tx: number, ty: number): number {
        return crRaw(
            crRaw(A[a + xa], A[a + xb], A[a + xc], A[a + xd], tx),
            crRaw(A[b + xa], A[b + xb], A[b + xc], A[b + xd], tx),
            crRaw(A[c + xa], A[c + xb], A[c + xc], A[c + xd], tx),
            crRaw(A[d + xa], A[d + xb], A[d + xc], A[d + xd], tx),
            ty
        );
    }
    // 规则像素列的横向三次插值只依赖格网行号。复用四行双精度结果，
    // 纵向仍按 surfaceRaw 的顺序求值。扭曲坐标和导入地形走原路径。
    function surfaceRows(A: ArrayLike<number>, W: number, H: number, xs: Float64Array) {
        if (CTX.terrainBindings.has(A)) return null;
        const rows = Array.from({ length: 4 }, () => new Float64Array(xs.length));
        const ids = [-1, -1, -1, -1];
        const row = (y: number): Float64Array => {
            const slot = y & 3, values = rows[slot];
            if (ids[slot] === y) return values;
            ids[slot] = y;
            const offset = y * W;
            for (let i = 0; i < xs.length; i++) {
                const fx = xs[i] - 0.5, x = Math.floor(fx);
                let a = (x - 1) % W;
                if (a < 0) a += W;
                const b = a + 1 === W ? 0 : a + 1, c = b + 1 === W ? 0 : b + 1, d = c + 1 === W ? 0 : c + 1;
                values[i] = crRaw(A[offset+a], A[offset+b], A[offset+c], A[offset+d], fx - x);
            }
            return values;
        };
        return (y: number): ((i: number) => number) => {
            const fy = Math.min(H - 1, Math.max(0, y - 0.5)), j = Math.floor(fy), ty = fy - j;
            const a = row(Math.max(0, j-1)), b = row(j), c = row(Math.min(H-1, j+1)), d = row(Math.min(H-1, j+2));
            return (i: number): number => crRaw(a[i], b[i], c[i], d[i], ty);
        };
    }
    const sr2out = [0, 0];
    function surfaceRaw2(A: ArrayLike<number>, B: ArrayLike<number>, W: number, H: number, x: number, y: number): number[] {
        if (CTX.terrainBindings.has(A)) {
            sr2out[0] = terrainSurface(A, W, H, x, y);
            sr2out[1] = terrainSurface(B, W, H, x, y);
            return sr2out;
        }
        const fx = x - 0.5, fy = Math.min(H - 1, Math.max(0, y - 0.5)), x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
        let xa = (x0 - 1) % W;
        if (xa < 0)
            xa += W;
        const xb = xa + 1 === W ? 0 : xa + 1, xc = xb + 1 === W ? 0 : xb + 1, xd = xc + 1 === W ? 0 : xc + 1;
        const a = Math.max(0, y0 - 1) * W, b = y0 * W;
        const c = Math.min(H - 1, y0 + 1) * W, d = Math.min(H - 1, y0 + 2) * W;
        sr2out[0] = interpolateRaw(A, xa, xb, xc, xd, a, b, c, d, tx, ty);
        sr2out[1] = interpolateRaw(B, xa, xb, xc, xd, a, b, c, d, tx, ty);
        return sr2out;
    }
    function surface(A: ArrayLike<number>, W: number, H: number, x: number, y: number) {
        if (CTX.terrainBindings.has(A))
            return terrainSurface(A, W, H, x, y);
        const fx = x - 0.5, fy = Math.min(H - 1, Math.max(0, y - 0.5)), x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
        const xa = ((x0 - 1) % W + W) % W, xb = (xa + 1) % W, xc = (xb + 1) % W, xd = (xc + 1) % W;
        let r0 = 0, r1 = 0, r2 = 0, r3 = 0, lo = Infinity, hi = -Infinity;
        for (let j = 0; j < 4; j++) {
            let yy = y0 - 1 + j;
            yy = yy < 0 ? 0 : yy >= H ? H - 1 : yy;
            const o = yy * W;
            if (j === 1 || j === 2) {
                const a = A[o + xb], b = A[o + xc];
                if (a < lo)
                    lo = a;
                if (b < lo)
                    lo = b;
                if (a > hi)
                    hi = a;
                if (b > hi)
                    hi = b;
            }
            const v = crRaw(A[o + xa], A[o + xb], A[o + xc], A[o + xd], tx);
            if (j === 0)
                r0 = v;
            else if (j === 1)
                r1 = v;
            else if (j === 2)
                r2 = v;
            else
                r3 = v;
        }
        const v = crRaw(r0, r1, r2, r3, ty);
        return v < lo ? lo : v > hi ? hi : v; // 只夹在本格四角的范围内：各向同性，不产生横平竖直的台阶，也不过冲
    }
    // 海岸地表：在统一地表上叠加只在零线附近起作用的分形起伏（格网以下的小岬、小湾、礁石），
    // 所有判断“是不是海”的地方（设色、河口、港口、城市）都用它，彼此一致；远离海岸时与 surface 完全相同。
    const coastN = simplex3(424242);
    const trapMapNoi: WeakMap<object, Set<() => void>> = ((G as any).__atlasWasmTraps ||= new WeakMap());
    function registerWasmTrapNoi(ex: object | null | undefined, fb: () => void) {
        if (!ex || typeof ex !== 'object') return;
        let set = trapMapNoi.get(ex);
        if (!set) trapMapNoi.set(ex, set = new Set());
        set.add(fb);
    }
    function poisonWasmNoi(ex: object | null | undefined, fb: () => void) {
        const set = ex && trapMapNoi.get(ex);
        if (set) {
            trapMapNoi.delete(ex);
            for (const fn of set) try { fn(); } catch (_) { }
        }
        fb();
    }
    let proxKernel: any = null;
    function bindCoastProx(instance: any) {
        const exproxKernel = instance && instance.exports;
        // 模块加载成功但导出版本不对齐时走该内核的 JS 兜底（各内核兜底语义不同，统一调 Fallback）。
        if (!exproxKernel || !exproxKernel.memory || ['prox_buffer','prox_prepare','prox_run'].some(n => typeof exproxKernel[n] !== 'function')) { bindCoastProxFallback(); return; }
        proxKernel = exproxKernel;
        registerWasmTrapNoi(exproxKernel, () => { if (proxKernel === exproxKernel) bindCoastProxFallback(); });
    }
    function bindCoastProxFallback() {
        proxKernel = null; // JS 兜底即 coastProx/shoreGrade 的原实现
    }
    function coastProxRust(A: any, W: number, H: number, grade: boolean) {
        if (!proxKernel || !Number.isInteger(W) || W <= 0 || !Number.isInteger(H) || H <= 0 || A.length !== W * H)
            return null;
        const kernel = proxKernel;
        try {
            const { memory, prox_prepare, prox_buffer, prox_run } = kernel;
            if (!prox_prepare(W, H))
                return null;
            new Float32Array(memory.buffer, prox_buffer(0), A.length).set(A);
            prox_run(grade ? 1 : 0);
            const prox = new Float32Array(memory.buffer, prox_buffer(1), A.length).slice();
            const grd = grade ? new Float32Array(memory.buffer, prox_buffer(2), A.length).slice() : null;
            return { prox, grd };
        } catch (e) { poisonWasmNoi(kernel, () => { if (proxKernel === kernel) bindCoastProxFallback(); }); return null; }
    }
    function coastProx(A: ArrayLike<number>, W: number, H: number): Float32Array {
        let P = CTX.proxCache.get(A);
        if (P)
            return P;
        const PR = coastProxRust(A, W, H, false);
        if (PR) {
            CTX.proxCache.set(A, PR.prox);
            return PR.prox;
        }
        let B = Float32Array.from(A, (v: number) => v > 0 ? 1 : -1);
        for (let it = 0; it < 2; it++) {
            const C = new Float32Array(B.length);
            for (let y = 0; y < H; y++)
                for (let x = 0; x < W; x++) {
                    let s2 = 0, n = 0;
                    for (let dy = -1; dy <= 1; dy++) {
                        const yy = y + dy;
                        if (yy < 0 || yy >= H)
                            continue;
                        for (let dx = -1; dx <= 1; dx++) {
                            s2 += B[yy * W + ((x + dx) % W + W) % W];
                            n++;
                        }
                    }
                    C[y * W + x] = s2 / n;
                }
            B = C;
        }
        CTX.proxCache.set(A, B);
        return B;
    }
    // 海陆场压缩到 ±1。岸线的分形细节来自这张连续场，零线还须有邻近水陆样本支撑。
    function coastT(A: ArrayLike<number>): Float32Array { let T = CTX.tCache.get(A); if (!T) {
        T = new Float32Array(A.length);
        for (let i = 0; i < A.length; i++)
            T[i] = Math.tanh(A[i] / 25);
        CTX.tCache.set(A, T);
    } return T; }
    function shoreGrade(A: ArrayLike<number>, W: number, H: number): Float32Array {
        let field = CTX.shoreGradeCache.get(A);
        if (field)
            return field;
        const GR = coastProxRust(A, W, H, true);
        if (GR?.grd) {
            CTX.shoreGradeCache.set(A, GR.grd);
            if (!CTX.proxCache.has(A))
                CTX.proxCache.set(A, GR.prox);
            return GR.grd;
        }
        field = new Float32Array(A.length);
        const proximity = coastProx(A, W, H);
        for (let y = 0; y < H; y++) {
            const row = y * W, north = Math.max(0, y - 1) * W, south = Math.min(H - 1, y + 1) * W;
            for (let x = 0; x < W; x++) {
                if (Math.abs(proximity[row + x]) >= 1)
                    continue;
                const dx = (A[row + (x + 1 === W ? 0 : x + 1)] - A[row + (x === 0 ? W - 1 : x - 1)]) * .5;
                const dy = (A[south + x] - A[north + x]) * .5;
                field[row + x] = Math.sqrt(dx * dx + dy * dy);
            }
        }
        CTX.shoreGradeCache.set(A, field);
        return field;
    }
    // 岸边反差用于在同一个高程场上定位零线（正值为陆，负值为水）。
    function coastRange(A: ArrayLike<number>, W: number, H: number): Float32Array {
        let R = CTX.rgCache.get(A);
        if (R)
            return R;
        const T = coastT(A);
        R = new Float32Array(A.length);
        for (let y = 0; y < H; y++)
            for (let x = 0; x < W; x++) {
                let lo = 9, hi = -9;
                for (let dy = -1; dy <= 1; dy++) {
                    const yy = Math.min(H - 1, Math.max(0, y + dy));
                    for (let dx = -1; dx <= 1; dx++) {
                        const v = T[yy * W + ((x + dx) % W + W) % W];
                        if (v < lo)
                            lo = v;
                        if (v > hi)
                            hi = v;
                    }
                }
                R[y * W + x] = hi - lo;
            }
        CTX.rgCache.set(A, R);
        return R;
    }
    // view：显示用（设色、海岸线、近岸收口、等高线裁剪、城市图）。推演（河口、港口、城市选址）不传，同一种子的结果与旧版一致
    // 显示岸线的域扭曲（1.4.6）：海陆、湖陆零线来自格网，两格之间总落在中点附近，岸线于是沿格子走成圆角方块、笔直长边和等宽“手指”。
    // 显示时（view）按平滑噪声把采样位置偏移约半格（波长 2–3 格，再叠一层细波），只在岸线附近起作用（离岸两格外为零、连续过渡），
    // 岸线随之自然弯曲。只登记了幅度的场才扭曲（新规则世界的海岸与湖岸）；推演（不传 view）不变。
    const warpN = simplex3(737373);
    // Conservative upper bound for the four simplex corners together (unit
    // blend weights). The interval proof in navigation-overland-perf.test.cjs
    // bounds the sum by 1.228, leaving margin for round-off.
    const SIMPLEX_LIMIT = 1.25;
    // amp：域扭曲幅度（格）；rough：零线附近格下小岬小湾的强度倍数（湖岸多为低平岸，取小一些，不成“云朵边”）
    function setCoastWarp(A: ArrayLike<number>, amp: number, rough: number) { if (A && amp > 0)
        CTX.warpAmp.set(A, amp); if (A && rough > 0)
        CTX.roughOf.set(A, rough); }
    const warpOut = [0, 0];
    function coastWarp(A: ArrayLike<number>, W: number, H: number, x: number, y: number, amp: number) {
        const P = coastProx(A, W, H), sx0 = x - 0.5, sy0 = Math.min(H - 1.001, Math.max(0, y - 0.5)), sx = coastX(sx0, W), xi = sx | 0, tx = sx - xi, xj = xi + 1 === W ? 0 : xi + 1, yi = sy0 | 0, ty = sy0 - yi, yj = Math.min(H - 1, yi + 1);
        const p = (P[yi * W + xi] * (1 - tx) + P[yi * W + xj] * tx) * (1 - ty) + (P[yj * W + xi] * (1 - tx) + P[yj * W + xj] * tx) * ty;
        const f = 1 - Math.abs(p);
        warpOut[0] = x;
        warpOut[1] = y;
        if (f <= 0.001)
            return warpOut;
        const lo = (x / W) * Math.PI * 2, la = (0.5 - y / H) * Math.PI, c = Math.cos(la), k = W / (2 * Math.PI);
        const px = c * Math.cos(lo) * k, py = c * Math.sin(lo) * k, pz = Math.sin(la) * k, a = amp * Math.min(1, f * 1.6);
        warpOut[0] = x + a * (warpN(px * 0.42, py * 0.42, pz * 0.42) * 0.72 + warpN(px * 1.15 + 7.3, py * 1.15, pz * 1.15) * 0.28);
        warpOut[1] = y + a * (warpN(px * 0.42 - 13.1, py * 0.42, pz * 0.42 + 5.2) * 0.72 + warpN(px * 1.15, py * 1.15 - 3.9, pz * 1.15) * 0.28);
        return warpOut;
    }
    // 地形 v2（新世界）的海岸：由模拟与显示共用（不分 view），河口、港口、城址与地图看到的是同一条岸线。
    // ① 三层域扭曲（波长约 2.4 / 0.9 / 0.35 格）把格网里的圆角、等宽“手指”和长直边揉弯；
    // ② 五个倍频的分形起伏一直细到十分之一格，放大时岸线仍有小湾、小岬与礁石；
    // ③ 低频“海岸性格”让同一条海岸崎岖岩岸与平直沙岸交替。旧存档（v1）不受影响。
    // 湖岸已由 setCoastWarp 登记自己的参数，仍走原规则。
    function setCoastVersion(v: number) { CTX.coastVersion = v >= 2 ? 2 : 1; }
    function coastVersionOf() { return CTX.coastVersion; }
    const SEA_WARP = 0.7;
    const sea2 = (A: ArrayLike<number>) => CTX.coastVersion >= 2 && !CTX.roughOf.has(A) && !CTX.warpAmp.has(A);
    // 格内坐标无需浮点取余，但必须保留 +W 时的舍入（含向上舍入到 2W 的边界）。
    function coastX(x: number, W: number): number {
        if (x < 0 || x >= W) return ((x % W) + W) % W;
        const shifted = x + W;
        return shifted === 2 * W ? 0 : shifted - W;
    }
    function coastWarp2(A: ArrayLike<number>, W: number, H: number, x: number, y: number, amp: number, flat?: ArrayLike<number>): number[] {
        if (!flat && CTX.lastWarpA === A && CTX.lastWarpX === x && CTX.lastWarpY === y && CTX.lastWarpAmp === amp && CTX.lastWarpW === W && CTX.lastWarpH === H) {
            warpOut[0] = CTX.lastWarpOutX;
            warpOut[1] = CTX.lastWarpOutY;
            return warpOut;
        }
        const P = coastProx(A, W, H), sx0 = x - 0.5, sy0 = Math.min(H - 1.001, Math.max(0, y - 0.5)), sx = coastX(sx0, W), xi = sx | 0, tx = sx - xi, xj = xi + 1 === W ? 0 : xi + 1, yi = sy0 | 0, ty = sy0 - yi, yj = Math.min(H - 1, yi + 1);
        const p = (P[yi * W + xi] * (1 - tx) + P[yi * W + xj] * tx) * (1 - ty) + (P[yj * W + xi] * (1 - tx) + P[yj * W + xj] * tx) * ty;
        const f = 1 - Math.abs(p);
        // 平地遮罩与岸线共用同一组双线性坐标和权重。
        const af = flat ? FLAT_WARP * ((flat[yi * W + xi] * (1 - tx) + flat[yi * W + xj] * tx) * (1 - ty) +
            (flat[yj * W + xi] * (1 - tx) + flat[yj * W + xj] * tx) * ty) : 0;
        const flatAmp = af > 0.001 ? af : 0;
        warpOut[0] = x;
        warpOut[1] = y;
        const a = f > 0.001 ? amp * Math.min(1, f * 1.6) : 0;
        if (a || flatAmp) {
            const lo = (x / W) * Math.PI * 2, la = (0.5 - y / H) * Math.PI, c = Math.cos(la), k = W / (2 * Math.PI);
            const px = c * Math.cos(lo) * k, py = c * Math.sin(lo) * k, pz = Math.sin(la) * k;
            const dx = (warpN(px * 0.42, py * 0.42, pz * 0.42) * 0.62 + warpN(px * 1.1 + 7.3, py * 1.1, pz * 1.1) * 0.26 + warpN(px * 2.9 - 2.1, py * 2.9, pz * 2.9 + 4.4) * 0.12);
            const dy = (warpN(px * 0.42 - 13.1, py * 0.42, pz * 0.42 + 5.2) * 0.62 + warpN(px * 1.1, py * 1.1 - 3.9, pz * 1.1) * 0.26 + warpN(px * 2.9, py * 2.9 + 8.8, pz * 2.9 - 1.7) * 0.12);
            // 海岸与平地复用六次噪声采样。先缓存纯海岸位置，平地幅度只影响本次高程。
            if (a) {
                warpOut[0] = x + a * dx / Math.max(0.35, c);
                warpOut[1] = y + a * dy;
            }
            if (flatAmp > a) {
                posOut[0] = x + flatAmp * dx / Math.max(0.35, c);
                posOut[1] = y + flatAmp * dy;
            }
        }
        CTX.lastWarpA = A;
        CTX.lastWarpW = W;
        CTX.lastWarpH = H;
        CTX.lastWarpX = x;
        CTX.lastWarpY = y;
        CTX.lastWarpAmp = amp;
        CTX.lastWarpOutX = warpOut[0];
        CTX.lastWarpOutY = warpOut[1];
        return flatAmp > a ? posOut : warpOut;
    }
    function shoreValue(A: ArrayLike<number>, W: number, H: number, x: number, y: number, view?: boolean, boundDisplay?: boolean, signOnly = false): number {
        if (CTX.terrainBindings.has(A))
            return terrainSurface(A, W, H, x, y);
        const s2 = sea2(A);
        if (s2) {
            const q = coastWarp2(A, W, H, x, y, SEA_WARP);
            x = q[0];
            y = q[1];
        }
        else if (view) {
            const amp = CTX.warpAmp.get(A);
            if (amp) {
                const q = coastWarp(A, W, H, x, y, amp);
                x = q[0];
                y = q[1];
            }
        }
        const T = coastT(A);
        const t = surfaceRaw(T, W, H, x, y);
        if (t > 0.85 || t < -0.85)
            return t * 100;
        const P = coastProx(A, W, H), RG = coastRange(A, W, H);
        const sx0 = x - 0.5, sy0 = Math.min(H - 1.001, Math.max(0, y - 0.5)), sx = coastX(sx0, W), xi = sx | 0, tx = sx - xi, xj = xi + 1 === W ? 0 : xi + 1, yi = sy0 | 0, ty = sy0 - yi, yj = Math.min(H - 1, yi + 1);
        const p = (P[yi * W + xi] * (1 - tx) + P[yi * W + xj] * tx) * (1 - ty) + (P[yj * W + xi] * (1 - tx) + P[yj * W + xj] * tx) * ty;
        const wgt = Math.max(0, 1 - Math.abs(p) * 1.4);
        let v = t * 100;
        if (wgt > 0) {
            const range = (RG[yi * W + xi] * (1 - tx) + RG[yi * W + xj] * tx) * (1 - ty) + (RG[yj * W + xi] * (1 - tx) + RG[yj * W + xj] * tx) * ty;
            if (signOnly) {
                // Bound the entire remaining perturbation before computing its
                // spherical coordinates and octaves. ch <= .5 + .5 * 1.25.
                const amplitude = s2 ? (0.1 + 0.32 * range) * 1.75
                    : Math.min(.45, .06 + .2 * range) * (CTX.roughOf.get(A) ?? 1) * wgt;
                const limit = SIMPLEX_LIMIT * amplitude * wgt * (1 - Math.abs(t) / .85);
                if (Math.abs(t) > limit + 1e-9)
                    return t > 0 ? 1 : inlandLift(A, W, H, -1, xi, xj, yi, yj, tx, ty);
            }
            const lo = (x / W) * Math.PI * 2, la = (0.5 - y / H) * Math.PI, c = Math.cos(la), k = W / (2 * Math.PI);
            const px = c * Math.cos(lo) * k, py = c * Math.sin(lo) * k, pz = Math.sin(la) * k;
            if (s2) {
                const n = coastN(px * 0.9, py * 0.9, pz * 0.9) * 0.44 + coastN(px * 2.3 + 5, py * 2.3, pz * 2.3) * 0.26;
                if (signOnly) {
                    // The remaining octaves have weight .30. Even the maximum
                    // roughness cannot change the sign beyond this interval.
                    const scale = (.1 + .32 * range) * 1.75 * wgt * (1 - Math.abs(t) / .85);
                    if (Math.abs(t) > scale * (.30 * SIMPLEX_LIMIT - Math.sign(t) * n) + 1e-9)
                        return t > 0 ? 1 : inlandLift(A, W, H, -1, xi, xj, yi, yj, tx, ty);
                }
                const total = n + coastN(px * 5.7 - 9, py * 5.7, pz * 5.7) * 0.15
                    + coastN(px * 13.3 + 3, py * 13.3, pz * 13.3 - 6) * 0.09 + coastN(px * 31 - 4, py * 31 + 2, pz * 31) * 0.06;
                const ch = 0.5 + 0.5 * coastN(px * 0.075 + 31, py * 0.075, pz * 0.075 - 17); // 海岸性格：波长约十几格
                const amp = (0.1 + 0.32 * range) * (0.4 + 1.2 * ch);
                v = 100 * (t + amp * total * wgt * Math.max(0, 1 - Math.abs(t) / 0.85));
            }
            else {
                const n = coastN(px * 0.9, py * 0.9, pz * 0.9) * 0.55 + coastN(px * 2.3 + 5, py * 2.3, pz * 2.3) * 0.3 + coastN(px * 5.7 - 9, py * 5.7, pz * 5.7) * 0.15;
                const amp = Math.min(0.45, 0.06 + 0.2 * range) * (view && CTX.roughOf.has(A) ? CTX.roughOf.get(A) : 1); // 陡岸（陆海反差大）起伏大，低平海岸只轻微起伏
                v = 100 * (t + amp * n * wgt * wgt * Math.exp(-Math.abs(t) / 0.35) * Math.max(0, 1 - Math.abs(t) / 0.85));
            }
        }
        if (view && v <= 0.5)
            v = inlandLift(A, W, H, v, xi, xj, yi, yj, tx, ty);
        if (!boundDisplay)
            return v;
        // A cubic can cross zero between four submerged samples on a level shelf.
        // Limit that excursion by the continuous local support for the opposite side.
        // Within a mixed cell the original warped, textured shoreline has room to move.
        const a = T[yi * W + xi], b = T[yi * W + xj], c = T[yj * W + xi], d = T[yj * W + xj];
        const landWeight = (+(a > 0) * (1 - tx) + +(b > 0) * tx) * (1 - ty) + (+(c > 0) * (1 - tx) + +(d > 0) * tx) * ty;
        const linear = 100 * ((a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty);
        if (v > linear && linear <= 0)
            return Math.min(v, 400 * landWeight + Math.max(-0.05, linear));
        if (v < linear && linear > 0)
            return Math.max(v, -400 * (1 - landWeight) + Math.min(0.05, linear));
        return v;
    }
    function coastClearance(A: ArrayLike<number>, W: number, H: number, x: number, y: number, signOnly = false): number {
        return shoreValue(A, W, H, x, y, true, false, signOnly);
    }
    // A substituted clearance function must opt in to the same bound.
    coastClearance.signProbe = coastSignProbe;
    // Sign-only shortcut for navigation over an immutable raster. Zero means
    // inconclusive: the caller must evaluate the original shoreline at this point.
    function coastSignProbe(A: ArrayLike<number>, W: number, H: number) {
        const context = CTX, v2: boolean = sea2(A), amp: number = v2 ? SEA_WARP : CTX.warpAmp.get(A) || 0;
        if (CTX.terrainBindings.has(A) || W < 5 || H < 5) return null;
        const T = coastT(A), P = coastProx(A, W, H), signs = new Int8Array(W * H);
        const rough: number = CTX.roughOf.get(A) ?? 1;
        let ranges: Float32Array | undefined, distances: Float32Array | undefined;
        // The outer Catmull-Rom weights are nonpositive and sum to -u(1-u)/2.
        // The inner weights are nonnegative. Bound a whole row (or column)
        // from below using minima for the inner pair and maxima for the outer.
        function lower(a: number, b: number, c: number, d: number): number {
            const inside = Math.min(b, c);
            return inside - .125 * Math.max(0, Math.max(a, d) - inside);
        }
        // Cache one sign per interpolation patch, shared by all visiting cells.
        // 0 = unseen, 2 = inconclusive. The four central samples bound the
        // bilinear fields, while the cubic needs the full 4x4 neighbourhood.
        function classify(x: number, y: number, i: number): number {
            const j = x + 1 === W ? i - x : i + 1, sign = T[i] > 0 ? 1 : -1;
            if (!(sign * T[j] > 0 && sign * T[i + W] > 0 && sign * T[j + W] > 0)) return 2;
            const left = x ? i - 1 : i + W - 1, right = x === W - 2 ? j - W + 1 : j + 1;
            const up = y ? -W : 0, down = y + 2 < H ? 2 * W : W;
            const minT = lower(
                -lower(-sign * T[left + up], -sign * T[i + up], -sign * T[j + up], -sign * T[right + up]),
                lower(sign * T[left], sign * T[i], sign * T[j], sign * T[right]),
                lower(sign * T[left + W], sign * T[i + W], sign * T[j + W], sign * T[right + W]),
                -lower(-sign * T[left + down], -sign * T[i + down], -sign * T[j + down], -sign * T[right + down])
            );
            return certify(minT, sign, i, j);
        }

        // A bilinear field reaches both extrema at corners. Negating the
        // field turns this minimum into a maximum for range and distance.
        function minimum(field: Float32Array, i: number, j: number, sign: number,
            l: number, r: number, t: number, b: number): number {
            const p0 = field[i] * (1 - l) + field[j] * l, p1 = field[i] * (1 - r) + field[j] * r;
            const q0 = field[i + W] * (1 - l) + field[j + W] * l, q1 = field[i + W] * (1 - r) + field[j + W] * r;
            return Math.min(sign * (p0 * (1 - t) + q0 * t), sign * (p1 * (1 - t) + q1 * t),
                sign * (p0 * (1 - b) + q0 * b), sign * (p1 * (1 - b) + q1 * b));
        }
        function certify(minT: number, sign: number, i: number, j: number, l = 0, r = 1, t = 0, b = 1): number {
            if (minT > .85 + 1e-9) return sign;
            if (!(minT > 1e-9)) return 2;
            const minP = Math.max(0, minimum(P, i, j, sign, l, r, t, b) - 1e-9);
            const weight = Math.max(0, 1 - minP * 1.4);
            if (weight > 0) {
                const range = 1e-9 - minimum(ranges ??= coastRange(A, W, H), i, j, -1, l, r, t, b);
                const amplitude = v2 ? (.1 + .32 * range) * 1.75 : Math.min(.45, .06 + .2 * range) * rough * weight;
                if (!(minT > SIMPLEX_LIMIT * amplitude * weight * (1 - minT / .85) + 1e-9)) return 2;
            }
            if (sign < 0) {
                // A submerged cubic can still be raised above zero by inlandLift.
                const s = distances ??= coastSD(A, W, H);
                if (!(-minimum(s, i, j, -1, l, r, t, b) < 1.6 - 1e-9)) return 2;
            }
            return sign;
        }
        function patch(x: number, y: number): number {
            const i = y * W + x;
            return signs[i] || (signs[i] = classify(x, y, i));
        }

        // Restricted Catmull-Rom cubic on [l, r]. Its Bezier control values
        // are the endpoints and the two endpoint tangents scaled by (r-l)/3.
        // The curve is a convex combination of all four, so their minimum
        // is a lower bound even when the interpolation overshoots.
        function lowerPart(a: number, b: number, c: number, d: number, l: number, r: number): number {
            const p = .5 * (c - a), q = .5 * (2 * a - 5 * b + 4 * c - d), s = .5 * (3 * (b - c) + d - a);
            const start = b + l * (p + l * (q + l * s)), end = b + r * (p + r * (q + r * s));
            const h = (r - l) / 3;
            return Math.min(start, end, start + h * (p + l * (2 * q + 3 * l * s)), end - h * (p + r * (2 * q + 3 * r * s)));
        }
        function partial(x: number, y: number, sign: number, l: number, r: number, t: number, b: number): number {
            const i = y * W + x, j = x + 1 === W ? i - x : i + 1;
            const left = x ? i - 1 : i + W - 1, right = x === W - 2 ? j - W + 1 : j + 1;
            const up = y ? -W : 0, down = y + 2 < H ? 2 * W : W;
            // Negative outer weights require upper bounds on rows 0 and 3.
            const minT = lowerPart(
                -lowerPart(-sign * T[left + up], -sign * T[i + up], -sign * T[j + up], -sign * T[right + up], l, r),
                lowerPart(sign * T[left], sign * T[i], sign * T[j], sign * T[right], l, r),
                lowerPart(sign * T[left + W], sign * T[i + W], sign * T[j + W], sign * T[right + W], l, r),
                -lowerPart(-sign * T[left + down], -sign * T[i + down], -sign * T[j + down], -sign * T[right + down], l, r),
                t, b
            );
            return certify(minT, sign, i, j, l, r, t, b);
        }
        // One unwarped 1/4 x 1/4 tile never crosses an interpolation seam.
        // Bound all possible warp offsets using the four bilinear corners
        // and the smaller endpoint cosine. Expand outwards for round-off.
        function tile(i: number, x: number, y: number): number {
            const sign = T[i] > 0 ? 1 : -1;
            const col = Math.floor(x), row = Math.max(0, Math.min(H - 2, Math.floor(y)));
            const a = row * W + (col < 0 ? W - 1 : col), b = col < 0 || col === W - 1 ? row * W : a + 1;
            const u = x - col, v = Math.max(0, Math.min(H - 1.001, y)) - row;
            const w = Math.max(0, Math.min(H - 1.001, y + .25)) - row;
            const minP = Math.max(0, minimum(P, a, b, sign, u, u + .25, v, w) - 1e-9);
            const dy = SIMPLEX_LIMIT * amp * Math.min(1, (1 - minP) * 1.6);
            const pole = y + .625 < H * .5 ? y + .5 : y + .75;
            const dx = v2 ? dy / Math.max(.35, Math.cos((.5 - pole / H) * Math.PI)) : dy;
            if (!(dx <= 3 && dy <= 3)) return 2;
            const x0 = x - dx - 1e-7, x1 = x + .25 + dx + 1e-7;
            // surfaceRaw clamps at H-1, the bilinear fields at H-1.001.
            const y0 = Math.max(0, Math.min(H - 1.001, y - dy - 1e-7));
            const y1 = Math.max(0, Math.min(H - 1, y + .25 + dy + 1e-7));
            for (let cy = Math.floor(y0); cy <= y1 && cy < H - 1; cy++) {
                for (let cx = Math.floor(x0); cx <= x1; cx++) {
                    const px = cx < 0 ? cx + W : cx >= W ? cx - W : cx;
                    const whole = patch(px, cy);
                    if (whole === sign) continue;
                    if (whole !== 2 || partial(px, cy, sign, Math.max(0, x0 - cx), Math.min(1, x1 - cx),
                        Math.max(0, y0 - cy), Math.min(1, y1 - cy)) !== sign) return 2;
                }
            }
            return sign;
        }
        // Sixteen two-bit results per physical cell. Keep both caches local
        // to this field/context. A slot collision only discards old results.
        const slots = Math.min(W * H, 65536), ids = new Uint32Array(slots), tiles = new Uint32Array(slots);
        return (_i: number, x: number, y: number): number => {
            if (CTX !== context || !(x >= 0 && x < W && y >= 0 && y < H)) return 0;
            const ix = (x * 4) | 0, iy = (y * 4) | 0, i = (iy >> 2) * W + (ix >> 2);
            const slot = i & 65535, shift = ((iy & 3) << 3) | ((ix & 3) << 1);
            if (ids[slot] !== i) {
                ids[slot] = i;
                tiles[slot] = 0;
            }
            let value = (tiles[slot] >>> shift) & 3;
            if (!value) {
                const result = tile(i, ix * .25 - .5, iy * .25 - .5);
                value = result === 2 ? 3 : result === 1 ? 1 : 2;
                tiles[slot] |= value << shift;
            }
            return value === 3 ? 0 : value === 1 ? 1 : -1;
        };
    }
    function coastSurface(A: ArrayLike<number>, W: number, H: number, x: number, y: number, view?: boolean) {
        const surveyed = CTX.surveyedShore.get(A);
        if (surveyed) {
            const coast = surveyed(x, y);
            if (coast !== null) return coast;
        }
        const bank = shoreValue(A, W, H, x, y, view, view);
        if (!view || CTX.terrainBindings.has(A) || Math.abs(bank) >= 100)
            return bank;
        // v2 陡岸校正和海陆符号共用同一弯曲坐标，避免原格网把岬角拉回直角。
        const naturalCoast = sea2(A);
        if (naturalCoast) {
            const q = coastWarp2(A, W, H, x, y, SEA_WARP);
            x = q[0];
            y = q[1];
        }
        const grade = terrainSurface(shoreGrade(A, W, H), W, H, x, y);
        if (grade <= 25)
            return bank;
        // 陡坡格点若先压缩高度，正负值趋于一致，斜岸就会被拉成阶梯。
        // 加入先插值再压缩的原高程；两者给出相同海陆判断处，显示与通行判定一致。
        const z = terrainSurface(A, W, H, x, y);
        const support = Math.min(1, (100 - Math.abs(bank)) / 20);
        const mix = (naturalCoast ? .95 : .85) * (1 - 25 / grade) * support * support * (3 - 2 * support);
        let target = 100 * Math.tanh(z / grade);
        if (naturalCoast) {
            // 宽岸用海陆占比消解粗格折角，低地不受相邻深海量级支配。
            // 孤岛、狭湾周围同一侧占优，逐渐退出宽尺度平滑，保留局部岸线。
            const p = bspline(coastProx(A, W, H), W, H, x, y);
            const local = bspline(coastT(A), W, H, x, y);
            const wide = Math.max(0, 1 - 3 * p * p);
            const rounded = local + wide * (1.65 * p - local);
            target += .89 * (100 * rounded - target);
        }
        return bank + (target - bank) * mix;
    }
    // 内陆低地（湖底、填平的海平面以下洼地，高程仅 1–2 m）：不夹值三次插值在两侧高地之间会下冲到 0 以下，
    // 冒出一块块“海水”（湖里的浅色斑、平原上带一圈等高线的小坑）。离真正的海超过 1.6 格的地方不可能是海：按到海格的距离抬回陆面（连续，不留接缝）
    function inlandLift(A: ArrayLike<number>, W: number, H: number, v: number, xi: number, xj: number, yi: number, yj: number, tx: number, ty: number) {
        const S = coastSD(A, W, H), dg = (S[yi * W + xi] * (1 - tx) + S[yi * W + xj] * tx) * (1 - ty) + (S[yj * W + xi] * (1 - tx) + S[yj * W + xj] * tx) * ty;
        return dg > 1.6 ? Math.max(v, Math.min(0.5, (dg - 1.6) * 10)) : v;
    }
    // 近岸高程收口：设色 / 晕渲 / 等高线所用高程是一张与海岸线严格对齐的连续地表——海岸线就是它的 0 m 等高线。
    // 做法：求每一点到“真实海岸线”（coastSurface 零线，含格下小岬小湾）的距离 d，
    //   近岸（海岸地表的起伏带内）用局部 |海岸地表| / 梯度 精确求距，离岸稍远处平滑过渡到格网带符号距离场；
    //   再以坡度包络 cap(d) = 岸坡 × d（离岸 COAST_REACH 格外放开）与原高程取平滑最小值。
    // 于是高程在海岸线上恰好归零、向内单调平滑回升，色带、晕渲、等高线都绕着海岸走，不会被海岸线截断。
    // 低平海岸远低于包络，几乎不受影响；内陆高山不受影响。
    const COAST_SLOPE = 22; // 远包络：平均岸坡（米 / 千米）
    const COAST_REACH = 2.2; // 远包络作用范围（格）
    let sdKernel: any = null;
    function bindCoastSD(instance: any) {
        const exsdKernel = instance && instance.exports;
        // 模块加载成功但导出版本不对齐时走该内核的 JS 兜底（各内核兜底语义不同，统一调 Fallback）。
        if (!exsdKernel || !exsdKernel.memory || ['sd_buffer','sd_prepare','sd_run'].some(n => typeof exsdKernel[n] !== 'function')) { bindCoastSDFallback(); return; }
        sdKernel = exsdKernel;
        registerWasmTrapNoi(exsdKernel, () => { if (sdKernel === exsdKernel) bindCoastSDFallback(); });
    }
    function bindCoastSDFallback() {
        sdKernel = null; // JS 兜底即下方 coastSD 的原两遍倒角距离变换
    }
    let dtKernel: any = null;
    function bindCoastDt(instance: any) {
        const exdtKernel = instance && instance.exports;
        // 模块加载成功但导出版本不对齐时走该内核的 JS 兜底（各内核兜底语义不同，统一调 Fallback）。
        if (!exdtKernel || !exdtKernel.memory || ['dt_buffer','dt_prepare','dt_run'].some(n => typeof exdtKernel[n] !== 'function')) { bindCoastDtFallback(); return; }
        dtKernel = exdtKernel;
        registerWasmTrapNoi(exdtKernel, () => { if (dtKernel === exdtKernel) bindCoastDtFallback(); });
    }
    function bindCoastDtFallback() {
        dtKernel = null; // JS 兜底即 buildCoastDT 内的种子+edt1 原实现
    }
    function buildCoastDTRust(cv: any, n: number, m: number, cy0: number, H: number) {
        if (!dtKernel || !Number.isInteger(n) || n <= 0 || !Number.isInteger(m) || m <= 0 || !cv || cv.length !== n * n || !(H > 0))
            return null;
        const kernel = dtKernel;
        try {
            const { memory, dt_prepare, dt_buffer, dt_run } = kernel;
            if (!dt_prepare(n))
                return null;
            new Float32Array(memory.buffer, dt_buffer(0), n * n).set(cv);
            const rs = new Float64Array(n);
            for (let j = 0; j < n; j++) {
                const y = cy0 + (j + 0.5) / DT_RES, c = Math.max(0.15, Math.cos((0.5 - y / H) * Math.PI));
                rs[j] = c * c;
            }
            new Float64Array(memory.buffer, dt_buffer(2), n).set(rs);
            dt_run();
            return new Float32Array(memory.buffer, dt_buffer(1), m * m).slice();
        } catch (e) { poisonWasmNoi(kernel, () => { if (dtKernel === kernel) bindCoastDtFallback(); }); return null; }
    }
    function coastSDRust(A: any, W: number, H: number, globalH: number, firstRow: number) {
        if (!sdKernel || !Number.isInteger(W) || W <= 0 || !Number.isInteger(H) || H <= 0 || A.length !== W * H)
            return null;
        const kernel = sdKernel;
        try {
            const { memory, sd_prepare, sd_buffer, sd_run } = kernel;
            if (!sd_prepare(W, H, globalH, firstRow))
                return null;
            new Float32Array(memory.buffer, sd_buffer(0), A.length).set(A);
            sd_run();
            return new Float32Array(memory.buffer, sd_buffer(1), A.length).slice();
        } catch (e) { poisonWasmNoi(kernel, () => { if (sdKernel === kernel) bindCoastSDFallback(); }); return null; }
    }
    function coastSD(A: ArrayLike<number>, W: number, H: number, globalH: number = H, firstRow: number = 0): Float32Array {
        let S = CTX.sdCache.get(A);
        if (S)
            return S;
        const SR = coastSDRust(A, W, H, globalH, firstRow);
        if (SR) {
            CTX.sdCache.set(A, SR);
            return SR;
        }
        const N = W * H, INF = 1e9, CAP = 8;
        const edt = (src: any) => {
            const D = new Float32Array(N);
            for (let i = 0; i < N; i++)
                D[i] = src(i) ? 0 : INF;
            const cx = new Float32Array(H);
            for (let y = 0; y < H; y++)
                cx[y] = Math.max(0.15, Math.cos((0.5 - (firstRow + y + 0.5) / globalH) * Math.PI));
            for (let pass = 0; pass < 2; pass++)
                for (let k = 0; k < H; k++) { // 先自上而下、再自下而上；每行先取相邻行，再沿行双向（含经向环绕）传播
                    const y = pass ? H - 1 - k : k, yy = pass ? y + 1 : y - 1, r = y * W, ax = cx[y], dg = Math.sqrt(ax * ax + 1);
                    if (yy >= 0 && yy < H) {
                        const q = yy * W;
                        for (let x = 0; x < W; x++) {
                            const xl = x === 0 ? W - 1 : x - 1, xr = x === W - 1 ? 0 : x + 1;
                            let v = D[r + x], t = D[q + x] + 1;
                            if (t < v)
                                v = t;
                            t = D[q + xl] + dg;
                            if (t < v)
                                v = t;
                            t = D[q + xr] + dg;
                            if (t < v)
                                v = t;
                            D[r + x] = v;
                        }
                    }
                    for (let j = 1; j < 2 * W; j++) {
                        const x = j % W, p = (j - 1) % W, t = D[r + p] + ax;
                        if (t < D[r + x])
                            D[r + x] = t;
                    }
                    for (let j = 2 * W - 2; j >= 0; j--) {
                        const x = j % W, p = (j + 1) % W, t = D[r + p] + ax;
                        if (t < D[r + x])
                            D[r + x] = t;
                    }
                }
            return D;
        };
        const Ds = edt((i: number) => A[i] <= 0), Dl = edt((i: number) => A[i] > 0);
        let B = new Float32Array(N);
        for (let i = 0; i < N; i++)
            B[i] = A[i] > 0 ? Math.min(CAP, Ds[i] - 0.5) : -Math.min(CAP, Dl[i] - 0.5);
        // 轻度模糊一次：消去倒角距离的折角，跨格平滑
        const C = new Float32Array(N);
        for (let y = 0; y < H; y++)
            for (let x = 0; x < W; x++) {
                let s2 = 0, n = 0;
                for (let dy = -1; dy <= 1; dy++) {
                    const yy = y + dy;
                    if (yy < 0 || yy >= H)
                        continue;
                    for (let dx = -1; dx <= 1; dx++) {
                        const w = (dx ? 1 : 2) * (dy ? 1 : 2);
                        s2 += B[yy * W + ((x + dx) % W + W) % W] * w;
                        n += w;
                    }
                }
                C[y * W + x] = s2 / n;
            }
        S = C;
        CTX.sdCache.set(A, S);
        return S;
    }
    // Scratch elevations change between brush tiles. Rebuild their derived
    // coast fields over the sampled rectangle, preserving global latitude and wrap.
    function clearCoastCache(A: object | null | undefined) {
        if (!A) return;
        if (CTX.lastWarpA === A) CTX.lastWarpA = null;
        CTX.tCache.delete(A);
        CTX.proxCache.delete(A);
        CTX.shoreGradeCache.delete(A);
        CTX.rgCache.delete(A);
        CTX.sdCache.delete(A);
        CTX.dtCache.delete(A);
    }
    function prepareCoastPatch(A: any, W: number, H: number, left: number, top: number, width: number, height: number, base?: any) {
        const bottom = Math.min(H, top + height);
        top = Math.max(0, top);
        height = bottom - top;
        width = Math.min(W, width);
        if (height <= 0 || width <= 0)
            return;
        const y0 = Math.max(0, top - 12), y1 = Math.min(H, bottom + 12);
        const lowCos = Math.max(.15, Math.min(Math.sin((y0 + .5) * Math.PI / H), Math.sin((y1 - .5) * Math.PI / H)));
        const margin = Math.ceil(9 / lowCos) + 4, cw = Math.min(W, width + 2 * margin), ch = y1 - y0;
        const x0 = cw === W ? left : left - margin, offset = left - x0, local = new Float32Array(cw * ch);
        const wrap = (x: number) => ((x % W) + W) % W;
        const west = wrap(x0), firstIn = Math.min(cw, W - west);
        for (let y = 0; y < ch; y++) {
            const src = (y0 + y) * W, dst = y * cw;
            local.set(A.subarray(src + west, src + west + firstIn), dst);
            if (firstIn < cw)
                local.set(A.subarray(src, src + cw - firstIn), dst + firstIn);
        }
        CTX.dtCache.delete(A);
        if (CTX.lastWarpA === A) CTX.lastWarpA = null;
        const fields: any[] = [[CTX.tCache, coastT(local)], [CTX.proxCache, coastProx(local, cw, ch)], [CTX.shoreGradeCache, shoreGrade(local, cw, ch)],
            [CTX.rgCache, coastRange(local, cw, ch)], [CTX.sdCache, coastSD(local, cw, ch, H, y0)]];
        const x = wrap(left), first = Math.min(width, W - x);
        for (const [cache, data] of fields) {
            let field = cache.get(A);
            if (!field) {
                const seed = base && cache.get(base);
                field = seed && seed.length === A.length ? seed.slice() : new Float32Array(A.length);
                cache.set(A, field);
            }
            for (let row = 0; row < height; row++) {
                const src = (row + top - y0) * cw + offset, dst = (row + top) * W;
                field.set(data.subarray(src, src + first), dst + x);
                if (first < width)
                    field.set(data.subarray(src + first, src + width), dst);
            }
        }
    }
    // 地形 v2：显示海岸是按 coastWarp2 弯曲后的岸线。近岸地表的高程与离岸距离也在同一弯曲位置取样，
    // 陆地随岸线一起移动——岬角不再一半是贴海面的平地、一半被岸线切成陡坎。离岸两格外不弯曲，连续过渡。
    const posOut = [0, 0];
    function coastPos(A: any, W: number, H: number, x: number, y: number) {
        if (!sea2(A) || CTX.terrainBindings.has(A))
            return null;
        const q = coastWarp2(A, W, H, x, y, SEA_WARP);
        posOut[0] = q[0];
        posOut[1] = Math.min(H - 0.001, Math.max(0.001, q[1]));
        return posOut;
    }
    // 地形 v2 的离岸距离：直接量到「画出来的那条海岸线」（coastSurface 零线）的真实距离。
    // 海岸附近按 16×16 格分块，每格 6×6 个采样点取海陆值，做精确的带符号欧氏距离变换（经向按纬度缩放），块外留 3 格边，
    // 任何一块算出的距离都与相邻块无缝一致。算一次缓存，地图、导出与取点高程共用。
    // 旧做法把「格网海岸的距离」与「岸线附近按坡度估的距离」拼在一起，岸线弯曲或陡岸处两者对不上：
    // 岸边的距离不归零，高程与等高线被岸线截断；岬角上距离忽大忽小，出现台地、陡坎与刮痕。
    // 全球批量取样（河谷谷底估高）时用格网距离的快速估算：不为几百个海岸块逐一求精确距离
    // 湖面场在远离湖的地方没有意义（地图只在离湖 4 格内按它画湖岸）：登记“离湖格数”，求距离时只把真正画成湖的地方当水面
    function setLakeNear(A: any, near: any) { if (A && near)
        CTX.lakeNearOf.set(A, near); }
    function setCoastDistFast(on: boolean) { CTX.distFast = !!on; }
    const DT_TILE = 16, DT_RES = 4, DT_MARGIN = 2.5, DT_MAX = 2.4, DT_KEEP = 1200, DT_BAND = 2.5;
    function edt1(f: Float64Array, n: number, scale2: number, d: Float64Array, v: Int32Array, z: Float64Array) {
        // Felzenszwalb 一维平方距离变换：d[q] = min_p scale2·(q−p)² + f[p]
        let k = 0;
        v[0] = 0;
        z[0] = -Infinity;
        z[1] = Infinity;
        for (let q = 1; q < n; q++) {
            if (f[q] >= 1e20)
                continue;
            if (f[v[k]] >= 1e20) {
                v[k] = q;
                continue;
            }
            let s;
            for (;;) {
                const p = v[k];
                s = ((f[q] + scale2 * q * q) - (f[p] + scale2 * p * p)) / (2 * scale2 * (q - p));
                if (s <= z[k] && k > 0)
                    k--;
                else
                    break;
            }
            if (s <= z[k]) {
                v[k] = q;
                continue;
            }
            k++;
            v[k] = q;
            z[k] = s;
            z[k + 1] = Infinity;
        }
        if (f[v[0]] >= 1e20) {
            for (let q = 0; q < n; q++)
                d[q] = 1e20;
            return;
        }
        k = 0;
        for (let q = 0; q < n; q++) {
            while (z[k + 1] < q)
                k++;
            const p = v[k];
            d[q] = scale2 * (q - p) * (q - p) + f[p];
        }
    }

    function ridgeSampler(WRen: number, HRen: number, seed: number, elevDRen: Float32Array, lake?: Uint8Array) {
        const ridgeWarp = simplex3(seed + 4751);
        // 沿等高线方向扩散两步，抹掉多格台阶的拐角。峰顶、谷底和无坡度处不扩散。
        // 首块只初始化命中的纬度带。B 样条读取中心行前 1 后 2 行，两次扩散各再多读 1 行。
        const ridgeRows = 32, ridgeReady = new Uint8Array(Math.ceil(HRen / ridgeRows));
        let ridgeField: Float32Array | undefined;
        function roundedRidges(v: number): Float32Array {
            const band = Math.floor(Math.max(0, Math.min(HRen - 1, v - 0.5)) / ridgeRows);
            if (ridgeField && ridgeReady[band]) return ridgeField;
            const start = Math.max(0, band * ridgeRows - 1), end = Math.min(HRen, (band + 1) * ridgeRows + 2);
            const top = Math.max(0, start - 2), bottom = Math.min(HRen, end + 2), offset = top * WRen;
            let src: Float32Array = elevDRen.subarray(offset, bottom * WRen);
            for (let pass = 0; pass < 2; pass++) {
                const dst = src.slice();
                for (let y = 1; y < bottom - top - 1; y++) for (let x = 0; x < WRen; x++) {
                    const i = y * WRen + x, z = src[i];
                    if (z <= 450 || lake?.[offset + i]) continue;
                    const l = x ? i - 1 : i + WRen - 1, r = x + 1 < WRen ? i + 1 : i + 1 - WRen;
                    const w = src[l], east = src[r], n = src[i - WRen], s = src[i + WRen];
                    if (z > Math.max(w, east, n, s) || z < Math.min(w, east, n, s)) continue;
                    // 对角邻格也参与估计法线，避免阶梯边缘的梯度只指向横轴或纵轴。
                    const dx = (2*(east-w) + src[r-WRen] + src[r+WRen] - src[l-WRen] - src[l+WRen]) / 8;
                    const dy = (2*(s-n) + src[l+WRen] + src[r+WRen] - src[l-WRen] - src[r-WRen]) / 8;
                    const cross = (src[r + WRen] - src[r - WRen] - src[l + WRen] + src[l - WRen]) / 4;
                    // 沿单位切向 (-dy, dx) 的二阶导数。正则项使近水平地表保持稳定。
                    const bend = (dy * dy * (w + east - 2*z) + dx * dx * (n + s - 2*z) - 2*dx*dy*cross)
                        / (dx * dx + dy * dy + 250 * 250);
                    dst[i] = Math.max(Math.min(w, east, n, s), Math.min(Math.max(w, east, n, s), z + 0.23 * bend));
                }
                src = dst;
            }
            ridgeField ??= new Float32Array(WRen * HRen);
            ridgeField.set(src.subarray((start - top) * WRen, (end - top) * WRen), start * WRen);
            ridgeReady[band] = 1;
            return ridgeField;
        }
        // 在球面上扰动粗格高程的取样位置。只叠加差值，保留岸坡收口、湖面与后续河槽下切。
        // Latitude is shared by the entire scanline, including resumed strips.
        const ridgeRadius = WRen / (2 * Math.PI);
        let ridgeY = NaN, ridgeCos = 0, ridgeZ = 0;
        return (gx: number, gy: number, rawBase?: number): number => {
            if (ridgeY !== gy) {
                const lat = Math.PI * (0.5 - gy / HRen);
                ridgeY = gy;
                ridgeCos = Math.cos(lat);
                ridgeZ = ridgeRadius * Math.sin(lat);
            }
            const lon = gx / ridgeRadius, c = ridgeCos;
            const x = ridgeRadius * c * Math.cos(lon), y = ridgeRadius * c * Math.sin(lon), z = ridgeZ;
            const dx = 0.95 * ridgeWarp(x * .12, y * .12, z * .12) + 0.34 * ridgeWarp(x * .36, y * .36, z * .36);
            const dy = 0.95 * ridgeWarp(x * .12 + 19, y * .12, z * .12) + 0.34 * ridgeWarp(x * .36, y * .36 + 7, z * .36);
            // 沿原方向柔和限幅，避免窄脊跨过半格后改变相邻山谷的位置。
            const distance = Math.sqrt(dx * dx + dy * dy);
            const scale = distance > 0.25 ? (0.25 + 0.13 * Math.tanh((distance - 0.25) / 0.13)) / distance : 1;
            const u = gx + dx * scale, v = gy + dy * scale * Math.min(1, 4 * c);
            const raw = surfaceRaw(elevDRen, WRen, HRen, u, v);
            const round = bspline(roundedRidges(v), WRen, HRen, u, v);
            const base = rawBase ?? surfaceRaw(elevDRen, WRen, HRen, gx, gy);
            return raw + 0.88 * (round - raw) - base;
        };
    }

    // The preparatory worker only receives immutable arrays, never a CoastContext.
    // Natural terrain uses the v2 shore and the same exact grid coordinates as renderBody.
    // The three noise samples depend only on position. Ridge strength still
    // uses the final bank-adjusted elevation in the renderer.
    function mountainInputs(n: (x: number, y: number) => number, j: (x: number, y: number) => number,
        x: number, y: number, out: Float64Array, offset: number): void {
        out[offset] = n(x / 175 + 9, y / 175 - 12);
        out[offset + 1] = 8 * j(x / 65, y / 65) + 1.5 * n(x / 13, y / 13);
        out[offset + 2] = 9 * j(x / 70 + 17, y / 70) + 1.6 * j(x / 14, y / 14);
    }
    interface CoastInputSim {
        seed: number;
        lake: Uint8Array | undefined;
        marine: Float32Array;
        display: Float32Array;
        flat: Float32Array;
        prox: Float32Array;
        grade: Float32Array;
        W: number;
        H: number;
        km: number;
    }
    interface CoastTileSim { x0: number; y0: number; s: number; w: number; h: number; pad?: number }
    interface CoastResultSim { elevation: Float64Array; shore: Float64Array; ridge: Float64Array; mountain: Float64Array }
    function serveCoastTiles(port: {
        onmessage: (event: MessageEvent<CoastInputSim | CoastTileSim>) => void;
        postMessage(value: CoastResultSim, transfer: Transferable[]): void;
    }): void {
        let inputs: CoastInputSim;
        let sampleRidge: ReturnType<typeof ridgeSampler>;
        let n: (x: number, y: number) => number, j: typeof n;
        port.onmessage = ({ data }) => {
            if ('marine' in data) {
                inputs = data;
                n = simplex2Sim(data.seed + 4242);
                j = simplex2Sim(data.seed + 4343);
                sampleRidge = ridgeSampler(data.W, data.H, data.seed, data.display, data.lake);
                CTX.proxCache.set(data.marine, data.prox);
                CTX.shoreGradeCache.set(data.marine, data.grade);
                setFlatMask(data.marine, data.flat);
                setCoastVersion(2);
                setCoastScale(data.km);
                return;
            }
            const { W, H, marine, display, prox } = inputs;
            const { x0, y0, s, w, h } = data;
            const columns = Float64Array.from({ length: w }, (_, i) => x0 + (i + 0.5) * s);
            const rows = surfaceRows(display, W, H, columns);
            const elevation = new Float64Array(w * h), shore = new Float64Array(w * h);
            const ridge = new Float64Array(w * h).fill(NaN);
            const mountain = new Float64Array(s * inputs.km > 1 ? 3 * w * h : 0).fill(NaN);
            for (let py = 0; py < h; py++) {
                const y = y0 + (py + 0.5) * s;
                const row = Math.min(H - 1.001, Math.max(0, y - 0.5)) | 0;
                const raw = rows?.(y);
                for (let px = 0; px < w; px++) {
                    const x = columns[px];
                    const i = py * w + px;
                    const left = coastX(x - 0.5, W) | 0;
                    const right = left + 1 === W ? 0 : left + 1;
                    const a = row * W + left, b = row * W + right;
                    // The renderer uses +/-100 only if all eight cells agree. Use
                    // that same predicate here; the inner four alone are insufficient.
                    const sign = prox[a] >= 1 ? 1 : prox[a] <= -1 ? -1 : 0;
                    const l = row * W + (left ? left - 1 : W - 1);
                    const r = row * W + (right + 1 === W ? 0 : right + 1);
                    const saturated = y >= 0.001 && y <= H - 0.001 && sign && sign * prox[b] >= 1 &&
                        sign * prox[a + W] >= 1 && sign * prox[b + W] >= 1 &&
                        sign * prox[l] >= 1 && sign * prox[r] >= 1 &&
                        sign * prox[l + W] >= 1 && sign * prox[r + W] >= 1;
                    // Saturated ocean is sampled by the renderer's unwarped row path.
                    if (saturated && sign < 0) {
                        shore[i] = -100;
                        elevation[i] = NaN;
                        continue;
                    }
                    // In a saturated land cell with zero flatland displacement,
                    // the coast and ridge both need exactly the same raw height.
                    const flat = inputs.flat;
                    const fixed = saturated && !flat[a] && !flat[b] && !flat[a + W] && !flat[b + W];
                    const q = fixed ? null : elevPos(marine, W, H, x, y);
                    const warped = q && (q[0] !== x || q[1] !== y);
                    elevation[i] = warped ? surfaceRaw(display, W, H, q[0], q[1]) : raw ? raw(px) : surfaceRaw(display, W, H, x, y);
                    if (elevation[i] > 450) ridge[i] = sampleRidge(x, y, warped ? raw?.(px) : elevation[i]);
                    shore[i] = saturated ? 100 : coastSurface(marine, W, H, x, y, true);
                    if (shore[i] > 0 && s * inputs.km > 1) {
                        const u = (x - Math.floor(x / W) * W) * inputs.km;
                        mountainInputs(n, j, u, y * inputs.km, mountain, i * 3);
                    }
                }
            }
            port.postMessage({ elevation, shore, ridge, mountain },
                [elevation.buffer, shore.buffer, ridge.buffer, mountain.buffer]);
        };
    }

    interface CoastQueueSim {
        worker: Worker;
        flat: Float32Array;
        owner: object;
        pad: number;
        ready: Map<CoastTileSim, CoastResultSim>;
        active?: CoastTileSim | undefined;
        timer?: ReturnType<typeof setTimeout>;
    }
    let coastQueueSim: CoastQueueSim | undefined;
    let coastHelpersSim: { spawn(): Worker; regions(owner: object): CoastTileSim[] } | undefined;
    const coastStatsSim = { sent: 0, hits: 0, failed: 0, inputBytes: 0 };
    function enableCoastTiles(spawn: () => Worker, regions: (owner: object) => CoastTileSim[]): void {
        coastHelpersSim = { spawn, regions };
    }
    function stopCoastTiles(): void {
        const queue = coastQueueSim;
        if (!queue) return;
        coastQueueSim = undefined;
        clearTimeout(queue.timer);
        queue.worker.terminate();
    }
    function failCoastTiles(): void {
        coastStatsSim.failed++;
        stopCoastTiles();
        coastHelpersSim = undefined;
    }
    function sendCoastTile(queue: CoastQueueSim, first = false): void {
        if (!coastHelpersSim || queue.active || queue !== coastQueueSim) return;
        const regions = coastHelpersSim.regions(queue.owner);
        // Between deleting the finished job and activating its successor there
        // is no owner. Retain prepared tiles until the new queue is known.
        if (!regions.length) return;
        for (const req of queue.ready.keys()) if (!regions.includes(req)) queue.ready.delete(req);
        if (queue.ready.size >= 2) return;
        const req = regions.find((r, i) => (first || i > 0) && r.pad === regions[0].pad && !queue.ready.has(r));
        if (!req) return;
        const { x0, y0, w, h, s } = req, pad = queue.pad;
        queue.active = req;
        coastStatsSim.sent++;
        try {
            queue.worker.postMessage({ x0: x0 - pad * s, y0: y0 - pad * s, s, w: w + 2 * pad, h: h + 2 * pad });
        } catch { failCoastTiles(); }
    }
    // A second visible job can arrive after the head has already begun.
    // Offer it to the existing worker without polling or restarting a queue.
    function offerCoastTile(): void {
        if (coastQueueSim) sendCoastTile(coastQueueSim);
    }
    function takeCoastTile(owner: object, req: CoastTileSim, pad: number, marine: Float32Array,
        display: Float32Array, flat: Float32Array, W: number, H: number, km: number, seed: number, lake?: Uint8Array): CoastResultSim | undefined {
        if (!coastHelpersSim || !sea2(marine) || CTX.terrainBindings.has(marine) || CTX.surveyedShore.has(marine) ||
            CTX.flatOf.get(marine) !== flat || W * H > 1024 * 1024 || W < 2 || H < 2) return;
        if (coastQueueSim && coastQueueSim.flat !== flat) stopCoastTiles();
        // At regional zoom the current tile has no erosion wait to hide
        // duplicate work. Only prepare successors in a settled queue.
        const regional = req.s * km >= 4.5;
        if (regional && !coastQueueSim && coastHelpersSim.regions(owner).length < 2) return;
        const first = !regional && (!coastQueueSim || coastQueueSim.pad !== pad);
        if (!coastQueueSim) {
            const regions = coastHelpersSim.regions(owner);
            if (regions[0] !== req) return;
            try {
                const worker = coastHelpersSim.spawn();
                const queue: CoastQueueSim = { worker, flat, owner, pad, ready: new Map() };
                coastQueueSim = queue;
                worker.onerror = e => { e.preventDefault(); if (queue === coastQueueSim) failCoastTiles(); };
                worker.onmessageerror = () => { if (queue === coastQueueSim) failCoastTiles(); };
                worker.onmessage = ({ data }: MessageEvent<CoastResultSim>) => {
                    if (queue !== coastQueueSim || !queue.active) return;
                    queue.ready.set(queue.active, data);
                    queue.active = undefined;
                    sendCoastTile(queue);
                };
                const prox = coastProx(marine, W, H), grade = shoreGrade(marine, W, H);
                worker.postMessage({ marine, display, flat, prox, grade, W, H, km, seed, lake } satisfies CoastInputSim);
                coastStatsSim.inputBytes += marine.byteLength + display.byteLength + flat.byteLength + prox.byteLength + grade.byteLength + (lake?.byteLength ?? 0);
            } catch { failCoastTiles(); return; }
        }
        const queue = coastQueueSim;
        queue.owner = owner;
        queue.pad = pad;
        clearTimeout(queue.timer);
        queue.timer = setTimeout(stopCoastTiles, 15000);
        const result = pollCoastTile(req);
        sendCoastTile(queue, first && !result);
        return result;
    }
    // Read only. A delivered tile stays in the bounded queue until the renderer
    // consumes it. Requests are matched by identity, including across cancellations.
    function coastTileState(req: CoastTileSim): 'pending' | 'ready' | undefined {
        if (coastQueueSim?.active === req) return 'pending';
        return coastQueueSim?.ready.has(req) ? 'ready' : undefined;
    }
    function pollCoastTile(req: CoastTileSim): CoastResultSim | undefined {
        const queue = coastQueueSim;
        if (!queue) return;
        const result = queue.ready.get(req);
        queue.ready.delete(req);
        if (result) coastStatsSim.hits++;
        return result;
    }
    function takeCoastStats(): typeof coastStatsSim {
        const result = { ...coastStatsSim };
        coastStatsSim.sent = coastStatsSim.hits = coastStatsSim.failed = coastStatsSim.inputBytes = 0;
        return result;
    }
