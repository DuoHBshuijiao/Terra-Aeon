'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const esbuild = require('esbuild');

const source = esbuild.buildSync({
    stdin: {
        contents: `export * from '../src/globe/globe-terrain.js';
            export * from '../src/globe/globe-solar-overlay.js';
            export { Mesh, Group, PerspectiveCamera, Raycaster, Vector2, Vector3 } from 'three';`,
        resolveDir: __dirname
    },
    bundle: true,
    platform: 'node',
    define: { 'import.meta.url': '"file:///globe-bundle.js?build=test"' },
    format: 'cjs',
    write: false
});
const nodes = new Map();
function element(id) {
    if (!nodes.has(id)) nodes.set(id, new EventTarget());
    return nodes.get(id);
}
const clock = {
    time: 0,
    now() {
        return clock.time;
    }
};
const mod = {};
new Function('module', 'document', 'performance', source.outputFiles[0].text)(mod, { getElementById: element }, clock);
const { createTerrain, approach, createSolarOverlay, Mesh, Group, PerspectiveCamera, Raycaster, Vector2 } = mod.exports;

test('地表缩放以离地高度计，双向连续且精确停在目标高度', () => {
    for (const [start, end] of [
        [2, 15000000],
        [15000000, 2]
    ]) {
        let h = start;
        for (let i = 0; i < 120; i++) {
            const next = approach(h, end, 16);
            assert.ok(Math.abs(Math.log(next / h)) < Math.log(2));
            assert.ok(Math.abs(next - end) <= Math.abs(h - end));
            h = next;
        }
        assert.equal(h, end);
    }
});

test('高山近景沿用 P0 地点与太阳投影，切换恒星系和卸载时归还 P-1 资源', (t) => {
    const camera = new PerspectiveCamera(38, 1.25, 0.01, 100);
    const spin = new Group();
    const planet = new Mesh();
    planet.name = 'main-world';
    spin.add(planet);
    const overlay = createSolarOverlay(spin);
    overlay.update({ localSun: [0, 0, 1], declination: 0 }, { lon: -90, lat: 0 }, true, true);
    const celestial = {
        spin,
        overlay,
        worldView: true,
        pauseFree() {},
        terrainUniforms: { atlasNaturalSurface: { value: 0 } }
    };
    const canvas = element('canvas');
    canvas.height = 600;
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 750, height: 600 });
    const renderer = { domElement: canvas, getPixelRatio: () => 1, getDrawingBufferSize: (v) => v.set(750, 600) };
    const controls = { minDistance: 1.08, maxDistance: 6 };
    const radius = 6371000;
    const terrain = {
        width: 32,
        height: 16,
        seed: 70,
        radiusKm: radius / 1000,
        colors: new Uint8Array(32 * 16 * 4).fill(255),
        elevation: new Int16Array(32 * 16).fill(6000)
    };
    const manager = createTerrain({
        terrain,
        renderer,
        camera,
        controls,
        planet,
        celestial,
        graticule: new Group(),
        draw() {}
    });
    t.after(() => {
        manager.dispose();
        overlay.dispose();
    });
    const render = () => {
        clock.time += 30;
        manager.prepare();
        spin.updateMatrixWorld(true);
    };
    camera.position.set(0, 0, 1 + 6005 / radius);
    render();
    assert.ok(Math.abs(manager.diagnostics().metres - 5) < 1e-6);
    assert.equal(manager.diagnostics().level, 20);
    assert.equal(planet.visible, false);
    const group = spin.getObjectByName('cube-terrain');
    const uniforms = group.children[0].material.uniforms;
    assert.ok(uniforms.sitePixel.value.distanceTo(new Vector2(375, 300)) < 0.001);
    assert.ok(uniforms.sunPixel.value.distanceTo(new Vector2(375, 300)) < 0.001);
    const ray = new Raycaster();
    ray.setFromCamera(new Vector2(0, 0), camera);
    const p = manager.pick(ray);
    assert.ok(Math.abs(p.lon + 90) < 1e-6 && Math.abs(p.lat) < 1e-6);
    assert.ok(Math.abs((manager.grabRadius({ clientX: 375, clientY: 300 }) - 1) * radius - 6000) < 0.01);
    const wheel = Object.assign(new Event('wheel', { cancelable: true }), { deltaMode: 0, deltaY: -1000 });
    canvas.dispatchEvent(wheel);
    assert.ok(wheel.defaultPrevented);
    for (let i = 0; i < 20; i++) render();
    assert.equal(manager.diagnostics().metres, 2);
    const ex = element('globe-exaggeration');
    ex.value = '4';
    ex.dispatchEvent(new Event('change'));
    render();
    assert.ok(Math.abs((camera.position.length() - 1) * radius - 24002) < 0.01);
    assert.ok(manager.diagnostics().cpuBytes > 0);
    celestial.worldView = false;
    render();
    assert.equal(manager.diagnostics().cpuBytes, 0);
    assert.equal(group.children.length, 0);
    assert.equal(planet.visible, true);
    assert.equal(controls.minDistance, 1.08);
    assert.equal(camera.near, 0.01);
});
