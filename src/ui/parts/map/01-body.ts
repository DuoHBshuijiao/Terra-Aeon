declare namespace MapView { let drawCurrentPaths: any; let drawWindArrows: any; let drawPressureMarks: any; let sampleCurve: any; let HER_COL: any; let HER_ICON: any; let herKey: any; let herSvg: any; let LEVELS: any; let levelOf: any; }
    'use strict';
    const SANS = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif', SERIFMap = '"Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", "Noto Serif CJK SC", "SimSun", serif';
    let FONT: string = SERIFMap; // 默认注记用宋体，与界面的古籍风格一致；“现代”风格用黑体
    // 地图风格（矢量部分）：线条与注记统一换色（canvas 滤镜），古典与水墨用宋体
    const VSTYLE: Record<string, { filter: string; bg: string; coast?: string; font?: string; river?: string; political?: boolean }> = { default: { filter: 'none', bg: '#e8f3f7', coast: 'rgba(110,150,185,.2)' }, antique: { filter: 'sepia(0.85) saturate(1.15) brightness(0.92)', font: SERIFMap, bg: '#e8dcc0' }, modern: { filter: 'none', font: SANS, bg: '#f7f8f7', river: '#82afea', coast: 'rgba(116,159,209,.18)' },
        nautical: { filter: 'saturate(0.55) brightness(0.85)', font: SERIFMap, bg: '#f4f0e4' }, blueprint: { filter: 'grayscale(1) invert(1) brightness(1.6)', bg: '#0f2f5a' },
        ink: { filter: 'grayscale(1) contrast(1.25) brightness(0.8)', font: SERIFMap, bg: '#f2efe8' }, night: { filter: 'invert(0.9) hue-rotate(180deg) saturate(1.2)', bg: '#0b1422' },
        political: { filter: 'none', bg: '#cfe9f6', political: true } };
    G.MAP_STYLES = VSTYLE;
    // 屏幕尺度分级：与原版相同的阈值
    const LEVELS: readonly string[] = ['world', 'region', 'local', 'detail'];
    const AREA_MAJOR: Record<string, number> = { plain: 900, plateau: 450, basin: 40 }; // 全图即显示的大片地貌（半格数）
    const PHONE_W = (w: number) => w < 600;
    const touchDisplay = G.AtlasViewport.android || matchMedia('(hover: none), (pointer: coarse)').matches;
    const reducedMotionMap = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : { matches:false };
    const compactRaster = (width: number) => touchDisplay || width < 700;
    const cityIconBox = (x: number, y: number, r: number, port: boolean, hasHoly: boolean, hasWonderPip: boolean): [number, number, number, number] => [
        x - r - (hasHoly ? 9 : 1),
        y - r - (hasHoly || hasWonderPip ? 9 : 1),
        x + r + (hasWonderPip ? 8 : 1),
        y + r + 1 + (port ? 10 : 0)
    ];
    const levelOf = (ratio: number) => ratio < 2.5 ? 0 : ratio < 7 ? 1 : ratio < 18 ? 2 : 3;
    // CSS 像素。底图的起伏和设色越强，越需要一层很淡的衬线。
    const roadInk: [string, number, number, string, string][] = [
        ['local',    7,   .84, '#aa783e', '#edb455'],
        ['regional', 2.5, 1.42, '#cc6725', '#f59c32'],
        ['trunk',    2.5, 2.05, '#ad411a', '#ec731e']
    ];
    MapView.roadStrokes = (zr: number, light: boolean) => {
        const weight = Math.max(.74, Math.min(1.22, 1 + .14 * Math.log2(zr / 10)));
        const beds: { key: string; color: string; width: number; alpha: number }[] = [], lines: { key: string; color: string; width: number; alpha: number }[] = [];
        for (const [key, min, size, color, amber] of roadInk) {
            if (zr < min) continue;
            const width = size * weight * (light ? .82 : 1);
            const alpha = Math.min(1, .58 + 1.6 * (zr / min - 1));
            if (!light) beds.push({ key, color: 'rgba(255,250,226,.62)', width: width + .96, alpha });
            lines.push({ key, color: light ? amber : color, width, alpha });
        }
        // 路口处先画所有衬线，避免干道的浅边把支路截断。
        return beds.concat(lines);
    };
    const bridgeVisible = (imp: number, lv: number) => [1, 2, 3][imp] <= lv;
    // 以国家为主题的人文专题：国名、省界、部族名属于专题本身；其余专题（文明、语言、宗教、人口……）只写自己的类别，国名要打开“国界与国名”才显示
    const POLITICAL_TOPIC: Record<string, number> = { country: 1, govern: 1, province: 1, heritage: 1 };
    G.POLITICAL_TOPIC = POLITICAL_TOPIC;
    function MapView(this: any, canvas: HTMLCanvasElement, app: any) {
        this.cv = canvas;
        this.ctx = canvas.getContext('2d');
        this.app = app;
        this.view = { s: 1, x: 0, y: 0 };
        this.dpr = 1;
        this.vw = 0;
        this.vh = 0;
        this.tex = null;
        this.texKey = '';
        this.texDataKey = '';
        this.surfaceEnabled = false;
        this.frame = null;
        this.frameTimer = 0;
        this.frameSeq = 0;
        this.tiles = new Map();
        this.inflight = new Map();
        this.queue = [];
        this.wantZ = 0;
        this.displayZ = 0;
        this.tileLimit = 0;
        this.tilePins = new Set();
        this.pendingLevels = new Map();
        this.tileDrawTimer = 0;
        this.lastTileDrawAt = 0;
        this.lastTileScheduleAt = 0;
        this.tileTimer = 0;
        this.settleTimer = 0;
        this.paths = null;
        this.overlayCacheCanvas = null;
        this.overlayCacheKey = '';
        this.overlayCacheStaticKey = '';
        this.overlayCacheView = null;
        this.overlayCachePaths = null;
        this.overlayCacheData = null;
        this.overlayDataVersion = 0;
        this.isDragging = false;
        this.fitted = false;
        this.detail = new G.MapDetail(this);
        this.bindInput();
        if (G.document?.querySelector?.('meta[name="planet-storage"][content="desktop"]'))
            watchMapMemory(this);
    }
    const MP = MapView.prototype;
    MP.level = function (this: { zoomRel(): number }) { return levelOf(this.zoomRel()); };
    // 三个空间共用同一套行政区划笔触。传入已按当前视口裁剪过的路径。
    MP.strokeProvinces = function (c: CanvasRenderingContext2D, px: number, province: Path2D) {
        c.setLineDash([3 * px, 2.5 * px]);
        c.strokeStyle = 'rgba(70,60,55,.42)';
        c.lineWidth = 0.8 * px;
        c.stroke(province);
        c.setLineDash([]);
    };
    MP.strokeCountries = function (c: CanvasRenderingContext2D, px: number, country: Path2D, frontier: Path2D) {
        c.strokeStyle = 'rgba(255,255,255,.5)';
        c.lineWidth = 2 * px;
        c.stroke(country);
        c.strokeStyle = 'rgba(78,78,92,.85)';
        c.lineWidth = 0.9 * px;
        c.stroke(country);
        c.setLineDash([3 * px, 2.5 * px]);
        c.strokeStyle = 'rgba(96,96,110,.6)';
        c.lineWidth = 0.8 * px;
        c.stroke(frontier);
        c.setLineDash([]);
    };
    // ---------- 视口裁剪的矢量路径 ----------
    // 全图矢量（河流、国界、道路……）按子路径包围盒分进 32×16 个桶。放大后只把视口附近的桶拼成一条路径来描：
    // 每条子路径整条保留，同一图层仍是一次描边（虚线相位、半透明叠加与原先一致），只是不再让光栅化处理视野外的成千上万段线。
    // 仍是 Path2D 子类：需要整幅路径的地方（球体纹理、缩略图）照常直接使用。
    interface MapSPathSub {
        pts: number[];
        closed: boolean;
        x0: number;
        y0: number;
        x1: number;
        y1: number;
    }
    interface MapSPathBin {
        p: Path2D;
        x0: number;
        y0: number;
        x1: number;
        y1: number;
    }
    interface MapSPathInstance extends Path2D {
        _view(x0: number, y0: number, x1: number, y1: number): Path2D;
    }
    const BIN_X = 32, BIN_Y = 16;
    let SPath: (new (W: number, H: number) => MapSPathInstance) | null = null;
    try {
        SPath = class extends Path2D {
            declare _W: number;
            declare _H: number;
            declare _subs: MapSPathSub[] | null;
            declare _cur: MapSPathSub | null;
            declare _bins: MapSPathBin[] | null;
            declare _views: MapSPathBin[];
            constructor(W: number, H: number) { super(); this._W = W; this._H = H; this._subs = []; this._cur = null; this._bins = null; this._views = []; }
            override moveTo(x: number, y: number): void { super.moveTo(x, y); if (this._bins)
                return; this._cur = { pts: [x, y], closed: false, x0: x, y0: y, x1: x, y1: y }; this._subs!.push(this._cur); }
            override lineTo(x: number, y: number): void { super.lineTo(x, y); const s = this._cur; if (!s || this._bins)
                return; s.pts.push(x, y); if (x < s.x0)
                s.x0 = x;
            else if (x > s.x1)
                s.x1 = x; if (y < s.y0)
                s.y0 = y;
            else if (y > s.y1)
                s.y1 = y; }
            override closePath(): void { super.closePath(); if (this._cur && !this._bins)
                this._cur.closed = true; }
            _finalize(): void {
                const bins = new Map<number, MapSPathBin>(), bw = this._W / BIN_X, bh = this._H / BIN_Y;
                for (const sp of this._subs || []) {
                    const bx = Math.floor((sp.x0 + sp.x1) / 2 / bw), by = Math.max(0, Math.min(BIN_Y - 1, Math.floor((sp.y0 + sp.y1) / 2 / bh))), key = by * 4096 + bx + 2048;
                    let b = bins.get(key);
                    if (!b)
                        bins.set(key, b = { p: new Path2D(), x0: sp.x0, y0: sp.y0, x1: sp.x1, y1: sp.y1 });
                    const a = sp.pts;
                    b.p.moveTo(a[0], a[1]);
                    for (let k = 2; k < a.length; k += 2)
                        b.p.lineTo(a[k], a[k + 1]);
                    if (sp.closed)
                        b.p.closePath();
                    if (sp.x0 < b.x0)
                        b.x0 = sp.x0;
                    if (sp.x1 > b.x1)
                        b.x1 = sp.x1;
                    if (sp.y0 < b.y0)
                        b.y0 = sp.y0;
                    if (sp.y1 > b.y1)
                        b.y1 = sp.y1;
                }
                this._bins = [...bins.values()];
                this._subs = null;
                this._cur = null;
            }
            // 当前副本的可见范围（格坐标）→ 视口附近子路径拼成的路径；视野占全图近半时直接用整幅
            _view(x0: number, y0: number, x1: number, y1: number): Path2D {
                if (x1 - x0 >= this._W * 0.45)
                    return this;
                if (!this._bins)
                    this._finalize();
                const mx = (x1 - x0) * 0.06, my = (y1 - y0) * 0.06;
                for (const v of this._views)
                    if (v.x0 <= x0 - mx && v.x1 >= x1 + mx && v.y0 <= y0 - my && v.y1 >= y1 + my)
                        return v.p;
                const px = (x1 - x0) * 0.35, py = (y1 - y0) * 0.35, w: MapSPathBin = { x0: x0 - px, y0: y0 - py, x1: x1 + px, y1: y1 + py, p: new Path2D() };
                for (const b of this._bins!)
                    if (b.x0 <= w.x1 && b.x1 >= w.x0 && b.y0 <= w.y1 && b.y1 >= w.y0)
                        w.p.addPath(b.p);
                this._views.unshift(w);
                if (this._views.length > 3)
                    this._views.pop();
                return w.p;
            }
        };
        new SPath(2, 1).moveTo(0, 0);
    }
    catch (_e: unknown) {
        SPath = null;
    }
    MP.newPath = function (this: { W: number; H: number }) { return SPath ? new SPath(this.W, this.H) : new Path2D(); };
    interface MapTileCoord {
        z: number;
        tx: number;
        ty: number;
        txm: number;
        d: number;
    }
    interface MapTileResource {
        width: number;
        height: number;
        close?: () => void;
    }
    interface MapTileEntry {
        img: (CanvasImageSource & MapTileResource) | null;
        mask?: (CanvasImageSource & MapTileResource) | null;
        id?: number;
        z?: number;
        txm?: number;
        ty?: number;
    }
    interface MapTileStripMsg {
        y?: number;
        h?: number;
        buf: Uint8Array | Uint8ClampedArray;
        mask?: Uint8Array | Uint8ClampedArray;
    }
    const MAP_MIB = 1024 * 1024;
    type MapPressure = 'normal' | 'low' | 'critical';
    interface MapMemoryPolicy {
        memoryTotalBytes: number;
        memoryAvailableBytes: number;
        limitBytes: number;
        pressure: MapPressure;
    }
    interface MapPreviewOwner {
        vw: number;
        texKey: string;
        texDataKey: string;
        overviewPreviews: Map<string, HTMLCanvasElement>;
        memoryPolicy?: MapMemoryPolicy;
    }
    interface MapMemoryOwner extends MapPreviewOwner {
        tiles: Map<string, MapTileEntry>;
        tileLimit: number;
        surfaceEnabled: boolean;
        overlayCacheCanvas: HTMLCanvasElement | null;
        overlayCachePaths: unknown;
        overlayCacheData: unknown;
        trimTiles(): void;
        app: { call?(type: string, payload: { limitBytes: number }): Promise<unknown> };
    }
    // 只核算可重建缓存。视口、导出正在使用的图块保持锁定，切换后再按新额度淘汰。
    function tileCapacityMap(view: { vw: number; surfaceEnabled: boolean; memoryPolicy?: MapMemoryPolicy }): number {
        const compact = compactRaster(view.vw);
        const original = compact
            ? (G.AtlasViewport.android ? (view.surfaceEnabled ? 48 : 80) : (view.surfaceEnabled ? 96 : 160))
            : 512;
        if (!view.memoryPolicy) return original;
        const perTile = TILE * TILE * (view.surfaceEnabled ? 8 : 4);
        const capacity = Math.floor(Math.min(1024 * MAP_MIB, view.memoryPolicy.limitBytes * 3 / 8) / perTile);
        return compact ? Math.min(capacity, original) : capacity;
    }
    function limitMapJobs(policy: MapMemoryPolicy | undefined, count: number): number {
        return policy?.pressure === 'critical' ? 1 : policy?.pressure === 'low' ? Math.min(count, 2) : count;
    }
    function trimMapPreviews(view: MapPreviewOwner): void {
        const cache = view.overviewPreviews;
        if (!cache?.size) return;
        const limit = view.memoryPolicy ? Math.min(256 * MAP_MIB, view.memoryPolicy.limitBytes / 8) : 64 * MAP_MIB;
        const budget = compactRaster(view.vw) ? Math.min(limit, 16 * MAP_MIB) : limit;
        let bytes = 0;
        for (const image of cache.values()) bytes += image.width * image.height * 4;
        for (const [key, image] of cache) {
            if (bytes <= budget || (!view.memoryPolicy && cache.size === 1)) break;
            if (view.texKey === key && view.texDataKey !== key) continue;
            bytes -= image.width * image.height * 4;
            cache.delete(key);
            image.width = image.height = 0;
        }
    }
    function sendMapBudget(view: MapMemoryOwner): void {
        if (view.memoryPolicy)
            view.app.call?.('mapCacheBudget', { limitBytes: view.memoryPolicy.limitBytes }).catch(() => {});
    }
    function watchMapMemory(view: MapMemoryOwner): void {
        let recovery = 0;
        const sample = async (): Promise<void> => {
            try {
                const response = await fetch('/__planet_data__/cache/memory', {
                    cache: 'no-store', signal: AbortSignal.timeout(4000)
                });
                if (!response.ok) { recovery = 0; return; }
                const data: unknown = await response.json();
                if (!data || typeof data !== 'object' || !('memoryTotalBytes' in data) || !('memoryAvailableBytes' in data)) {
                    recovery = 0;
                    return;
                }
                const { memoryTotalBytes: total, memoryAvailableBytes: free } = data;
                if (typeof total !== 'number' || !Number.isSafeInteger(total) || total <= 0 ||
                    typeof free !== 'number' || !Number.isSafeInteger(free) || free < 0 || free > total) {
                    recovery = 0;
                    return;
                }
                // Windows 报告可用物理内存总量，预留给硬件的部分会让 32 GiB 机器略低于标称值。
                const gib = 1024 * MAP_MIB;
                const target = (total >= 48 * gib ? 4096 : total >= 24 * gib ? 2048 : total >= 12 * gib ? 512 : 256) * MAP_MIB;
                const critical = Math.max(gib, Math.min(2 * gib, total / 16));
                const old = view.memoryPolicy;
                let pressure: MapPressure = free <= critical ? 'critical' : free <= 2 * critical ? 'low' : 'normal';
                // 降档立刻执行。恢复时要求连续三次越过带余量的阈值，避免释放后立刻回填。
                if (old && old.pressure !== 'normal' && (pressure === 'normal' ||
                    (old.pressure === 'critical' && pressure === 'low'))) {
                    recovery = free >= (old.pressure === 'critical' ? 1.25 : 2.5) * critical ? recovery + 1 : 0;
                    if (recovery < 3) pressure = old.pressure;
                    else recovery = 0;
                } else recovery = 0;
                const limitBytes = pressure === 'critical' ? 128 * MAP_MIB :
                    pressure === 'low' ? Math.min(256 * MAP_MIB, target / 2) : target;
                view.memoryPolicy = { memoryTotalBytes: total, memoryAvailableBytes: free, pressure, limitBytes };
                if (old?.pressure === pressure && old.limitBytes === limitBytes) return;
                view.tileLimit = tileCapacityMap(view);
                view.trimTiles();
                trimMapPreviews(view);
                if (pressure === 'critical' && view.overlayCacheCanvas) {
                    view.overlayCacheCanvas.width = view.overlayCacheCanvas.height = 0;
                    view.overlayCacheCanvas = view.overlayCacheData = view.overlayCachePaths = null;
                }
                G.TileStore?.setPressure?.(pressure);
                sendMapBudget(view);
            } catch {
                // 服务短暂离线时沿用最近一次预算，未采样时沿用原限制。
                recovery = 0;
            } finally {
                // 一个页面只创建一个 MapView。请求完成后再排下一次，不积压慢请求。
                setTimeout(sample, 10000);
            }
        };
        void sample();
    }
    MP.memoryStats = function (this: MapMemoryOwner): (MapMemoryPolicy & { pixelBytes: number }) | null {
        if (!this.memoryPolicy) return null;
        let pixelBytes = 0;
        for (const tile of this.tiles.values())
            for (const image of [tile.img, tile.mask]) if (image) pixelBytes += image.width * image.height * 4;
        for (const image of this.overviewPreviews?.values() || []) pixelBytes += image.width * image.height * 4;
        if (this.overlayCacheCanvas) pixelBytes += this.overlayCacheCanvas.width * this.overlayCacheCanvas.height * 4;
        return { ...this.memoryPolicy, pixelBytes };
    };
    // 图块是 canvas，不是 ImageBitmap；仅删除 Map 项不会及时归还像素缓冲。
    function releaseTile(tile: MapTileEntry | undefined) {
        if (!tile) return;
        for (const cv of [tile.img, tile.mask]) {
            if (!cv) continue;
            if (cv.close) cv.close();
            else cv.width = cv.height = 0;
        }
    }
    MP.clearTiles = function (this: { tiles?: Map<string, MapTileEntry> }): void {
        if (!this.tiles) return;
        for (const tile of this.tiles.values()) releaseTile(tile);
        this.tiles.clear();
    };
    function cityKind(ct: any) {
        if (ct.capital !== undefined) return 'capital';
        if (ct.tier === 'metropolis') return 'metro';
        return ct.tier === 'site' || ct.tier === 'city' ? ct.tier : 'town';
    }
    const wonderRadius = (w: any, lv: any) => w.prestige >= 86 ? (lv >= 1 ? 8.2 : 7.4) : (lv >= 1 ? 7.2 : 6.6);
    const naturalRadius = (n: any, lv: any) => n.prestige >= 88 ? (lv >= 1 ? 7.8 : 7) : (lv >= 1 ? 7 : 6.4);
    const byPrestige = (a: { prestige?: number }, b: { prestige?: number }) => (b.prestige || 0) - (a.prestige || 0);

    // One high-resolution sprite per appearance. Labels, selection and hit boxes
    // remain in screen coordinates. Unusual variants beyond the budget stay vector.
    class WorldSymbols {
        images: any;
        wonders: any;
        naturals: any;
        constructor(d: any) {
            this.images = new Map();
            this.wonders = (d.wonders || []).slice().sort(byPrestige);
            this.naturals = (d.naturals || []).slice().sort(byPrestige);
            for (const city of d.cities || []) {
                const kind = cityKind(city);
                this.city(null, 0, 0, kind, G.MapIcons.R0[kind], G.MapIcons.portOf(city) && kind !== 'site');
            }
            for (const level of [0, 1]) {
                for (const w of this.wonders) this.wonder(null, 0, 0, w, wonderRadius(w, level));
                for (const n of this.naturals) this.natural(null, 0, 0, n, naturalRadius(n, level));
            }
        }
        paint(ctx: any, x: any, y: any, key: any, draw: any) {
            let image = this.images.get(key);
            if (!image) {
                if (this.images.size >= 256) {
                    if (ctx) draw(ctx, x, y);
                    return;
                }
                image = document.createElement('canvas');
                image.width = image.height = 72;
                const g = image.getContext('2d');
                g.scale(2, 2);
                draw(g, 18, 18);
                this.images.set(key, image);
            }
            if (ctx) ctx.drawImage(image, x - 18, y - 18, 36, 36);
        }
        city(c: any, x: any, y: any, kind: any, r: any, port: any) {
            this.paint(c, x, y, 'city:' + kind + ':' + r + ':' + port,
                (g: any, a: any, b: any) => G.MapIcons.drawCity(g, a, b, kind, { r, port }));
        }
        wonder(c: any, x: any, y: any, w: any, r: any) {
            const glyph = G.DataWonders?.BASES?.[w.base]?.glyph || 'wPalace';
            const prestige = w.prestige || 70;
            const key = ['wonder', w.base, glyph, w.now, prestige >= 85, r].join(':');
            this.paint(c, x, y, key, (g: any, a: any, b: any) => {
                if (w.base === 'city') {
                    G.MapIcons.drawWonderCityHalo(g, a, b, 4.4, w.now === 'ruin');
                    G.MapIcons.drawCity(g, a, b, w.now === 'ruin' ? 'ancient' : 'metro', { r: 4 });
                } else G.MapIcons.drawWonder(g, a, b, glyph, w.now, prestige, r);
            });
        }
        natural(c: any, x: any, y: any, n: any, r: any) {
            const glyph = n.glyph || 'natPeak', color = n.col || '#2a7c6f', holy = n.holyRel >= 0;
            this.paint(c, x, y, ['natural', glyph, color, holy, r].join(':'),
                (g: any, a: any, b: any) => G.MapIcons.drawNatural(g, a, b, glyph, color, holy, r));
        }
    }
    MP.setData = function (this: any, d: any, worldKey: string, deferRaster: boolean = false) {
        this.surveyedShores?.clear();
        this.deferRaster = deferRaster;
        this.stopMotion();
        this.detail.reset();
        G.CompoMap?.resetWorld?.();
        this.stillView=null;
        for (const canvas of this.overviewPreviews?.values() || []) canvas.width = canvas.height = 0;
        this.overviewPreviews = new Map();
        this.waitingOverview = false;
        this.d = d;
        this.W = d.W;
        this.H = d.H;
        const warmed = G.PlayTrace?.begin('map.preloadSymbols');
        this.symbols = new WorldSymbols(d);
        warmed?.();
        this.cityScore = null;
        this.stemCache = null;
        this.lineWest = 0;
        this.lineEast = d.W;
        this.kmPerGrid = 2 * Math.PI * d.cfg.radius / d.W;
        this.buildPaths();
        this.tex?.close?.();
        this.tex?.surfaceMask?.close?.();
        this.tex = null;
        this.texKey = '';
        this.texDataKey = '';
        this.clearTiles();
        this.cancelTiles();
        if (this.surfaceCanvas) {
            this.surfaceCanvas.width = this.cv.width;
            this.surfaceCanvas.height = this.cv.height;
        }
        this.surfaceRevision = (this.surfaceRevision || 0) + 1;
        this.gen = (this.gen || 0) + 1; // 世界代号：上一个世界还在路上的瓦片、纹理一律作废
        const generation = this.gen;
        this.tileStore = null;
        this.diskHits = 0;
        sendMapBudget(this);
        G.TileStore?.forWorld(worldKey, d.W, d.H).then((store: TileStoreInstance | null) => {
            if (this.gen === generation) this.tileStore = store;
        }).catch(() => {});
        if (this.vw > 0 && this.vh > 0) {
            this.fit();
            this.fitted = true;
        } else {
            this.fitted = false;
        }
        this.refreshRaster();
    };
    // Keep each polyline continuous on the cylinder, including its dash phase.
    // A viewport may see a copy even when the start of that line is a world away.
    MapView.traceLine = (path: any, pts: any, width: any, endpoint?: any) => {
        if (pts.length < 2)
            return;
        let x = pts[0];
        if (x < 0 || x >= width)
            x -= Math.floor(x / width) * width;
        let west: any = x, east: any = x;
        path.moveTo(x, pts[1]);
        for (let i: any = 2; i < pts.length + (endpoint ? 2 : 0); i += 2) {
            const next = i < pts.length ? pts[i] : endpoint[0];
            x = Math.abs(next - x) > width / 2 ? next + Math.round((x - next) / width) * width : next;
            path.lineTo(x, i < pts.length ? pts[i + 1] : endpoint[1]);
            if (x < west)
                west = x;
            if (x > east)
                east = x;
        }
        path.west = Math.min(path.west ?? west, west);
        path.east = Math.max(path.east ?? east, east);
    };
    MapView.lineCopies = (width: any, west: any, east: any, left: any, right: any) => {
        const first = Math.ceil((left - east) / width), last = Math.floor((right - west) / width);
        const copies: number[] = [];
        for (let k: any = first; k <= last; k++)
            copies.push(k);
        return copies;
    };
    MP.addLine = function (this: any, path: any, pts: any) {
        if (!pts.length)
            return;
        MapView.traceLine(path, pts, this.W);
        this.lineWest = Math.min(this.lineWest, path.west);
        this.lineEast = Math.max(this.lineEast, path.east);
    };
    MP.lineCopies = function (this: any, west: any = this.lineWest, east: any = this.lineEast) {
        const v = this.view;
        return MapView.lineCopies(this.W, west, east, (-v.x - 12) / v.s, (this.vw - v.x + 12) / v.s);
    };
    const toPath = (lines: any, mv: any) => {
        const path = mv.newPath();
        for (const line of lines)
            mv.addLine(path, line);
        return path;
    };
    MP.buildPaths = function (this: any) {
        const d = this.d;
        const previous = this.pathSources;
        const paths: any = { ...this.paths };
        // The worker publishes borders and contours after the initial road data.
        // Keep the exact same path objects (and their viewport bins) for unchanged inputs.
        if (!previous || previous.contours !== d.contours)
            paths.cont = this.contourPaths(d.contours);
        if (!previous || previous.plateSegs !== d.plateSegs)
            paths.plates = d.plateSegs.map((lines: any) => toPath(lines, this));
        if (!previous || previous.isobars !== d.isobars)
            paths.isobars = (d.isobars || []).map((s: any) => toPath(s.lines.map((l: any) => l.pts), this));
        if (!previous || previous.smallLakes !== d.smallLakes)
            paths.smallLakes = this.smallLakePaths(d.smallLakes);
        if (!previous || previous.rivers !== d.rivers || previous.works !== d.works || previous.qth !== d.qth)
            paths.rivers = {};
        if (!previous || previous.borders !== d.borders) {
            paths.borders = {};
            for (const k of ['country', 'frontier', 'province', 'claim', 'dejure', 'dejureEdge', 'dejureRoot'])
                paths.borders[k] = toPath(d.borders?.[k] || [], this);
        }
        if (!previous || previous.roads !== d.roads || previous.seaFlow !== d.seaFlow ||
            previous.bridges !== d.bridges || previous.roadLayers !== d.roadLayers)
            paths.roads = this.buildRoadPaths();
        this.paths = paths;
        this.overlayDataVersion = (this.overlayDataVersion || 0) + 1;
        this.overlayCacheKey = '';
        this.overlayCacheStaticKey = '';
        this.overlayCacheView = null;
        const { contours, plateSegs, isobars, smallLakes, rivers, works, qth, borders, roads, seaFlow, bridges, roadLayers } = d;
        this.pathSources = { contours, plateSegs, isobars, smallLakes, rivers, works, qth, borders, roads, seaFlow, bridges, roadLayers };
    };
    MP.contourPaths = function (this: any, contours: any) {
        const cont: any = { land: new Path2D(), sea: this.newPath(), index: new Path2D(), fine: null, fineIndex: null };
        for (const c of contours || []) {
            const p = c.level <= 0 ? cont.sea : c.k % (G.Render?.CONTOUR_MAJOR || 4) === 0 ? cont.index : cont.land, a = c.pts;
            this.addLine(p, a);
        }
        return cont;
    };
    MP.buildRoadPaths = function (this: any) {
        const d = this.d, roads: any = {};
        for (const k of ['trunk', 'regional', 'local', 'sea', 'rail', 'seaTrunk', 'river', 'riverTrunk']) {
            const path = roads[k] = this.newPath();
            for (const line of d.roads[k] || [])
                this.addLine(path, line);
        }
        roads.seaMonsoon = toPath(d.seaFlow?.monsoon || [], this);
        roads.seaGyre = toPath(d.seaFlow?.gyre || [], this);
        this.fullRoadView = { lines: d.roads, paths: roads, bridges: d.bridges, level: -1 };
        this.roadViews = new Map();
        return roads;
    };
    MP.roadView = function (this: any) {
        const zr = this.zoomRel(), layers = this.d.roadLayers;
        if (zr >= 18 || !layers.length) return this.fullRoadView;
        const count = layers.filter((layer: any) => layer.zoom <= zr).length;
        if (!this.roadViews.has(count)) {
            const active = layers.slice(0, count), lines: any = {}, paths: any = {};
            for (const grade of ['trunk', 'regional', 'local']) {
                lines[grade] = active.flatMap((layer: any) => layer[grade]);
                paths[grade] = toPath(lines[grade], this);
            }
            this.roadViews.set(count, { lines, paths, bridges: active.flatMap((layer: any) => layer.bridges),
                level: count, cityRoads: active.at(-1)?.cityRoads });
        }
        return this.roadViews.get(count);
    };
    MP.smallLakePaths = function (this: any, smallLakes: any) {
        const sl: any = [this.newPath(), this.newPath()], SL = smallLakes || [];
        for (let k: any = 0; k < SL.length; k += 5) {
            const x = SL[k], y = SL[k + 1], r = SL[k + 2], sd = SL[k + 3], p = sl[SL[k + 4] === 1 ? 0 : 1];
            const n = 11, a0 = (sd % 628) / 100, ex = 0.65 + ((sd >> 3) % 70) / 100, rot = ((sd >> 6) % 314) / 100;
            for (let j: any = 0; j <= n; j++) {
                const a = j / n * Math.PI * 2, wob = 1 + 0.22 * Math.sin(a * 3 + a0) + 0.12 * Math.sin(a * 5 - a0 * 2), rx = Math.cos(a) * r * wob, ry = Math.sin(a) * r * wob * ex;
                const px = x + rx * Math.cos(rot) - ry * Math.sin(rot), py = y + rx * Math.sin(rot) + ry * Math.cos(rot);
                j ? p.lineTo(px, py) : p.moveTo(px, py);
            }
            p.closePath();
        }
        return sl;
    };
    MP.draftGeography = function (this: any) {
        const source = G.Studio?.terrainPreview;
        if (!source) {
            this.draftPaths = null;
            return null;
        }
        if (this.draftPaths?.key !== source.key)
            this.draftPaths = {
                key: source.key, source, sea: toPath(source.sea, this), smallLakes: this.smallLakePaths(source.smallLakes),
                rivers: {}, stems: new Map(), isobars: source.isobars.map((s: any) => toPath(s.lines.map((l: any) => l.pts), this))
            };
        return this.draftPaths;
    };
    // 河流：按原版制图分级（tier 0 世界 / 1 区域 / 2 地方 / 3 细部）与流量宽度分类分别成路径
    MP.riverPaths = function (this: any, season: number | null) {
        const withCanals = this.app.aux.works && !G.Timeline?.on;
        const key = (season == null ? 'ann' : 's' + season) + (withCanals ? '-canals' : '');
        const draft = this.draftGeography(), cache = draft?.rivers || this.paths.rivers;
        if (cache[key])
            return cache[key];
        const data = draft?.source || this.d;
        const { pts, offs, tiers, widths } = data.rivers, qth = data.qth;
        const measured = new Map<number, Path2D>();
        const beds: RiverBedsMap = { bands: new Map(), max: 0 };
        const np = () => this.newPath(), mk = () => ({ cls: [np(), np(), np(), np(), np()], dry: np() });
        const byTier: any = [mk(), mk(), mk(), mk()], all = mk();
        const clsOf = (q: number) => { const r = q / qth; return r < 3 ? 0 : r < 10 ? 1 : r < 40 ? 2 : r < 150 ? 3 : 4; };
        // 运河与所接河流使用同一显示级别，缩小时也能看清两个入河口。
        const connected = new Set();
        if (withCanals) for (const work of data.works || []) {
            if (work.proto !== 'work-grand-canal') continue;
            for (const seg of work.segs) for (const end of seg.terminals) connected.add(end.river);
        }
        for (let r: any = 0; r < offs.length - 1; r++) {
            const T = byTier[connected.has(r) ? 0 : tiers ? Math.min(3, tiers[r]) : 3];
            let prevC = -1, prevDry = false, prevMetres = 0;
            for (let k: any = offs[r]; k < offs[r + 1]; k++) {
                const x = pts[k * 7], y = pts[k * 7 + 1], qa = pts[k * 7 + 2], q = season == null ? qa : pts[k * 7 + 3 + season];
                const c = clsOf(season == null ? qa : Math.max(q, qth * 0.5)), isDry = season != null && q < qa * 0.25;
                if (k === offs[r]) {
                    prevC = c;
                    prevDry = isDry;
                    (isDry ? T.dry : T.cls[c]).moveTo(x, y);
                    (isDry ? all.dry : all.cls[c]).moveTo(x, y);
                    continue;
                }
                const px = pts[(k - 1) * 7], py = pts[(k - 1) * 7 + 1];
                const metres = widths?.[k - 1] || 0;
                if (!isDry) {
                    const a = metres || G.Hydro.riverWidthMetres(pts[(k - 1) * 7 + (season == null ? 2 : 3 + season)]);
                    const b = metres || G.Hydro.riverWidthMetres(q);
                    const dx = x - px;
                    const reach = { x:px, y:py, dx:dx - Math.round(dx/this.W)*this.W, dy:y-py, a, b,
                        tier: metres ? 0 : byTier.indexOf(T), cls:c };
                    beds.max = Math.max(beds.max, a, b);
                    for (let j=Math.floor(Math.min(py,y));j<=Math.floor(Math.max(py,y));j++) {
                        const row = beds.bands.get(j);
                        if (row) row.push(reach); else beds.bands.set(j,[reach]);
                    }
                }
                if (metres) {
                    let path: any = measured.get(metres);
                    if (!path) measured.set(metres, path = np());
                    if (metres !== prevMetres) path.moveTo(px, py);
                    path.lineTo(x, y);
                    prevMetres = metres;
                    continue;
                }
                for (const S of [T, all]) {
                    const target = isDry ? S.dry : S.cls[c];
                    if (prevMetres || c !== prevC || isDry !== prevDry)
                        target.moveTo(px, py);
                    target.lineTo(x, y);
                }
                prevC = c;
                prevDry = isDry;
                prevMetres = 0;
            }
        }
        return (cache[key] = { cls: all.cls, dry: all.dry, byTier, measured, beds });
    };
    interface RiverBedsMap {
        max: number;
        bands: Map<number,{x:number;y:number;dx:number;dy:number;a:number;b:number;tier:number;cls:number}[]>;
    }
    // Continue the full metre profile across every visible reach, including
    // bends outside the town input. The atlas pen remains a minimum at distance.
    MP.drawRiverBeds = function (this: {W:number;H:number;kmPerGrid:number;vw:number;vh:number;view:{s:number;x:number;y:number}},
        ctx:CanvasRenderingContext2D, beds:RiverBedsMap, copy:number, tier:number, pens:number[], weight:number):void {
        const {s,x,y}=this.view, metres=this.kmPerGrid*1000, unit=s/metres;
        if (!beds.max || beds.max*unit<.05) return;
        const left=-x/s-copy*this.W, right=left+this.vw/s;
        const pad=beds.max*.5/metres, top=-y/s-pad, bottom=(this.vh-y)/s+pad;
        const first=Math.floor(top), path=new Path2D();
        const aspect=Math.max(.05,Math.sin(Math.PI*(top+bottom)*.5/this.H));
        if (beds.max*unit/aspect<=pens[0]*weight) return;
        for(let j=first;j<=bottom;j++) for(const r of beds.bands.get(j)||[]) {
            if (r.tier>tier || (j!==first && Math.floor(Math.min(r.y,r.y+r.dy))!==j)) continue;
            const u=r.x+this.W*Math.round(((left+right-r.dx)/2-r.x)/this.W);
            if (Math.max(u,u+r.dx)<left-pad/aspect || Math.min(u,u+r.dx)>right+pad/aspect ||
                Math.max(r.y,r.y+r.dy)<top || Math.min(r.y,r.y+r.dy)>bottom) continue;
            const dx=r.dx*aspect, dy=r.dy, len=Math.hypot(dx,dy);
            if (!len) continue;
            const nx=-dy/len, ny=dx/len;
            const a=r.a*.5/metres, b=r.b*.5/metres, ax=u*aspect, ay=r.y, bx=ax+dx, by=ay+dy;
            if (Math.max(a,b)*2*s<=pens[r.cls]*weight*aspect) continue;
            path.moveTo(ax-nx*a,ay-ny*a);
            path.lineTo(bx-nx*b,by-ny*b);
            path.lineTo(bx+nx*b,by+ny*b);
            path.lineTo(ax+nx*a,ay+ny*a);
            path.closePath();
            path.moveTo(ax+a,ay);
            path.arc(ax,ay,a,0,2*Math.PI);
            path.moveTo(bx+b,by);
            path.arc(bx,by,b,0,2*Math.PI);
        }
        ctx.save();
        ctx.scale(1/aspect,1);
        ctx.fillStyle='#6795ab';
        ctx.fill(path);
        ctx.restore();
    };
    MP.strokeMeasuredRivers = function (this: any, ctx: any, rivers: any, scale: any, factor: any = 1, visiblePath: any = (path: any) => path) {
        for (const [metres, path] of rivers.measured) {
            ctx.lineWidth = G.Hydro.riverWidthPixels(metres, this.kmPerGrid * 1000 / scale) * factor / scale;
            ctx.stroke(visiblePath(path));
        }
    };
    // ---------- 视图 ----------
    // 改尺寸会清空画布：先把上一帧拷下来、立刻贴回新画布，新的一帧算好前也不会露出黑底。
    // 外壳开合抽屉时会先发来“右锚定”：画布左缘移动、右缘不动，镜头随之平移，地图在屏幕上纹丝不动。
    MP.resize = function (this: any) {
        const r = this.cv.getBoundingClientRect(), dpr = G.AtlasViewport.pixelRatio();
        const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr), oldW = this.vw, anchor = G.mapAnchor;
        if (r.width <= 0 || r.height <= 0) {
            this.vw = 0;
            this.vh = 0;
            return;
        }
        if (w === this.cv.width && h === this.cv.height && dpr === this.dpr && r.width === this.vw && r.height === this.vh) {
            if (this.d && !this.fitted) {
                this.fit();
                this.fitted = true;
            }
            this.clamp();
            this.draw();
            this.scheduleFrame();
            return;
        }
        let snap: any = null;
        if (this.d && this.cv.width > 0 && this.cv.height > 0 && w > 0 && h > 0) {
            snap = this.snapCanvas || (this.snapCanvas = document.createElement('canvas'));
            if (snap.width !== this.cv.width || snap.height !== this.cv.height) {
                snap.width = this.cv.width;
                snap.height = this.cv.height;
            }
            const sc: any = snap.getContext('2d');
            sc.setTransform(1, 0, 0, 1, 0, 0);
            sc.clearRect(0, 0, snap.width, snap.height);
            sc.drawImage(this.cv, 0, 0);
        }
        let dx: any = 0;
        if (anchor && anchor.until > performance.now() && Number.isFinite(oldW) && oldW > 0 && r.width !== oldW) {
            dx = r.width - oldW;
            G.mapAnchor = null;
        }
        this.dpr = dpr;
        this.vw = r.width;
        this.vh = r.height;
        this.cv.width = w;
        this.cv.height = h;
        if (dx && this.d)
            this.view.x += dx;
        if (snap) {
            const c = this.ctx, VS = VSTYLE[this.app.aux.style] || VSTYLE['default'];
            c.setTransform(1, 0, 0, 1, 0, 0);
            c.filter = 'none';
            c.globalAlpha = 1;
            c.fillStyle = this.app.topic() === 'magic' ? '#101523' : VS.bg;
            c.fillRect(0, 0, w, h);
            c.drawImage(snap, Math.round(dx * dpr), 0);
        }
        if (this.d && !this.fitted) {
            this.fit();
            this.fitted = true;
        }
        this.clamp();
        this.draw();
        this.scheduleFrame();
    };
    MP.fitScale = function (this: { d: unknown; vw: number; vh: number; W: number; H: number; exportFitScale?: number }) {
        if (this.exportFitScale && this.exportFitScale > 0) return this.exportFitScale;
        if (!this.d || this.vw <= 0 || this.vh <= 0) return 1;
        const f = Math.min(this.vw / this.W, this.vh / this.H);
        return this.vw < this.vh ? Math.max(f, this.vh / this.H * 0.62) : f;
    };
    MP.fit = function (this: any) { if (!this.d || this.vw <= 0 || this.vh <= 0)
        return; this.stopMotion(); this.detail.release(); const s = this.fitScale(); this.view.s = s; this.view.x = (this.vw - this.W * s) / 2; this.view.y = (this.vh - this.H * s) / 2; };
    MP.minScale = function (this: any) { return this.fitScale() * 0.85; };
    MP.maxScale = function (this: { fitScale(): number }) { return this.fitScale() * 48; };
    MP.clamp = function (this: any) {
        if (!this.d)
            return;
        this.detail.constrain();
        const v = this.view, mh = this.H * v.s;
        if (mh <= this.vh)
            v.y = (this.vh - mh) / 2;
        else
            v.y = Math.min(0, Math.max(this.vh - mh, v.y));
    };
    MP.zoomRel = function (this: { view: { s: number }; fitScale(): number }) { return this.view.s / this.fitScale(); };
    MP.toGrid = function (this: { view: { x: number; y: number; s: number } }, sx: number, sy: number): [number, number] { return [(sx - this.view.x) / this.view.s, (sy - this.view.y) / this.view.s]; };
    MP.toScreen = function (this: { view: { x: number; y: number; s: number } }, gx: number, gy: number): [number, number] { return [this.view.x + gx * this.view.s, this.view.y + gy * this.view.s]; };
    MP.clearMotionPreview = function (this: any) {
        this.stillView = null;
        this.motionFrame = false;
        this.lastViewKey = undefined;
        if (this.settleTimer) {
            clearTimeout(this.settleTimer);
            this.settleTimer = 0;
        }
    };
    MP.setScaleAt = function (this: any, ns: number, sx: number, sy: number) {
        ns = this.detail.scale(ns, sx, sy);
        const [gx, gy] = this.toGrid(sx, sy);
        const v = this.view;
        v.s = ns;
        v.x = sx - gx * ns;
        v.y = sy - gy * ns;
        this.clamp();
        this.draw();
    };
    // 动画缩放（三次缓出 280ms，与原版一致）
    MP.zoomAt = function (this: any, sx: number, sy: number, f: number, duration: number = 280) {
        this.stopMotion();
        if (reducedMotionMap.matches) duration = 0;
        const s0 = this.view.s, s1 = this.detail.scale(s0 * f, sx, sy);
        if (s1 === s0)
            return;
        const lg = Math.log(s1 / s0), t0 = performance.now(), entry = this.detail.entry;
        let triedCenter = false;
        const step = (now: number) => {
            if (entry && entry !== this.detail.entry) { this.stopMotion(); return; }
            const p = duration > 0 ? Math.min(1, Math.max(0, now - t0) / duration) : 1, e = 1 - Math.pow(1 - p, 3), s = p === 1 ? s1 : s0 * Math.exp(lg * e);
            const [gx, gy] = this.toGrid(sx, sy);
            this.view.s = s;
            this.view.x = sx - gx * s;
            this.view.y = sy - gy * s;
            this.clamp();
            if (p >= 1) {
                this.motion = 0;
                this.wheelGoal = null;
                this.clearMotionPreview();
            }
            this.draw();
            if (p < 1) {
                this.motion = requestAnimationFrame(step);
                // Once the wheel target has held for half the easing interval, start only its focal tile.
                // A new event replaces this animation and restarts the quiet interval.
                if (!triedCenter && p >= 0.5 && this.wheelGoal === s1 && s1 > s0 && !this.wheelFrame &&
                    !G.AtlasViewport.android && !this.isDragging && !this.surfaceEnabled && !this.inflight?.size &&
                    this.tileZoom() >= 3 && this.tileZoom() === this.tileZoom(s1) && this.rasterTopic() === 'terrain') {
                    triedCenter = true;
                    this.startWheelCenter = true;
                    try { this.scheduleFrame(); } finally { this.startWheelCenter = false; }
                }
            } else this.scheduleFrame();
        };
        this.motion = requestAnimationFrame(step);
        return s1;
    };
    MP.stopMotion = function (this: { motion: number; wheelFrame: number; wheelGoal: number | null }): void {
        if (this.motion) cancelAnimationFrame(this.motion);
        if (this.wheelFrame) cancelAnimationFrame(this.wheelFrame);
        this.motion = this.wheelFrame = 0;
        this.wheelGoal = null;
    };
    // 可见区域的中心：右侧纸页、底部时间轴、左侧抽屉盖住的部分不算（每帧重算——纸页常在镜头起飞后才展开）
    const OCCLUDERS = '.tl-city,.tl-focus,.person-panel,#cityCard,#townBox,#timeline,#tlDrawer,#layerPanel,#infoPanel,#savedPanel,#stylePanel,#tipPanel,#evPanel,#toolCard,.mil-panel,#tlLegend:not(.min):has(.tl-pacts)';
    MP.focusBounds = function (this: { cv: HTMLCanvasElement; vw: number; vh: number }) {
        const cr = this.cv.getBoundingClientRect(), vw = this.vw, vh = this.vh;
        let l = 0, t = 0, r = vw, b = vh;
        for (const el of document.querySelectorAll<HTMLElement>(OCCLUDERS)) {
            if (el.hidden || !el.offsetParent && getComputedStyle(el).position !== 'fixed')
                continue;
            const q = el.getBoundingClientRect();
            if (q.width < 2 || q.height < 2)
                continue;
            const L = q.left - cr.left, T = q.top - cr.top, R = q.right - cr.left, B = q.bottom - cr.top;
            if (R < 0 || L > vw || B < 0 || T > vh)
                continue;
            if (el.id === 'tlLegend' && R < vw * .42)
                l = Math.max(l, R + 12);
            else if (el.id === 'tlFocus' && q.width > vw * .8 && B < vh * .45)
                t = Math.max(t, B + 8);
            else if (L > vw * 0.45 && q.height > vh * 0.25)
                r = Math.min(r, L - 12);
            else if (T > vh * 0.5 && q.width > vw * 0.35)
                b = Math.min(b, T - 12);
            else if (R < vw * 0.5 && q.height > vh * 0.3)
                l = Math.max(l, R + 12);
        }
        if (r - l < 220) {
            l = 0;
            r = vw;
        }
        if (b - t < 160) {
            t = 0;
            b = vh;
        }
        return { l, t, r, b };
    };
    MP.focusCenter = function (this: { focusBounds(): { l: number; t: number; r: number; b: number } }) {
        const { l, t, r, b } = this.focusBounds();
        return [(l + r) / 2, (t + b) / 2];
    };
    // 镜头飞向某点：目标点在屏幕上沿直线滑向可见区域中心，同时按指数缩放——全程不会甩出画面、也不会先偏后回
    MP.flyTo = function (this: any, gx: any, gy: any, rel: any, onArrival: any) {
        this.detail.exit();
        this.app.onHover?.(null);
        this.stopMotion();
        if (!Number.isFinite(gx) || !Number.isFinite(gy) || !this.d)
            return;
        const v = this.view, s0 = v.s, s1 = Math.min(this.maxScale(), Math.max(this.minScale(), this.fitScale() * (rel || Math.max(3, this.zoomRel()))));
        const [fx0, fy0] = this.focusCenter(), [cx0] = this.toGrid(fx0, fy0);
        let tx: any = gx;
        while (tx - cx0 > this.W / 2)
            tx -= this.W;
        while (cx0 - tx > this.W / 2)
            tx += this.W;
        const px0 = v.x + tx * s0, py0 = v.y + gy * s0, t0 = performance.now(), dur = reducedMotionMap.matches ? 0 : 720;
        const step = (now: number) => {
            const t = dur ? Math.min(1, Math.max(0, now - t0) / dur) : 1, e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
            const [fx, fy] = this.focusCenter(), s = t === 1 ? s1 : s0 * Math.pow(s1 / s0, e), sx = px0 + (fx - px0) * e, sy = py0 + (fy - py0) * e;
            v.s = s;
            v.x = sx - tx * s;
            v.y = sy - gy * s;
            this.clamp();
            if (t >= 1) {
                this.motion = 0;
                this.clearMotionPreview();
            }
            this.draw();
            if (t < 1)
                this.motion = requestAnimationFrame(step);
            else {
                this.scheduleFrame();
                onArrival?.();
            }
        };
        this.motion = requestAnimationFrame(step);
    };
    // ---------- 栅格 ----------
    MP.rasterTopic = function (this: { app: { topic(): string } }): string {
        return G.Studio?.territoryDraft ? 'terrain' : this.app.topic();
    };
    MP.rasterKey = function (this: any, auxOverride?: Record<string, unknown>, surfaceEnabled: boolean = !!this.surfaceEnabled): string { const a = this.app, x = auxOverride || a.aux; return JSON.stringify([this.gen || 0, this.rasterTopic(), a.topic() === 'magic' ? [a.magic?.mode, a.season] : 0, a.tab === 'season' && (this.rasterTopic() !== 'scurrent' || x.snow) ? a.season : 0, a.data?.magic && x.naturals, x.elev, x.depth, x.lakes, x.snow, x.frost, x.landform, x.rivers, x.coast, x.nominal, G.Render.analyticalTopics.has(this.rasterTopic()) ? 'thematic' : x.style, !!x.gray, !!surfaceEnabled, G.Studio?.terrainPreview?.key, a.topic() === 'compo' ? [x.hum, x.humA] : 0, !!a.djRoot]); };
    MP.rasterKeyFor = function (this: any, auxOverride?: Record<string, unknown>, surfaceEnabled: boolean = false): string { return this.rasterKey(auxOverride, surfaceEnabled); };
    MP.setSurfaceMaskEnabled = function (this: any, enabled: any, refresh: any = true) {
        enabled = !!enabled;
        if (this.surfaceEnabled === enabled)
            return;
        this.surfaceEnabled = enabled;
        if (!enabled) {
            if (this.tex?.surfaceMask) {
                this.tex.surfaceMask.width = 0;
                this.tex.surfaceMask.height = 0;
                delete this.tex.surfaceMask;
            }
            if (this.surfaceCanvas) {
                this.surfaceCanvas.width = 0;
                this.surfaceCanvas.height = 0;
                this.surfaceCanvas = null;
            }
        }
        this.surfaceRevision = (this.surfaceRevision || 0) + 1;
        if (refresh) {
            this.refreshRaster();
            this.draw();
        }
    };
    // 概览始终覆盖整张星球。局部细节交给当前视口的瓦片处理。
    MP.overviewLayout = function (this: any) {
        const phone=compactRaster(this.vw);
        const base=Math.min(phone?1536:3072,Math.max(512,Math.ceil(this.W*this.fitScale()*this.dpr/64)*64));
        const w=Math.min(base,phone?512:this.rasterTopic()==='magic'?960:768);
        return {base,first:{w,h:w/2,x0:0,y0:0,s:this.W/w}};
    };
    MP.backdrop = function (this: any) {
        if (this.texDataKey===this.texKey || this.surfaceEnabled || G.Studio?.isOpen)
            return this.tex;
        return this.overviewPreviews?.get(this.texKey);
    };
    // 窗口缩小后，低精度预览也可能达到目标宽度，仍须等待正式帧。
    const completeOverviews = new WeakSet<HTMLCanvasElement>();
    MP.retainPreview = function (this: MapPreviewOwner, key: string, image: HTMLCanvasElement): void {
        const cache = this.overviewPreviews;
        const replaced = cache.get(key);
        if (replaced && replaced !== image) replaced.width = replaced.height = 0;
        cache.delete(key);
        cache.set(key, image);
        trimMapPreviews(this);
    };
    MP.refreshRaster = function (this: any) {
        if (this.deferRaster) return;
        if (!this.d)
            return;
        const key = this.rasterKey();
        if (key !== this.texKey) {
            this.texKey = key;
            this.waitingOverview = false;
            // 瓦片键已含世界、专题和季节。编辑及遮罩模式仍隔离，普通浏览沿用原有瓦片上限。
            const reuse = !this.surfaceEnabled && !G.Studio?.isOpen && !G.Studio?.terrainPreview;
            if (!reuse || !this.overviewReusable) this.clearTiles();
            this.cancelTiles();
            if (this.textureRequest)
                this.app.cancelRender(this.textureRequest);
            this.textureRequest = null;
            const layout = this.overviewLayout(), first = layout.first;
            this.fullOverviewWidth = reuse ? layout.base : 2048;
            const previews = this.overviewPreviews;
            const cached = reuse && previews.get(key);
            const install = (img: any) => {
              if (this.tex && this.tex !== img) {
                if (reuse && this.overviewReusable) {
                  completeOverviews.add(this.tex);
                  this.retainPreview(this.texDataKey, this.tex);
                } else {
                  this.tex.close?.();
                  this.tex.surfaceMask?.close?.();
                }
              }
              this.tex = img;
              this.texDataKey = key;
              this.waitingOverview = false;
              this.overviewReusable = reuse;
              this.draw();
              this.updateTiles();
              G.Studio?.onMapDraw?.();
              this.app.onTexture?.(img, key);
            };
            // 先取出命中的完整底图，避免旧底图入缓存时淘汰它。
            if (cached && completeOverviews.has(cached) && cached.width >= layout.base * .96) {
                previews.delete(key);
                install(cached);
                return;
            }
            // A rapid A → B → A switch can return before B's overview arrives.
            if (reuse && this.tex && this.texDataKey === key && this.tex.width >= layout.base * .96) {
              this.draw();
              this.updateTiles();
              return;
            }
            if (cached) {
                previews.delete(key);
                previews.set(key, cached);
                this.draw();
            }
            const zoomedIn = !!(this.d && this.W > 0 && this.view?.s > 0 && this.dpr > 0 &&
                this.view.s * this.dpr * this.W > this.fullOverviewWidth * 1.04);
            this.waitingOverview = reuse && !cached && this.texDataKey !== key;
            const width = this.fullOverviewWidth;
            const opts: any = { w: width, h: width / 2, pad: 1, surfaceMask: this.surfaceEnabled, terrainKey: G.Studio?.terrainPreview?.key,
                x0: 0, y0: 0, s: this.W / width, topic: this.rasterTopic(), season: this.app.season, aux: this.app.auxObj() };
            const receive = (frame: any) => {
                if (this.texKey !== key || this.textureRequest !== request.renderId)
                    return;
                const canvas = document.createElement('canvas');
                canvas.width = frame.w;
                canvas.height = frame.h;
                canvas.getContext('2d')!.putImageData(new ImageData(frame.buf, frame.w, frame.h), 0, 0);
                if (frame.preview) {
                    this.retainPreview(key, canvas);
                    this.waitingOverview = false;
                    this.draw();
                    this.updateTiles();
                } else {
                    install(canvas);
                }
            };
            if (reuse) {
                opts.overview = true;
                // 已处于放大状态切换未缓存专题时，跳过整球 768×384 首帧预览，让 Worker 立刻优先渲染可见高清瓦片。
                opts.firstFrame = (this.waitingOverview && (!zoomedIn || this.planetViewport)) ? first : null;
                opts.terrainBudget = Math.min((compactRaster(this.vw) ? 18 : 40) * MAP_MIB,
                    this.memoryPolicy ? Math.floor(this.memoryPolicy.limitBytes / 12) : Infinity);
            }
            const request = this.app.render(opts, reuse ? receive : undefined);
            this.textureRequest = request.renderId;
            const done = () => { if (this.textureRequest === request.renderId)
                this.textureRequest = null; };
            request.then((img: any) => {
                const current = this.textureRequest === request.renderId && this.texKey === key;
                done();
                if (reuse) return;
                if (!current) {
                    img.close?.();
                    img.surfaceMask?.close?.();
                    return;
                }
                install(img);
            }, (error: any) => {
                const current = this.textureRequest === request.renderId;
                done();
                if (current && error.name !== 'AbortError') {
                    this.waitingOverview = false;
                    if (this.texKey === key && !previews.has(key))
                        this.texKey = '';
                    console.warn(error);
                }
            });
        }
        this.updateTiles();
    };
    // ---------- 瓦片（类似谷歌/苹果地图的分块加载） ----------
    const TILE = 256;
    const MAX_TILE_Z = 14;
    MP.tileZoom = function (this: {
        d?: unknown; W: number; view: { s: number }; dpr: number; texDataKey?: string; texKey?: string;
        tex?: { width: number }; backdrop?(): { width: number } | null; fullOverviewWidth?: number;
        detail?: { active: boolean; inline?: boolean };
    }, scale?: number): number {
        if (!this.d || !(this.W > 0))
            return 0;
        const screenWorldPx = (scale ?? this.view.s) * this.dpr * this.W;
        const readyBase = this.texDataKey === this.texKey && this.tex
            ? this.tex.width
            : (this.backdrop?.()?.width || 0);
        const effectiveOverview = readyBase > 0 ? readyBase : (this.fullOverviewWidth || 2048);
        if (screenWorldPx <= effectiveOverview * 1.04)
            return 0;
        const need = screenWorldPx / 2048;
        // 临界处仅容忍约 6% 轻微放大即切入下一级瓦片，避免卡在欠采样区间出现模糊海岸线与等高线。
        return Math.max(1, Math.min(this.detail?.active && !this.detail.inline ? 10 : MAX_TILE_Z, Math.ceil(Math.log2(need) - 0.08)));
    };
    MP.tileGeom = function (this: { W: number; H: number }, z: number) { const g = (this.W / 2048) / Math.pow(2, z); return { g, span: TILE * g, nx: Math.ceil(this.W / (TILE * g)), ny: Math.ceil(this.H / (TILE * g)) }; };
    MP.tilesForBounds = function (this: { tileGeom(z: number): { span: number; nx: number; ny: number }; H: number }, z: number, gx0: number, gy0: number, gx1: number, gy1: number, prioritize: boolean = true): MapTileCoord[] {
        const { span, nx, ny } = this.tileGeom(z);
        if (!(span > 0) || !Number.isFinite(span)) return [];
        const y0 = Math.max(0, gy0), y1 = Math.min(this.H, gy1);
        if (!(y1 > y0 && gx1 > gx0)) return [];
        const out: MapTileCoord[] = [], cx = (gx0 + gx1) / 2, cy = (y0 + y1) / 2;
        // 视口与导出范围均为左闭右开，右边或下边恰好贴边的下一块没有可见像素。
        const endX = Math.ceil(gx1 / span), endY = Math.min(ny, Math.ceil(y1 / span));
        for (let ty = Math.floor(y0 / span); ty < endY; ty++) {
            const height = Math.min(y1, (ty + 1) * span) - Math.max(y0, ty * span);
            for (let tx = Math.floor(gx0 / span); tx < endX; tx++) {
                const width = Math.min(gx1, (tx + 1) * span) - Math.max(gx0, tx * span);
                // 中心优先，距离相近时先补覆盖较多屏幕的瓦片。跨经线仍按实际屏幕位置排序。
                const distance = Math.hypot((tx + 0.5) * span - cx, (ty + 0.5) * span - cy);
                const d = prioritize ? distance / Math.sqrt(width * height) : distance;
                out.push({ z, tx, ty, txm: ((tx % nx) + nx) % nx, d });
            }
        }
        if (prioritize) {
            out.sort((a, b) => a.d - b.d);
            // At deep zoom the focal pixel can sit exactly on a tile corner.
            // Break equal-coverage ties using the same half-open owner as the sampler.
            if (z >= 3 && out.length > 1) {
                const tx = Math.floor(cx / span), ty = Math.floor(cy / span);
                const index = out.findIndex(t => t.tx === tx && t.ty === ty);
                if (index > 0 && out[index].d <= out[0].d + 1e-12) {
                    // Visit a shared edge before the diagonally opposite corner.
                    const tied = out.splice(0, index + 1);
                    const steps = (t: MapTileCoord) => Math.abs(t.tx - tx) + Math.abs(t.ty - ty);
                    out.unshift(...tied.sort((a, b) => steps(a) - steps(b)));
                }
            }
        }
        return out;
    };
    MP.visibleTiles = function (this: { view: { x: number; y: number; s: number }; tilesForBounds(z: number, gx0: number, gy0: number, gx1: number, gy1: number, prioritize?: boolean): MapTileCoord[]; vw: number; vh: number; H: number }, z: number, prioritize: boolean = true): MapTileCoord[] {
        const v = this.view;
        if (!(v.s > 0) || !Number.isFinite(v.s)) return [];
        return this.tilesForBounds(z, -v.x / v.s, -v.y / v.s, (this.vw - v.x) / v.s, (this.vh - v.y) / v.s, prioritize);
    };
    MP.tileKeyFor = function (rasterKey: string, z: number, txm: number, ty: number): string { return rasterKey + '|relief1|' + z + '|' + txm + '|' + ty; };
    MP.tileKey = function (this: { texKey: string; tileKeyFor(rk: string, z: number, txm: number, ty: number): string }, z: number, txm: number, ty: number): string { return this.tileKeyFor(this.texKey, z, txm, ty); };
    MP.exportTileZoom = function (this: {
        d?: unknown; W: number; texDataKey?: string; texKey?: string; tex?: { width: number };
        backdrop?(): { width: number } | null; fullOverviewWidth?: number;
    }, worldPx: number, exactBaseMatch: boolean): number {
        if (!this.d || !(this.W > 0)) return 0;
        if (exactBaseMatch) {
            const readyBase = this.texDataKey === this.texKey && this.tex ? this.tex.width : (this.backdrop?.()?.width || 0);
            const effectiveOverview = readyBase > 0 ? readyBase : (this.fullOverviewWidth || 2048);
            if (worldPx <= effectiveOverview * 1.04) return 0;
        }
        const need = worldPx / 2048;
        return Math.max(1, Math.min(MAX_TILE_Z, Math.ceil(Math.log2(Math.max(1, need)) - 0.08)));
    };
    MP.tileCacheStats = function (this: any, bounds: { gx0: number; gy0: number; gx1: number; gy1: number }, worldPx: number, auxOverride?: Record<string, unknown>) {
        const rasterKey = this.rasterKeyFor(auxOverride, false);
        const exactBaseMatch = rasterKey === this.texKey && this.texDataKey === this.texKey && !!this.tex;
        const z = this.exportTileZoom(worldPx, exactBaseMatch);
        if (!z) return { z: 0, total: 0, unique: 0, memHits: 0, diskHits: 0, rasterKey, exactBaseMatch };
        const list: MapTileCoord[] = this.tilesForBounds(z, bounds.gx0, bounds.gy0, bounds.gx1, bounds.gy1, false);
        const store = !G.Studio?.isOpen && !G.Studio?.terrainPreview ? this.tileStore : null;
        const seen = new Set<string>();
        let memHits = 0, diskHits = 0;
        for (const t of list) {
            const key = this.tileKeyFor(rasterKey, z, t.txm, t.ty);
            if (seen.has(key)) continue;
            seen.add(key);
            if (this.tiles?.has(key)) memHits++;
            else if (store && store.has(store.prefix + key.slice(key.indexOf(',')))) diskHits++;
        }
        return { z, total: list.length, unique: seen.size, memHits, diskHits, rasterKey, exactBaseMatch };
    };
    MP.acquireSharedTile = async function (this: any, z: number, txm: number, ty: number, opts: {
        rasterKey: string;
        auxObj: Record<string, unknown>;
        topic: string;
        season: number;
        checkCancelled?: () => void;
        pinSet?: Set<string>;
        onRenderId?: (id: number) => void;
    }): Promise<{ img: CanvasImageSource & MapTileResource; source: 'memory' | 'disk' | 'render' }> {
        this.tiles ||= new Map();
        const key = this.tileKeyFor(opts.rasterKey, z, txm, ty);
        const cached: MapTileEntry | undefined = this.tiles.get(key);
        if (cached?.img) {
            this.tiles.delete(key);
            this.tiles.set(key, cached);
            opts.pinSet?.add(key);
            return { img: cached.img, source: 'memory' };
        }
        const store = !G.Studio?.isOpen && !G.Studio?.terrainPreview ? this.tileStore : null;
        const diskKey = store ? store.prefix + key.slice(key.indexOf(',')) : null;
        if (store && diskKey && store.has(diskKey)) {
            const pixels: Uint8ClampedArray | null = await store.read(diskKey);
            opts.checkCancelled?.();
            if (pixels) {
                this.diskHits = (this.diskHits || 0) + 1;
                const again: MapTileEntry | undefined = this.tiles.get(key);
                if (again?.img) {
                    opts.pinSet?.add(key);
                    return { img: again.img, source: 'disk' };
                }
                const imgCv = document.createElement('canvas');
                imgCv.width = imgCv.height = TILE;
                imgCv.getContext('2d')!.putImageData(
                    new ImageData(new Uint8ClampedArray(pixels.buffer as ArrayBuffer, pixels.byteOffset, pixels.byteLength), TILE, TILE),
                    0, 0
                );
                const entry: MapTileEntry = { img: imgCv, mask: null, z, txm, ty };
                this.tiles.set(key, entry);
                opts.pinSet?.add(key);
                this.tileLimit = this.memoryPolicy ? tileCapacityMap(this) : Math.max(this.tileLimit || 0, 512, this.tilePins?.size || 0);
                this.trimTiles();
                return { img: imgCv, source: 'disk' };
            }
        }
        const { g, span } = this.tileGeom(z);
        const pixels = new Uint8ClampedArray(TILE * TILE * 4);
        const onPixels = (m: MapTileStripMsg) => {
            const y = m.y || 0;
            pixels.set(new Uint8ClampedArray(m.buf.buffer, m.buf.byteOffset, m.buf.byteLength), y * TILE * 4);
        };
        const renderJob = this.app.render({
            w: TILE, h: TILE, pad: 1, surfaceMask: false,
            terrainKey: G.Studio?.terrainPreview?.key,
            x0: txm * span, y0: ty * span, s: g,
            topic: opts.topic, season: opts.season, aux: opts.auxObj,
            strips: 1, nativeBands: true
        }, onPixels);
        if (opts.onRenderId && renderJob?.renderId != null) opts.onRenderId(renderJob.renderId);
        await renderJob;
        opts.checkCancelled?.();
        if (store && diskKey) store.write(diskKey, pixels);
        const again: MapTileEntry | undefined = this.tiles.get(key);
        if (again?.img) {
            opts.pinSet?.add(key);
            return { img: again.img, source: 'render' };
        }
        const imgCv = document.createElement('canvas');
        imgCv.width = imgCv.height = TILE;
        imgCv.getContext('2d')!.putImageData(
            new ImageData(new Uint8ClampedArray(pixels.buffer as ArrayBuffer, pixels.byteOffset, pixels.byteLength), TILE, TILE),
            0, 0
        );
        const entry: MapTileEntry = { img: imgCv, mask: null, z, txm, ty };
        this.tiles.set(key, entry);
        opts.pinSet?.add(key);
        this.tileLimit = this.memoryPolicy ? tileCapacityMap(this) : Math.max(this.tileLimit || 0, 512, this.tilePins?.size || 0);
        this.trimTiles();
        return { img: imgCv, source: 'render' };
    };
    MP.cappedTileZoom = function (this: any, rawZ?: number): number {
        let z = rawZ ?? this.tileZoom();
        if (!(z > 0)) return 0;
        const compact = compactRaster(this.vw);
        const limit = tileCapacityMap(this);
        const maxVisible = Math.min(limit, compact || this.surfaceEnabled ? 512 : 384);
        while (z > 0 && this.visibleTiles(z, false).length > maxVisible)
            z--;
        return z;
    };
    function desktopTileMotion(map: { isDragging?: boolean; motion?: number }): boolean {
        return !G.AtlasViewport.android && !!(map.isDragging || map.motion);
    }
    MP.scheduleFrame = function (this: { tileTimer: number; lastTileScheduleAt: number; updateTiles(): void }): void {
        if (this.tileTimer) {
            clearTimeout(this.tileTimer);
            this.tileTimer = 0;
        }
        this.lastTileScheduleAt = performance.now();
        this.updateTiles();
    };
    MP.scheduleTiles = function (this: {
        tileTimer: number; lastTileScheduleAt: number; isDragging?: boolean; motion?: number; scheduleFrame(): void;
        wheelGoal?: number | null; inflight?: Map<string, MapTileEntry>;
    }, moving: boolean = false): void {
        // Zoom animation already draws cached tiles each frame and schedules
        // the final view explicitly. Only revisit a moving queue to cancel work.
        if (this.motion && this.wheelGoal && !this.isDragging && !G.AtlasViewport.android && !this.inflight?.size) {
            if (this.tileTimer) clearTimeout(this.tileTimer);
            this.tileTimer = 0;
            return;
        }
        const now = performance.now();
        if (!moving) {
            this.scheduleFrame();
            return;
        }
        // 移动时及时清掉已离屏的请求。计时从上一次调度起算，持续输入不会推迟截止时间。
        const desktopMotion = desktopTileMotion(this);
        const remaining = (desktopMotion ? 48 : 140) - (now - (this.lastTileScheduleAt || 0));
        if (remaining <= 0) {
            this.scheduleFrame();
        } else if (!this.tileTimer) {
            this.tileTimer = setTimeout(() => this.scheduleFrame(), desktopMotion ? remaining : 90);
        }
    };
    MP.requestTileDraw = function (this: {
        isDragging: boolean; waitingOverview: boolean; lastTileDrawAt: number; tileDrawTimer: number; draw(): void;
    }, immediate: boolean = false): void {
        // 主动拖拽期间瓦片只写入内存缓存，随下一拖动帧自然带出，不强插额外整帧重绘争抢主线程
        if (this.isDragging && !immediate && !this.waitingOverview)
            return;
        const now = performance.now();
        if (immediate || now - (this.lastTileDrawAt || 0) >= 55) {
            if (this.tileDrawTimer) {
                clearTimeout(this.tileDrawTimer);
                this.tileDrawTimer = 0;
            }
            this.lastTileDrawAt = now;
            this.draw();
            return;
        }
        if (!this.tileDrawTimer) {
            const wait = Math.max(16, 55 - (now - (this.lastTileDrawAt || 0)));
            this.tileDrawTimer = setTimeout(() => {
                this.tileDrawTimer = 0;
                if (this.isDragging && !this.waitingOverview) return;
                this.lastTileDrawAt = performance.now();
                this.draw();
            }, wait);
        }
    };
    MP.cancelTiles = function (this: {
        panSample: PanSample | null; queue: MapTileCoord[]; displayZ: number;
        tilePins: Set<string> | null; pendingLevels: Map<number, Set<string>> | null;
        tileTimer: number; tileDrawTimer: number; inflight?: Map<string, MapTileEntry>;
        app: { cancelRender(id: number): void };
    }): void {
        this.panSample = null;
        this.queue = [];
        this.displayZ = 0;
        this.tilePins = null;
        this.pendingLevels = null;
        if (this.tileTimer) {
            clearTimeout(this.tileTimer);
            this.tileTimer = 0;
        }
        if (this.tileDrawTimer) {
            clearTimeout(this.tileDrawTimer);
            this.tileDrawTimer = 0;
        }
        if (!this.inflight)
            return;
        for (const tile of this.inflight.values()) {
            if (tile.id != null) this.app.cancelRender(tile.id);
            releaseTile(tile);
        }
        this.inflight.clear();
    };
    MP.bestCachedAncestorZ = function (this: {
        tiles: Map<string, MapTileEntry>; tileKey(z: number, txm: number, ty: number): string;
    }, z: number, txm: number, ty: number): number {
        for (let az = z - 1; az >= 1; az--) {
            const shift = z - az;
            if ((TILE >> shift) < 2) continue;
            if (this.tiles.has(this.tileKey(az, txm >> shift, ty >> shift)))
                return az;
        }
        return 0;
    };
    MP.collectFallbackPins = function (this: any, z: number, missing: MapTileCoord[], pins: Set<string>) {
        if (!this.tiles || !this.tiles.size || !missing.length)
            return;
        const ny1 = z < MAX_TILE_Z ? this.tileGeom(z + 1).ny : 0;
        const ny2 = z + 1 < MAX_TILE_Z ? this.tileGeom(z + 2).ny : 0;
        for (const t of missing) {
            const az = this.bestCachedAncestorZ(z, t.txm, t.ty);
            if (az > 0) {
                const shift = z - az;
                pins.add(this.tileKey(az, t.txm >> shift, t.ty >> shift));
            }
            if (z >= MAX_TILE_Z) continue;
            for (let dy = 0; dy < 2; dy++) {
                const cy1 = (t.ty << 1) + dy;
                if (cy1 >= ny1) continue;
                for (let dx = 0; dx < 2; dx++) {
                    const cx1 = (t.txm << 1) + dx;
                    const k1 = this.tileKey(z + 1, cx1, cy1);
                    if (this.tiles.has(k1)) {
                        pins.add(k1);
                    } else if (z + 1 < MAX_TILE_Z) {
                        for (let dy2 = 0; dy2 < 2; dy2++) {
                            const cy2 = (cy1 << 1) + dy2;
                            if (cy2 >= ny2) continue;
                            for (let dx2 = 0; dx2 < 2; dx2++) {
                                const k2 = this.tileKey(z + 2, (cx1 << 1) + dx2, cy2);
                                if (this.tiles.has(k2)) pins.add(k2);
                            }
                        }
                    }
                }
            }
        }
    };
    interface PanSample {
        x: number; y: number; scale: number; dx: number; dy: number; at: number;
        sustained?: boolean;
        regionalPair?: boolean;
        interval?: number;
    }
    // 连续同向平移时先绘制刚进入视口、预计能停留更久的行或列。
    // 只重排当前可见块，转向、缩放或停稳仍按中心覆盖率排序。
    function prioritizePan(
        view: { x: number; y: number; s: number }, previous: PanSample | null,
        missing: MapTileCoord[], now: number
    ): PanSample {
        const { x, y, s: scale } = view;
        if (!previous || previous.scale !== scale || now - previous.at > 160)
            return { x, y, scale, dx: 0, dy: 0, at: now };
        const dx = x - previous.x, dy = y - previous.y;
        const stationary = dx === 0 && dy === 0;
        const sample: PanSample = stationary ? previous : { x, y, scale, dx, dy, at: now, interval: now - previous.at };
        if (!stationary && dx * previous.dx + dy * previous.dy > 0)
            sample.sustained = true;
        // Worker 完成回调可能在下一次指针移动之前触发。短时间沿用方向，避免又去计算将离屏的中心块。
        if (sample.sustained && now - sample.at < 80) {
            // tx 为屏幕上展开的经度，跨日期线时不能按 txm 排序。
            const horizontal = Math.abs(sample.dx) >= Math.abs(sample.dy);
            missing.sort((a, b) => (horizontal ? (a.tx - b.tx) * sample.dx : (a.ty - b.ty) * sample.dy) || a.d - b.d);
        }
        return sample;
    }
    // Keep the first four central tiles and bridge coverage. Sweep nearby
    // columns together so the next terrain chunk finds its halo in cache.
    function groupTerrainTiles(tiles: MapTileCoord[]): MapTileCoord[] {
        const center = tiles[0].tx;
        const side = tiles[4].tx < center ? -1 : 1;
        const rest = tiles.slice(4);
        const half = (x: number): number => (x - center) * side >= 0 ? 0 : 1;
        rest.sort((a, b) => half(a.tx) - half(b.tx) || Math.abs(a.tx - center) - Math.abs(b.tx - center)
            || ((a.tx - center) % 2 ? a.ty - b.ty : b.ty - a.ty));
        return tiles.slice(0, 4).concat(rest);
    }
    MP.updateTiles = function (this: any) {
        if (this.planetViewport || this.deferRaster || this.detail.opaque || G.DeepMap?.opaque || !this.d || !this.texKey)
            return;
        const zoomedIn = !!(this.W > 0 && this.view?.s > 0 && this.dpr > 0 &&
            this.view.s * this.dpr * this.W > (this.fullOverviewWidth || 2048) * 1.04);
        if (this.waitingOverview && !zoomedIn)
            return;
        this.tiles ||= new Map();
        this.inflight ||= new Map();
        const compact = compactRaster(this.vw);
        const limit = tileCapacityMap(this);
        // 全景正式帧足以覆盖视口时，不让仅为预览补清晰度的瓦片抢占同一个 Worker。
        // 绘制仍可使用已有瓦片，镜头放大超过正式帧分辨率后立即恢复调度。
        const covered = this.textureRequest && this.texDataKey !== this.texKey &&
            this.view.s * this.dpr * this.W <= this.fullOverviewWidth * 1.04;
        let z = covered ? 0 : this.tileZoom();
        let want: MapTileCoord[] = z ? this.visibleTiles(z) : [];
        const maxVisible = Math.min(limit, compact || this.surfaceEnabled ? 512 : 384);
        while (want.length > maxVisible && z > 0) {
            z--;
            want = z ? this.visibleTiles(z) : [];
        }
        const previous = this.wantZ;
        this.wantZ = z;
        // 连续滚动穿过的层级可能触发昂贵的首次地形计算，整块开始后无法抢占。
        // 换层等 320ms，同层新目标留出本次 130ms 动画，结束或改为拖动立即解除等待。
        if (!this.motion || !this.wheelGoal) this.wheelLevelUntil = 0;
        else if (previous !== z) this.wheelLevelUntil = performance.now() + 320;
        else if (this.wheelGoal !== this.lastTileGoal)
            this.wheelLevelUntil = Math.max(this.wheelLevelUntil || 0, performance.now() + 130);
        this.lastTileGoal = this.wheelGoal;
        // Build the sweep from the whole viewport. Recomputing its center
        // from the remaining misses after each reply shuffles the queue.
        const interacting = desktopTileMotion(this);
        if (z >= 3 && !interacting && want.length > 8 && !G.AtlasViewport.android && this.rasterTopic() === 'terrain')
            want = groupTerrainTiles(want);
        // 经度环绕时同一块可能有多个屏幕位置。只为最靠前的位置派发一次任务。
        const keys = new Set<string>();
        const missingWant: MapTileCoord[] = [];
        for (const t of want) {
            const key = this.tileKey(z, t.txm, t.ty);
            if (keys.has(key)) continue;
            keys.add(key);
            if (!this.tiles.has(key)) missingWant.push(t);
        }
        this.panSample = this.isDragging && !G.AtlasViewport.android && z
            ? prioritizePan(this.view, this.panSample, missingWant, performance.now()) : null;
        // Fast sustained motion can cross a tile while its surface is computed.
        // Admit one leading tile only, and drop it immediately on reversal or release.
        const pan: PanSample | null = this.panSample;
        this.panLead = null;
        if (pan?.sustained && pan.interval && pan.interval >= 12 && z <= 2 && !this.surfaceEnabled &&
            performance.now() - pan.at < 80 && this.rasterTopic() === 'terrain') {
            const { span, g } = this.tileGeom(z);
            const km = this.kmPerGrid * g;
            const pair = G.navigator?.hardwareConcurrency >= 12 && km >= 4.5 && km < 12 && !this.wheelGoal;
            const speed = Math.max(Math.abs(pan.dx), Math.abs(pan.dy));
            // A running tile and its successor cover two service intervals.
            // Retain one projected tile only, even if the view will move farther.
            const dt = Math.min((pair ? 280 : 150) / pan.interval, (pair ? 2 : 1) * span * pan.scale / speed);
            if (dt * Math.max(Math.abs(pan.dx), Math.abs(pan.dy)) >= span * pan.scale * 0.6) {
                const x = -pan.x - pan.dx * dt, y = -pan.y - pan.dy * dt;
                const ahead: MapTileCoord[] = this.tilesForBounds(z, x / pan.scale, y / pan.scale,
                    (x + this.vw) / pan.scale, (y + this.vh) / pan.scale);
                if (pair) {
                    pan.regionalPair = true;
                    const horizontal = Math.abs(pan.dx) >= Math.abs(pan.dy);
                    ahead.sort((a, b) => (horizontal ? (a.tx - b.tx) * pan.dx : (a.ty - b.ty) * pan.dy) || a.d - b.d);
                    // Don't cancel a useful lead just because the projection moved.
                    this.panLead = ahead.find(t => {
                        const key = this.tileKey(z, t.txm, t.ty);
                        return !keys.has(key) && this.inflight.has(key);
                    }) || null;
                }
                for (const t of ahead) {
                    if (this.panLead) break;
                    const key = this.tileKey(z, t.txm, t.ty);
                    if (keys.has(key)) continue;
                    if (this.tiles.has(key)) break;
                    this.panLead = t;
                    break;
                }
            }
        }
        const fallback = this.completeLevel(z);
        if (this.waitingOverview && missingWant.length < keys.size) {
            this.waitingOverview = false;
            this.draw();
        }
        // 冷启动跨多层深放大时：先直取视野中心核心高清瓦片，再辅以少量中间桥梁层覆盖外围，最后向外铺满高清层。
        let preview: MapTileCoord[] = [];
        if (!interacting && missingWant.length > 16 && z >= 3 && fallback < z - 2) {
            const bridgeZ = z - 2;
            const neededBridge = new Set<string>();
            for (const t of missingWant.slice(4)) {
                if (this.bestCachedAncestorZ(z, t.txm, t.ty) < bridgeZ)
                    neededBridge.add((t.txm >> 2) + ':' + (t.ty >> 2));
            }
            if (neededBridge.size) {
                preview = this.visibleTiles(bridgeZ).filter((bt: MapTileCoord) => neededBridge.has(bt.txm + ':' + bt.ty));
                for (const t of preview) keys.add(this.tileKey(t.z, t.txm, t.ty));
            }
        }
        if (this.panLead) keys.add(this.tileKey(z, this.panLead.txm, this.panLead.ty));
        const pins = new Set<string>(keys);
        if (fallback && fallback !== z) {
            for (const t of this.visibleTiles(fallback, false))
                pins.add(this.tileKey(fallback, t.txm, t.ty));
        }
        this.collectFallbackPins(z, missingWant, pins);
        let keptAncestors = 0;
        for (const [key, tile] of this.inflight as Map<string, MapTileEntry>) {
            if (keys.has(key))
                continue;
            const iz = tile.z || 0, ix = tile.txm ?? -1, iy = tile.ty ?? -1;
            const usefulAncestor = !interacting && iz > 0 && iz < z && keptAncestors < 2 && (TILE >> (z - iz)) >= 2 &&
                missingWant.some(t => (t.txm >> (z - iz)) === ix && (t.ty >> (z - iz)) === iy &&
                    this.bestCachedAncestorZ(z, t.txm, t.ty) < iz);
            if (usefulAncestor) {
                keptAncestors++;
                pins.add(key);
                continue;
            }
            this.inflight.delete(key);
            if (tile.id != null) this.app.cancelRender(tile.id);
            releaseTile(tile);
        }
        // 让最近访问的可见瓦片在跨专题淘汰时排到最后。
        for (const key of keys) {
            const tile = this.tiles.get(key);
            if (tile) {
                this.tiles.delete(key);
                this.tiles.set(key, tile);
            }
        }
        this.tilePins = pins;
        this.tileLimit = this.memoryPolicy ? limit : Math.max(limit, pins.size);
        this.trimTiles();
        const ordered = preview.length
            ? missingWant.slice(0, 4).concat(preview, missingWant.slice(4))
            : missingWant;
        this.queue = [];
        this.pendingLevels = new Map<number, Set<string>>();
        for (const tile of ordered) {
            const key = this.tileKey(tile.z, tile.txm, tile.ty);
            let pending: Set<string> | undefined = this.pendingLevels.get(tile.z);
            if (!pending) this.pendingLevels.set(tile.z, pending = new Set<string>());
            if (pending.has(key) || this.tiles.has(key)) continue;
            pending.add(key);
            // 已发往 Worker 或正在读盘的任务仍计入本层完成条件，但不再占据待发队列。
            if (!this.inflight.has(key)) this.queue.push(tile);
        }
        if (previous !== z) this.draw();
        this.pump();
    };
    MP.pump = function (this: any) {
        // 移动中默认只派发一块，稳定平移时允许海岸辅助线程预处理后一块。
        // 滚轮目标跨层时继续绘制已有缓存，等进入目标层再启动新计算。
        const interacting = desktopTileMotion(this);
        // An old animation may finish in the same frame as a pending wheel callback.
        // Do not feed that intermediate level. Retry if the new input cancels out or hits the scale limit.
        if (this.wheelFrame && !G.AtlasViewport.android && !this.isDragging) {
            if (!this.wheelRetry) this.wheelRetry = requestAnimationFrame(() => {
                this.wheelRetry = 0;
                if (this.d && !this.motion && !this.wheelFrame) this.scheduleFrame();
            });
            return;
        }
        if (interacting && this.wheelGoal) {
            const goalZ = this.tileZoom(this.wheelGoal);
            if (goalZ !== this.tileZoom()) return;
            if (this.startWheelCenter) {
                const head = this.queue[0];
                if (!head || head.z !== goalZ) return;
                const { span } = this.tileGeom(goalZ);
                const [cx, cy] = this.toGrid(this.vw / 2, this.vh / 2);
                if (head.tx !== Math.floor(cx / span) || head.ty !== Math.floor(cy / span)) return;
            } else if (performance.now() < this.wheelLevelUntil) return;
        }
        // Feed the meso helpers from the next visible rows only once motion has stopped.
        const deepTerrain = this.wantZ >= 3 && !interacting && this.rasterTopic() === 'terrain';
        const pan: PanSample | null = this.panSample;
        // Only feed a successor where the regional coast worker can use it.
        // This does not widen the off-screen lead or the settled queue.
        const follow = interacting && this.isDragging && !this.wheelGoal && pan?.regionalPair &&
            performance.now() - pan.at < 80 && !this.surfaceEnabled && this.rasterTopic() === 'terrain';
        // Only add a second request for an incoming edge. Never fill this slot
        // from the trailing part of the visible queue.
        const lead = interacting && this.panLead;
        const pair = follow && lead && !this.inflight.has(this.tileKey(lead.z, lead.txm, lead.ty));
        const maxInflight = limitMapJobs(this.memoryPolicy,
            G.AtlasViewport.android ? 2 : interacting ? (pair && this.inflight.size ? 2 : 1) : deepTerrain ? 8 : 4);
        if (lead && (pair || !this.inflight.size)) this.queue.unshift(lead);
        while (this.inflight.size < maxInflight && this.queue.length) {
            const t: MapTileCoord = this.queue.shift(), key = this.tileKey(t.z, t.txm, t.ty);
            if (this.tiles.has(key) || this.inflight.has(key))
                continue;
            const { g, span } = this.tileGeom(t.z);
            const makeCanvas = () => { const cv = document.createElement('canvas'); cv.width = cv.height = TILE; return cv; };
            const imgCv = makeCanvas(), maskCv = this.surfaceEnabled ? makeCanvas() : null;
            const tile: MapTileEntry = { img: imgCv, mask: maskCv, z: t.z, txm: t.txm, ty: t.ty };
            const color = imgCv.getContext('2d')!, mask = maskCv ? maskCv.getContext('2d') : null;
            const store = !this.surfaceEnabled && !G.Studio?.isOpen && !G.Studio?.terrainPreview ? this.tileStore : null;
            // Replace only the session generation in rasterKey with the stable world digest.
            const diskKey = store && store.prefix + key.slice(key.indexOf(','));
            let pixels: Uint8ClampedArray | undefined;
            const onPixels = (m: MapTileStripMsg) => {
                if (this.inflight.get(key) !== tile) return;
                const y = m.y || 0, rows = m.h || TILE;
                const data = new Uint8ClampedArray(m.buf.buffer, m.buf.byteOffset, m.buf.byteLength);
                // 标准整块已转移所有权，直接交给 ImageData 和磁盘缓存。分条返回时才需要拼图缓冲。
                if (y === 0 && rows === TILE && data.length === TILE * TILE * 4) pixels = data;
                else {
                    pixels ??= new Uint8ClampedArray(TILE * TILE * 4);
                    pixels.set(data, y * TILE * 4);
                }
                if (m.mask && mask)
                    mask.putImageData(new ImageData(new Uint8ClampedArray(m.mask.buffer as ArrayBuffer, m.mask.byteOffset, m.mask.byteLength), TILE, rows), 0, y);
            };
            this.inflight.set(key, tile);
            const load = async (): Promise<Uint8ClampedArray | undefined> => {
                if (store?.has(diskKey)) {
                    const cached: Uint8ClampedArray | null = await store.read(diskKey);
                    if (this.inflight.get(key) !== tile) return undefined;
                    if (cached) {
                        this.diskHits++;
                        return cached;
                    }
                }
                // Partial images are never presented, including when editing with a mask.
                const job = this.app.render({ w: TILE, h: TILE, pad: 1, surfaceMask: this.surfaceEnabled,
                    terrainKey: G.Studio?.terrainPreview?.key, x0: t.txm * span, y0: t.ty * span, s: g,
                    topic: this.rasterTopic(), season: this.app.season, aux: this.app.auxObj(), strips: 1, nativeBands: true }, onPixels);
                tile.id = job.renderId;
                await job;
                if (this.inflight.get(key) !== tile) return undefined;
                if (!pixels) throw new Error('瓦片缺少像素数据');
                if (store) store.write(diskKey, pixels);
                return pixels;
            };
            load().then((data: Uint8ClampedArray | undefined) => {
                if (!data || this.inflight.get(key) !== tile)
                    return;
                color.putImageData(new ImageData(new Uint8ClampedArray(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength), TILE, TILE), 0, 0);
                this.inflight.delete(key);
                this.tiles.set(key, tile);
                this.tilePins?.add(key);
                this.trimTiles();
                const pending: Set<string> | undefined = this.pendingLevels?.get(t.z);
                pending?.delete(key);
                const levelDone = !pending || pending.size === 0;
                const clearedWaiting = !!this.waitingOverview;
                if (clearedWaiting) this.waitingOverview = false;
                // An empty send queue still has pending results. Coalesce the tail
                // just like the rest of the level, but always present the final tile.
                this.requestTileDraw(clearedWaiting || levelDone || (!this.queue.length && !this.inflight.size));
                if (desktopTileMotion(this))
                    this.scheduleFrame();
                else this.pump();
            }).catch((error: unknown) => {
                if (this.inflight.get(key) !== tile)
                    return;
                this.inflight.delete(key);
                releaseTile(tile);
                if (!(error instanceof Error && error.name === 'AbortError'))
                    console.warn(error);
                this.requestTileDraw(true);
                this.pump();
            });
        }
    };
    MP.trimTiles = function (this: {
        tiles: Map<string, MapTileEntry>; tileLimit: number; tilePins?: Set<string>; exportPins?: Set<string>; planetPins?: Set<string>;
    }): void {
        // The displayed fallback stays pinned until its replacement is ready.
        for (const key of this.tiles.keys()) {
            if (this.tiles.size <= this.tileLimit) break;
            if (!this.tilePins?.has(key) && !this.exportPins?.has(key) && !this.planetPins?.has(key)) {
                releaseTile(this.tiles.get(key));
                this.tiles.delete(key);
            }
        }
    };
    MP.completeLevel = function (this: {
        visibleTiles(z: number, prioritize: boolean): MapTileCoord[];
        tiles: Map<string, MapTileEntry>; tileKey(z: number, txm: number, ty: number): string;
    }, target: number): number {
        for (let z = target; z > 0; z--) {
            const visible = this.visibleTiles(z, false);
            if (visible.length && visible.every((t: MapTileCoord) => this.tiles.has(this.tileKey(z, t.txm, t.ty))))
                return z;
        }
        return 0;
    };
    MP.drawTiles = function (this: any, c: CanvasRenderingContext2D, _ks: number[], surface: boolean = false) {
        if (!this.tiles || !this.tiles.size) {
            this.displayZ = 0;
            return;
        }
        const z = this.cappedTileZoom();
        if (!z) {
            this.displayZ = 0;
            return;
        }
        const { dpr, view } = this;
        const size = this.tileGeom(z).span * view.s;
        const snap = (val: number) => Math.round(val * dpr) / dpr;
        const imgOf = (entry: MapTileEntry | undefined) => entry ? (surface ? entry.mask : entry.img) : null;
        const visible = this.visibleTiles(z, false);
        const ny1 = z < MAX_TILE_Z ? this.tileGeom(z + 1).ny : 0;
        const ny2 = z + 1 < MAX_TILE_Z ? this.tileGeom(z + 2).ny : 0;
        let allExact = visible.length > 0;
        c.setTransform(dpr, 0, 0, dpr, 0, 0);
        for (const t of visible) {
            const left = snap(view.x + t.tx * size);
            const top = snap(view.y + t.ty * size);
            const width = snap(view.x + (t.tx + 1) * size) - left;
            const height = snap(view.y + (t.ty + 1) * size) - top;
            if (width <= 0 || height <= 0) continue;
            const exact = imgOf(this.tiles.get(this.tileKey(z, t.txm, t.ty)));
            if (exact) {
                if (surface) c.clearRect(left, top, width, height);
                c.drawImage(exact, left, top, width, height);
                continue;
            }
            allExact = false;
            // 1) 向上回退到最近一代已缓存的祖先瓦片局部裁块垫底，平移与继续放大时绝不整屏退回 z=0 模糊底图。
            const az = this.bestCachedAncestorZ(z, t.txm, t.ty);
            if (az > 0) {
                const anc = imgOf(this.tiles.get(this.tileKey(az, t.txm >> (z - az), t.ty >> (z - az))));
                if (anc) {
                    const shift = z - az, sub = TILE / (1 << shift), maskBits = (1 << shift) - 1;
                    const sx = (t.txm & maskBits) * sub, sy = (t.ty & maskBits) * sub;
                    if (surface) c.clearRect(left, top, width, height);
                    c.drawImage(anc, sx, sy, sub, sub, left, top, width, height);
                }
            }
            // 2) 向下复用已缓存的更高清子瓦片（z+1 / z+2），从放大状态缩小时全程保持锐利线条。
            if (z >= MAX_TILE_Z) continue;
            for (let dy = 0; dy < 2; dy++) {
                const cy1 = (t.ty << 1) + dy;
                if (cy1 >= ny1) continue;
                const qy0 = snap(view.y + (t.ty + dy * 0.5) * size);
                const qh = snap(view.y + (t.ty + (dy + 1) * 0.5) * size) - qy0;
                if (qh <= 0) continue;
                for (let dx = 0; dx < 2; dx++) {
                    const cx1 = (t.txm << 1) + dx;
                    const qx0 = snap(view.x + (t.tx + dx * 0.5) * size);
                    const qw = snap(view.x + (t.tx + (dx + 1) * 0.5) * size) - qx0;
                    if (qw <= 0) continue;
                    const child1 = imgOf(this.tiles.get(this.tileKey(z + 1, cx1, cy1)));
                    if (child1) {
                        if (surface) c.clearRect(qx0, qy0, qw, qh);
                        c.drawImage(child1, qx0, qy0, qw, qh);
                    } else if (z + 1 < MAX_TILE_Z) {
                        for (let dy2 = 0; dy2 < 2; dy2++) {
                            const cy2 = (cy1 << 1) + dy2;
                            if (cy2 >= ny2) continue;
                            const sy0 = snap(view.y + (t.ty + dy * 0.5 + dy2 * 0.25) * size);
                            const sh = snap(view.y + (t.ty + dy * 0.5 + (dy2 + 1) * 0.25) * size) - sy0;
                            if (sh <= 0) continue;
                            for (let dx2 = 0; dx2 < 2; dx2++) {
                                const child2 = imgOf(this.tiles.get(this.tileKey(z + 2, (cx1 << 1) + dx2, cy2)));
                                if (!child2) continue;
                                const sx0 = snap(view.x + (t.tx + dx * 0.5 + dx2 * 0.25) * size);
                                const sw = snap(view.x + (t.tx + dx * 0.5 + (dx2 + 1) * 0.25) * size) - sx0;
                                if (sw <= 0) continue;
                                if (surface) c.clearRect(sx0, sy0, sw, sh);
                                c.drawImage(child2, sx0, sy0, sw, sh);
                            }
                        }
                    }
                }
            }
        }
        this.displayZ = allExact ? z : this.completeLevel(z);
    };
    // ---------- 绘制 ----------
    // Ordinary changes invalidate the static frame. Moving people and event rings
    // reuse it at the exact same viewport size and device pixel ratio.
    MP.draw = function (this: any) { this.baseRevision = (this.baseRevision || 0) + 1; this.drawDynamic(); };
    MP.drawDynamic = function (this: any) {
        if (this.raf) return;
        this.raf = requestAnimationFrame(() => {
            this.raf = 0;
            const before = this.surfaceRevision;
            // 透视、对照继续显示地表，完全覆盖时省去整屏渲染与地表瓦片请求。
            this.detail.update();
            if (!G.DeepMap?.opaque) {
                if (this.detail.opaque) this.app.onViewChange?.();
                else this.render();
                this.detail.paint();
            }
            G.DeepMap?.draw();
            // 经纬网独立于地形瓦片与运动快照，连续缩放和实景也按当前投影定位。
            if (this.app.aux?.grid || this.app.aux?.polar || this.gridLayer) this.drawGridLayer();
            if (G.DeepMap?.opaque) this.app.onViewChange?.();
            if (this.surfaceRevision !== before) G.Studio?.onMapDraw?.();
        });
    };
    MP.frameKey = function (this: any) { const v = this.view; return [this.baseRevision || 0, this.cv.width, this.cv.height, this.dpr, v.x, v.y, v.s].join(':'); };
    MP.overlayStaticKey = function (this: any): string {
        const app = this.app, aux = app.aux || {}, v = this.view, tab = app.tab, topic = app.topic();
        const pf = app.poiFilter;
        const sx = app.sx;
        const mg = app.magic;
        const overlayTopic = (tab === 'geo' && G.Render?.analyticalTopics?.has(topic) && !(app.zoneText && this.d?.zones?.[topic]))
            ? 'geo-analytical'
            : (tab === 'season' && topic !== 'scurrent')
                ? 'season-std'
                : topic;
        return JSON.stringify([
            this.gen || 0,
            this.cv.width, this.cv.height, this.dpr,
            v.s,
            tab, overlayTopic,
            app.season || 0,
            this.selCity ?? -1,
            !!app.zoneText,
            !!app.djRoot,
            app.workCat || '',
            app.wonderBase || '',
            !!this.detail?.active,
            !!this.detail?.regionFade, this.detail?.inline ? this.detail.drawnTowns.join(',') : '',
            aux.style || 'default',
            !!aux.coast, aux.lakes !== false, !!aux.rivers, !!aux.borders, !!aux.nominal,
            !!aux.roads, !!aux.landform, !!aux.names,
            !!aux.cities, !!aux.wonders, !!aux.works, !!aux.naturals, !!aux.gray,
            tab === 'season' && sx ? [!!sx.srivers, !!sx.pressure, !!sx.currents, !!sx.wind] : 0,
            pf ? [pf.wonders, pf.works, pf.naturals, pf.heritage, pf.status, !!pf.showLost] : 0,
            topic === 'magic' && mg ? [mg.mode, mg.lay, mg.node, mg.storm] : 0,
            app.state?.names || 0,
            !app.hideMapNotes && app.customLabels?.length ? app.customLabels : 0,
            this.d?.works?.length || 0,
            this.d?.cities?.length || 0,
            this.overlayDataVersion || 0
        ]);
    };
    MP.overlayKey = function (this: any): string {
        const v = this.view;
        return this.overlayStaticKey() + '|' + v.x + '|' + v.y;
    };
    MP.saveFrame = function (this: any, styled: boolean, key: string) {
        const copy = (name: 'baseCanvas' | 'vectorCanvas', source: HTMLCanvasElement) => { const cv: HTMLCanvasElement = this[name] || (this[name] = document.createElement('canvas')); if (cv.width !== this.cv.width || cv.height !== this.cv.height) {
            cv.width = this.cv.width;
            cv.height = this.cv.height;
        } const c = cv.getContext('2d'); if (!c) return; c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, cv.width, cv.height); c.drawImage(source, 0, 0); };
        copy('baseCanvas', this.cv);
        if (styled)
            copy('vectorCanvas', this.vcv);
        this.baseKey = key;
    };
    MP.presentFrame = function (this: any, ks: number[], style: { filter: string }, restore: boolean) {
        const main = this.ctx, styled = style.filter !== 'none';
        main.setTransform(1, 0, 0, 1, 0, 0);
        main.filter = 'none';
        if (restore) {
            main.clearRect(0, 0, this.cv.width, this.cv.height);
            main.drawImage(this.baseCanvas, 0, 0);
        }
        let c: CanvasRenderingContext2D = main;
        if (styled) {
            c = this.vcv.getContext('2d');
            if (restore) {
                c.setTransform(1, 0, 0, 1, 0, 0);
                c.clearRect(0, 0, this.vcv.width, this.vcv.height);
                c.drawImage(this.vectorCanvas, 0, 0);
            }
        }
        this.app.drawHistoryDynamic?.(c, this, ks);
        if (styled) {
            main.filter = style.filter;
            main.drawImage(this.vcv, 0, 0);
            main.filter = 'none';
        }
        if (!G.Render.analyticalTopics.has(this.app.topic())) this.drawDecor(main, this.app.aux.style || 'default');
    };
    MP.copies = function (this: any): number[] { const v = this.view, W = this.W * v.s, out: number[] = []; if (!(W >= this.W * this.minScale() * .99) || !isFinite(v.x))
        return [0]; const k0 = Math.floor(-v.x / W), k1 = Math.floor((this.vw - v.x) / W); for (let k = k0; k <= k1; k++)
        out.push(k); return out; };
    // The editor composites against the exact map texture and tile coast/lake alpha.
    MP.renderSurfaceMask = function (this: any, ks: number[], moving: boolean) {
        const cv = this.surfaceCanvas || (this.surfaceCanvas = document.createElement('canvas'));
        if (cv.width !== this.cv.width || cv.height !== this.cv.height) {
            cv.width = this.cv.width;
            cv.height = this.cv.height;
        }
        const c = cv.getContext('2d'), v = this.view, dpr = this.dpr;
        if (!c) return;
        c.setTransform(1, 0, 0, 1, 0, 0);
        c.clearRect(0, 0, cv.width, cv.height);
        c.imageSmoothingEnabled = true;
        c.imageSmoothingQuality = moving ? 'low' : 'high';
        const base = this.tex?.surfaceMask;
        if (base)
            for (const k of ks) {
                c.setTransform(dpr, 0, 0, dpr, 0, 0);
                c.drawImage(base, v.x + k * this.W * v.s, v.y, this.W * v.s, this.H * v.s);
            }
        this.drawTiles(c, ks, true);
        const aux = this.app.aux, lv = levelOf(this.zoomRel());
        const smallLakes = this.draftGeography()?.smallLakes || this.paths?.smallLakes;
        if (aux.lakes !== false && lv >= 1 && this.app.tab !== 'plates' && smallLakes) {
            c.save();
            c.globalCompositeOperation = 'destination-out';
            c.fillStyle = '#fff';
            c.strokeStyle = '#fff';
            c.lineWidth = 1.2 / v.s;
            for (const k of ks) {
                c.setTransform(dpr * v.s, 0, 0, dpr * v.s, dpr * (v.x + k * this.W * v.s), dpr * v.y);
                for (const n of lv >= 2 ? [0, 1] : [0]) {
                    const P = smallLakes[n], p = P?._view ? P._view(-v.x / v.s - k * this.W, -v.y / v.s, (this.vw - v.x) / v.s - k * this.W, (this.vh - v.y) / v.s) : P;
                    if (p) {
                        c.stroke(p);
                        c.fill(p);
                    }
                }
            }
            c.restore();
        }
        this.surfaceRevision = (this.surfaceRevision || 0) + 1;
    };
    MP.drawSurfaceMask = function (this: any, ctx: CanvasRenderingContext2D, w: number, h: number) { if (!this.surfaceEnabled || !this.surfaceCanvas || !this.tex?.surfaceMask || this.texDataKey !== this.texKey)
        return false; ctx.drawImage(this.surfaceCanvas, 0, 0, w, h); return true; };
    MP.render = function (this: any) {
        let c: any = this.ctx;
        const dpr = this.dpr, v = this.view, mainCtx = this.ctx;
        const VS = G.Render.analyticalTopics.has(this.app.topic()) ? VSTYLE['default'] : VSTYLE[this.app.aux.style] || VSTYLE['default'];
        FONT = VS.font || SERIFMap;
        // Keep the last complete screen until the selected topic has its own pixels.
        if (this.waitingOverview) return;
        // 镜头运动时只采一次静止画面（仅限移动端或重符号专题）。桌面端地形专题直接实时重绘清晰矢量与四叉树瓦片。
        const old = this.stillView, appTopic = this.app.topic();
        const allowPreview = !this.detail.regionFade && !G.Studio?.isOpen && !this.surfaceEnabled && !this.app.aux.gray &&
            !G.DeepMap?.layer && (!this.app.tool || this.app.tool==='info') && !G.Timeline?.on &&
            (G.AtlasViewport.android || appTopic === 'magic' || appTopic === 'compo');
        if (allowPreview && old && old.key === this.texKey && old.d === this.d &&
            old.w === this.cv.width && old.h === this.cv.height && old.dpr===dpr &&
            (old.x!==v.x || old.y!==v.y || old.s!==v.s)) {
            const zoom=v.s/old.s, period=this.W*v.s;
            let dx = v.x-old.x*zoom;
            dx-=Math.round((dx+this.vw*(zoom-1)/2)/period)*period;
            const dy=v.y-old.y*zoom;
            if (zoom>.68 && zoom<1.55 && dx<this.vw*.78 && dy<this.vh*.78 &&
                dx+this.vw*zoom>this.vw*.22 && dy+this.vh*zoom>this.vh*.22) {
                const cv: HTMLCanvasElement = this.panImage ||= document.createElement('canvas');
                if (!old.captured) {
                    if (G.AtlasViewport.android) this.cancelTiles();
                    cv.width=old.w; cv.height=old.h;
                    cv.getContext('2d')!.drawImage(this.cv,0,0);
                    old.captured=true;
                }
                c.save();
                c.setTransform(dpr,0,0,dpr,0,0);
                c.imageSmoothingQuality='low';
                c.fillStyle=appTopic==='magic'?'#101523':VS.bg;
                c.fillRect(0,0,this.vw,this.vh);
                const base=this.backdrop();
                if(base)
                    for(const k of this.copies()) c.drawImage(base,v.x+k*period,v.y,period,this.H*v.s);
                // 原视图上下缘可能包含投影外的背景，不能盖住新露出的底图。
                c.beginPath();
                c.rect(0,v.y,this.vw,this.H*v.s);
                c.clip();
                c.drawImage(cv,dx,dy,this.vw*zoom,this.vh*zoom);
                c.restore();
                this.motionFrame=true;
                this.app.onViewChange?.();
                this.scheduleTiles(true);
                clearTimeout(this.settleTimer);
                this.settleTimer=setTimeout(()=>{
                    this.settleTimer=0;
                    this.stillView=null;
                    this.lastViewKey=undefined;
                    this.draw();
                    this.scheduleFrame();
                },110);
                return;
            }
        }
        this.stillView=null;
        const frameKey = this.frameKey();
        if (this.d && this.baseKey === frameKey) {
            this.presentFrame(this.copies(), VS, true);
            return;
        }
        c.setTransform(1, 0, 0, 1, 0, 0);
        c.filter = 'none';
        c.fillStyle = this.app.topic() === 'magic' ? '#101523' : VS.bg;
        c.fillRect(0, 0, this.cv.width, this.cv.height);
        if (!this.d)
            return;
        const ks = this.copies(), W = this.W, H = this.H, s = v.s;
        // 镜头移动中的帧用较快的插值缩放底图与瓦片；停下约 0.15 秒后按高质量重画一帧
        const viewKey = [this.cv.width, this.cv.height, v.x, v.y, v.s].join(':');
        const moving = this.lastViewKey !== undefined && viewKey !== this.lastViewKey;
        this.lastViewKey = viewKey;
        clearTimeout(this.settleTimer);
        if (moving) {
            this.motionFrame = true;
            this.settleTimer = setTimeout(() => {
                this.settleTimer = 0;
                if (this.motionFrame) {
                    this.motionFrame = false;
                    this.draw();
                    this.scheduleFrame();
                }
            }, 130);
        }
        else
            this.motionFrame = false;
        c.imageSmoothingEnabled = true;
        c.imageSmoothingQuality = moving ? 'low' : 'high';
        const overview = this.backdrop();
        if (overview)
            for (const k of ks) {
                c.setTransform(dpr, 0, 0, dpr, 0, 0);
                c.drawImage(overview, v.x + k * W * s, v.y, W * s, H * s);
            }
        this.drawTiles(c, ks);
        if (!this.surfaceEnabled && !G.Studio?.isOpen && this.planetShore)
            this.planetShore.paint(c, { cx: (this.vw / 2 - v.x) / s, cy: (this.vh / 2 - v.y) / s,
                spanW: this.vw / s, spanH: this.vh / s, ow: this.cv.width, oh: this.cv.height }, this.app.topic());
        if (this.surfaceEnabled)
            this.renderSurfaceMask(ks, moving);
        if (this.app.drawHistory)
            this.app.drawHistory(c, this, this.lineCopies()); // 历史时间线：区块着色（在河流、海岸等矢量层之下）
        const app = this.app;
        // 风格滤镜：矢量层先画到离屏图层，最后整体套一次滤镜合成（避免逐个绘制调用加滤镜）
        let styled = VS.filter !== 'none';
        if (styled) {
            if (!this.vcv) {
                this.vcv = document.createElement('canvas');
            }
            if (this.vcv.width !== this.cv.width || this.vcv.height !== this.cv.height) {
                this.vcv.width = this.cv.width;
                this.vcv.height = this.cv.height;
            }
            const vctx = this.vcv.getContext('2d');
            if (vctx) {
                c = vctx;
                c.setTransform(1, 0, 0, 1, 0, 0);
                c.clearRect(0, 0, this.vcv.width, this.vcv.height);
                this.ctx = c;
            } else {
                styled = false;
            }
        }
        // 瓦片到达、同矢量层专题切换及纯平移拖动复用离屏矢量+注记层缓存，省去重复描边与注记绘制。
        const canUseOverlayCache = this.memoryPolicy?.pressure !== 'critical' && !styled && appTopic !== 'compo' && !this.surfaceEnabled &&
            (!app.tool || app.tool === 'info') &&
            !G.Studio?.isOpen && !G.Studio?.terrainDraft && !G.Studio?.politicalDraft && !G.Studio?.roadDraft && !G.Studio?.replacesMapRivers &&
            !G.Timeline?.on && !G.DeepMap?.layer && this.cv.width > 0 && this.cv.height > 0;
        const ovStaticKey = canUseOverlayCache ? this.overlayStaticKey() : '';
        const ovKey = canUseOverlayCache ? (ovStaticKey + '|' + v.x + '|' + v.y) : '';
        const cacheMatchesMeta = canUseOverlayCache && !!this.overlayCacheCanvas &&
            this.overlayCachePaths === this.paths && this.overlayCacheData === this.d &&
            this.overlayCacheStaticKey === ovStaticKey;
        const overlayCacheHit = cacheMatchesMeta && this.overlayCacheKey === ovKey;
        let overlayPanDx = 0, overlayPanDy = 0;
        let overlayPanReuse = false;
        if (!overlayCacheHit && moving && cacheMatchesMeta && this.overlayCacheView && this.overlayCacheView.s === v.s) {
            const period = W * s;
            let dx = v.x - this.overlayCacheView.x;
            if (period > 0)
                dx -= Math.round(dx / period) * period;
            const dy = v.y - this.overlayCacheView.y;
            if (Math.abs(dx) < this.vw * 0.45 && Math.abs(dy) < this.vh * 0.45) {
                overlayPanDx = dx;
                overlayPanDy = dy;
                overlayPanReuse = true;
            }
        }
        let cachingOverlay = false;
        if (overlayCacheHit) {
            mainCtx.setTransform(1, 0, 0, 1, 0, 0);
            mainCtx.drawImage(this.overlayCacheCanvas, 0, 0);
            mainCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
            app.drawTools && app.drawTools(mainCtx, this, ks);
        } else if (overlayPanReuse) {
            mainCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
            mainCtx.drawImage(this.overlayCacheCanvas, overlayPanDx, overlayPanDy, this.vw, this.vh);
            app.drawTools && app.drawTools(mainCtx, this, ks);
        } else {
            // 缩放运动中每帧比例都在变，不写注定下一帧作废的离屏缓存；静止帧或纯平移超界时刷新离屏缓存供后续平移复用
            const writeOverlayCache = canUseOverlayCache && (!moving || !this.overlayCacheView || this.overlayCacheView.s === v.s);
            if (writeOverlayCache) {
                const ovCv: HTMLCanvasElement = this.overlayCacheCanvas || (this.overlayCacheCanvas = document.createElement('canvas'));
                if (ovCv.width !== this.cv.width || ovCv.height !== this.cv.height) {
                    ovCv.width = this.cv.width;
                    ovCv.height = this.cv.height;
                }
                const ovCtx = ovCv.getContext('2d');
                if (ovCtx) {
                    ovCtx.setTransform(1, 0, 0, 1, 0, 0);
                    ovCtx.clearRect(0, 0, ovCv.width, ovCv.height);
                    c = ovCtx;
                    this.ctx = ovCtx;
                    cachingOverlay = true;
                }
            } else {
                this.overlayCacheKey = '';
                this.overlayCacheStaticKey = '';
                this.overlayCacheView = null;
            }
        try {
            this.renderOverlayPass(c, ks, VS, !cachingOverlay);
            if (cachingOverlay) {
                this.overlayCacheKey = ovKey;
                this.overlayCacheStaticKey = ovStaticKey;
                this.overlayCacheView = { x: v.x, y: v.y, s: v.s };
                this.overlayCachePaths = this.paths;
                this.overlayCacheData = this.d;
            }
        } finally {
            this.ctx = mainCtx;
        }
        if (cachingOverlay) {
            mainCtx.setTransform(1, 0, 0, 1, 0, 0);
            mainCtx.drawImage(this.overlayCacheCanvas, 0, 0);
            mainCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
            app.drawTools && app.drawTools(mainCtx, this, ks);
        }
        }
        // A moving camera invalidates its snapshot before it can ever be reused.
        // Build the full-resolution cache only once the same static view is drawn again.
        if (this.lastFrameKey === frameKey)
            this.saveFrame(styled, frameKey);
        this.lastFrameKey = frameKey;
        this.presentFrame(ks, VS, false);
        if(allowPreview) this.stillView={key:this.texKey,d:this.d,w:this.cv.width,h:this.cv.height,dpr,x:v.x,y:v.y,s:v.s};
        app.onViewChange && app.onViewChange();
        this.scheduleTiles(moving);
    };
    MP.renderOverlayPass = function (this: any, ctx: CanvasRenderingContext2D, ks: number[], VS: { filter: string; bg: string; coast?: string; font?: string; river?: string; political?: boolean }, drawTools: boolean) {
        let c = ctx;
        const app = this.app, dpr: number = this.dpr, v = this.view, W: number = this.W, s: number = v.s;
        const aux = app.aux, tab = app.tab, zr = this.zoomRel(), lv = levelOf(zr), topic = app.topic(), px = 1 / s, d = this.d, terrainDraft = G.Studio?.terrainDraft;
        let curK = 0; // 当前世界副本：V(path) 取该副本视口附近的子路径
        const V = (P: Path2D & { _view?: (x0: number, y0: number, x1: number, y1: number) => Path2D }) => P && P._view ? P._view(-v.x / s - curK * W, -v.y / s, (this.vw - v.x) / s - curK * W, (this.vh - v.y) / s) : P;
        const lineCopies: number[] = this.lineCopies();
        const each = (fn: (k: number) => void) => { for (const k of lineCopies) {
            curK = k;
            c.setTransform(dpr * s, 0, 0, dpr * s, dpr * (v.x + k * W * s), dpr * v.y);
            fn(k);
        } };
        c.lineJoin = 'round';
        c.lineCap = 'round';
        const historical = !!G.Timeline?.on;
        const POL = !!VS.political && !historical; // 政区图保留国界，经纬网遵循通用图层开关。
        const draftGeo = this.draftGeography(), smallLakes = draftGeo?.smallLakes || this.paths.smallLakes;
        if (aux.coast && !POL && topic !== 'compo' && !G.Render.analyticalTopics.has(topic))
            each(() => {
                c.save();
                if (this.detail?.inline) this.detail.clipTownLayer(c,curK,'coast');
                c.strokeStyle = VS.coast || 'rgba(110,150,185,.3)';
                c.lineWidth = 0.7 * px;
                c.stroke(V(draftGeo?.sea || this.paths.cont.sea));
                c.restore();
            });
        const compo = topic === 'compo', ovT: string | null = compo && aux.humA > 0.04 ? aux.hum : null;
        if (aux.lakes !== false && lv >= 1 && tab !== 'plates')
            each(() => {
                c.save();
                if (this.detail?.inline) this.detail.clipTownLayer(c,curK,'lake');
                c.fillStyle = compo ? '#cec5b5' : '#a9d2e6';
                c.strokeStyle = compo ? 'rgba(110,89,57,.85)' : 'rgba(72,122,160,.55)';
                c.lineWidth = 1.2 * px;
                const lakeLevels: number[] = lv >= 2 ? [0, 1] : [0];
                for (const k of lakeLevels)
                    c.stroke(V(smallLakes[k]));
                for (const k of lakeLevels)
                    c.fill(V(smallLakes[k]));
                c.restore();
            });
        if (compo && G.CompoMap)
            G.CompoMap.draw(this, c, app);
        const isPoiTopic = tab === 'human' && (topic === 'poi' || topic === 'heritage');
        const pf = app.poiFilter || { wonders: 1, works: 1, naturals: 1, heritage: 1, status: 'all' };
        const showWorksLayer = !terrainDraft && !(G.Timeline && G.Timeline.on) && tab !== 'plates' && d.works && d.works.length && (isPoiTopic ? pf.works !== 0 : !!aux.works);
        const riverCol = compo ? '#4d7590' : ((VSTYLE[aux.style] || VSTYLE['default']).river || '#4b8fc6');
        const workView = showWorksLayer && G.PoiRender ? { W, vx: v.x, vy: v.y, s, vw: this.vw, vh: this.vh, lv, zr, copies: lineCopies } : null;
        const workBaseOpts = workView ? {
            detailed: isPoiTopic,
            catFilter: isPoiTopic ? (app.workCat || null) : null,
            onlyAlive: isPoiTopic && pf.status === 'alive',
            compo,
            riverColor: riverCol
        } : null;
        const workCache: { workHits: unknown[]; workPoints: unknown[] } | null = workView ? { workHits: [], workPoints: [] } : null;
        const drawWorkLayer = (layers: string[]) => {
            if (!workView || !workCache) return;
            c.setTransform(dpr, 0, 0, dpr, 0, 0);
            const res = G.PoiRender.drawWorks(c, workView, d.works, { ...workBaseOpts, layers });
            if (res.workHits.length) workCache.workHits.push(...res.workHits);
            if (res.workPoints.length) workCache.workPoints.push(...res.workPoints);
        };
        const seasonal = tab === 'season' && app.sx.srivers;
        if ((aux.rivers || seasonal) && !G.Studio?.replacesMapRivers) {
            const rp = this.riverPaths(seasonal ? app.season : null), wf = Math.min(2.4, 0.85 + 0.35 * Math.log2(Math.max(1, zr)));
            const widths: number[] = [0.55, 0.8, 1.15, 1.6, 2.3], tierMax = Math.min(3, lv);
            each(() => {
                c.save();
                if (this.detail?.inline) this.detail.clipTownLayer(c,curK,'river');
                for (let t = tierMax; t >= 0; t--) {
                    const T = rp.byTier[t], fade = t < tierMax ? 1 : lv === 0 ? 1 : 0.8;
                    const RC = compo ? '#4d7590' : (VSTYLE[this.app.aux.style] || VSTYLE['default']).river;
                    c.strokeStyle = historical ? (fade < 1 ? 'rgba(78,129,154,.53)' : 'rgba(69,122,152,.73)') : RC ? (fade < 1 ? RC + 'd9' : RC) : fade < 1 ? 'rgba(75,143,198,.85)' : '#4b8fc6';
                    if (compo) {
                        c.save();
                        c.translate(0.8 * px, 0.9 * px);
                        c.strokeStyle = 'rgba(244,237,224,.8)';
                        for (let i = 0; i < 5; i++) {
                            c.lineWidth = Math.max(lv === 0 ? 0.8 : 0.6, widths[i] * wf * 0.75) * px;
                            c.stroke(V(T.cls[i]));
                        }
                        c.restore();
                        c.strokeStyle = fade < 1 ? 'rgba(77,117,144,.85)' : '#4d7590';
                    }
                    for (let i = 0; i < 5; i++) {
                        c.lineWidth = Math.max(lv === 0 ? 0.9 : 0.5, widths[i] * wf * (lv === 0 ? 1.3 : 1) * (historical ? .76 : compo ? .7 : 1)) * px;
                        c.stroke(V(T.cls[i]));
                    }
                    if (seasonal) {
                        c.setLineDash([2 * px, 2.5 * px]);
                        c.strokeStyle = 'rgba(75,143,198,.7)';
                        c.lineWidth = 0.7 * wf * px;
                        c.stroke(V(T.dry));
                        c.setLineDash([]);
                    }
                }
                c.strokeStyle = compo ? '#4d7590' : (VSTYLE[this.app.aux.style] || VSTYLE['default']).river || '#4b8fc6';
                this.strokeMeasuredRivers(c, rp, s, 1, V);
                this.drawRiverBeds(c, rp.beds, curK, tierMax, widths, wf);
                c.restore();
            });
        }
        drawWorkLayer(['canal']);
        const human = tab === 'human' || !!ovT, bTopic = ovT || topic, polTopic = human && POLITICAL_TOPIC[bTopic], showStates = !historical && (aux.borders || polTopic || (human && bTopic === 'system') || POL);
        if (tab !== 'plates' && tab !== 'season' && !terrainDraft && !G.Studio?.politicalDraft)
            each(() => {
                if (polTopic && (bTopic === 'province' || (lv >= 2 && !compo))) {
                    this.strokeProvinces(c, px, V(this.paths.borders.province));
                }
                if (human && bTopic === 'dejure') {
                    const DB = this.app.djRoot && this.paths.borders.dejureRoot ? this.paths.borders.dejureRoot : this.paths.borders.dejure;
                    if (this.app.djRoot) {
                        c.setLineDash([2.5 * px, 2 * px]);
                        c.strokeStyle = 'rgba(64,48,40,.38)';
                        c.lineWidth = 0.8 * px;
                        c.stroke(V(this.paths.borders.dejure));
                        c.setLineDash([]);
                    }
                    c.strokeStyle = 'rgba(255,255,255,.55)';
                    c.lineWidth = 2.6 * px;
                    c.stroke(V(DB));
                    c.strokeStyle = 'rgba(64,48,40,.82)';
                    c.lineWidth = 1.15 * px;
                    c.stroke(V(DB));
                    c.setLineDash([2 * px, 2.5 * px]);
                    c.strokeStyle = 'rgba(96,80,70,.6)';
                    c.lineWidth = 0.9 * px;
                    c.stroke(V(this.paths.borders.dejureEdge));
                    c.setLineDash([]);
                }
                if (aux.nominal) {
                    c.setLineDash([6 * px, 4 * px]);
                    c.strokeStyle = 'rgba(150,70,60,.6)';
                    c.lineWidth = 1.1 * px;
                    c.stroke(V(this.paths.borders.claim));
                    c.setLineDash([]);
                }
                if (showStates && POL) {
                    this.strokeCountries(c, px, V(this.paths.borders.country), V(this.paths.borders.frontier));
                }
                else if (showStates && compo) {
                    c.strokeStyle = 'rgba(240,232,212,.45)';
                    c.lineWidth = 2.4 * px;
                    c.stroke(V(this.paths.borders.country));
                    c.strokeStyle = 'rgba(84,54,34,.9)';
                    c.lineWidth = 1.15 * px;
                    c.stroke(V(this.paths.borders.country));
                    if (lv >= 1) {
                        c.setLineDash([1.2 * px, 2.6 * px]);
                        c.strokeStyle = 'rgba(110,80,60,.45)';
                        c.lineWidth = 0.8 * px;
                        c.stroke(V(this.paths.borders.frontier));
                        c.setLineDash([]);
                    }
                }
                else if (showStates) {
                    c.strokeStyle = 'rgba(255,255,255,.55)';
                    c.lineWidth = 3 * px;
                    c.stroke(V(this.paths.borders.country));
                    c.strokeStyle = 'rgba(70,52,44,.8)';
                    c.lineWidth = 1.25 * px;
                    c.stroke(V(this.paths.borders.country));
                    c.setLineDash([1.5 * px, 2.5 * px]);
                    c.strokeStyle = 'rgba(110,80,60,.6)';
                    c.lineWidth = 1 * px;
                    c.stroke(V(this.paths.borders.frontier));
                    c.setLineDash([]);
                }
            });
        drawWorkLayer(['defense']);
        const showTransport = aux.roads && tab !== 'plates' && !terrainDraft && !G.Studio?.roadDraft;
        if (showTransport && compo && this.cv.width > 0 && this.cv.height > 0) {
            const L: HTMLCanvasElement = this.roadLayer || (this.roadLayer = document.createElement('canvas'));
            if (L.width !== this.cv.width || L.height !== this.cv.height) {
                L.width = this.cv.width;
                L.height = this.cv.height;
            }
            const lc = L.getContext('2d')!, main = c, R = this.paths.roads, rw = Math.min(1.45, 0.85 + 0.17 * Math.log2(Math.max(1, zr)));
            lc.setTransform(1, 0, 0, 1, 0, 0);
            lc.clearRect(0, 0, L.width, L.height);
            c = lc;
            c.lineJoin = 'round';
            const st = (P: Path2D & { _view?: (x0: number, y0: number, x1: number, y1: number) => Path2D }, col: string, w: number, dash: number[] | null, cap?: CanvasLineCap, op?: GlobalCompositeOperation) => { c.globalCompositeOperation = op || 'source-over'; c.lineCap = cap || 'round'; c.setLineDash(dash ? dash.map((x: number) => x * rw * px) : []); c.strokeStyle = col; c.lineWidth = w * rw * px; c.stroke(V(P)); c.setLineDash([]); c.globalCompositeOperation = 'source-over'; };
            each(() => {
                st(R.sea, lv ? 'rgba(60,92,112,.68)' : 'rgba(48,84,107,.50)', lv ? 0.8 : 0.75, lv ? [3, 3.5] : [2.5, 3]);
                st(R.seaTrunk, 'rgba(52,84,106,.82)', 1.25, [5, 3.5]);
                if (R.seaMonsoon)
                    st(R.seaMonsoon, 'rgba(34,104,114,.82)', 1.15, [6, 2.5, 2, 2.5]);
                st(lv >= 1 ? R.river : R.riverTrunk, 'rgba(46,78,104,.75)', 1.2, [4, 3]);
            });
            c = main;
            c.save();
            c.setTransform(1, 0, 0, 1, 0, 0);
            c.globalCompositeOperation = 'multiply';
            c.globalAlpha = 0.92;
            c.drawImage(L, 0, 0);
            c.restore();
            this.drawSeaArrows(ks, lv, true);
        }
        if (showTransport && !compo) {
            const light = VS === VSTYLE['modern'];
            const strokes = MapView.roadStrokes(zr, light);
            const land = this.roadView().paths;
            each(() => {
                const R = this.paths.roads;
                c.save();
                if (light) c.globalAlpha = .56;
                c.setLineDash(lv ? [4 * px, 3.5 * px] : [2.5 * px, 3 * px]);
                c.strokeStyle = lv ? 'rgba(47,100,152,.58)' : 'rgba(39,85,129,.51)';
                c.lineWidth = (lv ? 1 : 0.78) * px;
                c.stroke(V(R.sea));
                c.setLineDash([6 * px, 4 * px]);
                c.strokeStyle = 'rgba(36,88,140,.76)';
                c.lineWidth = 1.55 * px;
                c.stroke(V(R.seaTrunk));
                if (R.seaMonsoon) {
                    c.setLineDash([6.5 * px, 2.6 * px, 2 * px, 2.6 * px]);
                    c.strokeStyle = 'rgba(26,112,126,.82)';
                    c.lineWidth = 1.45 * px;
                    c.stroke(V(R.seaMonsoon));
                }
                c.setLineDash([]);
                {
                    const RV = lv >= 1 ? R.river : R.riverTrunk, k = lv >= 2 ? 1.15 : 1;
                    c.setLineDash([5 * px * k, 3.2 * px * k]);
                    c.strokeStyle = light ? '#3069c2' : 'rgba(16,62,112,.78)';
                    c.lineWidth = 1.15 * px * k;
                    c.stroke(V(RV));
                    c.setLineDash([]);
                }
                if (this.detail?.inline) this.detail.clipTownLayer(c,curK,'atlasExits');
                for (const { key, color, width, alpha } of strokes) {
                    c.globalAlpha = alpha;
                    c.strokeStyle = color;
                    c.lineWidth = width * px;
                    c.stroke(V(land[key]));
                }
                c.restore();
                if (this.detail?.inline) this.detail.drawRoadApproaches(c, curK, strokes);
            });
            this.drawSeaArrows(ks, lv, false);
        }
        if (showTransport) each(() => {
            const tracks = V(this.paths.roads.rail);
            c.save();
            c.lineCap = 'butt';
            c.strokeStyle = '#f6eed7'; c.lineWidth = 4.4 * px; c.stroke(tracks);
            c.strokeStyle = '#303941'; c.lineWidth = 3 * px; c.stroke(tracks);
            c.setLineDash([4 * px, 4 * px]);
            c.strokeStyle = '#fcf5e2'; c.lineWidth = 1.45 * px; c.stroke(tracks);
            c.restore();
        });
        drawWorkLayer(['transport']);
        if (showTransport && lv >= 1)
            this.drawBridges(ks, lv);
        if (tab === 'plates') {
            each(() => { c.strokeStyle = '#d14b42'; c.lineWidth = 2 * px; c.stroke(V(this.paths.plates[1])); c.strokeStyle = '#e09a37'; c.lineWidth = 1.7 * px; c.setLineDash([5 * px, 3 * px]); c.stroke(V(this.paths.plates[2])); c.setLineDash([]); c.strokeStyle = '#2f5b4f'; c.lineWidth = 2.4 * px; c.stroke(V(this.paths.plates[0])); });
            this.drawPlateMarks(ks);
        }
        if (tab === 'season') {
            const weather = draftGeo?.source || this.d;
            const pressure = topic !== 'scurrent' && app.sx.pressure;
            const isobars = pressure && (draftGeo || this.paths).isobars[app.season];
            if (isobars)
                each(() => { c.strokeStyle = 'rgba(90,100,120,.5)'; c.lineWidth = 0.9 * px; c.stroke(V(isobars)); });
            if (topic === 'scurrent' && app.sx.currents)
                MapView.drawCurrentPaths(c, this, weather.currents);
            if (topic !== 'scurrent' && app.sx.wind && weather.winds)
                MapView.drawWindArrows(c, this, ks, weather.winds[app.season], weather.weatherGridWidth);
            if (pressure)
                MapView.drawPressureMarks(c, this, weather.isobars?.[app.season]?.ext, ks);
        }
        c.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (d.magic && topic === 'magic' && !terrainDraft && !app.aux.gray) {
            G.MagicMap.weather(c, d, this, app.magic, app.season, ks);
            G.MagicMap.draw(c, d, v, this.vw, this.vh, lv, app.magic, app.season);
        }
        drawWorkLayer(['point']);
        this.workHitCache = workCache;
        if (aux.landform && tab !== 'plates')
            this.drawSymbols(ks, zr);
        if (drawTools) app.drawTools && app.drawTools(c, this, ks);
        if (this.detail.inline || !this.detail.active || !this.detail.regionFade) this.drawLabels(ks, zr, lv);
    };
    MP.renderViewportExport = async function (this: any, opts: {
        cx: number;
        cy: number;
        spanW: number;
        spanH: number;
        ow: number;
        oh: number;
        logicalW: number;
        logicalH: number;
        fitScale: number;
        // Interactive projections can paint all symbols immediately while
        // waiting for finer rasters. File exports always request full detail.
        planetView?: boolean;
        previewOnly?: boolean;
        aux: Record<string, unknown>;
        sx?: Record<string, unknown>;
        onProgress?: (fraction: number, label: string) => void;
        checkCancelled?: () => void;
        onRenderId?: (id: number) => void;
    }): Promise<{ canvas: HTMLCanvasElement; stats: { z: number; total: number; memHits: number; diskHits: number; rendered: number } }> {
        const app = this.app;
        const mergedAux: Record<string, unknown> = { ...app.aux, ...opts.aux };
        const mergedSx: Record<string, unknown> = { ...app.sx, ...(opts.sx || {}) };
        const topic: string = this.rasterTopic();
        const season: number = app.season || 0;
        const rasterKey = this.rasterKeyFor(mergedAux, false);
        const exactBaseMatch = rasterKey === this.texKey && this.texDataKey === this.texKey && !!this.tex;
        const pxPerGrid = opts.ow / opts.spanW;
        const worldPx = pxPerGrid * this.W;
        const preview = opts.previewOnly && rasterKey === this.texKey && !this.surfaceEnabled ? this.backdrop() : null;
        if (opts.previewOnly && !preview) throw new DOMException('专题总览已切换', 'AbortError');
        const drawZ = this.exportTileZoom(worldPx, exactBaseMatch);
        const z = preview ? 0 : drawZ;
        const gx0 = opts.cx - opts.spanW / 2, gx1 = opts.cx + opts.spanW / 2;
        const gy0 = opts.cy - opts.spanH / 2, gy1 = opts.cy + opts.spanH / 2;
        const workerAux: Record<string, unknown> = {
            magicMode: app.magic?.mode,
            naturals: mergedAux['naturals'], elev: mergedAux['elev'], depth: mergedAux['depth'], lakes: mergedAux['lakes'],
            snow: mergedAux['snow'], frost: mergedAux['frost'], landform: mergedAux['landform'], rivers: mergedAux['rivers'],
            style: mergedAux['style'], coast: mergedAux['coast'], borders: mergedAux['borders'], nominal: mergedAux['nominal'],
            gray: !!mergedAux['gray'], djRoot: !!app.djRoot,
            hum: mergedAux['hum'], humA: app.topic() === 'compo' ? mergedAux['humA'] : 0,
            dpr: Math.min(3, window.devicePixelRatio || 1)
        };
        const outCv = document.createElement('canvas');
        outCv.width = opts.ow;
        outCv.height = opts.oh;
        const outCtx = outCv.getContext('2d');
        if (!outCtx) {
            outCv.width = outCv.height = 0;
            throw new Error('无法创建导出画布，请降低倍率或尺寸后重试');
        }
        const VS = G.Render.analyticalTopics.has(app.topic()) ? VSTYLE['default'] : VSTYLE[String(mergedAux['style'] || 'default')] || VSTYLE['default'];
        const tileImages = new Map<string, CanvasImageSource & MapTileResource>();
        const pinSet = new Set<string>();
        const pins = opts.planetView ? 'planetPins' : 'exportPins';
        const previousPins = this[pins];
        this[pins] = pinSet;
        let memHits = 0, diskHits = 0, rendered = 0, uniqueCount = 0;
        let tileList: MapTileCoord[] = [];
        try {
            if (preview && drawZ > 0) {
                // Synchronous snapshot. Reuse only complete, matching tiles already
                // resident in memory. Never queue a second set of worker jobs.
                tileList = this.tilesForBounds(drawZ, gx0, gy0, gx1, gy1, false);
                for (const t of tileList) {
                    const tile = this.tiles.get(this.tileKeyFor(rasterKey, drawZ, t.txm, t.ty));
                    if (tile?.img) tileImages.set(t.txm + ':' + t.ty, tile.img);
                }
                memHits = uniqueCount = tileImages.size;
            } else if (z > 0) {
                tileList = this.tilesForBounds(z, gx0, gy0, gx1, gy1, true);
                const uniqueTiles: MapTileCoord[] = [];
                const seen = new Set<string>();
                for (const t of tileList) {
                    const uk = t.txm + ':' + t.ty;
                    if (seen.has(uk)) continue;
                    seen.add(uk);
                    uniqueTiles.push(t);
                }
                uniqueCount = uniqueTiles.length;
                let cursor = 0, done = 0;
                const concurrency = limitMapJobs(this.memoryPolicy, G.AtlasViewport?.android ? 2 : 4);
                const worker = async () => {
                    while (cursor < uniqueTiles.length) {
                        opts.checkCancelled?.();
                        const t = uniqueTiles[cursor++];
                        const res = await this.acquireSharedTile(z, t.txm, t.ty, {
                            rasterKey, auxObj: workerAux, topic, season,
                            checkCancelled: opts.checkCancelled, pinSet, onRenderId: opts.onRenderId
                        });
                        tileImages.set(t.txm + ':' + t.ty, res.img);
                        if (res.source === 'memory') memHits++;
                        else if (res.source === 'disk') diskHits++;
                        else rendered++;
                        done++;
                        const hits = memHits + diskHits;
                        opts.onProgress?.(0.72 * (done / Math.max(1, uniqueCount)),
                            `加载瓦片 ${done}/${uniqueCount}` + (hits ? `（共享缓存命中 ${hits}）` : ''));
                    }
                };
                await Promise.all(Array.from({ length: Math.min(concurrency, uniqueTiles.length) }, worker));
            }
            opts.checkCancelled?.();
            opts.onProgress?.(0.75, '合成矢量图层与注记…');
            // 1. 底色与栅格瓦片（复用共享缓存）
            outCtx.setTransform(1, 0, 0, 1, 0, 0);
            outCtx.filter = 'none';
            outCtx.fillStyle = app.topic() === 'magic' ? '#101523' : VS.bg;
            outCtx.fillRect(0, 0, opts.ow, opts.oh);
            outCtx.imageSmoothingEnabled = true;
            outCtx.imageSmoothingQuality = 'high';
            const originX = opts.ow / 2 - opts.cx * pxPerGrid;
            const originY = opts.oh / 2 - opts.cy * pxPerGrid;
            const worldSpanPx = this.W * pxPerGrid;
            const k0 = Math.floor(-originX / worldSpanPx);
            const k1 = Math.floor((opts.ow - originX) / worldSpanPx);
            const ks: number[] = [];
            for (let k = k0; k <= k1; k++) ks.push(k);
            const overview = preview || (exactBaseMatch ? this.backdrop() : null);
            if (overview) {
                for (const k of ks)
                    outCtx.drawImage(overview, originX + k * worldSpanPx, originY, worldSpanPx, this.H * pxPerGrid);
            }
            if (drawZ > 0) {
                const { span } = this.tileGeom(drawZ);
                const tilePx = span * pxPerGrid;
                for (const t of tileList) {
                    const img = tileImages.get(t.txm + ':' + t.ty);
                    if (!img) continue;
                    const left = Math.round(originX + t.tx * tilePx);
                    const top = Math.round(originY + t.ty * tilePx);
                    const width = Math.round(originX + (t.tx + 1) * tilePx) - left;
                    const height = Math.round(originY + (t.ty + 1) * tilePx) - top;
                    if (width > 0 && height > 0) outCtx.drawImage(img, left, top, width, height);
                }
            }
            this.planetShore?.paint(outCtx, opts, app.topic());
            // 2. 矢量图层、符号与注记（同步切换上下文，零副作用）
            const exportDpr = opts.ow / opts.logicalW;
            const logicalS = opts.logicalW / opts.spanW;
            const exportView = { s: logicalS, x: opts.logicalW / 2 - opts.cx * logicalS, y: opts.logicalH / 2 - opts.cy * logicalS };
            const styled = VS.filter !== 'none';
            let exportVcv: HTMLCanvasElement | null = null;
            let vecCtx: CanvasRenderingContext2D = outCtx;
            if (styled) {
                exportVcv = document.createElement('canvas');
                exportVcv.width = opts.ow;
                exportVcv.height = opts.oh;
                const vctx = exportVcv.getContext('2d');
                if (vctx) vecCtx = vctx;
            }
            const saved = {
                cv: this.cv, ctx: this.ctx, vw: this.vw, vh: this.vh, dpr: this.dpr, view: this.view,
                vcv: this.vcv, roadLayer: this.roadLayer, exportFitScale: this.exportFitScale,
                hits: this.hits, cityDots: this.cityDots, fortDots: this.fortDots, heritageDots: this.heritageDots,
                holySites: this.holySites, wonderDots: this.wonderDots, naturalDots: this.naturalDots,
                workHitCache: this.workHitCache, font: FONT, aux: app.aux, sx: app.sx
            };
            try {
                FONT = VS.font || SERIFMap;
                this.cv = outCv;
                this.ctx = vecCtx;
                this.vw = opts.logicalW;
                this.vh = opts.logicalH;
                this.dpr = exportDpr;
                this.view = exportView;
                this.vcv = exportVcv;
                this.roadLayer = null;
                this.exportFitScale = opts.fitScale;
                app.aux = mergedAux;
                app.sx = mergedSx;
                if (app.drawHistory) app.drawHistory(outCtx, this, this.lineCopies());
                this.renderOverlayPass(vecCtx, ks, VS, false);
                app.drawHistoryDynamic?.(vecCtx, this, ks);
                if (exportVcv && vecCtx !== outCtx) {
                    outCtx.setTransform(1, 0, 0, 1, 0, 0);
                    outCtx.filter = VS.filter;
                    outCtx.drawImage(exportVcv, 0, 0);
                    outCtx.filter = 'none';
                }
                if (!G.Render.analyticalTopics.has(app.topic()))
                    this.drawDecor(outCtx, String(mergedAux['style'] || 'default'));
            } finally {
                if (this.roadLayer && this.roadLayer !== saved.roadLayer) {
                    this.roadLayer.width = this.roadLayer.height = 0;
                }
                if (exportVcv) exportVcv.width = exportVcv.height = 0;
                this.cv = saved.cv;
                this.ctx = saved.ctx;
                this.vw = saved.vw;
                this.vh = saved.vh;
                this.dpr = saved.dpr;
                this.view = saved.view;
                this.vcv = saved.vcv;
                this.roadLayer = saved.roadLayer;
                this.exportFitScale = saved.exportFitScale;
                this.hits = saved.hits;
                this.cityDots = saved.cityDots;
                this.fortDots = saved.fortDots;
                this.heritageDots = saved.heritageDots;
                this.holySites = saved.holySites;
                this.wonderDots = saved.wonderDots;
                this.naturalDots = saved.naturalDots;
                this.workHitCache = saved.workHitCache;
                FONT = saved.font;
                app.aux = saved.aux;
                app.sx = saved.sx;
            }
            return { canvas: outCv, stats: { z, total: uniqueCount, memHits, diskHits, rendered } };
        } catch (err) {
            outCv.width = outCv.height = 0;
            throw err;
        } finally {
            this[pins] = previousPins;
            this.trimTiles();
        }
    };
    // 海运航线沿线航向标：环流/顺流单向航道画单向航标，季风往返航道画双向换季标
