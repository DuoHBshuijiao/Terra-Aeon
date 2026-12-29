'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const coreDir = path.join(root, 'site', 'engine', 'core');

function loadCore(files) {
    const G = {
        console,
        Math,
        Number,
        Array,
        Object,
        Map,
        Set,
        WeakMap,
        Float64Array,
        Float32Array,
        Int32Array,
        Uint32Array,
        Int16Array,
        Uint16Array,
        Int8Array,
        Uint8Array,
        Error,
        Date,
        String,
        RegExp,
        JSON,
        ArrayBuffer,
        isFinite,
        isNaN,
        parseInt,
        parseFloat
    };
    G.self = G;
    G.globalThis = G;
    vm.createContext(G);
    for (const f of files) {
        const code = fs.readFileSync(path.join(coreDir, f + '.js'), 'utf8');
        vm.runInContext(code, G, { filename: f + '.js' });
    }
    return G;
}

// Reference linear surface implementation (pre-optimization algorithm) for exact equivalence checks
function referenceSurface(G, P, Hy, landAllowed) {
    const { W, H, elev } = P;
    const lake = Hy.lake;
    const lv = Hy.lakeView || Hy.lakeSoft || lake;
    const rel = Hy.lakeRel;
    const wrap = (x) => ((x % W) + W) % W;
    const index = (x, y) => Math.floor(y) * W + (x >= 0 && x < W ? Math.floor(x) : wrap(Math.floor(x)));
    const physical = (i) => (lake[i] ? 2 : elev[i] > 0 ? (landAllowed && !landAllowed(i) ? 3 : 0) : 1);
    const uniform = new Uint8Array(W * H);
    function noLake(cx, cy) {
        const field = rel || lv;
        const empty = rel ? 300 : 0;
        for (let dy = -3; dy <= 3; dy++) {
            const row = Math.max(0, Math.min(H - 1, cy + dy)) * W;
            for (let dx = -3; dx <= 3; dx++) if (field[row + wrap(cx + dx)] !== empty) return false;
        }
        return true;
    }
    function medium(x, y) {
        if (y < 0 || y >= H) return -1;
        const i = index(x, y);
        const m = physical(i);
        if (m === 3) return 3;
        if (!uniform[i]) {
            uniform[i] = 1;
            const cx = i % W;
            const cy = Math.floor(i / W);
            for (let dy = -2; dy <= 2 && uniform[i] === 1; dy++) {
                const row = Math.max(0, Math.min(H - 1, cy + dy)) * W;
                for (let dx = -2; dx <= 2; dx++) {
                    if (physical(row + wrap(cx + dx)) !== m) {
                        uniform[i] = 2;
                        break;
                    }
                }
            }
            if (uniform[i] === 2 && noLake(cx, cy)) uniform[i] = 3;
        }
        if (uniform[i] === 1) return m;
        const sx = wrap(x - 0.5);
        const sy = Math.max(0, Math.min(H - 1, y - 0.5));
        const xi = Math.floor(sx);
        const yi = Math.floor(sy);
        const xj = (xi + 1) % W;
        const yj = Math.min(H - 1, yi + 1);
        const tx = sx - xi;
        const ty = sy - yi;
        const a = yi * W;
        const b = yj * W;
        const bil = (field) =>
            (field[a + xi] * (1 - tx) + field[a + xj] * tx) * (1 - ty) +
            (field[b + xi] * (1 - tx) + field[b + xj] * tx) * ty;
        const checkLake = uniform[i] === 2;
        const overviewLake = checkLake && (rel ? bil(rel) < 0 : bil(lv) > 0.5);
        if ((overviewLake ? 2 : bil(elev) > 0 ? 0 : 1) !== m) return -1;
        if (checkLake) {
            const detailLake = rel
                ? G.Noise.coastClearance(rel, W, H, x, y) < 0
                : G.Noise.surfaceRaw(lv, W, H, x, y) > 0.5;
            if (detailLake || m === 2) return detailLake && m === 2 ? 2 : -1;
        }
        return (G.Noise.coastClearance(elev, W, H, x, y) > 0 ? 0 : 1) === m ? m : -1;
    }
    const delta = (x) => x - Math.round(x / W) * W;
    function segment(ax, ay, bx, by, m) {
        if (medium(ax, ay) !== m || medium(bx, by) !== m) return false;
        const dx = delta(bx - ax);
        const dy = by - ay;
        const length = Math.hypot(dx, dy);
        const n = Math.max(1, Math.ceil(length * 32));
        let x = Math.floor(ax);
        let y = Math.floor(ay);
        const sx = Math.sign(dx);
        const sy = Math.sign(dy);
        const tx = Math.floor(ax + dx);
        const ty = Math.floor(by);
        if (uniform[index(ax, ay)] === 1 && Math.abs(tx - x) <= 1 && Math.abs(ty - y) <= 1) return true;
        const cellOK = (xx, yy) => yy >= 0 && yy < H && physical(yy * W + wrap(xx)) === m;
        const stepX = dx ? 1 / Math.abs(dx) : Infinity;
        const stepY = dy ? 1 / Math.abs(dy) : Infinity;
        let nextX = dx ? (sx > 0 ? x + 1 - ax : ax - x) * stepX : Infinity;
        let nextY = dy ? (sy > 0 ? y + 1 - ay : ay - y) * stepY : Infinity;
        while (x !== tx || y !== ty) {
            const crossX = x !== tx && (y === ty || nextX <= nextY + 1e-12);
            const crossY = y !== ty && (x === tx || nextY <= nextX + 1e-12);
            if (crossX && crossY && (!cellOK(x + sx, y) || !cellOK(x, y + sy))) return false;
            if (crossX) {
                x += sx;
                nextX += stepX;
            }
            if (crossY) {
                y += sy;
                nextY += stepY;
            }
            if (!cellOK(x, y)) return false;
        }
        const nx = length ? (-0.035 * dy) / length : 0;
        const ny = length ? (0.035 * dx) / length : 0;
        for (let k = 0; k <= n; k++) {
            const px = ax + (dx * k) / n;
            const py = ay + (dy * k) / n;
            if (medium(px, py) !== m) return false;
            if (uniform[index(px, py)] >= 2 && (medium(px + nx, py + ny) !== m || medium(px - nx, py - ny) !== m)) {
                return false;
            }
        }
        return true;
    }
    return { medium, segment };
}

function buildTestTerrain(G, W, H, seed) {
    const N = W * H;
    const elev = new Float32Array(N);
    const lake = new Uint8Array(N);
    const lakeRel = new Float32Array(N).fill(300);
    const rng = G.NoiseCore.mulberry32(seed);
    const n2 = G.NoiseCore.simplex2(seed ^ 0x9e3779b1);
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const i = y * W + x;
            const v = n2(x * 0.08, y * 0.08) * 600 + n2(x * 0.22 + 5, y * 0.22 - 3) * 180;
            elev[i] = v;
        }
    }
    // Carve an inland lake with smooth lakeRel
    for (let y = Math.floor(H * 0.3); y < Math.floor(H * 0.55); y++) {
        for (let x = Math.floor(W * 0.35); x < Math.floor(W * 0.55); x++) {
            const dx = x - W * 0.45;
            const dy = y - H * 0.42;
            const d = Math.hypot(dx, dy) - 5.5;
            const i = y * W + x;
            elev[i] = Math.max(elev[i], 120);
            lakeRel[i] = d * 30;
            if (d < 0) lake[i] = 1;
        }
    }
    return { P: { W, H, elev }, Hy: { lake, lakeRel }, rng };
}

test('the simplex3 envelope covers every skew cell used by coast sign shortcuts', () => {
    // Sort the fractional skew coordinates a >= b >= c by symmetry. The four
    // vertices are 000, 100, 110, 111. Unskewing by I - 11ᵀ/6 cannot enlarge
    // a ball, so each entire subcube stays within radius D of its centre.
    const N = 64, D = Math.sqrt(3) / (2 * N) + 1e-9;
    function bound(u, v, w) {
        const t = (u + v + w) / 6;
        const r = Math.hypot(u - t, v - t, w - t);
        // Gradient length sqrt(2). The radial envelope peaks at sqrt(.6/9).
        const a = Math.max(r - D, Math.min(r + D, Math.sqrt(.6 / 9)));
        return 32 * Math.SQRT2 * a * Math.max(0, .6 - a * a) ** 4;
    }
    let max = 0;
    for (let i = 0; i < N; i++) {
        for (let j = 0; j <= i; j++) {
            for (let k = 0; k <= j; k++) {
                const a = (i + .5) / N, b = (j + .5) / N, c = (k + .5) / N;
                max = Math.max(max, bound(a, b, c) + bound(a - 1, b, c) +
                    bound(a - 1, b - 1, c) + bound(a - 1, b - 1, c - 1));
            }
        }
    }
    assert.ok(max < 1.228, 'simplex3 must stay within the 1.25 navigation bound');
});

test('certified coast signs match full cubic and warped samples, with fallback at uncertain shores', () => {
    const { Noise, NoiseCore } = loadCore(['noise-core', 'noise']);
    const W = 64, H = 32, rng = NoiseCore.mulberry32(7123);
    for (const version of [1, 2]) {
        Noise.setCoastVersion(version);
        for (const lake of [false, true]) {
            const field = Float32Array.from({ length: W * H }, (_, i) => {
                const x = i % W;
                const height = 42 + rng() * 80;
                return x === 18 ? 0.1 : x < 19 || x > 56 ? height : -height;
            });
            if (lake) Noise.setCoastWarp(field, 0.75, 0.4);
            const probe = Noise.coastClearance.signProbe(field, W, H);
            const signs = new Set();
            for (let n = 0; n < 4000; n++) {
                const x = n % 3 ? rng() * W : n % W;
                const y = n % 5 ? rng() * H : n % 2 ? 0 : H - 1e-9;
                const i = Math.floor(y) * W + Math.floor(x);
                const sign = probe(i, x, y);
                signs.add(sign);
                const full = Math.sign(Noise.coastClearance(field, W, H, x, y));
                if (sign) assert.equal(sign, full);
                assert.equal(Math.sign(Noise.coastClearance(field, W, H, x, y, true)), full);
            }
            assert.deepEqual([...signs].sort(), [-1, 0, 1]);
            assert.equal(probe(0, -0.1, 0), 0);
            Noise.withCoastContext(Noise.createCoastContext(), () => assert.equal(probe(0, 0, 0), 0));
        }
    }
    const imported = new Float32Array(W * H).fill(100);
    Noise.bindTerrain(imported, {});
    assert.equal(Noise.coastClearance.signProbe(imported, W, H), null);
});

test('coast certificates reuse a low shelf across cells and reject a mixed patch', () => {
    const { Noise } = loadCore(['noise-core', 'noise']);
    const W = 32, H = 16;
    Noise.setCoastVersion(2);
    const field = Float32Array.from({ length: W * H }, (_, i) => i % W < 16 ? 9 : -9);
    const probe = Noise.coastClearance.signProbe(field, W, H);
    for (const x of [2.75, 3.25, 12.125, 20.25, 21.75, 24.875]) {
        const sign = probe(8 * W + Math.floor(x), x, 8.5);
        assert.equal(sign, x < 16 ? 1 : -1);
        assert.equal(sign, Math.sign(Noise.coastClearance(field, W, H, x, 8.5)));
    }
    assert.equal(probe(8 * W + 16, 16, 8.5), 0);
});

test('quarter-cell certificates separate low shelf edges from the unresolved shore', () => {
    const { Noise } = loadCore(['noise-core', 'noise']);
    Noise.setCoastVersion(2);
    const W = 64;
    const H = 32;
    const field = Float32Array.from({ length: W * H }, (_, i) => (i % W < 32 ? 5 : -5));
    const probe = Noise.coastClearance.signProbe(field, W, H);
    for (const [x0, expected] of [
        [30.5, 1],
        [33.25, -1]
    ]) {
        for (const dx of [0.24999999999, 0, 0.125]) {
            for (const dy of [0, 0.125, 0.24999999999]) {
                const x = x0 + dx;
                const y = 16.25 + dy;
                const sign = probe(16 * W + Math.floor(x), x, y);
                assert.equal(sign, expected);
                assert.equal(sign, Math.sign(Noise.coastClearance(field, W, H, x, y)));
            }
        }
    }
    // Same physical cells, different quarters. Both require a full sample.
    assert.equal(probe(16 * W + 30, 30.75, 16.25), 0);
    assert.equal(probe(16 * W + 33, 33.125, 16.25), 0);
});

test('a bounded coast cache evicts all quarter-cell signs together when cell ids collide', () => {
    const { Noise } = loadCore(['noise-core', 'noise']);
    Noise.setCoastVersion(2);
    const W = 512;
    const H = 256;
    const field = Float32Array.from({ length: W * H }, (_, i) => (i < 65536 ? 100 : -100));
    const probe = Noise.coastClearance.signProbe(field, W, H);
    for (const row of [64, 192, 64]) {
        const i = row * W + 128;
        for (let j = 0; j < 16; j++) {
            const x = 128 + (j % 4) * 0.25;
            const y = row + Math.floor(j / 4) * 0.25;
            const sign = probe(i, x, y);
            assert.equal(sign, row === 64 ? 1 : -1);
            assert.equal(sign, Math.sign(Noise.coastClearance(field, W, H, x, y)));
        }
    }
});

test('patch certificates agree with full samples on uneven shelves and wide polar warps', () => {
    const { Noise, NoiseCore } = loadCore(['noise-core', 'noise']);
    const rng = NoiseCore.mulberry32(51917);
    for (const [W, H] of [[5, 5], [37, 19], [128, 64]]) {
        for (const version of [1, 2]) {
            Noise.setCoastVersion(version);
            for (const amp of [0, .75, 3.25]) {
                const field = Float32Array.from({ length: W * H }, (_, i) => {
                    const x = i % W, y = Math.floor(i / W);
                    const plateau = Math.sin(x * .4) + Math.cos(y * .7) > 0 ? 1 : -1;
                    return rng() < .06 ? (rng() - .5) * 600 : plateau * (.01 + rng() ** 2 * 32);
                });
                if (amp) Noise.setCoastWarp(field, amp, 1.7);
                const probe = Noise.coastClearance.signProbe(field, W, H);
                for (let n = 0; n < 4096; n++) {
                    const x = n % 3 ? rng() * W : n % 2 ? .5 - 1e-12 : W - 1e-12;
                    const y = n % 5 ? rng() * H : n % 2 ? H - 1e-12 : 0;
                    const sign = probe(Math.floor(y) * W + Math.floor(x), x, y);
                    if (sign) assert.equal(sign, Math.sign(Noise.coastClearance(field, W, H, x, y)));
                }
            }
        }
    }
});

test('shore sign shortcuts preserve thresholds, mixed quadrants, seams and poles', () => {
    const { Noise, NoiseCore } = loadCore(['noise-core', 'noise']);
    const W = 32, H = 16, rng = NoiseCore.mulberry32(178);
    const heights = [.70, .93].flatMap(t => [-1e-6, 1e-6].map(d => 25 * Math.atanh(t + d)));
    const offsets = [0, .001, .499, .5, .501, .999];
    for (const version of [1, 2]) {
        Noise.setCoastVersion(version);
        for (const lake of [false, true]) {
            const field = Float32Array.from({ length: W * H }, (_, i) => {
                const x = i % W, y = Math.floor(i / W);
                if (x < 16) return heights[x >> 2] * (y < 8 ? 1 : -1);
                return (x + y) % 2 ? rng() * 300 : -rng() * 300;
            });
            if (lake) Noise.setCoastWarp(field, .85, 1.4);
            const probe = Noise.coastClearance.signProbe(field, W, H);
            for (let i = 0; i < field.length; i++) {
                for (const dx of offsets) for (const dy of offsets) {
                    const x = i % W + dx, y = Math.floor(i / W) + dy;
                    const sign = probe(i, x, y);
                    const full = Math.sign(Noise.coastClearance(field, W, H, x, y));
                    if (sign) assert.equal(sign, full);
                    assert.equal(Math.sign(Noise.coastClearance(field, W, H, x, y, true)), full);
                }
            }
        }
    }
});

test('NavigationOverland.surface matches reference medium() and segment() bit-for-bit across coasts, lakes, dateline, and diagonals', () => {
    const G = loadCore(['noise-core', 'noise', 'navigation-overland']);
    G.Noise.setCoastVersion(2);
    const { P, Hy, rng } = buildTestTerrain(G, 96, 48, 339183796);
    const optSurf = G.NavigationOverland.surface(P, Hy);
    const refSurf = referenceSurface(G, P, Hy);

    // 1) Point-by-point medium() equivalence
    for (let t = 0; t < 2000; t++) {
        const x = rng() * P.W;
        const y = rng() * P.H;
        assert.equal(optSurf.medium(x, y), refSurf.medium(x, y), `medium mismatch at (${x}, ${y})`);
    }

    // 2) Segment equivalence across short, medium, long, dateline-crossing, and diagonal chords
    let trueCount = 0;
    let falseCount = 0;
    for (let t = 0; t < 4000; t++) {
        const ax = rng() * P.W;
        const ay = 1 + rng() * (P.H - 2);
        const span = t % 5 === 0 ? 18 : t % 3 === 0 ? 4 : 1.5;
        const bx = (((ax + (rng() * 2 - 1) * span) % P.W) + P.W) % P.W;
        const by = Math.max(0.5, Math.min(P.H - 0.5, ay + (rng() * 2 - 1) * span));
        const m = t % 3;
        const got = optSurf.segment(ax, ay, bx, by, m);
        const exp = refSurf.segment(ax, ay, bx, by, m);
        assert.equal(got, exp, `segment mismatch #${t}: (${ax},${ay})->(${bx},${by}) m=${m}`);
        if (m === 0) {
            const pair = exp && refSurf.segment(bx, by, ax, ay, 0);
            assert.equal(optSurf.bothLand(ax, ay, bx, by), pair, `both directions #${t}`);
        }
        if (got) trueCount++;
        else falseCount++;
    }
    assert.ok(trueCount > 100 && falseCount > 100, `expected both true (${trueCount}) and false (${falseCount}) segments`);
});

test('military checks share equal samples but retain reverse-only rounding and uniform-start checks', () => {
    const G = loadCore(['noise-core', 'noise', 'navigation-overland']);
    const nav = G.NavigationOverland;
    const P = { W: 12, H: 8, elev: new Float32Array(96).fill(100) };
    const Hy = { lake: new Uint8Array(96) };
    P.elev[3 * P.W] = -1;
    let samples = 0;
    let blockedX = NaN;
    G.Noise.coastClearance = (_field, _w, _h, x) => {
        samples++;
        return x === blockedX ? -1 : 1;
    };
    const s = nav.surface(P, Hy);
    assert.ok(s.segment(0.5, 4.5, 1.5, 4.5, 0) && s.segment(1.5, 4.5, 0.5, 4.5, 0));
    const separate = samples;
    samples = 0;
    assert.ok(s.bothLand(0.5, 4.5, 1.5, 4.5));
    assert.ok(samples < separate * 0.6, `${samples} vs ${separate}`);

    // A diagonal takes 46 steps. One ulp is enough to change a shoreline decision.
    blockedX = 1.5 - 42 / 46;
    assert.notEqual(blockedX, 0.5 + 4 / 46);
    assert.ok(s.segment(0.5, 4.5, 1.5, 5.5, 0));
    assert.equal(s.segment(1.5, 5.5, 0.5, 4.5, 0), false);
    nav.withGeneration(P, Hy, () => {
        assert.equal(s.bothLand(0.5, 4.5, 1.5, 5.5), false);
        assert.ok(s.segment(0.5, 4.5, 1.5, 5.5, 0));
        assert.equal(s.segment(1.5, 5.5, 0.5, 4.5, 0), false);
    });

    // The first direction can take the uniform shortcut without testing any interior sample.
    blockedX = 2.75;
    assert.ok(s.segment(3.5, 4.5, 2.5, 4.5, 0));
    assert.equal(s.bothLand(3.5, 4.5, 2.5, 4.5), false);
});

test('NavigationOverland.surface reduces coastClearance calls on blocked coastal segments and isolates worlds', () => {
    const G = loadCore(['noise-core', 'noise', 'navigation-overland']);
    G.Noise.setCoastVersion(2);
    const t1 = buildTestTerrain(G, 64, 32, 11111);
    const t2 = buildTestTerrain(G, 64, 32, 22222);

    let ccCallsOpt = 0;
    let ccCallsRef = 0;
    const origCC = G.Noise.coastClearance;

    const optSurf = G.NavigationOverland.surface(t1.P, t1.Hy);
    const refSurf = referenceSurface(G, t1.P, t1.Hy);

    const pairs = [];
    for (let k = 0; k < 1500; k++) {
        const ax = t1.rng() * t1.P.W;
        const ay = 1 + t1.rng() * (t1.P.H - 2);
        const bx = (((ax + (t1.rng() * 2 - 1) * 5) % t1.P.W) + t1.P.W) % t1.P.W;
        const by = Math.max(0.5, Math.min(t1.P.H - 0.5, ay + (t1.rng() * 2 - 1) * 5));
        pairs.push([ax, ay, bx, by, k & 1]);
    }

    G.Noise.coastClearance = function () {
        ccCallsOpt++;
        return origCC.apply(this, arguments);
    };
    const optOut = pairs.map(([ax, ay, bx, by, m]) => optSurf.segment(ax, ay, bx, by, m));

    G.Noise.coastClearance = function () {
        ccCallsRef++;
        return origCC.apply(this, arguments);
    };
    const refOut = pairs.map(([ax, ay, bx, by, m]) => refSurf.segment(ax, ay, bx, by, m));
    G.Noise.coastClearance = origCC;

    assert.deepEqual(optOut, refOut);
    assert.ok(
        ccCallsOpt < ccCallsRef,
        `expected fewer coastClearance calls: opt=${ccCallsOpt}, ref=${ccCallsRef}`
    );

    // Cross-world isolation: constructing a second surface does not perturb the first
    const surf2 = G.NavigationOverland.surface(t2.P, t2.Hy);
    assert.equal(typeof surf2.segment(10.5, 10.5, 12.5, 11.5, 0), 'boolean');
    const optOutAgain = pairs.map(([ax, ay, bx, by, m]) => optSurf.segment(ax, ay, bx, by, m));
    assert.deepEqual(optOutAgain, refOut);
});

test('generation shares directed land edges across planners only for the same immutable inputs', () => {
    const G = loadCore(['noise-core', 'noise', 'navigation-overland']);
    const nav = G.NavigationOverland;
    const P = { W: 12, H: 8, elev: new Float32Array(96).fill(100) };
    const Hy = { lake: new Uint8Array(96) };
    P.elev[2 * P.W + 4] = -1; // force detailed shoreline sampling
    const edge = [4.5, 4.5, 5.5, 4.5, 0];
    let samples = 0;
    G.Noise.coastClearance = (_field, _w, _h, x, y) => {
        samples++;
        return x === 4.5 && y === 3.5 ? -1 : 1;
    };
    const query = () => nav.surface(P, Hy).segment(...edge);
    const blocked = () => nav.surface(P, Hy).segment(4.5, 4.5, 4.5, 3.5, 0);
    const fresh = (fn) => {
        const before = samples;
        const result = fn();
        assert.ok(samples > before);
        return result;
    };
    G.Noise.setCoastVersion(2);
    nav.withGeneration(P, Hy, () => {
        assert.equal(fresh(query), true);
        const first = samples;
        assert.equal(query(), true);
        assert.equal(samples, first);
        assert.equal(fresh(blocked), false);
        const second = samples;
        assert.equal(blocked(), false);
        assert.equal(samples, second);
        fresh(() => nav.surface(P, Hy).segment(5.5, 4.5, 4.5, 4.5, 0));
        fresh(() => nav.surface(P, Hy).segment(4.5, 4.5, 5.50000001, 4.5, 0));
        fresh(() => nav.surface({ ...P }, Hy).segment(...edge));
        fresh(() => nav.surface(P, { ...Hy }).segment(...edge));
        assert.equal(nav.surface(P, Hy, () => false).segment(...edge), false);
        assert.equal(nav.surface(P, Hy).segment(4.5, 4.5, 5.5, 4.5, 1), false);
        G.Noise.setCoastVersion(1);
        fresh(query);
        G.Noise.setCoastVersion(2);
        assert.throws(() => nav.withGeneration(P, Hy, () => {
            fresh(query);
            throw new Error('interrupted');
        }), /interrupted/);
        const nested = samples;
        assert.equal(query(), true);
        assert.equal(samples, nested);
    });
    fresh(query);
    nav.withGeneration(P, Hy, () => fresh(query));
    Hy.lake[4 * P.W + 5] = 1;
    assert.equal(nav.withGeneration(P, Hy, query), false);
});

test('shared land edges match uncached checks in all eight directions including the dateline', () => {
    const G = loadCore(['noise-core', 'noise', 'navigation-overland']);
    const nav = G.NavigationOverland;
    const { P, Hy } = buildTestTerrain(G, 32, 16, 12345);
    for (const version of [1, 2]) {
        G.Noise.setCoastVersion(version);
        const reference = nav.surface(P, Hy);
        const cases = [];
        for (let y = 0.5; y < P.H; y++) {
            for (let x = 0.5; x < P.W; x++) {
                for (let dy = -1; dy <= 1; dy++) {
                    for (let dx = -1; dx <= 1; dx++) {
                        const args = [x, y, x + dx, y + dy, 0];
                        cases.push([args, reference.segment(...args)]);
                    }
                }
            }
        }
        nav.withGeneration(P, Hy, () => {
            for (let pass = 0; pass < 2; pass++) {
                const surface = nav.surface(P, Hy);
                for (const [args, want] of cases) assert.equal(surface.segment(...args), want, args.join(','));
                cases.reverse();
            }
        });
    }
});
