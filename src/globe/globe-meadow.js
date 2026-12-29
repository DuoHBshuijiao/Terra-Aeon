const tau = 2 * Math.PI;

// Three vertices across each station give the leaf a raised, independently
// lit midrib. One shared tip avoids a zero-area pair of triangles at the apex.
// The shader bends this profile into long grass, sedge or a broad woodland leaf.
export const bladeIndices = 42;
export function rosette(p, indices, leaf) {
    for (let i = 0; i < 7; i++) {
        const angle = i * 2.39996;
        const reach = 0.19 + (0.36 * ((i * 5) % 7)) / 7;
        const height = 0.94 - 0.51 * reach + 0.11 * Math.sin(i * 3.73);
        const width = 0.72 + 0.29 * Math.cos(1.65 * i);
        const offset = p.length / 3;
        function station(t, side) {
            p.push(Math.sin(angle) * reach, height, Math.cos(angle) * reach);
            leaf.push(t, side, width);
        }
        for (const t of [0, 0.31, 0.61, 0.84]) {
            const j = p.length / 3;
            for (const side of [-1, 0, 1]) station(t, side);
            if (j === offset) continue;
            for (let k = j; k <= j + 1; k++) indices.push(k - 3, k - 2, k, k - 2, k + 1, k);
        }
        const tip = p.length / 3;
        station(1, 0);
        indices.push(tip - 3, tip - 2, tip, tip - 2, tip - 1, tip);
    }
}

// Two five-vertex blade strips share a summit to make one six-sided
// cushion. Earlier strips form the buried core even at the lowest LOD.
export function heath() {
    const vertices = [];
    for (let i = 0; i < 6; i++) {
        const angle = i * 2.39996;
        const x = i ? 0.39 * Math.cos(angle) : 0;
        const z = i ? 0.33 * Math.sin(angle) : 0;
        const radius = i ? 0.34 + 0.06 * Math.sin(i * 3.5) : 0.52;
        const height = i ? 0.27 + 0.095 * Math.cos(i * 2.1) : 0.46;
        for (let half = 0; half < 2; half++) {
            for (const k of [0, 1, -1, 2, 3]) {
                if (k === -1) vertices.push(x + 0.04, height, z, 0);
                else {
                    const a = angle + ((half * 3 + k) % 6) * (tau / 6);
                    vertices.push(x + radius * Math.cos(a), -0.065, z + radius * Math.sin(a), 0);
                }
            }
        }
    }
    // Crown shoots carry the pink bells of heather or the pale tips
    // of reindeer lichen. A broad base embeds each shoot in its host.
    for (let i = 0; i < 6; i++) {
        const a = 2.4 * i;
        const h = 0.43 + 0.19 * Math.cos(i * 1.53);
        for (const [t, w] of [
            [0, -0.044],
            [0, 0.044],
            [0.73, -0.055],
            [0.73, 0.055],
            [1, 0]
        ]) {
            const r = 0.11 + t * 0.14 + (i % 3) * 0.065;
            vertices.push(r * Math.cos(a) - w * Math.sin(a), h * t, r * Math.sin(a) + w * Math.cos(a), t);
        }
    }
    return vertices;
}

// A golden-angle fan with the first blades spread across the whole tuft.
// Lower tiers can drop the last rings without leaving a bare centre.
export function tuft(p, indices, fronds, reeds) {
    for (let i = 0; i < 18; i++) {
        const a = i * 2.39996,
            u = Math.sin(a),
            v = Math.cos(a);
        const reach = 0.16 + 0.32 * (((i * 7) % 18) / 18);
        const bend = 0.09 + 0.23 * (0.5 + 0.5 * Math.sin(2.9 * i));
        const h = 1.05 - reach * 0.83 + 0.21 * Math.cos(1.54 * i);
        const width = 0.03 + 0.014 * Math.sin(1.88 * i);
        const base = p.length / 3;
        for (const [t, w] of [
            [-0.21, width],
            [0.55, width * 0.78]
        ]) {
            const lean = reach + bend * t * Math.abs(t);
            for (const side of [-w, w]) p.push(u * lean + v * side, t * h, v * lean - u * side);
        }
        p.push(u * (reach + bend), h, v * (reach + bend));
        // Groups of three overlapping leaflets form an arching fan.
        const arm = i % 6,
            side = Math.floor(i / 6) - 1;
        const angle = arm * 2.4;
        const span = 0.67 + 0.13 * Math.sin(arm * 1.63);
        const rise = 0.45 + 0.13 * Math.cos(arm * 1.3);
        for (const [t, w] of [
            [0, -0.018],
            [0, 0.018],
            [0.55, -0.084],
            [0.55, 0.084],
            [1, 0]
        ]) {
            const len = t * span * (1 - 0.19 * Math.abs(side));
            const across = side * t * 0.225 + w;
            fronds.push(
                len * Math.cos(angle) + across * Math.sin(angle),
                -0.06 + rise * (t * 3.26 - t * t * 2.61) - Math.abs(across) * 0.19,
                len * Math.sin(angle) - across * Math.cos(angle)
            );
        }
        // Three upright stems carry tapered, rust-coloured seed spikes.
        // The outer twelve ribbons are shorter arching bank leaves.
        if (i < 6) {
            const angle = ((i % 3) * tau) / 3;
            const spike = i >= 3;
            const height = 1 - 0.095 * (i % 3);
            const profile = spike
                ? [
                      [0.77, -0.013],
                      [0.77, 0.013],
                      [0.94, -0.019],
                      [0.94, 0.019],
                      [1.02, 0]
                  ]
                : [
                      [-0.07, -0.008],
                      [-0.07, 0.008],
                      [0.77, -0.006],
                      [0.77, 0.006],
                      [0.88, 0]
                  ];
            for (const [t, side] of profile) {
                const lean = 0.04 + t * 0.12;
                reeds.push(
                    Math.sin(angle) * lean + Math.cos(angle) * side,
                    t * height,
                    Math.cos(angle) * lean - Math.sin(angle) * side,
                    spike ? 1 : 0
                );
            }
        } else {
            for (let j = base * 3; j < p.length; j += 3) reeds.push(p[j] * 0.39, p[j + 1] * 0.79, p[j + 2] * 0.39, 0);
        }
        indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2, base + 2, base + 3, base + 4);
    }
}

// Three tilted, cupped flowers. Keep each corolla rigid in the gusts by
// evaluating wind at its own stem height. Petal, pollen and stem are lit
// separately. Each complete stem can be dropped at lower detail.
export function flowers(p, indices, parts) {
    for (let k = 0; k < 3; k++) {
        const x = [0.11, -0.24, 0.09][k],
            z = [0.12, 0, -0.27][k],
            h = [1, 0.82, 0.68][k];
        const angle = 2.4 * k;
        const stem = p.length / 3;
        for (let i = 0; i < 2; i++) {
            const u = i === 0 ? 0.009 : 0,
                v = i ? 0.009 : 0;
            for (const t of [0, 0.56, 1])
                for (const sign of [-1, 1]) {
                    const bend = 0.45 + 0.55 * t * t;
                    p.push(x * bend + sign * u, t * (h + 0.019) - 0.04 * (1 - t), z * bend + sign * v);
                    parts.push(0, t * h);
                }
            for (let j = stem + i * 6; j < stem + i * 6 + 4; j += 2) indices.push(j, j + 1, j + 2, j + 1, j + 2, j + 3);
        }
        function vertex(r, a, lift, part) {
            const dx = r * Math.sin(a),
                dz = r * Math.cos(a);
            p.push(x + dx, h + lift + 0.58 * (dx * Math.cos(angle) + dz * Math.sin(angle)), z + dz);
            parts.push(part, h);
        }
        const disk = p.length / 3;
        vertex(0, 0, 0.019, 1);
        for (let i = 0; i < 6; i++) vertex(0.029, angle + (i * tau) / 6, 0.004, 1);
        for (let i = 0; i < 6; i++) {
            // Each fluted petal begins at the actual edge of the pollen
            // disk. The previous floating diamonds left a visible gap.
            const left = disk + 1 + i,
                right = disk + 1 + ((i + 1) % 6);
            indices.push(disk, left, right);
            const a = angle + ((i + 0.5) * tau) / 6;
            const r = 0.091 + 0.009 * Math.sin(a * 2.7);
            const j = p.length / 3;
            vertex(r * 0.67, a, 0.009, 2);
            vertex(r * 0.69, a - 0.49, 0.023, 2);
            vertex(r * 0.91, a - 0.28, 0.036, 2);
            vertex(r, a, 0.029, 2);
            vertex(r * 0.91, a + 0.28, 0.031, 2);
            vertex(r * 0.69, a + 0.49, 0.019, 2);
            indices.push(j, right, left, j, left, j + 1, j, j + 5, right);
            for (let n = j + 1; n < j + 5; n++) indices.push(j, n, n + 1);
        }
    }
}

// A raceme and a grass panicle share the stem, indices and six nodes.
// Each pass around the stem adds one complete spiral of closed florets.
// Keep a full-height silhouette even when dropping the two outer spirals.
const nodes = 6;
export const spiralIndices = nodes * 6 * 3;
export function spikes(p, indices, parts, plume) {
    function stem(t) {
        return 0.11 * t * t - 0.032 * t;
    }
    const level = (i) => 0.67 + 0.06 * i;
    for (let i = -2; i < nodes; i++) {
        const t = i === -2 ? -0.063 : i === -1 ? 0.36 : level(i);
        const radius = 0.007 - 0.004 * t;
        const j = p.length / 3;
        for (let side = 0; side < 3; side++) {
            const a = (side * tau) / 3;
            const x = stem(t) + radius * Math.cos(a);
            const z = radius * Math.sin(a);
            p.push(x, t, z);
            plume.push(x, t, z);
            parts.push(0, 0);
            if (i === -2) continue;
            const l = j + side,
                r = j + ((side + 1) % 3);
            indices.push(l - 3, r - 3, l, l, r - 3, r);
        }
    }
    for (let turn = 0; turn < 3; turn++) {
        for (let i = 0; i < nodes; i++) {
            const t = level(i);
            const a = i * 2.39996 + (tau / 3) * turn;
            const u = Math.cos(a),
                v = Math.sin(a);
            const scale = (1 - (0.46 * i) / (nodes - 1)) * (1 + 0.13 * Math.sin(3.7 * a));
            const j = p.length / 3;
            // The compact bells curl up around a pale ridge. Grass spikelets
            // are narrower, with a much longer, ascending awn at the tip.
            function vertex(r, w, y, light) {
                const x = r * u - w * v,
                    z = r * v + w * u;
                p.push(stem(t) + x * scale, t + y * scale, z * scale);
                const side = w * scale * 0.39,
                    run = r * scale * 1.34;
                plume.push(stem(t) + run * u - side * v, t + (y * 1.45 + r * 0.64) * scale, run * v + side * u);
                parts.push(u * light, v * light);
            }
            vertex(0, 0, 0, 0.16);
            vertex(0.042, -0.032, 0.012, 0.57);
            vertex(0.042, 0.032, 0.012, 0.79);
            vertex(0.026, 0, 0.055, 1.1);
            vertex(0.078, 0, 0.049, 0.92);
            for (let k = 0; k < 3; k++) {
                const l = j + k + 1,
                    r = j + ((k + 1) % 3) + 1;
                indices.push(j, l, r, j + 4, r, l);
            }
        }
    }
}

// Interlocking leaf volumes. The core is buried so a clump sits firmly
// even on inclined ground, with smaller lit steps breaking the silhouette.
export function scrub(p, indices) {
    function box(x, y, z, w, h, d) {
        const j = p.length / 3;
        for (const v of [-1, 1])
            for (const t of [-1, 1]) for (const u of [-1, 1]) p.push(x + w * u, y + h * v, z + d * t);
        for (const [a, b, c, e] of [
            [0, 1, 3, 2],
            [4, 6, 7, 5],
            [0, 4, 5, 1],
            [2, 3, 7, 6],
            [0, 2, 6, 4],
            [1, 5, 7, 3]
        ])
            indices.push(j + a, j + b, j + c, j + a, j + c, j + e);
    }
    box(0, 0, 0, 0.55, 0.6, 0.51);
    box(-0.09, 0.64, -0.05, 0.43, 0.28, 0.36);
    for (let i = 0; i < 9; i++) {
        const a = (tau * ((4 * i) % 9)) / 9,
            x = 0.64 * Math.cos(a),
            z = 0.57 * Math.sin(a);
        const h = 0.19 + 0.11 * Math.sin(i * 1.86);
        box(x, h, z, 0.28, 0.35, 0.25);
        box(x * 0.88, h + 0.36, z * 0.91, 0.21, 0.17, 0.18);
        box(x * 1.28, h + 0.19, z * 1.35, 0.16, 0.14, 0.12);
        box(x * 0.55, h + 0.65, z * 0.59, 0.15, 0.12, 0.14);
    }
}
