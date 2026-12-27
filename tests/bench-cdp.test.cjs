'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { CDPClient, summarizeProfile } = require('../scripts/bench-cdp.cjs');

test('地图和历史基准的 CDP 客户端只分发一次顶层事件，并区分 Worker 会话', async (t) => {
    const NativeSocket = globalThis.WebSocket;
    t.after(() => {
        globalThis.WebSocket = NativeSocket;
    });
    globalThis.WebSocket = class extends EventTarget {
        constructor() {
            super();
            queueMicrotask(() => this.dispatchEvent(new Event('open')));
        }
        receive(data) {
            this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }));
        }
        send(payload) {
            this.request = JSON.parse(payload);
        }
        close() {
            this.dispatchEvent(new Event('close'));
        }
    };
    const client = new CDPClient('ws://localhost');
    await client.connect();
    const events = [];
    client.on('Target.attachedToTarget', (params) => events.push(params.sessionId));
    client.ws.receive({ method: 'Target.attachedToTarget', params: { sessionId: 'worker' } });
    assert.deepEqual(events, ['worker']);

    const result = client.send('Runtime.evaluate', { expression: '1' }, 'worker');
    assert.equal(client.ws.request.sessionId, 'worker');
    client.ws.receive({ id: client.ws.request.id, result: { value: 1 } });
    assert.deepEqual(await result, { value: 1 });
    const pending = client.send('Profiler.stop', {}, 'worker');
    client.close();
    await assert.rejects(pending, /disconnected/);
});

test('CPU 采样按调用栈累计耗时，递归函数在同一样本内只累计一次', () => {
    const callFrame = { functionName: 'sample', url: 'core/render.js?build=1', lineNumber: 2 };
    const profile = summarizeProfile({
        nodes: [
            { id: 1, children: [2], callFrame },
            { id: 2, children: [3], callFrame },
            { id: 3, callFrame: { ...callFrame, functionName: 'noise' } }
        ],
        samples: [2, 3],
        timeDeltas: [2000, 3000]
    });
    assert.equal(profile.totalSampledMs, 5);
    assert.equal(profile.topTotal[0].fn, 'sample @ render.js:3');
    assert.equal(profile.topTotal[0].totalMs, 5);
    assert.equal(profile.topTotal[0].selfMs, 2);
});
