import { windformSteps } from './globe-windforms.js';
import { earthworks } from './globe-earthworks.js';
import { finishWork } from './globe-work.js';
import { refineCoastSteps } from './globe-coast.js';

// A worker reply is immutable. Keep three meanings separate: raw simulation,
// surveyed coast before construction, and the ground used by the scene.
// Unmodified windows share one Float32Array, including distant ridge bands.
export function resolveElevation(...args) {
    return finishWork(elevationSteps(...args));
}

export function* elevationSteps(terrain, spec, source, settlements, detailed = true) {
    const grid = { ...(yield* refineCoastSteps(terrain, spec, source, detailed, true)) };
    yield* windformSteps(terrain, spec, grid);
    if (settlements) yield;
    const natural = grid.elevation;
    const grading = settlements && earthworks(terrain, spec, grid, settlements.world, settlements.city, true);
    const extraBytes = grid.elevation === natural ? 0 : natural.byteLength;
    return { grid, natural, grading, extraBytes };
}

export function surveyWindow(terrain, lon, lat, metres, width = 129) {
    if (
        !Number.isFinite(lon + lat + metres) ||
        Math.abs(lat) > 90 ||
        !(metres > 0) ||
        !Number.isInteger(width) ||
        width < 33 ||
        width > 321 ||
        width % 2 === 0
    )
        throw new RangeError('无效的地形对照范围');
    const half = (width - 1) / 2;
    const step = (metres * terrain.width) / (2e3 * Math.PI * terrain.radiusKm);
    const span = step * (width - 1);
    if (!(span > 0 && span <= Math.min(64, terrain.height, terrain.width))) throw new RangeError('对照范围超出世界');
    const u = lon / 360 + 0.5;
    const x0 = (u - Math.floor(u)) * terrain.width - step * half;
    const y0 = Math.max(0, Math.min(terrain.height - span, (0.5 - lat / 180) * terrain.height - step * half));
    return { x0, y0, step, stepX: step, width, rows: width };
}

export function planeRequest(spec, stride = 1) {
    // Atlas requests describe pixel corners. The worker's globe requests
    // describe sampling centres. Keep every other centre fixed at the next LOD.
    const s = spec.step * stride;
    return {
        topic: 'terrain',
        season: 0,
        surveySurface: true,
        aux: { detail: 1, lakes: true },
        x0: spec.x0 - s / 2,
        y0: spec.y0 - s / 2,
        s,
        pad: 1,
        w: 1 + (spec.width - 1) / stride,
        h: 1 + (spec.rows - 1) / stride
    };
}

export function differences(values) {
    if (!values.length) throw new RangeError('对照样本为空');
    const sorted = Float64Array.from(values, Math.abs).sort();
    if (!Number.isFinite(sorted.at(-1))) throw new RangeError('高程差包含无效值');
    return {
        count: sorted.length,
        mean: sorted.reduce((sum, v) => sum + v, 0) / sorted.length,
        p95: sorted[Math.ceil(0.95 * sorted.length) - 1],
        max: sorted.at(-1)
    };
}

// Scan E–W and N–S profiles separately. A local crest must fall away
// on both sides within four cells. Count absent transects instead of
// interpreting empty (e.g. ocean) windows as zero-displacement ridges.
export function ridgeOffsets(plane, surface, width, rows, dx, dy) {
    const offsets = [];
    let planePeaks = 0,
        surfacePeaks = 0,
        missing = 0;
    const compare = (a, b) => {
        for (const p of a) {
            if (!b.length) {
                missing++;
                continue;
            }
            let nearest = Infinity;
            for (const q of b) nearest = Math.min(nearest, Math.abs(q - p));
            offsets.push(nearest);
        }
    };
    function scan(start, stride, count, spacing) {
        const drop = Math.max(0.25, spacing * 0.2);
        function peaks(field) {
            const out = [];
            for (let j = 4; j < count - 4; j++) {
                const k = start + j * stride;
                const z = field[k];
                if (!(z > field[k - stride] && z >= field[k + stride] && z > drop)) continue;
                let left = z,
                    right = z;
                for (let r = 1; r <= 4; r++) {
                    left = Math.min(left, field[k - r * stride]);
                    right = Math.min(right, field[k + r * stride]);
                }
                if (z - Math.max(left, right) >= drop) out.push(j);
            }
            return out;
        }
        const a = peaks(plane),
            b = peaks(surface);
        planePeaks += a.length;
        surfacePeaks += b.length;
        compare(a, b);
        compare(b, a);
    }
    for (let y = 0; y < rows; y++) scan(y * width, 1, width, dx);
    for (let x = 0; x < width; x++) scan(x, width, rows, dy);
    return { planePeaks, surfacePeaks, missing, cells: offsets.length ? differences(offsets) : null };
}

export function compareElevation(terrain, spec, source, resolved, plane, coarse) {
    const { width, rows, x0, y0, step } = spec;
    const { grid, natural, grading } = resolved;
    const n = width * rows,
        cw = (width + 1) / 2;
    if (
        spec.stepX !== step ||
        [source.elevation, source.water, grid.elevation, grid.water, natural, plane.height, plane.lake].some(
            (a) => a?.length !== n
        ) ||
        coarse.height?.length !== (cw * (rows + 1)) / 2
    )
        throw Error('二维与三维采样范围不匹配');
    const delta = new Float32Array(n),
        earth = new Float32Array(n),
        shore = new Float32Array(n);
    const lod = [],
        first = { wet: 0, land: 0, waterMismatch: 0 };
    for (let i = 0; i < n; i++) {
        const wet = plane.lake[i] === 1 || plane.height[i] <= 0;
        if (wet !== (source.water[i] === 255)) first.waterMismatch++;
        first[wet ? 'wet' : 'land']++;
        // The atlas retains ocean depth. Only its upper surface corresponds to the globe.
        delta[i] = source.elevation[i] - Math.max(0, plane.height[i]);
        shore[i] = natural[i] - source.elevation[i];
        earth[i] = grid.elevation[i] - natural[i];
        const x = i % width,
            y = Math.floor(i / width);
        if (!(x % 2 || y % 2))
            lod.push(Math.max(0, coarse.height[(y / 2) * cw + x / 2]) - Math.max(0, plane.height[i]));
    }
    const raw = differences(delta);
    const lon = ((x0 + (step * (width - 1)) / 2) * 360) / terrain.width;
    const lat = 90 - ((y0 + (step * (rows - 1)) / 2) * 180) / terrain.height;
    const dy = (step * 2e3 * Math.PI * terrain.radiusKm) / terrain.width;
    const dx = dy * Math.cos((lat * Math.PI) / 180);
    const water = grid.water.slice();
    if (grid.channels) {
        const scale = Math.sqrt(grid.channels.length / n);
        if (!Number.isInteger(scale) || scale < 1 || scale > 8) throw Error('河网采样密度无效');
        for (let i = 0; i < grid.channels.length; i++) {
            if (!grid.channels[i]) continue;
            const k = Math.floor(i / (width * scale * scale)) * width + (Math.floor(i / scale) % width);
            water[k] = Math.max(water[k], Math.min(254, grid.channels[i]));
        }
    }
    const data = {
        plane: plane.height,
        lake: plane.lake,
        globe: source.elevation,
        natural,
        actual: grid.elevation,
        water,
        delta,
        shore,
        earth,
        lod: Float32Array.from(lod)
    };
    return {
        spec,
        lon: lon - 360 * Math.floor(lon / 360) - 180,
        lat,
        dx,
        dy,
        data,
        metrics: {
            ...first,
            raw,
            ridges: ridgeOffsets(plane.height, natural, width, rows, dx, dy),
            shore: differences(shore),
            earth: differences(earth),
            lod: differences(lod),
            grading,
            sameLevel: raw.max <= 0.01 && first.waterMismatch === 0
        }
    };
}
