'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { outputFiles } = require('esbuild').buildSync({
    entryPoints: [require.resolve('../src/globe/globe-view.js')],
    bundle: true,
    format: 'cjs',
    write: false
});
const mod = {};
new Function('module', outputFiles[0].text)(mod);
const { angularSpan, editorView, syncEditor } = mod.exports;

test('星球与制图共享有效视区中心、局部比例尺和日期线', () => {
    const map = {
        W: 2160,
        H: 1080,
        d: {},
        view: { x: 0, y: 0, s: 1 },
        minScale: () => 0.5,
        maxScale: () => 20,
        focusCenter: () => [649, 524],
        toGrid(x, y) {
            return [(x - this.view.x) / this.view.s, (y - this.view.y) / this.view.s];
        },
        clamp() {},
        stopMotion() {},
        draw() {},
        scheduleFrame() {}
    };
    const span = angularSpan(46, 0.38);
    syncEditor(map, { lon: 181, lat: 25, span }, 920);
    const roundTrip = editorView(map, 920);
    assert.ok(Math.abs(roundTrip.lon + 179) < 1e-10);
    assert.ok(Math.abs(roundTrip.lat - 25) < 1e-10);
    assert.ok(Math.abs(roundTrip.span - span) < 1e-10);
    syncEditor(map, { lon: -180, lat: 25, span: 1e-7 }, 920);
    assert.equal(map.view.s, 20);
    assert.equal(editorView(map, 920).lon, -180);
    assert.equal(editorView(map, 0), null);
});
