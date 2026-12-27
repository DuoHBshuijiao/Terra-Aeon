'use strict';
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { createHash } = require('node:crypto');

function loadNoise(onCore) {
    const sandbox = vm.createContext({ setTimeout, clearTimeout });
    sandbox.self = sandbox;
    for (const name of ['noise-core.js', 'noise.js']) {
        vm.runInContext(fs.readFileSync(path.join(__dirname, '../site/engine/core', name), 'utf8'), sandbox);
        if (name === 'noise-core.js') onCore?.(sandbox.NoiseCore);
    }
    return sandbox.Noise;
}

test('coastal flatland elevation and shoreline share the six warp samples', () => {
    let calls = 0;
    const noise = loadNoise((core) => {
        const simplex3 = core.simplex3;
        core.simplex3 = (seed) => {
            const sample = simplex3(seed);
            return (x, y, z) => {
                calls++;
                return sample(x, y, z);
            };
        };
    });
    const w = 32,
        h = 16;
    const elevation = Float32Array.from({ length: w * h }, (_, i) => (i % w < 12 ? -100 : 100));
    noise.setCoastVersion(2);
    noise.setFlatMask(elevation, new Float32Array(elevation.length).fill(1));
    calls = 0;
    noise.elevPos(elevation, w, h, 12, 8);
    assert.equal(calls, 6);
    noise.coastPos(elevation, w, h, 12, 8);
    assert.equal(calls, 6);
    noise.clearCoastCache(elevation);
    noise.coastPos(elevation, w, h, 12, 8);
    assert.equal(calls, 12);
});

// Snapshots taken from the pre-P1 implementation. Hash Float64 bits, without rounding.
function digest(samples) {
    return createHash('sha256').update(new Float64Array(samples)).digest('hex');
}

test('adjacent coast tiles reuse identical samples and release them on invalidation', () => {
    const noise = loadNoise();
    const w = 96;
    const h = 96;
    const elev = Float32Array.from({ length: w * h }, (_, i) => (i % w < 16 ? -100 : 100));
    let calls = 0;
    let shift = 0;
    noise.bindSurveyedShore(elev, (x, y) => {
        calls++;
        return 20 * (x - 16 + shift + Math.sin(y) * 0.2);
    });
    const sample = (x) => noise.coastElev(200, 50, elev, w, h, x, 42.5);
    sample(15.25);
    calls = 0;
    const warm = sample(16.75);
    const adjacentCalls = calls;
    noise.clearCoastCache(elev);
    calls = 0;
    assert.equal(sample(16.75), warm);
    assert.ok(calls > adjacentCalls, 'cold rebuild must sample the shared margin again');
    shift = 0.5;
    noise.clearCoastCache(elev);
    assert.notEqual(sample(16.75), warm);
});

test('simplex gradients preserve all axis orders, ties and negative coordinates', () => {
    const noise = loadNoise();
    const samples = [];
    for (const seed of [-2147483648, 0, 7, 12345]) {
        const n2 = noise.simplex2(seed);
        const n3 = noise.simplex3(seed);
        const random = noise.mulberry32(seed);
        for (let i = 0; i < 2048; i++) {
            const x = (random() - 0.5) * 1024;
            const y = (random() - 0.5) * 1024;
            const z = (random() - 0.5) * 1024;
            samples.push(n2(x, y), n2(x, x), n3(x, y, z), n3(x, x, z), n3(x, y, x), n3(y, x, x), n3(x, x, x));
        }
        assert.equal(n2(NaN, 0), 0);
        assert.equal(n3(0, Infinity, 0), 0);
    }
    assert.equal(digest(samples), '6d41ab3b2223c778fe8c6f429882391bcd7de82afd2a7f6c95db3bc177cd0cca');
});

test('single and paired raw surfaces preserve exact Catmull-Rom values across poles and seams', () => {
    const n = loadNoise();
    const samples = [];
    for (const [w, h] of [
        [1, 1],
        [2, 2],
        [31, 17]
    ]) {
        const random = n.mulberry32(12345);
        const a = Float32Array.from({ length: w * h }, () => 10000 * random() - 5000);
        const b = Float64Array.from(a, (v) => v / 123);
        for (let i = 0; i < 1024; i++) {
            const x = i < 4 ? i - 0.5 : (random() * 6 - 3) * w;
            const y = i < 4 ? i - 0.5 : (random() * 2 - 0.5) * h;
            const [u, v] = n.surfaceRaw2(a, b, w, h, x, y);
            assert.equal(n.surfaceRaw(a, w, h, x, y), u);
            assert.equal(n.surfaceRaw(b, w, h, x, y), v);
            samples.push(u, v);
        }
    }
    assert.equal(digest(samples), '1f94c22efc6a9216f1fb429636d4c65df1621aa9abb3bc9696991ba9a6dbc942');
});

test('flatland displacement never leaks into cached coastline coordinates', () => {
    const n = loadNoise();
    const w = 32,
        h = 16;
    const a = Float32Array.from({ length: w * h }, (_, i) => (i % w < 12 ? -100 : 100));
    const mask = new Float32Array(a.length);
    n.setCoastVersion(2);
    n.setFlatMask(a, mask);
    const samples = [];
    let displaced = 0;
    for (const value of [0, 0.002, 0.003, 0.5, 1]) {
        mask.fill(value);
        for (const y of [0, 0.125, 6.75, 15.875, 16]) {
            for (let i = -16; i <= 64; i++) {
                const x = i / 4;
                const [u, v] = n.elevPos(a, w, h, x, y);
                const [cx, cy] = n.coastPos(a, w, h, x, y);
                if (u !== cx || v !== cy) displaced++;
                // Displace the one-entry cache before checking the pure coast position.
                n.coastPos(a, w, h, x + 1, y);
                assert.deepEqual([...n.coastPos(a, w, h, x, y)], [cx, cy]);
                samples.push(u, v, cx, cy);
            }
        }
    }
    assert.ok(displaced > 0);
    assert.equal(digest(samples), '66de11e1165df94a8bd4452756366dfea3367854e7285d29bc53cd260dde97ec');
});

test('coast helper preserves exact samples through a queue handoff and discards late replies', (t) => {
    const noise = loadNoise();
    const child = loadNoise();
    const w = 48, h = 32, km = 30, seed = 37;
    const marine = Float32Array.from({ length: w * h }, (_, i) => i % w < 12 ? -250 : 700 + (i * 23) % 1200);
    const display = marine.slice();
    const flat = Float32Array.from(marine, (_, i) => Number(i % w < 13));
    const lake = Uint8Array.from(marine, (_, i) => Number(i % 19 === 0));
    const ridge = noise.ridgeSampler(w, h, seed, display, lake);
    const n = noise.simplex2(seed + 4242), j = noise.simplex2(seed + 4343);
    noise.setCoastVersion(2);
    noise.setCoastScale(km);
    noise.setFlatMask(marine, flat);
    const replies = [];
    let stops = 0;
    const worker = {
        postMessage(data) {
            port.onmessage({ data: structuredClone(data) });
        },
        terminate() {
            stops++;
        }
    };
    const port = {
        postMessage(result, transfer) {
            const data = structuredClone(result, { transfer });
            replies.push(() => worker.onmessage({ data }));
        }
    };
    child.serveCoastTiles(port);
    const first = { x0: 11, y0: 13, s: 0.08, w: 32, h: 16 };
    const next = { ...first, x0: -1 };
    const last = { ...first, x0: 12 };
    let regions = [first, next];
    noise.enableCoastTiles(() => worker, () => regions);
    t.after(() => noise.stopCoastTiles());
    const pad = 2;
    const take = (req) => noise.takeCoastTile({}, req, pad, marine, display, flat, w, h, km, seed, lake);
    assert.equal(take(first), undefined);
    replies.shift()();
    const verify = (req, tile) => {
        const width = req.w + 2 * pad;
        assert.equal(tile.shore.length, width * (req.h + 2 * pad));
        for (let i = 0; i < tile.shore.length; i++) {
            const x = req.x0 - pad * req.s + ((i % width) + 0.5) * req.s;
            const y = req.y0 - pad * req.s + (Math.floor(i / width) + 0.5) * req.s;
            const q = noise.elevPos(marine, w, h, x, y);
            const z = noise.surfaceRaw(display, w, h, q ? q[0] : x, q ? q[1] : y);
            if (Number.isNaN(tile.elevation[i])) {
                assert.equal(tile.shore[i], -100);
                assert.equal(noise.coastSurface(marine, w, h, x, y, true), -100);
                continue;
            }
            assert.equal(tile.elevation[i], z);
            assert.equal(tile.shore[i], noise.coastSurface(marine, w, h, x, y, true));
            if (z > 450) assert.equal(tile.ridge[i], ridge(x, y));
            if (tile.shore[i] > 0) {
                const u = (x - Math.floor(x / w) * w) * km;
                const v = y * km;
                assert.equal(tile.mountain[3 * i], n(u / 175 + 9, v / 175 - 12));
                assert.equal(tile.mountain[3 * i + 1], 8 * j(u / 65, v / 65) + 1.5 * n(u / 13, v / 13));
                assert.equal(tile.mountain[3 * i + 2], 9 * j(u / 70 + 17, v / 70) + 1.6 * j(u / 14, v / 14));
            }
        }
    };
    assert.equal(noise.coastTileState(first), 'ready');
    assert.equal(noise.coastTileState({ ...first }), undefined);
    assert.equal(noise.coastTileState(next), 'pending');
    verify(first, noise.pollCoastTile(first));
    assert.equal(noise.coastTileState(first), undefined);
    regions = [];
    replies.shift()();
    regions = [next, last];
    verify(next, take(next));
    noise.stopCoastTiles();
    replies.shift()();
    assert.equal(noise.coastTileState(last), undefined);
    assert.equal(noise.pollCoastTile(last), undefined);
    assert.equal(stops, 1);
    const stats = noise.takeCoastStats();
    assert.deepEqual([stats.sent, stats.hits, stats.failed], [3, 2, 0]);

    const ocean = { ...first, x0: 6, s: 0.01 };
    regions = [ocean];
    assert.equal(take(ocean), undefined);
    replies.shift()();
    const water = noise.pollCoastTile(ocean);
    assert.equal(water.mountain.byteLength, 0);
    assert.ok(water.shore.every((value) => value === -100));
    assert.ok(water.elevation.every(Number.isNaN));
    noise.stopCoastTiles();
    noise.takeCoastStats();
    const moving = { ...first, s: 0.265625 };
    const successor = { ...moving, x0: -2.25 };
    regions = [moving];
    assert.equal(take(moving), undefined);
    assert.equal(noise.takeCoastStats().inputBytes, 0);
    regions.push(successor);
    assert.equal(take(moving), undefined);
    assert.equal(replies.length, 1);
    replies.shift()();
    regions = [successor];
    verify(successor, take(successor));
    const late = { ...moving, x0: 14 };
    regions.push(late);
    noise.offerCoastTile();
    noise.offerCoastTile();
    assert.equal(replies.length, 1, 'a successor arriving mid-tile starts only once');
    replies.shift()();
    regions = [late];
    verify(late, take(late));
    const regional = noise.takeCoastStats();
    assert.deepEqual([regional.sent, regional.hits], [2, 2]);
});

test('an unavailable coast worker falls back without retrying every tile', () => {
    const noise = loadNoise();
    const marine = new Float32Array(16).fill(100);
    const flat = new Float32Array(16);
    const req = { x0: 0, y0: 1, s: 0.08, w: 8, h: 8 };
    let attempts = 0;
    noise.setCoastVersion(2);
    noise.setFlatMask(marine, flat);
    noise.enableCoastTiles(
        () => {
            attempts++;
            throw new Error('worker unavailable');
        },
        () => [req]
    );
    for (let i = 0; i < 2; i++) {
        assert.equal(noise.takeCoastTile({}, req, 1, marine, marine, flat, 4, 4, 30, 1), undefined);
    }
    assert.equal(attempts, 1);
    assert.equal(noise.takeCoastStats().failed, 1);
});
