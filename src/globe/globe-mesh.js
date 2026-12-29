import * as THREE from 'three';
import { cubeDirection, cubeUV, stitchIndices, neighborTile, tileKey, balanceTiles } from './globe-cube.js';

export const SEGMENTS = 32;
export const EDGES = [1, 2, 4, 8];
const SIDE = SEGMENTS + 1;
const stride = SIDE * 3;
// Shared read-only data. Every geometry still owns its WebGL attributes.
const emptyRegionUv = new Float32Array(SIDE * SIDE * 2);
const templates = new Map();
export function parentOf({ face, z, x, y }) {
    return { face, z: z - 1, x: x >> 1, y: y >> 1 };
}

function indexFor(mask) {
    if (!templates.has(mask)) templates.set(mask, stitchIndices(SEGMENTS, mask));
    return templates.get(mask);
}

// High precision tile origins are subtracted before Float32 conversion. Three
// multiplies the model and view matrices in double precision on the CPU.
export function buildPatch(tile, height, scale, regionUV, habitat) {
    const step = 1 / (1 << tile.z);
    const point = (x, y) => cubeDirection(tile.face, (tile.x + x / SEGMENTS) * step, (tile.y + y / SEGMENTS) * step);
    const origin = new THREE.Vector3(...point(SEGMENTS / 2, SEGMENTS / 2));
    origin.multiplyScalar(1 + height(origin.x, origin.y, origin.z) * scale);
    const fine = new Float32Array(SIDE * stride);
    const parent = new Float32Array(fine.length);
    const normals = new Float32Array(fine.length);
    const uv = new Float32Array(SIDE * SIDE * 2);
    const biome = habitat ? new Uint8Array(SIDE * SIDE * 4) : null;
    const zones = habitat?.available ? new Uint8Array(SIDE * SIDE * 4) : null;
    const land = {};
    const grid = { gx: undefined, gy: undefined };
    const project = regionUV?.project;
    const crest = project && height.crest ? new Float32Array(SIDE * SIDE) : null;
    const regionUv = regionUV ? new Float32Array(uv.length) : emptyRegionUv;
    for (let y = 0; y < SIDE; y++) {
        for (let x = 0; x < SIDE; x++) {
            const i = y * SIDE + x;
            const [nx, ny, nz] = point(x, y);
            if (project) project(nx, ny, nz, grid);
            const ground = height(nx, ny, nz, grid.gx, grid.gy);
            const r = 1 + ground * scale;
            if (crest) crest[i] = height.crest(nx, nz, grid.gx, grid.gy, ground);
            fine[3 * i] = r * nx - origin.x;
            fine[3 * i + 1] = r * ny - origin.y;
            fine[3 * i + 2] = r * nz - origin.z;
            uv[2 * i] = x / SEGMENTS;
            uv[2 * i + 1] = y / SEGMENTS;
            if (biome && habitat.available) {
                habitat.sample(nx, ny, nz, land, grid.gx, grid.gy);
                biome[4 * i] = Math.round(land.forest * 255);
                biome[4 * i + 1] = Math.round(land.arid * 255);
                biome[4 * i + 2] = Math.round(land.evergreen * 255);
                biome[4 * i + 3] = Math.round(land.tundra * 255);
                zones[4 * i] = Math.round(land.sand * 255);
                zones[4 * i + 1] = Math.round(land.savanna * 255);
                zones[4 * i + 2] = Math.round(land.ice * 255);
                zones[4 * i + 3] = Math.round(land.jungle * 255);
            }
            if (regionUV) {
                // Preserve coordinates outside the patch for clipping in the shader.
                const [s, t] = regionUV(nx, ny, nz, grid.gx, grid.gy);
                regionUv[2 * i] = s;
                regionUv[2 * i + 1] = t;
            }
        }
    }
    const u = new THREE.Vector3(),
        v = new THREE.Vector3(),
        scratch = new THREE.Vector3();
    // Two neighbouring patches must use the same derivative at a shared
    // vertex, even across a face rotation or an LOD change. Use the spacing
    // of the coarsest grid containing that vertex, capped near major axes.
    // Most stencils reuse three existing samples and need one ghost point.
    const resolution = (1 << tile.z) * SEGMENTS;
    // Along a major axis every LOD can share a vertex. On a P2 grid the
    // legacy 1/512 cap could then span 20 km on either side of a 2 m crest.
    // Use the same bound on both sides of each join, independent of LOD.
    const maxStencil = resolution * Math.min(1 / 512, height.normalStep ?? Infinity);
    function sample(out, face, x, y) {
        const i = x - tile.x * SEGMENTS,
            j = y - tile.y * SEGMENTS;
        if (
            face === tile.face &&
            i >= 0 &&
            i <= SEGMENTS &&
            j >= 0 &&
            j <= SEGMENTS &&
            Number.isInteger(i) &&
            Number.isInteger(j)
        ) {
            return out.fromArray(fine, i * 3 + j * stride);
        }
        const [a, b, c] = cubeDirection(face, x / resolution, y / resolution);
        return out
            .set(a, b, c)
            .multiplyScalar(1 + height(a, b, c) * scale)
            .sub(origin);
    }
    function edgeTangents(x, y) {
        let face = tile.face;
        let i = tile.x * SEGMENTS + x,
            j = tile.y * SEGMENTS + y;
        if (i === 0 || i === resolution || j === 0 || j === resolution) {
            const canonical = cubeUV(...point(x, y));
            face = canonical.face;
            i = Math.round(canonical.u * resolution);
            j = Math.round(canonical.v * resolution);
        }
        const bits = i | j;
        const h = Math.min(bits & -bits || resolution, maxStencil);
        sample(u, face, i + h, j).sub(sample(scratch, face, i - h, j));
        sample(v, face, i, j + h).sub(sample(scratch, face, i, j - h));
    }
    for (let y = 0; y < SIDE; y++) {
        for (let x = 0; x < SIDE; x++) {
            const k = 3 * (y * SIDE + x);
            // Odd/odd is the midpoint of the parent's actual NW-SE diagonal.
            // Even/even vertices are bit-identical throughout the transition.
            const offset = (x % 2) * 3 + (y % 2) * stride;
            for (let c = k; c < k + 3; c++) parent[c] = (fine[c - offset] + fine[c + offset]) * 0.5;
            if (x === 0 || x === SEGMENTS || y === 0 || y === SEGMENTS) edgeTangents(x, y);
            else {
                u.fromArray(fine, k + 3).sub(scratch.fromArray(fine, k - 3));
                v.fromArray(fine, k + stride).sub(scratch.fromArray(fine, k - stride));
            }
            u.cross(v).normalize().toArray(normals, k);
        }
    }
    const geometry = new THREE.BufferGeometry();
    const position = new THREE.BufferAttribute(fine.slice(), 3).setUsage(THREE.DynamicDrawUsage);
    const normal = new THREE.BufferAttribute(normals, 3).setUsage(THREE.DynamicDrawUsage);
    const previousUv = new THREE.BufferAttribute(emptyRegionUv, 2).setUsage(THREE.DynamicDrawUsage);
    if (crest) geometry.setAttribute('rimElevation', new THREE.BufferAttribute(crest, 1));
    if (biome) geometry.setAttribute('habitat', new THREE.BufferAttribute(biome, 4, true));
    if (zones) geometry.setAttribute('ecotones', new THREE.BufferAttribute(zones, 4, true));
    geometry.setAttribute('position', position);
    geometry.setAttribute('normal', normal);
    geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geometry.setAttribute('regionUv', new THREE.BufferAttribute(regionUv, 2));
    geometry.setAttribute('previousUv', previousUv);
    // Keep one index allocation per geometry. Swapping BufferAttributes in
    // place would leave the old WebGL element buffers outside dispose().
    const index = new THREE.BufferAttribute(indexFor(0).slice(), 1).setUsage(THREE.DynamicDrawUsage);
    geometry.setIndex(index);
    // The origin is the centre vertex. One linear scan bounds both the
    // full mesh and its interpolated parent chords, without a box pass.
    let radius2 = 0;
    for (let i = 0; i < fine.length; i += 3) {
        radius2 = Math.max(radius2, fine[i] ** 2 + fine[i + 1] ** 2 + fine[i + 2] ** 2);
    }
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1.1 * Math.sqrt(radius2));
    const bounds = geometry.boundingSphere.clone();
    const gpuBytes =
        (crest?.byteLength || 0) + (biome?.byteLength || 0) + (zones?.byteLength || 0) + fine.byteLength + normals.byteLength + uv.byteLength * 3 + index.array.byteLength;
    // Reserve peak usage when inserting into the LRU. Blended normals are
    // allocated lazily. UV inputs are immutable and can share CPU storage.
    const cpuBytes = gpuBytes + fine.byteLength * 2 + normals.byteLength - (regionUV ? 0 : regionUv.byteLength);
    let blendedNormals;
    let previousMask = 0,
        last = '';
    let comparedId = -1,
        sameShape = false;
    function update(mask, amount, edges, blending = false) {
        if (!blending && previousUv.array !== emptyRegionUv) {
            previousUv.array = emptyRegionUv;
            previousUv.needsUpdate = true;
        }
        if (previousMask !== mask) {
            const indices = indexFor(mask);
            index.array.set(indices);
            index.needsUpdate = true;
            geometry.setDrawRange(0, indices.length);
            previousMask = mask;
        }
        const key = [amount, ...edges].join('/');
        if (key === last) return;
        last = key;
        if (!blending && normal.array !== normals) {
            normal.array = normals;
            normal.needsUpdate = true;
            geometry.boundingSphere.copy(bounds);
        }
        if (amount === 1 && edges.every((w) => w === 1)) position.array.set(fine);
        else {
            for (let y = 0; y < SIDE; y++) {
                for (let x = 0; x < SIDE; x++) {
                    const w =
                        x === 0
                            ? edges[0]
                            : x === SEGMENTS
                              ? edges[1]
                              : y === 0
                                ? edges[2]
                                : y === SEGMENTS
                                  ? edges[3]
                                  : amount;
                    const k = y * stride + x * 3;
                    for (let c = k; c < k + 3; c++) position.array[c] = parent[c] + (fine[c] - parent[c]) * w;
                }
            }
        }
        position.needsUpdate = true;
    }
    // Both meshes are updated to the same LOD cut before this runs. Their
    // local offsets are small even when the two origins differ by kilometres.
    // The caller lerps those origins in double precision on the mesh itself.
    function blendFrom(previousPatch, fraction) {
        const old = previousPatch.geometry;
        if (previousUv.array !== old.attributes.regionUv.array) {
            previousUv.array = old.attributes.regionUv.array;
            previousUv.needsUpdate = true;
        }
        // Outside both regional footprints many tiles have identical fine
        // grids and therefore identical parent chords. Both use the same
        // morph weights. Compare once per pair without retaining old patches.
        if (comparedId !== old.id) {
            comparedId = old.id;
            sameShape = true;
            for (let i = 0; i < fine.length; i++) {
                if (fine[i] !== previousPatch.fine[i] || normals[i] !== previousPatch.normals[i]) {
                    sameShape = false;
                    break;
                }
            }
        }
        if (sameShape) {
            if (normal.array !== normals) {
                normal.array = normals;
                normal.needsUpdate = true;
                geometry.boundingSphere.copy(bounds);
            }
            return;
        }
        const from = old.attributes.position.array;
        const fromNormal = old.attributes.normal.array;
        const weight = 1 - fraction;
        blendedNormals ??= new Float32Array(normals.length);
        for (let i = 0; i < fine.length; i++) {
            position.array[i] = from[i] * weight + position.array[i] * fraction;
            blendedNormals[i] = fromNormal[i] * weight + normals[i] * fraction;
        }
        normal.array = blendedNormals;
        position.needsUpdate = normal.needsUpdate = true;
        geometry.boundingSphere.center.lerpVectors(old.boundingSphere.center, bounds.center, fraction);
        geometry.boundingSphere.radius = old.boundingSphere.radius * weight + bounds.radius * fraction;
        // Force the next update to restore the target, even for identical
        // edge weights or a stationary camera after the regional fade.
        last = '';
    }
    return { origin, geometry, fine, normals, update, blendFrom, gpuBytes, cpuBytes };
}

// Keep the finer cover for a short time on zoom-out so it can collapse to
// its parent triangles before replacement. Never draw both covers together.
export function transitionCut(desired, previous, delta, limit) {
    const old = new Map(previous.map((t) => [tileKey(t), t]));
    const result = [];
    let rebalance = false;
    let spare = Math.max(0, Math.ceil(limit * 1.5) - desired.length);
    for (const t of desired) {
        const same = old.get(tileKey(t));
        const coarser = t.z && old.get(tileKey(parentOf(t)));
        if (same || coarser) {
            result.push({ ...t, weight: Math.min(1, (same ? same.weight : 0) + delta) });
            continue;
        }
        if (previous.length && spare >= 3 && t.z < 20) {
            const children = [];
            for (let i = 0; i < 4; i++) {
                if (t.morphMask && !(t.morphMask & (1 << i))) continue;
                const child = { face: t.face, z: t.z + 1, x: 2 * t.x + (i & 1), y: 2 * t.y + (i >> 1) };
                const source = old.get(tileKey(child));
                children.push({ ...child, weight: Math.max(0, (source?.weight ?? 0) - delta) });
            }
            if (children.some((c) => c.weight > 0)) {
                result.push(...children);
                spare -= children.length - 1;
                rebalance = true;
                continue;
            }
        }
        result.push({ ...t, weight: 1 });
    }
    // Even a single retained child changes the edge masks at constant count.
    const tiles = rebalance ? balanceTiles(result) : result;
    const byKey = new Map();
    for (const t of tiles) {
        t.weight ??= 1;
        byKey.set(tileKey(t), t);
        t.edges = [t.weight, t.weight, t.weight, t.weight];
    }
    for (const t of tiles) {
        for (let i = 0; i < 4; i++) {
            const neighbor = neighborTile(t, EDGES[i]);
            if (t.mask & EDGES[i]) {
                const coarse = byKey.get(tileKey(parentOf(neighbor)));
                if (coarse) coarse.edges[EDGES.indexOf(neighbor.edge)] = 1;
            } else {
                const peer = byKey.get(tileKey(neighbor));
                if (peer) t.edges[i] = Math.min(t.weight, peer.weight);
            }
        }
    }
    return tiles;
}
