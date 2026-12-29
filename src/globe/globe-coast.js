import { finishWork } from './globe-work.js';
// Local shorelines belong to the world that produced the layout. Retain no
// references to layouts, workers, buildings or offscreen editor canvases.
const worlds = new WeakMap();
// Most towns need ~1.3 MiB. Keep the latest survey even at the maximum
// canal mask size under critical memory pressure.
function trim(world, pressure) {
    const limit = pressure === 'critical' ? 4 : pressure === 'low' ? 8 : 24;
    while (world.ports.size > limit || world.bytes > limit * 1024 * 1024) {
        const oldest = world.ports.values().next().value;
        world.bytes -= oldest.bytes;
        world.ports.delete(oldest.id);
        world.version++;
    }
}
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const smooth = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const wrap = (x, w) => x - w * Math.round(x / w);

// Match TownView's nonzero fill, including oppositely wound island rings.
// Construct a scanline list just once per town, at the source DEM spacing.
function raster(rings, n, half) {
    const lines = Array.from({ length: n }, () => []);
    const k = (n - 1) / (2 * half);
    for (const { kind, pts } of rings) {
        if (kind === 4 || !(pts?.length >= 6)) continue;
        for (let i = 0, j = pts.length - 2; i < pts.length; j = i, i += 2) {
            const x = (pts[j] + half) * k,
                y = (pts[j + 1] + half) * k;
            const dx = (pts[i] - pts[j]) * k,
                dy = (pts[i + 1] - pts[j + 1]) * k;
            if (!dy) continue;
            const end = Math.min(n, Math.ceil(Math.max(y, y + dy)));
            for (let row = Math.max(0, Math.ceil(Math.min(y, y + dy))); row < end; row++) {
                lines[row].push({ x: x + ((row - y) * dx) / dy, wind: Math.sign(dy) });
            }
        }
    }
    const mask = new Int8Array(n * n).fill(1);
    const first = new Uint16Array(n).fill(n),
        last = new Uint16Array(n);
    for (let y = 0; y < n; y++) {
        const list = lines[y].sort((a, b) => a.x - b.x);
        let start = 0,
            winding = 0;
        for (const edge of list) {
            const stop = clamp(Math.ceil(edge.x), 0, n);
            if (winding && start < stop) {
                mask.fill(-1, y * n + start, y * n + stop);
                first[y] = Math.min(first[y], start);
                last[y] = stop;
            }
            start = stop;
            winding += edge.wind;
        }
    }
    return { wet: mask, first, last };
}

// Signed chamfer distance in half-cell units. Saturate away from the shore.
// One byte per sample, with the zero crossing midway between wet/dry sites.
function distance(mask, n) {
    const d = new Int8Array(mask.length).fill(127);
    for (let pass = 0; pass < 2; pass++) {
        const sx = pass ? -1 : 1;
        const sy = sx * n;
        const first = pass ? mask.length - 1 : 0;
        for (let x = 1, k = first + sx; x < n; x++, k += sx)
            d[k] = mask[k] === mask[k - sx] ? Math.min(d[k], d[k - sx] + 2) : 1;
        for (let y = 1; y < n; y++) {
            const begin = first + y * sy;
            d[begin] = mask[begin] === mask[begin - sy] ? Math.min(d[begin], d[begin - sy] + 2) : 1;
            for (let x = 1, k = begin + sx; x < n; x++, k += sx) {
                if (mask[k] !== mask[k - sx] || mask[k] !== mask[k - sy]) d[k] = 1;
                else if (d[k - sx] !== 127 || d[k - sy] !== 127)
                    d[k] = Math.min(
                        d[k],
                        d[k - sx] + 2,
                        d[k - sy] + 2,
                        d[k - sx - sy] + 3,
                        x + 1 < n ? d[k + sx - sy] + 3 : 127
                    );
            }
        }
    }
    for (let k = 0; k < mask.length; k++) d[k] *= mask[k];
    return d;
}

function sample(d, n, u, v) {
    const x = clamp(u, 0, 1) * (n - 1),
        y = clamp(v, 0, 1) * (n - 1);
    const i = Math.min(n - 2, Math.floor(x)),
        j = Math.min(n - 2, Math.floor(y)),
        k = j * n + i;
    const tx = x - i,
        ty = y - j;
    return (d[k] * (1 - tx) + d[k + 1] * tx) * (1 - ty) + (d[k + n] * (1 - tx) + d[k + n + 1] * tx) * ty;
}

export function coastBytes(terrain) {
    return worlds.get(terrain)?.bytes || 0;
}

export function coastVersion(terrain) {
    return worlds.get(terrain)?.version ?? 0;
}

// TownView draws some channels as variable-width centre lines, separately
// from the ocean polygon. Keep their absolute height even in a port.
function ribbon(line) {
    const pts = new Float32Array((4 * line.length) / 3);
    for (let i = 0; i < line.length; i += 3) {
        const a = Math.max(0, i - 3),
            b = Math.min(line.length - 3, i + 3);
        const dx = line[b] - line[a],
            dy = line[b + 1] - line[a + 1];
        const width = line[i + 2] / (2 * Math.hypot(dx, dy) || 1);
        const j = (2 * i) / 3;
        pts[j] = line[i] - dy * width;
        pts[j + 1] = line[i + 1] + dx * width;
        pts[pts.length - j - 2] = line[i] + dy * width;
        pts[pts.length - j - 1] = line[i + 1] - dx * width;
    }
    return { kind: 3, pts };
}

export function townWaterRings(skeleton) {
    const ribbons = skeleton?.siteGeo ? [] : (skeleton?.rivers || []).filter((r) => r.length >= 6).map(ribbon);
    for (const stream of skeleton?.creeks || []) {
        if (stream.length < 6) continue;
        ribbons.push(ribbon(stream));
    }
    for (const moat of skeleton?.fort?.moats || []) {
        if (!moat.water || moat.pts.length < 4) continue;
        const path = [];
        for (let j = 0; j < moat.pts.length; j += 2) path.push(moat.pts[j], moat.pts[j + 1], moat.w);
        if (moat.closed !== false) path.push(path[0], path[1], moat.w);
        ribbons.push(ribbon(path));
    }
    return [...(skeleton?.water || []), ...ribbons];
}

// Positive on dry land. This shares the exact survey used by the terrain,
// including small islands and the separate freshwater mask in a harbour.
export function coastLand(terrain, id) {
    const p = worlds.get(terrain)?.ports.get(id);
    if (!p) return null;
    return (x, y) => {
        const u = 0.5 + x / (2 * p.half), v = 0.5 + y / (2 * p.half);
        return sample(p.fine, p.size, u, v) > 0 && (!p.inland || sample(p.inland.wet, p.size, u, v) > 0);
    };
}

export function registerCoast(terrain, city) {
    const { frame, skeleton, input, id } = city;
    const rings = townWaterRings(skeleton);
    if (!frame || !rings?.length || !terrain?.width || id == null) return false;
    const { half, n, originX, originY, metresX, metresY } = frame;
    const kinds = input?.waterKind;
    if (
        !Number.isInteger(n) ||
        n < 2 ||
        n > 1024 ||
        kinds?.length !== n * n ||
        !Number.isFinite(originX + originY + half + metresX + metresY) ||
        !(half > 0 && metresX > 0 && metresY > 0)
    )
        return false;
    const marine = kinds.includes(1),
        lake = kinds.includes(2);
    if (!marine && !lake && !rings.some((r) => r.kind === 3)) return false;
    let world = worlds.get(terrain);
    if (!world) {
        world = { ports: new Map(), version: 0, bytes: 0 };
        worlds.set(terrain, world);
    }
    const previous = world.ports.get(id);
    if (previous && previous.source.deref() === skeleton) {
        world.ports.delete(id);
        world.ports.set(id, previous);
        return false;
    }
    const intervals = input.city?.wonderCity?.proto === 'city-canal' ? 1600 : 1150;
    const size = 1 + clamp(Math.round((2 * half) / 3), 64, intervals);
    const channelRings = rings.filter((r) => r.kind === 3);
    const inland = marine && channelRings.length ? raster(channelRings, size, half) : null;
    const { wet, first, last } = raster(marine ? rings.filter((r) => r.kind !== 3) : rings, size, half);
    if (!wet.includes(1) || !wet.includes(-1)) return false;
    const fine = marine || lake ? distance(wet, size) : wet;
    const coarse =
        marine || lake
            ? distance(
                  Int8Array.from(kinds, (k) => (k === (marine ? 1 : 2) ? -1 : 1)),
                  n
              )
            : null;
    const bytes =
        (skeleton.creeks || []).reduce((sum, a) => sum + 4 * a.length, 0) +
        (inland ? inland.wet.byteLength + 4 * size : 0) +
        fine.byteLength +
        (coarse?.byteLength ?? 0) +
        first.byteLength +
        last.byteLength;
    if (previous) {
        world.bytes -= previous.bytes;
        world.ports.delete(id);
    }
    const port = {
        id,
        marine,
        lake,
        source: new WeakRef(skeleton),
        version: ++world.version,
        bytes,
        x: originX,
        y: originY,
        half,
        rx: half / metresX,
        ry: half / metresY,
        fine,
        inland,
        streams: skeleton.creeks || [],
        first,
        last,
        size,
        coarse,
        n,
        unit: half / (size - 1),
        parentUnit: half / (n - 1)
    };
    world.ports.set(id, port);
    world.bytes += bytes;
    trim(world);
    return true;
}

function shore(p, u, v, out) {
    const old = sample(p.coarse, p.n, u, v) * p.parentUnit;
    const edge = Math.min(u, v, 1 - u, 1 - v);
    // Preserve offshore islands, while falling back to the regional model
    // inland and at the edges of a moved harbour window.
    const reach = Math.max(240, p.half * 0.18);
    const weight = smooth(edge / 0.08) * (p.marine ? smooth((reach - old) / (0.35 * reach)) : 1);
    if (!weight) return false;
    out.old = old;
    out.weight = weight;
    const d = sample(p.fine, p.size, u, v) * p.unit;
    out.signed = p.marine ? old + (d - old) * weight : d;
    return true;
}

function intersecting(terrain, spec, includeSmall = false) {
    const world = worlds.get(terrain);
    if (!world || !spec) return;
    const dx = 0.5 * spec.stepX * (spec.width - 1),
        dy = 0.5 * spec.step * (spec.rows - 1);
    let list;
    for (const port of world.ports.values()) {
        if (
            (!includeSmall && (port.rx < spec.stepX || port.ry < spec.step)) ||
            Math.abs(wrap(port.x - spec.x0 - dx, terrain.width)) > dx + port.rx ||
            Math.abs(port.y - spec.y0 - dy) > dy + port.ry
        )
            continue;
        (list ??= []).push(port);
    }
    // Higher spatial resolution wins overlaps, independent of arrival order.
    return list?.sort((a, b) => b.unit - a.unit || a.id - b.id);
}

// Include the exact set of patches in every affected regional cache key.
// Disjoint windows retain their previous mesh, texture and shadow entries.
export function bindCoasts(terrain, spec, pressure) {
    const world = worlds.get(terrain);
    if (!world) return spec;
    trim(world, pressure);
    if (!spec) return spec;
    const ports = intersecting(terrain, spec.vista || spec.ridge || spec.surround || spec, true);
    if (!ports) return spec;
    const signature = ports.map((p) => p.version).join('.');
    for (const window of [spec, spec.surround, spec.ridge, spec.vista]) {
        if (!window || window.coastKey === signature) continue;
        if (window.coastKey) window.key = window.key.slice(0, -('/coast/' + window.coastKey).length);
        window.coastKey = signature;
        window.key += '/coast/' + signature;
    }
    return spec;
}

// Resample the town mask at existing P2 sub-texel centres. The overlap
// with the upstream network fades in metres, independent of grid stride.
function* projectChannels(port, channels, ratio, spec, ox, oy) {
    const width = spec.width * ratio,
        height = spec.rows * ratio;
    const du = spec.stepX / (ratio * 2 * port.rx),
        dv = spec.step / (ratio * 2 * port.ry);
    const u0 = 0.5 - ox / (2 * port.rx) - 0.5 * (ratio - 1) * du;
    const v0 = 0.5 - oy / (2 * port.ry) - 0.5 * (ratio - 1) * dv;
    const left = Math.max(0, Math.ceil(-u0 / du)),
        right = Math.min(width, Math.ceil((1 - u0) / du));
    const top = Math.max(0, Math.ceil(-v0 / dv)),
        bottom = Math.min(height, Math.ceil((1 - v0) / dv));
    const { fine, size } = port;
    const cols = new Uint16Array(width),
        dx = new Float32Array(width),
        mix = new Float32Array(width);
    for (let x = left; x < right; x++) {
        const u = u0 + x * du;
        const fx = u * (size - 1);
        cols[x] = Math.min(size - 2, Math.floor(fx));
        dx[x] = fx - cols[x];
        mix[x] = smooth(Math.min(u, 1 - u) / 0.08);
    }
    for (let y = top; y < bottom; y++) {
        if ((y & 15) === 0) yield;
        const v = v0 + y * dv;
        const fy = v * (size - 1);
        const row = Math.min(size - 2, Math.floor(fy));
        const dy = fy - row;
        const w = smooth(Math.min(v, 1 - v) / 0.08);
        // A narrow river usually touches a few pixels per row. Restrict
        // bilinear interpolation to the union of the two source scanlines.
        const min = Math.min(port.first[row], port.first[row + 1]) - 1;
        const max = Math.max(port.last[row], port.last[row + 1]);
        let start = clamp(Math.floor((min / (size - 1) - u0) / du), left, right);
        let end = clamp(Math.ceil((max / (size - 1) - u0) / du), start, right);
        if (!channels) {
            if (start >= end) continue;
            channels = new Uint8Array(width * height);
        } else if (w === 1 && mix[left] === 1 && mix[right - 1] === 1) {
            channels.fill(0, y * width + left, y * width + start);
            channels.fill(0, y * width + end, y * width + right);
        } else {
            start = left;
            end = right;
        }
        for (let x = start, k = y * width + start; x < end; x++, k++) {
            const q = row * size + cols[x];
            const a = fine[q] + (fine[q + 1] - fine[q]) * dx[x];
            const b = fine[q + size] + (fine[q + 1 + size] - fine[q + size]) * dx[x];
            const value = a + (b - a) * dy <= 0 ? 254 : 0;
            channels[k] = Math.round(channels[k] + Math.min(w, mix[x]) * (value - channels[k]));
        }
    }
    // Sub-pixel streams can disappear between adjacent sample centres. Resolve
    // coverage from the original metre widths on the target lattice as well.
    if (spec.town && port.streams.length) {
        channels ??= new Uint8Array(width * height);
        const mx = du * 2 * port.half,
            my = dv * 2 * port.half,
            pixel = Math.max(mx, my);
        for (const path of port.streams) {
            for (let j = 3; j < path.length; j += 3) {
                const ax = path[j - 3],
                    ay = path[j - 2],
                    bx = path[j],
                    by = path[j + 1];
                const vx = bx - ax,
                    vy = by - ay,
                    len2 = vx * vx + vy * vy || 1;
                const pad = Math.max(path[j - 1], path[j + 2]) / 2 + pixel;
                const sx = (0.5 - u0) / du,
                    sy = (0.5 - v0) / dv;
                const x0 = Math.max(left, Math.floor(sx + (Math.min(ax, bx) - pad) / mx));
                const x1 = Math.min(right, Math.ceil(sx + (Math.max(ax, bx) + pad) / mx));
                const y0 = Math.max(top, Math.floor(sy + (Math.min(ay, by) - pad) / my));
                const y1 = Math.min(bottom, Math.ceil(sy + (Math.max(ay, by) + pad) / my));
                for (let y = y0; y < y1; y++)
                    for (let x = x0; x < x1; x++) {
                        const px = (x - sx) * mx - ax,
                            py = (y - sy) * my - ay;
                        const f = clamp((px * vx + py * vy) / len2, 0, 1);
                        const r = (path[j - 1] * (1 - f) + path[j + 2] * f) / 2;
                        const a = clamp(0.5 + (r - Math.hypot(px - vx * f, py - vy * f)) / pixel, 0, 1);
                        const k = y * width + x;
                        channels[k] = Math.max(
                            channels[k],
                            Math.round(254 * a * mix[x] * smooth(Math.min(v0 + y * dv, 1 - v0 - y * dv) / 0.08))
                        );
                    }
            }
        }
    }
    return channels;
}

// The town's physical ground lattice is coarser than its surveyed piers.
// Reuse the channel sampler for sub-cell sea coverage, without consuming
// an additional texture unit. Only harbour windows allocate the extra bands.
export function harbourChannels(...args) {
    return finishWork(harbourChannelsSteps(...args));
}

export function* harbourChannelsSteps(terrain, spec, links) {
    if (!spec.town || !spec.coastKey) return;
    const ports = intersecting(terrain, spec)?.filter((p) => p.marine);
    if (!ports?.length) return;
    const ratio = links ? Math.sqrt(links.length / (spec.width * spec.rows)) : 4;
    if (!Number.isInteger(ratio) || ratio < 1 || ratio > 8) return;
    const width = spec.width * ratio,
        rows = spec.rows * ratio;
    const bands = new Uint8Array(width * rows * 4);
    if (links) for (let i = 0; i < links.length; i++) bands[i * 4] = links[i];
    const point = {};
    for (const port of ports) {
        const dx = spec.stepX / ratio,
            dy = spec.step / ratio;
        const mid = ((spec.width - 1) * spec.stepX) / 2;
        const ox = mid + wrap(port.x - spec.x0 - mid, terrain.width) + ((ratio - 1) * dx) / 2;
        const oy = port.y - spec.y0 + ((ratio - 1) * dy) / 2;
        const left = Math.max(0, Math.ceil((ox - port.rx) / dx));
        const right = Math.min(width, Math.ceil((ox + port.rx) / dx));
        const top = Math.max(0, Math.ceil((oy - port.ry) / dy));
        const bottom = Math.min(rows, Math.ceil((oy + port.ry) / dy));
        const pixel = (dx * port.half) / port.rx;
        for (let y = top; y < bottom; y++) {
            if ((y & 15) === 0) yield;
            const v = 0.5 + (y * dy - oy) / (2 * port.ry);
            for (let x = left; x < right; x++) {
                const u = 0.5 + (x * dx - ox) / (2 * port.rx);
                if (!shore(port, u, v, point)) continue;
                const k = (y * width + x) * 4;
                bands[k + 1] = Math.round(255 * point.weight * clamp(0.5 - point.signed / pixel, 0, 1));
                bands[k + 2] = Math.round(255 * point.weight);
            }
        }
    }
    return { bands, width, rows };
}

export function refineCoast(...args) {
    return finishWork(refineCoastSteps(...args));
}

export function* refineCoastSteps(terrain, spec, result, detailed = true, preserve = false) {
    const ports = intersecting(terrain, spec);
    if (!ports) return result;
    const { width, rows, x0, y0, step, stepX } = spec;
    if (preserve) {
        result = { ...result, elevation: result.elevation.slice(), water: result.water.slice() };
        if (result.channels) result.channels = result.channels.slice();
    }
    const { water, elevation } = result;
    let channels = result.channels;
    const ratio = channels
        ? Math.sqrt(channels.length / (width * rows))
        : detailed
          ? Math.min(4, Math.floor(Math.sqrt(2097152 / (width * rows))))
          : 0;
    if (ratio && (!Number.isInteger(ratio) || ratio > 8)) throw Error('区域河网格网不完整');
    const point = {};
    for (const port of ports) {
        const mid = (width - 1) * stepX * 0.5;
        const ox = mid + wrap(port.x - x0 - mid, terrain.width),
            oy = port.y - y0;
        if ((!port.marine || port.inland) && ratio) {
            const river = port.inland ? { ...port, ...port.inland, fine: port.inland.wet } : port;
            channels = yield* projectChannels(river, channels, ratio, spec, ox, oy);
            if (channels) result.channels = channels;
        }
        const left = Math.max(0, Math.ceil((ox - port.rx) / stepX));
        const right = Math.min(width - 1, Math.floor((ox + port.rx) / stepX));
        const top = Math.max(0, Math.ceil((oy - port.ry) / step));
        const bottom = Math.min(rows - 1, Math.floor((oy + port.ry) / step));
        for (let y = top; y <= bottom; y++) {
            if ((y & 15) === 0) yield;
            const v = 0.5 + (0.5 * (y * step - oy)) / port.ry;
            for (let x = left; x <= right; x++) {
                const u = 0.5 + (0.5 * (x * stepX - ox)) / port.rx;
                const k = y * width + x;
                if (!port.marine && !port.lake) {
                    if (water[k] !== 255 && Math.min(u, 1 - u, v, 1 - v) > 0.04)
                        water[k] = !ratio && sample(port.fine, port.size, u, v) <= 0 ? 254 : 0;
                    continue;
                }
                if (!shore(port, u, v, point)) continue;
                const d = point.signed;
                const old = elevation[k];
                if (!port.marine) {
                    // Freshwater retains the parent valley's absolute height.
                    if (point.weight < 0.5) continue;
                    if (point.old <= 0) water[k] = d <= 0 ? 255 : 0;
                    else if (water[k] !== 255) water[k] = !ratio && d <= 0 ? 254 : 0;
                    continue;
                }
                const wasSea = point.old <= 0;
                if (point.weight < 1 && (water[k] === 255) !== wasSea) continue;
                if (d <= 0) {
                    elevation[k] = 0;
                    water[k] = 255;
                } else {
                    // Ease exposed ground up from sea level, retain the parent
                    // relief above the beach and never extrude a sea floor.
                    const ground = Math.max(Math.min(2.5, 0.045 * d), Math.min(old, 0.23 * d));
                    const beach = 1 - smooth((d - 16) / Math.min(120, 95 * port.unit));
                    elevation[k] = old + point.weight * (old > ground ? beach : 1) * (ground - old);
                    water[k] = 0;
                }
                // A city estuary contains the true river mouth. Suppress its
                // older coarse centreline inside the same domain only.
                if (!port.inland && channels && ratio && point.weight > 0.5) {
                    const start = (y * width * ratio + x) * ratio;
                    for (let j = 0; j < ratio; j++)
                        channels.fill(0, start + j * width * ratio, start + j * width * ratio + ratio);
                }
            }
        }
    }
    return result;
}

// Sample from the native topic raster before roads, symbols and labels are
// composited. Only pixels whose coverage changed are touched. This keeps
// country colours, biome classes, seasonal palettes and editor styles intact.
function patchPixels(ctx, port, cx, cy, rx, ry, ow, oh) {
    const left = Math.max(0, Math.floor(cx - rx)),
        top = Math.max(0, Math.floor(cy - ry));
    const w = Math.min(ow, Math.ceil(cx + rx)) - left,
        h = Math.min(oh, Math.ceil(cy + ry)) - top;
    if (!(w > 0 && h > 0)) return 0;
    // At street scale an entire settlement can lie outside the viewport.
    // Cap readback and composition at the source grid's own resolution.
    const scale = Math.min(1, port.size / Math.max(w, h));
    const width = Math.ceil(w * scale),
        height = Math.ceil(h * scale);
    const dx = w / width / (2 * rx),
        dy = h / height / (2 * ry);
    const u0 = (left - cx) / (2 * rx) + 0.5 + dx * 0.5,
        v0 = (top - cy) / (2 * ry) + 0.5 + dy * 0.5;
    const footprint = Math.max(port.unit, Math.max(dx, dy) * 2 * port.half);
    let draw = ctx;
    if (scale < 1) {
        const canvas = ctx.canvas.ownerDocument?.createElement('canvas') ?? new OffscreenCanvas(width, height);
        canvas.width = width;
        canvas.height = height;
        draw = canvas.getContext('2d', { willReadFrequently: true });
        draw.drawImage(ctx.canvas, left, top, w, h, 0, 0, width, height);
    }
    const image = draw.getImageData(scale < 1 ? 0 : left, scale < 1 ? 0 : top, width, height);
    const source = image.data.slice(),
        point = {};
    if (scale < 1) image.data.fill(0);
    let changed = 0;
    for (let y = 0; y < height; y++) {
        const v = v0 + y * dy;
        for (let x = 0; x < width; x++) {
            const u = u0 + x * dx;
            if (!shore(port, u, v, point)) continue;
            const old = clamp(0.5 - point.old / footprint, 0, 1),
                wet = clamp(0.5 - point.signed / footprint, 0, 1);
            const delta = wet - old;
            if (Math.abs(delta) < 0.01) continue;
            // Find a nearby source pixel on the requested side of the old
            // shore. Never guess a replacement political or analytical colour.
            let src = -1;
            const direction = delta < 0 ? 1 : -1;
            for (let r = 1; src < 0 && r <= Math.max(width, height); r += Math.max(1, r >> 1)) {
                for (let j = -1; j <= 1 && src < 0; j++)
                    for (let i = -1; i <= 1; i++) {
                        const a = x + i * r,
                            b = y + j * r;
                        if ((!i && !j) || a < 0 || a >= width || b < 0 || b >= height) continue;
                        if (direction * sample(port.coarse, port.n, u0 + a * dx, v0 + b * dy) <= 0) continue;
                        src = (b * width + a) * 4;
                        break;
                    }
            }
            if (src < 0) continue;
            const index = (y * width + x) * 4;
            const alpha = Math.abs(delta);
            for (let i = 0; i < 3; i++)
                image.data[index + i] = source[index + i] * (1 - alpha) + source[src + i] * alpha;
            image.data[index + 3] = source[index + 3];
            changed++;
        }
    }
    if (changed) {
        if (scale === 1) ctx.putImageData(image, left, top);
        else {
            draw.putImageData(image, 0, 0);
            ctx.save();
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.drawImage(draw.canvas, left, top, w, h);
            ctx.restore();
        }
    }
    if (scale < 1) draw.canvas.width = draw.canvas.height = 0;
    return changed;
}

export function paintCoast(terrain, ctx, opts, topic) {
    const world = worlds.get(terrain);
    if (!world || topic === 'magic' || !ctx?.getImageData) return 0;
    const { cx, cy, spanW, spanH, ow, oh } = opts;
    if (!(spanW > 0 && spanH > 0 && ow > 0 && oh > 0)) return 0;
    const sx = ow / spanW,
        sy = oh / spanH;
    const period = terrain.width * sx;
    let changed = 0;
    for (const port of [...world.ports.values()].sort((a, b) => b.unit - a.unit || a.id - b.id)) {
        if (!port.marine && !port.lake) continue;
        const rx = port.rx * sx,
            ry = port.ry * sy;
        const y = oh / 2 + (port.y - cy) * sy;
        if (Math.min(rx, ry) < 1 || y + ry <= 0 || y - ry >= oh) continue;
        const center = ow / 2 + wrap(port.x - cx, terrain.width) * sx;
        const start = center + period * Math.ceil((-rx - center) / period);
        for (let x = start; x < ow + rx; x += period) changed += patchPixels(ctx, port, x, y, rx, ry, ow, oh);
    }
    return changed;
}
