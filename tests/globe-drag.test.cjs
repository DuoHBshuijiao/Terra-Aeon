'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const esbuild = require('esbuild');

const bundle = esbuild.buildSync({
    stdin: {
        contents: `export * from '../src/globe/globe-drag.js';
            export { PerspectiveCamera, Raycaster, Sphere, Vector2, Vector3 } from 'three';`,
        resolveDir: __dirname
    },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node'
});
const mod = {};
const host = new EventTarget();
new Function('module', 'window', bundle.outputFiles[0].text)(mod, host);
const { beginGlobeDrag, bindGlobeDrag, PerspectiveCamera, Raycaster, Sphere, Vector2, Vector3 } = mod.exports;

const rect = { left: 363.5, top: 42.25, width: 1190, height: 840 };
const cx = rect.left + rect.width / 2;
const cy = rect.top + rect.height / 2;
const globe = new Sphere(new Vector3(), 1);

function view(distance, direction) {
    const camera = new PerspectiveCamera(38, rect.width / rect.height, 0.01, 100);
    camera.position.set(...direction).setLength(distance);
    camera.lookAt(globe.center);
    camera.updateMatrixWorld();
    return camera;
}

// Independently intersect Three's ray and reproject the original point in CSS pixels.
function grabPoint(camera, x, y) {
    const raycaster = new Raycaster();
    raycaster.setFromCamera(new Vector2((2 * (x - cx)) / rect.width, (2 * (cy - y)) / rect.height), camera);
    return raycaster.ray.intersectSphere(globe, new Vector3());
}

function verify(camera, anchor, distance, x, y) {
    camera.updateMatrixWorld();
    const p = anchor.clone().project(camera);
    const error = Math.hypot(cx + (p.x * rect.width) / 2 - x, cy - (p.y * rect.height) / 2 - y);
    assert.ok(error < 0.01, `distance ${distance}, pointer (${x}, ${y}), drift ${error} px`);
    assert.ok(Math.abs(camera.position.length() - distance) < 1e-9, '拖动不得改变缩放');
    assert.ok(camera.position.dot(anchor) >= 1 - 1e-8, '抓点应留在可见半球');
}

test('球体拖动 · 整球至近景的中心和偏心抓点都随鼠标平移相同像素', () => {
    for (const distance of [1.08, 1.2, 1.7, 2.6, 3.4, 5.5]) {
        for (const [x, y] of [
            [cx, cy],
            [cx + 52.5, cy - 27.25]
        ]) {
            const camera = view(distance, [0.3, 0.5, -1]);
            const anchor = grabPoint(camera, x, y);
            const drag = beginGlobeDrag(camera, rect, x, y);
            assert.ok(anchor && drag);
            for (const [dx, dy] of [
                [100, 0],
                [0, -100],
                [-60, 80],
                [-100, -100],
                [0, 0]
            ]) {
                drag.move(x + dx, y + dy);
                verify(camera, anchor, distance, x + dx, y + dy);
            }
        }
    }
});

test('球体拖动 · 近南北极的连续拖动和原路返回不漂移', () => {
    for (const pole of [-1, 1]) {
        const camera = view(2.3, [1e-7, pole, -1e-7]);
        camera.rotateZ(0.67);
        camera.up.set(0, 1, 0).applyQuaternion(camera.quaternion);
        camera.updateMatrixWorld();
        const anchor = grabPoint(camera, cx, cy);
        const drag = beginGlobeDrag(camera, rect, cx, cy);
        for (let i = 0; i <= 300; i++) {
            const step = Math.min(i, 300 - i);
            drag.move(cx + step, cy - step);
            verify(camera, anchor, 2.3, cx + step, cy - step);
        }
    }
});

test('球体拖动 · 空白处不抓取，拖出球缘后回到球内仍能跟随', () => {
    const camera = view(5.5, [0, 0, 1]);
    const edge = cx + rect.width / 2 - 1;
    assert.equal(beginGlobeDrag(camera, { ...rect, width: 0 }, cx, cy), null);
    assert.equal(beginGlobeDrag(camera, { ...rect, height: 0 }, cx, cy), null);
    assert.equal(grabPoint(camera, edge, cy), null);
    assert.equal(beginGlobeDrag(camera, rect, edge, cy), null);
    const anchor = grabPoint(camera, cx + 200, cy);
    const drag = beginGlobeDrag(camera, rect, cx + 200, cy);
    drag.move(edge, cy);
    assert.ok(camera.matrixWorld.elements.every(Number.isFinite));
    assert.ok(Math.abs(camera.position.length() - 5.5) < 1e-9);
    drag.move(cx - 150, cy + 45);
    verify(camera, anchor, 5.5, cx - 150, cy + 45);
});

test('球体拖动 · 轻点仍选址，拖动和失焦都释放指针且不触发选址', () => {
    const camera = view(3.4, [0, 0, 1]);
    const canvas = new EventTarget();
    canvas.getBoundingClientRect = () => rect;
    canvas.style = {};
    const captured = new Set();
    canvas.setPointerCapture = (id) => captured.add(id);
    canvas.hasPointerCapture = (id) => captured.has(id);
    canvas.releasePointerCapture = (id) => captured.delete(id);
    const events = [];
    const sky = {
        worldView: true,
        startDrag: () => events.push('start'),
        endDrag: (moved) => events.push(moved ? 'drag' : 'tap')
    };
    const dispose = bindGlobeDrag(
        canvas,
        camera,
        sky,
        () => {},
        () => events.push('pick')
    );
    function pointer(type, dx = 0) {
        canvas.dispatchEvent(
            Object.assign(new Event(type), {
                pointerId: 1,
                pointerType: 'mouse',
                button: 0,
                clientX: cx + dx,
                clientY: cy
            })
        );
    }
    pointer('pointerdown');
    pointer('pointerup', 1);
    pointer('pointerdown');
    pointer('pointermove', 100);
    pointer('pointerup', 100);
    pointer('pointerdown');
    pointer('pointermove', -100);
    host.dispatchEvent(new Event('blur'));
    pointer('pointerup', -100);
    assert.equal(captured.size, 0);
    dispose();
    pointer('pointerdown');
    assert.deepEqual(events, ['start', 'tap', 'pick', 'start', 'drag', 'start', 'drag']);
});

test('球体拖动 · 以山坡上的抓点为锚，在离地 2 米至 400 千米间维持屏幕位移', () => {
    const radius = 1 + 4200 / 6371000;
    const anchor = new Vector3(0, 0, radius);
    for (const height of [2, 5, 8000, 400000]) {
        const start = radius + height / 6371000;
        const camera = view(start, [0, 0, 1]);
        const distanceAt = (position) => start + (position.x / position.length()) * 0.35;
        const drag = beginGlobeDrag(camera, rect, cx, cy, radius, distanceAt);
        for (const dx of [100, -110, 0]) {
            drag.move(cx + dx, cy);
            const distance = distanceAt(camera.position);
            camera.position.setLength(distance);
            verify(camera, anchor, distance, cx + dx, cy);
        }
    }
});
