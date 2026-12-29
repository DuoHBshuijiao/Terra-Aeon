'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const esbuild = require('esbuild');
const source = esbuild.buildSync({
    entryPoints: [require.resolve('../src/globe/globe-cartography.js')],
    platform: 'node',
    bundle: true,
    write: false,
    format: 'cjs'
});
const mod = {};
new Function('module', source.outputFiles[0].text)(mod);
const { planMapView, createCartography, createChartFrame } = mod.exports;
const grid = {
    W: 1088,
    H: 544,
    fitScale: () => 1.5,
    maxScale: () => 72,
    tex: { width: 1920 },
    texKey: 'a',
    texDataKey: 'a'
};

test('专题视野 · 跨日界线使用同一个连续网格窗口，球面和墨卡托保留当地比例尺', () => {
    for (const flat of [true, false]) {
        const view = { lon: 179, lat: 40, span: 0.17 };
        const { overview, detail: p } = planMapView(grid, view, 1920, 1080, flat);
        assert.equal(overview.ow, 1920);
        assert.ok(p.cx + p.spanW / 2 > grid.W);
        assert.ok(Math.abs((p.cx / grid.W) * 360 - 180 - view.lon) < 1e-9);
        assert.ok(Math.abs(p.logicalH / p.spanH - (Math.PI * 1080) / (view.span * grid.H)) < 1e-8);
        const h = (0.5 * view.span) / Math.cos((view.lat * Math.PI) / 180);
        const y = Math.asinh(Math.tan((view.lat * Math.PI) / 180));
        for (const sign of [-1, 1]) {
            const bound = flat
                ? Math.atan(Math.sinh(y + sign * h))
                : (view.lat * Math.PI) / 180 + (sign * view.span) / 2;
            assert.ok(Math.abs(grid.H * (0.5 - bound / Math.PI) - p.cy) < p.spanH / 2);
        }
    }
});
test('专题视野 · 极区、深度缩放和超宽屏受制图精度与纹理预算限制', () => {
    for (const flat of [true, false])
        for (const lat of [-85, 0, 85, 90])
            for (const span of [1e-10, 0.1, 1, 5]) {
                const { detail } = planMapView(grid, { lon: -179, lat, span }, 5120, 1440, flat, 2048);
                if (!detail) continue;
                assert.ok(detail.ow <= 2048 && detail.oh <= 2048 && detail.ow > 0 && detail.oh > 0);
                assert.ok(detail.spanW <= grid.W && detail.spanW > 0 && detail.spanH > 0);
                assert.ok(detail.logicalW / detail.spanW <= grid.maxScale() + 1e-6);
            }
});
test('专题制图 · 丢弃过期世界，复用稳定视野，图层和季节变更后重新合成并释放画布', async () => {
    let pending,
        calls = 0;
    const map = {
        ...grid,
        d: {},
        backdrop: () => grid.tex,
        rasterKeyFor: () => grid.texKey,
        exportTileZoom: () => 1,
        async renderViewportExport(opts) {
            calls++;
            if (calls === 1)
                await new Promise((resolve) => {
                    pending = resolve;
                });
            assert.equal(opts.planetView, true);
            return { canvas: { width: opts.ow, height: opts.oh }, stats: { z: opts.previewOnly ? 0 : 1 } };
        }
    };
    const app = {
        data: {},
        topic: () => 'compo',
        topicName: () => '综合地图',
        map,
        aux: { roads: true },
        sx: {},
        season: 0
    };
    const chart = createCartography({ app, draw() {}, report() {}, anisotropy: 4 });
    const update = () => chart.update('compo', { lat: 40, lon: 32, span: 0.17 }, 1920, 1080, true);
    const until = async (check) => {
        for (let i = 0; i < 300; i++) {
            if (check()) return;
            await new Promise((r) => setTimeout(r, 10));
        }
        assert.fail('专题制图超时');
    };
    try {
        update();
        await until(() => pending);
        app.data = {};
        update();
        pending();
        await until(() => chart.diagnostics().ready);
        assert.equal(calls, 4);
        assert.equal(chart.diagnostics().stats.z, 1);
        const old = chart.detail.image;
        update();
        assert.equal(chart.detail.image, old);
        app.aux.roads = false;
        assert.equal(chart.changed(), true);
        update();
        assert.equal(old.width, 0);
        app.season = 3;
        assert.equal(chart.changed(), true);
    } finally {
        chart.dispose();
    }
    assert.equal(chart.overview, null);
    assert.equal(chart.detail, null);
});

test('专题视野 · 已测港城街区在日期线两侧共用米制原点，城外回退常规制图', () => {
    const town = { id: 0, frame: { originX: 1087.99, originY: 272, half: 3000, metresX: 30000, metresY: 30000 } };
    const view = { lon: -179.999, lat: 0, span: 0.0001 };
    const local = planMapView(grid, view, 1920, 1080, true, 3072, town).detail;
    assert.equal(local.town, 0);
    assert.ok(Math.abs(local.townX - 390.6666667) < 0.01);
    const away = { ...view, lon: 0 };
    assert.deepEqual(planMapView(grid, away, 1920, 1080, true, 3072, town), planMapView(grid, away, 1920, 1080, true));
});

test('城市专题 · 远离赤道时按街区实地宽高分配纹理，两种投影保留竖向细节', () => {
    for (const lat of [0, 45, 80, -84]) {
        const view = { lon: 135, lat, span: 0.0001 };
        const frame = {
            originX: grid.W * (0.5 + view.lon / 360),
            originY: grid.H * (0.5 - lat / 180),
            metresX: 30000 * Math.cos((lat * Math.PI) / 180),
            metresY: 30000,
            half: 3000
        };
        for (const flat of [false, true]) {
            const { detail } = planMapView(grid, view, 1920, 1080, flat, 3072, { frame, id: 15 });
            assert.equal(detail.town, 15);
            assert.ok(detail.oh >= 1080 && detail.ow >= 1920 && detail.ow * detail.oh <= 4200000);
            const sx = detail.ow / (detail.spanW * frame.metresX);
            const sy = detail.oh / (detail.spanH * frame.metresY);
            assert.ok(Math.abs(sx / sy - 1) < 0.001);
        }
    }
});

test('城市专题 · 旋转后的球面在经度换向处保留相机和街角的厘米级相对位置', async () => {
    const { Group, PerspectiveCamera, Vector3, Vector4 } = await import('three');
    const frame = createChartFrame();
    const spin = new Group();
    spin.rotation.set(0.21, 0.92, 0.64);
    spin.updateMatrixWorld();
    const camera = new PerspectiveCamera();
    const radius = 5200000;
    const lon = Math.PI - 1e-9;
    for (const lat of [0, 0.711, -1.4]) {
        const radial = (a, b) =>
            new Vector3(Math.cos(a) * Math.cos(b), Math.sin(a), -Math.cos(a) * Math.sin(b)).applyMatrix4(
                spin.matrixWorld
            );
        const center = radial(lat, lon);
        camera.position.copy(center).multiplyScalar(1 + 125 / radius);
        camera.lookAt(center);
        camera.updateMatrixWorld();
        frame.update(new Vector4(0.5 + lon / (2 * Math.PI), 0.5 + lat / Math.PI, 1000, 1000), spin, camera);
        const matrix = frame.uniforms.chartFromEye.value.clone();
        matrix.elements = matrix.elements.map(Math.fround);
        const { x: c, y: s } = frame.uniforms.chartLatitude.value;
        for (const [east, north] of [
            [0.02, -0.09],
            [1500, 670]
        ]) {
            const point = radial(lat + north / radius, lon + east / (radius * c)).applyMatrix4(
                camera.matrixWorldInverse
            );
            point.set(...point.toArray().map(Math.fround)).applyMatrix4(matrix);
            const along = c * point.z - s * point.y;
            const bend = (point.x * point.x) / (Math.hypot(along, point.x) + along);
            assert.ok(Math.abs(Math.atan2(point.x, along) * c * radius - east) < 0.001);
            assert.ok(Math.abs(Math.atan2(point.y - s * bend, point.z + c * bend) * radius - north) < 0.001);
        }
    }
});

test('城市专题 · 平面城市绘制器不可用时按制图比例尺回退，避免将高纬街图窗口误投到底图', async () => {
    const view = { lon: 0, lat: 75, span: 0.0001 };
    const city = {
        id: 42,
        frame: {
            originX: grid.W / 2,
            originY: grid.H * (0.5 - view.lat / 180),
            half: 3000,
            metresX: 30000 * Math.cos((view.lat * Math.PI) / 180),
            metresY: 30000
        }
    };
    const requests = [];
    const map = {
        ...grid,
        d: {},
        surfaceEnabled: true,
        rasterKeyFor: () => grid.texKey,
        async renderViewportExport(opts) {
            requests.push(opts);
            return { canvas: { width: opts.ow, height: opts.oh } };
        }
    };
    const app = { map, data: {}, topic: () => 'terrain', topicName: () => '地形' };
    const chart = createCartography({
        app,
        settlements: { city, streetMap: () => null },
        draw() {},
        report() {},
        anisotropy: 4
    });
    try {
        chart.update('terrain', view, 1920, 1080, true);
        for (let i = 0; i < 300 && !chart.diagnostics().ready; i++) await new Promise((r) => setTimeout(r, 10));
        assert.equal(chart.diagnostics().ready, true);
        assert.equal(requests.length, 2);
        assert.equal(requests[1].town, undefined);
        const expected = planMapView(map, view, 1920, 1080, true).detail;
        assert.equal(requests[1].spanW, expected.spanW);
        assert.equal(requests[1].spanH, expected.spanH);
        assert.equal(chart.bounds.z, grid.W / expected.spanW);
    } finally {
        chart.dispose();
    }
});
