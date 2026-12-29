// Body-fixed coordinates. The U,V axes of every face form an outward basis.
// Powers-of-two grids on adjacent faces generate the same unnormalised rays.
export function cubeDirection(face, u, v) {
    const a = 2 * u - 1,
        b = 2 * v - 1;
    // Sum the two squares before adding 1 so exchanging U and V is bit exact.
    const k = 1 / Math.sqrt(1 + (a * a + b * b));
    switch (face) {
        case 0:
            return [k, b * k, -a * k];
        case 1:
            return [-k, b * k, a * k];
        case 2:
            return [a * k, k, -b * k];
        case 3:
            return [a * k, -k, b * k];
        case 4:
            return [a * k, b * k, k];
        case 5:
            return [-a * k, b * k, -k];
        default:
            throw new RangeError('Invalid cube face');
    }
}

export function cubeUV(x, y, z) {
    const ax = Math.abs(x),
        ay = Math.abs(y),
        az = Math.abs(z);
    if (ax >= ay && ax >= az) return { face: x >= 0 ? 0 : 1, u: (1 - z / x) / 2, v: (1 + y / ax) / 2 };
    if (ay >= az) return { face: y >= 0 ? 2 : 3, u: (1 + x / ay) / 2, v: (1 - z / y) / 2 };
    return { face: z >= 0 ? 4 : 5, u: (1 + x / z) / 2, v: (1 + y / az) / 2 };
}

export const tileKey = ({ face, z, x, y }) => face + '/' + z + '/' + x + '/' + y;
const EDGES = [1, 2, 4, 8]; // u=0, u=1, v=0, v=1
// Signed axis indices for normal, U and V. Derive all 24 joins, including
// the direction of traversal on the opposite face, without epsilon probes.
const axes = [
    [1, -3, 2],
    [-1, 3, 2],
    [2, 1, -3],
    [-2, 1, 3],
    [3, 1, 2],
    [-3, -1, 2]
];
const joins = axes.map(([normal, u, v]) => {
    const edges = [];
    for (const edge of EDGES) {
        const adjacent = (edge < 4 ? u : v) * (edge === 1 || edge === 4 ? -1 : 1);
        const face = axes.findIndex(([n]) => n === adjacent);
        const [, a, b] = axes[face];
        const other = a === normal ? 2 : a === -normal ? 1 : b === normal ? 8 : 4;
        edges[edge] = { face, other, reversed: (edge < 4 ? v : u) !== (other < 4 ? b : a) };
    }
    return edges;
});

export function neighborTile({ face, z, x, y }, edge) {
    const last = (1 << z) - 1;
    if (edge === 1 && x > 0) return { face, z, x: x - 1, y, edge: 2 };
    if (edge === 2 && x < last) return { face, z, x: x + 1, y, edge: 1 };
    if (edge === 4 && y > 0) return { face, z, x, y: y - 1, edge: 8 };
    if (edge === 8 && y < last) return { face, z, x, y: y + 1, edge: 4 };
    const join = joins[face][edge],
        other = join.other;
    const offset = edge < 4 ? y : x,
        t = join.reversed ? last - offset : offset;
    return {
        face: join.face,
        z,
        edge: other,
        x: other === 1 ? 0 : other === 2 ? last : t,
        y: other === 4 ? 0 : other === 8 ? last : t
    };
}

// 20 bits per coordinate. A numeric address avoids allocating strings in
// the selector's inner loop. Persistent cache addresses use tileKey instead.
const id = (face, z, x, y) => ((6 * z + face) * 1048576 + x) * 1048576 + y;
const code = (t) => id(t.face, t.z, t.x, t.y);
const ancestor = (t, z) => id(t.face, z, t.x >> (t.z - z), t.y >> (t.z - z));

export function stitchMasks(tiles) {
    const keys = new Set(tiles.map(code));
    for (const tile of tiles) {
        tile.mask = 0;
        if (tile.z === 0) continue;
        for (const edge of EDGES) {
            if (keys.has(ancestor(neighborTile(tile, edge), tile.z - 1))) tile.mask |= edge;
        }
    }
    return tiles;
}

// Asynchronous replacement can leave a fine tile next to an unavailable
// neighbour. Revert the finer subtree to its nearest compatible ancestor.
// A culled region with no neighbour needs neither stitching nor loading.
export function balanceTiles(tiles) {
    const leaves = new Map();
    for (const tile of tiles.slice().sort((a, b) => a.z - b.z)) {
        let z = tile.z - 1;
        while (z >= 0 && !leaves.has(ancestor(tile, z))) z--;
        if (z < 0) leaves.set(code(tile), tile);
    }
    let changed;
    do {
        changed = false;
        for (const t of leaves.values()) {
            for (const edge of EDGES) {
                const n = neighborTile(t, edge);
                if (leaves.has(code(n))) continue;
                let z = t.z - 1;
                while (z >= 0 && !leaves.has(ancestor(n, z))) z--;
                if (z < 0 || z + 1 === t.z) continue;
                const level = z + 1,
                    key = ancestor(t, level);
                for (const [address, other] of leaves) {
                    if (other.z > level && ancestor(other, level) === key) leaves.delete(address);
                }
                leaves.set(key, { face: t.face, z: level, x: t.x >> (t.z - level), y: t.y >> (t.z - level) });
                changed = true;
                break;
            }
        }
    } while (changed);
    return stitchMasks(Array.from(leaves.values()));
}

const templates = new Map();
export function stitchIndices(segments, mask = 0) {
    if (!Number.isInteger(segments) || segments < 2 || segments > 254 || segments & 1)
        throw new RangeError('Expected an even tile resolution between 2 and 254');
    const key = 16 * segments + mask;
    if (templates.has(key)) return templates.get(key);
    const n = segments,
        result = [];
    function vertex(x, y) {
        if ((x === 0 && mask & 1) || (x === n && mask & 2)) y &= ~1;
        if ((y === 0 && mask & 4) || (y === n && mask & 8)) x &= ~1;
        return y * (n + 1) + x;
    }
    function triangle(a, b, c) {
        if (a !== b && b !== c && c !== a) result.push(a, b, c);
    }
    for (let y = 0; y < n; y++)
        for (let x = 0; x < n; x++) {
            const a = vertex(x, y),
                b = vertex(x + 1, y),
                c = vertex(x, y + 1),
                d = vertex(x + 1, y + 1);
            triangle(a, b, d);
            triangle(a, d, c);
        }
    const indices = new Uint16Array(result);
    templates.set(key, indices);
    return indices;
}

function frustumPlanes(camera) {
    camera.updateMatrixWorld();
    const m = camera.matrixWorld.elements,
        p = camera.projectionMatrix.elements;
    const { x, y, z } = camera.position;
    function plane(i, weight, forward, offset = 0) {
        const length = Math.hypot(weight, forward);
        const a = (m[i] * weight - m[8] * forward) / length;
        const b = (m[i + 1] * weight - m[9] * forward) / length;
        const c = (m[i + 2] * weight - m[10] * forward) / length;
        return { a, b, c, d: offset - (a * x + b * y + c * z), du: [-c, c, a, a, a, -a], dv: [b, b, -c, c, b, b] };
    }
    return [
        plane(0, p[0], 1 - p[8]),
        plane(0, -p[0], 1 + p[8]),
        plane(4, p[5], 1 - p[9]),
        plane(4, -p[5], 1 + p[9]),
        plane(0, 0, 1, -camera.near),
        plane(0, 0, -1, camera.far)
    ];
}

function splitHistory(previous) {
    const split = new Set();
    for (const tile of previous ?? []) {
        for (let z = tile.z - 1; z >= 0; z--) {
            const parent = ancestor(tile, z);
            if (split.has(parent)) break;
            split.add(parent);
        }
    }
    return split;
}

// Only the previous cut is needed. No per-world trail of visited terrain,
// renderer globals or extra references from one cut to its predecessor.
const cutHistory = new WeakMap();

// A plateau can hide distant terrain just as the sea does. Only use its
// local horizon if the whole sampled ring at the tangent distance supports
// it. A single lower sample (e.g. along a valley) restores the sea horizon.
function horizonRadius(cx, cy, cz, distance, above, sampleHeight) {
    const radius = distance - 2 * above;
    if (radius <= 1) return 1;
    if (!sampleHeight) return radius;
    const x = cx / distance,
        y = cy / distance,
        z = cz / distance;
    const length = Math.hypot(x, z);
    const a = length ? z / length : 1,
        b = length ? -x / length : 0;
    const cos = radius / distance,
        sin = Math.sqrt(1 - cos * cos);
    for (let i = 0; i < 32; i++) {
        const u = Math.cos((i * Math.PI) / 16) * sin,
            v = Math.sin((i * Math.PI) / 16) * sin;
        const h = sampleHeight(x * cos + a * u + b * y * v, y * cos + length * v, z * cos + b * u - a * y * v, 12);
        if (1 + h < radius) return 1;
    }
    return radius;
}

// camera and heights are in body-fixed coordinates, in units of planet
// radius. clearance is height above the terrain immediately below the eye.
export function selectTiles({
    camera,
    viewportHeight,
    maxTiles = 96,
    maxLevel = 20,
    segments = 32,
    maxHeight = 0.002,
    clearance = camera.position.length() - 1,
    sampleHeight,
    surface,
    previousSurface,
    fraction = 1,
    heightScale,
    nearView = false,
    forwardDetail = false,
    morphFrom,
    previous
}) {
    const planes = frustumPlanes(camera);
    const { x: cx, y: cy, z: cz } = camera.position;
    const distance = camera.position.length(),
        above = Math.max(1e-9, clearance);
    const focal = Math.max(1, viewportHeight) * camera.projectionMatrix.elements[5] * 0.5;
    const horizon = Math.acos(Math.min(1, 1 / distance)) + Math.acos(1 / (1 + maxHeight));
    const horizonCos = Math.cos(horizon),
        horizonSin = Math.sin(horizon);
    const foot = nearView ? cubeUV(cx, cy, cz) : null;
    const radius = nearView ? horizonRadius(cx, cy, cz, distance, above, sampleHeight) : 1;
    const tangentCos = Math.min(1, radius / distance),
        tangentSin = Math.sqrt(1 - tangentCos * tangentCos);
    const split = splitHistory(previous);
    const last = cutHistory.get(previous);
    const visible = last?.seen ?? new Set(previous?.map(code));
    const seen = new Set();
    const fringe = Math.min(0.0045, 3 / focal);
    const front = camera.matrixWorld.elements;
    const limit = Math.max(6, Math.floor(maxTiles));
    const leaves = new Map();
    // Cache each immutable endpoint separately. The target's probes survive
    // the end of a fade, while the outgoing grid is dropped with its last cut.
    function endpoint(source) {
        const reusable = last && last.heightScale === heightScale && last.sampleHeight === sampleHeight;
        const prior =
            reusable && (last.to?.source === source ? last.to : last.from?.source === source ? last.from : null);
        const sample = previousSurface && source ? (x, y, z) => source.height(x, y, z) * heightScale : sampleHeight;
        return {
            source,
            prior: prior?.probes,
            probes: nearView && source && sample ? new Map() : null,
            heights: new Map(),
            sample
        };
    }
    const to = endpoint(surface);
    const from = nearView && previousSurface ? endpoint(previousSurface) : null;

    function edgeHeight(face, z, x, y, span, grid = to) {
        // Half-steps share the corners and edge midpoints of adjacent
        // patches. Each coordinate needs 22 bits including the last edge.
        const address = ((6 * z + face) * 4194304 + x) * 4194304 + y;
        let h = grid.heights.get(address);
        if (h === undefined) {
            const [nx, ny, nz] = cubeDirection(face, x * span * 0.5, y * span * 0.5);
            h = grid.sample(nx, ny, nz, z);
            grid.heights.set(address, h);
        }
        return h;
    }

    function boundsFor(grid, address, face, z, x, y, span) {
        let bounds = grid.prior?.get(address);
        if (!bounds) {
            let low = Infinity,
                high = -Infinity;
            for (let j = 0; j <= 2; j++)
                for (let i = 0; i <= 2; i++) {
                    const h = grid.sample
                        ? edgeHeight(face, z, 2 * x + i, 2 * y + j, span, grid)
                        : distance - 1 - above;
                    low = Math.min(low, h);
                    high = Math.max(high, h);
                }
            bounds = { low, high, n: 0, ridge: false };
        }
        grid.probes?.set(address, bounds);
        return bounds;
    }

    // A distant island may be smaller than the 3x3 stencil. Before removing
    // a whole patch behind the horizon, probe in proportion to its apparent
    // size, up to the actual mesh resolution. Stop at the first higher ridge.
    function hasRidge(face, z, x, y, span, chord, viewDot, bounds, grid) {
        if (!grid.sample) return false;
        const range = Math.sqrt(2 * (1 - viewDot)) - 0.75 * chord;
        const n = Math.min(segments, Math.max(4, Math.ceil((20 * chord) / range)));
        if (bounds.n === n) return bounds.ridge;
        bounds.n = n;
        for (let j = 0; j <= n; j++) {
            for (let i = 0; i <= n; i++) {
                const [a, b, c] = cubeDirection(face, (x + i / n) * span, (y + j / n) * span);
                if (grid.sample(a, b, c, z) > bounds.high) {
                    bounds.ridge = true;
                    return true;
                }
            }
        }
        bounds.ridge = false;
        return false;
    }

    function candidate(face, z, x, y) {
        const size = 1 << z,
            span = 1 / size,
            u = (x + 0.5) * span,
            v = (y + 0.5) * span;
        // Keep one deterministic branch for collision, even looking straight
        // up or standing exactly on a face join. UV=1 belongs to the last cell.
        const under =
            foot?.face === face &&
            Math.min(size - 1, Math.floor(foot.u * size)) === x &&
            Math.min(size - 1, Math.floor(foot.v * size)) === y;
        const [nx, ny, nz] = cubeDirection(face, u, v);
        const viewDot = (cx * nx + cy * ny + cz * nz) / distance;
        // The raw face square fits in a sphere of radius sqrt(2) * span.
        // Its tangent cone bounds every normal, before displacement.
        const a = 2 * u - 1,
            b = 2 * v - 1;
        const norm = Math.sqrt(1 + a * a + b * b);
        const sin = z ? (Math.SQRT2 * span) / norm : Math.sqrt(2 / 3);
        const cos = Math.sqrt(1 - sin * sin);
        if (distance > 1 && viewDot < horizonCos * cos - horizonSin * sin - 1e-12) return null;
        const chord = sin * Math.sqrt(2 / (1 + cos));
        // Retain only the radial interval that can enter the frustum. A
        // single world-space bounding sphere is too wide for a tall column
        // viewed from a few metres above its summit.
        let floor = 1,
            ceiling = 1 + maxHeight;
        const left = (a - span) ** 2,
            right = (a + span) ** 2;
        const top = (b - span) ** 2,
            bottom = (b + span) ** 2;
        const tl = 1 / Math.sqrt(1 + left + top),
            tr = 1 / Math.sqrt(1 + right + top);
        const bl = 1 / Math.sqrt(1 + left + bottom),
            br = 1 / Math.sqrt(1 + right + bottom);
        // Every direction is a normalised convex combination of the four
        // corner directions. Its unnormalised length lies in [cos,1].
        // Preselect an apron ahead of the moving frustum. Retain a slightly
        // wider fringe for reversals. Never widen the near or far plane.
        const address = id(face, z, x, y);
        const retained = split.has(address);
        const separation2 = Math.max(0, 2 * (1 - viewDot));
        const held = retained || visible.has(address);
        const padding = 4 * (span / segments) ** 2 + 1e-12 +
            (held ? fringe * Math.sqrt(above * above + separation2 + chord * chord) : 0);
        const lead = forwardDetail ? (held ? .035 : .025) * Math.sqrt(above * above + separation2) : 0;
        for (const p of planes) {
            if (under) break;
            const center = (p.a * nx + p.b * ny + p.c * nz) * norm;
            const du = p.du[face] * span,
                dv = p.dv[face] * span;
            const dot = Math.max(
                (center - du - dv) * tl,
                (center + du - dv) * tr,
                (center - du + dv) * bl,
                (center + du + dv) * br
            );
            const bound = p.d + padding + (p === planes[4] || p === planes[5] ? 0 : lead);
            if (dot * (dot > 0 ? ceiling / cos : floor) + bound < 0) return null;
            if (dot < 0) ceiling = Math.min(ceiling, bound / -dot);
            if (nearView && dot > 0) floor = Math.max(floor, (-bound * cos) / dot);
        }
        if (nearView && !under && z >= 4 && viewDot < cos) {
            // The global maximum height makes even a flat sea tile into a
            // tall column. Reject the column only if the sampled surface
            // cannot reach the frustum or rise above the tangent line.
            const edgeCos = cos * tangentCos - sin * tangentSin;
            const beyond = viewDot < edgeCos - 1e-12;
            if (floor > 1 || ceiling < 1 + maxHeight || beyond) {
                const bounds = boundsFor(to, address, face, z, x, y, span);
                const old = from && boundsFor(from, address, face, z, x, y, span);
                // Interpolating the extrema encloses every interpolated
                // sample even when the summit moves across the stencil.
                const low = old ? old.low + fraction * (bounds.low - old.low) : bounds.low;
                const high = old ? old.high + fraction * (bounds.high - old.high) : bounds.high;
                const relief = 2 * (high - low);
                const margin = Math.max(0.1 * chord, relief);
                if (1 + low - margin > ceiling || 1 + high + margin < floor) return null;
                if (beyond) {
                    // cos(angle to nearest point - tangent angle). Test
                    // the highest plausible ridge, never just the centre.
                    const edgeSin = sin * tangentCos + cos * tangentSin;
                    const projection = viewDot * edgeCos + Math.sqrt(1 - viewDot * viewDot) * edgeSin;
                    // Keep a residual allowance even on apparently flat
                    // patches (at least ~13 metres at Earth scale).
                    const peak = 1 + high + relief + Math.max(2e-6, chord / 1024);
                    if (
                        peak * projection < radius &&
                        !hasRidge(face, z, x, y, span, chord, viewDot, bounds, to) &&
                        !(old && hasRidge(face, z, x, y, span, chord, viewDot, old, from))
                    )
                        return null;
                }
            }
        } else if (!under && viewDot < cos - 1e-13 && chord < maxHeight && distance - 1 < maxHeight * 4) {
            // Always keep the cone containing the nadir, even if a narrow
            // ravine runs between samples. At coarse levels the entire
            // altitude interval is retained.
            const h = sampleHeight ? sampleHeight(nx, ny, nz, z) : distance - 1 - above;
            if (1 + h - chord > ceiling) {
                if (!sampleHeight) return null;
                // Near a steep ridge the centre alone may sit above the
                // viewing cone while a valley on the same tile is visible.
                // Estimate the local range on a 3x3 stencil before rejecting.
                let low = h,
                    high = h;
                for (let j = 0; j <= 2; j++)
                    for (let i = 0; i <= 2; i++) {
                        if (i === 1 && j === 1) continue;
                        const sample = edgeHeight(face, z, 2 * x + i, 2 * y + j, span);
                        low = Math.min(low, sample);
                        high = Math.max(high, sample);
                    }
                // Keep an extra half-chord at regional scales. The first
                // samples can all land on shoulders above a narrow ravine.
                const margin = z <= 12 && high - low > 0.1 * chord ? 1.5 * chord : chord;
                if (1 + low - Math.max(margin, 2 * (high - low)) > ceiling) return null;
            }
        }
        const tile = { face, z, x, y, mask: 0 };
        let priority = 0;
        if (z < Math.min(20, maxLevel)) {
            const separation = Math.sqrt(separation2);
            const range = Math.hypot(above, Math.max(0, separation - chord * 0.75));
            const spacing = (2 * span) / (norm * segments);
            // Estimate interpolation error from the sphere's sagitta and
            // bounded relief residual, with a separate texel footprint.
            const error = spacing * spacing * 0.25 + Math.min(0.3 * maxHeight, spacing * 0.1);
            let pixels = (Math.max(error / 1.5, (spacing * segments) / 360) * focal) / range;
            if (forwardDetail) {
                // Compare directions in the local tangent frame. The nadir
                // already has a reserved branch for contact/collision.
                const f = (distance - above) / distance;
                const along = (cx * f - nx) * front[8] + (cy * f - ny) * front[9] + (cz * f - nz) * front[10];
                const facing = Math.min(1, Math.max(0, along / Math.max(1e-10, separation)));
                const weight = 1 + 1.14 * facing ** 4;
                pixels *= weight;
                tile.focus = weight;
            }
            // Hysteresis gates eligibility only. Changing the relative order
            // of eligible nodes can make two mandatory neighbour chains swap
            // the last budget slots forever, even at a stationary camera.
            if (pixels > (retained ? 0.72 : 1)) priority = under ? Infinity : pixels;
        }
        // Include candidates that passed culling but didn't fit the budget.
        // Otherwise just one oscillating child can flip a whole neighbour chain.
        seen.add(address);
        return { tile, priority };
    }

    for (let face = 0; face < 6; face++) {
        const root = candidate(face, 0, 0, 0);
        if (root) leaves.set(code(root.tile), root);
    }
    // Split the most undersampled visible patch first. Resolve mandatory
    // coarse neighbours before it, so stopping at any budget is watertight.
    function refine(item) {
        const t = item.tile;
        if (t.z) {
            for (const edge of EDGES) {
                const other = leaves.get(ancestor(neighborTile(t, edge), t.z - 1));
                if (other && !refine(other)) return false;
            }
        }
        const children = [];
        for (let dy = 0; dy < 2; dy++)
            for (let dx = 0; dx < 2; dx++) {
                const child = candidate(t.face, t.z + 1, t.x * 2 + dx, t.y * 2 + dy);
                if (child) children.push(child);
            }
        if (leaves.size + children.length - 1 > limit) return false;
        leaves.delete(code(t));
        for (const child of children) leaves.set(code(child.tile), child);
        return true;
    }
    while (leaves.size < limit) {
        let best = null;
        for (const item of leaves.values()) {
            if (item.priority > 0 && (!best || item.priority > best.priority)) best = item;
        }
        if (!best) break;
        if (!refine(best)) best.priority = 0;
    }
    const result = stitchMasks(Array.from(leaves.values(), (item) => item.tile));
    // A visible parent often had just one visible child along the horizon.
    // Recheck its missing siblings with the *current* camera. A sibling may
    // have entered the frame during a turn, but generating the other three
    // unconditionally can stall two regional grids at once during a blend.
    if (nearView && morphFrom?.length) {
        for (const child of morphFrom) {
            if (!child.z || !child.weight) continue;
            const parent = leaves.get(ancestor(child, child.z - 1))?.tile;
            if (parent) parent.morphMask = (parent.morphMask || 0) | (1 << ((child.x & 1) + 2 * (child.y & 1)));
        }
        for (const t of result) {
            if (!t.morphMask || t.morphMask === 15) continue;
            for (let i = 0; i < 4; i++) {
                if (t.morphMask & (1 << i)) continue;
                if (candidate(t.face, t.z + 1, t.x * 2 + (i & 1), t.y * 2 + (i >> 1))) t.morphMask |= 1 << i;
            }
        }
    }
    const keep = (grid) => grid?.probes && { source: grid.source, probes: grid.probes };
    cutHistory.set(result, { seen, heightScale, sampleHeight, to: keep(to), from: keep(from) });
    return result;
}
