// Wind-deposited surface above the P2 bed. Sample on the same geographic
// lattice before road grading, collision, normal generation and horizon scans.
// No recursive noise per level, and no edits to the worker or saved world.
const tau = Math.PI * 2;
function ease(x) {
    x = Math.min(1, Math.max(0, x));
    return x * x * (3 - 2 * x);
}
function slip(phase) {
    // Longer windward slope, a sharp brink and a shorter lee face.
    const t = phase - Math.floor(phase);
    const x = t < 0.7 ? t / 0.7 : (1 - t) / 0.3;
    return x * x * (1.7 - 0.7 * x);
}
export function windRelief(a, b, sand, gravel, ice) {
    const bend = Math.sin(b * 0.015 + a * 0.003) + 0.44 * Math.sin(a * 0.019 - b * 0.023);
    const field = 0.52 + 0.23 * Math.cos(b * 0.007 + bend) + 0.24 * Math.sin(a * 0.01 + bend);
    const crest = slip(a / 147 + 0.39 * bend + 0.075 * Math.sin(b / 12));
    const spur = slip(a / 78 - b / 206 - 0.22 * bend + 0.17 * Math.sin(a / 32 + b / 67));
    const ridge = Math.max(crest, spur * (0.82 - 0.4 * field));
    const gravelFan = (0.28 + field) * (0.82 + 0.55 * Math.sin(b * 0.085 + bend) + 0.25 * Math.cos(a * 0.22));
    const drift = (0.25 + 0.75 * field) * slip(a / 52 + 0.12 * bend + 0.07 * Math.sin(b / 8));
    return sand * (3.5 + 10 * field) * ridge + gravel * gravelFan + ice * (2.3 * drift + 0.62 * ridge);
}
export function* windformSteps(terrain, spec, grid) {
    const { width: w, height: h, ecology, radiusKm, seed } = terrain;
    if (!ecology || ecology.length !== 2 * w * h) return;
    const { width, rows, step, stepX = step, x0, y0 } = spec;
    const radius = radiusKm * 1000;
    const span = (step * Math.PI * radius) / h;
    if (!(span < 64)) return;
    const { elevation, water, channels } = grid;
    const ratio = Math.sqrt((channels?.length || 0) / (width * rows));
    const phase = ((seed || 0) & 65535) * 0.17;
    const attenuation = ease((64 - span) / 46);
    let output;
    for (let j = 0; j < rows; j++) {
        if ((j & 15) === 0) yield;
        const y = y0 + j * step;
        const lat = Math.PI * (0.5 - y / h);
        const cy = Math.cos(lat) * radius,
            sy = Math.sin(lat) * radius;
        const iy = Math.floor(y - 0.5),
            v = y - 0.5 - iy;
        const top = Math.max(0, iy) * w,
            bottom = Math.min(h - 1, iy + 1) * w;
        column: for (let i = 0; i < width; i++) {
            const k = j * width + i;
            if (water[k] || elevation[k] <= 5) continue;
            const x = x0 + i * stepX;
            const ix = Math.floor(x - 0.5),
                u = x - 0.5 - ix;
            const left = ((ix % w) + w) % w,
                right = (left + 1) % w;
            let sand = 0,
                gravel = 0,
                ice = 0;
            for (let c = 0; c < 4; c++) {
                const id = ecology[2 * ((c & 1 ? right : left) + (c > 1 ? bottom : top))];
                const weight = (c & 1 ? u : 1 - u) * (c > 1 ? v : 1 - v);
                if (id === 8) sand += weight;
                if (id === 7) gravel += weight;
                if (id === 0) ice += weight;
            }
            if (!(sand + gravel + ice > 0.001)) continue;
            // Any subcell carrying a stream protects its parent sample,
            // even when the thalweg misses the centre of a wide DEM cell.
            for (let v = 0; v < ratio; v++) {
                const first = ((j * ratio + v) * width + i) * ratio;
                for (let u = 0; u < ratio; u++) if (channels[first + u]) continue column;
            }
            const lon = tau * (x / w - 0.5);
            const px = cy * Math.cos(lon),
                pz = -cy * Math.sin(lon);
            const a = px * 0.71 + pz * 0.56 + sy * 0.43 + phase;
            const b = sy * 0.88 - pz * 0.47 - phase;
            const rise = windRelief(a, b, sand, gravel, ice) * attenuation * ease((elevation[k] - 5) / 34);
            output ??= elevation.slice();
            output[k] += rise;
        }
    }
    if (output) grid.elevation = output;
}
