'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const esbuild = require('esbuild');
const source = esbuild.buildSync({
    entryPoints: [require.resolve('../src/globe/globe-mercator.js')],
    platform: 'node',
    bundle: true,
    write: false,
    format: 'cjs'
});
const mod = {};
new Function('module', source.outputFiles[0].text)(mod);
const { createMercator } = mod.exports;
const rad = Math.PI / 180;
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-11, a + ' ≠ ' + b);
function setup() {
    const box = { left: 40, top: 90, width: 1600, height: 900 };
    const canvas = Object.assign(new EventTarget(), {
        style: { cursor: 'crosshair' },
        getBoundingClientRect: () => box
    });
    const frames = [];
    const renderer = { domElement: canvas, render: (scene, camera) => frames.push({ scene, camera }) };
    let requested = 0;
    const map = createMercator({
        renderer,
        draw() {
            requested++;
        }
    });
    function send(type, details = {}) {
        return canvas.dispatchEvent(
            Object.assign(new Event(type, { cancelable: true }), { pointerId: 3, button: 0, ...details })
        );
    }
    return { map, canvas, box, frames, send, draws: () => requested };
}

test('墨卡托 · 米级地面和高纬太空视野往返保持地理中心与当地尺度', () => {
    const { map } = setup();
    for (const lon of [-180, -105.2716474932, 179.999999982])
        for (const lat of [-85, -29.6868, 0, 75.345, 85])
            for (const span of [1.7 / 6371000, 300 / 5200000, 0.4, 2.5]) {
                map.enter({ lon, lat, span });
                const result = map.view();
                near(result.lat, lat);
                near(result.lon, lon);
                near(result.span / span, 1);
                map.leave();
            }
    map.enter({ lon: 541, lat: 90, span: 0.5 });
    near(map.view().lon, -179);
    near(map.view().lat, 85.0511287798066);
    map.dispose();
});

test('墨卡托 · 日期线循环、等像素拖动、滚轮与双击以指针为锚点', () => {
    const { map, send, box } = setup();
    const p = { clientX: 1033, clientY: 354 };
    function point() {
        const { lon, lat, span } = map.view();
        const unit = span / Math.cos(lat * rad) / box.height;
        return [
            lon * rad + (p.clientX - box.left - box.width / 2) * unit,
            Math.asinh(Math.tan(lat * rad)) + (box.top + box.height / 2 - p.clientY) * unit
        ];
    }
    map.enter({ lon: 172, lat: 54, span: 0.3 });
    const [x, y] = point();
    for (const [type, opts] of [
        ['wheel', { deltaY: -180, deltaMode: 0 }],
        ['dblclick', {}],
        ['dblclick', { shiftKey: true }],
        ['wheel', { deltaY: 3, deltaMode: 1 }]
    ]) {
        assert.equal(send(type, { ...p, ...opts }), false);
        near(point()[0], x);
        near(point()[1], y);
    }
    for (const span of [0.6, 1e-6]) {
        map.enter({ lon: 179.99999999, lat: 32, span });
        send('pointerdown', p);
        send('pointermove', { clientX: p.clientX - 70, clientY: p.clientY + 20 });
        send('pointerup', { clientX: p.clientX - 150, clientY: p.clientY + 61 });
        const step = span / Math.cos(32 * rad) / box.height;
        near(map.view().lon, 179.99999999 - 360 + (150 * step) / rad);
        near(Math.asinh(Math.tan(map.view().lat * rad)), Math.asinh(Math.tan(32 * rad)) + 61 * step);
    }
    map.dispose();
});

test('墨卡托 · 同画布按需绘制，仅接管激活时输入，释放时保留共享自然与专题纹理', () => {
    const { map, canvas, box, send, frames, draws } = setup();
    let otherInput = 0;
    canvas.addEventListener('wheel', () => otherInput++);
    const wheel = () => send('wheel', { deltaY: 10, clientX: 540, clientY: 420 });
    const natural = { dispose: () => assert.fail('自然纹理仍由球体持有') };
    const topic = { dispose: () => assert.fail('专题纹理仍由球体持有') };
    wheel();
    map.render(natural);
    assert.equal(frames.length, 0);
    map.enter({ lon: 21, lat: 15, span: 0.2 });
    assert.equal(map.active, true);
    wheel();
    assert.equal(otherInput, 1);
    map.zoom('fit');
    near(map.view().span, 2 * Math.PI);
    map.zoom('in');
    near(map.view().span, Math.PI);
    map.zoom('out');
    map.render(natural);
    const { scene, camera } = frames[0];
    assert.ok(camera.isOrthographicCamera);
    const { material, geometry } = scene.children[0];
    const u = material.uniforms;
    assert.equal(u.atlas.value, natural);
    near(u.extent.value.x, (2 * Math.PI * box.width) / box.height);
    box.width = 450;
    map.zoom('fit');
    map.render(topic);
    assert.equal(frames[1].scene, scene);
    assert.equal(u.atlas.value, topic);
    near(u.extent.value.x, 2 * Math.PI);
    let releases = 0;
    for (const resource of [geometry, material]) resource.addEventListener('dispose', () => releases++);
    map.leave();
    assert.equal(canvas.style.cursor, 'crosshair');
    assert.equal(u.atlas.value, null);
    assert.ok(draws() > 1);
    wheel();
    assert.equal(otherInput, 2);
    map.dispose();
    map.dispose();
    assert.equal(releases, 2);
    map.enter();
    assert.equal(map.active, false);
});

test('墨卡托 · 跨日界线拖动时，旧城图保持亚米级偏移，画面不跳格', () => {
    const { map, frames } = setup();
    const lat = 70;
    const radius = 5200000;
    const c = Math.cos(lat * rad);
    const lon = 180 - 0.07 / (radius * c * rad);
    const bounds = { x: 0.5 + lon / 360, y: 0.5 + lat / 180, z: 120000, w: 120000 };
    map.enter({ lon: -180 + 0.08 / (radius * c * rad), lat: lat - 0.03 / (radius * rad), span: 1.7 / radius });
    map.render({}, { detail: {}, bounds });
    const { chartAnchor, extent } = frames[0].scene.children[0].material.uniforms;
    const [du, dv, cos, sin] = chartAnchor.value.toArray().map(Math.fround);
    assert.ok(Math.abs(du * Math.PI * 2 * c * radius - 0.15) < 1e-6);
    assert.ok(Math.abs(dv * Math.PI * radius + 0.03) < 1e-6);
    for (const y of [-0.5, 0, 0.5]) {
        const t = Math.fround(y * extent.value.y);
        const dLat = t * cos * (1 - 0.5 * sin * t + ((2 * sin * sin - 1) * t * t) / 6);
        assert.ok(Math.abs((dv * Math.PI + dLat) * radius - (1.7 * y - 0.03)) < 1e-6);
    }
    map.dispose();
});
