'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const esbuild = require('esbuild');

const source = fs.readFileSync(require.resolve('../src/sim/meso-terrain.ts'), 'utf8');
const code = esbuild.transformSync(source, { loader: 'ts', target: 'es2022' }).code;
const wasm = new WebAssembly.Module(fs.readFileSync(require.resolve('../site/engine/app/terrain-analysis.wasm')));
function load(native = true) {
    const scope = {};
    new Function('self', code)(scope);
    if (native) assert.ok(scope.MesoTerrain.bindMesoErode(new WebAssembly.Instance(wasm)));
    return scope.MesoTerrain;
}

// A frozen P2 floodplain. Five stored knots per D8 edge, ground in half-metres.
// A second block lets either side of a face or date line be requested first.
function fixture(mt, { width = 16, rock = 1, rain = 220, slope = 0, seed = 37, row = 128, lake = false, bed } = {}) {
    const W = width,
        H = 16,
        n = W * H;
    const world = {
        W,
        H,
        seed,
        cellKm: 24,
        q: new Float32Array(n).fill(18),
        down: Int32Array.from({ length: n }, (_, i) => (i % W === W - 1 ? -1 : i + 1)),
        elev: Float32Array.from({ length: n }, (_, i) => 150 + slope * (W - (i % W))),
        erodibility: new Float32Array(n).fill(rock),
        lake: new Uint8Array(n).fill(Number(lake))
    };
    const cache = mt.createCache(
        world,
        { localRunoff: new Uint8Array(n).fill(rain), aggradation: new Uint8Array(n).fill(200) },
        bed ? { bed } : null,
        { iterations: 0 }
    );
    for (let block = 0; block < width / 16; block++) {
        const lines = [],
            ground = [];
        for (let u = 0; u < 256; u++) {
            const x = u + block * 256,
                offset = row * W * 16;
            lines.push(offset + x, offset + ((x + 1) % (W * 16)), 180, 800, 100);
            for (let i = 0; i <= 4; i++) lines.push((x + 0.5) * 256 + 64 * i, (row + 0.5) * 256);
            for (let y = row - 5; y < row + 5; y++) ground.push(y * 256 + u, 0, 120);
        }
        cache.layer.blocks[block] = { lines: Int32Array.from(lines), ground: Int32Array.from(ground) };
    }
    return cache;
}

test('河曲 · 固定节点和切线，湿润软岩侧蚀增强，陡坡、干谷、母河与湖面不迁移', () => {
    const mt = load();
    const read = (options) => {
        const cache = fixture(mt, options);
        const before = structuredClone(cache.layer);
        mt.sampleMeso(cache, 8, 8.04);
        assert.deepEqual(cache.layer, before);
        return cache.recent;
    };
    const wet = read(),
        hard = read({ rock: 0.35 }),
        dry = read({ rain: 0 });
    assert.ok(wet.meanders.cutoffs > 0 && wet.meanders.bends > hard.meanders.bends);
    assert.equal(hard.meanders.cutoffs, 0);
    assert.equal(dry.meanders, undefined);
    for (const opts of [{ lake: true }, { slope: 300 }, { bed: () => true }]) {
        const fixed = read(opts);
        assert.equal(fixed.meanders, undefined);
        assert.equal(fixed.oxbows, undefined);
    }
    for (let k = 0; k < wet.lines.length; k += 39) {
        assert.deepEqual(wet.lines.slice(k + 5, k + 9), dry.lines.slice(k + 5, k + 9));
        assert.deepEqual(wet.lines.slice(k + 35, k + 39), dry.lines.slice(k + 35, k + 39));
    }
    assert.notDeepEqual(wet.lines, hard.lines);
    // A frozen river layer survives full-pack import with a different runtime seed.
    const imported = read({ seed: 38 });
    assert.deepEqual(wet.lines, imported.lines);
    assert.deepEqual(wet.curves, imported.curves);
    assert.deepEqual(wet.oxbows, imported.oxbows);
});

test('河曲 · 裁弯旧河段形成独立水面和凹陷，米级放大与矩形投影共用同一线位', () => {
    const mt = load(),
        cache = fixture(mt);
    mt.sampleMeso(cache, 8, 8.04);
    const survey = mt.chunkBudget(cache, 8, 8.04).meanders;
    const { gx, gy } = survey.oxbow;
    assert.equal(survey.cutoffs, cache.recent.oxbows.size);
    const z = mt.sampleMeso(cache, gx, gy).deltaH;
    assert.ok(z <= -2);
    assert.equal(mt.sampleMeso(cache, gx, gy, undefined, true).deltaH, z);
    for (const [mx, my] of [
        [2, 2],
        [4, 4],
        [8, 8],
        [6, 4]
    ]) {
        const sx = mx / 24000,
            sy = my / 24000;
        const w = 769;
        const water = mt.streamMask(cache, gx - (sx * w) / 2, gy - (sy * w) / 2, sy, w, w, sx);
        const centre = (w * w) >> 1;
        assert.equal(water[centre], 255);
        const pond = new Set([centre]);
        for (const i of pond) {
            assert.ok(i >= w && i < w * (w - 1) && i % w > 0 && i % w < w - 1, '湖面不能接到穿越窗口的主河');
            for (const d of [-w, w, -1, 1]) if (water[i + d]) pond.add(i + d);
        }
        assert.ok(pond.size > 20 && pond.size < water.filter(Boolean).length);
    }
    const { gx: bx, gy: by } = survey.bend;
    const s = 2 / 24000;
    assert.equal(mt.streamMask(cache, bx - s / 2, by - s / 2, s, 1, 1)[0], 255);
    assert.ok(mt.sampleMeso(cache, bx, by).deltaH < -6);
});

test('河曲 · 主河与裁弯旧弧共用平滑细分，新增采样点同时位于水面和谷底', () => {
    const mt = load(),
        cache = fixture(mt);
    mt.sampleMeso(cache, 8, 8.04);
    const { curves, oxbows, lines, meanders } = cache.recent;
    assert.equal(curves.size, meanders.bends);
    const maxTurn = (p) => {
        let angle = 0;
        for (let i = 2; i < p.length - 2; i += 2) {
            const ax = p[i] - p[i - 2],
                ay = p[i + 1] - p[i - 1],
                bx = p[i + 2] - p[i],
                by = p[i + 3] - p[i + 1];
            angle = Math.max(angle, Math.abs(Math.atan2(ay * bx - ax * by, ax * bx + ay * by)));
        }
        return (angle * 180) / Math.PI;
    };
    for (const [j, p] of curves) {
        assert.deepEqual(p.slice(0, 2), lines.slice(j + 5, j + 7));
        assert.deepEqual(p.slice(-2), lines.slice(j + 37, j + 39));
        assert.ok(maxTurn(p) < 30);
    }
    for (const p of oxbows.values()) assert.ok(p.length > 24 && maxTurn(p) < 15);
    const s = 2 / 24000;
    for (const [p, depth] of [
        [curves.values().next().value, 6],
        [oxbows.values().next().value, 2]
    ]) {
        for (let i = 0; i < p.length; i += 6) {
            const gx = p[i] / 4096,
                gy = p[i + 1] / 4096;
            assert.equal(mt.streamMask(cache, gx - s / 2, gy - s / 2, s, 1, 1)[0], 255);
            assert.ok(mt.sampleMeso(cache, gx, gy).deltaH <= -depth);
        }
    }
});

test('河曲 · 日期线、相邻分块和拆分瓦片一致，冻结图重读与 JS 降级可复现', () => {
    const mt = load(),
        js = load(false);
    const a = fixture(mt, { width: 32 }),
        b = fixture(js, { width: 32 });
    const frozen = structuredClone(a.layer);
    for (const x of [8, 24]) mt.sampleMeso(a, x, 8.04);
    for (const x of [24, 8]) js.sampleMeso(b, x, 8.04);
    for (const k of [0, 1]) {
        const chunk = a.chunks.get(k);
        assert.deepEqual(chunk.lines, b.chunks.get(k).lines);
        assert.deepEqual(chunk.curves, b.chunks.get(k).curves);
        assert.deepEqual(chunk.oxbows, b.chunks.get(k).oxbows);
        assert.deepEqual(chunk.meanders, b.chunks.get(k).meanders);
    }
    const s = 10 / 24000,
        y = 128.5 / 16;
    for (const edge of [0, 16]) {
        const mask = mt.streamMask(a, edge - 180 * s, y - 48.5 * s, s, 360, 97);
        assert.equal(mask[48 * 360 + 180], 255);
        for (const start of [0, 180]) {
            const part = mt.streamMask(a, edge + (start - 180) * s, y - 48.5 * s, s, 180, 97);
            for (let r = 0; r < 97; r++)
                assert.deepEqual(
                    part.slice(180 * r, 180 * (r + 1)),
                    mask.slice(360 * r + start, 360 * r + start + 180)
                );
        }
        assert.ok(Math.abs(mt.sampleMeso(a, edge + 1e-7, y).deltaH - mt.sampleMeso(a, edge - 1e-7, y).deltaH) < 0.001);
    }
    const before = a.chunks.get(0);
    a.chunks.clear();
    a.recent = undefined;
    mt.sampleMeso(a, 8, 8.04);
    assert.deepEqual(a.recent.lines, before.lines);
    assert.deepEqual(a.recent.curves, before.curves);
    assert.deepEqual(a.recent.oxbows, before.oxbows);
    assert.deepEqual(a.layer, frozen);
});

test('河曲 · 实际 FastScape 汇流后自动形成冲积河曲和牛轭湖，不依赖手工线位', () => {
    const mt = load(),
        W = 16,
        H = 16,
        n = W * H;
    const elev = Float32Array.from({ length: n }, (_, i) => 500 - 25 * (i % W) + Math.abs(Math.floor(i / W) - 8) * 15);
    const cache = mt.createCache(
        {
            W,
            H,
            seed: 42,
            elev,
            cellKm: 30,
            erodibility: new Float32Array(n).fill(1),
            q: Float32Array.from(elev, (_, i) => (Math.floor(i / W) === 8 ? 80 : 2)),
            down: Int32Array.from(elev, (_, i) => (i % W === W - 1 ? -1 : i + 1))
        },
        {
            localRunoff: new Uint8Array(n).fill(195),
            aggradation: new Uint8Array(n).fill(106)
        }
    );
    mt.sampleMeso(cache, 8, 8);
    const { sediment, meanders } = mt.chunkBudget(cache, 8, 8);
    assert.ok(sediment.depositedM3 > 0);
    assert.ok(meanders.bends > meanders.cutoffs && meanders.cutoffs > 0);
    const { gx, gy } = meanders.oxbow;
    const s = 2 / 30000;
    assert.ok(mt.streamMask(cache, gx - s / 2, gy - s / 2, s, 1, 1)[0] > 160);
});
