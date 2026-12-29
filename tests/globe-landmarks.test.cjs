'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const result = require('esbuild').buildSync({
    entryPoints: [require.resolve('../src/globe/globe-landmarks.js')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false
});
const lib = {};
new Function('module', result.outputFiles[0].text)(lib);
const { civicProfile, gateProfile, emitCivic } = lib.exports;
const d = {
    parts: Float32Array.of(5, 1, 6, 1, 6, 4, 5, 4, 2, 10, 2, 2, 18, 2, 18, 10),
    partH: Uint8Array.of(1, 3)
};

test('V10 只提升地标主体，在原始旋转边界内生成区域轮廓，保留附属翼楼', () => {
    assert.equal(civicProfile({ role: 'castle' }, d, 0, 'west'), null);
    assert.equal(civicProfile({}, d, 1, 'east'), null);
    assert.equal(gateProfile([0, 0, 3, 0, 3, 2, 0, 2], true, 'west'), null);
    const before = d.parts.slice();
    const silhouettes = new Set();
    for (const [role, culture] of [
        ['church', 'west'],
        ['masjid', 'mideast'],
        ['townhall', 'cordillera'],
        ['palace', 'east'],
        ['warehouse', 'west']
    ]) {
        const shape = civicProfile({ role }, d, 1, culture);
        const peak = shape.sections.at(-1).z;
        silhouettes.add(peak);
        assert.equal(shape.mask(10, 6), Math.round(2 * peak));
        assert.ok(shape.mask(10, 6) > shape.mask(10, 2.2));
        const roof = [],
            fine = [],
            vertices = [];
        const ink = {
            stone: [55, 60, 62],
            timber: [20, 25, 30],
            walls: [[150, 130, 110]],
            roofs: [[115, 75, 48]],
            canvas: [[100, 80, 60]]
        };
        emitCivic(shape, {
            roof,
            fine,
            ink,
            probe: () => 42,
            vertex(p, z, c, mode, site) {
                assert.equal(site, 42);
                assert.ok(p[0] >= 2 && p[0] <= 18 && p[1] >= 2 && p[1] <= 10);
                assert.ok([...p, z, ...c, mode].every(Number.isFinite));
                return vertices.push(z) - 1;
            },
            face(list, ...idx) {
                list.push(...idx);
            },
            wall(a, b, hi, hj, base, c, site) {
                assert.equal(site, 42);
                assert.ok(hi > base && hj > base);
            }
        });
        assert.equal(Math.max(...vertices), peak);
        assert.ok(roof.length > 30);
    }
    assert.equal(silhouettes.size, 5);
    assert.deepEqual(d.parts, before);
});

test('V10 道路切口两侧门楼占地互不重叠，中心遮挡取自同一剖面', () => {
    for (const len of [6, 8, 23]) {
        const q = [0, -2, len, -2, len, 2, 0, 2];
        const a = gateProfile(q, false, 'west'),
            b = gateProfile(q, true, 'west');
        assert.ok(Math.max(...a.footprint.filter((_, i) => !(i % 2))) <= len / 2);
        assert.ok(Math.min(...b.footprint.filter((_, i) => !(i % 2))) >= len / 2);
        assert.equal(a.mask(a.x, a.y), b.mask(b.x, b.y));
        assert.ok(a.mask(a.x, a.y) > 30);
    }
});
