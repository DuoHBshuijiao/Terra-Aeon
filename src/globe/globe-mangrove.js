import * as THREE from 'three';

// Coordinates follow the near evergreen shader. The branch fork at 0.51
// is remapped to the individual trunk height, including on the mid LOD.
export const mangroveProfile = { height: 5.6, width: 7.4, trunk: 0.39, foliage: '#42732e' };

export function mangroveGeometry() {
    const points = [],
        parts = [],
        triangles = [];
    function join(start, sides) {
        for (let i = 0; i < sides; i++) {
            const a = start + i,
                b = start + ((i + 1) % sides);
            triangles.push(a - sides, b - sides, b, a - sides, b, a);
        }
    }
    // Section centres bend out over the mud. The tapered feet continue
    // below the sampled surface so small variations do not detach them.
    function branch(sections) {
        const sides = 5;
        for (let j = 0; j < sections.length; j++) {
            const [x, y, z, radius] = sections[j];
            const [x0, y0, z0] = sections[Math.max(0, j - 1)];
            const [x1, y1, z1] = sections[Math.min(sections.length - 1, j + 1)];
            const start = points.length / 3;
            for (let i = 0; i < sides; i++) {
                const a = (i * 2 * Math.PI) / sides,
                    u = Math.cos(a),
                    v = Math.sin(a);
                const nz = -((x1 - x0) * u + (y1 - y0) * v) / (z1 - z0);
                points.push(x + u * radius, y + v * radius, z);
                parts.push(u, v, -1, nz);
            }
            if (j) join(start, sides);
        }
    }
    function crown(x, y, top, radius, depth, angle) {
        const sides = 7;
        const bottom = points.length / 3;
        points.push(x, y, top - depth);
        parts.push(0, 0, 0.53, -1);
        for (const [h, r, light, nz] of [
            [0.16, 0.8, 0.66, -0.62],
            [0.44, 1, 0.85, 0.02],
            [0.76, 0.87, 1.07, 0.59],
            [0.92, 0.52, 1.2, 1.45]
        ]) {
            const start = points.length / 3;
            for (let i = 0; i < sides; i++) {
                const a = angle + (2 * Math.PI * i) / sides + h * 0.29,
                    u = Math.cos(a),
                    v = Math.sin(a);
                const tip = 1 + 0.12 * Math.sin(3 * a + angle);
                points.push(x + radius * r * u * tip, y + radius * r * v * tip, top - depth * (1 - h));
                parts.push(u, v, light * tip, nz);
            }
            if (start === bottom + 1) {
                for (let i = 0; i < sides; i++) triangles.push(bottom, start + ((i + 1) % sides), start + i);
            } else join(start, sides);
        }
        const peak = points.length / 3;
        points.push(x, y, top);
        parts.push(0, 0, 1.36, 1);
        for (let i = 0; i < sides; i++) triangles.push(peak - sides + i, peak - sides + ((i + 1) % sides), peak);
    }
    branch([
        [0, 0, -0.066, 0.024],
        [0.006, 0, 0.39, 0.035],
        [-0.03, 0.015, 0.76, 0.017]
    ]);
    for (let i = 0; i < 8; i++) {
        const a = i * 2.4,
            x = Math.cos(a),
            y = Math.sin(a);
        const r = 0.17 + 0.045 * Math.cos(a * 4);
        branch([
            [x * r, y * r, -0.065, 0.01],
            [x * r * 0.9, y * r * 0.9, 0.17, 0.012],
            [x * r * 0.57, y * r * 0.57, 0.29 + 0.05 * Math.sin(a), 0.018],
            [0, 0, 0.41 + 0.055 * Math.sin(a), 0.025]
        ]);
    }
    for (let i = 0; i < 6; i++) {
        const a = (Math.PI * i) / 3,
            x = 0.262 * Math.cos(a),
            y = 0.262 * Math.sin(a),
            top = 0.86 + 0.052 * Math.cos(i * 2.7);
        branch([
            [0, 0, 0.37, 0.021],
            [x * 0.55, y * 0.55, 0.49, 0.018],
            [x, y, top - 0.23, 0.011]
        ]);
        crown(x, y, top, 0.24, 0.35, a);
    }
    crown(-0.03, 0.015, 1, 0.29, 0.37, 1.4);
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
    geometry.setAttribute('part', new THREE.Float32BufferAttribute(parts, 4));
    geometry.setIndex(triangles);
    return geometry;
}
