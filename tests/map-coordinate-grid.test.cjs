'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function mapGrid() {
    const window = { AtlasViewport: {}, MapIcons: {} };
    const map = fs.readFileSync(path.join(__dirname, '../site/engine/app/map.js'), 'utf8');
    vm.runInNewContext(map, { window, matchMedia: () => ({ matches: false }) });
    return window.MapView.prototype.coordinates;
}

function viewport(zoom, lon = 0, lat = 0, vw = 1200, vh = 600) {
    const width = 1200 * zoom;
    const height = width / 2;
    return { x: vw / 2 - ((180 + lon) * width) / 360, y: vh / 2 - ((90 - lat) * height) / 180, width, height, vw, vh };
}

function near(a, b) {
    assert.ok(Math.abs(a - b) < 1e-6, a + ' ≠ ' + b);
}

test('screen graticule keeps CSS spacing across zoom thresholds, resizing and high magnification', () => {
    const grid = mapGrid();
    assert.equal(grid.options.mode, 'screen');
    assert.equal(grid.options.spacing, 96);
    for (const zoom of [0.85, 1, 2.4999, 2.5001, 5.999, 6.001, 48, 50000]) {
        for (const spacing of [32, 64, 96, 100, 128, 320]) {
            const v = viewport(zoom, 6.26, -5.181, 1024, 640);
            const plan = grid.step(v, { mode: 'screen', spacing });
            const { cols, rows } = grid.marks(v, plan);
            for (const line of [cols, rows]) {
                assert.ok(line.length > 0 && line.length <= v.vw / spacing + 4);
                for (let i = 1; i < line.length; i++) {
                    const gap = line[i].at - line[i - 1].at;
                    near(gap, spacing);
                }
            }
        }
    }
});

test('zero-anchored graticule wraps each meridian once and does not drift while panning', () => {
    const grid = mapGrid();
    for (const spacing of [96, 100]) {
        const a = viewport(1, 180);
        const b = viewport(1, -180);
        const step = grid.step(a, { mode: 'screen', spacing });
        const marks = grid.marks(a, step);
        for (const v of [a, b]) {
            const { cols } = grid.marks(v, step);
            assert.ok(cols.every((p) => Math.abs(p.angle) <= 180));
            assert.equal(cols.filter((p) => Math.abs(p.angle) === 180).length, spacing === 100 ? 1 : 0);
            for (let i = 1; i < cols.length; i++) near(cols[i].at - cols[i - 1].at, spacing);
        }
        assert.deepEqual(grid.marks(a, { lon: 10, lat: 10 }), grid.marks(b, { lon: 10, lat: 10 }));
        assert.equal(marks.rows.filter((p) => p.angle === 0).length, 1);
        const shifted = grid.marks({ ...a, x: a.x + 11.25 }, step);
        for (const p of marks.cols.filter((p) => p.at > 1 && p.at < a.vw - 12)) {
            near(shifted.cols.find((q) => q.angle === p.angle).at, p.at + 11.25);
        }
    }
    const polar = viewport(48, 0, 89);
    const marks = grid.marks(polar, { lon: 5, lat: 1 });
    assert.equal(marks.rows.filter((p) => p.angle === 90).length, 1);
    assert.ok(marks.rows.every((p) => Math.abs(p.angle) <= 90));
});

test('screen and angle locks differ, automatic steps stay stable either side of their threshold', () => {
    const grid = mapGrid();
    const screen = { mode: 'screen', spacing: 100 };
    const angle = { mode: 'angle', lon: 30, lat: 5 };
    assert.equal(grid.step(viewport(1), screen).lon, 30);
    assert.equal(grid.step(viewport(2), screen).lon, 15);
    const fixed = grid.step(viewport(2), angle);
    assert.equal(fixed.lon, 30);
    assert.equal(fixed.lat, 5);
    const cols = grid.marks(viewport(2), fixed).cols;
    near(cols[1].at - cols[0].at, 200);
    const boundary = (96 * 360) / (1200 * Math.sqrt(10 * 15));
    const auto = { mode: 'auto' };
    const previous = grid.step(viewport(boundary * 0.99), auto);
    assert.equal(previous.lon, 15);
    assert.equal(grid.step(viewport(boundary * 1.01), auto, previous).lon, 15);
    assert.equal(grid.step(viewport(boundary * 1.2), auto, previous).lon, 10);
});

test('labels clear the panel, skip duplicates and guide the reader when no fixed line is visible', () => {
    const grid = mapGrid();
    const texts = [];
    const c = {
        save() {},
        restore() {},
        clip() {},
        rect() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        stroke() {},
        setLineDash() {},
        measureText(s) {
            return { width: s.length * 7 };
        },
        strokeText() {},
        fillText(text, x, y) {
            texts.push({ text, x, y });
        }
    };
    const safe = { l: 410, t: 70, r: 1200, b: 550 };
    grid.paint(c, viewport(1), { lon: 10, lat: 10 }, 23.5, safe);
    assert.ok(texts.every((p) => p.x > 410 && p.y > 70));
    assert.equal(texts.filter((p) => p.text.includes('赤道')).length, 1);
    assert.ok(texts.some((p) => p.text.includes('北回归线')));
    texts.length = 0;
    grid.paint(c, viewport(48, 14, 7), { lon: 30, lat: 15 }, null, safe);
    assert.ok(texts.some((p) => /^[←→]/.test(p.text)));
    assert.ok(texts.some((p) => /^[↑↓]/.test(p.text)));
});
