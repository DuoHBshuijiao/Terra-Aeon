// The town kernel keeps both a style family (for street/lot rules) and a
// particular tradition. Two towns in the same family can build quite
// differently. Read that resolved choice without mutating the borrowed layout.
const highlands = ['cordillera', 'dwarven', 'shancheng'];
const snowBelt = ['boreal', 'fjord', 'slavic', 'arctic', 'celtic'];
const courtyard = ['mideast', 'iranian', 'savanna', 'swahili', 'southasian'];
const tiled = ['east', 'japanese', 'jiangnan', 'korean', 'shancheng'];
const clay = ['#923e2d', '#c57044', '#864f3c', '#b35434', '#855037', '#bd7948'];
const slate = ['#475863', '#59646b', '#686460', '#47585a', '#566776', '#6c7271'];
const reed = ['#997148', '#c69260', '#9c6b41', '#80644c', '#b18047', '#ab7958'];
const lime = ['#faf1d8', '#f0dec6', '#d8bd96', '#e6d2ae', '#eee3c9', '#f6e0b8'];
const adobe = ['#cf875c', '#e5c99b', '#bd764f', '#ecd2a8', '#ab6948', '#eab771', '#d79972', '#eadcc4'];

export function regionalStyle(sk) {
    const params = sk.params || {};
    const culture = params.tradition || sk.axes?.culture || params.axes?.culture || 'west';
    const material = params.materialKey || sk.axes?.material || params.axes?.material;
    const high = highlands.includes(culture);
    const cold = snowBelt.includes(culture);
    const east = tiled.includes(culture);
    const arid = courtyard.includes(culture);
    const timber = params.axes?.material === 'wood' || material === 'wood';
    return {
        culture,
        high,
        east,
        cold,
        timber,
        arid,
        salt: params.architectureSeed >>> 0,
        eave: Math.min(0.88, Math.max(0.14, params.eave ?? 0.45)),
        pitch: cold ? 1.5 : high ? 1.22 : east ? 0.93 : arid ? 0.76 : 1,
        canopy: east || cold ? slate : arid || timber ? reed : clay,
        walls: timber ? null : material === 'earth' ? adobe : arid || east || culture === 'mediterranean' ? lime : null,
        // Flat terraces stay open around the upper structure. Cold climate
        // gables and civic parts stay under their own roof contract.
        terraceRate: high ? 0.71 : arid ? 0.43 : culture === 'mediterranean' ? 0.38 : 0
    };
}

// Keep choices stable for all wings of one dwelling and across every mesh
// batch, independent of generation/visitation order.
function sample(seed) {
    seed = Math.imul(seed ^ (seed >>> 16), 0x7feb352d);
    seed = Math.imul(seed ^ (seed >>> 15), 0x846ca68b);
    return ((seed ^ (seed >>> 16)) >>> 0) / 4294967296;
}

export function terraceProfile(style, block, detail, k) {
    if (!style.terraceRate || detail.partTone?.[k] >= 6 || block.role) return null;
    const p = detail.parts,
        i = k * 8;
    const x = Math.hypot(p[i] - p[i + 2], p[i + 1] - p[i + 3]);
    const y = Math.hypot(p[i] - p[i + 6], p[i + 1] - p[i + 7]);
    const length = Math.max(x, y),
        width = Math.min(x, y);
    if (length < 5.2 || width < 3.6) return null;
    const district = Math.imul(block.id + 1, 0x9e3779b1) ^ style.salt;
    const house = district ^ Math.imul((detail.partBld?.[k] ?? k) + 1, 0x27d4eb2d);
    const density = block.density ?? 0.3;
    if (sample(house) > style.terraceRate + 0.23 * (density - 0.3)) return null;
    const seed = sample(house + 23);
    const side = sample(house + 79);
    const roof = style.arid
        ? seed < 0.66
            ? 'deck'
            : 'shed'
        : seed < 0.26
          ? 'deck'
          : seed < 0.56
            ? 'gable'
            : seed < 0.88
              ? 'hip'
              : 'shed';
    const span = Math.min(0.9, 0.48 + 0.42 * sample(house + 101) + 0.12 * density);
    const depth = Math.min(0.9, 0.66 + 0.2 * side + 0.04 * density);
    const u = (1 - span) * (side < 0.5 ? 0.14 : 0.86);
    const v = (1 - depth) * (seed < 0.5 ? 0.25 : 0.75);
    const tall = sample(house + 31) < 0.1 + 0.44 * density + 0.18 * (block.wealth ?? 0.4);
    const height = (tall ? 2.68 : 1.12) + 0.92 * sample(house + 44) + 0.45 * density;
    const rise = roof === 'deck' ? 0 : Math.min(3.7, width * depth * (roof === 'shed' ? 0.24 : 0.39));
    const inset = roof === 'hip' ? Math.min(0.42, (0.5 * width * depth) / (length * span)) : 0;
    return {
        roof,
        u,
        v,
        span,
        depth,
        inset,
        rise,
        height,
        tall,
        swap: y > x,
        tint: Math.floor(6 * sample(house + 62)),
        slate: style.high && sample(district + 37) * 0.52 + sample(house + 59) * 0.48 < 0.38
    };
}

export function terraceHeight(t, x, y) {
    const a = ((t.swap ? y : x) - t.u) / t.span;
    const b = ((t.swap ? x : y) - t.v) / t.depth;
    if (a < 0 || b < 0 || a > 1 || b > 1) return 0.35;
    const slope = t.roof === 'shed' ? b : 1 - Math.abs(2 * b - 1);
    return t.height + t.rise * (t.inset ? Math.min(slope, a / t.inset, (1 - a) / t.inset) : slope);
}

export function terracePalette(style, pigment) {
    return { canopy: style.canopy.map(pigment), slate: slate.map(pigment) };
}

// Doors store only an edge tangent. A riverfront house can open on either
// bank, so choose the outward normal of the actual wing under the threshold.
// Returning the same centre as the roof lets both share its foundation.
export function doorHost(parts, x, y, ux, uy) {
    for (let i = 0; i + 7 < parts.length; i += 8) {
        const cx = (parts[i] + parts[i + 4]) * 0.5;
        const cy = (parts[i + 1] + parts[i + 5]) * 0.5;
        const across = (cy - y) * ux - (cx - x) * uy;
        const along = (cx - x) * ux + (cy - y) * uy;
        // Rectangular wings are ordered either along or across the street.
        for (const j of [2, 6]) {
            const dx = parts[i + j] - parts[i],
                dy = parts[i + j + 1] - parts[i + 1];
            if (Math.abs(dx * ux + dy * uy) > 0.03) continue;
            if (Math.abs(Math.abs(dy * ux - dx * uy) - 2 * Math.abs(across)) > 0.04) continue;
            const k = i + 8 - j;
            const span = (parts[k] - parts[i]) * ux + (parts[k + 1] - parts[i + 1]) * uy;
            if (Math.abs(along) <= 0.5 * Math.abs(span) + 0.01) return { cx, cy, side: across > 0 ? -1 : 1 };
        }
    }
    // Freestanding gateways belong to the enclosure rather than a house.
    return { cx: x, cy: y, side: 1 };
}

// Use the four surveyed corners, including the angle of a rotated square.
// The same pyramid supplies the visible fabric and the skyline occluder.
export function marketCanopy(points, i) {
    const x = (points[i] + points[i + 4]) * 0.5;
    const y = (points[i + 1] + points[i + 5]) * 0.5;
    const ux = 0.5 * (points[i + 2] - points[i]),
        uy = 0.5 * (points[i + 3] - points[i + 1]);
    const vx = 0.5 * (points[i + 6] - points[i]),
        vy = 0.5 * (points[i + 7] - points[i + 1]);
    const det = ux * vy - uy * vx;
    if (!(Math.abs(det) > 0.25)) return null;
    const eave = 2.28;
    const rise = Math.min(1.15, 0.54 * Math.min(Math.hypot(ux, uy), Math.hypot(vx, vy)));
    const at = (u, v) => [x + u * ux + v * vx, y + u * uy + v * vy];
    const mask = (px, py) => {
        const u = ((px - x) * vy - (py - y) * vx) / det;
        const v = ((py - y) * ux - (px - x) * uy) / det;
        return Math.round(2 * (eave + rise * Math.max(0, 1 - Math.max(Math.abs(u), Math.abs(v)))));
    };
    return { x, y, at, eave, rise, mask };
}
