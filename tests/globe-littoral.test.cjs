'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { outputFiles } = require('esbuild').buildSync({
    stdin: {
        contents: `
        export { regionSurface } from './src/globe/globe-region.js';
        export { sampleLittoral } from './src/globe/globe-littoral.js';
        export { littoralGLSL } from './src/globe/globe-littoral-material.js';
        export { MathUtils } from 'three';
        `,
        resolveDir: process.cwd()
    },
    format: 'cjs',
    bundle: true,
    write: false,
    platform: 'node'
});
const mod = {};
new Function('module', outputFiles[0].text)(mod);
const { regionSurface, sampleLittoral, littoralGLSL, MathUtils } = mod.exports;

test('白崖 · 层间接触疏密有别，单层边界与未解析的远景没有接缝', () => {
    // Execute the signed shader profile without duplicating its coefficients.
    const [, body] = littoralGLSL.match(/float atlasChalkContact\([^)]+\)\s*\{([^}]+)\}/);
    const contact = new Function(
        'smoothstep',
        'fract',
        'const {floor, abs, min} = Math; return (layer, span) => {' + body.replaceAll('float ', 'const ') + '}'
    )(
        (a, b, x) => MathUtils.smoothstep(x, a, b),
        (x) => x - Math.floor(x)
    );
    const contacts = [];
    for (let k = -10; k <= 10; k++) {
        const slices = Array.from({ length: 200 }, (_, i) => contact(k + i / 200, 0.01));
        const low = Math.min(...slices);
        const high = Math.max(...slices);
        assert.ok(low < -0.4 && high > 0.25);
        assert.ok(slices.indexOf(low) < slices.indexOf(high));
        contacts.push(slices.indexOf(low));
        for (const width of [0.001, 0.1, 0.2, 0.27]) {
            for (const offset of [-0.0001, 0, 0.0001]) assert.equal(Math.abs(contact(k + offset, width)), 0);
        }
        for (let j = 0; j < 32; j++) assert.equal(Math.abs(contact(k + j / 32, 0.5)), 0);
    }
    assert.ok(new Set(contacts).size > 12);
});

function section({
    step = 2,
    level = 0,
    grade = 0.025,
    biome = 3,
    river = false,
    x0 = 0,
    paint = true,
    outer = null
} = {}) {
    const terrain = { width: 32, height: 16, radiusKm: 5200, ecology: new Uint8Array(32 * 16 * 2) };
    for (let i = 0; i < 512; i++) {
        terrain.ecology[i * 2] = biome;
        terrain.ecology[i * 2 + 1] = 185;
    }
    const stride = (step * 32) / (2 * Math.PI * 5200000);
    const width = 129,
        rows = 65;
    const spec = { width, rows, x0: x0 - 64 * stride, y0: 8 - 32 * stride, step: stride, stepX: stride };
    const elevation = new Float32Array(width * rows),
        water = new Uint8Array(width * rows);
    for (let i = 0; i < water.length; i++) {
        const d = ((i % width) - 63.5) * step;
        elevation[i] = level + Math.max(0, d) * grade;
        water[i] = d < 0 ? 255 : river ? 132 : 0;
    }
    const original = water.slice();
    const surface = regionSurface(terrain, spec, { elevation, water }, () => level, paint ? () => false : null, outer);
    assert.deepEqual(water, original);
    return surface;
}

test('V19 海岸 · 陆正水负，亚格点过零，米制宽度与日期线副本一致', () => {
    for (const step of [1, 2, 4, 8, 32]) {
        const a = section({ step }),
            b = section({ step, x0: 32 });
        assert.deepEqual(a.littoral.pixels, b.littoral.pixels);
        for (const d of [-31, -10, 0, 10, 31]) {
            const v = sampleLittoral(a, 63.5 + d / step, 32);
            assert.ok(Math.abs(v.distance - d) < 0.55);
            assert.equal(v.marine, 1);
            assert.equal(v.mangrove + v.rock + v.mud, 0);
        }
        assert.equal(sampleLittoral(a, 129, 0), null);
        assert.equal(sampleLittoral({}, 0, 0), null);
    }
});

test('V21 崖顶 · 由同一高程场找陆侧肩部，跨日界线复用且不改变碰撞表面', () => {
    const { height } = section({ step: 1, grade: 2 });
    const ground = height(-1, 0, 0, 0, 8);
    assert.equal(ground, 1);
    for (const gx of [0, 32, -32]) assert.equal(height.crest(-1, 0, gx, 8, ground), 31);
    assert.equal(height.crest(-1, 0, 0, 8, 50), 50);
    assert.equal(height(-1, 0, 0, 0, 8), ground);
});

test('V19 海岸 · 热湿缓坡、湖岸、河口与岩岸各自保留类型', () => {
    function classify(options) {
        const s = section(options);
        return sampleLittoral(s, 68, 30);
    }
    const tropical = classify({ biome: 10, grade: 0.01 });
    assert.equal(tropical.mangrove, 1);
    assert.equal(tropical.mud, 1);
    const lake = classify({ level: 400, biome: 11, grade: 0.01 });
    assert.equal(lake.marine + lake.mangrove, 0);
    const cliff = classify({ grade: 0.45, biome: 11 });
    assert.equal(cliff.rock, 1);
    assert.equal(cliff.mangrove, 0);
    const mud = classify({ river: true, grade: 0.01 });
    assert.equal(mud.mud, 1);
    assert.equal(mud.mangrove, 0);
});

test('V19 海岸 · 内外层不增加纹理单元，原始水文掩码与距离分页，缓存计费覆盖全部行', () => {
    const wide = section({ step: 16, paint: false, biome: 10 });
    const outer = { ...wide, pixels: wide.map.image.data };
    const s = section({ outer });
    const { width, rows } = s.spec;
    const n = width * rows * 4;
    assert.equal(s.map.image.height, rows * 4);
    assert.equal(s.map.image.data[4 * 63], 255);
    assert.equal(s.map.image.data[4 * 64], 0);
    assert.equal(s.map.image.data.buffer, s.littoral.pixels.buffer);
    assert.deepEqual(s.map.image.data.subarray(3 * n), wide.littoral.pixels);
    assert.equal(s.gpuBytes, n * 4);
    assert.equal(s.cpuBytes, n * 5 + wide.cpuBytes);
    assert.equal(wide.cpuBytes, n * 3);
});
