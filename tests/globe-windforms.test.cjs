'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const source = require('esbuild').buildSync({
    stdin: {
        contents: `export * from '../src/globe/globe-windforms.js';
            export * from '../src/globe/globe-flyover.js';`,
        resolveDir: __dirname
    },
    bundle: true,
    format: 'cjs',
    platform: 'node',
    write: false
});
const mod = {};
new Function('module', source.outputFiles[0].text)(mod);
const { windformSteps, landscapeRoute } = mod.exports;
const world = { width: 1088, height: 544, seed: 111, radiusKm: 5200, ecology: new Uint8Array(1088 * 544 * 2) };
function sample(id, step, x0, stream = false) {
    world.ecology.fill(id);
    const raw = new Float32Array(33 * 33).fill(142);
    const water = new Uint8Array(raw.length);
    const channels = new Uint8Array(raw.length * 4);
    if (stream) {
        water[20] = 255;
        water[25] = 36;
        channels[66 + 19] = 255;
        channels[2 * 10] = 255;
    }
    const grid = { elevation: raw, water, channels };
    for (const _ of windformSteps(world, { width: 33, rows: 33, y0: 239, x0, step, stepX: step }, grid)) {
        /* drain */
    }
    assert.ok(raw.every((x) => x === 142));
    return grid.elevation;
}
test('风积地貌 · 沙海、砾漠、冰原采用不同起伏，保留湖河与普通草原', () => {
    const terrain = [8, 7, 0, 3].map((id) => sample(id, 1 / 8192, 72, true));
    for (const e of terrain) for (const k of [9, 10, 20, 25]) assert.equal(e[k], 142);
    const [dunes, stones, drifts, grass] = terrain.map((e) => Math.max(...e) - 142);
    assert.ok(dunes > stones && drifts > 0 && stones > 0);
    assert.equal(grass, 0);
});
test('风积地貌 · 访问顺序、日界线、精细层共点和分块边界稳定', () => {
    const step = 1 / 8192;
    const a = sample(8, step, -16 * step),
        b = sample(8, step, 16 * step),
        c = sample(8, 2 * step, 1088 - 16 * step);
    for (let j = 0; j < 33; j++) assert.equal(a[33 * j + 32], b[33 * j]);
    for (let j = 0; j < 17; j++) for (let i = 0; i < 17; i++) assert.equal(a[66 * j + i * 2], c[33 * j + i]);
    assert.deepEqual(sample(8, step, -16 * step), a);
});
test('海崖航线 · 60 秒连续飞越并减速降到眼高，旧航线保持 30 秒', () => {
    const route = landscapeRoute('G', 5200000);
    assert.equal(route.duration, 60000);
    let prev = route.sample(0);
    for (let i = 1; i <= 3600; i++) {
        const current = route.sample((i * 1000) / 60);
        assert.ok(Math.hypot(current.along - prev.along, current.across - prev.across) < 1.6);
        assert.ok(Math.abs(current.height - prev.height) < 0.5 && current.height >= 1.7);
        assert.ok(Math.abs(current.turn - prev.turn) < 0.5);
        prev = current;
    }
    assert.equal(prev.height, 1.7);
    assert.equal(prev.speed, 0);
    const old = landscapeRoute('F', 5200000);
    assert.deepEqual(old.sample(30000), old.sample(60000));
});
