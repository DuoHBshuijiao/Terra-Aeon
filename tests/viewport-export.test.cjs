"use strict";
// 回归测试：当前视野高倍率导出与正常瓦片加载共用内存/磁盘缓存、图层覆盖不污染主地图、自由比例与中心点计算。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.join(__dirname, "..");

function makeFakeCanvas(w = 0, h = 0) {
    const ops = [];
    const ctx = {
        filter: "none",
        fillStyle: "",
        strokeStyle: "",
        lineWidth: 1,
        lineCap: "round",
        lineJoin: "round",
        globalAlpha: 1,
        globalCompositeOperation: "source-over",
        imageSmoothingEnabled: true,
        imageSmoothingQuality: "high",
        setTransform() {},
        save() {},
        restore() {},
        clearRect() {},
        fillRect() {},
        beginPath() {},
        rect() {},
        clip() {},
        moveTo() {},
        lineTo() {},
        stroke() {},
        fill() {},
        setLineDash() {},
        translate() {},
        rotate() {},
        scale() {},
        drawImage(img, ...args) { ops.push({ op: "drawImage", img, args }); },
        putImageData(data, x, y) { ops.push({ op: "putImageData", data, x, y }); },
        getImageData(_x, _y, width, height) { return { data: new Uint8ClampedArray(width * height * 4) }; },
        measureText(s) { return { width: String(s || "").length * 8 }; },
        fillText() {},
        strokeText() {}
    };
    return {
        width: w,
        height: h,
        _ops: ops,
        getContext() { return ctx; }
    };
}

function loadMapView() {
    const created = [];
    const document = {
        createElement(tag) {
            if (tag === "canvas") {
                const cv = makeFakeCanvas();
                created.push(cv);
                return cv;
            }
            return { addEventListener() {}, removeEventListener() {}, setAttribute() {}, style: {} };
        },
        getElementById() { return null; }
    };
    const G = {
        AtlasViewport: { android: false },
        Render: { analyticalTopics: new Set(["koppen", "biome", "soil", "pop"]) },
        MapIcons: { R0: { capital: 5, metro: 4, city: 3, town: 2, site: 2 }, portOf: () => false, drawCity() {}, drawWonder() {}, drawNatural() {} },
        MapDetail: class { reset() {} update() {} paint() {} release() {} constrain() {} },
        CompoMap: null,
        PoiRender: null,
        MagicMap: null,
        Timeline: null,
        Studio: null,
        DeepMap: null,
        devicePixelRatio: 1,
        matchMedia: () => ({ matches: false }),
        document
    };
    const sandbox = {
        console,
        window: G,
        document,
        Path2D: class { moveTo() {} lineTo() {} closePath() {} addPath() {} },
        ImageData: class { constructor(data, w, h) { this.data = data; this.width = w; this.height = h; } },
        matchMedia: G.matchMedia,
        requestAnimationFrame: () => 0,
        cancelAnimationFrame() {},
        performance: { now: () => 0 },
        setTimeout,
        clearTimeout
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(root, "site/engine/app/map.js"), "utf8"), sandbox);
    return { G, sandbox, created };
}

function makeTestMap(G) {
    const renderCalls = [];
    const diskMap = new Map();
    const tileStore = {
        prefix: "worldhash123",
        has: (k) => diskMap.has(k),
        read: async (k) => diskMap.get(k) || null,
        write: (k, pixels) => { diskMap.set(k, new Uint8ClampedArray(pixels)); }
    };
    const app = {
        tab: "geo",
        season: 0,
        aux: {
            elev: true, depth: true, lakes: true, snow: true, frost: false,
            coast: true, rivers: true, borders: false, nominal: false,
            roads: true, names: true, cities: true, landform: true,
            works: true, wonders: true, naturals: true, grid: false, polar: true,
            style: "default", gray: false, hum: "country", humA: 0
        },
        sx: { wind: false, pressure: false, currents: false, srivers: true },
        topic: () => "terrain",
        render(req, onStrip) {
            renderCalls.push(req);
            const buf = new Uint8ClampedArray(req.w * req.h * 4);
            buf.fill(42);
            onStrip({ y: 0, h: req.h, buf });
            const p = Promise.resolve();
            p.renderId = renderCalls.length;
            return p;
        },
        cancelRender() {}
    };
    const map = Object.create(G.MapView.prototype);
    map.cv = makeFakeCanvas(1024, 512);
    map.ctx = map.cv.getContext("2d");
    map.app = app;
    map.d = { W: 2048, H: 1024, cfg: { radius: 6371 }, works: [], cities: [], wonders: [], naturals: [] };
    map.W = 2048;
    map.H = 1024;
    map.vw = 1024;
    map.vh = 512;
    map.dpr = 1;
    map.view = { s: 2, x: -1024, y: -512 };
    map.gen = 1;
    map.surfaceEnabled = false;
    map.tiles = new Map();
    map.inflight = new Map();
    map.tilePins = new Set();
    map.tileLimit = 0;
    map.tileStore = tileStore;
    map.tex = makeFakeCanvas(2048, 1024);
    map.texKey = map.rasterKey();
    map.texDataKey = map.texKey;
    map.detail = { active: false, regionFade: false };
    map.paths = {
        cont: { sea: new G.MapView.prototype.newPath.constructor() },
        smallLakes: [null, null],
        borders: {},
        roads: { rail: null }
    };
    map.lineWest = 0;
    map.lineEast = 2048;
    map.renderOverlayPass = (ctx, ks, vs, drawTools) => {
        map._lastOverlayPass = {
            drawTools,
            aux: { ...map.app.aux },
            sx: { ...map.app.sx },
            vw: map.vw,
            vh: map.vh,
            dpr: map.dpr,
            view: { ...map.view },
            ks: ks.slice()
        };
    };
    map.drawDecor = () => {};
    return { map, app, renderCalls, diskMap };
}

test("高倍率导出复用正常瓦片缓存（内存+磁盘）并回填缓存供后续浏览共用", async () => {
    const { G } = loadMapView();
    const { map, renderCalls, diskMap } = makeTestMap(G);

    // 视野中心 (768, 384)，跨度 512x256，4x 放大 -> ow=2048, oh=1024 -> worldPx=8192 -> z=2
    const req = {
        cx: 768, cy: 384, spanW: 512, spanH: 256,
        ow: 2048, oh: 1024, logicalW: 1024, logicalH: 512,
        fitScale: 0.5, aux: { ...map.app.aux }, sx: { ...map.app.sx }
    };
    const preStats = map.tileCacheStats(
        { gx0: 512, gy0: 256, gx1: 1024, gy1: 512 },
        (req.ow / req.spanW) * map.W,
        req.aux
    );
    assert.equal(preStats.z, 2);
    assert.ok(preStats.unique > 0, "应需要 z=2 瓦片");

    // 预先放入 1 块内存瓦片 + 1 块磁盘瓦片，模拟正常浏览已缓存的瓦片
    const tiles = map.tilesForBounds(2, 512, 256, 1024, 512, false);
    const tMem = tiles[0];
    const tDisk = tiles[1];
    const kMem = map.tileKey(2, tMem.txm, tMem.ty);
    const kDisk = map.tileKey(2, tDisk.txm, tDisk.ty);
    map.tiles.set(kMem, { img: makeFakeCanvas(256, 256), mask: null, z: 2, txm: tMem.txm, ty: tMem.ty });
    const diskKey = map.tileStore.prefix + kDisk.slice(kDisk.indexOf(","));
    diskMap.set(diskKey, new Uint8ClampedArray(256 * 256 * 4).fill(99));

    const first = await map.renderViewportExport(req);
    assert.equal(first.stats.z, 2);
    assert.equal(first.stats.memHits, 1, "应命中 1 块内存瓦片");
    assert.equal(first.stats.diskHits, 1, "应命中 1 块磁盘瓦片");
    assert.equal(first.stats.rendered, first.stats.total - 2, "只渲染缺失瓦片");
    assert.equal(renderCalls.length, first.stats.rendered, "worker 调用次数应等于缺失瓦片数");

    // 新渲染的瓦片必须已回填到共享内存缓存与磁盘缓存，且键名与正常瓦片加载完全一致
    for (const t of tiles) {
        const key = map.tileKey(2, t.txm, t.ty);
        assert.ok(map.tiles.has(key), `共享内存缓存应包含 ${key}`);
    }
    assert.ok(diskMap.size >= first.stats.total - 1, "新渲染瓦片应写入共享 TileStore");

    // 再次导出同一范围（模拟重复导出或正常缩放浏览）：全部命中共享内存缓存，零重新渲染
    const callsBefore = renderCalls.length;
    const second = await map.renderViewportExport(req);
    assert.equal(second.stats.memHits, second.stats.total, "第二次应 100% 命中共享内存缓存");
    assert.equal(second.stats.rendered, 0, "第二次不应重复渲染任何瓦片");
    assert.equal(renderCalls.length, callsBefore, "worker 不应收到任何新请求");
});

test("图层设置仅影响导出、不污染主地图，仅开关矢量/注记层时 100% 复用瓦片缓存", async () => {
    const { G } = loadMapView();
    const { map, app, renderCalls } = makeTestMap(G);

    const baseReq = {
        cx: 768, cy: 384, spanW: 512, spanH: 256,
        ow: 2048, oh: 1024, logicalW: 1024, logicalH: 512,
        fitScale: 0.5, aux: { ...app.aux }, sx: { ...app.sx }
    };
    await map.renderViewportExport(baseReq);
    const callsAfterFirst = renderCalls.length;
    assert.ok(callsAfterFirst > 0);

    // 关闭城市/地名/道路，打开经纬线（纯矢量与注记图层）：rasterKey 不变，应 100% 命中缓存
    const vectorOnlyAux = { ...app.aux, cities: false, names: false, roads: false, grid: true };
    const resVec = await map.renderViewportExport({ ...baseReq, aux: vectorOnlyAux });
    assert.equal(resVec.stats.rendered, 0, "仅修改矢量与注记图层不应重渲瓦片");
    assert.equal(renderCalls.length, callsAfterFirst);
    assert.equal(map._lastOverlayPass.aux.cities, false);
    assert.equal(map._lastOverlayPass.aux.grid, true);
    assert.equal(map._lastOverlayPass.drawTools, false, "导出不应绘制交互工具");
    // 主地图状态保持不变
    assert.equal(app.aux.cities, true);
    assert.equal(app.aux.grid, false);
    assert.equal(map.vw, 1024);
    assert.equal(map.vh, 512);
    assert.equal(map.dpr, 1);

    // 关闭积雪（影响栅格的图层）：rasterKey 变化，单独渲染且不覆盖主地图设置
    const rasterChangedAux = { ...app.aux, snow: false };
    const resRaster = await map.renderViewportExport({ ...baseReq, aux: rasterChangedAux });
    assert.equal(resRaster.stats.rendered, resRaster.stats.total, "修改栅格图层应按新缓存键渲染");
    assert.equal(app.aux.snow, true, "主地图积雪开关不应被污染");
});

test("球面和墨卡托预览即时合成原专题符号，独立保护瓦片，导出仍取高清瓦片", async () => {
    const { G } = loadMapView();
    const { map, renderCalls } = makeTestMap(G);
    const req = {
        cx: 2047, cy: 384, spanW: 128, spanH: 64,
        ow: 512, oh: 256, logicalW: 512, logicalH: 256,
        fitScale: 0.5, aux: { roads: true }
    };
    const previous = map.view;
    const pins = map.exportPins = new Set(["export"]);
    const preview = await map.renderViewportExport({ ...req, planetView: true, previewOnly: true });
    assert.equal(preview.stats.z, 0);
    assert.equal(renderCalls.length, 0);
    assert.equal(map._lastOverlayPass.aux.roads, true);
    assert.deepEqual(Array.from(map._lastOverlayPass.ks), [0, 1]);
    assert.equal(map.view, previous);
    assert.equal(map.exportPins, pins);
    assert.equal(map.planetPins, undefined);
    const cached = makeFakeCanvas(256, 256);
    const tile = map.tilesForBounds(2, 1983, 352, 2111, 416, true)[0];
    map.tiles.set(map.tileKey(2, tile.txm, tile.ty), { img: cached, z: 2, txm: tile.txm, ty: tile.ty });
    const partial = await map.renderViewportExport({ ...req, planetView: true, previewOnly: true });
    assert.equal(partial.stats.memHits, 1);
    assert.equal(renderCalls.length, 0);
    assert.ok(partial.canvas._ops.some(op => op.img === cached));
    assert.equal(map.exportPins, pins);
    const full = await map.renderViewportExport(req);
    assert.equal(full.stats.z, 2);
    assert.ok(full.stats.rendered > 0);
    assert.equal(map.exportPins, pins);
});
