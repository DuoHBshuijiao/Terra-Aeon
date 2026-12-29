// Distances are in physical metres from the shared standing-water contour.
// A two-pass chamfer sweep propagates the nearest bank's habitat as well.
// R signed distance, G rock + sea bit, B mud, A mangrove suitability.
const sat = (a) => Math.max(0, Math.min(1, a));
function ramp(a, b, x) {
    const u = sat((x - a) / (b - a));
    return u * u * (3 - 2 * u);
}

// Interpolate climate over land only. Ocean cells in the global ecology
// atlas have id 255 and should not terminate vegetation at a grid boundary.
function rainforest(terrain, x, y) {
    const { width, height, ecology } = terrain;
    if (!ecology || ecology.length !== width * height * 2) return 0;
    const x0 = Math.floor(x - 0.5), y0 = Math.floor(y - 0.5);
    const u = x - 0.5 - x0, v = y - 0.5 - y0;
    let land = 0, humid = 0;
    for (let j = 0; j < 4; j++) {
        const row = Math.min(height - 1, Math.max(0, y0 + (j >> 1)));
        const col = ((x0 + (j & 1)) % width + width) % width;
        const k = 2 * (row * width + col);
        const id = ecology[k];
        if (id === 255) continue;
        const weight = (j & 1 ? u : 1 - u) * (j < 2 ? 1 - v : v);
        land += weight;
        if (id === 10 || id === 11) humid += weight * ramp(0.04, 0.46, ecology[k + 1] / 255);
    }
    return humid / Math.max(0.05, land);
}

export function* littoralSteps(terrain, spec, grid, dx, dy, banks) {
    const { width: w, rows: h } = spec;
    const { water, elevation } = grid;
    const n = w * h, limit = Math.max(104, 4 * Math.max(dx, dy), spec.town ? 12 * dy : 0);
    const distance = new Float32Array(n).fill(limit);
    const labels = new Uint8Array(n * 4);
    const diagonal = Math.hypot(dx, dy);
    const rx = Math.max(1, Math.round(48 / dx)), ry = Math.max(1, Math.round(48 / dy));
    const index = (x, y) => Math.max(0, Math.min(h - 1, y)) * w + Math.max(0, Math.min(w - 1, x));
    // Use the grade above the local water surface, not above sea level
    // (high lakes can have gently sloping beaches too).
    function edge(a, b, step) {
        if ((water[a] === 255) === (water[b] === 255)) return;
        const wet = water[a] === 255 ? a : b;
        const level = elevation[wet], marine = level <= 0;
        const x = wet % w, y = Math.floor(wet / w);
        let grade = 0, channel = 0, count = 0;
        for (let j = -1; j <= 1; j++) {
            for (let i = -1; i <= 1; i++) {
                if (!i && !j) continue;
                const k = index(x + i * rx, y + j * ry);
                if (water[k] === 255) continue;
                count++;
                grade = Math.max(grade, (elevation[k] - level) / Math.hypot(i * rx * dx, j * ry * dy));
                if (water[k] || banks?.[4 * k + 2] > 32) channel = 1;
            }
        }
        const humid = marine ? rainforest(terrain, spec.x0 + x * spec.stepX, spec.y0 + y * spec.step) : 0;
        const flat = 1 - ramp(0.018, 0.066, grade);
        const rock = ramp(0.09, 0.25, grade);
        const mangrove = flat * humid;
        const mud = Math.max(mangrove, flat * Math.max(channel, marine ? ramp(4, 6, count) : 0));
        for (let j = 0; j < 2; j++) {
            const k = j ? b : a;
            if (step * 0.5 > distance[k]) continue;
            distance[k] = step * 0.5;
            labels[k * 4 + 1] = (marine ? 128 : 0) + Math.round(127 * rock);
            labels[k * 4 + 2] = Math.round(255 * mud);
            labels[k * 4 + 3] = Math.round(255 * mangrove);
        }
    }
    function relax(i, j, cost) {
        const d = distance[j] + cost;
        if (d >= distance[i]) return;
        distance[i] = d;
        labels[i * 4 + 1] = labels[j * 4 + 1];
        labels[i * 4 + 2] = labels[j * 4 + 2];
        labels[i * 4 + 3] = labels[j * 4 + 3];
    }
    for (let y = 0; y < h; y++) {
        if (!(y & 7)) yield;
        for (let x = 0, i = y * w; x < w; x++, i++) {
            if (x) edge(i - 1, i, dx);
            if (y) edge(i - w, i, dy);
        }
    }
    for (const dir of [1, -1]) {
        for (let t = 0; t < n; t++) {
            if (!(t & 2047)) yield;
            const i = dir === 1 ? t : n - 1 - t;
            const j = i - w * dir, col = t % w;
            if (col) relax(i, i - dir, dx);
            if (t < w) continue;
            relax(i, j, dy);
            if (col) relax(i, j - dir, diagonal);
            if (col < w - 1) relax(i, j + dir, diagonal);
        }
    }
    const signed = (i) => (water[i] === 255 ? -distance[i] : distance[i]);
    // Separable binomial filter on distances (never on final colours).
    // It rounds off the square staircase left by a diagonal binary edge.
    const horizontal = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        if (!(i & 2047)) yield;
        const col = i % w;
        horizontal[i] = col < 2 || col >= w - 2 ? signed(i) :
            (6*signed(i)+4*(signed(i-1)+signed(i+1))+signed(i-2)+signed(i+2))/16;
    }
    // Round grid corners without moving a sample to the opposite side.
    // Low-pass habitat across the bank to avoid stripes from seed ownership.
    const pixels = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
        if (!(i & 2047)) yield;
        const x = i % w, y = Math.floor(i / w);
        const l = x ? i - 1 : i, r = x < w - 1 ? i + 1 : i;
        const u = y ? i - w : i, d = y < h - 1 ? i + w : i;
        const z = y < 2 || y >= h - 2 ? horizontal[i] :
            (6*horizontal[i]+4*(horizontal[u]+horizontal[d])+horizontal[u-w]+horizontal[d+w])/16;
        const value = Math.round(127.5 * (1 + z / limit));
        pixels[4 * i] = water[i] === 255 ? Math.min(127, value) : Math.max(128, value);
        pixels[4 * i + 1] = labels[4 * i + 1];
        for (let k = 2; k <= 3; k++) {
            pixels[4 * i + k] = Math.round((4 * labels[4 * i + k] + labels[4 * l + k] +
                labels[4 * r + k] + labels[4 * u + k] + labels[4 * d + k]) / 8);
        }
    }
    return { pixels, limit };
}

export function sampleLittoral(surface, x, y, out = {}) {
    if (!surface.littoral) return null;
    const { pixels, limit } = surface.littoral;
    const { width, rows } = surface.spec;
    if (!(x >= 0 && x <= width - 1 && y >= 0 && y <= rows - 1)) return null;
    const i = Math.min(width - 2, Math.floor(x)), j = Math.min(rows - 2, Math.floor(y));
    const u = x - i, v = y - j;
    const k = 4 * (i + j * width), q = k + width * 4;
    function read(c) {
        return ((1 - v) * (pixels[k + c] * (1 - u) + pixels[k + c + 4] * u) +
            v * (pixels[q + c] * (1 - u) + pixels[q + c + 4] * u));
    }
    out.distance = (read(0) / 127.5 - 1) * limit;
    const kind = Math.round(read(1));
    out.marine = kind >= 128 ? 1 : 0;
    out.rock = (kind & 127) / 127;
    out.mud = read(2) / 255;
    out.mangrove = read(3) / 255;
    return out;
}
