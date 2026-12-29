'use strict';

// Binary surface nets on voxel centres. Outside the volume is air, including
// below y=0, so even an isolated one-cell twig has a closed surface.
function makeFacets(THREE, volume) {
    const { nx, ny, nz, cells, palette, dx, dy, dz } = volume;
    const positions = [],
        colors = [];
    const masks = new Uint8Array((nx + 1) * (ny + 1) * (nz + 1));
    const shapes = new Array(256);
    const cornerIndex = (x, y, z) => x + (nx + 1) * (z + (nz + 1) * y);
    const cell = (x, y, z) => x + nx * (z + nz * y);
    const X = (i) => i & 1,
        Y = (i) => (i >> 1) & 1,
        Z = (i) => i >> 2;
    let top = 0;
    for (let y = 0; y < ny; y++)
        for (let z = 0; z < nz; z++)
            for (let x = 0; x < nx; x++) {
                if (!cells[cell(x, y, z)]) continue;
                top = y + 1;
                for (let i = 0; i < 8; i++) masks[cornerIndex(x + X(i), y + Y(i), z + Z(i))] |= 1 << (7 ^ i);
            }

    // Solve at most 254 local patterns. Split disconnected solids in a
    // dual cell so diagonally touching leaves do not pinch into one vertex.
    function solve(mask) {
        const offsets = new Array(8);
        let pending = mask;
        while (pending) {
            let queue = pending & -pending;
            let component = 0,
                count = 0,
                sx = 0,
                sy = 0,
                sz = 0;
            while (queue) {
                const bit = queue & -queue;
                const i = 31 - Math.clz32(bit);
                queue ^= bit;
                pending ^= bit;
                component |= bit;
                for (const axis of [1, 2, 4]) {
                    const neighbour = 1 << (i ^ axis);
                    if (mask & neighbour) {
                        queue |= neighbour & pending;
                        continue;
                    }
                    // Each sign change contributes one edge midpoint.
                    if (axis !== 1) sx += X(i) - 0.5;
                    if (axis !== 2) sy += Y(i) - 0.5;
                    if (axis !== 4) sz += Z(i) - 0.5;
                    count++;
                }
            }
            // Bias slightly toward the voxel corner to preserve thin stems.
            const weight = 0.84 / count;
            const point = [sx * weight, sy * weight, sz * weight];
            for (let i = 0; i < 8; i++) if (component & (1 << i)) offsets[i] = point;
        }
        return offsets;
    }

    function point(x, y, z, i) {
        x += X(i);
        y += Y(i);
        z += Z(i);
        const mask = masks[cornerIndex(x, y, z)];
        const offsets = (shapes[mask] ??= solve(mask));
        const [u, v, w] = offsets[7 ^ i];
        return [(x + u - nx * 0.5) * dx, (y === 0 || y === top ? y : y + v) * dy, (z + w - nz * 0.5) * dz];
    }
    // In a checkerboard cross-section two diagonal voxels share an edge.
    // If the voxels connect again at both ends, both dual quads would use
    // exactly the same edge. Route each pair of faces through a separate
    // midpoint, nudged toward the owning voxel, only at those saddles.
    function saddle(x, y, z, a, b, p, q) {
        const across = 7 ^ a ^ b;
        const axis = across & -across;
        const owner = 7 ^ a;
        const m = masks[cornerIndex(x + X(a), y + Y(a), z + Z(a))];
        if (m & ((1 << (owner ^ axis)) | (1 << (owner ^ across ^ axis)))) return;
        if (shapes[m][owner] !== shapes[m][owner ^ across]) return;
        const n = masks[cornerIndex(x + X(b), y + Y(b), z + Z(b))];
        const end = 7 ^ b;
        if (shapes[n][end] !== shapes[n][end ^ across]) return;
        return [
            (p[0] + q[0]) / 2 + (1 - X(a) - X(b)) * dx * 0.08,
            (p[1] + q[1]) / 2 + (1 - Y(a) - Y(b)) * dy * 0.08,
            (p[2] + q[2]) / 2 + (1 - Z(a) - Z(b)) * dz * 0.08
        ];
    }

    function face(x, y, z, color, ...corners) {
        const points = corners.map((a) => point(x, y, z, a));
        const ring = [];
        for (let i = 0; i < 4; i++) {
            const j = (i + 1) % 4;
            ring.push(points[i]);
            const split = saddle(x, y, z, corners[i], corners[j], points[i], points[j]);
            if (split) ring.push(split);
        }
        const start = positions.length;
        if (ring.length === 4) positions.push(...ring[0], ...ring[1], ...ring[2], ...ring[0], ...ring[2], ...ring[3]);
        else {
            const centre = [0, 1, 2].map((j) => points.reduce((sum, p) => sum + p[j], 0) / 4);
            for (let i = 0; i < ring.length; i++) positions.push(...centre, ...ring[i], ...ring[(i + 1) % ring.length]);
        }
        for (let i = start; i < positions.length; i += 3) colors.push(color.r, color.g, color.b);
    }
    // Emit a dual quad only where a solid meets air. Winding points away
    // from the solid; adjoining wood and foliage never get internal walls.
    for (let y = 0; y < ny; y++)
        for (let z = 0; z < nz; z++)
            for (let x = 0; x < nx; x++) {
                const k = cell(x, y, z);
                if (!cells[k]) continue;
                const color = palette[cells[k]];
                if (!x || !cells[k - 1]) face(x, y, z, color, 0, 4, 6, 2);
                if (x + 1 === nx || !cells[k + 1]) face(x, y, z, color, 1, 3, 7, 5);
                if (!y || !cells[k - nx * nz]) face(x, y, z, color, 0, 1, 5, 4);
                if (y + 1 === ny || !cells[k + nx * nz]) face(x, y, z, color, 2, 6, 7, 3);
                if (!z || !cells[k - nx]) face(x, y, z, color, 0, 2, 3, 1);
                if (z + 1 === nz || !cells[k + nx]) face(x, y, z, color, 4, 5, 7, 6);
            }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    return geometry;
}

module.exports = { makeFacets };
