'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const esbuild = require('esbuild');
const output = esbuild.buildSync({
    entryPoints: [require.resolve('../src/globe/globe-region.js')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node'
});
const mod = {};
new Function('module', output.outputFiles[0].text)(mod);
const { regionSpec, travelSpec, regionSurface, createRegions, footprintUV } = mod.exports;
const terrain = { width: 1088, height: 544, radiusKm: 5200 };
const km = (Math.PI * terrain.radiusKm) / terrain.height;
// Replies and cooperative grid builders complete in separate microtasks.
// Drain them without moving either of the mocked clocks.
const flushReply = () => new Promise((resolve) => setImmediate(resolve));
function normal(gx, gy) {
    const lon = 2 * Math.PI * (gx / terrain.width - 0.5);
    const lat = Math.PI * (0.5 - gy / terrain.height);
    return { x: Math.cos(lat) * Math.cos(lon), y: Math.sin(lat), z: -Math.cos(lat) * Math.sin(lon) };
}
const vec = (gx, gy) => Object.values(normal(gx, gy));
const view = (x, y, m) => regionSpec(terrain, normal(x, y), m / (terrain.radiusKm * 1000));
function result(spec, value) {
    const n = spec.width * spec.rows;
    const elevation = new Float32Array(n);
    const water = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
        const x = (spec.x0 + (i % spec.width) * spec.stepX) % terrain.width;
        const y = spec.y0 + Math.floor(i / spec.width) * spec.step;
        elevation[i] = value ?? x + 2 * y;
        water[i] = x === 0 ? 254 : 0;
    }
    return { worldGen: 3, elevation, water, km: km * spec.step };
}
test('区域格网 · 日界线两侧、高低两级、平移前后命中相同物理样点及水道', () => {
    assert.equal(view(10, 20, 750000), null);
    const a = view(0, 272, 8000),
        b = view(32 * a.stepX, 272, 8000),
        c = view(1088, 272, 4000);
    assert.deepEqual(view(1088, 272, 8000), a);
    assert.notEqual(a.key, b.key);
    assert.equal(c.step, a.step / 2);
    for (const spec of [a, b, c]) {
        const surface = regionSurface(terrain, spec, result(spec), () => 0);
        const p = vec(0, 272 + 5 * a.step);
        assert.ok(Math.abs(surface.height(...p) - (544 + 10 * a.step)) < 1e-7);
        assert.deepEqual(surface.uv(...vec(0, 272)), surface.uv(...vec(1088, 272)));
        const [u, v] = surface.uv(...p);
        const k = Math.floor(v * spec.rows) * spec.width + Math.floor(u * spec.width);
        assert.deepEqual([...surface.map.image.data.slice(4 * k, 4 * k + 4)], [0, 254, 255, 255]);
        assert.equal(surface.riverSamples, spec.rows);
        assert.equal(surface.cpuBytes, 8 * spec.width * spec.rows);
        assert.equal(surface.gpuBytes, 4 * spec.width * spec.rows);
        surface.map.dispose();
    }
});
test('区域格网 · 贴地视角的拼接坡面不会把数百米高差压在几米内', () => {
    const spec = view(544, 272, 5);
    const surface = regionSurface(terrain, spec, result(spec, 2700), () => 2100);
    function sample(m) {
        return surface.height(...vec(544 + m / (km * 1000), 272));
    }
    assert.equal(sample(0), 2700);
    for (let m = 1; m <= 3000; m++) assert.ok(Math.abs(sample(m) - sample(m - 1)) < 0.4);
    assert.equal(sample(3000), 2100);
    const invalid = result(spec, 120);
    invalid.elevation[3] = NaN;
    assert.throws(() => regionSurface(terrain, spec, invalid, () => 0), /高程/);
    assert.throws(() => regionSurface(terrain, spec, { ...invalid, water: new Uint8Array(0) }, () => 0), /格网/);
});

test('P2 地形重建 · 保留格心与平水位，山脊两侧坡度连续，河床不下冲', () => {
    const spec = view(544, 272, 1150);
    const grid = result(spec);
    const profile = [200, 150, 50, 50, 150, 175, 200, 175, 100];
    const p = (u, v) => vec(spec.x0 + spec.stepX * u, spec.y0 + spec.step * v);
    for (const axis of ['x', 'y']) {
        for (let i = 0; i < grid.elevation.length; i++) {
            const x = i % spec.width;
            const y = Math.floor(i / spec.width);
            const h = profile[(axis === 'x' ? x : y) - 70] ?? 120;
            grid.elevation[i] = h;
            grid.water[i] = h === 50 ? 255 : 0;
        }
        const s = regionSurface(terrain, spec, grid, () => 120);
        const sample = (t) => s.height(...(axis === 'x' ? p(70 + t, 75.2) : p(75.2, 70 + t)));
        for (let j = 0; j < profile.length - 1; j++) {
            const a = profile[j];
            const b = profile[j + 1];
            assert.ok(Math.abs(sample(j) - a) < 1e-6);
            for (let u = 1; u < 40; u++) {
                const z = sample(j + u / 40);
                assert.ok(z >= Math.min(a, b) && z <= Math.max(a, b));
            }
            if (j) {
                const epsilon = 0.0001;
                const left = (a - sample(j - epsilon)) / epsilon;
                const right = (sample(j + epsilon) - a) / epsilon;
                assert.ok(Math.abs(left - right) < 0.08);
            }
        }
        assert.equal(sample(6), 200);
        assert.equal(sample(2.5), 50);
        s.map.dispose();
    }
});

test('P2 拼接 · 单侧山峰不能把另一侧的支沟沿网格外推出去', () => {
    const spec = view(544, 272, 36);
    const grid = result(spec, 600);
    const j = (spec.rows - 1) / 2;
    grid.elevation[j * spec.width] = 1650;
    const right = 544 + ((spec.width - 1) / 2) * spec.stepX;
    const sample = (metres) => vec(right + metres / (km * 1000), 272);
    const base = (x, y, z) => {
        const gridX = (0.5 + Math.atan2(-z, x) / (2 * Math.PI)) * terrain.width;
        return 600 + 25 * Math.sin((gridX - right) * km * 1000 * 0.01);
    };
    const s = regionSurface(terrain, spec, grid, base);
    // The ridge needs a long gradual apron on the left, but the right
    // edge already coincides with its parent. Preserve the parent's relief.
    for (const dx of [1, 35, 170, 410, 850]) {
        const p = sample(dx);
        assert.ok(Math.abs(s.height(...p) - base(...p)) < 1e-6);
    }
    s.map.dispose();
});
test('区域格网 · 两极固定为唯一高程，每个观察方向都落入有效的采样范围', () => {
    for (const y of [0, 544])
        for (const x of [0, 148, 544, 900]) {
            const spec = view(x, y, 8000);
            assert.ok(spec.y0 >= 0 && spec.y0 + spec.step * (spec.rows - 1) <= terrain.height);
            assert.ok(spec.stepX * (spec.width - 1) <= 96);
            const surface = regionSurface(terrain, spec, result(spec, 420), () => 125);
            assert.equal(surface.height(...vec(0, y)), 420);
            assert.equal(surface.height(...vec(540, y)), 420);
        }
});
test('区域调度 · 丢弃旧请求，整批发布、缓存重访，不跨世界复用', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let time = 0;
    t.mock.method(performance, 'now', () => time);
    const calls = [],
        cancelled = [],
        cache = new Map();
    const app = {
        _worldGen: 3,
        call(type, payload) {
            if (type === 'cancelGlobeGrid') {
                cancelled.push(payload.requestId);
                return Promise.resolve();
            }
            assert.equal(type, 'globeGrid');
            const { promise, resolve } = Promise.withResolvers();
            calls.push(() => resolve(result(payload, 150)));
            promise.requestId = calls.length;
            return promise;
        }
    };
    const regions = createRegions(terrain, { baseHeight: () => 50, height: () => 999 }, cache, () => {}, app);
    const a = normal(120, 256),
        b = normal(220, 256);
    function update(dir, moving = false, ms = 120) {
        time += ms;
        regions.update(dir, 8 / terrain.radiusKm, moving);
        t.mock.timers.tick(ms);
    }
    update(a, true);
    assert.equal(calls.length, 0);
    update(a);
    update(b);
    assert.deepEqual(cancelled, [1]);
    calls[0]();
    await flushReply();
    assert.equal(cache.size, 0);
    calls[1]();
    await flushReply();
    assert.equal(cache.size, 1);
    assert.equal(regions.height(...Object.values(b)), 50);
    update(b, false, 170);
    assert.equal(regions.height(...Object.values(b)), 100);
    update(b, false, 170);
    assert.equal(regions.height(...Object.values(b)), 150);
    regions.suspend();
    update(b);
    assert.equal(calls.length, 2);
    update(b, false, 340);
    update(a);
    app._worldGen++;
    calls[2]();
    await flushReply();
    update(b);
    update(b, false, 340);
    assert.equal(cache.size, 1);
    assert.equal(regions.current.key, 'global');
    assert.equal(regions.diagnostics().loading, false);
});

test('V18 首次山谷定位等待同源网格和过渡完成，剖面不能抢占区域请求', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let time = 0;
    t.mock.method(performance, 'now', () => time);
    const jobs = [];
    const app = {
        _worldGen: 3,
        call(type, payload) {
            if (type === 'exportHeight') {
                const n = payload.req.w * payload.req.h;
                return Promise.resolve({ data: { height: new Float32Array(n).fill(120), lake: new Uint8Array(n) } });
            }
            assert.equal(type, 'globeGrid');
            const { promise, resolve } = Promise.withResolvers();
            jobs.push(() => resolve(result(payload, 120)));
            return promise;
        }
    };
    const cache = new Map();
    cache.budget = () => ({ pressure: 'normal' });
    const regions = createRegions(terrain, { baseHeight: () => 966 }, cache, () => {}, app, true);
    const eye = normal(544, 272);
    const frame = async (ms) => {
        time += ms;
        regions.update(eye, 8 / terrain.radiusKm, false);
        t.mock.timers.tick(ms);
        await flushReply();
    };
    await frame(16);
    assert.equal(regions.landingProgress, 0);
    let ready = false;
    const compare = regions.compare(0, 0, 32, undefined, () => ready);
    for (let i = 0; i < 3; i++) {
        assert.equal(jobs.length, i + 1);
        jobs[i]();
        await flushReply();
    }
    assert.ok(regions.staged);
    await frame(32);
    assert.equal(regions.current.key, 'global');
    regions.finishStage();
    await frame(32);
    await frame(500);
    assert.ok(regions.landingProgress > 0 && regions.landingProgress < 0.02);
    let last = 966;
    for (let i = 0; i < 30; i++) {
        await frame(40);
        const h = regions.height(1, 0, 0);
        assert.ok(h <= last && last - h < 60);
        last = h;
    }
    assert.equal(last, 120);
    assert.equal(regions.landingProgress, 1);
    assert.equal(jobs.length, 3);
    ready = true;
    await frame(32);
    assert.equal(jobs.length, 4);
    jobs[3]();
    assert.equal((await compare).metrics.sameLevel, true);
    const abort = new AbortController();
    const next = assert.rejects(
        regions.compare(0, 0, 32, abort.signal, () => false),
        { name: 'AbortError' }
    );
    abort.abort();
    await frame(32);
    await next;
    assert.equal(jobs.length, 4);
});

// Keep the host replies under test control so a cancelled solve may still
// arrive while a different vista or valley is in flight.
function travelHost(t, stage = false, policy = { pressure: 'low' }) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let time = 0;
    t.mock.method(performance, 'now', () => time);
    const jobs = [],
        cancelled = [],
        entries = new Map();
    const cache = {
        budget: () => policy,
        get: (key) => entries.get(key)?.surface,
        set(key, surface, cpuBytes, gpuBytes, dispose) {
            entries.set(key, { surface, cpuBytes, gpuBytes });
            t.after(() => dispose(surface));
        }
    };
    const app = {
        _worldGen: 3,
        call(type, payload) {
            if (type === 'cancelGlobeGrid') {
                cancelled.push(payload.requestId);
                return Promise.resolve();
            }
            assert.equal(type, 'globeGrid');
            const { promise, resolve } = Promise.withResolvers();
            jobs.push({ payload, resolve });
            promise.requestId = jobs.length;
            return promise;
        }
    };
    const regions = createRegions(terrain, { baseHeight: () => 1010 }, cache, () => {}, app, stage);
    function visit(x, metres = 48) {
        const up = normal(x, 272);
        const clearance = metres / (terrain.radiusKm * 1000);
        time += 400;
        regions.update(up, clearance, false, true);
        t.mock.timers.tick(12);
        return travelSpec(terrain, up, clearance, policy.pressure === 'normal');
    }
    async function reply(id, spec, offset = 0) {
        const { payload, resolve } = jobs[id - 1];
        const { x0, y0, step, stepX, width, rows } = spec;
        assert.deepEqual(payload, { worldGen: 3, x0, y0, step, stepX, width, rows });
        const grid = result(payload);
        for (let i = 0; i < grid.elevation.length; i++) grid.elevation[i] += offset;
        grid.channels = new Uint8Array(width * rows * 4);
        resolve(grid);
        await flushReply();
    }
    return { regions, jobs, cancelled, entries, visit, reply };
}

test('V18 湖岸 · 城镇与远岸水面图幅分辨率不同，日界线两侧共用湖面与河道', () => {
    const wide = view(0, 272, 21000);
    const ridge = view(0, 272, 3600);
    const town = { ...view(0, 272, 650), rows: 321, width: 321 };
    function band(spec, wet) {
        const grid = result(spec, 41);
        grid.water.fill(wet);
        const page = regionSurface(terrain, spec, grid, () => 41);
        return { spec, pixels: page.map.image.data };
    }
    const shore = band(wide, 255);
    const river = band(ridge, 150);
    const near = regionSurface(terrain, town, result(town, 41), () => 41, null, null, null, river, shore);
    const { data, width, height } = near.map.image;
    assert.deepEqual(near.waterSizes.toArray(), [321, 321, 193, 161]);
    assert.equal(height, town.rows + ridge.rows + wide.rows);
    for (const [page, first] of [
        [river, town.rows],
        [shore, town.rows + ridge.rows]
    ]) {
        const stride = 4 * page.spec.width;
        const q = footprintUV(town, page.spec, terrain.width);
        for (let y = 0; y < page.spec.rows; y++) {
            const i = (first + y) * width * 4;
            assert.deepEqual(data.subarray(i, i + stride), page.pixels.subarray(y * stride, (y + 1) * stride));
            assert.equal(data[i + stride], 0);
        }
        for (const [gx, gy] of [
            [0.001, 272],
            [terrain.width - 0.001, 272],
            [0.02, 272.03],
            [0, 271.95]
        ]) {
            const [u, v] = near.uv(...vec(gx, gy));
            const x = Math.floor((u * q.x + q.z) * page.spec.width);
            const y = Math.floor((v * q.y + q.w) * page.spec.rows);
            // Derive expected texels directly from geography. A transform
            // ignoring the town/landscape size ratio loses ~1 km at E1.
            const dx = gx - page.spec.x0;
            const across = dx - terrain.width * Math.round(dx / terrain.width);
            assert.equal(x, Math.round(across / page.spec.stepX));
            assert.equal(y, Math.round((gy - page.spec.y0) / page.spec.step));
            const k = 4 * ((first + y) * width + x);
            assert.equal(data[k], page === shore ? 255 : 0);
            assert.equal(data[k + 1], page === river ? 150 : 0);
            assert.equal(data[k + 3], 255);
        }
    }
});

test('低空地形 · 河谷外延续共享远山高程和水面掩码，按实际纹理页计费', async (t) => {
    const { regions, jobs, entries, visit, reply } = travelHost(t);
    const inner = visit(544);
    const { surround, vista, width, rows } = inner;
    assert.ok(vista.step > surround.step && surround.step > inner.step);
    // Give each bandwidth a different height offset so a premature fallback
    // to the global grid or a clamped valley edge fails the sampling check.
    await reply(1, vista, 175);
    await reply(2, surround, 40);
    assert.equal(regions.current.key, 'global');
    assert.equal(entries.size, 0);
    await reply(3, inner);
    visit(544);
    const sample = (dx) => regions.height(...vec(544 + dx, 272));
    assert.equal(sample(0), 1088);
    assert.equal(sample(1 / 32), 1088 + 1 / 32 + 40);
    assert.equal(sample(0.25), 1088.25 + 175);
    assert.equal(sample(2), 1010);
    const { surface, cpuBytes, gpuBytes } = entries.get(inner.key);
    const n = width * rows;
    assert.equal(regions.diagnostics().vista, vista.key);
    assert.equal(surface.peak, surface.vista.peak);
    assert.ok(surface.peak > sample(0.25));
    assert.equal(surface.vista.pixels.byteLength, 4 * n);
    assert.equal(surface.vista.cpuBytes, 8 * n);
    assert.equal(surface.map.image.height, 3 * rows);
    assert.deepEqual(surface.map.image.data.subarray(8 * n), surface.vista.pixels);
    assert.equal(gpuBytes, 12 * n + surface.channels.image.data.byteLength);
    assert.equal(cpuBytes, gpuBytes + 4 * n + surface.surround.cpuBytes + surface.vista.cpuBytes);

    // Above the valley threshold the inner grid falls directly into the
    // retained vista, with no gap in the water atlas.
    const high = visit(544, 1150);
    assert.ok(!high.surround && high.vista);
    await reply(4, high);
    visit(544, 1150);
    assert.equal(jobs.length, 4);
    assert.equal(regions.current.vista, surface.vista);
    assert.equal(regions.current.map.image.height, 2 * rows);
    assert.deepEqual(regions.current.map.image.data.subarray(4 * n), surface.vista.pixels);
    assert.equal(sample(0.25), 1088.25 + 175);
    assert.equal(regions.current.cpuBytes, regions.current.gpuBytes + 4 * n + surface.vista.cpuBytes);
});

test('低空地形 · 取消远山或河谷请求后迟到结果不再派发，短程平移复用外层', async (t) => {
    const { regions, jobs, entries, cancelled, visit, reply } = travelHost(t);
    const a = visit(544);
    const b = visit(550);
    await reply(1, a.vista);
    assert.equal(jobs.length, 2);
    await reply(2, b.vista);
    visit(544);
    assert.deepEqual(cancelled, [1, 3]);
    await reply(3, b.surround);
    assert.equal(jobs.length, 4);
    assert.equal(entries.size, 0);
    assert.ok(regions.diagnostics().loading);
    await reply(4, a.vista);
    await reply(5, a.surround);
    await reply(6, a);
    const first = regions.current;
    const near = visit(544 + 32 * a.stepX);
    await reply(7, near);
    assert.equal(regions.current.surround, first.surround);
    assert.equal(regions.current.vista, first.vista);
    const next = visit(544 + 32 * a.surround.stepX);
    await reply(8, next.surround);
    await reply(9, next);
    assert.notEqual(regions.current.surround, first.surround);
    assert.equal(regions.current.vista, first.vista);
    visit(544);
    assert.equal(regions.current, first);
    assert.equal(jobs.length, 9);
    assert.equal(entries.size, 3);
});

test('区域格网 · 高精度水道复用同一坐标，分开核算 CPU 和显存', () => {
    const spec = view(544, 272, 8000);
    const data = result(spec, 210);
    const channels = new Uint8Array(spec.rows * spec.width * 64);
    channels[3333] = 244;
    const surface = regionSurface(terrain, spec, { ...data, channels }, () => 210);
    assert.equal(surface.channels.image.width, spec.width * 8);
    assert.equal(surface.channels.image.height, spec.rows * 8);
    assert.equal(surface.channels.image.data, channels);
    assert.equal(surface.riverSamples, 1);
    assert.equal(surface.gpuBytes, spec.rows * spec.width * 68);
    assert.equal(surface.cpuBytes, surface.gpuBytes + data.elevation.byteLength);
});

test('区域格网 · 仅精细水陆掩膜露出的岸线需要额外土壤贴图', () => {
    const spec = view(544, 272, 8000);
    const n = spec.width * spec.rows;
    const data = result(spec, 41);
    const base = () => 0;
    const coast = regionSurface(terrain, spec, data, base, (x, y, z, pix, i, m, mode) => {
        assert.equal(mode, true);
        pix.set([113, 140, 85, 255], i);
        return true;
    });
    assert.equal(coast.gpuBytes, n * 8);
    assert.equal(coast.cpuBytes, n * 12);
    assert.deepEqual([...coast.coast.image.data.slice(0, 4)], [113, 140, 85, 255]);
    data.water.fill(255);
    const ocean = regionSurface(terrain, spec, data, base, () => assert.fail('海面无需补绘土壤'));
    assert.equal(ocean.coast, undefined);
    assert.equal(ocean.gpuBytes, n * 4);
});

test('林间眺谷 · 选点与地面请求共用一个槽，取消后丢弃迟到结果且不污染地形缓存', async (t) => {
    const { regions, jobs, cancelled, entries, visit, reply } = travelHost(t);
    const spec = visit(544);
    const first = regions.survey(spec);
    visit(550);
    assert.equal(jobs.length, 2);
    regions.cancelSurvey();
    await reply(2, spec);
    assert.equal(await first, undefined);
    await reply(1, spec.vista);
    assert.deepEqual(cancelled, [1, 2]);
    const second = regions.survey(spec);
    await reply(3, spec);
    assert.equal((await second).worldGen, 3);
    assert.equal(entries.size, 0);
    assert.equal(regions.current.key, 'global');
    visit(550);
    assert.equal(jobs.length, 4);
    regions.suspend();
});

test('低空切换 · 网格准备完再开始过渡，转向后淘汰旧预载', async (t) => {
    const { regions, visit, reply } = travelHost(t, true);
    const first = visit(544);
    await reply(1, first.vista);
    await reply(2, first.surround);
    await reply(3, first);
    visit(544);
    const next = visit(544 + 32 * first.stepX);
    await reply(4, next);
    assert.equal(regions.staged.key, next.key);
    assert.equal(regions.current.key, first.key);
    visit(544);
    assert.equal(regions.staged, null);
    visit(544 + 32 * first.stepX);
    regions.finishStage();
    visit(544 + 32 * first.stepX);
    assert.equal(regions.current.key, next.key);
    assert.equal(regions.previous.key, first.key);
    assert.equal(regions.staged, null);
    regions.suspend();
});

test('低空支脊 · 常规预算保留中距分水岭，低内存回退且复用远山', async (t) => {
    const policy = { pressure: 'normal' };
    const { visit, reply, regions, jobs } = travelHost(t, false, policy);
    const spec = visit(544);
    const { vista, ridge, surround } = spec;
    assert.equal(ridge.step * 8, vista.step);
    assert.equal(surround.step * 4, ridge.step);
    await reply(1, vista, 75);
    await reply(2, ridge, 200);
    await reply(3, surround, 30);
    await reply(4, spec);
    visit(544);
    const first = regions.current;
    const sample = () => regions.height(...vec(544.15, 272));
    assert.ok(Math.abs(sample() - 1288.15) < 0.001);
    assert.equal(first.peak, first.ridge.peak);
    assert.equal(regions.diagnostics().ridge, ridge.key);
    assert.equal(first.ridge.pixels.byteLength, 4 * ridge.width * ridge.rows);
    assert.equal(first.ridge.cpuBytes, 8 * ridge.width * ridge.rows);
    policy.pressure = 'low';
    const reduced = visit(544);
    assert.ok(!reduced.ridge);
    assert.equal(reduced.surround.step, 2 * surround.step);
    await reply(5, reduced.surround);
    await reply(6, reduced);
    visit(544);
    assert.equal(regions.current.vista, first.vista);
    assert.ok(Math.abs(sample() - 1163.15) < 0.001);
    assert.equal(first.cpuBytes - regions.current.cpuBytes, first.ridge.cpuBytes + first.ridge.pixels.byteLength);
    assert.equal(first.gpuBytes - regions.current.gpuBytes, first.ridge.pixels.byteLength);
    policy.pressure = 'normal';
    visit(544);
    assert.equal(regions.current, first);
    assert.equal(jobs.length, 6);
});

test('中远山投影 · 跨日界线的每一级都指向相同地理采样点', () => {
    for (const origin of [0.007, 1087.993]) {
        const spec = travelSpec(terrain, normal(origin, 272.32), 120 / 5200000, true);
        for (const band of [spec.surround, spec.ridge, spec.vista]) {
            const delta = footprintUV(spec, band, terrain.width);
            for (const j of [0, 74, 140]) {
                const x = spec.x0 + j * spec.stepX;
                const y = spec.y0 + j * spec.step;
                const u = ((j + 0.5) / spec.width) * delta.x + delta.z;
                const v = ((j + 0.5) / spec.rows) * delta.y + delta.w;
                const dx = band.x0 + (u * band.width - 0.5) * band.stepX - x;
                assert.ok(Math.abs(dx - terrain.width * Math.round(dx / terrain.width)) < 1e-9);
                assert.ok(Math.abs(band.y0 + (v * band.rows - 0.5) * band.step - y) < 1e-9);
            }
        }
    }
});

test('球面分块 · 共用投影坐标不改变极区和跨日界线的高程或纹理', () => {
    for (const y of [0, 271.75, terrain.height]) {
        const spec = view(0, y, 280);
        const surface = regionSurface(terrain, spec, result(spec), () => 20);
        const point = {};
        for (const offset of [-33, -1, 0, 1, 33]) {
            const p = vec(offset * spec.stepX, y);
            surface.uv.project(...p, point);
            assert.deepEqual(surface.uv(...p, point.gx, point.gy), surface.uv(...p));
            assert.equal(surface.height(...p, point.gx, point.gy), surface.height(...p));
            assert.ok(Number.isFinite(point.gx) && Number.isFinite(point.gy));
        }
    }
});

test('连续飞行 · 保留仍覆盖相机的待处理与分帧网格，完成后追上最新窗口', async (t) => {
    const { regions, visit, reply, cancelled, jobs } = travelHost(t, true);
    const first = visit(544);
    await reply(1, first.vista);
    await reply(2, first.surround);
    await reply(3, first);
    visit(544);
    const next = visit(544 + 32 * first.stepX);
    const x = 544 + 64 * first.stepX;
    const latest = visit(x);
    assert.deepEqual(cancelled, []);
    await reply(4, next);
    visit(x);
    assert.equal(regions.staged.key, next.key);
    regions.finishStage();
    visit(x);
    assert.equal(regions.current.key, next.key);
    visit(x);
    assert.equal(jobs.length, 5);
    await reply(5, latest);
    assert.equal(regions.staged.key, latest.key);
    visit(548);
    assert.equal(regions.staged, null);
    regions.suspend();
});

test('V12 俯视保留原有外圈和两级细节，在低预算、太空、近地保持单格网', () => {
    const { orbitSpec } = mod.exports;
    for (const altitude of [100, 600, 8000, 16000, 17000, 900000]) {
        const dir = normal(0.0001, 229.8);
        const clearance = altitude / 5200000;
        const wide = regionSpec(terrain, dir, clearance);
        const nested = orbitSpec(terrain, dir, clearance, true);
        assert.deepEqual(orbitSpec(terrain, dir, clearance, false), wide);
        if (altitude < 150 || altitude > 16000) {
            assert.deepEqual(nested, wide);
            continue;
        }
        if (altitude >= 2400) assert.deepEqual(nested.vista, wide);
        else assert.equal(nested.step, wide.step);
        assert.equal(nested.step * 4, nested.vista.step);
        assert.equal(nested.step * 2, nested.surround.step);
        assert.ok(Number.isInteger((wide.x0 - nested.x0) / nested.stepX));
        assert.ok(Number.isInteger((wide.y0 - nested.y0) / nested.step));
    }
});
