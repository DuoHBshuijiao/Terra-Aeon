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
        if (got) trueCount++;
        else falseCount++;
    }
    assert.ok(trueCount > 100 && falseCount > 100, `expected both true (${trueCount}) and false (${falseCount}) segments`);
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
