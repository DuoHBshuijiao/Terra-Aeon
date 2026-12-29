'use strict';

// Standalone so the comparison harness can also inject makeGround.toString()
// into a page with its own THREE instance. Both versions use the same centres.
function makeGround(THREE, heights, colors, n, step, block = 0) {
    const cells = n * n;
    if (!Number.isInteger(n) || n < 1 || heights.length !== cells || colors.length !== cells * 3)
        throw new RangeError('高程和线性 RGB 必须匹配同一个方形格网');
    if (!(step > 0 && Number.isFinite(step) && block >= 0 && Number.isFinite(block)))
        throw new RangeError('格距必须为正，方块高度不能为负');

    // Count each interior step once. Avoid a bounding box, a bottom surface
    // or a second coincident wall contributed by the lower neighbour.
    let faces = (n - 1) ** 2;
    let levels;
    if (block > 0) {
        levels = new Float32Array(cells);
        faces = cells;
        for (let i = 0; i < cells; i++) {
            levels[i] = Math.round(heights[i] / block) * block;
            const h = levels[i];
            if (i % n && levels[i - 1] !== h) faces++;
            if (i >= n && levels[i - n] !== h) faces++;
        }
    }

    const vertices = levels ? 4 * faces : cells;
    const positions = new Float32Array(vertices * 3);
    const rgb = levels ? new Float32Array(vertices * 3) : colors;
    const normals = levels ? new Int8Array(vertices * 3) : null;
    const Index = vertices > 65535 ? Uint32Array : Uint16Array;
    const indices = new Index(faces * 6);
    let k = 0;
    function quad(a, b, c, d) {
        indices[k++] = a;
        indices[k++] = b;
        indices[k++] = c;
        indices[k++] = c;
        indices[k++] = b;
        indices[k++] = d;
    }

    if (!levels) {
        for (let i = 0; i < cells; i++) {
            const x = i % n,
                z = Math.floor(i / n);
            positions[i * 3] = x * step;
            positions[i * 3 + 1] = heights[i];
            positions[i * 3 + 2] = z * step;
            if (x + 1 < n && z + 1 < n) quad(i, i + n, i + 1, i + n + 1);
        }
    } else {
        // Disjoint vertices preserve sharp edges. The six axis normals are
        // exactly representable in signed normalised bytes.
        let v = 0;
        function point(x, y, z) {
            positions[v++] = x;
            positions[v++] = y;
            positions[v++] = z;
        }
        function finish(cell, nx, ny, nz) {
            const a = v / 3 - 4;
            quad(a, a + 1, a + 2, a + 3);
            const shade = ny ? 1 : 0.78;
            for (let j = v - 12; j < v; j += 3) {
                normals[j] = nx * 127;
                normals[j + 1] = ny * 127;
                normals[j + 2] = nz * 127;
                rgb[j] = colors[cell * 3] * shade;
                rgb[j + 1] = colors[cell * 3 + 1] * shade;
                rgb[j + 2] = colors[cell * 3 + 2] * shade;
            }
        }
        for (let i = 0; i < cells; i++) {
            const x = i % n,
                z = Math.floor(i / n),
                h = levels[i];
            const left = (x - 0.5) * step,
                right = (x + 0.5) * step;
            const near = (z - 0.5) * step,
                far = (z + 0.5) * step;
            point(left, h, near);
            point(left, h, far);
            point(right, h, near);
            point(right, h, far);
            finish(i, 0, 1, 0);
            // The signed height difference turns the normal toward the lower cell.
            if (x + 1 < n && levels[i + 1] !== h) {
                const other = levels[i + 1];
                point(right, other, near);
                point(right, h, near);
                point(right, other, far);
                point(right, h, far);
                finish(h > other ? i : i + 1, Math.sign(h - other), 0, 0);
            }
            if (z + 1 < n && levels[i + n] !== h) {
                const other = levels[i + n];
                point(left, other, far);
                point(right, other, far);
                point(left, h, far);
                point(right, h, far);
                finish(h > other ? i : i + n, 0, 0, Math.sign(h - other));
            }
        }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(rgb, 3));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    if (normals) geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3, true));
    else {
        geometry.computeVertexNormals();
        if (n === 1) geometry.attributes.normal.setY(0, 1);
    }
    return geometry;
}

module.exports = { makeGround };
