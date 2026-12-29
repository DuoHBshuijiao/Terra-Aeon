'use strict';

// Read-only numerical probes for docs/globe-terrain-exploration.md. No browser, saves or worker pool.
const assert = require('node:assert/strict');
const fs = require('node:fs');

global.self = global.window = global;
require('../site/engine/app/config.js');
for (const name of [
    'noise-core',
    'noise',
    'military',
    'terrain-coast',
    'planet',
    'terrain-evolve',
    'climate-normals',
    'climate',
    'soil',
    'hydro',
    'geomorph-fields',
    'meso-terrain',
    'render'
])
    require('../site/engine/core/' + name + '.js');
const binary = fs.readFileSync(require.resolve('../site/engine/app/terrain-analysis.wasm'));
const wasm = new WebAssembly.Instance(new WebAssembly.Module(binary));
const cfg = Config.toCfg({ ...Config.defaults(), seed: 987654321, res: 1088 });
const round = (value) => Number(value.toFixed(3));

async function solarProbe({ Vector3 }, decl) {
    // This repository uses CommonJS for scripts and ES modules for the globe.
    const motion = fs.readFileSync(require.resolve('../src/globe/globe-motion.js'));
    const { motionAt } = await import('data:text/javascript;base64,' + motion.toString('base64'));
    const rad = Math.PI / 180;
    const axis = new Vector3(-Math.sin(cfg.tilt * rad), Math.cos(cfg.tilt * rad), 0);
    const config = {
        rotationPeriodHours: cfg.day,
        orbitalPeriodDays: cfg.yearDays,
        axialTiltDegrees: cfg.tilt,
        rotationDirection: 'prograde',
        satellites: [],
        planets: []
    };
    const scale = { star: { orbit: 1 } };
    return Climate.SEASONS.map((season, i) => {
        const { sun } = motionAt(config, (i * cfg.day * cfg.yearDays) / 4, false, scale);
        const latitude = Math.asin(axis.dot(new Vector3(...sun))) / rad;
        assert.ok(Math.abs(latitude - decl[i]) < 1e-8, season + ' 的球体直射纬度偏离气候锚点');
        return { season, globeDeg: round(latitude), climateAnchorDeg: decl[i] };
    });
}

// Same natural passes as a procedural world without rolls, imports, magic or human history.
function makeWorld(config = cfg) {
    for (const mod of [Planet, Climate, Hydro, TerrainEvolve, MesoTerrain]) {
        for (const key of Object.keys(mod)) {
            if (key.startsWith('bind') && typeof mod[key + 'Fallback'] === 'function') mod[key](wasm);
        }
    }
    const progress = () => {};
    const P = Planet.build(config, progress);
    let K, Cl;
    for (let pass = 0; pass <= 2; pass++) {
        K = Climate.simulate(P, config, progress, pass < 2);
        Cl = Climate.derive(P, K, config, progress, pass < 2);
        if (pass < 2)
            TerrainEvolve.evolve(P, Cl, config, {
                steps: 5,
                duration: 0.5,
                finalGlacialPass: pass === 1,
                accumulateOutputs: pass === 1
            });
    }
    const Hy = Hydro.simulate(P, Cl, config, progress);
    const { W, H } = P;
    const empty = new Int32Array(W * H).fill(-1);
    const Cv = {
        W,
        H,
        countries: [],
        provinces: [],
        speciesLibraries: [],
        cultures: [],
        languages: [],
        religions: [],
        country: empty,
        countryF: empty,
        province: empty,
        stats: { populationDensityUniform: true }
    };
    const world = { cfg: config, P, K, Cl, Hy, Cv };
    Soil.reconcile(world);
    return world;
}

function differences(a, b) {
    const d = a.map((z, i) => Math.abs(z - b[i])).sort((x, y) => x - y);
    assert.ok(d.every(Number.isFinite));
    const at = (p) => round(d[Math.ceil(p * d.length) - 1]);
    return { medianM: at(0.5), p95M: at(0.95), maxM: at(1), overHalfMetre: d.filter((v) => v > 0.5).length };
}

function terrainProbe({ Line3, Vector3 }, world) {
    const { W, H, elev } = world.P;
    const renderer = Render.create(world);
    const cellKm = (2 * Math.PI * cfg.radius) / W;
    const at = (x, y, km) => renderer.sampleElev(x, y, km / cellKm, 1);
    const grid = (km) =>
        Array.from({ length: 65 ** 2 }, (_, i) =>
            at(995.5 + ((i % 65) - 32) / 32, 209.5 + (Math.floor(i / 65) - 32) / 32, km)
        );
    const scales = [8, 4, 2, 1, 0.5, 0.25, 0.125, 0.0625];
    // Capture the renderer's own cache (including its valley sampler) only during this synchronous probe.
    const createCache = MesoTerrain.createCache;
    let cache, surfaces;
    try {
        MesoTerrain.createCache = (...args) => {
            cache = createCache(...args);
            return cache;
        };
        surfaces = scales.map(grid);
    } finally {
        MesoTerrain.createCache = createCache;
    }
    assert.deepEqual(grid(1), surfaces[3]);
    const changes = scales.slice(1).map((km, i) => ({
        fromKm: scales[i],
        toKm: km,
        ...differences(surfaces[i], surfaces[i + 1])
    }));

    // A single level-6 cube edge on the -X face near the peak. Compare the actual straight
    // segments in 3D, even when the heights on shared vertices are sampled identically.
    const vertex = (i, km) => {
        const n = new Vector3(-1, (14 + i / 64) / 32, -19 / 32).normalize();
        const x = W * (0.5 + Math.atan2(-n.z, n.x) / (2 * Math.PI));
        const y = H * (0.5 - Math.asin(n.y) / Math.PI);
        return n.multiplyScalar(cfg.radius * 1000 + at(x, y, km));
    };
    const edge = (km) => {
        const parent = Array.from({ length: 33 }, (_, i) => vertex(2 * i, km));
        const shared = parent.map((p, i) => p.distanceTo(vertex(2 * i, 2)));
        const odd = parent.slice(1).map((p, i) => {
            const point = vertex(2 * i + 1, 2);
            return new Line3(parent[i], p).closestPointToPoint(point, true, new Vector3()).distanceTo(point);
        });
        return { parentKm: km, childKm: 2, maxSharedM: round(Math.max(...shared)), maxOddM: round(Math.max(...odd)) };
    };
    const edges = [edge(4), edge(2)];
    // Only count links whose source AND destination blocks belong to this 3x3 window.
    const blocks = new Set();
    for (let cy = 12; cy <= 14; cy++) {
        for (let cx = 61; cx <= 63; cx++) {
            const size = MesoTerrain.CHUNK_CELLS;
            MesoTerrain.sampleMeso(cache, (cx + 0.5) * size, (cy + 0.5) * size);
            blocks.add(cy * cache.chunksX + cx);
        }
    }
    checkWindow(cache, blocks);
    const network = inspectLinks(cache, blocks);
    assert.ok(TerrainEvolve.isWasmBound() && MesoTerrain.isWasmBound());
    return { W, H, cellKm: round(cellKm), baseM: round(elev[209 * W + 995]), changes, edges, network };
}

function checkWindow(cache, blocks) {
    // Generate the same window from an empty cache in reversed block order.
    const reversed = MesoTerrain.createCache({ ...cache.world, owner: {} }, cache.geomorphPack, cache.valleyKit);
    for (const key of [...blocks].reverse()) {
        const x = key % cache.chunksX;
        const y = Math.floor(key / cache.chunksX);
        MesoTerrain.sampleMeso(reversed, (x + 0.5) * MesoTerrain.CHUNK_CELLS, (y + 0.5) * MesoTerrain.CHUNK_CELLS);
        assert.deepEqual(reversed.layer.blocks[key], cache.layer.blocks[key]);
    }
}

// The wet valley in tests/world-pack.test.cjs. Include every eastbound crossing,
// even when the destination has no outgoing vector. Check its raster receiver too.
function valley(seed, xs) {
    const W = 32,
        H = 16,
        n = W * H;
    const elev = Float32Array.from(
        { length: n },
        (_, i) => 8000 - 150 * (i % W) + 95 * Math.abs(Math.floor(i / W) - 8)
    );
    const down = new Int32Array(n).fill(-1),
        q = new Float32Array(n);
    const port = 8 * W + 15;
    down[port] = port + 1;
    q[port] = 120;
    const gp = { localRunoff: new Uint8Array(n).fill(190), aggradation: new Uint8Array(n).fill(180) };
    const cache = MesoTerrain.createCache({ owner: {}, W, H, elev, down, q, cellKm: 32, seed }, gp);
    for (const x of xs) MesoTerrain.sampleMeso(cache, x, 8);
    return cache;
}

function crossingProbe(seed) {
    const cache = valley(seed, [9, 22]);
    if (seed === 17) assert.deepEqual(cache.layer.blocks, valley(seed, [22, 9]).layer.blocks);
    const mid = MesoTerrain.CORE_SIZE;
    assert.equal(cache.totalSubX, 2 * mid);
    const east = (a, b) => a % cache.totalSubX === mid - 1 && b % cache.totalSubX === mid;
    return { seed, ...inspectLinks(cache, new Set([0, 1]), east) };
}

// Detect cycles wholly contained in the loaded region. A link leaving the window
// ends the walk without drawing any conclusion about its downstream path.
function cycles(edges) {
    const visited = new Set();
    const loops = [];
    for (const start of edges.keys()) {
        if (visited.has(start)) continue;
        const path = new Map();
        let id = start;
        while (edges.has(id) && !visited.has(id)) {
            visited.add(id);
            path.set(id, path.size);
            id = edges.get(id);
        }
        if (path.has(id)) loops.push([...path.keys()].slice(path.get(id)));
    }
    return loops;
}

function inspectLinks(cache, blocks, include = () => true) {
    const w = cache.totalSubX;
    const side = MesoTerrain.CORE_SIZE;
    const owner = (i) => Math.floor(i / w / side) * cache.chunksX + Math.floor((i % w) / side);
    const edges = new Map();
    let bytes = 0;
    for (const key of blocks) {
        const { lines, ground } = cache.layer.blocks[key];
        bytes += lines.byteLength + ground.byteLength;
        for (let j = 0; j < lines.length; j += 15) {
            assert.ok(!edges.has(lines[j]));
            assert.equal(owner(lines[j]), key);
            edges.set(lines[j], lines[j + 1]);
        }
    }
    const missing = [];
    let crossings = 0,
        fixed = 0;
    for (const [a, b] of edges) {
        if (owner(a) === owner(b) || !blocks.has(owner(b)) || !include(a, b)) continue;
        crossings++;
        if (edges.has(b)) continue;
        const j = (Math.floor(b / w) % side) * side + (b % side);
        const { channel, step } = cache.chunks.get(owner(b));
        if (step[j] === 0) fixed++;
        else missing.push({ a, b, channel: channel[j], receiverOffset: step[j] });
    }
    return { links: edges.size, bytes, crossings, fixed, cycles: cycles(edges), missing };
}

async function main() {
    const three = await import('three');
    const seeds = [17, 1, 2, 3, 4, 5];
    MesoTerrain.bindMesoErodeFallback();
    const rivers = seeds.map(crossingProbe);
    assert.ok(MesoTerrain.bindMesoErode(wasm));
    assert.deepEqual(seeds.map(crossingProbe), rivers);
    assert.ok(MesoTerrain.isWasmBound());
    const world = makeWorld();
    const solar = await solarProbe(three, world.K.decl);
    const terrain = terrainProbe(three, world);
    console.log(JSON.stringify({ node: process.version, solar, rivers, terrain }, null, 2));
}

module.exports = { makeWorld };
if (require.main === module)
    main().catch((error) => {
        console.error(error);
        process.exitCode = 1;
    });
