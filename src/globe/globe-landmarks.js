// Only replace the principal wing of an existing civic complex. The two
// render paths (height atlas and triangles) walk the same stack of sections.
// Half extents are fractions of the original oriented building footprint.
const roles = new Set([
    'castle',
    'palace',
    'townhall',
    'church',
    'temple',
    'shrine',
    'buddhist',
    'masjid',
    'caravanserai',
    'warehouse',
    'market',
    'university',
    'academy'
]);
const principal = new WeakMap();
function mainWing(d) {
    if (principal.has(d)) return principal.get(d);
    let best = 0,
        index = -1;
    const p = d.parts;
    for (let i = 0; i + 7 < p.length; i += 8) {
        const area = Math.abs((p[i + 2] - p[i]) * (p[i + 7] - p[i + 1]) - (p[i + 3] - p[i + 1]) * (p[i + 6] - p[i]));
        const score = area * Math.max(1, d.partH?.[i / 8] || 1);
        if (score > best) {
            index = i / 8;
            best = score;
        }
    }
    principal.set(d, index);
    return index;
}

export function civicProfile(block, detail, k, culture) {
    if (!roles.has(block.role) || mainWing(detail) !== k) return null;
    const part = detail.parts.subarray ? detail.parts.subarray(8 * k, 8 * k + 8) : detail.parts.slice(8 * k, 8 * k + 8);
    return profile(part, block.role, Math.max(1, detail.partH?.[k] || 1), culture);
}

// A gatehouse sits on the surviving end of a curtain wall, never in the
// gap reserved for the road. No road or town coordinates are modified.
export function gateProfile(q, end, culture) {
    const len = Math.hypot(q[2] - q[0], q[3] - q[1]);
    if (len < 6) return null;
    const span = Math.min(6.5, len / 2) / len;
    const corner = (i, j, t) => [q[i] + (q[j] - q[i]) * t, q[i + 1] + (q[j + 1] - q[i + 1]) * t];
    const t = end ? 1 - span : 0;
    return profile(
        [...corner(0, 2, t), ...corner(0, 2, t + span), ...corner(6, 4, t + span), ...corner(6, 4, t)],
        'gate',
        4,
        culture
    );
}

function profile(p, role, floors, culture) {
    const x = (p[0] + p[4]) / 2,
        y = (p[1] + p[5]) / 2;
    let ux = (p[2] - p[0]) / 2,
        uy = (p[3] - p[1]) / 2,
        vx = (p[6] - p[0]) / 2,
        vy = (p[7] - p[1]) / 2;
    if (Math.hypot(ux, uy) < Math.hypot(vx, vy)) [ux, uy, vx, vy] = [vx, vy, -ux, -uy];
    const det = ux * vy - uy * vx,
        width = Math.hypot(vx, vy) * 2;
    if (!Number.isFinite(det) || Math.abs(det) < 1 || width < 1.8) return null;
    const at = (u, v) => [x + u * ux + v * vx, y + u * uy + v * vy];
    const sections = [];
    const add = (z, a, b, material, round = false) => sections.push({ z, a, b, material, round });
    const watch = role === 'gate' || role === 'castle';
    const trading = role === 'warehouse' || role === 'caravanserai' || role === 'market';
    const sanctuary = ['temple', 'church', 'shrine', 'buddhist', 'masjid'].includes(role);
    const east = culture === 'east' || role === 'buddhist';
    const dome = role === 'masjid' || (sanctuary && culture === 'mideast');
    const h = Math.max(floors * 3, watch ? 12 : trading ? 6 : 8);
    const rise = Math.min(6.5, width * 0.42);
    add(-Math.min(9, width * 0.6 + 2), 1, 1, 'stone');
    add(0.85, 1, 1, 'stone');
    add(0.85, 0.96, 0.96, 'stone');
    add(h - 0.55, 0.96, 0.96, watch ? 'stone' : 'facade');
    add(h - 0.32, 1, 1, 'lintel');
    add(h, 1, 1, 'trim');
    if (dome) {
        add(h, 0.82, 0.82, 'roof');
        add(h + 0.25, 0.8, 0.8, 'stone', true);
        for (let i = 1; i <= 6; i++) {
            const a = (i * Math.PI) / 12;
            add(
                h + 0.25 + Math.sin(a) * rise * 1.45,
                Math.max(0.025, 0.8 * Math.cos(a)),
                Math.max(0.025, 0.8 * Math.cos(a)),
                'copper',
                true
            );
        }
    } else if (trading) {
        // Long ridge with a raised, slatted ventilation monitor.
        add(h + rise * 0.72, 0.79, 0.31, 'roof');
        add(h + rise * 0.72 + 1, 0.79, 0.31, 'lintel');
        add(h + rise + 1, 0.68, 0.04, 'roof');
    } else {
        const tiers = watch ? 1 : role === 'palace' || east ? 3 : 2;
        let z = h;
        for (let i = 0; i < tiers; i++) {
            const a = i === 0 ? 1 : sections.at(-1).a,
                b = i === 0 ? 1 : sections.at(-1).b;
            z += rise * (i === 0 ? 0.7 : 0.44);
            add(z, a * 0.64, b * 0.65, 'roof');
            z += watch ? 2.8 : i === 0 ? 4.2 : 2.7;
            add(z, a * 0.64, b * 0.65, 'facade');
            add(z + 0.18, a * 0.77, b * 0.83, 'lintel');
            add(z + 0.42, a * 0.77, b * 0.83, 'trim');
            z += 0.42;
        }
        const peak = sanctuary && culture === 'west' ? Math.max(7, rise * 2) : watch ? 3.7 : rise;
        add(z + peak, sanctuary ? 0.045 : watch ? 0.12 : 0.27, 0.035, 'roof');
    }
    const mask = (px, py) => {
        const u = Math.abs(((px - x) * vy - (py - y) * vx) / det),
            v = Math.abs(((py - y) * ux - (px - x) * uy) / det);
        // Resolve from the top so the shadow of a projecting cornice or
        // overhanging roof wins over the recessed facade underneath.
        for (let j = sections.length - 1; j > 0; j--) {
            const s = sections[j],
                prev = sections[j - 1];
            const a = s.round ? Math.hypot(u, v) : u,
                b = s.round ? a : v;
            if ((a > s.a && a > prev.a) || (b > s.b && b > prev.b)) continue;
            const t = Math.min(
                1,
                s.a < prev.a ? (prev.a - a) / (prev.a - s.a) : 1,
                s.b < prev.b ? (prev.b - b) / (prev.b - s.b) : 1
            );
            return Math.min(254, Math.max(1, Math.round(2 * (prev.z + t * (s.z - prev.z)))));
        }
        return 1;
    };
    return { x, y, role, at, sections, mask, culture, footprint: p };
}

export function emitCivic(shape, { vertex, face, wall, probe, roof, fine, ink }) {
    const { x, y, at, sections, role, culture } = shape;
    const site = probe(x, y);
    const tint = {
        stone: ink.stone,
        facade: ink.walls[0],
        lintel: ink.timber,
        trim: [194, 126, 44],
        copper: [24, 87, 82],
        roof: culture === 'east' ? [22, 39, 46] : culture === 'cordillera' ? [111, 36, 17] : ink.roofs[0]
    };
    // One probe per building. Silhouette faces live in the permanent roof
    // range so tiered towers never lose their upper walls at high altitude.
    const ring = (s) =>
        s.round
            ? Array.from({ length: 16 }, (_, i) =>
                  at(Math.cos((i * Math.PI) / 8) * s.a, Math.sin((i * Math.PI) / 8) * s.b)
              )
            : [at(-s.a, -s.b), at(s.a, -s.b), at(s.a, s.b), at(-s.a, s.b)];
    let lo = ring(sections[0]);
    for (let i = 1; i < sections.length; i++) {
        const s = sections[i],
            prev = sections[i - 1],
            hi = ring(s),
            c = tint[s.material];
        if (lo.length !== hi.length) {
            face(roof, ...lo.map((p) => vertex(p, prev.z, tint.roof, 3, site)));
            lo = hi;
        }
        for (let j = 0; j < lo.length; j++) {
            const k = (j + 1) % lo.length;
            if (s.material === 'facade') wall(lo[j], lo[k], s.z, s.z, prev.z, c, site, 1.34, roof);
            else {
                const v = (p, h) => vertex(p, h, c, s.material === 'roof' ? 2.1 : 3, site);
                face(roof, v(lo[j], prev.z), v(lo[k], prev.z), v(hi[k], s.z), v(hi[j], s.z));
            }
        }
        lo = hi;
    }
    const top = sections.at(-1).z;
    const cap = lo.map((p) => vertex(p, top, tint.trim, 3, site));
    for (let j = 2; j < cap.length; j++) face(roof, cap[0], cap[j - 1], cap[j]);
    if (role === 'gate' || role === 'townhall' || role === 'castle') {
        for (const u of [-0.38, 0.38]) {
            const a = at(u - 0.095, -0.967),
                b = at(u + 0.095, -0.967);
            wall(a, b, 9, 9, 4.3, ink.canvas[0], site, 3, fine);
        }
    }
}
