import * as THREE from 'three';

// The stepped workshop model forms the sheltered core of the fir. Grow
// alternating whorls out of it, with a drooping primary bough and two
// smaller, splayed ends. All firs reuse this one indexed mesh.
export const pineCore = 0.74;
const whorls = [];
for (const [tier, count] of [8, 9, 8, 7, 7, 6, 6, 4].entries()) {
    const span = [0.57, 0.56, 0.51, 0.45, 0.4, 0.31, 0.23, 0.145][tier];
    for (let i = 0; i < count; i++) {
        const phase = 1.83 * tier + i * 2.4;
        const angle = 2.4 * tier + (2 * Math.PI * i) / count + 0.13 * Math.sin(phase);
        const reach = span * (1 + 0.108 * Math.cos(phase * 3.17));
        const z = 0.282 + tier * 0.097 + 0.023 * Math.sin(phase * 1.34);
        const drop = reach * (0.179 + 0.049 * Math.cos(phase * 1.72));
        whorls.push({
            u: Math.cos(angle), v: Math.sin(angle), z, drop, reach,
            half: reach * Math.sin(Math.PI / count), twist: 0.11 * Math.sin(phase * 3.8)
        });
    }
}

// Bake skylight occlusion at each vertex from the branches above it,
// including where a bough passes over a ledge of the block model.
export function pineOpening(x, y, z, self) {
    let shade = 0;
    for (const b of whorls) {
        if (b === self || b.z <= z || b.z - z > 0.39) continue;
        const t = (x * b.u + y * b.v) / b.reach;
        if (t < 0 || t > 1) continue;
        const gap = b.z - b.drop * t - z;
        if (gap < 0 || gap >= 0.28) continue;
        const side = (y * b.u - x * b.v - b.twist * t * b.reach) / b.half;
        shade += Math.max(0, 1 - side * side) * (1 - gap / 0.28);
    }
    return 1 - Math.min(0.49, shade * 0.33);
}

function pineSprays(positions, vertex, indices) {
    for (const b of whorls) {
        const { u, v, z, drop, reach, half, twist } = b;
        function point(t, side, lift, radial, across, up, light) {
            const r = reach * t;
            const s = side * half + twist * r;
            const x = u * r - v * s;
            const y = v * r + u * s;
            const h = z - drop * t + lift;
            const value = light * (0.87 + 0.28 * z) * pineOpening(x, y, h, b);
            vertex(x, y, h, u * radial - v * across, v * radial + u * across, up, value);
        }
        // A ridge, a shaded keel and a pair of downturned edges. Rings
        // wind around the branch axis, so low views also see the underside.
        function fold(side) {
            const fork = side !== 0;
            const base = positions.length / 3;
            const loft = 0.029 + 0.065 * reach;
            point(fork ? 0.42 : 0.036, 0, 0, -1, 0, -0.36, 0.62);
            function section(t, s, w, h, offset) {
                const start = positions.length / 3;
                point(t, s + w, offset, 0.26, 1, 0.04, 0.93);
                point(t, s, offset + h, 0.43, 0, 1, 1.19);
                point(t, s - w, offset, 0.26, -1, 0.04, 0.9);
                point(t, s, offset - h * 0.76, -0.23, 0, -1, 0.58);
                for (let j = 0; j < 4; j++) {
                    const a = start + j;
                    const c = start + ((j + 1) % 4);
                    if (start === base + 1) indices.push(base, c, a);
                    else indices.push(a - 4, c - 4, c, a - 4, c, a);
                }
            }
            if (fork) section(0.73, 0.58 * side, 0.39, 0.59 * loft, -0.28 * loft);
            else {
                section(0.51, 0, 0.83, loft, 0);
                section(0.83, 0, 0.48, loft * 0.67, -0.21 * loft);
            }
            const tip = positions.length / 3;
            point(fork ? 0.87 + side * twist : 1, side * 0.94, (fork ? -0.94 : 0.1) * loft, 1, side, 0.27, 1.06);
            for (let j = 0; j < 4; j++) indices.push(tip - 4 + j, tip - 4 + ((j + 1) % 4), tip);
        }
        fold(0);
        fold(-1);
        fold(1);
        // Narrow folded shoots hang below each outer fork. Give each a
        // closed triangular cross section and an independent droop.
        for (const sign of [-1, 1]) {
            for (const lower of [false, true]) {
                const a = positions.length / 3;
                const t = lower ? 0.72 : 0.82;
                const s = lower ? 0.53 * sign : 0.13 * sign;
                const h = 0.016 + 0.022 * reach;
                const tilt = twist * sign;
                point(t - 0.11, s - 0.24, -0.24 * h, 0, -1, 0, 0.82);
                point(t - 0.11, s + 0.24, -0.24 * h, 0, 1, 0, 0.91);
                point(t, s, 0.52 * h, 0.31, 0, 1, 1.13);
                point(t + 0.29 + tilt, s + sign * 0.48, -(lower ? 2.88 : 1.59) * h, 1, sign, -0.18, 1.19);
                indices.push(a, a + 2, a + 1, a, a + 1, a + 3, a + 1, a + 2, a + 3, a + 2, a, a + 3);
            }
        }
    }
}

// A spreading acacia carries separate flattened fans at its fork tips.
// Lower shoulders shade their neighbours, the upper facets turn into
// the light. Offset the two rings to break a regular hexagonal outline.
function umbrellaSprays(positions, vertex, indices, angle, reach, z) {
    const u = Math.cos(angle), v = Math.sin(angle);
    function cushion(r, side, h, rx, ry, rz, light) {
        const x = u * r - v * side;
        const y = v * r + u * side;
        const base = positions.length / 3;
        vertex(x, y, h - rz, 0, 0, -1, 0.56 * light);
        for (let layer = 0; layer < 2; layer++) {
            for (let i = 0; i < 6; i++) {
                const t = i * Math.PI / 3 + layer * 0.33;
                const phase = Math.sin(4.19 * t + angle * 1.73 + 6 * side);
                const scale = (layer ? 0.82 : 1) + 0.16 * phase;
                const a = rx * scale * Math.cos(t);
                const b = ry * scale * Math.sin(t);
                const level = (layer ? 0.54 : -0.39) + 0.21 * phase;
                vertex(x + u * a - v * b, y + v * a + u * b, h + rz * level,
                    Math.cos(angle + t), Math.sin(angle + t), layer ? 1.12 : -0.41,
                    (layer ? 1.11 : 0.77) * light * (1 + 0.12 * phase));
                const j = base + 1 + 6 * layer + i;
                const k = base + 1 + 6 * layer + ((i + 1) % 6);
                if (!layer) indices.push(base, k, j);
                else indices.push(j - 6, k - 6, k, j - 6, k, j);
            }
        }
        const tip = positions.length / 3;
        vertex(x - 0.16 * u * rx, y - 0.16 * v * rx, h + rz, 0, 0, 1, 1.27 * light);
        for (let i = 0; i < 6; i++) indices.push(tip - 6 + i, tip - 6 + ((i + 1) % 6), tip);
    }
    cushion(reach * 0.81, 0, z + 0.092, 0.206, 0.177, 0.16, 0.92);
    cushion(reach, 0.1, z + 0.031, 0.129, 0.097, 0.093, 0.92 + 0.14 * u);
    cushion(reach * 0.95, -0.111, z + 0.087, 0.13, 0.125, 0.1, 1.02 + 0.12 * v);
    cushion(reach * 0.34, 0.032, 0.861 + 0.047 * u, 0.175, 0.151, 0.103, 0.95 + 0.1 * u);
}

// Secondary wood, leaf sprays and lianas use the same normalised XYZ frame,
// stem remapping and instance stream as their parent workshop model.
export function branchGeometry(kind) {
    const positions = [];
    const parts = [];
    const indices = [];
    function vertex(x, y, z, u, v, w, light) {
        positions.push(x, y, z);
        parts.push(u, v, light, w);
    }
    // The section heights always increase. Intersect the fork with both the
    // trunk and the first foliage tier, including on a low, spreading tree.
    function branch(path, light = -1) {
        const sides = 5;
        for (let j = 0; j < path.length; j++) {
            const [x, y, z, r] = path[j];
            const a = path[Math.max(0, j - 1)];
            const b = path[Math.min(path.length - 1, j + 1)];
            const start = positions.length / 3;
            for (let k = 0; k < sides; k++) {
                const t = k * 2 * Math.PI / sides;
                const u = Math.cos(t), v = Math.sin(t);
                const tilt = ((a[0] - b[0]) * u + (a[1] - b[1]) * v) / (b[2] - a[2]);
                vertex(x + r * u, y + r * v, z, u, v, tilt, light);
                if (j) {
                    const i = start + k, next = start + (k + 1) % sides;
                    indices.push(i - sides, next - sides, next, i - sides, next, i);
                }
            }
        }
    }
    function spray(x, y, z, rx, ry, rz, light) {
        // A low shaded keel and two staggered rings make an asymmetric
        // spray. Keep the holes in one spray backed by its neighbours.
        const start = positions.length / 3;
        const phase = 19 * x + 53 * y + 37 * z;
        vertex(x, y, z - rz, 0, 0, -1, light * 0.54);
        if (rx < 0.1) {
            // Narrow buds at the fork tips and folded leaves on vines.
            for (let j = 0; j < 5; j++) {
                const angle = phase + (2 * Math.PI * j) / 5;
                const u = Math.cos(angle), v = Math.sin(angle);
                vertex(x + rx * u, y + ry * v, z + rz * 0.28 * u, u, v, 0.18, light);
                const b = start + j + 1, c = start + (j + 1) % 5 + 1;
                indices.push(start, c, b, b, c, start + 6);
            }
            vertex(x + 0.43 * rx, y, z + rz, 0, 0, 1, light * 1.2);
            return;
        }
        for (let ring = 0; ring < 2; ring++) {
            for (let j = 0; j < 7; j++) {
                const a = phase + j * 2 * Math.PI / 7 + ring * 0.42;
                const s = Math.sin(3.7 * a + phase);
                const reach = 0.86 + 0.18 * s;
                const h = (ring ? 0.48 : -0.43) + 0.17 * s;
                const u = Math.cos(a), v = Math.sin(a);
                vertex(x + rx * u * reach, y + ry * v * reach, z + rz * h, u, v, h, light * (0.92 + 0.44 * h));
                const b = start + 1 + j + ring * 7, c = start + 1 + (j + 1) % 7 + ring * 7;
                if (ring) indices.push(b - 7, c - 7, c, b - 7, c, b);
                else indices.push(start, c, b);
            }
        }
        const tip = positions.length / 3;
        vertex(x + rx * 0.24 * Math.cos(phase), y + ry * 0.24 * Math.sin(phase), z + rz, 0, 0, 1, light * 1.28);
        for (let j = 0; j < 7; j++) indices.push(tip - 7 + j, tip - 7 + (j + 1) % 7, tip);
    }
    const tropical = kind === 'rainforest';
    const flat = kind === 'umbrella';
    const spire = kind === 'pine';
    const stem = tropical ? 0.51 : flat ? 0.64 : 0.37;
    const count = spire ? 8 : flat ? 7 : 6;
    for (let i = 0; i < count; i++) {
        if (spire) {
            // The bottom whorl is visible from below. Join its ridges
            // directly to the bole so there are no bare floating spurs.
            const {u, v, reach, z, drop} = whorls[i];
            const x = u * reach, y = v * reach;
            branch([
                [0, 0, z - 0.19, 0.018],
                [x * 0.18, y * 0.18, z - 0.139, 0.015],
                [x * 0.34, y * 0.34, z - 0.089, 0.012],
                [x * 0.51, y * 0.51, z - 0.51 * drop, 0.007]
            ]);
            continue;
        }
        const a = i * 2.4 + 0.31;
        const x = Math.cos(a), y = Math.sin(a);
        const r = (flat ? 0.43 : 0.37) + 0.052 * Math.sin(a * 3.1);
        const z = stem + 0.046 + 0.072 * Math.cos(a * 4.1);
        const start = stem * (0.46 + i * 0.048);
        branch([
            [0, 0, start, 0.028],
            [x * r * 0.43, y * r * 0.43, start * 0.56 + z * 0.44, 0.016],
            [x * r * 0.81, y * r * 0.81, z - 0.03, 0.01],
            [x * r, y * r, z + 0.044, 0.006]
        ]);
        if (flat) {
            umbrellaSprays(positions, vertex, indices, a, r, z);
            continue;
        }
        const reach = 0.164;
        spray(x * r, y * r, z + 0.05, reach, reach, 0.105, 0.91 + 0.18 * y);
        spray(x * (r + 0.061), y * (r + 0.061), z + 0.002, 0.082, 0.084, 0.058, 0.78);
        const lift = tropical ? 0.115 : 0.155;
        spray(x * 0.31 - y * 0.102, y * 0.31 + x * 0.102, z + lift, 0.232, 0.17, lift, 1.02);
        spray(x * 0.179, y * 0.179, 0.816 + 0.035 * y, 0.21, 0.226, 0.153, 1.08);
        if (!tropical) continue;
        // Splayed buttresses and paired descending vine stems joined at
        // their low point. Each arc is suspended from two branches.
        branch([
            [0.142 * x, 0.142 * y, -0.091, 0.022],
            [0.078 * x, 0.078 * y, 0.066, 0.028],
            [0, 0, 0.21 + 0.069 * y, 0.017]
        ]);
        const low = 0.25 + 0.122 * Math.sin(3.7 * i);
        for (const sign of [-1, 1]) {
            const path = [];
            for (let j = 0; j <= 6; j++) {
                const t = j / 6;
                const arc = sign * 0.085 * (1 - (1 - t) ** 3) + 0.013 * Math.sin(i + t * 11);
                const radial = r - 0.039 + 0.029 * Math.cos(i - t * 6);
                const u = radial * x + arc * y, v = radial * y - arc * x;
                const h = low + t * (z + 0.06 - low);
                path.push([u, v, h, sign > 0 ? 0.0052 : 0.0036]);
                if (j === 3 || j === 5) spray(u, v, h, 0.014, 0.014, 0.024, 1.55);
            }
            branch(path, 1.19);
        }
    }
    if (spire) {
        const base = positions.length / 3;
        branch([
            [0, 0, 0.75, 0.06],
            [0.003, 0, 0.9, 0.059],
            [0, 0.008, 0.973, 0.035],
            [0.009, 0, 1.035, 0.002]
        ], 1.14);
        for (let j = 1; j < 4; j++) {
            indices.push(base, base + j + 1, base + j, base + 15, base + 15 + j, base + 16 + j);
        }
        pineSprays(positions, vertex, indices);
    }
    const geometry = new THREE.InstancedBufferGeometry();
    const packed = (data, size) => new THREE.Float16BufferAttribute(data.map(THREE.DataUtils.toHalfFloat), size);
    geometry.setAttribute('position', packed(positions, 3));
    // Unit normals and the 0–2 light factor share a signed byte vector.
    // Keep the positional samples in half precision for the fine tips.
    const packedParts = new Int8Array(parts.length);
    for (let i = 0; i < parts.length; i += 4) {
        const scale = 127 / Math.hypot(parts[i], parts[i + 1], parts[i + 3]);
        packedParts[i] = Math.round(scale * parts[i]);
        packedParts[i + 1] = Math.round(scale * parts[i + 1]);
        packedParts[i + 2] = Math.round(63.5 * parts[i + 2]);
        packedParts[i + 3] = Math.round(scale * parts[i + 3]);
    }
    geometry.setAttribute('part', new THREE.Int8BufferAttribute(packedParts, 4, true));
    geometry.setIndex(indices);
    return geometry;
}
