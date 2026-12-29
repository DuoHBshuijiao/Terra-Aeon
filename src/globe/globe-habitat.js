// Climate.BIOMES order. Tree cover is a rendering estimate, modulated by
// the simulated annual growing potential. IDs themselves are categorical.
const types = [
    ['冰盖', 'alpine', 0],
    ['苔原', 'tundra', 0],
    ['北方针叶林', 'conifer', 0.84],
    ['温带草原', 'grass', 0],
    ['温带落叶林', 'broadleaf', 0.88],
    ['温带雨林', 'broadleaf', 0.97],
    ['地中海灌丛', 'savanna', 0.1],
    ['温带荒漠', 'desert', 0],
    ['热带荒漠', 'desert', 0],
    ['稀树草原', 'savanna', 0.15],
    ['热带季雨林', 'rainforest', 0.78],
    ['热带雨林', 'rainforest', 1],
    ['高山草甸与裸岩', 'alpine', 0],
    ['山地常绿林', 'conifer', 0.86],
    ['山地疏林与草地', 'conifer', 0.34]
];
const treeCover = new Float32Array(256);
for (let id = 0; id < types.length; id++) treeCover[id] = types[id][2];

export function createHabitat({ width: w, height: h, ecology, elevation, radiusKm }) {
    const available = ecology instanceof Uint8Array && ecology.length === 2 * w * h;
    const empty = { id: 255, name: '', kind: 'water', forest: 0, vegetation: 0, arid: 0, evergreen: 0, tundra: 0, sand: 0, savanna: 0, ice: 0, jungle: 0 };
    // Reuse scratch for vertex generation, never retain one JS object per vertex.
    function sample(x, y, z, out = {}, gridX, gridY) {
        if (!available) return empty;
        const gx = (gridX ?? (0.5 + Math.atan2(-z, x) / (2 * Math.PI)) * w) - 0.5;
        const gy = (gridY ?? (0.5 - Math.asin(Math.max(-1, Math.min(1, y))) / Math.PI) * h) - 0.5;
        const ix = Math.floor(gx),
            iy = Math.floor(gy);
        const u = gx - ix,
            v = gy - iy;
        const column = ix < 0 ? w - 1 : ix;
        const next = column + 1 === w ? 0 : column + 1;
        const row = Math.max(0, iy) * w,
            below = Math.min(h - 1, iy + 1) * w;
        const cell = (v < 0.5 ? row : below) + (u < 0.5 ? column : next);
        const id = ecology[2 * cell];
        out.id = id;
        out.name = types[id]?.[0] || '';
        out.kind = types[id]?.[1] || 'water';
        out.forest = out.vegetation = out.arid = out.evergreen = out.tundra = 0;
        out.sand = out.savanna = out.ice = out.jungle = 0;
        for (let j = 0; j < 4; j++) {
            const k = 2 * ((j < 2 ? row : below) + (j & 1 ? next : column));
            const weight = (j < 2 ? 1 - v : v) * (j & 1 ? u : 1 - u);
            const biome = ecology[k];
            const veg = ecology[k + 1] / 255;
            out.vegetation += veg * weight;
            out.forest += treeCover[biome] * weight * Math.min(1, 1.35 * Math.sqrt(veg));
            if (biome === 7 || biome === 8) out.arid += weight;
            if (biome === 2 || biome === 13 || biome === 14) out.evergreen += weight;
            if (biome === 1) out.tundra += weight;
            if (biome === 0) out.ice += weight;
            if (biome === 8) out.sand += weight;
            if (biome === 9 || biome === 6) out.savanna += weight * (biome === 9 ? 1 : 0.42);
            if (biome === 10 || biome === 11) out.jungle += weight * (biome === 11 ? 1 : 0.6);
        }
        return out;
    }

    // One deterministic viewpoint for each biome actually found in this world.
    // Prefer contiguous land with relief. Aim up the slope from below the crest.
    function viewpoints() {
        if (!available) return [];
        const best = [];
        for (let i = 0; i < w * h; i++) {
            const id = ecology[i * 2];
            if (id >= types.length || elevation[i] <= 0) continue;
            const x = i % w,
                y = Math.floor(i / w);
            const alpine = id === 0 || id === 12;
            let rise = 0,
                descent = 0,
                support = 0,
                direction = 0;
            for (let d = 0; d < 4; d++) {
                const k =
                    d === 0
                        ? i - w
                        : d === 1
                          ? i + (x === w - 1 ? 1 - w : 1)
                          : d === 2
                            ? i + w
                            : i + (x === 0 ? w - 1 : -1);
                if (k < 0 || k >= w * h || ecology[2 * k] === 255) continue;
                support += ecology[2 * k] === id ? 1 : 0.35;
                const delta = elevation[k] - elevation[i];
                if (!alpine && delta > rise) direction = d;
                if (alpine && -delta > descent) direction = (d + 2) % 4;
                rise = Math.max(rise, delta);
                descent = Math.max(descent, -delta);
            }
            const score = alpine
                ? elevation[i] + descent * 0.65 + support * 75
                : 300 * support +
                  Math.min(1800, rise) +
                  Math.min(400, descent) +
                  treeCover[id] * ecology[2 * i + 1] * 4;
            if (score <= (best[id]?.score ?? -1)) continue;
            const shift = alpine && descent ? 0.32 : 0;
            const lon = ((x + 0.5 - [0, 1, 0, -1][direction] * shift) / w - 0.5) * 360;
            const lat = (0.5 - (y + 0.5 + [1, 0, -1, 0][direction] * shift) / h) * 180;
            const wooded = treeCover[id] > 0.25;
            best[id] = {
                id,
                name: types[id][0],
                score,
                lon,
                lat,
                bearing: direction * 90,
                height: alpine ? 1150 : wooded ? 36 : treeCover[id] > 0 ? 25 : 125,
                pitch: alpine ? 1 : wooded ? -11 : -8
            };
        }
        return best.filter(Boolean);
    }
    // Look *across* a valley from a wooded shoulder. This is a camera preset,
    // independent of the biome list and of the current terrain cache / season.
    function forestOverlook() {
        if (!available || w < 8 || h < 4) return null;
        let best = null;
        for (let y = 0; y < h; y++) {
            const lat = 90 - ((y + 0.5) * 180) / h;
            const aspect = (2 * h * Math.cos((lat * Math.PI) / 180)) / w;
            for (let x = 0; x < w; x++) {
                const i = y * w + x;
                if (treeCover[ecology[2 * i]] < 0.65 || ecology[2 * i + 1] < 90 || elevation[i] < 350) continue;
                for (let d = 0; d < 4; d++) {
                    const dx = d === 1 ? 1 : d === 3 ? -1 : 0;
                    const dy = d === 0 ? -1 : d === 2 ? 1 : 0;
                    const row = y + dy;
                    if (row < 0 || row >= h || (dx && aspect < 0.25)) continue;
                    const valley = row * w + ((x + dx + w) % w);
                    const drop = elevation[i] - elevation[valley];
                    if (drop < 250 || elevation[valley] <= 0 || ecology[2 * valley] === 255) continue;
                    // Reject single cliffs, shorelines and plateaux. Require a
                    // distant ridge and prefer a wooded valley floor.
                    for (let k = 2; k <= 3; k++) {
                        const farRow = y + k * dy;
                        if (farRow < 0 || farRow >= h) break;
                        const far = farRow * w + ((x + dx * k + w) % w);
                        if (elevation[far] <= 0 || ecology[2 * far] === 255) break;
                        const rise = elevation[far] - elevation[valley];
                        if (rise < 250) continue;
                        const relief = Math.min(drop, rise / (k - 1));
                        const canopy = ecology[2 * i + 1] + ecology[2 * valley + 1] * treeCover[ecology[2 * valley]];
                        const score = ((relief + 0.25 * drop) * (0.5 + canopy / 510)) / (dx ? aspect : 1);
                        if (score <= (best?.score ?? 0)) continue;
                        // Stay inside the source biome, slightly off the
                        // cell centre so the near slope occupies the foreground.
                        best = {
                            id: 'overlook',
                            name: '林间眺谷',
                            score,
                            lon: ((x + 0.5 + 0.24 * dx) / w - 0.5) * 360,
                            lat: lat - (0.24 * dy * 180) / h,
                            height: 52,
                            bearing: d * 90,
                            pitch: -8
                        };
                    }
                }
            }
        }
        return best;
    }
    // One transient P2 survey when the user requests this view. It must
    // never replace the actual surface or be re-run on a lighting change.
    function surveySpec({ lon, lat }, flight = false) {
        const metres = (Math.PI * radiusKm * 1000) / h;
        if (!(metres > 0)) return null;
        const step = Math.min(1 / 64, 2 ** Math.round(Math.log2((flight ? 117 : 235) / metres)));
        const stepX = (step * w) / (2 * h * Math.cos((lat * Math.PI) / 180));
        const x0 = (0.5 + lon / 360) * w - 96 * stepX;
        const y0 = (0.5 - lat / 180) * h - 96 * step;
        if (y0 < 0 || y0 + 192 * step > h || stepX * 192 > Math.min(w, 96)) return null;
        return { x0, y0, step, stepX, width: 193, rows: 193 };
    }

    function refineOverlook(view, spec, grid, flight = false) {
        if (!grid || grid.elevation?.length !== 193 ** 2 || grid.water?.length !== 193 ** 2) return view;
        let best = view,
            high = 0;
        const { elevation: z, water } = grid;
        // Probe three rays across the field of view. A steep drop directly
        // below the eye is useful only when a nearby spur doesn't block it.
        const rays = Array.from({ length: 16 }, (_, i) => {
            const a = (i * Math.PI) / 8;
            return [2, 5, 10, 20, 34, 50].map((r) => Math.round(r * Math.sin(a)) - 193 * Math.round(r * Math.cos(a)));
        });
        for (let y = 60; y <= 132; y += 3) {
            const gy = spec.y0 + y * spec.step;
            for (let x = 60; x <= 132; x += 3) {
                const i = y * 193 + x;
                if (water[i] || z[i] <= 0) continue;
                const gx = (spec.x0 + x * spec.stepX + w) % w;
                const j = 2 * (Math.floor(gy) * w + Math.floor(gx));
                if (treeCover[ecology[j]] < 0.65 || ecology[j + 1] < 90) continue;
                for (let d = 0; d < 16; d++) {
                    let score = 0;
                    for (let k = -1; k <= 1; k++) {
                        const [a, b, c, valley, far, ridge] = rays[(d + k + 16) % 16];
                        const near = Math.min(z[i] - z[i + a], (z[i] - z[i + b]) / 2, (z[i] - z[i + c]) / 3);
                        const floor = Math.min(z[i + c], z[i + valley], z[i + far]);
                        const rise = Math.max(z[i + far], z[i + ridge]) - floor;
                        if (flight) {
                            // Keep descending across the entire 2 km turn,
                            // not just the first drop beyond the takeoff site.
                            const run = Math.min(z[i] - z[i + valley], z[i] - z[i + far]);
                            if (near < 3 || run < 65) {
                                score = 0;
                                break;
                            }
                            const lip = z[i + valley] - z[i + c];
                            score += (k === 0 ? 2 : 1) * (near * 3 + run + 0.45 * rise - 2 * Math.max(0, lip));
                            continue;
                        }
                        if (near < 8 || (k === 0 && rise < 80)) {
                            score = 0;
                            break;
                        }
                        score += (k === 0 ? 2 : 1) * (3 * near + Math.min(z[i] - floor, rise));
                    }
                    if (score <= high) continue;
                    high = score;
                    best = {
                        ...view,
                        lon: (gx / w - 0.5) * 360,
                        lat: (0.5 - gy / h) * 180,
                        bearing: d * 22.5,
                        height: 32,
                        pitch: -10
                    };
                }
            }
        }
        return best;
    }
    return { available, sample, viewpoints, forestOverlook, surveySpec, refineOverlook };
}
