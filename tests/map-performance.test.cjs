const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function load(script) {
    const G = { Noise: {}, MapIcons: {}, AtlasViewport: { android: true } };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../site/engine', script), 'utf8'),
        { window: G, self: G });
    return G;
}

test('visible tiles switch resolution together and retain pinned fallback', () => {
    const map = Object.create(load('app/map.js').MapView.prototype);
    map.visibleTiles = () => [{ txm: 0, ty: 0 }, { txm: 1, ty: 0 }];
    map.tileKey = (z, x) => z + '/' + x;
    map.tiles = new Map(['1/0', '1/1', '2/0'].map(k => [k, { img: { width: 32 } }]));
    assert.equal(map.completeLevel(2), 1);
    map.tilePins = new Set(map.tiles.keys());
    map.tileLimit = 2;
    map.trimTiles();
    assert.equal(map.tiles.size, 3);
    map.tiles.set('2/1', {});
    assert.equal(map.completeLevel(2), 2);
    map.tilePins = new Set(['2/0', '2/1']);
    map.trimTiles();
    assert.equal(map.tiles.size, 2);
    const cancelled = [];
    map.app = { cancelRender: id => cancelled.push(id) };
    const canvas = { width: 256 };
    map.inflight = new Map([['disk', { img: canvas }], ['worker', { id: 7 }]]);
    map.cancelTiles();
    assert.deepEqual(cancelled, [7]);
    assert.equal(canvas.width, 0);
    assert.equal(map.inflight.size, 0);
    map.deferRaster = true;
    map.d = {};
    map.refreshRaster();
    map.updateTiles();
});

test('quadtree tile fallback draws ready exact tiles, ancestor crops on zoom-in/pan, and child quadrants on zoom-out', () => {
    const G = {
        Noise: {},
        MapIcons: {},
        AtlasViewport: { android: false },
        matchMedia: () => ({ matches: false }),
        performance: { now: () => 1000 }
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../site/engine/app/map.js'), 'utf8'),
        { window: G, self: G, matchMedia: G.matchMedia, performance: G.performance });
    const map = Object.create(G.MapView.prototype);
    map.d = { W: 2048, H: 1024 };
    map.W = 2048;
    map.H = 1024;
    map.vw = 512;
    map.vh = 256;
    map.dpr = 1;
    map.texKey = 'terrain';
    map.texDataKey = 'terrain';
    map.tex = { width: 2048, height: 1024 };
    map.detail = { active: false, opaque: false };
    // z = 2: g = 0.25, span = 64, screenWorldPx = 2048 * 4 = 8192 -> view.s = 4
    map.view = { s: 4, x: 0, y: 0 };
    assert.equal(map.tileZoom(), 2);

    // 放入 1 块 z=2 精确瓦片 (0,0)、1 块 z=1 祖先瓦片 (0,0) 覆盖 (1,0)，以及 (1,0) 下的 1 块更高清 z=3 子瓦片 (2,0)
    const exactImg = { tag: 'z2-0-0', width: 256, height: 256 };
    const ancImg = { tag: 'z1-0-0', width: 256, height: 256 };
    const childImg = { tag: 'z3-2-0', width: 256, height: 256 };
    map.tiles = new Map([
        [map.tileKey(2, 0, 0), { img: exactImg }],
        [map.tileKey(1, 0, 0), { img: ancImg }],
        [map.tileKey(3, 2, 0), { img: childImg }]
    ]);

    const calls = [];
    const ctx = {
        setTransform() {},
        clearRect() {},
        drawImage(...args) { calls.push(args); }
    };
    map.drawTiles(ctx, [0], false);

    // (2,0,0) 精确命中 1:1 绘制
    assert.ok(calls.some(a => a[0] === exactImg && a.length === 5 && a[1] === 0 && a[2] === 0 && a[3] === 256 && a[4] === 256),
        '已就绪的当前层级高清瓦片应立即上屏，无需等待整屏其余瓦片全部完成');
    // (2,1,0) 缺失时先由祖先 (1,0,0) 右上子块 [128,0,128,128] 裁剪兜底，再叠加更高清子瓦片 (3,2,0) 到其左上象限 [256,0,128,128]
    assert.ok(calls.some(a => a[0] === ancImg && a.length === 9 && a[1] === 128 && a[2] === 0 && a[3] === 128 && a[4] === 128 && a[5] === 256 && a[6] === 0),
        '缺失瓦片应向上回退裁剪最近祖先瓦片，避免平移或放大时退回 z=0 模糊底图');
    assert.ok(calls.some(a => a[0] === childImg && a.length === 5 && a[1] === 256 && a[2] === 0 && a[3] === 128 && a[4] === 128),
        '缩小时应向下采样复用已缓存的更高清子瓦片');

    // Pin 保护：正在充当回退的祖先与子孙瓦片不得在 trimTiles 时被淘汰
    const missing = map.visibleTiles(2, false).filter(t => !map.tiles.has(map.tileKey(2, t.txm, t.ty)));
    const pins = new Set([map.tileKey(2, 0, 0)]);
    map.collectFallbackPins(2, missing, pins);
    assert.ok(pins.has(map.tileKey(1, 0, 0)));
    assert.ok(pins.has(map.tileKey(3, 2, 0)));
});

test('tileZoom uses actual ready preview resolution before full overview arrives', () => {
    const map = Object.create(load('app/map.js').MapView.prototype);
    map.d = { W: 2048, H: 1024 };
    map.W = 2048;
    map.H = 1024;
    map.dpr = 1;
    map.detail = { active: false };
    map.fullOverviewWidth = 3072;
    map.texKey = 'k1';
    map.texDataKey = '';
    map.overviewPreviews = new Map([['k1', { width: 768, height: 384 }]]);
    // screenWorldPx = 1.4 * 2048 = 2867 < 3072，但当前实际就绪底图仅有 768px 预览帧，必须激活 z=1 瓦片而非返回 0
    map.view = { s: 1.4, x: 0, y: 0 };
    assert.equal(map.tileZoom(), 1);
    // 完整 3072 overview 就绪后，同一视口不再需要额外瓦片
    map.tex = { width: 3072, height: 1536 };
    map.texDataKey = 'k1';
    assert.equal(map.tileZoom(), 0);
});

test('bridge deduplication across row boundaries preserves road priority', () => {
    const { Society } = load('core/society.js');
    const rivers = { offs: [0, 2], pts: [2, 0, 4, 0, 0, 0, 0, 2, 3, 4, 0, 0, 0, 0] };
    const bridges = Society.roadBridges({ W: 16 }, { qth: 1, rivers }, {
        trunk: [[1, .9, 3, .9]], regional: [[1, 1.1, 3, 1.1]], local: [[1, 1.8, 3, 1.8]]
    });
    assert.deepEqual(Array.from(bridges, b => b[3]), [0, 2]);
});

test('geography round trips reuse full overviews and keyed tiles, but never promote previews', () => {
    const G = { Noise: {}, MapIcons: {}, AtlasViewport: { android: true } };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../site/engine/app/map.js'), 'utf8'), {
        window: G, self: G, ImageData: class {},
        document: { createElement: () => ({ getContext: () => ({ putImageData() {} }) }) },
    });
    let receive;
    const map = Object.create(G.MapView.prototype);
    let key = 'koppen';
    const requests = [];
    const terrain = { width: 1024, height: 512 };
    const tile = { img: { width: 256 } };
    Object.assign(map, {
        d: {}, W: 1088, vw: 1200, tex: terrain, texKey: 'terrain', texDataKey: 'terrain',
        overviewReusable: true, overviewPreviews: new Map(), tiles: new Map([['terrain|1|0|0', tile]]),
        rasterKey: () => key, rasterTopic: () => key,
        overviewLayout: () => ({ base: 1024, first: { w: 512 } }),
        draw() {}, updateTiles() {},
        app: {
            auxObj: () => ({}),
            render(opts, callback) {
                receive = callback;
                requests.push(opts.topic);
                return { renderId: requests.length, then() {} };
            },
        },
    });
    for (key of ['koppen', 'biome']) {
        map.retainPreview(key, { width: 1024, height: 512 });
        map.refreshRaster();
        assert.equal(requests.at(-1), key);
        receive({ w: 1024, h: 512 });
        map.textureRequest = null;
    }
    for (key of ['terrain', 'koppen', 'biome', 'terrain']) {
        map.refreshRaster();
        assert.equal(map.texDataKey, key);
    }
    assert.deepEqual(requests, ['koppen', 'biome']);
    assert.equal(map.tex, terrain);
    assert.equal(map.tiles.get('terrain|1|0|0'), tile);
    G.Studio = { isOpen: true };
    key = 'studio';
    map.refreshRaster();
    assert.equal(tile.img.width, 0);
    assert.equal(map.tiles.size, 0);
});

test('a pending full overview suppresses redundant tile work only while it covers the viewport', () => {
    const map = Object.create(load('app/map.js').MapView.prototype);
    Object.assign(map, {
        d: {}, W: 1088, H: 544, vw: 1024, vh: 680, dpr: 1, detail: {}, view: { x: 0, y: 0, s: 1 },
        texKey: 'koppen', texDataKey: 'terrain', textureRequest: 1, fullOverviewWidth: 1088,
        overviewPreviews: new Map([['koppen', { width: 512 }]]), draw() {}, pump() {},
    });
    assert.equal(map.tileZoom(), 1);
    map.updateTiles();
    assert.equal(map.queue.length, 0);
    map.view.s = 4;
    map.updateTiles();
    assert.ok(map.queue.length > 0);
});

test('overview eviction releases the least recently used pixels within budget', () => {
    const map = Object.create(load('app/map.js').MapView.prototype);
    map.overviewPreviews = new Map();
    const first = { width: 2048, height: 1024 };
    map.retainPreview('terrain', first);
    map.retainPreview('koppen', { width: 2048, height: 1024 });
    map.retainPreview('biome', { width: 2048, height: 1024 });
    assert.equal(first.width, 0);
    assert.deepEqual([...map.overviewPreviews.keys()], ['koppen', 'biome']);
});

test('viewport PNG captures the current canvas once and protects against stale topic downloads', () => {
    let click, encode, saved, count = 0;
    class Canvas {
        width = 1600;
        height = 900;
        toBlob(callback, type) {
            assert.equal(type, 'image/png');
            count++;
            encode = callback;
        }
    }
    const app = { data: {}, map: { waitingOverview: true }, topic: () => 'stemp', season: 1 };
    const elements = {
        saveViewport: { addEventListener(event, handler) { if (event === 'click') click = handler; } },
        map: new Canvas(),
        worldName: { textContent: '海/陆' },
    };
    const document = {
        getElementById: id => elements[id],
        body: { append() {} },
        createElement(tag) {
            assert.equal(tag, 'a');
            return { click() { saved = this.download; }, remove() {} };
        },
    };
    const win = { app };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../site/engine/app/export-studio.js'), 'utf8'), {
        window: win, document, HTMLCanvasElement: Canvas, URL, TextEncoder, setTimeout: fn => fn(),
    });
    assert.equal(typeof click, 'function');
    const quickSave = win.ExportStudio.saveViewport;
    quickSave();
    assert.equal(count, 0);
    app.map.waitingOverview = false;
    quickSave();
    quickSave();
    assert.equal(count, 1);
    encode(null);
    quickSave();
    app.season = 2;
    encode(new Blob());
    assert.equal(saved, '海_陆-气温 · 夏至-当前视野.png');
});

test('无地点时普通地图可以放大至每公里 100 像素，并使用高分辨率瓦片', () => {
    const map = Object.create(load('app/map.js').MapView.prototype);
    const detail = Object.create(load('app/map-detail.js').MapDetail.prototype);
    Object.assign(map, {
        detail, d: {}, app: {}, view: { s: 48 }, W: 1088, dpr: 1,
        kmPerGrid: 40000 / 1088, fitScale: () => 1
    });
    detail.map = map;
    detail.pick = () => null;
    for (const tool of ['info', 'measure']) {
        map.app.tool = tool;
        map.view.s = 48;
        map.view.s = detail.scale(1e6, 300, 200);
        assert.equal(map.view.s / map.kmPerGrid, 100);
        assert.equal(map.tileZoom(), 11);
        assert.equal(detail.scale(50, 300, 200), 50);
        assert.equal(detail.scale(1e6, 300, 200), map.view.s);
    }
});
