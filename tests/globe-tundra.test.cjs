'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');
const source = buildSync({
    stdin: {
        contents: `export {createGroundCover} from '../src/globe/globe-ground-cover.js';
                   export {regionSurface, travelSpec} from '../src/globe/globe-region.js';
                   export {Group,Vector3} from 'three';`,
        resolveDir: __dirname
    },
    platform: 'node',
    bundle: true,
    write: false,
    format: 'cjs'
});
const mod = {};
new Function('module', source.outputFiles[0].text)(mod);
const { createGroundCover, regionSurface, travelSpec, Group, Vector3 } = mod.exports;

function plain({ id = 1, water = 0, cleared } = {}) {
    const terrain = { width: 1088, height: 544, radiusKm: 5200, seed: 111 };
    const metre = 1 / (terrain.radiusKm * 1000);
    const lat = (70.9743 * Math.PI) / 180,
        lon = (121.5993 * Math.PI) / 180;
    const up = new Vector3(Math.cos(lat) * Math.cos(lon), Math.sin(lat), -Math.cos(lat) * Math.sin(lon));
    const spec = travelSpec(terrain, up, 2.2 * metre);
    const n = spec.width * spec.rows;
    const current = regionSurface(
        terrain,
        spec,
        {
            elevation: new Float32Array(n).fill(106),
            water: new Uint8Array(n).fill(water),
            channels: new Uint8Array(n * 4)
        },
        () => 106
    );
    const spin = new Group();
    const season = new Vector3();
    const celestial = {
        spin,
        terrainUniforms: { atlasDayNight: { value: 0 }, atlasSeason: { value: season } },
        climateStats: () => ({ sample: { snow: season.x } })
    };
    const field = {
        paint(x, y, z, out) {
            out.set([141, 123, 86, 255]);
        }
    };
    const habitat = {
        available: true,
        sample(x, y, z, out) {
            return Object.assign(out, { id, forest: 0, vegetation: 0.09, tundra: id === 1 ? 1 : 0, arid: 0 });
        }
    };
    const cover = createGroundCover({ celestial, terrain, field, habitat, cleared });
    function update(snow = 0) {
        season.x = snow;
        cover.update(up, 2.2, { current, fraction: 1 }, metre, true, 1, 2);
        return cover.diagnostics();
    }
    return { cover, spin, update };
}

test('苔原 · 褐色地面保留多色苔垫与石楠，积雪遮蔽且不重排根位', () => {
    const { cover, spin, update } = plain();
    const stats = update();
    assert.ok(stats.cushions > 1000 && stats.heather > 100);
    assert.equal(stats.cushions + stats.heather, stats.grass);
    assert.ok(stats.gpuBytes < 512 * 1024);
    const { position, heath, tintSize, reachMetres } = spin.getObjectByName('surface-grass').geometry.attributes;
    assert.equal(heath.count, position.count);
    const tones = new Set();
    let far = 0;
    for (let i = 0; i < stats.grass; i++) {
        const r = tintSize.getX(i),
            g = tintSize.getY(i);
        tones.add(r > g ? 'rust' : r < g * 0.65 ? 'moss' : 'lichen');
        if (reachMetres.getX(i) % 64 > 32) far++;
    }
    assert.equal(tones.size, 3);
    assert.ok(far > 100);
    assert.equal(update(1).grass, 0);
    assert.deepEqual(update(), stats);
    cover.dispose();
});

test('苔原 · 避开道路和水面，草原不会生成苔原植被', () => {
    for (const options of [{ cleared: () => true }, { water: 255 }, { id: 3 }]) {
        const { cover, update } = plain(options);
        const stats = update();
        assert.equal(stats.cushions + stats.heather, 0);
        cover.dispose();
    }
});
