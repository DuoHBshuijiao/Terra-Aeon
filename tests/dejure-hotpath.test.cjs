'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { HistoryDejure } = require('../site/engine/core/history/dejure.js');

// A line of regions. Each kingdom touches only its immediate neighbours.
// The outermost end is coastal and the innermost end may be coastal.
function nestedKingdoms(sizes, coastal = false) {
    const owner = sizes.flatMap((n, id) => Array(n).fill(id));
    const nR = owner.length;
    const off = [0], nbr = [], coast = new Uint8Array(nR + 1);
    coast[nR] = 1;
    if (coastal) coast[1] = 1;
    for (let r = 1; r <= nR; r++) {
        off.push(nbr.length);
        if (r > 1) nbr.push(r - 1);
        if (r < nR) nbr.push(r + 1);
    }
    off.push(nbr.length);
    const polities = sizes.map((_, id) => ({ born: 0, king: 0, short: String(id) }));
    const own = { off: [0, ...Array.from({ length: nR + 1 }, (_, i) => i)], year: owner.map(() => 0), owner };
    return { nR, off, nbr, coast, own, polities, E: 10 };
}

test('a kingdom absorbed earlier this year participates in the next enclave fold', () => {
    const d = HistoryDejure.build(nestedKingdoms([4, 5, 10]));
    assert.deepEqual(
        d.events.filter((e) => e.kind === 'fold'),
        [
            { y: 0, kind: 'fold', t: 1, from: 0, n: 4, why: 'enclave' },
            { y: 0, kind: 'fold', t: 2, from: 1, n: 9, why: 'enclave' }
        ]
    );
    assert.deepEqual([...d.kNow.slice(1)], Array(19).fill(2));
    for (let r = 1; r <= 19; r++) assert.equal(HistoryDejure.topAt(d, r, 0), 2);
});

test('enclaves stay separate at equal size or where the inner kingdom reaches the coast', () => {
    const equal = HistoryDejure.build(nestedKingdoms([4, 5, 9]));
    assert.deepEqual([...equal.kNow.slice(1)], [...Array(9).fill(1), ...Array(9).fill(2)]);
    const coastal = nestedKingdoms([4, 5, 10], true);
    assert.deepEqual([...HistoryDejure.build(coastal).kNow.slice(1)], coastal.own.owner);
});
