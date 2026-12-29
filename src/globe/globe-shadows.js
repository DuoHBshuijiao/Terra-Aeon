import * as THREE from 'three';

// Two live geographic footprints (current and fading), each covering
// close ground, valley, ridge and distant mountains. RGBA8 holds lost direct light, lost sky, and a local east/north normal.
export const shadowBytes = (width, rows) => 32 * width * rows + 16 * Math.max(width, rows);
const clamp = (x) => Math.max(0, Math.min(1, x));
const smooth = (t) => t * t * (3 - 2 * t);

export function solarFrame(terrain, spec, sun) {
    const lon = 2 * Math.PI * ((spec.x0 + (spec.width - 1) * spec.stepX * 0.5) / terrain.width - 0.5);
    const lat = Math.PI * (0.5 - (spec.y0 + (spec.rows - 1) * spec.step * 0.5) / terrain.height);
    const c = Math.cos(lat),
        s = Math.sin(lat);
    const planar = Math.cos(lon) * sun.x - Math.sin(lon) * sun.z;
    // P2 rows run south. Longitude can exceed 180 degrees in the apron.
    return {
        east: -Math.sin(lon) * sun.x - Math.cos(lon) * sun.z,
        south: s * planar - c * sun.y,
        up: c * planar + s * sun.y,
        // The local tangent approximation loses meaning when a window spans a pole.
        fade: 1 - smooth(clamp(((spec.width * spec.stepX) / terrain.width - 0.018) / 0.065))
    };
}

// A separable [1,4,6,4,1] filter over the projected mask only. Reuse the
// sweep's two scanlines. Keep surface normals, river coverage and AO sharp.
function soften(pixels, width, rows, scratch) {
    for (const vertical of [false, true]) {
        const count = vertical ? width : rows;
        const length = vertical ? rows : width;
        const step = vertical ? 4 * width : 4;
        const stride = vertical ? 4 : 4 * width;
        for (let line = 0; line < count; line++) {
            const offset = line * stride;
            for (let i = 0; i < length; i++) scratch[i + 2] = pixels[offset + i * step];
            scratch[0] = scratch[1] = scratch[length + 2] = scratch[length + 3] = 0;
            for (let i = 1; i < length - 1; i++) {
                const sum = scratch[i] + scratch[i + 4] + 4 * (scratch[i + 1] + scratch[i + 3]) + 6 * scratch[i + 2];
                pixels[offset + i * step] = Math.round(sum / 16);
            }
        }
    }
}

// One sweep from the sunward edge. Interpolate the height and travel distance
// of the upstream shadow boundary, not the binary visibility. Distance gives
// a finite stellar-disc penumbra and a curvature correction. O(width*rows).
export function sweepShadow(surface, light, scale, radius, disk, pixels, scratch, updateSky = true) {
    const { width, rows } = surface.spec;
    const { elevation: z, dxMeters: dx, dyMeters: dy } = surface.relief;
    const { east, south, up, fade } = light;
    const vx = east / dx,
        vy = south / dy;
    const xMajor = Math.abs(vx) >= Math.abs(vy);
    const stride = xMajor ? 1 : width;
    const cross = xMajor ? width : 1;
    const size = xMajor ? width : rows,
        across = xMajor ? rows : width;
    const speed = Math.max(1e-12, Math.abs(vx), Math.abs(vy));
    const near = (xMajor ? vx : vy) > 0 ? size - 1 : 0;
    const dir = near ? -stride : stride;
    const drift = (xMajor ? vy : vx) / speed;
    const step = drift < 0 ? -1 : 1,
        blend = Math.abs(drift);
    const ds = Math.hypot(east, south) / speed;
    const cast = up > 0 && ds > 0 && fade > 0;
    const drop = up / speed;
    const strength = fade * smooth(clamp(up / 0.012));
    const bias = Math.max(0.01, ds * 0.009);
    const blur = Math.max(0.02, ds * 0.033);
    const slope = Math.min(0.5, Math.tan(disk) / Math.max(0.12, 1 - up * up));
    const diagonal = Math.hypot(dx, dy);
    let src = 0,
        dst = across * 2;
    let shaded = 0;
    for (let line = 0; line < size; line++) {
        let i = near * stride + line * dir;
        for (let k = 0; k < across; k++, i += cross) {
            const h = z[i] * scale;
            let boundary = h,
                distance = 0,
                loss = 0;
            if (cast && line && k + step >= 0 && k + step < across) {
                const a = src + k,
                    b = a + step;
                const prev = scratch[a] + blend * (scratch[b] - scratch[a]);
                const past = scratch[a + across] + blend * (scratch[b + across] - scratch[a + across]);
                const ray = prev - drop - (ds * (past + 0.5 * ds)) / radius;
                if (ray > h) {
                    boundary = ray;
                    distance = past + ds;
                    const soft = blur + distance * slope;
                    loss = strength * smooth(clamp((ray - h - bias) / (soft * 2)));
                }
            }
            scratch[dst + k] = boundary;
            scratch[dst + across + k] = distance;
            // Fade to the parent before the edge of a moving window.
            const edge = Math.min(k, across - 1 - k, line, size - 1 - line);
            const weight = edge >= 14 ? 1 : smooth(edge / 14);
            pixels[i * 4] = Math.round(255 * loss * weight);
            if (loss * weight > 0.5) shaded++;
            if (updateSky) {
                // Opposite pairs cancel on a plane. Occlude only the portion
                // of diffuse sky actually lost in a concavity.
                let blocked = 0,
                    nx = 0,
                    ny = 0;
                if (edge) {
                    // A gully can run diagonally or have a flat alluvial
                    // floor. Keep the strongest horizon in opposite axial
                    // pairs and fill the azimuth gaps with diagonal probes.
                    // The longest span stays inside the 14-cell overlap.
                    const r = Math.min(12, edge);
                    const t = Math.min(4, edge);
                    const twice = z[i] * 2;
                    const x = Math.max(0, z[i + 1] + z[i - 1] - twice, (z[i + r] + z[i - r] - twice) / r) / dx;
                    const y =
                        Math.max(
                            0,
                            z[i + width] + z[i - width] - twice,
                            (z[i + r * width] + z[i - r * width] - twice) / r
                        ) / dy;
                    const a = t * (width + 1),
                        b = t * (width - 1);
                    const oblique =
                        (Math.max(0, z[i + a] + z[i - a] - twice) + Math.max(0, z[i + b] + z[i - b] - twice)) /
                        (diagonal * t);
                    blocked = clamp(scale * (0.48 * (x + y) + 0.36 * oblique));
                    nx = ((z[i - 1] - z[i + 1]) * 0.5 * scale) / dx;
                    ny = ((z[i + width] - z[i - width]) * 0.5 * scale) / dy;
                }
                pixels[i * 4 + 1] = Math.round(142 * blocked * weight * fade);
                const factor = 127 / Math.sqrt(1 + nx * nx + ny * ny);
                pixels[i * 4 + 2] = 128 + Math.round(nx * factor);
                pixels[i * 4 + 3] = 128 + Math.round(ny * factor);
            }
        }
        const previous = src;
        src = dst;
        dst = previous;
    }
    if (cast) soften(pixels, width, rows, scratch);
    return shaded;
}

export function createShadows(terrain) {
    const sizes = new Float32Array(16);
    const uniforms = {
        shadowSizes: { value: sizes },
        valleyShadow: { value: null },
        shadowSlots: { value: new THREE.Vector2(-1, -1) }
    };
    const slots = [null, null];
    let scratch,
        width = 0,
        rows = 0,
        pixels,
        builds = 0,
        uploads = 0;
    const sun = new THREE.Vector3();
    function reset() {
        slots.fill(null);
        uniforms.valleyShadow.value?.dispose();
        uniforms.valleyShadow.value = null;
        uniforms.shadowSlots.value.set(-1, -1);
        pixels = scratch = null;
    }
    function allocate(spec) {
        if (pixels && width === spec.width && rows === spec.rows) return;
        reset();
        width = spec.width;
        rows = spec.rows;
        pixels = new Uint8Array(width * rows * 32);
        scratch = new Float32Array(4 * Math.max(width, rows));
        const map = new THREE.DataTexture(pixels, width, 8 * rows, THREE.RGBAFormat);
        map.magFilter = map.minFilter = THREE.LinearFilter;
        map.unpackAlignment = 1;
        uniforms.valleyShadow.value = map;
    }
    function update(regions, star, inverse, scale, disk, quality, enabled, cast = true) {
        const { current, previous, staged } = regions;
        if (!enabled || quality === 0 || !star || !(current.relief || previous?.relief)) {
            if (pixels) reset();
            return;
        }
        // Town grids are 321 square, their ridge/vista bands are 193 × 161.
        // Both may be active during flight. The texture stride covers the
        // largest live grid; each sampler retains its own physical dimensions.
        let maxWidth = 0, maxRows = 0;
        for (const surface of [current, previous, staged]) {
            if (!surface?.relief) continue;
            for (const band of [surface, surface.surround, surface.ridge, surface.vista]) {
                if (!band?.relief) continue;
                maxWidth = Math.max(maxWidth, band.spec.width);
                maxRows = Math.max(maxRows, band.spec.rows);
            }
        }
        allocate({ width: maxWidth, rows: maxRows });
        sun.copy(star).normalize().applyQuaternion(inverse);
        let dirty = false;
        const epsilon = quality === 2 ? 0.00032 : 0.00125;
        // Bin in the body frame so a time revisited from either playback
        // direction yields the same mask, including after a cache miss.
        sun.multiplyScalar(1 / epsilon)
            .round()
            .normalize();
        const n = width * rows * 4;
        for (let i = 0; i < 2; i++) {
            const slot = slots[i];
            if (slot && slot.surface !== current && slot.surface !== previous && slot.surface !== staged)
                slots[i] = null;
        }
        function bind(surface) {
            if (!surface?.relief) return -1;
            let index = slots.findIndex((s) => s?.surface === surface);
            if (index < 0) index = slots.indexOf(null);
            const prior = slots[index];
            const same = prior && prior.scale === scale && prior.disk === disk;
            if (same && prior.cast === cast && (!cast || prior.direction.equals(sun))) return 4 * index;
            // A completely dark window has unchanged occlusion until sunrise.
            const bands = [surface, surface.surround, surface.ridge, surface.vista];
            const lit = cast && bands.some((grid) => grid?.relief && solarFrame(terrain, grid.spec, sun).up > 0);
            if (same && !lit && !prior.lit && prior.cast === cast) return 4 * index;
            let shaded = 0;
            const counts = [0, 0, 0, 0];
            for (let layer = 0; layer < bands.length; layer++) {
                const grid = bands[layer];
                if (!grid?.relief) continue;
                const slot = index * 4 + layer;
                const start = slot * n;
                const w = grid.spec.width, h = grid.spec.rows;
                sizes[slot * 2] = w;
                sizes[slot * 2 + 1] = h;
                // A recentered inner grid often shares its three wider
                // bands with the live slot. Reuse the exact packed bytes.
                const other = slots[1 - index];
                if (
                    layer > 0 &&
                    other?.bands[layer] === grid &&
                    other.scale === scale &&
                    other.disk === disk &&
                    other.cast === cast &&
                    (!cast || other.direction.equals(sun))
                ) {
                    const offset = ((1 - index) * 4 + layer) * n;
                    pixels.copyWithin(start, offset, offset + n);
                    counts[layer] = other.counts[layer];
                    shaded += counts[layer];
                    continue;
                }
                // The sweep and its blur use dense rows. Compact retained sky
                // channels before a solar-only update and expand bottom-up
                // after the sweep, without a second staging texture.
                const row = 4 * w, stride = 4 * width;
                if (same && row !== stride) {
                    for (let j = 1; j < h; j++) {
                        const src = start + j * stride;
                        pixels.copyWithin(start + j * row, src, src + row);
                    }
                }
                const light = solarFrame(terrain, grid.spec, sun);
                if (!lit) light.up = -1;
                counts[layer] = sweepShadow(
                    grid,
                    light,
                    scale,
                    terrain.radiusKm * 1000,
                    disk,
                    pixels.subarray(start, start + n),
                    scratch,
                    !same
                );
                if (row !== stride) {
                    for (let j = h - 1; j > 0; j--) {
                        const src = start + j * row;
                        pixels.copyWithin(start + j * stride, src, src + row);
                    }
                }
                shaded += counts[layer];
                builds++;
            }
            slots[index] = { surface, direction: sun.clone(), scale, disk, cast, lit, shaded, bands, counts };
            dirty = true;
            return 4 * index;
        }
        uniforms.shadowSlots.value.set(bind(previous), bind(current));
        // The second slot is free while the next cut is being assembled.
        // Precompute its horizon before uploading the new meshes and trees.
        if (staged && !previous) bind(staged);
        if (dirty) {
            uniforms.valleyShadow.value.needsUpdate = true;
            uploads++;
        }
    }
    function sample(slot, u, v) {
        if (slot < 0 || u <= 0 || v <= 0 || u >= 1 || v >= 1) return 0;
        const w = sizes[2 * slot], h = sizes[2 * slot + 1];
        const x = u * w - 0.5,
            y = v * h - 0.5,
            i = Math.floor(x),
            j = Math.floor(y);
        if (i < 0 || i >= w - 1 || j < 0 || j >= h - 1) return 0;
        const k = 4 * ((slot * rows + j) * width + i),
            a = x - i,
            b = y - j;
        const top = pixels[k] * (1 - a) + pixels[k + 4] * a;
        const bottom = pixels[k + width * 4] * (1 - a) + pixels[k + width * 4 + 4] * a;
        return (top * (1 - b) + bottom * b) / 255;
    }
    function visibility(point, regions) {
        if (!pixels) return 1;
        function loss(grid, slot) {
            if (slot < 0 || !grid?.uv) return 0;
            const [u, v] = grid.uv(point.x, point.y, point.z);
            const outer = (q, layer) => (q?.x > 0 ? sample(slot + layer, u * q.x + q.z, v * q.y + q.w) : 0);
            return Math.max(sample(slot, u, v), outer(grid.outerUV, 1), outer(grid.ridgeUV, 2), outer(grid.vistaUV, 3));
        }
        return (
            1 -
            (1 - regions.fraction) * loss(regions.previous, uniforms.shadowSlots.value.x) -
            regions.fraction * loss(regions.current, uniforms.shadowSlots.value.y)
        );
    }
    return {
        uniforms,
        update,
        reset,
        visibility,
        diagnostics: () => ({
            enabled: !!pixels,
            cast: slots.some((s) => s?.cast),
            builds,
            uploads,
            shaded: slots.reduce((n, s) => n + (s?.shaded || 0), 0),
            cpuBytes: pixels ? pixels.byteLength + scratch.byteLength : 0,
            gpuBytes: pixels?.byteLength || 0
        })
    };
}
