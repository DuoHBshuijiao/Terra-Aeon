'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const esbuild = require('esbuild');

const build = esbuild.buildSync({
    stdin: {
        contents: `export * from '../src/globe/globe-flight.js';
            export { buildPatch } from '../src/globe/globe-mesh.js';
            export { cubeDirection } from '../src/globe/globe-cube.js';
            export { travelSpec, regionSurface } from '../src/globe/globe-region.js';
            export { Vector3, Group, PerspectiveCamera, Quaternion } from 'three';`,
        resolveDir: __dirname
    },
    platform: 'node',
    format: 'cjs',
    bundle: true,
    write: false
});
const window = new EventTarget(),
    document = new EventTarget();
const nodes = new Map();
function element(name) {
    if (!nodes.has(name))
        nodes.set(
            name,
            Object.assign(new EventTarget(), {
                style: {},
                focus() {},
                querySelectorAll() {
                    return [];
                }
            })
        );
    return nodes.get(name);
}
document.getElementById = element;
document.querySelector = () => null;
const output = {};
new Function('module', 'window', 'document', build.outputFiles[0].text)(output, window, document);
const {
    localFrame,
    visibleFloor,
    createFlight,
    travelSpec,
    regionSurface,
    cubeDirection,
    buildPatch,
    Vector3,
    Group,
    PerspectiveCamera,
    Quaternion
} = output.exports;
const radius = 6371000;
const close = (value, expected, eps = 1e-7) => assert.ok(Math.abs(value - expected) < eps, value + ' vs ' + expected);

test('P4 · 极点、日界线和整圈运动连续，斜向移动不加速', () => {
    const frame = localFrame();
    frame.place(new Vector3(1, 0, 0));
    frame.step(1, 0, Math.PI / 2);
    close(frame.up.y, 1);
    const last = frame.forward.clone();
    frame.step(1, 0, 1 / radius);
    close(frame.forward.dot(last), 1, 1e-12);
    assert.ok(frame.up.x < 0);
    frame.place(new Vector3(-1, 0, 0));
    frame.turn(90);
    close(frame.yaw(), 90);
    frame.step(1, 1, 2 / radius);
    close(frame.up.distanceTo(new Vector3(-1, 0, 0)) * radius, 2);
    for (let i = 0; i < 8192; i++) frame.step(1, 0, Math.PI / 4096);
    close(frame.up.length(), 1, 1e-12);
    close(frame.forward.dot(frame.up), 0, 1e-12);
    close(frame.up.distanceTo(new Vector3(-1, 0, 0)) * radius, 2, 1e-5);
});

test('P4 · 渲染三角面碰撞跟随地貌插值、拼缝和 8 倍夸张，脚点不受星球坐标误差影响', () => {
    const tile = { face: 1, z: 20, x: 224427, y: 297641 };
    const normal = new Vector3(...cubeDirection(1, (tile.x + 0.431) / 2 ** 20, (tile.y + 0.594) / 2 ** 20));
    for (const exaggeration of [1, 8]) {
        const scale = exaggeration / radius;
        const old = buildPatch(tile, () => 90, scale),
            next = buildPatch(tile, () => 141, scale);
        old.update(1, 0.5, [0, 1, 1, 1]);
        next.update(1, 0.5, [0, 1, 1, 1]);
        const record = { tile, geometry: next.geometry, mesh: { position: next.origin.clone() } };
        close(visibleFloor([record], normal, radius), 141 * exaggeration, 1e-5);
        next.blendFrom(old, 0.25);
        record.mesh.position.lerpVectors(old.origin, next.origin, 0.25);
        close(visibleFloor([record], normal, radius), (90 + 0.25 * 51) * exaggeration, 1e-5);
        assert.equal(visibleFloor([record], normal.negate(), radius), -Infinity);
        normal.negate();
        old.geometry.dispose();
        next.geometry.dispose();
    }
});

test('P4 · 近景与远河谷共用标高和水面，日界线不丢失中心半像素', () => {
    const terrain = { radiusKm: 6371, width: 1088, height: 544 };
    for (const sign of [-1, 1]) {
        const up = new Vector3(-1, 0, sign * 1e-6).normalize();
        const spec = travelSpec(terrain, up, 1.7 / radius);
        const { width, rows, surround } = spec,
            n = width * rows;
        assert.ok(surround.step > spec.step);
        const wide = {
            spec: surround,
            peak: 60,
            pixels: new Uint8Array(n * 4).fill(127),
            height: () => 60,
            cpuBytes: n * 8
        };
        const surface = regionSurface(
            terrain,
            spec,
            { elevation: new Float32Array(n).fill(80), water: new Uint8Array(n).fill(255) },
            wide.height,
            null,
            wide
        );
        const [u, v] = surface.uv(...up.toArray()),
            q = surface.outerUV;
        close(u * q.x + q.z, 0.5 + (sign * 1e-6 * terrain.width) / (Math.PI * 2 * width * surround.stepX));
        close(v * q.y + q.w, 0.5);
        assert.equal(surface.map.image.height, rows * 2);
        assert.equal(surface.map.image.data[4 * n], 127);
        assert.equal(surface.height(...up.toArray()), 80);
        const far = new Vector3(-1, 0, 900 / radius).normalize();
        assert.equal(surface.height(...far.toArray()), 60);
        surface.map.dispose();
    }
});

test('P4 · 飞行与漫游切换，短按不丢失，失焦停步，90° 仰俯与时间跳转保持当地姿态', () => {
    const signal = new AbortController();
    const camera = new PerspectiveCamera(38, 1, 1e-8, 100);
    camera.position.set(3, 0, 0);
    camera.lookAt(0, 0, 0);
    const controls = { enabled: true };
    const celestial = { worldView: true, spin: new Group(), setExploring() {} };
    let altitude = 2 * radius,
        target = altitude;
    const canvas = element('canvas');
    const flight = createFlight({
        camera,
        controls,
        celestial,
        canvas,
        radius,
        signal: signal.signal,
        draw() {},
        altitude: () => altitude,
        targetHeight: () => target,
        setHeight: (h) => (target = h)
    });
    const travel = element('globe-travel');
    const mode = (name) => {
        travel.closest = () => ({ dataset: { travel: name } });
        travel.dispatchEvent(new Event('click'));
    };
    const key = (code, type = 'keydown') => window.dispatchEvent(Object.assign(new Event(type), { code }));
    function tick() {
        altitude = target;
        flight.tick(0.04, true);
        camera.position
            .copy(flight.up)
            .applyQuaternion(celestial.spin.quaternion)
            .multiplyScalar(1 + altitude / radius);
        flight.point(celestial.spin.quaternion);
    }
    mode('fly');
    tick();
    assert.equal(altitude, 450);
    assert.equal(controls.enabled, false);
    mode('walk');
    tick();
    assert.equal(altitude, 1.7);
    const start = flight.up.clone();
    key('KeyD');
    key('KeyD', 'keyup');
    tick();
    assert.ok(flight.up.distanceTo(start) > 0);
    key('KeyW');
    tick();
    const paused = flight.up.clone();
    window.dispatchEvent(new Event('blur'));
    tick();
    assert.deepEqual(flight.up, paused);
    const pitch = element('globe-pitch');
    for (const angle of [-90, 90, 0]) {
        pitch.valueAsNumber = angle;
        pitch.dispatchEvent(new Event('input'));
        for (let i = 0; i < 50; i++) tick();
        const dir = camera.getWorldDirection(new Vector3());
        close(dir.dot(flight.up), Math.sin((angle * Math.PI) / 180));
    }
    const q = camera.quaternion.clone();
    celestial.spin.rotation.y = 2;
    tick();
    assert.ok(camera.quaternion.angleTo(new Quaternion().multiplyQuaternions(celestial.spin.quaternion, q)) < 1e-6);
    key('KeyE');
    tick();
    assert.equal(flight.diagnostics().mode, 'fly');
    assert.ok(altitude > 1.7);
    key('Escape');
    assert.equal(flight.active, false);
    assert.equal(controls.enabled, true);
    assert.equal(camera.fov, 38);
    signal.abort();
});
