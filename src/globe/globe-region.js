import { littoralSteps } from './globe-littoral.js';
import { finishWork, shareWork } from './globe-work.js';
import { elevationSteps, resolveElevation, surveyWindow, planeRequest, compareElevation } from './globe-elevation.js';
import * as THREE from 'three';
import { bindCoasts, coastVersion, harbourChannelsSteps, refineCoast } from './globe-coast.js';

// The simulation grid, not a face of the cube, owns the region. The origin
// moves in 32-sample increments. Every overlapping sample lies on exactly
// the same dyadic lattice, including while crossing the date line.
const WIDTH = 193;
const ROWS = 161;
export const regionSize = { width: WIDTH, rows: ROWS };
const APRON = 14;
const wrap = (n, period) => n - period * Math.floor(n / period);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth = (t) => t * t * (3 - 2 * t);
const toX = (x, z, w) => (0.5 + Math.atan2(-z, x) / (2 * Math.PI)) * w;
const toY = (x, y, z, h) => (0.5 - Math.atan2(y, Math.hypot(x, z)) / Math.PI) * h;

// Monotone cubic reconstruction between the middle two P2 samples. Limit
// the central differences on either side of a crest or stream bed. A flat
// water segment stays exactly flat, with no new summits or negative beds.
function tangent(a, b) {
    if (a * b <= 0) return 0;
    const mean = (a + b) * 0.5;
    return a > 0 ? Math.min(mean, 2 * a, 2 * b) : Math.max(mean, 2 * a, 2 * b);
}

function profile(a, b, c, d, t) {
    if (b === c || t === 0) return b;
    if (t === 1) return c;
    const rise = c - b;
    const first = tangent(b - a, rise) - rise;
    const last = rise - tangent(rise, d - c);
    return b + t * (rise + (1 - t) * ((1 - t) * first + t * last));
}

export function regionSpec(terrain, nadir, clearance) {
    const { width: w, height: h, radiusKm } = terrain;
    const { x, y, z } = nadir;
    const altitudeKm = clearance * radiusKm;
    const cellKm = (2 * Math.PI * radiusKm) / w;
    if (altitudeKm > Math.min(620, 20 * cellKm)) return null;
    // Use a single physical bandwidth throughout a view, independent of the
    // mixed mesh LOD and the order in which texture requests complete.
    const step = 2 ** Math.ceil(Math.log2(Math.max(0.0001, altitudeKm / 88) / cellKm));
    if (step * (ROWS - 1) > Math.min(h, 64)) return null;
    const stretch = 2 ** Math.round(-Math.log2(Math.max(0.015625, Math.hypot(x, z))));
    const stepX = Math.min(step * stretch, 0.5, 2 ** Math.floor(Math.log2(w / (WIDTH - 1))));
    const origin = (g, stride, size) => (Math.round(g / (stride * 32)) * 32 - (size - 1) / 2) * stride;
    const x0 = wrap(origin(wrap(toX(x, z, w), w), stepX, WIDTH), w);
    const y0 = clamp(origin(toY(x, y, z, h), step, ROWS), 0, h - (ROWS - 1) * step);
    const key = ['region', step, stepX, x0, y0].join('/');
    return { key, x0, y0, step, stepX, width: WIDTH, rows: ROWS };
}

function validArray(a, bytes, length) {
    // Host and globe have different window constructors.
    return ArrayBuffer.isView(a) && a.BYTES_PER_ELEMENT === bytes && a.length === length;
}

// The orbit camera used to sample a single band even when an entire
// valley fitted on screen. Keep its original footprint under two smaller
// windows so steep relief does not fade directly to the global field.
export function orbitSpec(terrain, nadir, clearance, refine) {
    const wide = regionSpec(terrain, nadir, clearance);
    const altitude = clearance * terrain.radiusKm * 1000;
    if (!refine || !wide || altitude < 150 || altitude > 16000) return wide;
    const focus = Math.min(clearance, Math.max(600 / (terrain.radiusKm * 1000), clearance * 0.25));
    const inner = regionSpec(terrain, nadir, focus);
    const surround = regionSpec(terrain, nadir, focus * 2);
    const outer = regionSpec(terrain, nadir, focus * 4);
    if (!outer || !surround || inner.step >= surround.step) return wide;
    return {
        ...inner,
        surround,
        vista: outer,
        key: [inner.key, surround.key, outer.key].join('+')
    };
}

// A horizontal view reaches kilometres beyond the high-resolution grid.
// Keep an overlapping valley-scale window on the same geographic lattice.
// Its coordinates depend on position, never on view bearing or time.
export function travelSpec(terrain, nadir, clearance, refineRidges = false) {
    const metre = 1 / (terrain.radiusKm * 1000);
    const inner = regionSpec(terrain, nadir, Math.max(clearance, 88 * metre));
    if (!inner) return null;
    // Keep valley and ridge bands on dyadic sample sites. Near the ground the
    // extra quadtree leaves can resolve twice the old sampling frequency.
    // Keep the wide vista at altitude and under memory pressure.
    const density = refineRidges && clearance <= 700 * metre ? 0.5 : 1;
    const nearby = clearance <= 700 * metre ? regionSpec(terrain, nadir, 2200 * metre * density) : null;
    const surround = nearby && nearby.step > inner.step ? nearby : null;
    // A near-horizontal ray can leave both valley grids within a few km.
    // Carry P2 ridges across the middle distance instead of interpolating
    // directly to the cell-scale elevation at the edge of the valley.
    const distant = regionSpec(terrain, nadir, 21000 * metre);
    const vista = distant && distant.step > (surround || inner).step ? distant : null;
    if (!vista && !surround) return inner;
    // A direct valley-to-horizon jump erases side valleys. Keep a geometry-only
    // intermediate band. Its lattice and apron come from the same P2 grid.
    const mid = refineRidges && vista ? regionSpec(terrain, nadir, 7200 * metre * density) : null;
    const ridge = mid && mid.step < vista.step && mid.step > (surround || inner).step ? mid : null;
    return {
        ...inner,
        surround,
        ridge,
        vista,
        key: [inner.key, surround?.key, ridge?.key, vista?.key].filter(Boolean).join('+')
    };
}

// Hold a surveyed town on a single grid while flying over it. Recentring a
// metre-scale patch every few frames would repeatedly move the foundations
// and bridge abutments. Below rooftop height keep the normal walking grid.
export function townSpec(terrain, nadir, clearance, frame, refine = true, descending = false) {
    const metres = clearance * terrain.radiusKm * 1000;
    if (!frame || metres < 38 || metres > (descending ? 9000 : 4500)) return null;
    const { width: w, height: h } = terrain;
    const { half, originX, originY, metresX, metresY } = frame;
    if (!(half > 0 && metresX > 0 && metresY > 0)) return null;
    const dx = wrap(toX(nadir.x, nadir.z, w) - originX + w / 2, w) - w / 2;
    const dy = toY(nadir.x, nadir.y, nadir.z, h) - originY;
    // Include the same outer approach as the atlas road transition. Hold one
    // survey across the gate, including its shoulder and the forward probe.
    // Keep the worker and shadow allocations bounded even on large charts.
    const approach = Math.min(850, half * 0.4);
    const reach = Math.max(half * 1.1, half + approach + 32);
    // Start staging the approaching town while the eye is still above
    // the apron. Leave the grid itself and low-altitude boundaries fixed.
    const approachMargin = descending && metres > 4500 ? Math.min(180, reach * .05) : -24;
    if (Math.max(Math.abs(dx * metresX), Math.abs(dy * metresY)) > reach + approachMargin) return null;
    const size = refine ? 321 : 193;
    const edge = (size - 1) / 2;
    const spacing = reach / (edge - APRON);
    const stepX = spacing / metresX, step = spacing / metresY;
    const x0 = wrap(originX - stepX * edge, w), y0 = originY - step * edge;
    if (y0 < 0 || y0 + 2 * edge * step > h || stepX * edge > Math.min(w, 96) / 2 || step * edge > 32) return null;
    const lon = Math.PI * 2 * (originX / w - 0.5), lat = Math.PI * (0.5 - originY / h);
    const centre = { x: Math.cos(lat) * Math.cos(lon), y: Math.sin(lat), z: -Math.cos(lat) * Math.sin(lon) };
    const outer = travelSpec(terrain, centre, 0.44 / terrain.radiusKm, refine);
    const ridge = outer?.ridge?.step > step ? outer.ridge : null;
    const vista = outer?.vista?.step > step ? outer.vista : null;
    const key = ['town', size, x0, y0, stepX, step, ridge?.key, vista?.key].join('/');
    return { key, x0, y0, step, stepX, town: true, width: size, rows: size, ridge, vista };
}

// A bounded two-pass distance transform on the existing grid. Store only
// bank proximity, never change the bed or join disconnected water bodies.
function floodplain(rgba, width, rows, links, dx, dy) {
    const n = width * rows;
    const dist = new Float32Array(n).fill(24);
    const scale = links ? Math.sqrt(links.length / n) : 0;
    const diagonal = Math.hypot(dx, dy);
    for (let i = 0; i < n; i++) {
        const x = i % width;
        if (rgba[i * 4 + 1] > 0) dist[i] = 0;
        if (scale) {
            const start = (Math.floor(i / width) * width * scale + x) * scale;
            for (let row = 0; row < scale && dist[i] > 0; row++) {
                const k = start + row * width * scale;
                for (let col = 0; col < scale; col++)
                    if (links[k + col] > 20) {
                        dist[i] = 0;
                        break;
                    }
            }
        }
        if (x) dist[i] = Math.min(dist[i], dist[i - 1] + dx);
        if (i >= width)
            dist[i] = Math.min(
                dist[i],
                dist[i - width] + dy,
                x ? dist[i - width - 1] + diagonal : 24,
                x + 1 < width ? dist[i - width + 1] + diagonal : 24
            );
    }
    for (let i = n - 1; i >= 0; i--) {
        const x = i % width;
        if (x + 1 < width) dist[i] = Math.min(dist[i], dist[i + 1] + dx);
        if (i + width < n)
            dist[i] = Math.min(
                dist[i],
                dist[i + width] + dy,
                x ? dist[i + width - 1] + diagonal : 24,
                x + 1 < width ? dist[i + width + 1] + diagonal : 24
            );
        rgba[4 * i + 2] = Math.round(255 * smooth(1 - dist[i] / 24));
    }
}

// Convert near-grid texel centres to the same physical position in any
// wider footprint. The x-origin wraps on both sides of the date line.
export function footprintUV(spec, outer, circumference) {
    const uv = new THREE.Vector4(0, 0, 0, 0);
    if (!outer) return uv;
    const delta = spec.x0 - outer.x0;
    return uv.set(
        // UV spans the entire source texture. The town's square lattice
        // and the landscape's rectangular lattice have different counts.
        (spec.width * spec.stepX) / (outer.width * outer.stepX),
        (spec.rows * spec.step) / (outer.rows * outer.step),
        ((delta - circumference * Math.round(delta / circumference) - 0.5 * spec.stepX) / outer.stepX + 0.5) /
            outer.width,
        ((spec.y0 - outer.y0 - 0.5 * spec.step) / outer.step + 0.5) / outer.rows
    );
}

// Keep the near grid at offset zero for CPU habitat queries. The remaining
// bands all use the same geographic dimensions, even beside a square town.
// Only previously computed masks are copied. No new grid requests or samplers.
function waterAtlas(spec, rgba, surround, ridge, vista, coast) {
    const { width, rows } = spec;
    const bands = [surround, ridge, vista].filter(Boolean);
    const outer = bands[0]?.spec;
    const size = new THREE.Vector4(width, rows, outer?.width || 0, outer?.rows || 0);
    // Extra rows reuse the existing sampler on devices at the texture-unit limit.
    // Outer surfaces retain only their own CPU fields until attached to a view.
    const fields = [coast, surround?.littoral, ridge?.littoral, vista?.littoral];
    const limits = new THREE.Vector4(...fields.map((field) => field?.limit || 0));
    const extended = fields.some(Boolean);
    if (!outer && !extended) return { pixels: rgba, height: rows, size, limits };
    const baseRows = rows + (outer?.rows || 0) * bands.length;
    const height = baseRows * (extended ? 2 : 1);
    const pixels = new Uint8Array(width * height * 4);
    pixels.set(rgba);
    const extra = baseRows * width * 4;
    if (coast) pixels.set(coast.pixels, extra);
    let offset = rgba.length;
    for (const band of bands) {
        const { width: w, rows: h } = band.spec;
        if (w > width || w !== outer.width || h !== outer.rows || band.pixels.length !== w * h * 4)
            throw Error('远景水面图幅不一致');
        if (w === width) pixels.set(band.pixels, offset);
        else {
            const stride = 4 * w;
            for (let y = 0; y < h; y++)
                pixels.set(band.pixels.subarray(y * stride, (y + 1) * stride), offset + y * width * 4);
        }
        if (band.littoral) {
            const data = band.littoral.pixels;
            if (w === width) pixels.set(data, extra + offset);
            else for (let y = 0; y < h; y++)
                pixels.set(data.subarray(y * w * 4, (y + 1) * w * 4), extra + offset + y * width * 4);
        }
        offset += h * width * 4;
    }
    return { pixels, height, size, limits };
}

export function regionSurface(...args) {
    return finishWork(surfaceSteps(...args));
}

function* surfaceSteps(terrain, spec, result, fallback, paint, surround, settlements, ridge, vista) {
    const { width: w, height: h } = terrain;
    const { width, rows, x0, y0, step, stepX } = spec;
    const n = width * rows;
    if (
        !validArray(result.elevation, 4, n) ||
        !validArray(result.water, 1, n) ||
        Object.prototype.toString.call(result.elevation) !== '[object Float32Array]'
    )
        throw Error('区域地形格网不完整');
    // One corrected water/elevation pair feeds geometry, collisions, shadows and materials.
    const {grid, natural, grading, extraBytes} = yield* elevationSteps(terrain,spec,result,settlements,!!paint);
    result = grid;
    const { elevation, water } = grid;
    const rgba = new Uint8Array(n * 4);
    const soil = paint ? new Uint8Array(n * 4) : null;
    let exposed = false;
    const north = y0 === 0,
        south = y0 + step * (rows - 1) === h;
    const inset = (u, v) => Math.min(u, width - 1 - u, north ? Infinity : v, south ? Infinity : rows - 1 - v);
    const cellMeters = (2 * Math.PI * terrain.radiusKm * 1000) / w;
    const dyMeters = step * cellMeters;
    const dxMeters = stepX * cellMeters * Math.max(1 / 64, Math.sin((Math.PI * (y0 + ((rows - 1) * step) / 2)) / h));
    // A valley can lie hundreds of metres below the global interpolant.
    // Returning to it in a fixed number of sub-metre samples would build a
    // vertical wall around the camera. Bound the transition by the actual
    // mismatch along the border, even if that extends beyond this window.
    const apronMeters = APRON * Math.min(dxMeters, dyMeters);
    let margin = apronMeters;
    let peak = 0,
        riverSamples = 0,
        wetSamples = 0;
    for (let i = 0; i < n; i++) {
        if ((i & 2047) === 0) yield;
        const meters = elevation[i];
        if (!Number.isFinite(meters) || meters < 0) throw Error('区域高程无效');
        peak = Math.max(peak, meters);
        const wet = water[i] === 255;
        const river = wet ? 0 : water[i];
        if (wet) wetSamples++;
        if (river) riverSamples++;
        // Premultiplied coverage. R = standing water, G = moving water,
        // B = river proximity, A = fade weight in the geographic apron.
        const gx = i % width,
            gy = Math.floor(i / width);
        const distance = inset(gx, gy);
        if (distance === 0 || (soil && !wet)) {
            const lat = Math.PI * (0.5 - (y0 + gy * step) / h);
            const lon = Math.PI * 2 * ((x0 + gx * stepX) / w - 0.5);
            const x = Math.cos(lat) * Math.cos(lon),
                y = Math.sin(lat),
                z = -Math.cos(lat) * Math.sin(lon);
            if (distance === 0) margin = Math.max(margin, 4 * Math.abs(meters - fallback(x, y, z)));
            if (soil && !wet && paint(x, y, z, soil, 4 * i, dyMeters, true)) exposed = true;
        }
        const fade = smooth(clamp(distance / APRON, 0, 1));
        rgba[4 * i] = wet ? 255 : 0;
        rgba[4 * i + 1] = river;
        rgba[4 * i + 2] = river ? 255 : 0;
        rgba[4 * i + 3] = Math.round(255 * fade);
    }
    let channels;
    const bytes = result.channels?.byteLength ?? 0;
    if (bytes) {
        const ratio = Math.sqrt(bytes / n);
        if (!Number.isInteger(ratio) || ratio > 8 || !validArray(result.channels, 1, bytes)) {
            throw Error('区域河网格网不完整');
        }
        channels = new THREE.DataTexture(result.channels, width * ratio, rows * ratio, THREE.RedFormat);
        channels.minFilter = channels.magFilter = THREE.LinearFilter;
        channels.needsUpdate = true;
        // Avoid walking two million individual bytes in an empty window.
        // Preserve the exact sample count for partial, offset and sparse rows.
        const mask = result.channels;
        let j = 0;
        if (mask.byteOffset % 4 === 0) {
            const words = new Uint32Array(mask.buffer, mask.byteOffset, Math.floor(mask.byteLength / 4));
            for (let k = 0; k < words.length; k++) {
                const bits = words[k];
                if (!bits) continue;
                riverSamples +=
                    (bits & 255 ? 1 : 0) + (bits & 65280 ? 1 : 0) + (bits & 16711680 ? 1 : 0) + (bits >>> 24 ? 1 : 0);
            }
            j = words.length * 4;
        }
        for (; j < mask.length; j++) if (mask[j]) riverSamples++;
    }
    const harbour = paint && (yield* harbourChannelsSteps(terrain, spec, result.channels));
    if (harbour) {
        channels?.dispose();
        channels = new THREE.DataTexture(harbour.bands, harbour.width, harbour.rows, THREE.RGBAFormat);
        channels.minFilter = channels.magFilter = THREE.LinearFilter;
        channels.needsUpdate = true;
    }
    const channelBytes = harbour ? harbour.bands.byteLength : bytes;
    if (riverSamples > 0 && dyMeters < 48) floodplain(rgba, width, rows, result.channels, dxMeters, dyMeters);
    let coast;
    if (exposed) {
        coast = new THREE.DataTexture(soil, width, rows);
        coast.colorSpace = THREE.SRGBColorSpace;
        coast.minFilter = coast.magFilter = THREE.LinearFilter;
        coast.needsUpdate = true;
    }
    const outerUV = footprintUV(spec, surround?.spec, w);
    if (surround) peak = Math.max(peak, surround.peak);
    const littoral = wetSamples && wetSamples < n && dyMeters <= 512
        ? yield* littoralSteps(terrain, spec, grid, dxMeters, dyMeters, rgba)
        : null;
    const { pixels, height: waterRows, size: waterSizes, limits: shoreLimits } =
        waterAtlas(spec, rgba, surround, ridge, vista, paint ? littoral : null);
    if (paint && littoral) littoral.pixels = pixels.subarray(width * waterRows * 2, width * waterRows * 2 + 4 * n);
    const map = new THREE.DataTexture(pixels, width, waterRows);
    map.minFilter = map.magFilter = THREE.LinearFilter;
    map.needsUpdate = true;
    // Work in doubles until the vertex has been mapped into the small
    // regional texture. A float longitude loses metres on large planets.
    function column(x, z, gx) {
        if ((north || south) && x * x + z * z < 1e-24) return (width - 1) * 0.5;
        const dx = gx - x0 - (width - 1) * 0.5 * stepX;
        return (dx - w * Math.round(dx / w)) / stepX + (width - 1) * 0.5;
    }
    function uv(x, y, z, gx = toX(x, z, w), gy = toY(x, y, z, h)) {
        return [(column(x, z, gx) + 0.5) / width, ((gy - y0) / step + 0.5) / rows];
    }
    // Mesh generation also needs these coordinates for the height and
    // biome. Keep doubles through the date-line wrap and the polar rows.
    uv.project = (x, y, z, out) => {
        out.gx = toX(x, z, w);
        out.gy = toY(x, y, z, h);
    };
    function across(k, dx, left, right) {
        return profile(elevation[k - left], elevation[k], elevation[k + 1], elevation[k + right], dx);
    }
    // All nested windows share the same P2 coordinates. Avoid repeating
    // the inverse spherical projection in every layer for distant vertices.
    function height(x, y, z, gx = toX(x, z, w), gy = toY(x, y, z, h)) {
        const u = column(x, z, gx),
            v = (gy - y0) / step;
        const east = Math.max(0, APRON - Math.min(u, width - 1 - u)) * dxMeters;
        const southward =
            Math.max(0, APRON - Math.min(north ? Infinity : v, south ? Infinity : rows - 1 - v)) * dyMeters;
        // Round the four corners of the apron. A minimum of two edge
        // distances leaves a diagonal crease where their slopes swap.
        const distance2 = east * east + southward * southward;
        if (distance2 >= margin * margin) return fallback(x, y, z, gx, gy);
        const col = clamp(u, 0, width - 1),
            line = clamp(v, 0, rows - 1);
        const i = Math.min(Math.floor(col), width - 2),
            j = Math.min(Math.floor(line), rows - 2),
            dx = col - i,
            dy = line - j;
        const k = j * width + i;
        const left = i ? 1 : 0,
            right = i < width - 2 ? 2 : 1;
        const value = profile(
            across(j ? k - width : k, dx, left, right),
            across(k, dx, left, right),
            across(k + width, dx, left, right),
            across(k + (j < rows - 2 ? 2 : 1) * width, dx, left, right),
            dy
        );
        if (distance2 === 0) return value;
        const base = fallback(x, y, z, gx, gy);
        // A single high ridge on one border must not extrude every other
        // side of the grid kilometres into the parent surface. Only carry
        // the local height difference past the apron. Outside the window,
        // follow the parent's topography rather than copying the edge row.
        let residual = value - base;
        if (col !== u || line !== v) {
            const lat = Math.PI * (0.5 - (y0 + line * step) / h);
            const lon = Math.PI * 2 * ((x0 + col * stepX) / w - 0.5);
            const cos = Math.cos(lat);
            residual = value - fallback(cos * Math.cos(lon), Math.sin(lat), -cos * Math.sin(lon));
        }
        const reach = Math.min(margin, Math.max(apronMeters, 4 * Math.abs(residual)));
        if (distance2 >= reach * reach) return base;
        const level = base + residual * smooth(1 - Math.sqrt(distance2) / reach);
        return clamp(level, Math.min(base, value), Math.max(base, value));
    }
    // Maximum half-stencil in normalized cube coordinates. Shared vertices
    // on the same regional surface use one physical derivative bandwidth.
    height.normalStep = Math.min(dxMeters, dyMeters) / (2 * terrain.radiusKm * 1000);
    // A cliff can span several dry triangles. Locate its shoulder in
    // metres on the same survey as the mesh, independently of face LOD.
    if (littoral || fallback.crest) {
        const rx = Math.max(1, Math.round(15 / dxMeters));
        const ry = Math.max(1, Math.round(15 / dyMeters));
        height.crest = (x, z, gx, gy, ground) => {
            const u = Math.round(column(x, z, gx)), v = Math.round((gy - y0) / step);
            if (!littoral || u < rx || u >= width - rx || v < ry || v >= rows - ry)
                return fallback.crest?.(x, z, gx, gy, ground) ?? ground;
            const k = v * width + u;
            if (Math.abs(littoral.pixels[4 * k] / 127.5 - 1) * littoral.limit > 40 + dxMeters) return ground;
            const dy = ry * width;
            return Math.max(ground, elevation[k], elevation[k - rx], elevation[k + rx],
                elevation[k - dy], elevation[k + dy], elevation[k - dy - rx], elevation[k - dy + rx],
                elevation[k + dy - rx], elevation[k + dy + rx]);
        };
    }
    return {
        key: spec.key,
        spec,
        // Shared by the geographic height sampler and solar horizon sweeps.
        grading,
        relief: { elevation, natural, dxMeters, dyMeters },
        height,
        uv,
        map,
        channels,
        coast,
        peak,
        riverSamples,
        wetSamples,
        km: result.km,
        meso: result.meso,
        outerUV,
        waterSizes,
        littoral,
        shoreLimits,
        surround,
        cpuBytes:
            pixels.byteLength +
            elevation.byteLength + extraBytes + (paint ? 0 : littoral?.pixels.byteLength || 0) +
            channelBytes +
            (coast ? soil.byteLength : 0) +
            (surround?.cpuBytes || 0),
        gpuBytes: pixels.byteLength + channelBytes + (coast ? soil.byteLength : 0)
    };
}

function hostApp() {
    try {
        return window.parent.app;
    } catch {
        return null;
    }
}

// Reuse the open world's worker and its frozen river layer. One outstanding
// solve, two complete surfaces during a transition. Never display a strip of
// a partially routed basin or reuse a response after a world change.
export function createRegions(terrain, field, cache, draw, app = hostApp(), stageFlight = false, settlements = null) {
    const generation = app?._worldGen;
    const enabled = Number.isInteger(generation) && typeof app.call === 'function';
    const base = { key: 'global', height: enabled ? field.baseHeight : field.height, peak: 0 };
    let current = base,
        previous = null,
        fraction = 1;
    let pending,
        wanted = '',
        failure = '',
        timer = null,
        epoch = 0;
    const now = () => performance.now();
    let lastBlend = 0,
        elapsedBlend = 0,
        duration = 340,
        surveying = false;
    let orbitFocus = null;
    let gradeVersion = 0, streetLayout, atlasRoads, atlasBridges;
    let requestedSpec = null;
    let staged = null,
        ready = false;
    function accept(surface, exploring) {
        // The rendered grid stays live while mesh generation is spread
        // over successive frames. First-person landings still have priority.
        // An orbit descent can prepare its first mesh behind the live globe.
        if (stageFlight && (exploring ? current.uv : surface.spec?.vista && !surface.spec.town)) {
            staged = surface;
            ready = false;
            draw();
        } else change(surface);
    }
    function cancel() {
        surveying = false;
        requestedSpec = null;
        staged = null;
        epoch++;
        clearTimeout(timer);
        timer = null;
        if (pending && generation === app?._worldGen) {
            app.call('cancelGlobeGrid', { requestId: pending.requestId }).catch(() => {});
        }
        pending = null;
    }
    function change(surface) {
        if (current === surface) return;
        duration = 340;
        if (orbitFocus && surface !== base) {
            const { x, y, z } = orbitFocus;
            const rise = Math.abs(surface.height(x, y, z) - current.height(x, y, z));
            // A site jump can put the new valley hundreds of metres below
            // the old global surface. Ease large corrections over more frames.
            duration += clamp((rise - 150) * 0.8, 0, 660);
        }
        previous = current;
        current = surface;
        fraction = 0;
        elapsedBlend = 0;
        lastBlend = now();
        draw();
    }
    function fetchGrid({ x0, y0, step, stepX, width, rows }) {
        pending = app.call('globeGrid', { worldGen: generation, x0, y0, step, stepX, width, rows });
        return pending;
    }
    // The simulation worker has one grid slot. Park regular requests during
    // a viewpoint survey. Undefined signals cancellation, null allows fallback.
    async function survey(spec) {
        if (!enabled || !spec) return null;
        if (app._worldGen !== generation) return;
        cancel();
        surveying = true;
        const token = epoch;
        try {
            const grid = await fetchGrid(spec);
            if (token === epoch && grid.worldGen === generation && app._worldGen === generation)
                return refineCoast(terrain, spec, grid);
        } catch {
            if (token === epoch && app._worldGen === generation) return null;
        } finally {
            if (token === epoch) {
                pending = null;
                surveying = false;
                draw();
            }
        }
    }
    const surveyIds = new WeakMap();
    let surveySerial = 0;
    function surveyId(value) {
        if (!value) return 0;
        if (!surveyIds.has(value)) surveyIds.set(value, ++surveySerial);
        return surveyIds.get(value);
    }
    // Run an explicit, bounded comparison without racing the ordinary traveller
    // for the worker's one grid slot. Navigation and world changes cancel it.
    async function compare(lon, lat, metres = 32, signal, viewReady = () => true) {
        if (!enabled || app._worldGen !== generation) throw Error('当前世界尚未就绪');
        // A comparison shares the only worker grid slot with the camera.
        // Do not cancel an approach to start a survey, even on a cache hit.
        // The profile intersects the live mesh, not the survey's own DEM.
        const deadline = now() + 15000;
        for (;;) {
            if (signal?.aborted || app._worldGen !== generation) throw new DOMException('已取消', 'AbortError');
            if (surveying) throw Error('另一项地形采样正在进行');
            if (failure && failure === wanted) throw Error('区域地形加载失败，请重新定位后取样');
            if (!pending && !staged && timer === null && !previous && (!wanted || current.key === wanted) && viewReady()) break;
            if (now() >= deadline) throw Error('区域地形尚未稳定，请在视角停稳后重新取样');
            await new Promise((resolve) => setTimeout(resolve, 32));
        }
        const spec = surveyWindow(terrain, lon, lat, metres);
        const coast = coastVersion(terrain);
        const city = settlements?.city;
        const roads = settlements?.world?.roads, bridges = settlements?.world?.bridges;
        const key = [coast,lon,lat,metres,surveyId(city?.skeleton),surveyId(city?.details),surveyId(roads),surveyId(bridges)].join('/');
        const hit = cache.get('survey/last');
        if (hit?.key === key) return hit.report;
        cancel();
        surveying = true;
        const token = epoch;
        const abort = () => {
            if (token === epoch) { cancel(); draw(); }
        };
        const check = () => {
            if (token !== epoch || generation !== app._worldGen || signal?.aborted)
                throw new DOMException('已取消', 'AbortError');
            if (coast !== coastVersion(terrain) || city !== settlements?.city ||
                roads !== settlements?.world?.roads || bridges !== settlements?.world?.bridges)
                throw new DOMException('地表数据已更新，请重新取样', 'InvalidStateError');
        };
        signal?.addEventListener('abort',abort,{once:true});
        try {
            const source = await fetchGrid(spec);
            check();
            pending = null;
            if (source.worldGen !== generation) throw new DOMException('世界已切换', 'AbortError');
            const resolved = resolveElevation(terrain,spec,source,settlements);
            const plane = await app.call('exportHeight',{req:planeRequest(spec)});
            check();
            const coarse = await app.call('exportHeight',{req:planeRequest(spec,2)});
            check();
            const report = compareElevation(terrain,spec,source,resolved,plane.data,coarse.data);
            const arrays = new Set(Object.values(report.data));
            const bytes = Array.from(arrays).reduce((n,a) => n+a.byteLength,0);
            if (cache.budget?.().pressure !== 'critical') {
                cache.set('survey/last',{key,report},bytes,0);
            }
            return report;
        } finally {
            signal?.removeEventListener('abort',abort);
            if (token === epoch) {
                pending = null;
                surveying = false;
                draw();
            }
        }
    }
    function* outerGrid(spec, result, fallback) {
        const { width, rows } = spec;
        // Preserve the average subpixel coverage of P2 channels at distance.
        if (result.channels) {
            result = { ...result, water: result.water.slice() };
            const ratio = Math.sqrt(result.channels.length / (width * rows));
            if (!Number.isInteger(ratio) || ratio < 1 || ratio > 8) throw Error('远景河网格网不完整');
            for (let i = 0; i < result.water.length; i++) {
                if ((i & 2047) === 0) yield;
                if (result.water[i]) continue;
                const start = (Math.floor(i / width) * width * ratio + (i % width)) * ratio;
                let sum = 0;
                for (let y = 0; y < ratio; y++)
                    for (let x = 0; x < ratio; x++) sum += result.channels[start + y * width * ratio + x];
                result.water[i] = Math.min(254, Math.round(sum / (ratio * ratio)));
            }
        }
        const wide = yield* surfaceSteps(terrain, spec, { ...result, channels: undefined }, fallback);
        wide.map.dispose();
        return {
            spec,
            key: wide.key,
            relief: wide.relief,
            height: wide.height,
            peak: wide.peak,
            pixels: wide.map.image.data,
            littoral: wide.littoral,
            wetSamples: wide.wetSamples,
            riverSamples: wide.riverSamples,
            cpuBytes: wide.cpuBytes
        };
    }
    async function request(spec, token, exploring) {
        if (token !== epoch) return;
        timer = null;
        if (app._worldGen !== generation) return;
        try {
            const surveyVersion = coastVersion(terrain);
            const stale = (r) =>
                token !== epoch ||
                r.worldGen !== generation ||
                app._worldGen !== generation ||
                coastVersion(terrain) !== surveyVersion;
            let vista, ridge;
            if (spec.vista) {
                if (current.vista?.key === spec.vista.key) vista = current.vista;
                else {
                    const result = await fetchGrid(spec.vista);
                    if (stale(result)) return;
                    vista = await shareWork(outerGrid(spec.vista, result, base.height), () => stale(result));
                    if (stale(result)) return;
                }
            }
            if (spec.ridge) {
                if (current.ridge?.key === spec.ridge.key && current.vista === vista) ridge = current.ridge;
                else {
                    const result = await fetchGrid(spec.ridge);
                    if (stale(result)) return;
                    ridge = await shareWork(outerGrid(spec.ridge, result, vista.height), () => stale(result));
                    if (stale(result)) return;
                }
            }
            const backdrop = ridge?.height || vista?.height || base.height;
            let surround;
            if (spec.surround) {
                if (
                    current.surround?.spec.key === spec.surround.key &&
                    current.vista === vista &&
                    current.ridge === ridge
                )
                    surround = current.surround;
                else {
                    const result = await fetchGrid(spec.surround);
                    if (stale(result)) return;
                    surround = await shareWork(outerGrid(spec.surround, result, backdrop), () => stale(result));
                    if (stale(result)) return;
                }
            }
            const result = await fetchGrid(spec);
            if (stale(result)) return;
            const city = settlements?.city;
            const world = settlements?.world;
            const roads = world?.roads, bridges = world?.bridges;
            const obsolete = () => stale(result) || city !== settlements?.city ||
                roads !== world?.roads || bridges !== world?.bridges;
            const surface = await shareWork(
                surfaceSteps(terrain, spec, result, surround?.height || backdrop, field.paint, surround, settlements, ridge, vista),
                obsolete
            );
            if (obsolete()) {
                surface.map.dispose();
                surface.channels?.dispose();
                surface.coast?.dispose();
                return;
            }
            surface.vista = vista;
            surface.ridge = ridge;
            surface.ridgeUV = footprintUV(spec, ridge?.spec, terrain.width);
            surface.vistaUV = footprintUV(spec, vista?.spec, terrain.width);
            surface.cpuBytes += (vista?.cpuBytes || 0) + (ridge?.cpuBytes || 0);
            surface.peak = Math.max(surface.peak, vista?.peak || 0, ridge?.peak || 0);
            cache.set(spec.key, surface, surface.cpuBytes, surface.gpuBytes, (s) => {
                s.map.dispose();
                s.channels?.dispose();
                s.coast?.dispose();
            });
            accept(surface, exploring);
        } catch (error) {
            if (token === epoch && error?.name !== 'AbortError') {
                failure = spec.key;
                console.warn('区域地形暂不可用', error);
            }
        } finally {
            if (token === epoch) {
                pending = null;
                draw();
            }
        }
    }
    function update(nadir, clearance, moving, exploring = false, town = null) {
        if (!enabled) return;
        orbitFocus = exploring ? null : nadir;
        if (previous) {
            const time = now();
            // A single long frame must not consume the entire landing morph.
            const dt = Math.max(0, time - lastBlend);
            elapsedBlend += duration > 340 ? Math.min(dt, 40) : dt;
            lastBlend = time;
            fraction = smooth(clamp(elapsedBlend / duration, 0, 1));
            if (fraction === 1) previous = null;
            else draw();
        }
        if (surveying) return;
        const pressure = cache.budget?.().pressure;
        const refine = exploring && pressure === 'normal';
        const spec =
            app._worldGen === generation &&
            (townSpec(terrain, nadir, clearance, town, pressure === 'normal', exploring && pressure === 'normal') ||
                (exploring ? travelSpec(terrain, nadir, clearance, refine) : orbitSpec(terrain, nadir, clearance, pressure === 'normal')));
        bindCoasts(terrain, spec, pressure);
        if (settlements && spec) {
            const { roads, bridges } = settlements.world;
            const layout = settlements.city?.skeleton;
            if (layout !== streetLayout || roads !== atlasRoads || bridges !== atlasBridges) {
                gradeVersion++;
                streetLayout = layout;
                atlasRoads = roads;
                atlasBridges = bridges;
            }
            spec.gradeVersion = gradeVersion;
            spec.key += '/grade/' + gradeVersion;
        }
        const key = spec?.key || base.key;
        // A fast pass may cross another 32-cell snap line while the worker
        // or the mesh queue is finishing. Complete a still-useful window,
        // then request the latest one. Never defer turns back to the live
        // grid, changes of scale or budget, or jumps outside the inner area.
        const target = staged?.spec ?? (pending && requestedSpec);
        if (
            target &&
            spec &&
            exploring &&
            !moving &&
            key !== wanted &&
            key !== current.key &&
            target.gradeVersion === spec.gradeVersion &&
            target.coastKey === spec.coastKey &&
            target.step === spec.step &&
            target.stepX === spec.stepX &&
            target.surround?.step === spec.surround?.step &&
            target.ridge?.step === spec.ridge?.step
        ) {
            const gx = toX(nadir.x, nadir.z, terrain.width);
            const gy = toY(nadir.x, nadir.y, nadir.z, terrain.height);
            const u = wrap(gx - target.x0, terrain.width) / (target.stepX * (target.width - 1));
            const v = (gy - target.y0) / (target.step * (target.rows - 1));
            if (u >= 0.15 && u <= 0.85 && v >= 0.15 && v <= 0.85) {
                if (staged && ready) {
                    change(staged);
                    staged = null;
                }
                return;
            }
        }
        if (key !== wanted || moving) {
            if (pending || staged || timer !== null) cancel();
            if (key !== wanted) failure = '';
            wanted = key;
        }
        if (staged) {
            if (ready) {
                change(staged);
                staged = null;
            }
            return;
        }
        if (previous || current.key === key || failure === key || pending || timer !== null) return;
        if (!spec) return change(base);
        if (moving) return;
        const hit = cache.get(key);
        if (hit) return accept(hit, exploring);
        const token = epoch;
        requestedSpec = spec;
        timer = setTimeout(() => request(spec, token, exploring), exploring || current === base ? 12 : 120);
    }
    function suspend() {
        cancel();
        current = base;
        wanted = failure = '';
        previous = null;
        fraction = 1;
    }
    function height(x, y, z) {
        const value = current.height(x, y, z);
        if (!previous) return value;
        const old = previous.height(x, y, z);
        return old + (value - old) * fraction;
    }
    return {
        update,
        suspend,
        survey,
        compare,
        cancelSurvey() {
            if (surveying) cancel();
        },
        height,
        get landingProgress() {
            if (!enabled || !wanted || wanted === base.key || failure || app._worldGen !== generation) return 1;
            return current.key === wanted ? fraction : 0;
        },
        waitingForGround(normal) {
            if (!enabled || failure || wanted === base.key || app._worldGen !== generation) return false;
            if (!current.uv || previous === base) return true;
            const [x, y] = current.uv(normal.x, normal.y, normal.z);
            return x < 0 || x > 1 || y < 0 || y > 1;
        },
        get staged() {
            return staged;
        },
        finishStage() {
            ready = true;
            draw();
        },
        get current() {
            return current;
        },
        get previous() {
            return previous;
        },
        get fraction() {
            return fraction;
        },
        diagnostics() {
            return {
                source: current.key,
                grading: current.grading,
                meso: current.meso,
                spacing: (current.km || 0) * 1000,
                surround: current.surround?.spec.key,
                vista: current.vista?.key,
                ridge: current.ridge?.key,
                riverSamples: current.riverSamples || 0,
                wetSamples: current.wetSamples || 0,
                loading: !!pending || !!staged || timer !== null,
                blending: !!previous,
                failed: !!failure,
                enabled
            };
        }
    };
}
