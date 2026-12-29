'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

class Path {
    points = [];
    moveTo(x, y) {
        this.points.push([x, y]);
    }
    lineTo(x, y) {
        this.points.push([x, y]);
    }
    closePath() {}
    arc() {}
}
const env = { performance, Path2D: Path };
env.self = env;
env.window = env;
vm.runInNewContext(fs.readFileSync(require.resolve('../site/engine/town/town-view.js'), 'utf8'), env);

function town(labels) {
    const fills = new Map(),
        transforms = [];
    const ctx = {
        globalAlpha: 1,
        fill: (path) => fills.set(path, ctx.globalAlpha),
        measureText: (text) => ({ width: text.length * 12 }),
        setTransform: (...matrix) => transforms.push(matrix),
        save() {},
        restore() {},
        fillRect() {},
        clip() {},
        stroke() {},
        translate() {},
        rotate() {},
        setLineDash() {},
        strokeText() {},
        fillText() {},
        drawImage() {}
    };
    const renderer = env.TownView.createRenderer({ width: 1600, height: 1200, getContext: () => ctx });
    renderer.sk = {
        half: 2000,
        terrainImage: {},
        landscape: {},
        params: { wall: 1 },
        labels,
        city: {},
        boats: [],
        blocks: [{}]
    };
    renderer.groundArt = { wood: '#234', leaf: '#345', park: '#456' };
    renderer.P = {
        rural: [{ left: 0, right: 1, top: 0, bottom: 1, trees: {}, treeSh: {}, treeHi: {}, fields: [] }],
        wonderQuarters: [],
        roadBands: [],
        creeks: [],
        shore: [],
        bridgeJoints: [],
        bridges: [],
        docks: { mole: {}, timber: {}, stone: {} },
        mass: []
    };
    return { renderer, fills, transforms };
}

const camera = { w: 800, h: 600, dpr: 2, cx: -30, cy: 5, s: 1.25 };
test('城市实景的地标、街名和命中框与街屋锚点共用一次纬度投影', () => {
    const landmark = { kind: 'landmark', text: '北市仓', x: 65, y: 25 };
    const street = { kind: 'street', text: '西斜街', x: -95, y: -51, ang: Math.PI / 4, len: 180, cls: 0 };
    const { renderer, transforms } = town([landmark, street]);
    for (const stretch of [1.5, 0.65, undefined]) {
        transforms.length = 0;
        renderer.draw({ ...camera, stretch });
        const [sx, , , sy, x0, y0] = transforms[1];
        assert.equal(sx, camera.s * camera.dpr * (stretch || 1));
        assert.equal(renderer.labelHits.length, 2);
        for (const item of [landmark, street]) {
            const x = (x0 + sx * item.x) / camera.dpr,
                y = (y0 + sy * item.y) / camera.dpr;
            const hit = renderer.labelAt(x, y);
            assert.equal(hit?.l, item);
            assert.ok(Math.abs((hit.x0 + hit.x1) / 2 - x) < 1e-7);
            if (item === street) assert.ok(Math.abs(hit.ang - Math.atan2(sy, sx)) < 1e-7);
        }
    }
});

test('街名的容纳宽度按街道切线计算，竖街不借用横向展宽', () => {
    const road = (x, ang) => ({ kind: 'street', text: '西斜街', x, y: 3, ang, len: 32, cls: 0 });
    const horizontal = road(-100, 0),
        vertical = road(100, Math.PI / 2);
    const { renderer } = town([horizontal, vertical]);
    renderer.draw({ ...camera, stretch: 2 });
    assert.equal(renderer.labelHits.length, 1);
    assert.equal(renderer.labelHits[0].l, horizontal);
    renderer.draw({ ...camera, stretch: 1 });
    assert.equal(renderer.labelHits.length, 0);
});

test('世界底图透明时城郊树冠与树影随地面分辨率渐显', () => {
    const { renderer, fills } = town([]);
    renderer.onAtlas = true;
    const tile = renderer.P.rural[0];
    for (const s of [0.04, 0.16, 0.5]) {
        fills.clear();
        renderer.draw({ ...camera, s, stretch: 1.4 });
        const alpha = fills.get(tile.trees) || 0;
        assert.equal(alpha, fills.get(tile.treeSh) || 0);
        if (s === 0.04) assert.equal(alpha, 0);
        if (s === 0.16) assert.ok(alpha > 0 && alpha < 1);
        if (s === 0.5) {
            assert.equal(alpha, 1);
            assert.ok(fills.get(tile.treeHi) > 0);
        }
    }
});

test('市场锥棚按四个坡面着色，临街遮阳棚从门沿伸向街道', () => {
    const { renderer } = town([]);
    renderer.addDetail({
        id: 0,
        partBld: [],
        lotOff: [],
        yardKind: [],
        walls: [],
        trees: [],
        lanes: [],
        doors: [5, 3, 0, 2],
        shopDoors: [0],
        stalls: [-2, -2, 2, -2, 2, 2, -2, 2]
    });
    const { roofs, awnings, seams, shadow } = renderer.blocks.get(0);
    const facets = [...roofs.values()].flatMap((path) => path.points);
    assert.equal(facets.length, 12);
    assert.equal(facets.filter(([x, y]) => x === 0 && y === 0).length, 4);
    assert.equal(seams.points.filter(([x, y]) => x === 0 && y === 0).length, 4);
    assert.ok(shadow.points.some(([x, y]) => x > 2 && y > 2));
    const [color, path] = [...awnings][0];
    assert.ok([...roofs.keys()].every((key) => key.startsWith(color + '|')));
    assert.equal(Math.max(...path.points.map((p) => p[1])), 3);
    assert.equal(Math.min(...path.points.map((p) => p[1])), 3 - 1.85);
});

test('非中东平顶近看显出内缘，院地垄线只画在树冠下面', () => {
    const { renderer } = town([]);
    const order = [];
    renderer.ctx.fill = renderer.ctx.stroke = (path) => order.push(path);
    renderer.visibleIds = () => [0];
    renderer.addDetail({
        id: 0,
        buildings: 1,
        partBld: [0],
        parts: Float32Array.of(0, 0, 10, 0, 10, 8, 0, 8),
        partRoof: [2],
        partTone: [0],
        partH: [1],
        lotOff: [],
        yardKind: [0],
        yards: [10, 0, 20, 0, 20, 8, 10, 8],
        walls: [],
        trees: [15, 3, 1],
        lanes: [],
        doors: [],
        stalls: []
    });
    const { trees, treeHi, furrows, parapet, texture } = renderer.blocks.get(0);
    renderer.draw({ ...camera, s: 0.5 });
    assert.ok(!order.includes(parapet));
    order.length = 0;
    renderer.draw({ ...camera, s: 4 });
    assert.ok(order.includes(parapet));
    assert.ok(order.includes(furrows) && furrows.points.length > 0);
    assert.ok(order.lastIndexOf(furrows) < order.indexOf(trees));
    assert.ok(order.indexOf(trees) < order.indexOf(treeHi));
    assert.equal(texture.points.length, 0);
});
