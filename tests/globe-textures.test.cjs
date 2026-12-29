'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const esbuild = require('esbuild');
const bundleURL = 'http://127.0.0.1:18971/engine/globe/globe-bundle.js?build=test123';
function bundle(contents) {
    return esbuild.buildSync({
        stdin: { contents, resolveDir: __dirname },
        bundle: true,
        write: false,
        format: 'cjs',
        platform: 'node',
        define: { 'import.meta.url': JSON.stringify(bundleURL) }
    }).outputFiles[0].text;
}
const mainCode = bundle(`
    export * from '../src/globe/globe-textures.js';
    export * from '../src/globe/globe-field.js';
    export {cubeDirection} from '../src/globe/globe-cube.js';
`);
const workerCode = bundle("import '../src/globe/globe-worker.js';");
function globe(Worker) {
    const mod = {};
    new Function('module', 'Worker', mainCode)(mod, Worker);
    return mod.exports;
}
const terrain = {
    width: 8,
    height: 4,
    radiusKm: 6371,
    seed: 8,
    elevation: Int16Array.from({ length: 32 }, (_, i) => 300 + i * 17),
    colors: Uint8Array.from({ length: 32 * 4 }, (_, i) => [70, 100, 55, 255][i % 4])
};
const tile = { face: 0, x: 103, y: 40, z: 8 };
const bytes = 256 * 256 * 4;
const offset = (col, row) => (row * 256 + col) * 4;
const pixel = (data, col, row) => data.subarray(offset(col, row), offset(col, row) + 4);

test('球体贴图 · 1…254 两端同址，外缘多采一像素，v 方向与网格一致', () => {
    const { paintRows, cubeDirection } = globe();
    const probes = new Map([
        [offset(0, 0), null],
        [offset(1, 1), null],
        [offset(254, 254), null],
        [offset(255, 255), null]
    ]);
    const field = {
        paint(x, y, z, out, i, footprint) {
            if (probes.has(i)) probes.set(i, [x, y, z, footprint]);
        }
    };
    paintRows(field, terrain.radiusKm, tile, new Uint8Array(bytes));
    for (const coord of [0, 1, 254, 255]) {
        const t = (coord - 1) / 253;
        assert.deepEqual(probes.get(offset(coord, coord)), [
            ...cubeDirection(tile.face, (tile.x + t) / 256, (tile.y + t) / 256),
            (2 * 6371000) / (253 * 256)
        ]);
    }
});

test('球体贴图 · 同面相邻块及跨面相邻块共边像素完全一致', () => {
    const { paintRows, createField } = globe();
    const field = createField(terrain);
    function raster(t) {
        const out = new Uint8Array(bytes);
        paintRows(field, terrain.radiusKm, t, out);
        return out;
    }
    const a = raster(tile),
        b = raster({ ...tile, x: tile.x + 1 }),
        c = raster({ ...tile, y: tile.y + 1 });
    const edge = raster({ ...tile, x: 255 }),
        adjacent = raster({ ...tile, x: 0, face: 5 });
    for (let k = 1; k <= 254; k++) {
        assert.deepEqual(pixel(a, 254, k), pixel(b, 1, k));
        assert.deepEqual(pixel(a, k, 254), pixel(c, k, 1));
        assert.deepEqual(pixel(edge, 254, k), pixel(adjacent, 1, k));
        assert.deepEqual(pixel(a, 255, k), pixel(b, 2, k));
    }
});

test('球体贴图 · 单个 Worker 沿用构建戳，全局格网仅克隆一次，输出转移缓冲并与主线程相同', async () => {
    const requests = [];
    let workers = 0,
        term = 0;
    class FakeWorker {
        constructor(url, options) {
            workers++;
            assert.equal(url.href, bundleURL.replace('globe-bundle', 'globe-worker'));
            assert.equal(options.type, 'module');
            this.scope = {
                postMessage: (msg, transfer) => {
                    const data = structuredClone(msg, { transfer });
                    assert.equal(msg.pixels.byteLength, 0);
                    queueMicrotask(() => this.onmessage({ data }));
                }
            };
            new Function('self', workerCode)(this.scope);
        }
        postMessage(msg) {
            requests.push(msg);
            this.scope.onmessage({ data: structuredClone(msg) });
        }
        terminate() {
            term++;
        }
    }
    const { createTextureQueue, createField, paintRows } = globe(FakeWorker);
    const field = createField(terrain);
    const queue = createTextureQueue(terrain, field);
    assert.equal(workers, 0);
    const t2 = { ...tile, x: tile.x + 1 };
    const [a, b] = await Promise.all([queue.render(tile), queue.render(t2)]);
    assert.equal(workers, 1);
    assert.equal(requests.length, 3);
    assert.equal(requests.filter((m) => m.terrain).length, 1);
    assert.equal(terrain.elevation.byteLength, 64);
    const expected = new Uint8Array(bytes);
    paintRows(field, terrain.radiusKm, tile, expected);
    assert.deepEqual(a, expected);
    assert.notDeepEqual(a, b);
    queue.dispose();
    assert.equal(term, 1);
});

test('球体贴图 · Worker 出错时异步分行重绘所有在途请求', async () => {
    let failed = 0,
        painted = 0;
    class FailedWorker {
        postMessage(msg) {
            if (msg.terrain)
                queueMicrotask(() =>
                    this.onerror({
                        preventDefault() {
                            failed++;
                        }
                    })
                );
        }
        terminate() {}
    }
    const { createTextureQueue } = globe(FailedWorker);
    const queue = createTextureQueue(terrain, {
        paint(x, y, z, out, i) {
            painted++;
            out[i] = 255;
        }
    });
    const promises = [queue.render(tile), queue.render(tile)];
    await Promise.resolve();
    assert.equal(painted, 0);
    const [a, b] = await Promise.all(promises);
    assert.equal(failed, 1);
    assert.equal(painted, 2 * 256 * 256);
    assert.equal(a[0], 255);
    assert.deepEqual(a, b);
    queue.dispose();
});

test('球体贴图 · 销毁时在途、待执行和后续请求均返回 null', async () => {
    class IdleWorker {
        postMessage() {}
        terminate() {}
    }
    for (const ctor of [IdleWorker, undefined]) {
        const { createTextureQueue } = globe(ctor);
        const queue = createTextureQueue(terrain, {
            paint() {
                assert.fail('不应在队列释放后继续绘制');
            }
        });
        const a = queue.render(tile),
            b = queue.render(tile);
        queue.dispose();
        queue.dispose();
        assert.deepEqual(await Promise.all([a, b, queue.render(tile)]), [null, null, null]);
    }
});
