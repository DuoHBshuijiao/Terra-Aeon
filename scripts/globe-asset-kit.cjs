'use strict';

// Shared by the block and faceted experiments. Each profile describes the
// horizontal reach of successive tiers, from the lowest branches to the tip.
const profiles = {
    spire: [1, 0.93, 0.8, 0.64, 0.46, 0.28, 0.05],
    round: [0.54, 0.89, 1, 0.94, 0.67, 0.36],
    umbrella: [0.57, 1, 0.92, 0.6],
    bush: [0.87, 1, 0.71, 0.31],
    rock: [1, 0.96, 0.78, 0.45]
};

function assetVolume(THREE, recipe, seed, season = 0) {
    const { form, height, width, trunk, foliage, wood, deciduous } = recipe;
    if (!Object.hasOwn(profiles, form) || !Number.isInteger(seed) || ![0, 1, 2].includes(season))
        throw new RangeError('Invalid asset form, seed or season');
    if (![height, width, trunk].every(Number.isFinite) || height <= 0 || width <= 0 || trunk < 0 || trunk >= 1)
        throw new RangeError('Width and height must be positive, with a trunk fraction in [0, 1)');
    let state = seed | 0;
    function random() {
        state = (state + 0x6d2b79f5) | 0;
        let x = Math.imul(state ^ (state >>> 15), 1 | state);
        x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
        return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    }
    const clamp = (x, low, high) => Math.max(low, Math.min(high, x));
    const vary = (n) => Math.round((random() * 2 - 1) * n);
    const stone = form === 'rock',
        compact = stone || form === 'bush';
    const half = compact ? 5 : clamp(Math.round((13 * width) / height), 4, 8);
    const nx = 2 * half + 1,
        nz = nx,
        ny = clamp(Math.round((nx * height) / width), 6, 28);
    const dx = width / nx,
        dy = height / ny,
        dz = dx;
    const cells = new Uint8Array(nx * nz * ny);
    const base = stone ? 0 : Math.min(ny - 2, Math.round(trunk * ny));
    const crown = ny - base,
        naked = season === 2 && deciduous && !stone;
    // Consume exactly the same seed sequence in every season.
    const warm = random();
    const color = new THREE.Color(foliage).multiplyScalar(0.88 + random() * 0.24);
    if (season === 1 && deciduous && !stone)
        color.lerp(new THREE.Color(0xac4123).lerp(new THREE.Color(0xe6a534), warm), 0.88);
    const palette = [new THREE.Color(0), new THREE.Color(wood)];
    for (const brightness of [0.59, 0.77, 0.94, 1.09, 1.23]) {
        const tint = color.clone().multiplyScalar(brightness);
        const peak = Math.max(tint.r, tint.g, tint.b);
        palette.push(peak > 1 ? tint.multiplyScalar(1 / peak) : tint);
    }
    const snow = palette.push(new THREE.Color(0xdce6eb)) - 1;
    function put(x, y, z, id) {
        cells[x + half + nx * (z + half + nz * y)] = id;
    }
    // Face-connected stair steps keep thin twigs connected even after leaf fall.
    function stem(y, x1, y1, z1) {
        let x = 0,
            z = 0;
        const y0 = y,
            steps = Math.max(Math.abs(x1), Math.abs(z1), y1 - y, 1);
        for (let i = 1; i <= steps; i++) {
            x = Math.round((x1 * i) / steps);
            put(x, y, z, 1);
            z = Math.round((z1 * i) / steps);
            put(x, y, z, 1);
            y = y0 + Math.round(((y1 - y0) * i) / steps);
            put(x, y, z, 1);
        }
    }
    if (!stone) for (let y = 0; y < ny; y++) put(0, y, 0, 1);
    // Both crown lobes and outcrops are clipped boxes. The same integer
    // volume drives block faces, smooth geometry and per-season colours.
    function mass(cx, cz, y0, y1, rx, rz, id) {
        if (naked) return;
        const u = Math.floor(rx * 0.57),
            v = Math.floor(rz * 0.57);
        for (let z = Math.max(-half, cz - rz); z <= Math.min(half, cz + rz); z++)
            for (let x = Math.max(-half, cx - rx); x <= Math.min(half, cx + rx); x++) {
                if (Math.abs(x - cx) > u && Math.abs(z - cz) > v) continue;
                for (let y = y0; y < y1; y++) put(x, y, z, id);
            }
    }
    const profile = profiles[form],
        tiers = Math.min(crown, profile.length);
    const phase = random() * Math.PI * 2;
    const lobes = [];
    let y0 = base;
    for (let i = 0; i < tiers; i++) {
        const t = i / (tiers - 1),
            ratio = profile[Math.round(t * (profile.length - 1))];
        const y1 =
            i === tiers - 1
                ? ny
                : clamp(base + Math.round(((i + 1) * crown) / tiers) + vary(0.72), y0 + 1, ny - tiers + i + 1);
        const span = Math.round(half * ratio);
        const rx = ratio === 1 ? half : clamp(span + vary(0.67), 0, half);
        const rz = clamp(span + vary(0.92), 0, half);
        const cx = vary(Math.min(half - rx, Math.floor(rx / 2), 1)),
            cz = vary(Math.min(half - rz, Math.floor(rz / 2), 1));
        const tint = 2 + Math.round(4 * t);
        const trim = form === 'spire' && y1 - y0 > 1 && span >= 2 ? 1 : 0;
        lobes.push([cx, cz, y0, y1 - trim, rx, rz, tint]);
        if (trim) lobes.push([0, 0, y1 - 1, y1, Math.max(0, rx - 2), Math.max(0, rz - 2), tint]);
        const number = span < 2 ? 0 : form === 'spire' ? Number(random() > 0.25) : 1 + Math.floor(random() * 2);
        for (let k = 0; k < number; k++) {
            const angle = phase + i * 2.4 + k * 2.9 + 0.6 * random();
            // Anchor each secondary mass in an occupied cell of its parent.
            const x = cx + Math.round(Math.cos(angle) * rx);
            const reach = Math.abs(x - cx) > Math.floor(rx * 0.57) ? Math.floor(rz * 0.57) : rz;
            const z = cz + Math.round(Math.sin(angle) * reach);
            const r = Math.max(1, Math.round(span * (0.24 + 0.22 * random())));
            const bottom = Math.max(base, y0 - Math.max(0, vary(1)));
            const top = Math.min(ny, Math.max(y0 + 1, y1 + vary(1)));
            if (!stone) stem(Math.max(0, bottom - 1 - r), x, bottom, z);
            lobes.push([x, z, bottom, top, r, r, clamp(tint + vary(1), 2, 6)]);
        }
        y0 = y1;
    }
    for (const lobe of lobes) mass(...lobe);
    if (season === 2 && !naked) {
        const layer = nx * nz;
        for (let i = cells.length - 1; i >= 0; i--) if (cells[i] > 1 && !cells[i + layer]) cells[i] = snow;
    }
    return { nx, ny, nz, cells, palette, dx, dy, dz };
}

function makeAsset(THREE, recipe, seed, season = 0) {
    return makeBlocks(THREE, assetVolume(THREE, recipe, seed, season));
}

function makeBlocks(THREE, volume) {
    const { nx, ny, nz, cells, palette, dx, dy, dz } = volume;
    const size = [nx, ny, nz],
        stride = [1, nx * nz, nx];
    const positions = [],
        colors = [],
        normals = [],
        indices = [];
    const mask = new Uint8Array(Math.max(nx * ny, nx * nz, ny * nz));
    // Sweep all six directions. Only cells next to air contribute faces.
    // Merge coplanar rectangles with identical palette indices.
    for (let axis = 0; axis < 3; axis++)
        for (const sign of [-1, 1]) {
            const u = (axis + 1) % 3,
                v = (axis + 2) % 3,
                w = size[u],
                h = size[v];
            const shade = axis === 1 ? (sign > 0 ? 1 : 0.59) : axis === 0 ? 0.92 : 0.85;
            const normal = [0, 0, 0],
                p = [0, 0, 0];
            normal[axis] = sign;
            for (let k = 0; k < size[axis]; k++) {
                const boundary = k + sign < 0 || k + sign === size[axis];
                for (let b = 0; b < h; b++)
                    for (let a = 0; a < w; a++) {
                        const index = k * stride[axis] + a * stride[u] + b * stride[v];
                        mask[b * w + a] = boundary || !cells[index + sign * stride[axis]] ? cells[index] : 0;
                    }
                p[axis] = k + (sign > 0 ? 1 : 0);
                function corner(a, b, tint) {
                    p[u] = a;
                    p[v] = b;
                    positions.push((p[0] - nx / 2) * dx, p[1] * dy, (p[2] - nz / 2) * dz);
                    colors.push(tint.r * shade, tint.g * shade, tint.b * shade);
                    normals.push(...normal);
                }
                for (let b = 0; b < h; b++)
                    for (let a = 0; a < w; a++) {
                        const id = mask[b * w + a];
                        if (!id) continue;
                        let x = a + 1,
                            y = b + 1;
                        while (x < w && mask[b * w + x] === id) x++;
                        rows: while (y < h) {
                            for (let i = a; i < x; i++) if (mask[y * w + i] !== id) break rows;
                            y++;
                        }
                        for (let j = b; j < y; j++) mask.fill(0, j * w + a, j * w + x);
                        const i = positions.length / 3,
                            c = palette[id];
                        corner(a, b, c);
                        corner(x, b, c);
                        corner(x, y, c);
                        corner(a, y, c);
                        const q = i + (sign > 0 ? 1 : 3),
                            s = i + (sign > 0 ? 3 : 1);
                        indices.push(i, q, i + 2, i, i + 2, s);
                    }
            }
        }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    g.setIndex(indices);
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
}

module.exports = { makeAsset, makeBlocks, assetVolume };
