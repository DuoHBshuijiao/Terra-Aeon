'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const esbuild = require('esbuild');

const source = fs.readFileSync(require.resolve('../src/sim/parts/worker/06-body.ts'), 'utf8');
const worker = new Function(
    'RWor',
    'world',
    'worldGen',
    'GWor',
    'setTimeout',
    'performance',
    esbuild.transformSync(source, { loader: 'ts' }).code +
        '\nreturn { handle, replaceWorld: w => { world = w; }, replaceRenderer: r => { RWor = r; }, regenerate: () => ++worldGen };'
);

const world = { cfg: { radius: 5200 }, P: { W: 256, H: 128 } };
const grid = { type: 'globeGrid', id: 17, worldGen: 4, x0: -0.5, y0: 60, step: 0.125, stepX: 0.5, width: 3, rows: 2 };
const cancel = (id, requestId = grid.id) => ({ type: 'cancelGlobeGrid', id, requestId });
const aborted = (id) => ({ type: 'aborted', id, requestType: grid.type });
const buffers = () => ({
    elevation: new Float32Array([0, 110.5, 120, 60, 30, 2]),
    water: new Uint8Array([255, 0, 124, 0, 254, 0])
});

// Step one timer at a time. A cancelled callback remains in the queue so a
// late continuation really competes with the next request's own callback.
function harness(sampleGlobeGrid) {
    const queue = [],
        messages = [],
        transfers = [],
        cancelled = [],
        calls = [];
    const clock = {
        time: 500,
        now() {
            return this.time;
        }
    };
    const renderer = {
        sampleGlobeGrid(...args) {
            const slice = args.at(-1);
            calls.push({ args: args.slice(0, -1), slice, deadline: slice.deadline });
            return sampleGlobeGrid(slice);
        }
    };
    const meso = { cancelWait: (owner) => cancelled.push(owner), waitingForChunk: (owner) => owner.waiting };
    const api = worker(
        renderer,
        world,
        grid.worldGen,
        { MesoTerrain: meso },
        (callback, delay) => queue.push({ callback, delay }),
        clock
    );
    const send = (request) =>
        api.handle(request, (message, transfer = []) => {
            messages.push(structuredClone(message, { transfer }));
            transfers.push(transfer);
        });
    function advance() {
        assert.ok(queue.length, '缺少下一片任务');
        const { callback, delay } = queue.shift();
        clock.time += delay + 20;
        callback();
        return delay;
    }
    return { ...api, send, advance, queue, messages, transfers, cancelled, calls };
}

test('球体格网 Worker · 延续同一分片进度，等待支流时让出线程，完整结果只传输一次', () => {
    const result = buffers();
    const h = harness((slice) => {
        slice.row = (slice.row ?? 0) + 1;
        slice.waiting = slice.row === 1;
        return slice.row === 3 ? result : null;
    });
    h.send(grid);
    assert.equal(h.messages.length, 0);
    assert.equal(h.advance(), 8);
    assert.equal(h.messages.length, 0);
    assert.equal(h.advance(), 0);
    const km = grid.step * ((2 * Math.PI * world.cfg.radius) / world.P.W);
    assert.equal(h.calls.length, 3);
    for (const { args, slice } of h.calls) {
        assert.equal(slice, h.calls[0].slice);
        assert.deepEqual(args, [grid.x0, grid.y0, grid.step, grid.width, grid.rows, km, grid.stepX]);
    }
    assert.deepEqual(
        h.calls.map((c) => c.deadline),
        [516, 544, 564]
    );
    assert.deepEqual(h.messages, [{ type: grid.type, id: grid.id, worldGen: grid.worldGen, km, ...buffers() }]);
    assert.deepEqual(h.transfers[0], [result.elevation.buffer, result.water.buffer]);
    assert.equal(result.elevation.byteLength, 0);
    assert.equal(result.water.byteLength, 0);
    assert.equal(h.queue.length, 0);
    h.send(cancel(18));
    assert.equal(h.cancelled.length, 0);
    assert.deepEqual(h.messages[1], { type: 'cancelGlobeGrid', id: 18 });
});

test('球体格网 Worker · 显式取消仅命中匹配请求，迟到的分片不能再次回复', () => {
    const h = harness(() => null);
    h.send(grid);
    h.send(cancel(20, 99));
    assert.equal(h.cancelled.length, 0);
    h.send(cancel(21));
    h.send(cancel(22));
    h.advance();
    assert.deepEqual(h.messages, [
        { type: 'cancelGlobeGrid', id: 20 },
        aborted(grid.id),
        { type: 'cancelGlobeGrid', id: 21 },
        { type: 'cancelGlobeGrid', id: 22 }
    ]);
    assert.equal(h.calls.length, 1);
    assert.equal(h.cancelled.length, 1);
    assert.equal(h.cancelled[0], h.calls[0].slice);
    assert.equal(h.queue.length, 0);
});

test('球体格网 Worker · 新视野接管时撤销旧求解，已排队的旧回调不得干扰新视野', () => {
    const h = harness((slice) => {
        if (slice.row) return buffers();
        slice.row = 1;
        return null;
    });
    h.send(grid);
    h.send({ ...grid, id: 18, x0: 255.75 });
    assert.deepEqual(h.messages, [aborted(grid.id)]);
    assert.equal(h.cancelled[0], h.calls[0].slice);
    assert.notEqual(h.calls[0].slice, h.calls[1].slice);
    h.advance();
    assert.equal(h.calls.length, 2);
    h.advance();
    assert.equal(h.calls[2].slice, h.calls[1].slice);
    assert.deepEqual(
        h.messages.map((m) => [m.type, m.id]),
        [
            ['aborted', grid.id],
            ['globeGrid', 18]
        ]
    );
    assert.equal(h.queue.length, 0);
});

test('球体格网 Worker · 世界代数、对象或平面渲染器变更时，不得交付旧地表', () => {
    for (const invalidate of [
        (h) => h.regenerate(),
        (h) => h.replaceWorld({ ...world }),
        (h) => h.replaceRenderer({})
    ]) {
        const h = harness(() => null);
        h.send(grid);
        invalidate(h);
        h.advance();
        assert.equal(h.calls.length, 1);
        assert.deepEqual(h.messages, [aborted(grid.id)]);
        assert.equal(h.cancelled[0], h.calls[0].slice);
        assert.equal(h.queue.length, 0);
    }
    const h = harness(() => buffers());
    h.replaceWorld(null);
    h.send(grid);
    h.replaceWorld(world);
    h.replaceRenderer({});
    h.send({ ...grid, id: 18 });
    assert.deepEqual(h.messages, [aborted(grid.id), aborted(18)]);
    assert.equal(h.calls.length, 0);
});

test('球体格网 Worker · 拒绝无效范围、超预算和过期请求，同时保留有效的在途任务', () => {
    const h = harness((slice) => {
        if (slice.row) return buffers();
        slice.row = 1;
        return null;
    });
    h.send(grid);
    h.send({ ...grid, id: 18, worldGen: grid.worldGen - 1 });
    assert.deepEqual(h.messages, [aborted(18)]);
    let id = 18;
    for (const fields of [
        { x0: NaN },
        { y0: Infinity },
        { stepX: undefined },
        { step: '1' },
        { width: 1 },
        { rows: 1 },
        { width: 3.5 },
        { rows: 1.25 },
        { width: 322, stepX: 0.125 },
        { rows: 322 },
        { step: 0 },
        { stepX: 0 },
        { step: -0.125 },
        { stepX: -0.5 },
        { x0: -257 },
        { x0: 513 },
        { y0: -0.125 },
        { y0: 128 },
        { width: 194 },
        { step: 65, y0: 0 }
    ]) {
        h.send({ ...grid, id: ++id, ...fields });
        const error = h.messages.at(-1);
        assert.equal(error.id, id);
        assert.equal(error.type, 'error');
        assert.equal(error.requestType, grid.type);
        assert.match(error.message, /采样范围/);
    }
    assert.equal(h.cancelled.length, 0);
    assert.equal(h.calls.length, 1);
    h.advance();
    assert.equal(h.messages.at(-1).id, grid.id);
    assert.equal(h.messages.at(-1).type, grid.type);
    assert.equal(h.queue.length, 0);
});

test('球体格网 Worker · 分片异常解除等待，不泄漏半成品，后续请求可重试', () => {
    let calls = 0;
    const h = harness(() => {
        if (++calls === 1) return null;
        if (calls === 2) throw new Error('侵蚀求解中断');
        return buffers();
    });
    h.send(grid);
    h.advance();
    assert.equal(h.cancelled[0], h.calls[0].slice);
    assert.deepEqual(h.messages, [{ type: 'error', id: grid.id, requestType: grid.type, message: '侵蚀求解中断' }]);
    assert.equal(h.transfers[0].length, 0);
    h.send({ ...grid, id: 18 });
    assert.equal(h.messages.length, 2);
    assert.equal(h.messages[1].type, grid.type);
    assert.equal(h.messages[1].id, 18);
    assert.equal(h.cancelled.length, 1);
    assert.equal(h.queue.length, 0);
});

test('球体格网 Worker · 高频河网独立转交并限制栅格尺寸', () => {
    const result = { ...buffers(), channels: new Uint8Array(384).fill(15) };
    const h = harness(() => result);
    h.send(grid);
    assert.equal(h.calls[0].slice.channelScale, 8);
    assert.deepEqual(h.transfers[0], [result.elevation.buffer, result.water.buffer, result.channels.buffer]);
    assert.equal(h.messages[0].channels[100], 15);
    assert.equal(result.channels.byteLength, 0);
});
