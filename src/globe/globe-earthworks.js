import { roadWindow, roadRadius } from './globe-roads.js';

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const delta = (x, w) => x - w * Math.round(x / w);
const ease = (t) => t * t * (3 - 2 * t);

// Crown fades at the running edge. A shallow drain belongs outside
// the shoulder, only on the level or uphill side of a cut. Coarse grids
// cannot resolve it and must not excavate a whole hillside.
export function ruralProfile(offset, bed, shoulder, rise, cell) {
    const fine = 1 - ease(clamp((cell - 0.75) / 2.25, 0, 1));
    if (!fine) return 0;
    if (offset < bed) return fine * Math.min(0.095, bed * 0.022) * (1 - (offset / bed) ** 2);
    const t = (offset - bed) / shoulder;
    const channel = 1 - ease(clamp(Math.abs(t - 0.39) / 0.32, 0, 1));
    return -fine * channel * ease(clamp(1 + rise * 4, 0, 1)) * Math.min(0.31, 0.055 * shoulder);
}

// Road and building cuts are local to the render DEM. Never write back to
// the world simulation or recompute them for a lighting/season change.
export function earthworks(terrain, spec, grid, network, city, preserve = false) {
    if (!network?.W || !network.H || (!city && !network.roads)) return;
    const { width: cols, rows, step, stepX } = spec;
    const { W, H } = network,
        radius = terrain.radiusKm * 1000;
    const mx = (stepX * W) / terrain.width,
        my = (step * H) / terrain.height;
    const gx = (spec.x0 * W) / terrain.width,
        gy = (spec.y0 * H) / terrain.height;
    const cx = gx + mx * (cols - 1) * 0.5,
        cy = gy + my * (rows - 1) * 0.5;
    const f = city?.frame || {
        originX: cx,
        originY: cy,
        metresX: ((2 * Math.PI * radius) / W) * Math.max(0.05, Math.sin((Math.PI * cy) / H)),
        metresY: (Math.PI * radius) / H
    };
    const dx = mx * f.metresX,
        dy = my * f.metresY,
        cell = Math.max(dx, dy);
    if (!(dx > 0 && dy > 0 && cell < 46)) return;
    const x0 = delta(gx - f.originX, W) * f.metresX,
        y0 = (gy - f.originY) * f.metresY;
    const x1 = x0 + dx * (cols - 1),
        y1 = y0 + dy * (rows - 1);
    const range = Math.max(Math.abs(x0), Math.abs(y0), Math.abs(x1), Math.abs(y1)) + 100;
    if (!Number.isFinite(range)) return;
    const segments = roadWindow(network, f, range, city);
    if (!segments.length && !city?.details?.length) return;
    const { elevation: z, water } = grid;
    const n = cols * rows;
    // Blend all targets against the unchanged survey. Crossroads must not
    // inherit the order in which road classes happen to have been visited.
    const target = new Float32Array(n),
        weight = new Float32Array(n),
        priority = new Float32Array(n);
    // The worker can return a supersampled channel mask separately from standing
    // water. Exclude road cuts over those stream beds as well as lake cells.
    const ratio = Math.sqrt((grid.channels?.length || 0) / n);
    const fine = Number.isInteger(ratio) && ratio > 0 && ratio <= 8 ? grid.channels : null;
    function river(i, j) {
        const stride = cols * ratio;
        const first = (j * stride + i) * ratio;
        for (let y = first; y < first + ratio * stride; y += stride)
            for (let x = y; x < y + ratio; x++) if (fine[x]) return true;
        return false;
    }
    const resolution = 1 - ease(clamp((cell - 20) / 26, 0, 1));
    let roads = 0,
        pads = 0;
    function sample(x, y) {
        const u = clamp((x - x0) / dx, 0, cols - 1),
            v = clamp((y - y0) / dy, 0, rows - 1);
        const i = Math.min(cols - 2, Math.floor(u)),
            j = Math.min(rows - 2, Math.floor(v)),
            k = j * cols + i;
        const a = u - i,
            b = v - j;
        if (water[k] || water[k + 1] || water[k + cols] || water[k + cols + 1]) return NaN;
        return (z[k] * (1 - a) + z[k + 1] * a) * (1 - b) + (z[k + cols] * (1 - a) + z[k + cols + 1] * a) * b;
    }
    // The same capsule brush represents a road section or a narrow building pad.
    // Scan one row at a time, bounding even a coast-to-coast diagonal to its verge.
    function cut(x, y, vx, vy, r, road, level) {
        const len = Math.hypot(vx, vy),
            tx = len ? vx / len : 1,
            ty = len ? vy / len : 0;
        const shoulder = Math.max(3.5, r * 0.85, cell * 1.15),
            span = r + shoulder;
        const bottom = Math.max(1, Math.ceil((Math.min(y, y + vy) - span - y0) / dy));
        const top = Math.min(rows - 2, Math.floor((Math.max(y, y + vy) + span - y0) / dy));
        const left = Math.min(x, x + vx) - span,
            right = Math.max(x, x + vx) + span;
        if (bottom > top || left > x1 || right < x0) return;
        const reach = ty ? span / Math.abs(ty) : Infinity;
        const grade = Math.max(6, cell * 1.4);
        for (let j = bottom; j <= top; j++) {
            const py = y0 + j * dy - y,
                hit = ty ? x + (tx * py) / ty : x;
            const start = Math.max(1, Math.ceil((Math.max(left, hit - reach) - x0) / dx));
            const end = Math.min(cols - 2, Math.floor((Math.min(right, hit + reach) - x0) / dx));
            for (let i = start; i <= end; i++) {
                const k = j * cols + i;
                if (water[k]) continue;
                const px = x0 + i * dx - x,
                    along = clamp(px * tx + py * ty, 0, len);
                const dist = Math.hypot(px - along * tx, py - along * ty);
                const bed = road ? roadRadius(road, along / len) : r;
                if (dist >= bed + shoulder) continue;
                let height = level;
                if (road) {
                    const u = x + tx * along,
                        v = y + ty * along;
                    const mid = sample(u, v);
                    if (!Number.isFinite(mid)) continue;
                    const a = sample(u - grade * tx, v - grade * ty),
                        b = sample(u + grade * tx, v + grade * ty);
                    height = Number.isFinite(a + b) ? (a + 2 * mid + b) * 0.25 : mid;
                    if (!road.town) {
                        height += ruralProfile(dist, bed, shoulder, z[k] - height, cell);
                    }
                }
                const w = 1 - ease(clamp((dist - bed) / shoulder, 0, 1));
                const importance = w * w * (road ? 3 : 1);
                target[k] += height * importance;
                weight[k] += importance;
                priority[k] = Math.max(priority[k], w);
            }
        }
    }
    for (const s of segments) {
        if (s.bridge || !(s.length > 0.04)) continue;
        const r = Math.max(roadRadius(s, 0), roadRadius(s, 0.5), roadRadius(s, 1));
        if (
            Math.min(s.x, s.x + s.dx) > x1 + r + 2 * cell + 10 ||
            Math.max(s.x, s.x + s.dx) < x0 - r - 2 * cell - 10 ||
            Math.min(s.y, s.y + s.dy) > y1 + r + 2 * cell + 10 ||
            Math.max(s.y, s.y + s.dy) < y0 - r - 2 * cell - 10
        )
            continue;
        cut(s.x, s.y, s.dx, s.dy, r, s, 0);
        roads++;
    }
    // Fit terraces to occupied wings, not the bounding square of a city.
    // Leave gardens, courtyards, steep surrounding hills and riverbeds intact.
    for (const d of city?.details || []) {
        const p = d.parts;
        if (!p) continue;
        for (let k = 0; k + 7 < p.length; k += 8) {
            const x = (p[k] + p[k + 4]) * 0.5,
                y = (p[k + 1] + p[k + 5]) * 0.5;
            if (x < x0 - 100 || x > x1 + 100 || y < y0 - 100 || y > y1 + 100) continue;
            const zc = sample(x, y);
            if (!Number.isFinite(zc)) continue;
            let ax = p[k + 2] - p[k],
                ay = p[k + 3] - p[k + 1];
            const bx = p[k + 6] - p[k],
                by = p[k + 7] - p[k + 1];
            let a = Math.hypot(ax, ay),
                b = Math.hypot(bx, by);
            if (a < b) {
                [a, b] = [b, a];
                ax = bx;
                ay = by;
            }
            if (!(b > 1)) continue;
            const r = b * 0.5 + 0.6,
                length = Math.max(0, 1 - b / a);
            cut(x - ax * length * 0.5, y - ay * length * 0.5, ax * length, ay * length, r, null, zc);
            pads++;
        }
    }
    let changed = 0,
        peak = 0;
    const limit = Math.min(5, 2.5 + cell * 0.12);
    for (let j = 1; j < rows - 1; j++)
        for (let i = 1; i < cols - 1; i++) {
            const k = j * cols + i;
            if (!weight[k]) continue;
            const edge = ease(Math.min(1, Math.min(j, rows - 1 - j, i, cols - 1 - i) / 8));
            const diff = clamp(target[k] / weight[k] - z[k], -limit, limit);
            const change = diff * priority[k] * resolution * edge;
            if (Math.abs(change) < 0.001) continue;
            if (fine && river(i, j)) continue;
            // Copy only on the first actual change. The natural layer can then
            // be shared by the atlas and the globe without a full second DEM.
            if (preserve && !changed) grid.elevation = z.slice();
            grid.elevation[k] = Math.max(0, z[k] + change);
            changed++;
            peak = Math.max(peak, Math.abs(change));
        }
    return { roads, pads, changed, peak };
}
