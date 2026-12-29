'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// Golden bytes from e4d2530. Include the sediment budget, whose summation
// order also detects a different tie break between equal-height outlets.
test('global erosion preserves flood order, narrow wrap, polar clamps and repeated runs', async () => {
    const wasm = fs.readFileSync(path.join(__dirname, '../site/engine/app/terrain-analysis.wasm'));
    const { instance } = await WebAssembly.instantiate(wasm);
    const k = instance.exports;
    function run(w, h, shape, steps) {
        assert.equal(k.global_erode_prepare(w, h), 1);
        const cells = w * h;
        const inputs = Array.from(
            { length: 7 },
            (_, slot) => new Float32Array(k.memory.buffer, k.global_erode_buffer(slot), cells)
        );
        for (let i = 0; i < cells; ++i) {
            const t = (i * 37 + Math.floor(i / w) * 13) % 29;
            inputs[0][i] =
                shape === 'land'
                    ? 90 + (t % 5) * 25
                    : t < 2
                      ? -0
                      : t < 4
                        ? 0
                        : t === 4
                          ? NaN
                          : t < 7
                            ? -t
                            : (t % 4) * 3072 + 4;
            inputs[1][i] = t === 10 ? 18 : 0;
            inputs[2][i] = t / 15;
            inputs[3][i] = t / 23;
            inputs[4][i] = 0.5;
            inputs[5][i] = t / 30;
            inputs[6][i] = t < 7 ? 1 : 0;
        }
        k.global_erode_run(w, h, steps, 12, 0.36, 0.48, 1, 0.85, 0.42, 0.55, 0.65, 12, 1);
        const digest = createHash('sha256');
        for (const slot of [7, 8, 9, 10, 12]) {
            digest.update(new Uint8Array(k.memory.buffer, k.global_erode_buffer(slot), slot === 12 ? 32 : cells * 4));
        }
        return digest.digest('hex');
    }
    const cases = [
        [57, 28, 'mixed', 5],
        [1, 20, 'mixed', 3],
        [23, 1, 'land', 2],
        [13, 13, 'land', 0]
    ];
    const results = cases.map((args) => run(...args));
    assert.deepEqual(results, [
        'a30865311dbce82a8cf2b3019fc95b816053423e8501bd583fdc813bae750a12',
        '0cb8426c04e5949be55803cd900b3e9cfe84cc2694252bfb577b453ee1f91407',
        '3860775fe56a9ecac268b96b8b69b524fe01a5c9b49d3a20e043f06a554c0805',
        '80d1da545c89e12b11bace0e6bfa500af372c07d69409d2a508e0f7e045acea6'
    ]);
    assert.equal(run(...cases[0]), results[0]);
});
