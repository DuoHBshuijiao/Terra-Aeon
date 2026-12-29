/* 导出台：高程图（SVG 矢量分层设色）、灰度地形（晕渲底图 PNG / 16·8 位高程数据 PNG）、各专题图（PNG，可多张打包 ZIP）。
   栅格全部由推演线程按条带渲染、边渲边压缩成 PNG，不经过大画布，分辨率只受时间约束。 */
(function (G: any) {
    'use strict';
    const SEASONS = ['春分', '夏至', '秋分', '冬至'];
    const TOPICS: [string, string, [string, string][]][] = [
        ['geo', '地理专题', [['terrain', '地形与水系'], ['compo', '综合地图'], ['koppen', '柯本气候分类'], ['biome', '生物群系'], ['soil', '土壤分析'], ['basin', '水文流域'], ['agri', '农业潜力'], ['habit', '宜居度'], ['veg', '植被覆盖'], ['magic', '魔法之风']]],
        ['human', '人文专题', [['pop', '人口分布'], ['species', '种族分布'], ['culture', '文明影响范围'], ['language', '语言影响范围'], ['religion', '宗教影响范围'], ['country', '国家疆域'], ['govern', '实际治理'], ['system', '行政制度'], ['province', '省份疆域'], ['dejure', '法理疆域'], ['poi', '兴趣点地图']]],
        ['season', '季节与板块', [...[0, 1, 2, 3].map((s): [string, string] => ['sprecip:' + s, '降水 · ' + SEASONS[s]]), ...[0, 1, 2, 3].map((s): [string, string] => ['stemp:' + s, '气温 · ' + SEASONS[s]]), ...[0, 1, 2, 3].map((s): [string, string] => ['smonsoon:' + s, '季风风场 · ' + SEASONS[s]]), ['scurrent', '洋流与沿岸气温 · 全年'], ['plates', '板块构造']]]
    ];
    const available = ([key]: [string, ...unknown[]]) => key !== 'magic' || !!app().data?.magic;
    const TOPIC_NAME: Record<string, string> = Object.fromEntries(TOPICS.flatMap((g: [string, string, Array<[string, string]>]) => g[2]));
    const LAND: [number, string][] = [[0, '#a9d18a'], [150, '#bcd98f'], [450, '#dfe29c'], [900, '#efd796'], [1500, '#e6b878'], [2200, '#d09062'], [3000, '#ae7452'], [3900, '#94705e'], [4800, '#d9d2cc'], [5600, '#f7f5f2']];
    const SEA: [number, string][] = [[-7000, '#86bcdc'], [-4500, '#93c6e2'], [-2500, '#a6d2ea'], [-900, '#b9ddee'], [-180, '#cbe7f3'], [0, '#d7eef6']];
    const PREFS = 'planet-export-prefs';
    const $ = <T extends HTMLElement = HTMLElement>(sel: string, root?: ParentNode | null): T | null => (root || document).querySelector<T>(sel);
    const esc = (x: unknown) => String(x ?? '').replace(/[&<>"]/g, (c: string) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as Record<string, string>)[c]);
    const fmtM = (v: number) => (v < 0 ? '−' : '') + Math.abs(Math.round(v)).toLocaleString('zh-CN') + ' m';
    const fmtMP = (n: number) => n >= 1e6 ? (n / 1e6).toFixed(n >= 1e8 ? 0 : 1) + ' MP' : Math.round(n / 1e3) + ' K';
    const fmtBytes = (n: number) => n >= 1 << 30 ? (n / (1 << 30)).toFixed(2) + ' GB' : n >= 1 << 20 ? (n / (1 << 20)).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
    const fmtTime = (s: number) => s < 60 ? Math.max(1, Math.round(s)) + ' 秒' : Math.round(s / 60) + ' 分钟';
    const safeName = (s: unknown) => String(s || '星球').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60);
    const hex = (c: string): number[] => [1, 3, 5].map((i: number) => parseInt(c.slice(i, i + 2), 16));
    const toHex = (a: number[]) => '#' + a.map((v: number) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
    function ramp(stops: [number, string][], v: number): string {
        if (v <= stops[0][0])
            return stops[0][1];
        for (let k = 1; k < stops.length; k++)
            if (v <= stops[k][0]) {
                const [a, ca] = stops[k - 1], [b, cb] = stops[k], t = (v - a) / (b - a), A = hex(ca), B = hex(cb);
                return toHex(A.map((x, i) => x + (B[i] - x) * t));
            }
        return stops[stops.length - 1][1];
    }
    // ---------- CRC32 / PNG 流式编码 / ZIP（仅存储） ----------
    const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++)
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        t[n] = c >>> 0;
    } return t; })();
    function crcUpdate(c: number, buf: Uint8Array): number { for (let i = 0; i < buf.length; i++)
        c = CRC_T[(c ^ buf[i]) & 255] ^ (c >>> 8); return c; }
    const u32 = (v: number): Uint8Array => new Uint8Array([v >>> 24 & 255, v >>> 16 & 255, v >>> 8 & 255, v & 255]);
    const enc = new TextEncoder();
    function chunk(type: string, data: Uint8Array): Uint8Array[] {
        const t = enc.encode(type), c = (crcUpdate(crcUpdate(0xffffffff, t), data) ^ 0xffffffff) >>> 0;
        return [u32(data.length), t, data, u32(c)];
    }
    class PngStream {
        declare w: number;
        declare h: number;
        declare bpp: number;
        declare rowBytes: number;
        declare prev: Uint8Array | Uint8ClampedArray;
        declare head: Uint8Array[];
        declare writer: WritableStreamDefaultWriter<BufferSource>;
        declare out: Uint8Array[];
        declare done: Promise<void>;
        constructor(w: number, h: number, { depth = 8, color = 2, text = {} }: { depth?: number; color?: number; text?: Record<string, string> } = {}) {
            this.w = w;
            this.h = h;
            this.bpp = (color === 6 ? 4 : color === 2 ? 3 : 1) * (depth / 8);
            this.rowBytes = w * this.bpp;
            this.prev = new Uint8Array(this.rowBytes);
            const ihdr = new Uint8Array(13);
            ihdr.set(u32(w), 0);
            ihdr.set(u32(h), 4);
            ihdr[8] = depth;
            ihdr[9] = color;
            this.head = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), ...chunk('IHDR', ihdr)];
            for (const [k, v] of Object.entries(text)) { // iTXt：UTF-8 文字说明（灰度对应的海拔写在这里）
                const kb = enc.encode(k), vb = enc.encode(v as string), d = new Uint8Array(kb.length + 5 + vb.length);
                d.set(kb, 0);
                d.set(vb, kb.length + 5);
                this.head.push(...chunk('iTXt', d));
            }
            const cs = new CompressionStream('deflate');
            this.writer = cs.writable.getWriter();
            const reader = cs.readable.getReader();
            this.out = [];
            this.done = (async () => { for (;;) {
                const { value, done } = await reader.read();
                if (done)
                    break;
                this.out.push(value);
            } })();
        }
        // rows 行原始像素（无滤波字节）；统一用 Up 滤波
        async write(raw: Uint8Array | Uint8ClampedArray, rows: number): Promise<void> {
            const rb = this.rowBytes, buf = new Uint8Array(rows * (rb + 1));
            let prev: Uint8Array | Uint8ClampedArray = this.prev;
            for (let r = 0; r < rows; r++) {
                const row = raw.subarray(r * rb, (r + 1) * rb), o = r * (rb + 1);
                buf[o] = 2;
                for (let i = 0; i < rb; i++)
                    buf[o + 1 + i] = row[i] - prev[i];
                prev = row;
            }
            this.prev = prev.slice();
            await this.writer.write(buf);
        }
        async finish() {
            await this.writer.close();
            await this.done;
            const parts = [...this.head];
            for (const d of this.out)
                parts.push(...chunk('IDAT', d));
            parts.push(...chunk('IEND', new Uint8Array(0)));
            let c = 0xffffffff, size = 0;
            for (const p of parts) {
                c = crcUpdate(c, p);
                size += p.length;
            }
            return { blob: new Blob(parts as BlobPart[], { type: 'image/png' }), crc: (c ^ 0xffffffff) >>> 0, size };
        }
        abort() {
            this.done.catch(() => { });
            this.writer.abort(new DOMException('导出已停止', 'AbortError')).catch(() => { });
        }
    }
    function zipStore(files: Array<{ name: string; crc: number; size: number; blob: Blob }>): Blob {
        const parts: BlobPart[] = [], central: ArrayBufferView[] = [], now = new Date();
        const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1), date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
        let offset = 0;
        for (const f of files) {
            const name = enc.encode(f.name), lh = new DataView(new ArrayBuffer(30));
            lh.setUint32(0, 0x04034b50, true);
            lh.setUint16(4, 20, true);
            lh.setUint16(6, 0x0800, true);
            lh.setUint16(10, time, true);
            lh.setUint16(12, date, true);
            lh.setUint32(14, f.crc, true);
            lh.setUint32(18, f.size, true);
            lh.setUint32(22, f.size, true);
            lh.setUint16(26, name.length, true);
            parts.push(lh, name, f.blob);
            const ch = new DataView(new ArrayBuffer(46));
            ch.setUint32(0, 0x02014b50, true);
            ch.setUint16(4, 20, true);
            ch.setUint16(6, 20, true);
            ch.setUint16(8, 0x0800, true);
            ch.setUint16(12, time, true);
            ch.setUint16(14, date, true);
            ch.setUint32(16, f.crc, true);
            ch.setUint32(20, f.size, true);
            ch.setUint32(24, f.size, true);
            ch.setUint16(28, name.length, true);
            ch.setUint32(42, offset, true);
            central.push(ch, name);
            offset += 30 + name.length + f.size;
        }
        const cdSize = central.reduce((s: number, p: { byteLength: number }) => s + p.byteLength, 0), end = new DataView(new ArrayBuffer(22));
        end.setUint32(0, 0x06054b50, true);
        end.setUint16(8, files.length, true);
        end.setUint16(10, files.length, true);
        end.setUint32(12, cdSize, true);
        end.setUint32(16, offset, true);
        return new Blob([...parts, ...central, end] as BlobPart[], { type: 'application/zip' });
    }
    function save(blob: Blob, name: string): void {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = name;
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 120000);
    }
    // 直接编码当前帧，保留跨经线的拼接、矢量标注与设备像素比。
    let encodingViewport = false;
    function saveViewport(): void {
        const a = app();
        const canvas = document.getElementById('map');
        const report = (message: string) => dlg?.open ? status(message) : a?.toast?.(message);
        if (!a?.data || !(canvas instanceof HTMLCanvasElement) || !canvas.width || !canvas.height)
            return report('请先打开地图');
        if (a.map?.waitingOverview) return report('正在切换专题，请稍后再导出');
        if (encodingViewport || job) return report('正在导出，请稍候');
        const name = String(document.getElementById('worldName')?.textContent || a.data.stats?.worldName || '世界')
            .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 100);
        const topic = a.topic();
        const label = TOPIC_NAME[topic + ':' + a.season] || TOPIC_NAME[topic] || '地图';
        const size = canvas.width + ' × ' + canvas.height;
        encodingViewport = true;
        try {
            const paths = pathData();
            const layers = dlg?.open && S?.vp ? S.vp.layers : syncViewportLayersFromApp().layers;
            let frame = canvas;
            const deep = document.getElementById('deep-map');
            const hasDeep = deep instanceof HTMLCanvasElement && !deep.hidden && deep.width && deep.height;
            const coordinates = document.getElementById('coordinateGrid');
            if (hasDeep || coordinates instanceof HTMLCanvasElement || paths?.visible || layers.measure || layers.route) {
                frame = document.createElement('canvas');
                frame.width = canvas.width;
                frame.height = canvas.height;
                const ctx = frame.getContext('2d');
                if (!ctx) throw new Error('无法合成地图');
                ctx.drawImage(paths?.visible ? a.captureBaseMap() : canvas, 0, 0);
                if (paths && (layers.measure || layers.route)) {
                    const { view, dpr } = a.map;
                    paintPaths(ctx, layers, view.x * dpr, view.y * dpr, view.s * dpr, canvas.width, dpr);
                }
                if (hasDeep) ctx.drawImage(deep, 0, 0);
                if (coordinates instanceof HTMLCanvasElement) ctx.drawImage(coordinates, 0, 0);
            }
            frame.toBlob(blob => {
                encodingViewport = false;
                if (!blob) return report('无法生成当前视野图片');
                save(blob, name + '-' + (hasDeep ? '深层地图' : label) + sourceTag(topic) + '-当前视野.png');
                report('已请求下载 · ' + (hasDeep ? '深层地图' : label) + ' · ' + size + ' 像素');
            }, 'image/png');
        } catch {
            encodingViewport = false;
            report('无法读取地图画布');
        }
    }
    if (typeof document !== 'undefined') document.getElementById('saveViewport')?.addEventListener('click', () => open('viewport'));
    // ---------- 当前视野自定义导出（倍率、自由比例、中心点拖动、图层、共享瓦片缓存） ----------
    interface ViewportState {
        cx: number;
        gridWorld: number;
        cy: number;
        spanW: number;
        spanH: number;
        baseS: number;
        baseDpr: number;
        fitScale: number;
        liveVw: number;
        liveVh: number;
        ratioMode: string;
        ratioW: number;
        ratioH: number;
        pad?: boolean;
        padWidth?: number;
        padHeight?: number;
        scale: number;
        layers: Record<string, boolean>;
        sx: Record<string, boolean>;
        gratStyle: GratStyle | 'follow';
        gratScale: 'composition' | 'output';
        gratCells: number;
    }
    type GratStyle = 'none' | 'grid' | 'ruler' | 'layout';
    interface GratBounds {
        lon0: number;
        lon1: number;
        lat0: number;
        lat1: number;
    }
    interface GratOverlayOptions {
        rivers?: boolean;
        borders?: boolean;
        graticule?: boolean;
        gratStyle?: GratStyle;
        gratCells?: number;
        riverColor?: string;
        riverK?: number;
        borderColor?: string;
        gratColor?: string;
        shift?: number;
        weather?: { srivers?: boolean; season?: number; wind?: boolean; currents?: boolean; pressure?: boolean } | null;
        magic?: unknown;
        season?: number;
        transparentWater?: { sea?: boolean; lakes?: boolean } | null;
        text?: Record<string, string>;
    }
    const GRAT_STEPS: readonly number[] = [
        1 / 3600, 2 / 3600, 5 / 3600, 10 / 3600, 15 / 3600, 30 / 3600,
        1 / 60, 2 / 60, 5 / 60, 10 / 60, 15 / 60, 30 / 60,
        1, 2, 5, 10, 15, 20, 30, 45, 60, 90
    ];
    const GRAT_CELL_CHOICES: readonly number[] = [4, 6, 8, 12, 16];
    const layoutRows = (cols: number) => cols === 4 ? 4 : cols / 2;
    function normGratStyle(value: unknown, legacyFlag?: unknown): GratStyle {
        if (value === 'grid' || value === 'ruler' || value === 'none' || value === 'layout') return value;
        return legacyFlag ? 'grid' : 'none';
    }
    function normGratCells(value: unknown, fallback: number = 12): number {
        const n = Math.round(Number(value));
        return GRAT_CELL_CHOICES.includes(n) ? n : fallback;
    }
    function normLon(lon: number): number {
        let v = ((lon + 180) % 360 + 360) % 360 - 180;
        if (v <= -180) v += 360;
        if (Math.abs(v) < 1e-9) v = 0;
        return v;
    }
    function pickGratStep(lonSpan: number, targetCells: number): number {
        const ideal = Math.max(1e-6, Math.abs(lonSpan) / Math.max(2, targetCells));
        let best = GRAT_STEPS[GRAT_STEPS.length - 1];
        let bestErr = Infinity;
        for (const s of GRAT_STEPS) {
            const err = Math.abs(Math.log(s / ideal));
            if (err < bestErr) {
                bestErr = err;
                best = s;
            }
        }
        return best;
    }
    function fmtGratDeg(value: number, isLat: boolean, step: number): string {
        const v = isLat ? Math.max(-90, Math.min(90, value)) : normLon(value);
        const abs = Math.abs(v);
        const hemi = abs < 1e-7 ? '' : isLat ? (v > 0 ? 'N' : 'S') : (v > 0 ? 'E' : 'W');
        if (step >= 1 - 1e-9) {
            const deg = Math.round(abs);
            return deg === 0 ? '0°' : deg === 180 && !isLat ? '180°' : `${deg}°${hemi}`;
        }
        if (step >= 1 / 60 - 1e-9) {
            const totalMin = Math.round(abs * 60);
            const deg = Math.floor(totalMin / 60);
            const min = totalMin % 60;
            if (deg === 0 && min === 0) return '0°';
            return min === 0 ? `${deg}°${hemi}` : `${deg}°${String(min).padStart(2, '0')}′${hemi}`;
        }
        const totalSec = Math.round(abs * 3600);
        const deg = Math.floor(totalSec / 3600);
        const min = Math.floor((totalSec % 3600) / 60);
        const sec = totalSec % 60;
        if (deg === 0 && min === 0 && sec === 0) return '0°';
        if (sec === 0) return min === 0 ? `${deg}°${hemi}` : `${deg}°${String(min).padStart(2, '0')}′${hemi}`;
        return `${deg}°${String(min).padStart(2, '0')}′${String(sec).padStart(2, '0')}″${hemi}`;
    }
    function fullWorldGratBounds(shift?: number): GratBounds {
        const w = world();
        const sh = shift ?? S?.shift ?? 0;
        const lon0 = -180 + (mod(sh, w.W) / w.W) * 360;
        return { lon0, lon1: lon0 + 360, lat0: 90, lat1: -90 };
    }
    function viewportGratBounds(vp: ViewportState): GratBounds {
        const w = world();
        const lon0 = -180 + ((vp.cx - vp.spanW / 2) / w.W) * 360;
        const lon1 = -180 + ((vp.cx + vp.spanW / 2) / w.W) * 360;
        const lat0 = 90 - ((vp.cy - vp.spanH / 2) / w.H) * 180;
        const lat1 = 90 - ((vp.cy + vp.spanH / 2) / w.H) * 180;
        return { lon0, lon1, lat0, lat1 };
    }
    function followGrid(vp: ViewportState) {
        const m = app().map, geo: typeof coordinatesMap = m.coordinates;
        const w = world(), b = viewportGratBounds(vp);
        // 预览与成图共用实际取景范围。保留构图按屏幕逻辑像素计算，重排按最终图像像素计算。
        const reflow = vp.gratScale === 'output' && geo.options.mode === 'screen';
        const vw = Math.max(32, vp.spanW * vp.baseS), vh = Math.max(32, vp.spanH * vp.baseS);
        const met = reflow ? viewportMetrics(vp) : null;
        const width = (met?.ow ?? vw) * w.W / vp.spanW, height = (met?.oh ?? vh) * w.H / vp.spanH;
        const view = { vw: met?.ow ?? vw, vh: met?.oh ?? vh, width, height, x: -((b.lon0 + 180) / 360 + vp.gridWorld) * width, y: (b.lat0 - 90) * height / 180 };
        const step = app().aux.grid ? geo.step(view, geo.options, m.gridStep) : null;
        const tilt = app().aux.polar ? app().data.cfg.tilt : null;
        return { view, step, tilt, geo, reflow };
    }
    function gratStepNote(bounds: GratBounds, style: ViewportState['gratStyle'], cells: number): string {
        if (style === 'none') return '不输出经纬线、极圈或边尺。';
        if (style === 'follow') {
            const { geo, step, tilt, reflow } = followGrid(S.vp);
            if (!step) return tilt === null ? '地图未开经纬线和极圈，成图无网格。' : '仅跟随地图绘制极圈与极点。';
            const spacing = geo.options.mode === 'screen'
                ? (reflow ? '重排后每 ' : '保留构图，每 ') + geo.options.spacing + (reflow ? ' 个输出像素' : ' 个屏幕像素') + '一线。'
                : '保持地图角距。';
            return spacing + geo.describe(step) + (tilt === null ? '' : ' · 含极圈与极点');
        }
        if (style === 'layout') return `版面精确等分为 ${cells} 列 × ${layoutRows(cells)} 行，共 ${cells * layoutRows(cells)} 格。分隔线随画幅移动，不标经纬度。`;
        const step = pickGratStep(bounds.lon1 - bounds.lon0, cells);
        const cols = Math.max(1, Math.ceil(bounds.lon1 / step - 1e-8) - Math.floor(bounds.lon0 / step + 1e-8));
        const rows = Math.max(1, Math.ceil(bounds.lat0 / step - 1e-8) - Math.floor(bounds.lat1 / step + 1e-8));
        const stepLabel = step >= 1 ? `${Math.round(step)}°` : step >= 1 / 60
            ? `${Math.round(step * 60)}′` : `${Math.round(step * 3600)}″`;
        return `目标横向约 ${cells} 格，实际步长 ${stepLabel}。含边缘余格共 ${cols} 列 × ${rows} 行。`;
    }
    function gratRow(key: string, style: ViewportState['gratStyle'], cells: number, bounds: GratBounds): string {
        const styles = [['none', '无', '']];
        if (key === 'vp') styles.push(['follow', '跟随地图', '']);
        styles.push(['grid', '自定网格', '按经纬度'], ['ruler', '边尺', '左侧与上侧'], ['layout', '版面等分', '精确行列']);
        let sub = '';
        if (style === 'follow' && app().aux.grid && app().map.coordinates.options.mode === 'screen') {
            sub = seg(key, 'gratScale', [['composition', '保留构图', '随倍率放大'], ['output', '按输出像素重排', '保持像素间距']], S.vp.gratScale);
        } else if (style !== 'none' && style !== 'follow') {
            const choices = GRAT_CELL_CHOICES.map(n => [n, style === 'layout' ? `${n} × ${layoutRows(n)}` : `约 ${n} 格`, '']);
            sub = seg(key, 'gratCells', choices, cells);
        }
        const note = gratStepNote(bounds, style, cells);
        return row('网格与边尺', seg(key, 'gratStyle', styles, style) + (sub ? '<div class="xp-vp-subrow">' + sub + '</div>' : ''),
            '<span data-grid-note>' + note + '</span>');
    }
    function drawViewportGrid(ctx: CanvasRenderingContext2D, vp: ViewportState, width: number, height: number, ox = 0, oy = 0, preview = false) {
        if (vp.gratStyle === 'none') return;
        if (vp.gratStyle !== 'follow') {
            drawGratCanvas(ctx, width, height, viewportGratBounds(vp), vp.gratStyle, vp.gratCells, { ox, oy, preview });
            return;
        }
        const { view, geo, step, tilt } = followGrid(vp);
        if (!step && tilt === null) return;
        ctx.save();
        ctx.setTransform(width / view.vw, 0, 0, height / view.vh, ox, oy);
        geo.paint(ctx, view, step, tilt, undefined, preview && width / view.vw < .6);
        ctx.restore();
    }
    function drawGratCanvas(
        ctx: CanvasRenderingContext2D,
        ow: number,
        oh: number,
        bounds: GratBounds,
        style: GratStyle,
        cells: number,
        opts?: { ox?: number; oy?: number; yOff?: number; lineColor?: string | undefined; preview?: boolean }
    ): void {
        if (style === 'none' || ow <= 16 || oh <= 16) return;
        const ox = opts?.ox ?? 0;
        const oy = opts?.oy ?? 0;
        const yOff = opts?.yOff ?? 0;
        const lonSpan = bounds.lon1 - bounds.lon0;
        const latSpan = bounds.lat0 - bounds.lat1;
        if (!Number.isFinite(lonSpan) || !Number.isFinite(latSpan) || lonSpan <= 1e-9 || latSpan <= 1e-9) return;
        const step = pickGratStep(lonSpan, cells);
        const firstLon = Math.ceil((bounds.lon0 - 1e-9) / step) * step;
        const lastLon = bounds.lon1 + 1e-9;
        const firstLat = Math.ceil((bounds.lat1 - 1e-9) / step) * step;
        const lastLat = bounds.lat0 + 1e-9;
        const minSide = Math.min(ow, oh);
        const scale = Math.max(0.75, minSide / 800);
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, ox, oy - yOff);
        if (style === 'layout') {
            const rows = layoutRows(cells);
            ctx.beginPath();
            for (let i = 1; i < cells; i++) { ctx.moveTo(ow * i / cells, 0); ctx.lineTo(ow * i / cells, oh); }
            for (let j = 1; j < rows; j++) { ctx.moveTo(0, oh * j / rows); ctx.lineTo(ow, oh * j / rows); }
            ctx.lineWidth = 2 * scale;
            ctx.strokeStyle = 'rgba(0,0,0,.35)';
            ctx.stroke();
            ctx.lineWidth = scale;
            ctx.strokeStyle = 'rgba(255,255,255,.85)';
            ctx.stroke();
            ctx.restore();
            return;
        }
        if (style === 'grid') {
            const lw = Math.max(0.75, Math.min(4, 1.0 * scale));
            const mainColor = opts?.lineColor || 'rgba(255,255,255,0.68)';
            const haloColor = 'rgba(0,0,0,0.26)';
            const drawPath = (majorOnly: boolean) => {
                ctx.beginPath();
                let guard = 0;
                for (let lon = firstLon; lon <= lastLon && guard++ < 200; lon += step) {
                    const nl = normLon(lon);
                    const isMajor = Math.abs(nl) < 1e-7 || Math.abs(Math.abs(nl) - 180) < 1e-7;
                    if (majorOnly !== isMajor) continue;
                    const x = ((lon - bounds.lon0) / lonSpan) * ow;
                    if (x < -1 || x > ow + 1) continue;
                    ctx.moveTo(x, 0);
                    ctx.lineTo(x, oh);
                }
                guard = 0;
                for (let lat = firstLat; lat <= lastLat && guard++ < 200; lat += step) {
                    const isMajor = Math.abs(lat) < 1e-7;
                    if (majorOnly !== isMajor) continue;
                    const y = ((bounds.lat0 - lat) / latSpan) * oh;
                    if (y < -1 || y > oh + 1) continue;
                    ctx.moveTo(0, y);
                    ctx.lineTo(ow, y);
                }
            };
            ctx.lineCap = 'butt';
            drawPath(false);
            ctx.strokeStyle = haloColor;
            ctx.lineWidth = lw * 2.1;
            ctx.stroke();
            ctx.strokeStyle = mainColor;
            ctx.lineWidth = lw;
            ctx.stroke();
            drawPath(true);
            ctx.strokeStyle = haloColor;
            ctx.lineWidth = lw * 2.8;
            ctx.stroke();
            ctx.strokeStyle = mainColor;
            ctx.lineWidth = lw * 1.6;
            ctx.stroke();
            if (!opts?.preview || minSide >= 120) {
                const fs = Math.max(12, Math.min(34, Math.round(12 * scale)));
                const pad = Math.max(4, Math.round(5 * scale));
                ctx.font = `600 ${fs}px system-ui, -apple-system, "Segoe UI", sans-serif`;
                ctx.lineJoin = 'round';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'top';
                let guard = 0, right = pad;
                for (let lon = firstLon; lon <= lastLon && guard++ < 200; lon += step) {
                    const x = ((lon - bounds.lon0) / lonSpan) * ow;
                    if (x < fs * 2.6 || x > ow - fs * 2.2) continue;
                    const txt = fmtGratDeg(lon, false, step);
                    const half = ctx.measureText(txt).width / 2;
                    if (x - half < right + 5 || x + half > ow - pad) continue;
                    right = x + half;
                    ctx.strokeStyle = 'rgba(0,0,0,0.62)';
                    ctx.lineWidth = Math.max(2, fs * 0.28);
                    ctx.strokeText(txt, x, pad);
                    ctx.fillStyle = '#ffffff';
                    ctx.fillText(txt, x, pad);
                }
                ctx.textAlign = 'left';
                ctx.textBaseline = 'bottom';
                guard = 0;
                let lastY = oh + fs;
                for (let lat = firstLat; lat <= lastLat && guard++ < 200; lat += step) {
                    const y = ((bounds.lat0 - lat) / latSpan) * oh;
                    if (y < fs * 2.5 || y > oh - pad || lastY - y < fs * 1.5) continue;
                    lastY = y;
                    const txt = fmtGratDeg(lat, true, step);
                    ctx.strokeStyle = 'rgba(0,0,0,0.62)';
                    ctx.lineWidth = Math.max(2, fs * 0.28);
                    ctx.strokeText(txt, pad, y - Math.max(2, Math.round(2 * scale)));
                    ctx.fillStyle = '#ffffff';
                    ctx.fillText(txt, pad, y - Math.max(2, Math.round(2 * scale)));
                }
            }
            ctx.restore();
            return;
        }
        // style === 'ruler': cartographic rulers on top (longitude) and left (latitude)
        const ruler = opts?.preview
            ? Math.max(14, Math.min(28, Math.round(minSide * 0.085)))
            : Math.max(22, Math.min(96, Math.round(minSide * 0.036)));
        const band = Math.max(3, Math.round(ruler * 0.2));
        const borderW = Math.max(1, Math.round(scale * 0.9));
        const tickW = Math.max(0.9, scale * 0.9);
        const fs = Math.max(8, Math.min(34, Math.round(ruler * 0.4)));
        const bg = 'rgba(248, 246, 240, 0.94)';
        const ink = '#1e252e';
        const subTick = step / 4;
        // Top longitude ruler
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, ow, ruler);
        // Left latitude ruler
        ctx.fillRect(0, 0, ruler, oh);
        // Alternating black/white bar band along top ruler
        const startLonBar = Math.floor(bounds.lon0 / step) * step;
        let idx = Math.floor(bounds.lon0 / step);
        let guard = 0;
        for (let lon = startLonBar; lon < lastLon && guard++ < 200; lon += step, idx++) {
            const x0 = Math.max(ruler, ((lon - bounds.lon0) / lonSpan) * ow);
            const x1 = Math.min(ow, ((lon + step - bounds.lon0) / lonSpan) * ow);
            if (x1 > x0) {
                ctx.fillStyle = ((idx % 2) + 2) % 2 === 0 ? ink : '#ffffff';
                ctx.fillRect(x0, ruler - band, x1 - x0, band);
            }
        }
        // Alternating black/white bar band along left ruler
        const startLatBar = Math.floor(bounds.lat1 / step) * step;
        idx = Math.floor(bounds.lat1 / step);
        guard = 0;
        for (let lat = startLatBar; lat < lastLat && guard++ < 200; lat += step, idx++) {
            const y0 = Math.max(ruler, ((bounds.lat0 - (lat + step)) / latSpan) * oh);
            const y1 = Math.min(oh, ((bounds.lat0 - lat) / latSpan) * oh);
            if (y1 > y0) {
                ctx.fillStyle = ((idx % 2) + 2) % 2 === 0 ? ink : '#ffffff';
                ctx.fillRect(ruler - band, y0, band, y1 - y0);
            }
        }
        // Minor & major ticks
        ctx.strokeStyle = ink;
        ctx.lineWidth = tickW;
        ctx.beginPath();
        const firstSubLon = Math.ceil((bounds.lon0 - 1e-9) / subTick) * subTick;
        guard = 0;
        for (let lon = firstSubLon; lon <= lastLon && guard++ < 800; lon += subTick) {
            const x = ((lon - bounds.lon0) / lonSpan) * ow;
            if (x < ruler || x > ow) continue;
            const isMaj = Math.abs(lon / step - Math.round(lon / step)) < 1e-5;
            const tLen = isMaj ? Math.round(ruler * 0.42) : Math.round(ruler * 0.28);
            ctx.moveTo(x, ruler - tLen);
            ctx.lineTo(x, ruler);
        }
        const firstSubLat = Math.ceil((bounds.lat1 - 1e-9) / subTick) * subTick;
        guard = 0;
        for (let lat = firstSubLat; lat <= lastLat && guard++ < 800; lat += subTick) {
            const y = ((bounds.lat0 - lat) / latSpan) * oh;
            if (y < ruler || y > oh) continue;
            const isMaj = Math.abs(lat / step - Math.round(lat / step)) < 1e-5;
            const tLen = isMaj ? Math.round(ruler * 0.42) : Math.round(ruler * 0.28);
            ctx.moveTo(ruler - tLen, y);
            ctx.lineTo(ruler, y);
        }
        ctx.stroke();
        // Borders
        ctx.strokeStyle = ink;
        ctx.lineWidth = borderW;
        ctx.beginPath();
        ctx.moveTo(0, ruler - band);
        ctx.lineTo(ow, ruler - band);
        ctx.moveTo(0, ruler);
        ctx.lineTo(ow, ruler);
        ctx.moveTo(ruler - band, 0);
        ctx.lineTo(ruler - band, oh);
        ctx.moveTo(ruler, 0);
        ctx.lineTo(ruler, oh);
        ctx.stroke();
        // Corner square
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, ruler, ruler);
        ctx.strokeStyle = ink;
        ctx.lineWidth = borderW;
        ctx.strokeRect(0, 0, ruler, ruler);
        ctx.beginPath();
        ctx.moveTo(ruler * 0.3, ruler * 0.7);
        ctx.lineTo(ruler * 0.7, ruler * 0.7);
        ctx.lineTo(ruler * 0.7, ruler * 0.3);
        ctx.stroke();
        // Coordinate labels
        ctx.fillStyle = ink;
        ctx.font = `600 ${fs}px system-ui, -apple-system, "Segoe UI", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const lonLabelY = (ruler - band) * 0.5;
        let lastLabelX = -Infinity;
        guard = 0;
        for (let lon = firstLon; lon <= lastLon && guard++ < 200; lon += step) {
            const x = ((lon - bounds.lon0) / lonSpan) * ow;
            const txt = fmtGratDeg(lon, false, step);
            const halfW = ctx.measureText(txt).width * 0.56;
            if (x - halfW < ruler + 3 || x + halfW > ow - 3 || x - lastLabelX < halfW * 2 + 6) continue;
            ctx.fillText(txt, x, lonLabelY);
            lastLabelX = x;
        }
        const latLabelX = (ruler - band) * 0.5;
        let lastLabelY = Infinity;
        guard = 0;
        for (let lat = firstLat; lat <= lastLat && guard++ < 200; lat += step) {
            const y = ((bounds.lat0 - lat) / latSpan) * oh;
            const txt = fmtGratDeg(lat, true, step);
            const halfW = ctx.measureText(txt).width * 0.56;
            if (y - halfW < ruler + 3 || y + halfW > oh - 3 || lastLabelY - y < halfW * 2 + 6) continue;
            ctx.save();
            ctx.translate(latLabelX, y);
            ctx.rotate(-Math.PI / 2);
            ctx.fillText(txt, 0, 0);
            ctx.restore();
            lastLabelY = y;
        }
        ctx.restore();
    }
    interface ViewportMetrics {
        logicalW: number;
        logicalH: number;
        basePxW: number;
        basePxH: number;
        maxScale: number;
        scale: number;
        ow: number;
        oh: number;
        frameW: number;
        frameH: number;
        pxPerGrid: number;
        worldPx: number;
        bounds: { gx0: number; gy0: number; gx1: number; gy1: number };
        cache: { z: number; total: number; unique: number; memHits: number; diskHits: number };
    }
    const VP_RATIOS: [string, string][] = [
        ['current', '当前画布'], ['16:9', '16:9'], ['4:3', '4:3'], ['3:2', '3:2'],
        ['1:1', '1:1'], ['2:1', '2:1'], ['9:16', '9:16'], ['free', '自由比例']
    ];
    const VP_RATIO_VAL: Record<string, [number, number]> = {
        '16:9': [16, 9], '4:3': [4, 3], '3:2': [3, 2], '1:1': [1, 1], '2:1': [2, 1], '9:16': [9, 16]
    };
    const VP_LAYER_GROUPS: [string, [string, string][]][] = [
        ['地表与水文', [['elev', '高程设色'], ['depth', '海深设色'], ['coast', '海岸与等高线'], ['lakes', '湖泊'], ['rivers', '河流'], ['snow', '积雪与海冰'], ['frost', '冻土潜势']]],
        ['政区与交通', [['borders', '国界与国名'], ['nominal', '名义势力'], ['roads', '交通网络']]],
        ['注记与符号', [['names', '地理名称'], ['cities', '城市聚落'], ['landform', '地貌符号'], ['works', '重大工程'], ['wonders', '奇观'], ['naturals', '自然胜景']]]
    ];
    const VP_SEASON_LAYERS: [string, string][] = [['wind', '风向'], ['pressure', '气压'], ['currents', '洋流'], ['srivers', '季节河流']];
    const VP_LAYER_KEYS = VP_LAYER_GROUPS.flatMap(([, items]) => items.map(([k]) => k));
    interface ExportPaths {
        measure: number[] | null;
        route: Float32Array | null;
        visible: boolean;
        showMeasure: boolean;
        showRoute: boolean;
    }
    const pathData = (): ExportPaths | undefined => app()?.toolPaths?.();
    function pathOptions(): [string, string][] {
        const paths = pathData(), options: [string, string][] = [];
        if (paths?.measure) options.push(['measure', '本次测量']);
        if (paths?.route) options.push(['route', '当前路线']);
        return options;
    }
    // 与地图使用同一条经线展开逻辑，输出只保留线，不将编辑手柄和半截编号烘入图片。
    function paintPaths(ctx: CanvasRenderingContext2D, layers: Record<string, boolean>,
        x: number, y: number, scale: number, width: number, unit: number) {
        if (!layers['measure'] && !layers['route']) return;
        const data = pathData(), W = app().data.W;
        for (const key of ['route', 'measure'] as const) {
            const pts = data?.[key];
            if (!pts || !layers[key]) continue;
            const path = new Path2D() as Path2D & { west: number; east: number };
            G.MapView.traceLine(path, pts, W);
            const copies = G.MapView.lineCopies(W, path.west, path.east, -x / scale - 5, (width - x) / scale + 5);
            ctx.save();
            ctx.lineJoin = 'round';
            for (const k of copies) {
                ctx.setTransform(scale, 0, 0, scale, x + k * W * scale, y);
                const px = unit / scale;
                const measure = key === 'measure';
                ctx.setLineDash(measure ? [7 * px, 5 * px] : []);
                ctx.lineWidth = (measure ? 5 : 6) * px;
                ctx.strokeStyle = 'rgba(255,255,255,.85)';
                ctx.stroke(path);
                ctx.lineWidth = (measure ? 2.2 : 3.5) * px;
                ctx.strokeStyle = measure ? '#c35208' : '#1a73e8';
                ctx.stroke(path);
            }
            ctx.restore();
        }
    }
    const VP_MAX_SIDE = 16384;
    function vpMaxPixels(): number {
        const lowMem = Boolean(G.AndroidDownload) || ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4) < 4;
        return lowMem ? 64 * 1024 * 1024 : 128 * 1024 * 1024;
    }
    function syncViewportLayersFromApp(): { layers: Record<string, boolean>; sx: Record<string, boolean> } {
        const a = app(), aux = a?.aux || {}, sx0 = a?.sx || {};
        const layers: Record<string, boolean> = {};
        for (const k of VP_LAYER_KEYS) layers[k] = k === 'lakes' ? aux.lakes !== false : !!aux[k];
        const paths = pathData();
        layers['measure'] = !!(paths?.showMeasure && paths.measure);
        layers['route'] = !!(paths?.showRoute && paths.route);
        const sx: Record<string, boolean> = {};
        for (const [k] of VP_SEASON_LAYERS) sx[k] = !!sx0[k];
        return { layers, sx };
    }
    function captureViewportState(savedScale?: number, savedGratStyle?: unknown, savedGratCells?: unknown): ViewportState {
        const a = app(), m = a.map, w = world();
        const liveVw = Math.max(1, m?.vw || 1280);
        const liveVh = Math.max(1, m?.vh || 720);
        const baseDpr = Math.max(1, m?.dpr || 1);
        const baseS = Math.max(1e-4, m?.view?.s || (liveVw / w.W));
        const fitScale = Math.max(1e-4, typeof m?.fitScale === 'function' ? m.fitScale() : Math.min(liveVw / w.W, liveVh / w.H));
        const spanW = Math.min(w.W * 1.5, Math.max(4, liveVw / baseS));
        const spanH = Math.min(w.H, Math.max(4, liveVh / baseS));
        const rawCx = m?.view ? (liveVw / 2 - m.view.x) / baseS : w.W / 2;
        const rawCy = m?.view ? (liveVh / 2 - m.view.y) / baseS : w.H / 2;
        const cx = mod(rawCx, w.W);
        const cy = clampVpY(rawCy, spanH, w.H);
        const { layers, sx } = syncViewportLayersFromApp();
        const scale = Number.isFinite(savedScale) && (savedScale as number) >= 0.5 ? (savedScale as number) : 1;
        return {
            cx, cy, spanW, spanH, baseS, baseDpr, fitScale, liveVw, liveVh, gridWorld: Math.floor(rawCx / w.W),
            ratioMode: 'current', ratioW: Math.round(liveVw), ratioH: Math.round(liveVh),
            scale, layers, sx,
            gratStyle: savedGratStyle == null || savedGratStyle === 'follow' ? 'follow' : normGratStyle(savedGratStyle),
            gratScale: 'composition',
            gratCells: normGratCells(savedGratCells, 12)
        };
    }
    function clampVpY(cy: number, spanH: number, H: number): number {
        if (spanH >= H) return H / 2;
        return Math.max(spanH / 2, Math.min(H - spanH / 2, cy));
    }
    function gcdInt(a: number, b: number): number {
        let x = Math.max(1, Math.round(Math.abs(a))), y = Math.max(1, Math.round(Math.abs(b)));
        while (y) { const t = x % y; x = y; y = t; }
        return x || 1;
    }
    function updateVpRatioNumbers(vp: ViewportState): void {
        const w = Math.max(1, Math.round(vp.spanW * 10)), h = Math.max(1, Math.round(vp.spanH * 10));
        const g = gcdInt(w, h);
        const rw = Math.round(w / g), rh = Math.round(h / g);
        if (rw <= 999 && rh <= 999) {
            vp.ratioW = rw;
            vp.ratioH = rh;
        } else {
            vp.ratioW = Math.max(1, Math.round((vp.spanW / Math.max(1e-4, vp.spanH)) * 100));
            vp.ratioH = 100;
        }
    }
    function applyViewportRatio(vp: ViewportState, mode: string, customW?: number, customH?: number): void {
        const w = world();
        vp.ratioMode = mode;
        let ratio = vp.liveVw / Math.max(1, vp.liveVh);
        if (mode === 'current') {
            vp.ratioW = Math.round(vp.liveVw);
            vp.ratioH = Math.round(vp.liveVh);
        } else if (VP_RATIO_VAL[mode]) {
            const [rw, rh] = VP_RATIO_VAL[mode];
            vp.ratioW = rw;
            vp.ratioH = rh;
            ratio = rw / rh;
        } else {
            const rw = Math.max(1, Math.min(9999, Number(customW) || vp.ratioW || 16));
            const rh = Math.max(1, Math.min(9999, Number(customH) || vp.ratioH || 9));
            vp.ratioW = rw;
            vp.ratioH = rh;
            ratio = rw / rh;
        }
        const area = Math.max(16, vp.spanW * vp.spanH);
        let nextW = Math.sqrt(area * ratio);
        let nextH = nextW / ratio;
        if (nextH > w.H) {
            nextH = w.H;
            nextW = nextH * ratio;
        }
        if (nextW > w.W * 1.5) {
            nextW = w.W * 1.5;
            nextH = nextW / ratio;
        }
        vp.spanW = Math.max(4, nextW);
        vp.spanH = Math.max(4, Math.min(w.H, nextH));
        vp.cy = clampVpY(vp.cy, vp.spanH, w.H);
    }
    function viewportMetrics(vp: ViewportState): ViewportMetrics {
        const w = world(), m = app().map;
        const logicalW = vp.spanW * vp.baseS;
        const logicalH = vp.spanH * vp.baseS;
        const basePxW = logicalW * vp.baseDpr;
        const basePxH = logicalH * vp.baseDpr;
        const maxPx = vpMaxPixels();
        const rawMax = Math.min(VP_MAX_SIDE / Math.max(1, basePxW), VP_MAX_SIDE / Math.max(1, basePxH), Math.sqrt(maxPx / Math.max(1, basePxW * basePxH)));
        const maxScale = Math.max(0.5, Math.min(16, Math.floor(rawMax * 10) / 10));
        const targetW = Math.round(vp.padWidth || vp.liveVw * vp.baseDpr);
        const targetH = Math.round(vp.padHeight || vp.liveVh * vp.baseDpr);
        const scale = vp.pad ? Math.min(targetW / basePxW, targetH / basePxH)
            : Math.max(0.5, Math.min(maxScale, Number.isFinite(vp.scale) ? vp.scale : 1));
        const ow = Math.max(1, Math.min(VP_MAX_SIDE, Math.round(basePxW * scale)));
        const oh = Math.max(1, Math.min(VP_MAX_SIDE, Math.round(basePxH * scale)));
        const frameW = vp.pad ? targetW : ow, frameH = vp.pad ? targetH : oh;
        const pxPerGrid = ow / vp.spanW;
        const worldPx = pxPerGrid * w.W;
        const bounds = { gx0: vp.cx - vp.spanW / 2, gy0: vp.cy - vp.spanH / 2, gx1: vp.cx + vp.spanW / 2, gy1: vp.cy + vp.spanH / 2 };
        const cache = typeof m?.tileCacheStats === 'function'
            ? m.tileCacheStats(bounds, worldPx, { ...app().aux, ...vp.layers })
            : { z: 0, total: 0, unique: 0, memHits: 0, diskHits: 0 };
        return { logicalW, logicalH, basePxW, basePxH, maxScale, scale, ow, oh, frameW, frameH, pxPerGrid, worldPx, bounds, cache };
    }
    function fmtVpCoord(vp: ViewportState): string {
        const w = world();
        const lon = -180 + (mod(vp.cx, w.W) / w.W) * 360;
        const lat = 90 - (vp.cy / w.H) * 180;
        const lonS = Math.abs(lon) < 0.05 ? '0°' : Math.abs(lon).toFixed(1) + '°' + (lon >= 0 ? 'E' : 'W');
        const latS = Math.abs(lat) < 0.05 ? '0°' : Math.abs(lat).toFixed(1) + '°' + (lat >= 0 ? 'N' : 'S');
        return `${lonS}, ${latS}`;
    }
    interface VpPreviewGeom {
        cw: number;
        ch: number;
        scale: number;
        ox: number;
        oy: number;
        rx: number;
        ry: number;
        rw: number;
        rh: number;
    }
    function vpPreviewGeom(vp: ViewportState, cw: number, ch: number): VpPreviewGeom {
        const w = world();
        const ctxW = Math.min(w.W * 1.15, Math.max(vp.spanW * 1.65, 12));
        const ctxH = Math.min(w.H * 1.04, Math.max(vp.spanH * 1.65, 12));
        // 低缩放可看见重复的世界。两侧仍需为裁剪手柄留出点击空间。
        let scale = Math.min(cw / ctxW, ch / ctxH, (cw - 24) / vp.spanW, (ch - 24) / vp.spanH);
        if (vp.pad) {
            const met = viewportMetrics(vp);
            scale = Math.min(scale, (cw - 24) * met.ow / met.frameW / vp.spanW,
                (ch - 24) * met.oh / met.frameH / vp.spanH);
        }
        const ox = cw / 2 - vp.cx * scale;
        const oy = ch / 2 - vp.cy * scale;
        const rw = vp.spanW * scale;
        const rh = vp.spanH * scale;
        const rx = cw / 2 - rw / 2;
        const ry = ch / 2 - rh / 2;
        return { cw, ch, scale, ox, oy, rx, ry, rw, rh };
    }
    function paintViewportPreview(): void {
        const cv = dlg && $<HTMLCanvasElement>('canvas[data-vp]', dlg);
        if (!cv || !S?.vp) return;
        const vp: ViewportState = S.vp;
        const w = world(), m = app().map;
        const rect = cv.getBoundingClientRect();
        const cw = Math.max(360, Math.round((rect.width || 640) * Math.min(2, window.devicePixelRatio || 1)));
        const ch = Math.max(180, Math.round((rect.height || 260) * Math.min(2, window.devicePixelRatio || 1)));
        if (cv.width !== cw || cv.height !== ch) {
            cv.width = cw;
            cv.height = ch;
        }
        const ctx = cv.getContext('2d');
        if (!ctx) return;
        const g = vpPreviewGeom(vp, cw, ch);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.fillStyle = '#0f141c';
        ctx.fillRect(0, 0, cw, ch);
        const worldPxW = w.W * g.scale, worldPxH = w.H * g.scale;
        const k0 = Math.floor(-g.ox / worldPxW) - 1;
        const k1 = Math.floor((cw - g.ox) / worldPxW) + 1;
        const base = m?.backdrop?.();
        if (base) {
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            for (let k = k0; k <= k1; k++)
                ctx.drawImage(base, g.ox + k * worldPxW, g.oy, worldPxW, worldPxH);
        }
        // 若共享内存缓存中已有匹配当前专题的瓦片，叠绘到预览里，放大后依然清晰
        if (m?.tiles?.size && m.texKey && typeof m.tileGeom === 'function') {
            const wantZ = Math.max(1, Math.min(10, Math.ceil(Math.log2(Math.max(1, worldPxW / 2048)))));
            for (let z = Math.max(1, wantZ - 1); z <= wantZ; z++) {
                const tg = m.tileGeom(z);
                const tilePx = tg.span * g.scale;
                if (tilePx < 12) continue;
                const gx0 = -g.ox / g.scale, gx1 = (cw - g.ox) / g.scale;
                const gy0 = Math.max(0, -g.oy / g.scale), gy1 = Math.min(w.H, (ch - g.oy) / g.scale);
                const tx0 = Math.floor(gx0 / tg.span), tx1 = Math.floor(gx1 / tg.span);
                const ty0 = Math.max(0, Math.floor(gy0 / tg.span)), ty1 = Math.min(tg.ny - 1, Math.floor(gy1 / tg.span));
                for (let ty = ty0; ty <= ty1; ty++) {
                    for (let tx = tx0; tx <= tx1; tx++) {
                        const txm = ((tx % tg.nx) + tg.nx) % tg.nx;
                        const entry = m.tiles.get(m.tileKey(z, txm, ty));
                        if (entry?.img) ctx.drawImage(entry.img, g.ox + tx * tilePx, g.oy + ty * tilePx, tilePx + 0.5, tilePx + 0.5);
                    }
                }
            }
        }
        // 外框暗色遮罩
        ctx.fillStyle = 'rgba(8, 10, 14, 0.56)';
        ctx.beginPath();
        ctx.rect(0, 0, cw, ch);
        ctx.rect(g.rx, g.ry, g.rw, g.rh);
        ctx.fill('evenodd');
        if (vp.pad) {
            const met = viewportMetrics(vp);
            const fw = g.rw * met.frameW / met.ow, fh = g.rh * met.frameH / met.oh;
            ctx.fillStyle = '#fff';
            ctx.beginPath();
            ctx.rect((cw - fw) / 2, (ch - fh) / 2, fw, fh);
            ctx.rect(g.rx, g.ry, g.rw, g.rh);
            ctx.fill('evenodd');
        }
        drawViewportGrid(ctx, vp, g.rw, g.rh, g.rx, g.ry, true);
        ctx.save();
        ctx.beginPath();
        ctx.rect(g.rx, g.ry, g.rw, g.rh);
        ctx.clip();
        paintPaths(ctx, vp.layers, g.ox, g.oy, g.scale, cw, .8);
        ctx.restore();
        // 裁剪框主边框
        ctx.strokeStyle = '#ff6a26';
        ctx.lineWidth = Math.max(2, Math.round(cw / 320));
        ctx.strokeRect(g.rx + 0.5, g.ry + 0.5, g.rw - 1, g.rh - 1);
        // 中心十字标
        const mx = g.rx + g.rw / 2, my = g.ry + g.rh / 2, cr = Math.max(8, cw / 72);
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.65)';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(mx - cr, my); ctx.lineTo(mx + cr, my);
        ctx.moveTo(mx, my - cr); ctx.lineTo(mx, my + cr);
        ctx.stroke();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(mx - cr, my); ctx.lineTo(mx + cr, my);
        ctx.moveTo(mx, my - cr); ctx.lineTo(mx, my + cr);
        ctx.stroke();
        // 八向拖拽手柄（四角 + 四边中点）
        const hs = Math.max(7, Math.round(cw / 90));
        const handles: [number, number][] = [
            [g.rx, g.ry], [mx, g.ry], [g.rx + g.rw, g.ry],
            [g.rx + g.rw, my], [g.rx + g.rw, g.ry + g.rh],
            [mx, g.ry + g.rh], [g.rx, g.ry + g.rh], [g.rx, my]
        ];
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#ff4f00';
        ctx.lineWidth = 1.5;
        for (const [hx, hy] of handles) {
            ctx.fillRect(hx - hs / 2, hy - hs / 2, hs, hs);
            ctx.strokeRect(hx - hs / 2, hy - hs / 2, hs, hs);
        }
        cv.parentElement?.classList.add('ready');
        updateViewportMeta();
    }
    function updateViewportMeta(): void {
        if (!dlg || !S?.vp) return;
        const vp: ViewportState = S.vp;
        const met = viewportMetrics(vp);
        const gridNote = $('[data-grid-note]', dlg);
        if (gridNote) gridNote.textContent = gratStepNote(viewportGratBounds(vp), vp.gratStyle, vp.gratCells);
        const meta = $('.xp-vp-meta', dlg);
        if (meta) {
            const pixels = met.frameW * met.frameH;
            meta.innerHTML = `中心 ${esc(fmtVpCoord(vp))} · 有效地图 ${met.ow} × ${met.oh} · 成图 <b>${met.frameW} × ${met.frameH} px</b>`
                + `<br>单张画布约 ${fmtBytes(pixels * 4)} · 预计 ${fmtTime(pixels / rate['map'])} · ${vp.pad ? '等比补白' : '裁去留边'} · 不含界面`;
        }
        for (const [axis, v] of [['lon', mod(vp.cx, world().W) / world().W * 360 - 180], ['lat', 90 - vp.cy / world().H * 180]] as const) {
            const field = $<HTMLInputElement>(`input[data-vp-center="${axis}"]`, dlg);
            if (field && document.activeElement !== field) field.value = v.toFixed(4);
        }
        const undo = $<HTMLButtonElement>('[data-xp="vpUndo"]', dlg);
        if (undo) undo.disabled = !previousCrop || !!job;
        const rwInput = $<HTMLInputElement>('input[data-vp-ratio="w"]', dlg);
        const rhInput = $<HTMLInputElement>('input[data-vp-ratio="h"]', dlg);
        if (rwInput && document.activeElement !== rwInput) rwInput.value = String(vp.ratioW);
        if (rhInput && document.activeElement !== rhInput) rhInput.value = String(vp.ratioH);
        const scInput = $<HTMLInputElement>('input[data-vp-scale]', dlg);
        if (scInput && !vp.pad && document.activeElement !== scInput) {
            scInput.max = String(met.maxScale);
            scInput.value = String(met.scale);
        }
    }
    function vpHitHandle(vp: ViewportState, cv: HTMLCanvasElement, clientX: number, clientY: number): string | null {
        const rect = cv.getBoundingClientRect();
        const px = (clientX - rect.left) * (cv.width / Math.max(1, rect.width));
        const py = (clientY - rect.top) * (cv.height / Math.max(1, rect.height));
        const g = vpPreviewGeom(vp, cv.width, cv.height);
        const tol = Math.max(14, cv.width / 42);
        const mx = g.rx + g.rw / 2, my = g.ry + g.rh / 2;
        const pts: [string, number, number][] = [
            ['nw', g.rx, g.ry], ['ne', g.rx + g.rw, g.ry], ['se', g.rx + g.rw, g.ry + g.rh], ['sw', g.rx, g.ry + g.rh],
            ['n', mx, g.ry], ['s', mx, g.ry + g.rh], ['e', g.rx + g.rw, my], ['w', g.rx, my]
        ];
        for (const [id, hx, hy] of pts)
            if (Math.abs(px - hx) <= tol && Math.abs(py - hy) <= tol) return id;
        return null;
    }
    const VP_HANDLE_CURSOR: Record<string, string> = {
        nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize',
        n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize'
    };
    function currentCrop(vp: ViewportState) {
        const { cx, cy, spanW, spanH, ratioMode, ratioW, ratioH, gridWorld } = vp;
        return { cx, cy, spanW, spanH, ratioMode, ratioW, ratioH, gridWorld };
    }
    let previousCrop: ReturnType<typeof currentCrop> | null = null;
    let ratioAnchor: ReturnType<typeof currentCrop> | null = null;
    function layerChanges(vp: ViewportState) {
        const live = syncViewportLayersFromApp();
        const diff = [...VP_LAYER_GROUPS.flatMap(([, layers]) => layers), ...pathOptions()]
            .filter(([k]) => !!vp.layers[k] !== !!live.layers[k]).map(([, name]) => name);
        if (app().tab === 'season')
            diff.push(...VP_SEASON_LAYERS.filter(([k]) => !!vp.sx[k] !== !!live.sx[k]).map(([, name]) => name));
        if (vp.gratStyle !== 'follow') diff.push('经纬网');
        return diff.length ? '与地图不同 · ' + diff.join('、') : '已沿用地图图层';
    }
    function paneViewport(): string {
        const vp: ViewportState = S.vp || (S.vp = captureViewportState());
        const met = viewportMetrics(vp);
        const scalePresets = [1, 1.5, 2, 3, 4, 6, 8].filter(v => v <= met.maxScale + 1e-6);
        const scaleButtons = scalePresets.map(v => {
            const ow = Math.min(VP_MAX_SIDE, Math.round(met.basePxW * v));
            const oh = Math.min(VP_MAX_SIDE, Math.round(met.basePxH * v));
            return [v, `${v}×`, `${ow.toLocaleString('zh-CN')} × ${oh.toLocaleString('zh-CN')}`];
        });
        const ratioBtns = VP_RATIOS.map(([id, label]) => [id, label, id === 'current' ? `${Math.round(vp.liveVw)}:${Math.round(vp.liveVh)}` : '']);
        const freeInputs = `<span class="xp-ratio-free">自定义比例 <input type="number" min="1" max="9999" step="1" data-vp-ratio="w" value="${vp.ratioW}" aria-label="比例宽"> : <input type="number" min="1" max="9999" step="1" data-vp-ratio="h" value="${vp.ratioH}" aria-label="比例高"></span>`;
        const scaleInput = `<label class="xp-num">自定义倍率 <input type="number" min="0.5" max="${met.maxScale}" step="0.25" data-vp-scale value="${met.scale}"> × <small>（最高 ${met.maxScale}×，边长 ≤ ${VP_MAX_SIDE.toLocaleString('zh-CN')} px）</small></label>`;
        const layerGroups = VP_LAYER_GROUPS.map(([title, items]) =>
            `<div class="xp-vp-lg"><div class="xp-vp-lgh">${esc(title)}</div><div class="xp-chks">${items.map(([k, label]) => chk('vpLayer', k, label, vp.layers[k])).join('')}</div></div>`
        ).join('');
        const seasonGroup = app().tab === 'season'
            ? `<div class="xp-vp-lg"><div class="xp-vp-lgh">季节叠图</div><div class="xp-chks">${VP_SEASON_LAYERS.map(([k, label]) => chk('vpSx', k, label, vp.sx[k])).join('')}</div></div>`
            : '';
        const pathLayers = pathOptions();
        const included = pathLayers.filter(([k]) => vp.layers[k]).map(([, label]) => label).join('、');
        const live = Math.round(vp.liveVw * vp.baseDpr) + ' × ' + Math.round(vp.liveVh * vp.baseDpr);
        const d = app(), topic = TOPIC_NAME[d.topic() + ':' + d.season] || TOPIC_NAME[d.topic()] || '地图';
        const sheets = ['names', 'cities', 'works', 'wonders', 'naturals'];
        const marks = VP_LAYER_GROUPS.flatMap(([, group]) => group)
            .filter(([key]) => sheets.includes(key) && vp.layers[key]).map(([, label]) => label);
        const pad = chk('vp', 'pad', '等比补白至指定尺寸', !!vp.pad);
        const padding = vp.pad ? `<span class="xp-ratio-free"><input type="number" data-vp-pad="padWidth" aria-label="成图宽度" min="64" max="${VP_MAX_SIDE}" value="${met.frameW}"> × <input type="number" data-vp-pad="padHeight" aria-label="成图高度" min="64" max="${VP_MAX_SIDE}" value="${met.frameH}"> px</span>` : '';
        return row('视野预览',
            `<p class="xp-note"><b>${esc(topic)}</b> · 窗口 ${live} px · 截屏保留窗口留边，调整构图按橙框输出。</p>`
            + (pathLayers.length ? `<div class="xp-chks">${pathLayers.map(([k, name]) => chk('vpLayer', k, '含' + name, vp.layers[k])).join('')}<small role="status">随图输出 · ${included || '无测线或路线'}</small></div>` : '')
            + `<div class="xp-panbar"><span class="xp-vp-meta"></span></div>`
            + `<div class="xp-panbar"><span>拖动平移 · 滚轮缩放 · 拖框裁剪</span><span class="xp-sp"></span><button type="button" class="xp-link" data-xp="vpUndo">撤销裁剪</button><button type="button" class="xp-link" data-xp="vpSync">恢复取景</button></div>`
            + `<div class="xp-prev xp-vp-prev"><canvas data-vp aria-label="拖动地图调整中心点，拖动边框手柄调整自由比例"></canvas><span class="xp-wait">正在加载视野预览…</span></div>`
            + `<div class="xp-vp-subrow"><label class="xp-num">中心经度 <input type="number" min="-180" max="180" step="any" data-vp-center="lon">°</label><label class="xp-num">中心纬度 <input type="number" min="-90" max="90" step="any" data-vp-center="lat">°</label></div>`,
            `成图注记 · ${marks.join('、') || '无'}。${esc(layerChanges(vp))}。`)
            + row('画面比例', seg('vpRatio', 'mode', ratioBtns, vp.ratioMode) + `<div class="xp-vp-subrow">${freeInputs}</div>`)
            + row('成图尺寸', pad + padding + (vp.pad ? '' : seg('vpScale', 'scale', scaleButtons, met.scale) + scaleInput),
                `取景范围固定。${vp.pad ? '地图等比居中，空余区域填白。' : '提高倍率增加输出像素。'}最长边 ${VP_MAX_SIDE} px，总像素上限 ${fmtMP(vpMaxPixels())}。可随时停止。`)
            + gratRow('vp', vp.gratStyle, vp.gratCells, viewportGratBounds(vp))
            + row('图层设置',
                `<div class="xp-vp-lbar"><button type="button" class="xp-link" data-xp="vpLayersSync">复制地图图层</button><button type="button" class="xp-link" data-xp="vpLayersClean">仅地形底图</button><button type="button" class="xp-link" data-xp="vpLayersAll">全部开启</button></div>`
                + `<div class="xp-vp-layers">${layerGroups}${seasonGroup}</div>`,
                '仅影响本次导出，不会改动主地图的当前图层开关。仅开关矢量与注记图层时 100% 复用既有瓦片缓存。');
    }
    // ---------- 世界信息 ----------
    const app = (): any => G.app;
    const imageExport = G.MapImageExport;
    const layerExport = G.MapLayerExport;
    function sourceTag(topic: string): string {
        const source = app().topicSource?.(topic);
        return source ? '-' + source : '';
    }
    function world(): any {
        const a = app(), d = a.data, W = d.W, H = d.H, r = d.cfg?.radius || 6371;
        const name = (document.getElementById('worldName')?.textContent || (d.stats.worldName + '星')).trim();
        return { d, W, H, name, km: 2 * Math.PI * r / W, minE: d.info?.minE ?? -6000, maxE: d.info?.maxE ?? 6000 };
    }
    // 固定档 1/2/4/8×；再按这台机器实测的出图速度补一档“约五分钟”（整数倍，宽不超过画布上限 32 767；小内存设备限 1.5 亿像素）
    const LONG_S = 300;
    // ---------- 图幅平移：东西向首尾相接，整格平移，不切断任何陆地 ----------
    const worldKey = () => { const w = world(); return `${w.name}|${w.W}|${w.d.info?.ms ?? ''}`; };
    const mod = (a: number, n: number): number => ((a % n) + n) % n;
    function centerLon(): string {
        const w = world(), lon = -180 + mod(S.shift + w.W / 2, w.W) / w.W * 360, r = +lon.toFixed(4);
        return r === 0 || r === 180 || r === -180 ? Math.abs(r) + '°' : Math.abs(r) + '°' + (r > 0 ? 'E' : 'W');
    }
    const lonTag = () => S.shift ? `-中心${centerLon().replace('°', '')}` : '';
    function sizes(W: number, H: number, speed?: number | null, format: string = 'png', selected: number = 0): { m: number; w: number; h: number; long?: boolean }[] {
        const limits = imageExport.limits(format);
        const lowMem = Boolean(G.AndroidDownload) || ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4) < 4;
        const pixels = lowMem && format === 'png' ? Math.min(limits.pixels, 1.5e8) : limits.pixels;
        const max = Math.min(Math.floor(limits.side / Math.max(W, H)), Math.floor(Math.sqrt(pixels / (W * H))));
        const out: {m: number; w: number; h: number; long?: boolean}[] = [1, 2, 4, 8].filter((m: number) => m <= max).map((m: number) => ({ m, w: W * m, h: H * m }));
        if (speed && out.length) {
            const m = Math.min(max, Math.round(Math.sqrt(LONG_S * speed / (W * H))));
            if (m > out[out.length - 1].m)
                out.push({ m, w: W * m, h: H * m, long: true });
        }
        if (Number.isInteger(selected) && selected >= 1 && selected <= max && !out.some((o: { m: number }) => o.m === selected)) {
            out.push({ m: selected, w: W * selected, h: H * selected });
            out.sort((a: { m: number }, b: { m: number }) => a.m - b.m);
        }
        return out;
    }
    // ---------- 推演线程：条带渲染 ----------
    const BAND_PX = 1 << 22; // 每条约 400 万像素：内存稳、进度细
    const bandRows = (w: number): number => Math.max(8, Math.min(1024, Math.floor(BAND_PX / w)));
    function renderBand(req: { w: number; h: number; [key: string]: unknown }): Promise<Uint8Array> {
        let buf: ArrayBuffer | ArrayBufferView | null = null;
        const p = app().render(req, (m: { buf?: ArrayBuffer | ArrayBufferView | null }) => { buf = m.buf ?? null; });
        return p.then(() => {
            if (!buf) throw new Error('渲染条带未返回像素数据');
            const need = req.w * req.h * 4;
            if (ArrayBuffer.isView(buf)) return new Uint8Array(buf.buffer, buf.byteOffset, Math.min(need, buf.byteLength));
            return new Uint8Array(buf, 0, Math.min(need, buf.byteLength));
        });
    }
    async function heightBand(req: Parameters<typeof renderBand>[0]): Promise<{ height: Float32Array; lake: Uint8Array }> {
        const m = await app().call('exportHeight', { req });
        return m.data;
    }
    const HEIGHT_AUX = { elev: true, depth: true, lakes: true, snow: false, coast: true, landform: false, style: 'default', borders: false, nominal: false, gray: false };
    // ---------- 界面 ----------
    let dlg: any, S: any, job: ReturnType<typeof startJob> | null = null;
    interface ExportPreferences {
        rate?: Record<string, number>;
        tab?: string;
        vp?: { scale?: number; gratStyle?: string; gratCells?: number; gratScale?: string };
        shift?: { key: string; x: number };
        svg?: Record<string, unknown>;
        gray?: Record<string, unknown>;
        layers?: Record<string, unknown>;
        topics?: Record<string, unknown> & { picked?: string[] };
    }
    function readPrefs(): ExportPreferences {
        try {
            const value: unknown = JSON.parse((window.PlanetPreferences ?? localStorage).getItem(PREFS) ?? '{}');
            if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
            return value as ExportPreferences;
        }
        catch (e) {
            return {};
        }
    }
    const prefs = readPrefs();
    // 像素/秒：先用初估，导出一次后按实测更新并记住（“约五分钟”那一档的倍数由它算出）
    const rate: Record<string, number> = { height: 1.3e6, map: 1e6 };
    for (const k of ['height', 'map'] as string[])
        if (prefs.rate && prefs.rate[k] > 2e5 && prefs.rate[k] < 3e7)
            rate[k] = prefs.rate[k];
    const keep = () => { try {
        (window.PlanetPreferences ?? localStorage).setItem(PREFS, JSON.stringify({ svg: S.svg, gray: S.gray, topics: { ...S.topics, picked: [...S.topics.picked] }, layers: S.layers, vp: S.vp ? { scale: S.vp.scale, gratStyle: S.vp.gratStyle, gratCells: S.vp.gratCells, gratScale: S.vp.gratScale } : undefined, tab: S.tab, rate, shift: { key: worldKey(), x: S.shift } }));
    }
    catch (e) { } };
    function initState(initialTab?: string): void {
        previousCrop = null;
        const w = world();
        const touchDevice = Boolean(G.AndroidDownload) || G.matchMedia('(pointer: coarse)').matches;
        const defaultScale = touchDevice ? 1 : sizes(w.W, w.H).filter((o: { w: number }) => o.w <= 11000).pop()?.m || 1;
        const p = readPrefs();
        const validTabs = ['viewport', 'svg', 'gray', 'topics', 'layers', 'pack'];
        const chosenTab = initialTab && validTabs.includes(initialTab) ? initialTab : (p.tab && validTabs.includes(p.tab) ? p.tab : 'svg');
        S = {
            tab: chosenTab,
            vp: captureViewportState(p.vp?.scale, p.vp?.gratStyle === 'none' && !p.vp.gratScale ? 'follow' : p.vp?.gratStyle, p.vp?.gratCells),
            svg: Object.assign({ levels: 'standard', step: 250, detail: touchDevice ? 1 : 2, sea: true, lines: true, smooth: true, lakes: true, rivers: true, coast: true, graticule: false, gratStyle: 'none', gratCells: 12, legend: true }, p.svg),
            gray: Object.assign({ kind: 'relief', sea: 'navy', rivers: true, coast: true, borders: false, graticule: false, gratStyle: 'none', gratCells: 12, depth: 16, range: 'full', m: defaultScale }, p.gray),
            layers: Object.assign({ country: true, province: false, roads: false, cities: false }, p.layers),
            topics: Object.assign({ m: defaultScale, rivers: true, borders: false, graticule: false, gratStyle: 'none', gratCells: 12, transparentSea: false, transparentLakes: false }, p.topics, { picked: new Set(Array.isArray(p.topics?.picked) ? p.topics.picked : [app().tab === 'season' && app().topic() !== 'scurrent' ? app().topic() + ':' + app().season : app().topic()]) })
        };
        if (p.vp?.gratScale === 'output') S.vp.gratScale = 'output';
        for (const owner of [S.svg, S.gray, S.topics]) {
            owner.gratStyle = normGratStyle(owner.gratStyle, owner.graticule);
            owner.gratCells = normGratCells(owner.gratCells, 12);
            owner.graticule = owner.gratStyle !== 'none';
        }
        S.svg.detail = [1, 2].includes(+S.svg.detail) ? +S.svg.detail : 1;
        S.svg.step = Math.max(10, Math.min(2000, Math.round(+S.svg.step || 250)));
        S.gray.kind = S.gray.kind === 'data' ? 'data' : 'relief';
        S.gray.depth = +S.gray.depth === 8 ? 8 : 16;
        for (const options of [S.gray, S.topics])
            if (!Number.isInteger(options.m) || options.m < 1) options.m = defaultScale;
        S.gray.format = imageExport.normalize(S.gray.format);
        S.topics.format = imageExport.normalize(S.topics.format);
        S.shift = p.shift && p.shift.key === worldKey() ? ((Math.round(+p.shift.x) % w.W) + w.W) % w.W || 0 : 0;
        S.topics.picked = new Set([...S.topics.picked].filter((k: string) => typeof k === 'string' && Object.hasOwn(TOPIC_NAME, k) && available([k])));
        if (!S.topics.picked.size)
            S.topics.picked.add('terrain');
    }
    const seg = (key: string, field: string, list: readonly (readonly (string | number)[])[], cur: unknown) => `<div class="xp-seg" role="group">${list.map(([v, label, sub]) => `<button type="button" data-k="${key}" data-f="${field}" data-v="${v}" aria-pressed="${String(v) === String(cur)}">${esc(label)}${sub ? `<small>${esc(sub)}</small>` : ''}</button>`).join('')}</div>`;
    const chk = (key: string, field: string, label: string, on: boolean, hint?: string) => `<label class="xp-chk"><input type="checkbox" data-k="${key}" data-f="${field}"${on ? ' checked' : ''}><span>${esc(label)}${hint ? `<small>${esc(hint)}</small>` : ''}</span></label>`;
    const row = (title: string, body: string, note?: string) => `<div class="xp-row"><div class="xp-lab">${esc(title)}</div><div class="xp-ctl">${body}${note ? `<p class="xp-note">${note}</p>` : ''}</div></div>`;
    function rasterFormat(key: string): string {
        return key === 'layers' || (key === 'gray' && S.gray.kind === 'data') ? 'png' : S[key].format;
    }
    function formatRow(key: string): string {
        const options = [['png', 'PNG', key === 'topics' ? '支持透明' : '无损'], ['jpg', 'JPG', '通用'], ['webp', 'WebP', '压缩图片']];
        return row('文件格式', '<div class="xp-formats">' + seg(key, 'format', options, S[key].format) + '</div>');
    }
    function resList(key: string, cur: number, count: number, speed: number): string {
        const w = world(), format = rasterFormat(key), opts = sizes(w.W, w.H, speed, format, cur);
        if (!opts.length)
            return '<p class="xp-note">当前地图尺寸请使用 PNG 导出。</p>';
        const owner = key === 'layers' ? 'topics' : key;
        if (!opts.some(o => o.m === cur))
            cur = S[owner].m = (opts.filter(o => o.m <= cur).pop() || opts[0]).m;
        return seg(owner, 'm', opts.map((o) => {
            const detail = `${o.m}× · ${fmtMP(o.w * o.h)}`;
            const estimate = key === 'layers' ? '' : ` · 约 ${fmtTime(o.w * o.h * count / speed)}`;
            return [o.m, `${o.w.toLocaleString('zh-CN')} × ${o.h.toLocaleString('zh-CN')}`, detail + estimate + (o.long ? ' · 最高' : '')];
        }), cur);
    }
    function svgLevels(): { levels: { v: number; color: string; label: string; short: string }[]; base: { color: string; label: string } } {
        const w = world(), o = S.svg, hi = w.maxE + 150;
        let land: number[];
        if (o.levels === 'simple')
            land = [0, 200, 500, 1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000];
        else if (o.levels === 'fine')
            land = [0, ...(w.d.contourLevels || [])];
        else if (o.levels === 'step') {
            const st = Math.max(10, +o.step || 250);
            land = Array.from({ length: Math.min(160, Math.ceil(hi / st)) }, (_, i) => i * st);
        }
        else
            land = [0, 100, 200, 300, 500, 750, 1000, 1250, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000, 6000, 7000, 8000, 9000];
        land = [...new Set(land)].filter((v: number) => v === 0 || v < hi).sort((a: number, b: number) => a - b);
        const sea: number[] = o.sea ? [-10000, -9000, -8000, -7000, -6000, -5000, -4000, -3000, -2000, -1000, -500, -200].filter((v: number) => v > w.minE - 50) : [];
        const all: number[] = [...sea, ...land];
        const top = (v: number): number => { const i = all.indexOf(v); return i < all.length - 1 ? all[i + 1] : v + (v - (all[i - 1] ?? 0)); };
        const levels = all.map((v: number) => { const t = top(v), mid = (v + t) / 2; return { v, color: v < 0 ? ramp(SEA, mid) : ramp(LAND, v === 0 ? Math.min(mid, 60) : mid), label: `${fmtM(v)} – ${fmtM(t)}`, short: v.toLocaleString('zh-CN') }; });
        const base = o.sea ? { color: ramp(SEA, Math.min(w.minE, all[0] - 500)), label: `低于 ${fmtM(all[0])}` } : { color: '#cfe7f2', label: '海洋' };
        return { levels, base };
    }
    // 仅在读高度或选择自动接缝时测算地表。放大后的山体细节略高于网格峰值，所以白点上留余量。
    type HeightScan = { d: unknown; mn: number; mx: number; col: Float64Array };
    let scan: HeightScan | null = null, scanning: { d: unknown; promise: Promise<HeightScan> } | null = null, panRevision = 0;
    function scanRange(): Promise<HeightScan> {
        const d = app().data;
        if (scan && scan.d === d) return Promise.resolve(scan);
        if (scanning && scanning.d === d) return scanning.promise;
        const task = { d, promise: measureRange(d).finally(() => { if (scanning === task) scanning = null; }) };
        scanning = task;
        return task.promise;
    }
    async function measureRange(d: unknown): Promise<HeightScan> {
        const w = world();
        let mn = Infinity, mx = -Infinity;
        const col = new Float64Array(w.W);
        await heightField({ cancelled: false }, w, 1, (f: { height: Float32Array; lake: Uint8Array }, y: number, n: number) => {
            for (const v of f.height) {
                if (v < mn)
                    mn = v;
                if (v > mx)
                    mx = v;
            }
            for (let r = 0; r < n; r++) { // 每列陆地量（按纬度余弦加权，极圈内不计：极地冰盖处处都有，不该左右接缝）
                const lat = 90 - (y + r + 0.5) / w.H * 180;
                if (Math.abs(lat) > 66)
                    continue;
                const cw = Math.cos(lat * Math.PI / 180), o = r * w.W;
                for (let x = 0; x < w.W; x++)
                    if (f.height[o + x] > 0 && !f.lake[o + x])
                        col[x] += cw;
            }
        });
        if (app().data !== d) throw CANCEL;
        const result = { d, mn, mx, col };
        if (dlg.open) scan = result;
        return result;
    }
    // 自动：找陆地最少的那片大洋（环形滑窗求每条经线带的陆地量，取接近最少的最长一段），接缝放在它正中——两侧海面对半，大陆落在图中间
    function autoShift(sc: { col: ArrayLike<number> }): number {
        const W = world().W, col = sc.col, R = Math.max(2, Math.round(W / 60)), win = new Float64Array(W);
        let acc = 0, lo = Infinity, hi = 0;
        for (let k = -R; k <= R; k++)
            acc += col[mod(k, W)];
        for (let x = 0; x < W; x++) {
            win[x] = acc;
            lo = Math.min(lo, acc);
            hi = Math.max(hi, acc);
            acc += col[mod(x + R + 1, W)] - col[mod(x - R, W)];
        }
        const thr = lo + (hi - lo) * 0.04;
        let start = 0;
        while (start < W && win[start] <= thr)
            start++;
        if (start === W)
            return 0; // 全是海或全是陆
        let best = -1, bx = 0, run = 0;
        for (let k = 1; k <= W; k++) { // 从一处陆地之后起绕一圈，环形连续段不会被 0 号格切断
            const x = (start + k) % W;
            if (win[x] <= thr)
                run++;
            else if (run) {
                if (run > best) {
                    best = run;
                    bx = mod(x - Math.ceil(run / 2), W);
                }
                run = 0;
            }
        }
        return bx;
    }
    function grayRange(): { lo: number; hi: number } {
        const w = world(), sc = scan && scan.d === w.d ? scan : { mn: w.minE, mx: w.maxE };
        const lo = S.gray.range === 'land' ? 0 : Math.floor((sc.mn - 100) / 100) * 100, hi = Math.ceil((sc.mx + 500) / 100) * 100;
        return { lo, hi };
    }
    function paneSvg(): string {
        const w = world(), o = S.svg, { levels } = svgLevels(), dw = w.W * o.detail;
        return panRow(false) + row('色阶', seg('svg', 'levels', [['simple', '简明', '约 10 档'], ['standard', '标准', '约 20 档'], ['fine', '精细', `${(w.d.contourLevels || []).length + 1} 档`], ['step', '等距', '自定间隔']], o.levels)
            + (o.levels === 'step' ? `<label class="xp-num">每 <input type="number" min="10" max="2000" step="10" data-k="svg" data-f="step" value="${o.step}"> 米一档</label>` : ''),
            `本次共 <b>${levels.length}</b> 个高度档（${o.sea ? '含海底' : '仅陆地'}），海平面为 0 m，每档单独成一层。读取逐像素海拔请用「灰度地形 → 读高度」。`)
            + row('精度', seg('svg', 'detail', [[1, '网格原样', `${w.W} × ${w.H}`], [2, '加密细节', `${dw === w.W ? w.W * 2 : dw} × ${w.H * 2}`]], o.detail), '加密细节会把地图放大时才出现的山体细节一并描进去，曲线更细，文件更大。')
            + row('图层', '<div class="xp-chks">' + chk('svg', 'sea', '海底深度', o.sea) + chk('svg', 'lines', '等高线描边', o.lines) + chk('svg', 'smooth', '平滑曲线', o.smooth) + chk('svg', 'lakes', '湖泊', o.lakes) + chk('svg', 'rivers', '河流', o.rivers) + chk('svg', 'coast', '海岸线', o.coast) + chk('svg', 'legend', '图例条', o.legend) + '</div>',
            '可在 Illustrator、Inkscape、Figma 里逐层显隐、改色。')
            + gratRow('svg', o.gratStyle, o.gratCells, fullWorldGratBounds());
    }
    // 晕渲底图：白色陆地只留山体明暗，海面深蓝（或深灰）沿岸泛光，湖面石板灰，岸线描黑
    const reliefAux = (o: { coast: boolean; sea: string }, ow: number) => ({ elev: true, depth: true, lakes: true, snow: false, frost: false, coast: o.coast, landform: false, style: o.sea === 'gray' ? 'reliefGray' : 'relief', borders: false, nominal: false, gray: false, hum: null, humA: 0, dpr: 1, relief: 2.4, lineK: Math.max(1, ow / 3600) });
    const reliefOverlay = (o: { rivers: boolean; borders: boolean; graticule: boolean; gratStyle: GratStyle; gratCells: number; sea: string }): GratOverlayOptions => ({ rivers: o.rivers, borders: o.borders, graticule: o.gratStyle !== 'none', gratStyle: o.gratStyle, gratCells: o.gratCells, riverColor: o.sea === 'gray' ? 'rgba(128,132,140,.85)' : 'rgba(128,142,166,.88)', riverK: 0.62, borderColor: 'rgba(96,100,110,.75)', gratColor: 'rgba(255,255,255,.45)' });
    // 图幅预览：始终按不平移渲染一张小图并缓存，拖动时只在画布上环形重画，不再请求推演线程
    const previews = new Map<string, { cancelled?: boolean; cv?: HTMLCanvasElement }>();
    let previewWorld: unknown = null;
    function dropPreview(key: string): void {
        const entry = previews.get(key);
        if (!entry) return;
        entry.cancelled = true;
        if (entry.cv) entry.cv.width = entry.cv.height = 0;
        previews.delete(key);
    }
    function getPreview(key: string, make: (token: { cancelled?: boolean }) => Promise<HTMLCanvasElement>): HTMLCanvasElement | null {
        if (previewWorld !== app().data) {
            for (const key of previews.keys()) dropPreview(key);
            previewWorld = app().data;
        }
        const entry = previews.get(key);
        if (entry) return entry.cv || null;
        if (previews.size >= 6) dropPreview(previews.keys().next().value as string);
        const next: { cancelled?: boolean; cv?: HTMLCanvasElement } = {};
        previews.set(key, next);
        make(next).then((cv: HTMLCanvasElement) => {
            if (previews.get(key) !== next || previewWorld !== app().data || !dlg.open) {
                cv.width = cv.height = 0;
                if (previews.get(key) === next) dropPreview(key);
                return;
            }
            next.cv = cv;
            if (dlg.open && !job) paintPan();
        }, (error: unknown) => {
            if (previews.get(key) === next) previews.delete(key);
            const aborted = error && typeof error === 'object' && 'name' in error && error.name === 'AbortError';
            if (error !== CANCEL && !aborted) console.warn(error);
        });
        return null;
    }
    function panSource(): HTMLCanvasElement | null {
        const w = world(), a = app(), relief = S.tab === 'gray' && S.gray.kind === 'relief', pw = Math.min(w.W, relief ? 1088 : 816), ph = Math.round(pw * w.H / w.W);
        if (relief) {
            const o = S.gray;
            return getPreview(['relief', worldKey(), o.sea, o.rivers, o.coast, o.borders, o.gratStyle, o.gratCells].join('|'), (token: { cancelled?: boolean }) => rasterImage(token, w, pw, ph, 'terrain', 0, reliefAux(o, pw), reliefOverlay(o), null, 'preview'));
        }
        const aux = Object.assign(a.auxObj(), { dpr: 1, gray: false, humA: 0 });
        return getPreview(['map', worldKey(), aux.style].join('|'), (token: { cancelled?: boolean }) => rasterImage(token, w, pw, ph, 'terrain', 0, aux, { rivers: true, riverK: 0.8 }, null, 'preview'));
    }
    function paintPan(): void {
        const meridian = $('[data-batch-center]', dlg);
        if (meridian) meridian.textContent = centerLon();
        const gridNote = $('[data-grid-note]', dlg);
        if (gridNote) gridNote.textContent = gratStepNote(fullWorldGratBounds(), S[S.tab].gratStyle, S[S.tab].gratCells);
        const cv = dlg && $('canvas[data-pan]', dlg);
        if (!cv)
            return;
        const lon = $('.xp-lon', dlg);
        if (lon)
            lon.innerHTML = `中心经度 <b>${centerLon()}</b>${S.shift ? ` · 东移 ${S.shift} 格` : ' · 未平移'}`;
        const src = panSource();
        if (!src)
            return;
        if (cv.width !== src.width || cv.height !== src.height) {
            cv.width = src.width;
            cv.height = src.height;
        }
        const ctx = cv.getContext('2d'), off = Math.round(S.shift / world().W * src.width);
        ctx.drawImage(src, -off, 0);
        ctx.drawImage(src, src.width - off, 0);
        cv.parentElement.classList.add('ready');
    }
    function panRow(big: boolean): string {
        return row('图幅', `<div class="xp-prev${big ? '' : ' sm'}"><canvas data-pan aria-label="左右拖动图幅"></canvas><span class="xp-wait">正在生成预览…</span><i class="xp-mid"></i></div>`
            + `<div class="xp-panbar"><span class="xp-lon"></span><span class="xp-sp"></span><button type="button" class="xp-link" data-xp="auto">自动：接缝避开大陆</button><button type="button" class="xp-link" data-xp="reset">复位</button></div>`,
            '左右拖动图幅调整中心经度。专题图与独立图层共用图幅，可直接对齐叠放。');
    }
    function paneGray(): string {
        const o = S.gray, kind = row('样式', seg('gray', 'kind', [['relief', '看光影', '晕渲底图 · 无法反推海拔'], ['data', '读高度', '灰度高程 · 海平面为 0 m']], o.kind));
        if (o.kind === 'relief') {
            return kind + formatRow('gray') + panRow(true)
                + row('海面', seg('gray', 'sea', [['navy', '深蓝', '沿岸泛光'], ['gray', '深灰', '整张纯灰阶']], o.sea))
                + row('线条', '<div class="xp-chks">' + chk('gray', 'coast', '海岸与湖岸描黑', o.coast) + chk('gray', 'rivers', '河流', o.rivers) + chk('gray', 'borders', '国界', o.borders) + '</div>', '岸线粗细随分辨率等比放大；地名注记不随栅格导出。')
                + gratRow('gray', o.gratStyle, o.gratCells, fullWorldGratBounds())
                + row('分辨率', resList('gray', o.m, 1, rate['map']), '高于网格的分辨率会补上缩放细节（与地图放大后看到的山体一致），不是简单拉伸。');
        }
        const { lo, hi } = grayRange(), steps = o.depth === 16 ? 65535 : 255;
        return kind + panRow(false) + row('位深', seg('gray', 'depth', [[16, '16 位', '65 536 级 · 给引擎与建模'], [8, '8 位', '256 级 · 通用图片']], o.depth))
            + row('映射', seg('gray', 'range', [['full', '含海底', '最深处为黑'], ['land', '仅陆地', '海平面以下为黑']], o.range),
                scan?.d !== app().data ? '正在测算海拔范围…' :
                `黑 = <b>${fmtM(lo)}</b> · 白 = <b>${fmtM(hi)}</b> · 每级约 ${((hi - lo) / steps).toFixed(o.depth === 16 ? 2 : 1)} m。海平面为 0 m，对应灰度 ${Math.round(-lo / (hi - lo) * steps)}。换算式写入 PNG 元数据。`)
            + row('分辨率', resList('gray', o.m, 1, rate['height']), '高于网格的分辨率会补上缩放细节（与地图放大后看到的山体一致），不是简单拉伸。');
    }
    let loadingThumbs: object | null = null;
    async function loadTopicThumbs(): Promise<void> {
      const a = app(), d = a.data;
      if (!d || loadingThumbs === d) return;
      loadingThumbs = d;
      try {
        for (const [group, , entries] of TOPICS) {
          if (group === 'season') continue;
          for (const [topic] of entries) {
            if (!dlg.open || S.tab !== 'topics' || job || a.data !== d) return;
            if (!available([topic]) || a.thumbs[topic]) continue;
            const aux = { ...a.auxObj(), ...a.auxForTopic(topic), gray: false,
              humA: topic === 'compo' ? a.aux.humA : 0 };
            const img = await a.render({ w: 192, h: 96, x0: 0, y0: 0, s: d.W / 192, topic, season: topic === 'magic' ? a.season : 0, aux });
            try {
              if (a.data !== d) return;
              const cv = document.createElement('canvas');
              cv.width = 192;
              cv.height = 96;
              const previewContext = cv.getContext('2d');
              if (!previewContext) return;
              previewContext.drawImage(img, 0, 0);
              const url = a.thumbs[topic] = cv.toDataURL('image/jpeg', 0.82);
              const tile = dlg.querySelector(`[data-topic="${topic}"] + .xp-th`);
              if (tile) {
                const preview = document.createElement('img');
                preview.alt = '';
                preview.src = url;
                tile.replaceChildren(preview);
              }
            } finally { img.close?.(); }
          }
        }
      } finally { if (loadingThumbs === d) loadingThumbs = null; }
    }
    function weatherPending(): boolean {
      if (app().data?.isobars) return false;
      return Array.from<string>(S.topics.picked).some(key => {
        const t = key.split(':')[0];
        if (!['sprecip', 'stemp', 'smonsoon', 'scurrent'].includes(t)) return false;
        const flags = app().weatherForTopic(t);
        return flags.pressure;
      });
    }
    function batchSummary(labels: string[], transparent: string) {
        const { W, H } = world(), m = S.topics.m;
        return row('输出清单', `<b>${labels.length} 张${labels.length > 1 ? ' · ZIP' : ''} · ${W * m} × ${H * m} px</b> · 中心经线 <span data-batch-center>${centerLon()}</span>
            <p class="xp-note">全球等距圆柱投影 · 经度 360°、纬度 90°S 至 90°N · ${transparent}</p>
            <p class="xp-note">${labels.map(esc).join('、') || '请勾选要导出的图。'}</p>`,
            '专题图和独立图层共用分辨率与中心经线，修改一处会同步另一处。');
    }
    function paneTopics(): string {
        const o = S.topics, thumbs = app().thumbs || {};
        const grid = TOPICS.map(([g, title, list]) => `<div class="xp-tg"><div class="xp-tgh"><b>${title}</b><button type="button" class="xp-link" data-all="${g}">全选</button></div><div class="xp-tiles">${list.filter(available).map(([k, n]) => { const base = k.split(':')[0]; return g !== 'season' ? `<label class="xp-tile"><input type="checkbox" data-topic="${k}"${o.picked.has(k) ? ' checked' : ''}><span class="xp-th">${thumbs[base] ? `<img src="${thumbs[base]}" alt="">` : ''}</span><span class="xp-tn">${esc(n)}</span></label>` : `<label class="xp-tile bare"><input type="checkbox" data-topic="${k}"${o.picked.has(k) ? ' checked' : ''}><span class="xp-tn">${esc(n)}</span></label>`; }).join('')}</div></div>`).join('');
        const n = o.picked.size;
        const water = o.format === 'png' ? row('水域', '<div class="xp-chks">'
            + chk('topics', 'transparentSea', '海洋透明', o.transparentSea)
            + chk('topics', 'transparentLakes', '湖泊透明', o.transparentLakes) + '</div>') :
            row('水域', '此处的 ' + imageExport.formats[o.format].label + ' 输出使用不透明水域。切回 PNG 可恢复透明选项。');
        const resolution = resList('topics', o.m, Math.max(1, n), rate['map']);
        const labels = TOPICS.flatMap(group => group[2].filter(available).filter(([key]) => o.picked.has(key)).map(([, label]) => label));
        const alpha = o.format === 'png' ? [o.transparentSea && '海洋', o.transparentLakes && '湖泊'].filter(Boolean).join('、') : '';
        return formatRow('topics') + water + batchSummary(labels, alpha ? alpha + '透明' : '不透明')
            + panRow(false) + `<div class="xp-topics">${grid}</div>`
            + row('共享分辨率', resolution, '各季共用图幅和经纬网步长，屏幕图例不随图输出。')
            + row('叠加', '<div class="xp-chks">' + chk('topics', 'rivers', '河流', o.rivers) + chk('topics', 'borders', '国界', o.borders) + '</div>', weatherPending() ? '正在准备本世界的等压线。' : '风场、洋流和等压线沿用各专题的叠图开关。城市点位可在「独立图层」导出。')
            + gratRow('topics', o.gratStyle, o.gratCells, fullWorldGratBounds());
    }
    const allLayerOptions = (): [string, string][] => [...layerExport.layers, ...pathOptions()];
    const pickedLayers = () => allLayerOptions().filter(([key]) => S.layers[key]);
    const borderLayersPending = (): boolean => (S.layers.country || S.layers.province) && !world().d.borders;
    function paneLayers(): string {
        const checks = allLayerOptions().map(([key, label]) => chk('layers', key, label, S.layers[key])).join('');
        const note = borderLayersPending()
            ? '国界和省界正在生成。'
            : '每层保存为透明 PNG。多选时打包成一个 ZIP。';
        const resolution = resList('layers', S.topics.m, 1, rate['map']);
        return row('图层', '<div class="xp-chks">' + checks + '</div>', note)
            + batchSummary(pickedLayers().map(([, label]) => label), '透明背景 PNG')
            + row('共享分辨率', resolution, '与专题图共用分辨率。')
            + panRow(false);
    }
    interface PackEstimateView {
        worldName: string;
        W: number;
        H: number;
        hasHistory: boolean;
        campaignCount: number;
        peopleCount: number;
        markerCount: number;
        nameCount: number;
        customLabelCount: number;
        evidenceItemCount: number;
        photoCount: number;
        photoBytes: number;
        missingPhotoError: string | null;
        cityLayoutCount: number;
        cityLayoutBytes: number;
        assetCount: number;
        missingAssetCount: number;
        assetBytes: number;
        estimatedSnapshotBytes: number;
        estimatedTotalBytes: number;
    }
    let packInfo: { data: unknown; state: 'loading' | 'ready' | 'error'; info?: PackEstimateView; error?: string } | null = null;
    function loadPackEstimate(): void {
        const a = app(), curData = a?.data;
        if (!curData || typeof a.estimateWorldPack !== 'function') return;
        const entry = { data: curData, state: 'loading' as 'loading' | 'ready' | 'error' } as {
            data: unknown; state: 'loading' | 'ready' | 'error'; info?: PackEstimateView; error?: string;
        };
        packInfo = entry;
        a.estimateWorldPack().then((info: PackEstimateView) => {
            if (packInfo !== entry || app()?.data !== curData) return;
            entry.state = 'ready';
            entry.info = info;
            if (dlg?.open && !job && S?.tab === 'pack') draw();
        }, (err: unknown) => {
            if (packInfo !== entry || app()?.data !== curData) return;
            entry.state = 'error';
            entry.error = err instanceof Error ? err.message : String(err);
            if (dlg?.open && !job && S?.tab === 'pack') draw();
        });
    }
    function panePack(): string {
        const a = app();
        const curData = a?.data;
        if (!packInfo || packInfo.data !== curData) loadPackEstimate();
        const est = packInfo?.state === 'ready' ? packInfo.info : null;
        const sizeText = est ? fmtBytes(est.estimatedTotalBytes) : (packInfo?.state === 'error' ? '估算失败' : '正在统计…');
        const bigWarn = est && est.estimatedTotalBytes >= 50 * 1024 * 1024
            ? `<p class="xp-pack-warn">预计包体约 <b>${esc(fmtBytes(est.estimatedTotalBytes))}</b>，打包与写入可能需要数秒至数十秒，导出完成前请勿关闭页面。</p>`
            : '';
        const missing = [est?.missingPhotoError && '照片缺失 · ' + est.missingPhotoError,
            est?.missingAssetCount && `${est.missingAssetCount} 项原图或底稿无法读取`].filter(Boolean);
        const missingWarn = missing.length
            ? `<p class="xp-pack-err">${esc(missing.join('。'))}。请补齐资源后重新检查。</p>`
            : est ? '<p class="xp-note">已核对原图与照片引用，无缺失。</p>' : '';
        const itemsHtml = est
            ? `<div class="xp-pack-grid">
  <div class="xp-pack-item"><span>推演快照</span><b>${est.W} × ${est.H}</b><small>${est.hasHistory ? '含完整列国历史与军事日志' : '无历史推演'} · 约 ${esc(fmtBytes(est.estimatedSnapshotBytes))}</small></div>
  <div class="xp-pack-item"><span>人物与标记</span><b>${est.peopleCount} 人物 · ${est.markerCount} 标记</b><small>改名 ${est.nameCount} 处 · 嵌字 ${est.customLabelCount} 条</small></div>
  <div class="xp-pack-item"><span>标签与照片</span><b>${est.evidenceItemCount} 标签 · ${est.photoCount} 照片</b><small>${est.photoCount ? '照片体积 ' + esc(fmtBytes(est.photoBytes)) : '暂无附带照片'}</small></div>
  <div class="xp-pack-item"><span>城图与原图</span><b>${est.cityLayoutCount} 城图 · ${est.assetCount} 底图</b><small>${est.assetBytes ? '原图/底稿 ' + esc(fmtBytes(est.assetBytes)) : '纯程序或地球底图'}</small></div>
</div>`
            : `<p class="xp-note">${packInfo?.state === 'error' ? '统计失败：' + esc(packInfo.error) : '正在统计当前世界快照、城图布局与覆盖层体积…'}</p>`;
        const appVer = String(G.Config?.APP_VERSION || '');
        const engVer = String(G.Config?.VERSION || '');
        const retry = packInfo?.state === 'error' || missing.length
            ? '<button type="button" class="xp-link" data-xp="packRetry">重新检查</button>' : '';
        return row('包含内容', itemsHtml + retry, '0 表示世界中没有此项目。地形与历史可以用配方重算，手工编辑的城图和照片需保留原件。')
            + row('预计体积', `<div class="xp-pack-size"><b>${esc(sizeText)}</b><span>.planet-pack.zip（导入后直接点亮地图，免推演）</span></div>${bigWarn}${missingWarn}`)
            + row('版本说明', `<p class="xp-note">应用 <b>${esc(appVer)}</b> · 内核 <b>${esc(engVer)}</b> · 规则 ${esc(String(G.HumanRules.VERSION))}。同版本可免推演导入，逐块校验后核对各项数量。跨版本请选择「保存到文件」导出 .planet.zip 世界配方。</p>`);
    }
    function goLabel(): string {
        if (S.tab === 'viewport')
            return '导出当前视野 PNG';
        if (S.tab === 'pack')
            return '导出完整数据包';
        if (S.tab === 'svg')
            return '导出 SVG';
        if (S.tab === 'gray')
            return S.gray.kind === 'relief' ? '导出晕渲 ' + imageExport.formats[S.gray.format].label : `导出 ${S.gray.depth} 位 PNG`;
        if (S.tab === 'layers') {
            const n = pickedLayers().length;
            return n > 1 ? `导出 ${n} 层（ZIP）` : n ? '导出透明 PNG' : '先选图层';
        }
        const n = S.topics.picked.size;
        return n > 1 ? `导出 ${n} 张（ZIP）` : n ? '导出 ' + imageExport.formats[S.topics.format].label : '先选专题';
    }
    let overviewTimer: number | undefined;
    function waitForOverview(): void {
        if (overviewTimer !== undefined) return;
        const resume = () => {
            overviewTimer = undefined;
            if (!dlg.open || S.tab !== 'viewport' || job) return;
            if (app().map?.waitingOverview) return waitForOverview();
            draw();
        };
        overviewTimer = window.setTimeout(resume, 250);
    }
    function draw(): void {
        const body = $('.xp-body', dlg);
        if (!body) return;
        const paneMap: Record<string, () => string> = { viewport: paneViewport, svg: paneSvg, gray: paneGray, topics: paneTopics, layers: paneLayers, pack: panePack };
        body.innerHTML = (paneMap[S.tab] || paneSvg)();
        if (dlg.open) {
            if (S.tab === 'viewport') paintViewportPreview();
            else if (S.tab !== 'pack') paintPan();
        }
        if (S.tab === 'topics') queueMicrotask(() => loadTopicThumbs().catch(console.warn));
        if (S.tab === 'gray' && S.gray.kind === 'data' && !job && scan?.d !== app().data && scanning?.d !== app().data) {
            scanRange().then(() => {
                if (dlg.open && !job && S.tab === 'gray') draw();
            }, () => {
                if (dlg.open && !job && S.tab === 'gray') status('暂时无法测算海拔，导出时会重试。');
            });
        }
        dlg.querySelectorAll('.xp-tabs button').forEach((b: HTMLButtonElement) => b.setAttribute('aria-selected', String(b.dataset['tab'] === S.tab)));
        const go = $<HTMLButtonElement>('[data-xp="go"]', dlg);
        if (go) {
            go.textContent = goLabel();
            const w = world();
            const sizeAvailable = S.tab === 'viewport' || S.tab === 'svg' || S.tab === 'pack' || sizes(w.W, w.H, null, rasterFormat(S.tab)).length > 0;
            const packBlocked = S.tab === 'pack' && (packInfo?.state !== 'ready'
                || Boolean(packInfo.info?.missingPhotoError || packInfo.info?.missingAssetCount));
            const vpBlocked = S.tab === 'viewport' && Boolean(app().map?.waitingOverview);
            if (vpBlocked) {
                go.textContent = '正在加载地图…';
                waitForOverview();
            }
            go.disabled = !!job || !sizeAvailable || packBlocked || vpBlocked
                || (S.tab === 'topics' && (!S.topics.picked.size || weatherPending()))
                || (S.tab === 'layers' && (!pickedLayers().length || borderLayersPending()));
        }
        dlg.querySelectorAll('.xp-tabs button').forEach((b: HTMLButtonElement) => { b.disabled = !!job; });
        body.classList.toggle('busy', !!job);
        keep();
    }
    function build(): void {
        dlg = document.createElement('dialog');
        dlg.className = 'xp';
        dlg.innerHTML = `<form method="dialog" class="xp-shell">
  <header class="xp-head"><div><h2>导出地图</h2><p class="xp-sub"></p></div><button type="button" class="btn ghost" data-xp="viewport" title="按地图画布原始像素一键保存当前画面">快速截屏</button><button type="button" class="xp-x" data-xp="close" aria-label="关闭">×</button></header>
  <nav class="xp-tabs" role="tablist">
    <button type="button" role="tab" data-tab="viewport"><b>调整构图</b><small>当前视野 · PNG</small></button>
    <button type="button" role="tab" data-tab="svg"><b>矢量分层</b><small>SVG · 高程设色</small></button>
    <button type="button" role="tab" data-tab="gray"><b>灰度地形</b><small>看光影 / 读高度</small></button>
    <button type="button" role="tab" data-tab="topics"><b>专题图</b><small>PNG / JPG / WebP · 可批量</small></button>
    <button type="button" role="tab" data-tab="layers"><b>独立图层</b><small>透明 PNG · 可批量</small></button>
    <button type="button" role="tab" data-tab="pack"><b>世界数据包</b><small>完整存档 · 免推演</small></button>
  </nav>
  <div class="xp-body"></div>
  <footer class="xp-foot"><div class="xp-prog" hidden><i></i></div><span class="xp-status" aria-live="polite"></span><span class="xp-sp"></span><button type="button" class="btn ghost" data-xp="poiDoc" title="导出本世界奇观、重大工程与自然胜景Markdown典籍总表">奇观大工志</button><button type="button" class="btn ghost" data-xp="cancel" hidden>停止</button><button type="button" class="btn primary" data-xp="go"></button></footer>
</form>`;
        document.body.append(dlg);
        G.addEventListener('planet-map-overlays', () => {
            if (dlg.open && !job && (S.tab === 'layers' || S.tab === 'topics')) draw();
        });
        dlg.addEventListener('click', (e: MouseEvent) => {
            const target = e.target instanceof Element ? e.target : null;
            const t = target?.closest('button,[data-topic]') as HTMLButtonElement | null;
            if (e.target === dlg && !job)
                return dlg.close();
            if (!t || t.tagName !== 'BUTTON')
                return;
            const ds = t.dataset;
            if (ds['xp'] === 'close') {
                if (job) {
                    const old = job;
                    job = null;
                    old.cancel();
                }
                return dlg.close();
            }
            if (ds['xp'] === 'cancel')
                return job && job.cancel();
            if (ds['xp'] === 'go')
                return run();
            if (job)
                return;
            if (ds['xp'] === 'viewport') return saveViewport();
            if (ds['xp'] === 'packRetry') {
                packInfo = null;
                return draw();
            }
            if (ds['xp'] === 'vpUndo' && previousCrop) {
                Object.assign(S.vp, previousCrop);
                previousCrop = null;
                return draw();
            }
            if (ds['xp'] === 'vpSync') {
                previousCrop = currentCrop(S.vp);
                Object.assign(S.vp, currentCrop(captureViewportState()));
                return draw();
            }
            if (ds['xp'] === 'vpLayersSync') {
                const synced = syncViewportLayersFromApp();
                S.vp.layers = synced.layers;
                S.vp.gratStyle = 'follow';
                S.vp.sx = synced.sx;
                return draw();
            }
            if (ds['xp'] === 'vpLayersClean') {
                S.vp.gratStyle = 'none';
                const keepBase = new Set(['elev', 'depth', 'coast', 'lakes', 'rivers', 'snow']);
                for (const k of VP_LAYER_KEYS) S.vp.layers[k] = keepBase.has(k);
                S.vp.layers.measure = S.vp.layers.route = false;
                for (const [k] of VP_SEASON_LAYERS) S.vp.sx[k] = false;
                return draw();
            }
            if (ds['xp'] === 'vpLayersAll') {
                for (const k of VP_LAYER_KEYS) S.vp.layers[k] = true;
                for (const [key] of pathOptions()) S.vp.layers[key] = true;
                for (const [k] of VP_SEASON_LAYERS) S.vp.sx[k] = true;
                return draw();
            }
            if (ds['xp'] === 'poiDoc')
                return exportPoiGazetteer();
            if (ds['xp'] === 'reset') {
                panRevision++;
                S.shift = 0;
                keep();
                return paintPan();
            }
            if (ds['xp'] === 'auto') {
                t.disabled = true;
                const owner = S, revision = ++panRevision;
                return scanRange().then((sc: { d: unknown; col: Float64Array }) => {
                    if (!dlg.open || job || S !== owner || sc.d !== app().data || revision !== panRevision) return;
                    S.shift = autoShift(sc); keep(); paintPan();
                }, (error: unknown) => console.warn(error)).finally(() => { t.disabled = false; });
            }
            if (ds['tab']) {
                S.tab = ds['tab'];
                $('.xp-body', dlg)!.scrollTop = 0;
                if (S.tab === 'pack') packInfo = null;
                if (S.tab === 'viewport' && !S.vp) S.vp = captureViewportState();
                status('');
                return draw();
            }
            if (ds['all']) {
                const list = (TOPICS.find(g => g[0] === ds['all'])?.[2] || []).filter(available).map(x => x[0]), all = list.every((k: string) => S.topics.picked.has(k));
                list.forEach((k: string) => all ? S.topics.picked.delete(k) : S.topics.picked.add(k));
                return draw();
            }
            if (ds['k'] === 'vpRatio' && ds['v']) {
                previousCrop = currentCrop(S.vp);
                applyViewportRatio(S.vp, ds['v']);
                return draw();
            }
            if (ds['k'] === 'vpScale' && ds['v']) {
                const met = viewportMetrics(S.vp);
                S.vp.scale = Math.max(0.5, Math.min(met.maxScale, Number(ds['v']) || 1));
                return draw();
            }
            if (ds['k'] && ds['f'] && ds['v'] !== undefined) {
                const v = ds['v'], cur = S[ds['k']][ds['f']];
                S[ds['k']][ds['f']] = typeof cur === 'number' ? +v : v;
                if (ds['f'] === 'gratStyle' && ds['k'] !== 'vp') {
                    S[ds['k']].graticule = v !== 'none';
                }
                draw();
            }
        });
        dlg.addEventListener('change', (e: Event) => {
            const t = e.target as HTMLInputElement | null;
            if (!t || job)
                return;
            const ds = t.dataset;
            if (ds['vpCenter']) {
                const vp: ViewportState = S.vp, w = world();
                const v = Number(t.value);
                if (!Number.isFinite(v) || !t.reportValidity()) return;
                previousCrop = currentCrop(vp);
                if (ds['vpCenter'] === 'lon') vp.cx = mod((v + 180) * w.W / 360, w.W);
                else vp.cy = clampVpY((90 - v) * w.H / 180, vp.spanH, w.H);
                return draw();
            }
            if (ds['vpPad'] === 'padWidth' || ds['vpPad'] === 'padHeight') {
                const vp: ViewportState = S.vp;
                const other = viewportMetrics(vp);
                const max = Math.min(VP_MAX_SIDE, Math.floor(vpMaxPixels() / (ds['vpPad'] === 'padWidth' ? other.frameH : other.frameW)));
                const value = Math.round(Number(t.value));
                vp[ds['vpPad']] = Math.min(max, Math.max(64, value || 64));
                status(value !== vp[ds['vpPad']] ? `已调至可用范围 64–${max} px。` : '');
                return draw();
            }
            if (ds['vpRatio']) {
                const rw = Number($<HTMLInputElement>('input[data-vp-ratio="w"]', dlg)?.value) || S.vp.ratioW;
                const rh = Number($<HTMLInputElement>('input[data-vp-ratio="h"]', dlg)?.value) || S.vp.ratioH;
                // 宽高分两次输入时，从同一幅取景计算，不让临时极端比例缩小第二次的范围。
                if (previousCrop && previousCrop === ratioAnchor) Object.assign(S.vp, ratioAnchor);
                else ratioAnchor = previousCrop = currentCrop(S.vp);
                applyViewportRatio(S.vp, 'free', rw, rh);
                return draw();
            }
            if (ds['vpScale'] !== undefined) {
                const met = viewportMetrics(S.vp);
                const val = Number(t.value);
                S.vp.scale = Number.isFinite(val) ? Math.max(0.5, Math.min(met.maxScale, Math.round(val * 100) / 100)) : 1;
                status(val > met.maxScale ? `超出上限，已改用 ${met.maxScale}×。` : '');
                return draw();
            }
            if (ds['k'] === 'vpLayer' && ds['f']) {
                S.vp.layers[ds['f']] = t.checked;
                return draw();
            }
            if (ds['k'] === 'vpSx' && ds['f']) {
                S.vp.sx[ds['f']] = t.checked;
                return draw();
            }
            if (ds['topic']) {
                t.checked ? S.topics.picked.add(ds['topic']) : S.topics.picked.delete(ds['topic']);
                return draw();
            }
            if (ds['k'] && ds['f']) {
                S[ds['k']][ds['f']] = t.type === 'checkbox' ? t.checked : +t.value;
                draw();
            }
        });
        dlg.addEventListener('pointermove', (e: PointerEvent) => {
            if (job || e.buttons) return;
            const target = e.target instanceof Element ? e.target : null;
            const vpCv = target?.closest('canvas[data-vp]') as HTMLCanvasElement | null;
            if (!vpCv || !S?.vp) return;
            const h = vpHitHandle(S.vp, vpCv, e.clientX, e.clientY);
            vpCv.style.cursor = h ? (VP_HANDLE_CURSOR[h] || 'grab') : 'grab';
        });
        dlg.addEventListener('wheel', (e: WheelEvent) => {
            const target = e.target instanceof Element ? e.target : null;
            const vpCv = target?.closest('canvas[data-vp]') as HTMLCanvasElement | null;
            if (!vpCv || job || !S?.vp) return;
            e.preventDefault();
            const vp: ViewportState = S.vp, w = world();
            const factor = e.deltaY > 0 ? 1.12 : 1 / 1.12;
            let nw = vp.spanW * factor, nh = vp.spanH * factor;
            if (nh > w.H) { const k = w.H / nh; nh = w.H; nw *= k; }
            if (nw > w.W * 1.5) { const k = (w.W * 1.5) / nw; nw = w.W * 1.5; nh *= k; }
            if (nw >= 4 && nh >= 4) {
                previousCrop = currentCrop(vp);
                vp.spanW = nw;
                vp.spanH = nh;
                vp.cy = clampVpY(vp.cy, vp.spanH, w.H);
                paintViewportPreview();
            }
        }, { passive: false });
        dlg.addEventListener('pointerdown', (e: PointerEvent) => {
            const target = e.target instanceof Element ? e.target : null;
            const vpCv = target?.closest('canvas[data-vp]') as HTMLCanvasElement | null;
            if (vpCv && !job && e.button === 0 && S?.vp) {
                e.preventDefault();
                vpCv.setPointerCapture(e.pointerId);
                const vp: ViewportState = S.vp, w = world();
                const handle = vpHitHandle(vp, vpCv, e.clientX, e.clientY);
                const rect = vpCv.getBoundingClientRect();
                const dprScale = vpCv.width / Math.max(1, rect.width);
                const g0 = vpPreviewGeom(vp, vpCv.width, vpCv.height);
                const x0 = e.clientX, y0 = e.clientY;
                const cx0 = vp.cx, cy0 = vp.cy, sw0 = vp.spanW, sh0 = vp.spanH;
                const original = currentCrop(vp);
                vpCv.classList.add('drag');
                const move = (ev: PointerEvent) => {
                    previousCrop = original;
                    const dxGrid = ((ev.clientX - x0) * dprScale) / g0.scale;
                    const dyGrid = ((ev.clientY - y0) * dprScale) / g0.scale;
                    if (!handle) {
                        // 拖动地图，平滑调整视野中心点
                        vp.cx = mod(cx0 - dxGrid, w.W);
                        vp.gridWorld = original.gridWorld + Math.floor((cx0 - dxGrid) / w.W);
                        vp.cy = clampVpY(cy0 - dyGrid, vp.spanH, w.H);
                        paintViewportPreview();
                        return;
                    }
                    let nw = sw0, nh = sh0;
                    const hasE = handle.includes('e'), hasW = handle.includes('w');
                    const hasS = handle.includes('s'), hasN = handle.includes('n');
                    const isCorner = (hasE || hasW) && (hasN || hasS);
                    if (isCorner && vp.ratioMode !== 'free') {
                        const sx = hasE ? 1 : -1, sy = hasS ? 1 : -1;
                        const rx = (sw0 + 2 * sx * dxGrid) / Math.max(1, sw0);
                        const ry = (sh0 + 2 * sy * dyGrid) / Math.max(1, sh0);
                        const k = Math.max(0.1, (rx + ry) / 2);
                        nw = sw0 * k;
                        nh = sh0 * k;
                        if (nh > w.H) { const c = w.H / nh; nh = w.H; nw *= c; }
                        if (nw > w.W * 1.5) { const c = (w.W * 1.5) / nw; nw = w.W * 1.5; nh *= c; }
                    } else {
                        if (hasE) nw = sw0 + 2 * dxGrid;
                        if (hasW) nw = sw0 - 2 * dxGrid;
                        if (hasS) nh = sh0 + 2 * dyGrid;
                        if (hasN) nh = sh0 - 2 * dyGrid;
                        nw = Math.max(4, Math.min(w.W * 1.5, nw));
                        nh = Math.max(4, Math.min(w.H, nh));
                        vp.ratioMode = 'free';
                    }
                    vp.spanW = Math.max(4, nw);
                    vp.spanH = Math.max(4, Math.min(w.H, nh));
                    vp.cy = clampVpY(cy0, vp.spanH, w.H);
                    if (vp.ratioMode === 'free') updateVpRatioNumbers(vp);
                    paintViewportPreview();
                };
                const up = () => {
                    vpCv.classList.remove('drag');
                    vpCv.removeEventListener('pointermove', move);
                    vpCv.removeEventListener('pointerup', up);
                    vpCv.removeEventListener('pointercancel', up);
                    draw();
                };
                vpCv.addEventListener('pointermove', move);
                vpCv.addEventListener('pointerup', up);
                vpCv.addEventListener('pointercancel', up);
                return;
            }
            const cv = target?.closest('canvas[data-pan]') as HTMLCanvasElement | null;
            if (!cv || job || e.button > 0)
                return;
            e.preventDefault();
            panRevision++;
            cv.setPointerCapture(e.pointerId);
            const x0 = e.clientX, s0 = S.shift, W = world().W, cw = cv.getBoundingClientRect().width || 1;
            cv.classList.add('drag');
            const move = (ev: PointerEvent) => { S.shift = mod(Math.round(s0 - (ev.clientX - x0) / cw * W), W); paintPan(); };
            const up = () => { cv.classList.remove('drag'); cv.removeEventListener('pointermove', move); cv.removeEventListener('pointerup', up); cv.removeEventListener('pointercancel', up); keep(); };
            cv.addEventListener('pointermove', move);
            cv.addEventListener('pointerup', up);
            cv.addEventListener('pointercancel', up);
        });
        dlg.addEventListener('close', () => {
            if (dlg.open) return;
            panRevision++;
            for (const key of previews.keys()) dropPreview(key);
            previewWorld = null;
            scan = null;
        });
        dlg.addEventListener('cancel', (e: Event) => { if (job)
            e.preventDefault(); });
    }
    function status(text: string, p?: number | null): void {
        const st = $('.xp-status', dlg);
        if (st) st.innerHTML = text;
        const bar = $('.xp-prog', dlg);
        if (!bar) return;
        bar.hidden = p == null;
        if (p != null && bar.firstElementChild instanceof HTMLElement)
            bar.firstElementChild.style.width = (Math.max(0, Math.min(1, p)) * 100).toFixed(1) + '%';
    }
    let jobSeq = 0;
    function open(initialTab?: string, tool?: 'route' | 'measure'): void {
        if (!app()?.data)
            return app()?.toast?.('先创建或打开一个世界');
        if (!dlg)
            build();
        if (job && (job.cancelled || job.d !== app()?.data)) {
            const old = job;
            job = null;
            old.cancel();
        }
        if (!job) {
            packInfo = null;
            initState(initialTab);
            if (tool) S.vp.layers[tool] = true;
            const cancelBtn = $('[data-xp="cancel"]', dlg);
            if (cancelBtn) cancelBtn.hidden = true;
        }
        const w = world();
        const sub = $('.xp-sub', dlg);
        if (sub) sub.textContent = `${w.name} · 网格 ${w.W} × ${w.H} · 每格约 ${w.km.toFixed(1)} km` +
            (app().isBuiltinEarth?.() ? ' · 实测底图含地形、板块、河流与湖泊，其他专题为推演结果' : '');
        draw();
        if (!job)
            status('');
        if (!dlg.open) {
            dlg.showModal();
            if (S.tab === 'viewport') paintViewportPreview();
            else if (S.tab !== 'pack') paintPan();
        }
    }
    // ---------- 导出任务 ----------
    function startJob(): { id: number; d: unknown; cancelled: boolean; t0: number; cancel(): void } {
        const j = {
            id: ++jobSeq,
            d: app()?.data,
            cancelled: false,
            t0: performance.now(),
            cancel() {
                this.cancelled = true;
                if (job === this) status('正在停止…', null);
            }
        };
        job = j;
        const cancelBtn = $('[data-xp="cancel"]', dlg);
        if (cancelBtn) cancelBtn.hidden = false;
        draw();
        return j;
    }
    function endJob(j: { id: number }): void {
        if (job !== j) return;
        job = null;
        const cancelBtn = $('[data-xp="cancel"]', dlg);
        if (cancelBtn) cancelBtn.hidden = true;
        draw();
    }
    const CANCEL = new Error('已停止');
    const check = (j: { cancelled?: boolean; d?: unknown }): void => {
        if (j.cancelled || (j.d !== undefined && app()?.data !== j.d))
            throw CANCEL;
    };
    async function exportWorldPackTask(j: { id: number; d: unknown; cancelled: boolean; t0: number }): Promise<void> {
        const a = app();
        if (typeof a?.exportWorldPack !== 'function' || typeof a?.saveWorldPackFile !== 'function') {
            throw new Error('完整世界数据包导出接口未就绪');
        }
        let bytes = 0;
        const picking = typeof window.showSaveFilePicker === 'function';
        if (picking) status('请选择数据包保存位置…');
        const saved = await a.saveWorldPackFile(async (): Promise<Blob> => {
            check(j);
            const result = await a.exportWorldPack((stage: string, fraction: number) => {
                if (job === j && !j.cancelled) {
                    status(`${esc(stage)} · ${Math.round(Math.max(0, Math.min(1, fraction)) * 100)}%`, fraction * 0.96);
                }
            });
            check(j);
            bytes = result.blob.size;
            status(picking ? '数据包 · 正在写入…' : '数据包 · 正在准备下载…', 0.98);
            const cancelBtn = $('[data-xp="cancel"]', dlg);
            if (cancelBtn) cancelBtn.hidden = true;
            return result.blob;
        }, world().name);
        if (saved.cancelled) {
            status('已取消保存。');
            return;
        }
        const elapsed = fmtTime((performance.now() - j.t0) / 1000);
        status(`${saved.picked ? '已写入' : '已请求下载'} <b>${esc(saved.fileName)}</b> · ${fmtBytes(bytes)} · 用时 ${elapsed}`, 1);
    }
    async function exportViewport(j: { id: number; d: unknown; cancelled: boolean; t0: number; cancel(): void }, w: { name: string }): Promise<void> {
        const a = app(), m = a?.map;
        if (!m || typeof m.renderViewportExport !== 'function')
            throw new Error('当前视野高倍率导出接口未就绪');
        if (m.waitingOverview)
            throw new Error('正在切换专题，请稍后再导出');
        const vp: ViewportState = S.vp || (S.vp = captureViewportState());
        const met = viewportMetrics(vp);
        const activeIds = new Set<number>();
        const origCancel = j.cancel.bind(j);
        j.cancel = () => {
            origCancel();
            for (const id of activeIds) a.cancelRender?.(id);
            activeIds.clear();
        };
        const exportLayers = { ...vp.layers, grid: false, polar: false };
        const { canvas, stats } = await m.renderViewportExport({
            cx: vp.cx, cy: vp.cy, spanW: vp.spanW, spanH: vp.spanH,
            ow: met.ow, oh: met.oh, logicalW: met.logicalW, logicalH: met.logicalH,
            fitScale: vp.fitScale, aux: exportLayers, sx: vp.sx,
            onProgress: (fraction: number, label: string) => status(esc(label), fraction * 0.78),
            checkCancelled: () => check(j),
            onRenderId: (id: number) => activeIds.add(id)
        });
        activeIds.clear();
        if (vp.gratStyle !== 'none') {
            const gctx = canvas.getContext('2d');
            if (gctx) drawViewportGrid(gctx, vp, met.ow, met.oh);
        }
        const pathContext = canvas.getContext('2d');
        if (pathContext) {
            const scale = met.ow / vp.spanW;
            paintPaths(pathContext, vp.layers, met.ow / 2 - vp.cx * scale, met.oh / 2 - vp.cy * scale,
                scale, met.ow, met.ow / met.logicalW);
        }
        const topic = a.topic();
        const label = (TOPIC_NAME[topic + ':' + a.season] || TOPIC_NAME[topic] || '地图') + sourceTag(topic);
        const scaleStr = String(+met.scale.toFixed(4));
        const { frameW, frameH } = met;
        const offsetX = Math.floor((frameW - met.ow) / 2), offsetY = Math.floor((frameH - met.oh) / 2);
        const text = {
            Title: `${w.name} · ${label} · 视野导出`,
            Description: `Viewport export ${frameW}x${frameH}, map ${met.ow}x${met.oh} (${scaleStr}x), center ${fmtVpCoord(vp)}.`,
            Software: '星球推演 · 世界生成器'
        };
        const png = new PngStream(frameW, frameH, { depth: 8, color: 2, text });
        try {
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            if (!ctx) throw new Error('无法读取导出画布像素');
            const rows = bandRows(frameW);
            for (let y = 0; y < frameH; y += rows) {
                check(j);
                const n = Math.min(rows, frameH - y), rgb = new Uint8Array(frameW * n * 3);
                if (vp.pad) rgb.fill(255);
                const top = Math.max(y, offsetY), bottom = Math.min(y + n, offsetY + met.oh);
                if (bottom > top) {
                    const rgba = ctx.getImageData(0, top - offsetY, met.ow, bottom - top).data;
                    for (let row = top, i = 0; row < bottom; row++) {
                        for (let x = 0, q = ((row - y) * frameW + offsetX) * 3; x < met.ow; x++, i += 4, q += 3) {
                            rgb[q] = rgba[i];
                            rgb[q + 1] = rgba[i + 1];
                            rgb[q + 2] = rgba[i + 2];
                        }
                    }
                }
                await png.write(rgb, n);
                const p = (y + n) / frameH;
                status(`编码 PNG ${Math.round(p * 100)}%`, 0.78 + p * 0.2);
            }
            check(j);
            status('正在完成编码…', 0.99);
            const { blob } = await png.finish();
            check(j);
            const name = `${safeName(w.name)}-${safeName(label)}-视野-${frameW}x${frameH}-${scaleStr}x.png`;
            save(blob, name);
            const hits = stats.memHits + stats.diskHits;
            const cacheNote = stats.total > 0 ? ` · 瓦片缓存命中 ${hits}/${stats.total}` : '';
            status(`已请求下载 <b>${esc(name)}</b> · ${fmtBytes(blob.size)}${cacheNote} · 用时 ${fmtTime((performance.now() - j.t0) / 1000)}`, 1);
        } catch (error) {
            png.abort();
            throw error;
        } finally {
            canvas.width = 0;
            canvas.height = 0;
        }
    }
    async function run(): Promise<void> {
        if (job)
            return;
        const j = startJob(), w = world();
        try {
            if (S.tab === 'viewport')
                await exportViewport(j, w);
            else if (S.tab === 'pack')
                await exportWorldPackTask(j);
            else if (S.tab === 'svg')
                await exportSvg(j, w);
            else if (S.tab === 'gray')
                await (S.gray.kind === 'relief' ? exportRelief(j, w) : exportGray(j, w));
            else if (S.tab === 'layers')
                await exportLayers(j, w);
            else
                await exportTopics(j, w);
        }
        catch (error) {
            if (Object.is(job, j)) {
                if (error === CANCEL || j.cancelled)
                    status('已停止，设置已保留。没有请求下载。');
                else {
                    console.error(error);
                    status('导出失败：' + esc(error instanceof Error ? error.message : String(error)));
                }
            }
        }
        finally {
            endJob(j);
        }
    }
    function eta(j: { t0: number }, done: number, _total?: number): string {
        const el = (performance.now() - j.t0) / 1000;
        return done > 0.02 && el > 1.5 ? ` · 还需约 ${fmtTime(el * (1 - done) / done)}` : '';
    }
    async function heightField(
        j: Parameters<typeof check>[0], w: { W: number; H: number }, m: number,
        onBand: (field: Awaited<ReturnType<typeof heightBand>>, y: number, rows: number, width: number, height: number) => void | Promise<void>,
        x0: number = 0
    ): Promise<void> {
        const ow = w.W * m, oh = w.H * m, s = 1 / m, rows = bandRows(ow);
        for (let y = 0; y < oh; y += rows) {
            check(j);
            const n = Math.min(rows, oh - y);
            const f = await heightBand({ w: ow, h: n, pad: 1, x0, y0: y * s, s, topic: 'terrain', season: 0, aux: HEIGHT_AUX });
            await onBand(f, y, n, ow, oh);
        }
    }
    interface SvgExportWorld {
        W: number;
        H: number;
        km: number;
        name: string;
        d: {
            smallLakes?: Float32Array | null;
            qth?: number;
            rivers?: { pts: Float32Array; offs: Int32Array; tiers: Uint8Array; widths?: Float32Array | null } | null;
        };
    }
    async function exportSvg(j: ReturnType<typeof startJob>, w: SvgExportWorld): Promise<void> {
        const o = S.svg, m = o.detail, ow = w.W * m, oh = w.H * m;
        const field = new Float32Array(ow * oh), lake = o.lakes ? new Uint8Array(ow * oh) : null;
        let mn = Infinity, mx = -Infinity;
        await heightField(j, w, m, (f: { height: Float32Array; lake: Uint8Array }, y: number, n: number) => {
            field.set(f.height, y * ow);
            if (lake)
                lake.set(f.lake, y * ow);
            for (let i = 0; i < f.height.length; i++) {
                const v = f.height[i];
                if (v < mn)
                    mn = v;
                if (v > mx)
                    mx = v;
            }
            const p = (y + n) / oh;
            status(`读取地表 ${Math.round(p * 100)}%`, p * 0.45);
        }, S.shift);
        check(j);
        const { levels, base } = svgLevels(), d = w.d;
        const use = levels.filter((l: { v: number }) => l.v === 0 || (l.v < mx && l.v > mn));
        const lineW = Math.max(0.35, ow / 6000);
        const measuredStrokes: Record<string, number> = {};
        if (o.rivers && d.rivers?.widths)
            for (const metres of new Set(d.rivers.widths))
                if (metres) measuredStrokes[metres] = G.Hydro.riverWidthPixels(metres, w.km * 1000 / m);
        const opts = {
            scale: m, tol: 0.3, minArea: 1.5 * m, smooth: o.smooth, lines: o.lines, lineW, coast: o.coast, legend: o.legend,
            graticule: o.gratStyle !== 'none' ? pickGratStep(360, o.gratCells) : 0,
            graticuleStyle: o.gratStyle,
            graticuleCells: o.gratCells,
            lakeColor: '#a7d3ea', baseColor: base.color, baseLabel: base.label,
            title: `${w.name} · 高程图${sourceTag('terrain')}`,
            shift: S.shift,
            desc: `${w.name}；等距圆柱投影 ${ow}×${oh}；中心经度 ${centerLon()}；每像素约 ${(w.km / m).toFixed(2)} km；海拔 ${Math.round(mn)} 至 ${Math.round(mx)} m；${use.length} 个高度档。`,
            scaleNote: `等距圆柱投影 · 每像素约 ${(w.km / m).toFixed(2)} km · 海拔 ${fmtM(mn)} 至 ${fmtM(mx)}`,
            smallLakes: o.lakes ? d.smallLakes : null,
            rivers: o.rivers && d.rivers ? { pts: d.rivers.pts, offs: d.rivers.offs, tiers: d.rivers.tiers, widths: d.rivers.widths, measuredStrokes, qth: d.qth, maxTier: m > 1 ? 3 : 2 } : null,
            riverW: Math.max(0.5, ow / 2600)
        };
        const worker = new Worker('app/export-worker.js?build=1711r144');
        const blob = await new Promise<Blob>((resolve, reject) => {
            j.cancel = function () { this.cancelled = true; reject(CANCEL); };
            worker.onmessage = ({ data }: MessageEvent) => {
                if (data.type === 'progress')
                    status(`描绘 ${esc(data.label)}`, 0.45 + data.p * 0.55);
                else if (data.type === 'done')
                    resolve(data.blob);
                else
                    reject(new Error(data.message));
            };
            worker.onerror = (e: ErrorEvent) => reject(new Error(e.message || '描绘线程出错'));
            worker.onmessageerror = () => reject(new Error('无法读取高程图导出结果'));
            worker.postMessage({ w: ow, h: oh, field, lake, levels: use, opts }, [field.buffer, ...(lake ? [lake.buffer] : [])]);
        }).finally(() => worker.terminate());
        if (j.cancelled)
            throw CANCEL;
        const name = `${safeName(w.name)}-高程图${sourceTag('terrain')}-${ow}x${oh}${lonTag()}.svg`;
        save(blob, name);
        status(`已请求下载 <b>${esc(name)}</b> · ${fmtBytes(blob.size)} · ${use.length} 个高度档 · 用时 ${fmtTime((performance.now() - j.t0) / 1000)}`, 1);
    }
    async function exportGray(j: ReturnType<typeof startJob>, w: { W: number; H: number; name: string; km: number }): Promise<void> {
        status('测算海拔范围…', 0);
        await scanRange();
        const o = S.gray, m = o.m, ow = w.W * m, oh = w.H * m, { lo, hi } = grayRange(), sixteen = o.depth === 16, top = sixteen ? 65535 : 255, k = top / (hi - lo);
        const text = {
            Title: `${w.name} 灰度高程${sourceTag('terrain')}`,
            Description: `Equirectangular heightmap ${ow}x${oh}, ${o.depth}-bit. black(0) = ${lo} m, white(${top}) = ${hi} m. elevation_m = ${lo} + value / ${top} * ${hi - lo}. ${o.range === 'land' ? 'Sea and seabed clamped to 0.' : 'Includes seabed.'}`,
            Comment: `黑 = ${lo} m，白 = ${hi} m；海拔 = ${lo} + 灰度 / ${top} × ${hi - lo}；每像素约 ${(w.km / m).toFixed(2)} km；中心经度 ${centerLon()}。`,
            Software: '星球推演 · 世界生成器'
        };
        const png = new PngStream(ow, oh, { depth: o.depth, color: 0, text });
        let mn = Infinity, mx = -Infinity, clipped = 0;
        try {
            await heightField(j, w, m, async (f: Awaited<ReturnType<typeof heightBand>>, y: number, n: number) => {
                const H = f.height, raw = new Uint8Array(H.length * (sixteen ? 2 : 1));
                for (let i = 0; i < H.length; i++) {
                    const e = H[i];
                    if (e < mn)
                        mn = e;
                    if (e > mx)
                        mx = e;
                    let v = Math.round((Math.max(lo, e) - lo) * k);
                    if (v > top) {
                        v = top;
                        clipped++;
                    }
                    else if (v < 0)
                        v = 0;
                    if (o.range !== 'land' && e < lo)
                        clipped++;
                    if (sixteen) {
                        raw[2 * i] = v >> 8;
                        raw[2 * i + 1] = v & 255;
                    }
                    else
                        raw[i] = v;
                }
                await png.write(raw, n);
                const p = (y + n) / oh;
                status(`渲染并压缩 ${Math.round(p * 100)}%${eta(j, p)}`, p * 0.97);
            }, S.shift);
            check(j);
        }
        catch (error) {
            png.abort();
            throw error;
        }
        status('正在完成编码…', 0.98);
        const { blob } = await png.finish();
        check(j);
        rate['height'] = ow * oh / ((performance.now() - j.t0) / 1000);
        const name = `${safeName(w.name)}-灰度高程${sourceTag('terrain')}-${o.depth}bit-${ow}x${oh}-黑${lo}m-白${hi}m${lonTag()}.png`;
        save(blob, name);
        status(`已请求下载 <b>${esc(name)}</b> · ${fmtBytes(blob.size)} · 实际海拔 ${fmtM(mn)} 至 ${fmtM(mx)}${clipped ? ` · ${clipped} 个像素超出黑白点被截平` : ''} · 用时 ${fmtTime((performance.now() - j.t0) / 1000)}`, 1);
    }
    function overlayPainter(w: { W: number; H: number; d: Record<string, unknown> }, o: GratOverlayOptions, ow: number): ((ctx: CanvasRenderingContext2D, y: number, height: number) => void) | null {
        const map = app().map, k = ow / w.W, paths = map?.paths;
        const rivers = o.rivers && paths && map.riverPaths ? map.riverPaths(o.weather?.srivers ? o.weather.season : null) : null;
        const borders = o.borders && paths?.borders ? paths.borders : null;
        const weather = o.weather, flags = weather && (weather.wind || weather.currents || weather.pressure);
        const gratStyle = normGratStyle(o.gratStyle, o.graticule);
        const gratCells = normGratCells(o.gratCells, 12);
        if (!rivers && !borders && gratStyle === 'none' && !flags && !o.magic)
            return null;
        const zoom = Math.max(1, ow / 2048) ** 0.7;
        const sh = o.shift || 0;
        const oh = Math.round((ow * w.H) / w.W);
        return (ctx: CanvasRenderingContext2D, y: number, height: number) => { for (const dx of sh ? [-sh, w.W - sh] : [0]) {
            ctx.setTransform(k, 0, 0, k, dx * k, -y);
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            if (rivers) {
                ctx.strokeStyle = o.riverColor || '#4b8fc6';
                for (let t = 0; t < 3; t++)
                    for (let i = 0; i < 5; i++) {
                        ctx.lineWidth = (0.35 + i * 0.42) * zoom * (t ? 0.8 : 1) * (o.riverK || 1) / k;
                        ctx.stroke(rivers.byTier[t].cls[i]);
                    }
                map.strokeMeasuredRivers(ctx, rivers, k, o.riverK || 1);
                if (weather?.srivers) {
                  ctx.setLineDash([2 / k, 2.5 / k]);
                  ctx.lineWidth = 0.75 / k;
                  ctx.strokeStyle = '#497fa4';
                  for (let t = 0; t < 3; t++) ctx.stroke(rivers.byTier[t].dry);
                  ctx.setLineDash([]);
                }
            }
            if (borders) {
                ctx.strokeStyle = o.borderColor || 'rgba(70,52,52,.85)';
                ctx.lineWidth = 1.1 * zoom / k;
                ctx.setLineDash([]);
                borders.country && ctx.stroke(borders.country);
                ctx.lineWidth = 0.8 * zoom / k;
                ctx.setLineDash([4 * zoom / k, 3 * zoom / k]);
                borders.frontier && ctx.stroke(borders.frontier);
                ctx.setLineDash([]);
            }
            if (weather?.pressure && weather.season !== undefined && paths?.isobars?.[weather.season]) {
              ctx.strokeStyle = 'rgba(90,100,120,.5)';
              ctx.lineWidth = 0.9 / k;
              ctx.stroke(paths.isobars[weather.season]);
            }
            ctx.setTransform(1, 0, 0, 1, 0, 0);
        }
          if (o.magic) G.MagicMap.draw(ctx, w.d, {x: -sh*k, y: -y, s:k}, ow, height, ow >= 4096 ? 2 : 1, o.magic, o.season);
          if (flags) {
            const view = { W: w.W, H: w.H, vw: ow, vh: height, dpr: 1, view: { x: -sh * k, y: -y, s: k } };
            const copies = sh ? [0, 1] : [-1, 0, 1], data = w.d;
            if (weather.currents && data['currents']) G.MapView.drawCurrentPaths(ctx, view, data['currents']);
            if (weather.wind && data['winds'] && weather.season !== undefined) {
                const winds = data['winds'] as Record<number, unknown>;
                if (winds[weather.season]) G.MapView.drawWindArrows(ctx, view, copies, winds[weather.season], data['weatherGridWidth']);
            }
            if (weather.pressure && data['isobars'] && weather.season !== undefined) {
                const isobars = data['isobars'] as Record<number, { ext?: unknown } | undefined>;
                if (isobars[weather.season]) G.MapView.drawPressureMarks(ctx, view, isobars[weather.season]?.ext, copies);
            }
          }
          if (gratStyle !== 'none') {
            drawGratCanvas(ctx, ow, oh, fullWorldGratBounds(sh), gratStyle, gratCells, {
                yOff: y,
                lineColor: o.gratColor
            });
          }
        };
    }
    // The worker renders the same strips for previews and all raster formats.
    async function rasterImage(j: { cancelled?: boolean; d?: unknown }, w: any, ow: number, oh: number, topic: string, season: number, aux: { humA?: number; [key: string]: unknown }, ov: GratOverlayOptions, onProgress: ((fraction: number) => void) | null, output: string = 'png'): Promise<any> {
        const s = w.W / ow, rows = bandRows(ow), lines = overlayPainter(w, ov, ow);
        const symbols = topic === 'compo' ? await G.CompoMap.exportSymbols(app(), ow, ov.shift || 0, aux.humA) : null;
        const poiLayer = topic === 'poi' && (G.PoiRender || G.MapIcons) ? (ctx: CanvasRenderingContext2D, y: number, height: number) => {
            const k = ow / w.W, sh = ov.shift || 0, d = w.d, scaleMul = Math.max(1, ow / 2048);
            const view = { W: w.W, vx: -sh * k, vy: -y, s: k, vw: ow, vh: height, lv: 2 };
            ctx.save();
            if (G.PoiRender && d.works && d.works.length) G.PoiRender.drawWorks(ctx, view, d.works, { detailed: true });
            if (G.MapIcons) {
                for (const cp of (sh ? [0, 1] : [-1, 0, 1])) {
                    for (const n of d.naturals || []) {
                        const px = (n.x + cp * w.W - sh) * k, py = n.y * k - y;
                        if (px < -30 || px > ow + 30 || py < -30 || py > height + 30) continue;
                        G.MapIcons.drawNatural(ctx, px, py, n, { size: 8.5 * scaleMul });
                    }
                    for (const wn of d.wonders || []) {
                        if (wn.now === 'lost') continue;
                        const px = (wn.x + cp * w.W - sh) * k, py = wn.y * k - y;
                        if (px < -30 || px > ow + 30 || py < -30 || py > height + 30) continue;
                        G.MapIcons.drawWonder(ctx, px, py, wn, { size: 10.5 * scaleMul });
                    }
                }
            }
            ctx.restore();
        } : null;
        const paint = symbols || lines || poiLayer ? (ctx: CanvasRenderingContext2D, y: number, height: number) => {
          symbols?.(ctx, y, height);
          lines?.(ctx, y, height);
          poiLayer?.(ctx, y, height);
        } : null;
        const fullCanvas = output !== 'png', preview = output === 'preview';
        const transparentWater = !fullCanvas && ov.transparentWater;
        const cv = fullCanvas || paint ? document.createElement('canvas') : null;
        let ctx: CanvasRenderingContext2D | null = null;
        if (cv) {
            cv.width = ow;
            cv.height = fullCanvas ? oh : rows;
            ctx = cv.getContext('2d', { willReadFrequently: !fullCanvas });
            if (!ctx)
                throw new Error('无法创建导出画布，请降低分辨率后重试');
        }
        const png = fullCanvas ? null : new PngStream(ow, oh, { depth: 8, color: transparentWater ? 6 : 2, text: ov.text ?? {} });
        try {
            for (let y = 0; y < oh; y += rows) {
                check(j);
                const n = Math.min(rows, oh - y);
                const source = await renderBand({ w: ow, h: n, pad: 1, x0: ov.shift || 0, y0: y * s, s, topic, season, aux, transparentWater });
                check(j);
                if (ctx)
                    ctx.putImageData(new ImageData(new Uint8ClampedArray(source.buffer as ArrayBuffer, source.byteOffset, ow * n * 4), ow, n), 0, fullCanvas ? y : 0);
                if (png) {
                    let px: Uint8Array | Uint8ClampedArray = source;
                    if (paint && ctx) {
                        paint(ctx, y, n);
                        px = ctx.getImageData(0, 0, ow, n).data;
                    }
                    if (transparentWater) {
                        // Keep selected water transparent even below a line or graticule.
                        for (let i = 0; i < px.length; i += 4)
                            if (source[i + 3] === 0) px[i] = px[i + 1] = px[i + 2] = px[i + 3] = 0;
                        await png.write(px, n);
                    } else {
                        const rgb = new Uint8Array(ow * n * 3);
                        for (let i = 0, q = 0; q < rgb.length; i += 4, q += 3) {
                            rgb[q] = px[i];
                            rgb[q + 1] = px[i + 1];
                            rgb[q + 2] = px[i + 2];
                        }
                        await png.write(rgb, n);
                    }
                }
                onProgress?.((y + n) / oh);
            }
            if (png) {
                const result = await png.finish();
                check(j);
                return result;
            }
            if (ctx) paint?.(ctx, 0, oh);
            if (preview)
                return cv;
            const blob = await imageExport.encode(cv, output);
            let crc = 0xffffffff;
            const chunkSize = 1024 * 1024;
            for (let offset = 0; offset < blob.size; offset += chunkSize) {
                check(j);
                crc = crcUpdate(crc, new Uint8Array(await blob.slice(offset, offset + chunkSize).arrayBuffer()));
            }
            check(j);
            return { blob, crc: (crc ^ 0xffffffff) >>> 0, size: blob.size };
        }
        catch (error) {
            png?.abort();
            throw error;
        }
        finally {
            if (cv && (!preview || j.cancelled)) {
                cv.width = 0;
                cv.height = 0;
            }
        }
    }
    async function exportRelief(j: ReturnType<typeof startJob>, w: Parameters<typeof exportGray>[1]): Promise<void> {
        const o = S.gray, m = o.m, ow = w.W * m, oh = w.H * m;
        const ov = Object.assign(reliefOverlay(o), { shift: S.shift, text: { Title: `${w.name} · 晕渲底图${sourceTag('terrain')}`, Description: `Shaded relief ${ow}x${oh}, equirectangular, ~${(w.km / m).toFixed(2)} km/px, center longitude ${centerLon()}.`, Software: '星球推演 · 世界生成器' } });
        const r = await rasterImage(j, w, ow, oh, 'terrain', 0, reliefAux(o, ow), ov, (p: number) => status(`渲染并压缩 ${Math.round(p * 100)}%${eta(j, p)}`, p * 0.98), o.format);
        rate['map'] = ow * oh / Math.max(1e-3, (performance.now() - j.t0) / 1000);
        const name = `${safeName(w.name)}-晕渲底图${sourceTag('terrain')}-${o.sea === 'gray' ? '灰' : '蓝'}-${ow}x${oh}${lonTag()}.${o.format}`;
        save(r.blob, name);
        status(`已请求下载 <b>${esc(name)}</b> · ${fmtBytes(r.blob.size)} · 用时 ${fmtTime((performance.now() - j.t0) / 1000)}`, 1);
    }
    async function exportTopics(j: ReturnType<typeof startJob>, w: { W: number; H: number; name: string }): Promise<void> {
        const o = S.topics, m = o.m, ow = w.W * m, oh = w.H * m, format = o.format;
        const picked = TOPICS.flatMap(g => g[2].map(x => x[0])).filter((k: string) => o.picked.has(k)), files: Parameters<typeof zipStore>[0] = [];
        const transparentWater = format === 'png' && (o.transparentSea || o.transparentLakes)
            ? { sea: o.transparentSea, lakes: o.transparentLakes } : null;
        const waterTag = transparentWater ? (o.transparentSea && o.transparentLakes ? '-水域透明' : o.transparentSea ? '-海洋透明' : '-湖泊透明') : '';
        const a = app(), baseAux = Object.assign(a.auxObj(), { dpr: 1, gray: false });
        for (const [index, key] of picked.entries()) {
            const [topic, seasonKey] = key.split(':');
            const season = topic === 'scurrent' || topic === 'magic' ? a.season : Number(seasonKey) || 0;
            const weather = topic === 'scurrent' ? { currents: a.weatherForTopic(topic).currents, season } :
              ['sprecip', 'stemp', 'smonsoon'].includes(topic) ? { ...a.weatherForTopic(topic), currents: false, season } : null;
            const label = TOPIC_NAME[key] + sourceTag(topic);
            const aux = { ...baseAux, ...a.auxForTopic(topic), dpr: 1, gray: false, humA: topic === 'compo' ? a.aux.humA : 0 };
            if (transparentWater) aux.lakes = true;
            const ov = { ...o, graticule: o.gratStyle !== 'none', gratStyle: o.gratStyle, gratCells: o.gratCells, shift: S.shift, transparentWater, weather, magic: topic === 'magic' && a.magic, season, riverColor: topic === 'compo' ? '#4d7590' : undefined, text: rasterText(w, label) };
            const file = await rasterImage(j, w, ow, oh, topic, +season || 0, aux, ov, (fraction: number) => {
                const progress = (index + fraction) / picked.length;
                const batch = picked.length > 1 ? '第 ' + (index + 1) + '/' + picked.length + ' 张 · ' : '';
                status(batch + esc(label) + ' ' + Math.round(fraction * 100) + '%' + eta(j, progress), progress * 0.98);
            }, format);
            const name = [safeName(w.name), safeName(label), ow + 'x' + oh + lonTag() + waterTag].join('-') + '.' + format;
            files.push({ name, ...file });
        }
        rate['map'] = picked.length * ow * oh / ((performance.now() - j.t0) / 1000);
        saveRasterSet(j, files, `${safeName(w.name)}-专题图-${files.length}张-${ow}x${oh}${lonTag()}${waterTag}.zip`);
    }
    function rasterText(w: { name: string }, label: string): Record<string, string> {
        return { Title: w.name + ' · ' + label, Projection: 'equirectangular', LongitudeShift: String(S.shift), Software: '星球推演 · 世界生成器' };
    }
    async function exportLayers(j: ReturnType<typeof startJob>, w: any): Promise<void> {
        const m = S.topics.m, ow = w.W * m, oh = w.H * m, rows = bandRows(ow);
        const paths = app().map.paths, picked = pickedLayers(), files: Parameters<typeof zipStore>[0] = [];
        const canvas = document.createElement('canvas');
        canvas.width = ow;
        canvas.height = rows;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new Error('无法创建图层画布，请降低分辨率后重试');
        try {
            for (const [index, [key, layerName]] of picked.entries()) {
                const suffix = !app().isBuiltinEarth?.() ? '' : key === 'customLabels' || key === 'measure' ? '-用户标绘' : '-推演结果';
                const label = layerName + suffix;
                const paint = key === 'route' || key === 'measure'
                    ? (ctx: CanvasRenderingContext2D, y: number) => paintPaths(ctx, { [key]: true }, -S.shift * m, -y, m, ow, m)
                    : layerExport.painter(key, { width: w.W, outputWidth: ow, shift: S.shift }, paths, w.d.cities || [], app().customLabels || []);
                const png = new PngStream(ow, oh, { depth: 8, color: 6, text: rasterText(w, label) });
                try {
                    for (let y = 0; y < oh; y += rows) {
                        check(j);
                        const n = Math.min(rows, oh - y);
                        ctx.setTransform(1, 0, 0, 1, 0, 0);
                        ctx.clearRect(0, 0, ow, n);
                        paint(ctx, y, n);
                        await png.write(ctx.getImageData(0, 0, ow, n).data, n);
                        const p = (index + (y + n) / oh) / picked.length;
                        status(`${esc(label)} · 第 ${index + 1}/${picked.length} 层`, p * 0.98);
                        await new Promise(resolve => setTimeout(resolve, 0));
                    }
                    check(j);
                    const file = await png.finish();
                    const name = `${safeName(w.name)}-${label}图层-${ow}x${oh}${lonTag()}.png`;
                    files.push({ name, ...file });
                } catch (error) {
                    png.abort();
                    throw error;
                }
            }
            saveRasterSet(j, files, `${safeName(w.name)}-独立图层-${files.length}层-${ow}x${oh}${lonTag()}.zip`);
        } finally {
            canvas.width = 0;
            canvas.height = 0;
        }
    }
    function saveRasterSet(j: Parameters<typeof check>[0] & { t0: number }, files: Parameters<typeof zipStore>[0], zipName: string): void {
        check(j);
        let blob: Blob | undefined, name = zipName;
        const total2 = files.reduce((s2: number, f: { size: number }) => s2 + f.size, 0);
        if (files.length === 1) {
            blob = files[0].blob;
            name = files[0].name;
        }
        else if (total2 < 3.9e9) {
            blob = zipStore(files);
            name = zipName;
        }
        if (blob) {
            save(blob, name);
            status(`已请求下载 <b>${esc(name)}</b> · ${fmtBytes(blob.size)} · 用时 ${fmtTime((performance.now() - j.t0) / 1000)}`, 1);
        }
        else { // 超过 ZIP 上限：逐张下载
            for (const f of files)
                save(f.blob, f.name);
            status(`已分别请求下载 ${files.length} 个文件 · 共 ${fmtBytes(total2)}`, 1);
        }
    }
    function exportPoiGazetteer(): void {
        const a = app(), d = a && a.data;
        if (!d) return;
        const wn = d.wonders || [], wk = d.works || [], nt = d.naturals || [], wl = d.wonderLists || [];
        const st = G.PoiUI && G.PoiUI.STATE_LABEL || {};
        const fmtY = (y: number) => G.HistoryDate ? G.HistoryDate.label(y) : `第 ${y} 年`;
        const wName = (document.getElementById('worldName')?.textContent || '未命名世界').trim();
        const md = [`# ${wName} · 奇观、重大工程与自然胜景志`, '', `> 生成自 星球推演 ${G.Config.APP_VERSION} · 共收录奇观 ${wn.length} 座、重大工程 ${wk.length} 项、自然胜景 ${nt.length} 处。`, ''];
        const row = (...cells: unknown[]) => md.push('| ' + cells.map(v => String(v ?? '').replace(/\|/g, '｜').replace(/[\r\n]+/g, ' ').trim() || '—').join(' | ') + ' |');
        const nameOf = (k: string, fb: string) => typeof a.nameOf === 'function' ? a.nameOf(k, fb) : fb;
        if (wl.length) {
            md.push('## 一、历代世界奇观榜', '');
            for (const ls of wl) {
                md.push(`### ${ls.title || '世界奇观榜'}（${fmtY(ls.year)}）`, '');
                (ls.items || []).forEach(({ id }: { id: string | number }, i: number) => {
                    const o = wn.find((x: { id: string | number }) => x.id === id);
                    if (o) md.push(`${i + 1}. **${nameOf('wonder:' + o.id, o.name)}**（${o.form || o.base} · ${st[o.now] || o.now} · 营造国：${o.builder?.country || '古国'}）`);
                });
                md.push('');
            }
        }
        md.push('## 二、奇观总录', '', '| 名称 | 形制 | 状态 | 营造国 | 年代 | 声望 | 传说 / 备注 |', '|---|---|---|---|---|---:|---|');
        for (const o of wn) {
            row(nameOf('wonder:' + o.id, o.name), o.form || o.base, st[o.now] || o.now, o.builder?.country || '古国',
                `${fmtY(o.start)}–${Number.isFinite(o.done) ? fmtY(o.done) : '未完工'}`, o.prestige ?? 70, o.legend || o.core);
        }
        md.push('', '## 三、重大工程总录', '', '| 名称 | 类别 | 状态 | 主修国 | 长度/规模 | 年代 | 历史实效 |', '|---|---|---|---|---|---|---|');
        for (const k of wk) {
            if (!G.PoiUI) break;
            // 工程段按地理走向排列，始修段不一定排在首位。
            const parts: { seg0: { start: number; siteLost?: boolean; builder?: { country?: string } }; effTags: string[];
                cat: { name: string }; proto: { name: string }; kpiVal: string | number }[] = (k.segs || []).map((_seg: unknown, i: number) => G.PoiUI.workProfile(k, i));
            if (!parts.length) {
                row(nameOf('work:' + k.id, k.name), k.cat || '工程', st[k.now] || k.now, k.builder?.country || '历代王朝', '—', Number.isFinite(k.start) ? fmtY(k.start) : '—', '—');
                continue;
            }
            const first = parts.reduce((acc, b) => acc.seg0.start <= b.seg0.start ? acc : b);
            const effects = parts.map(({ seg0, effTags }, i: number) =>
                (parts.length > 1 ? `第${i + 1}段：` : '') + (seg0.siteLost ? '原址已失效' : effTags.join('、')));
            row(nameOf('work:' + k.id, k.name), `${first.cat.name} · ${first.proto.name}`, st[k.now] || k.now,
                first.seg0.builder?.country || '历代王朝', first.kpiVal, fmtY(first.seg0.start), effects.join('。'));
        }
        md.push('', '## 四、自然胜景总录', '', '| 名称 | 类别 | 规模参数 | 圣地 / 概述 |', '|---|---|---|---|');
        for (const n of nt) {
            if (!G.PoiUI) break;
            const { facts, metricLabel, metricVal, prose } = G.PoiUI.naturalProfile(a, n);
            const info = Object.fromEntries(facts);
            const holy = info['宗教圣地'] ? `宗教圣地：${info['宗教圣地']}。` : '';
            row(nameOf('natural:' + n.id, n.name), info['地貌分类'], `${metricLabel} ${metricVal}`, holy + prose);
        }
        const blob = new Blob([md.join('\n')], { type: 'text/markdown;charset=utf-8' });
        const safeWName = wName.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/[. ]+$/g, '').trim().slice(0, 100) || '世界';
        save(blob, `${safeWName}-奇观大工志.md`);
        status(`已请求下载《${esc(wName)} · 奇观大工志.md》`, 1);
    }
    G.ExportStudio = { open, saveViewport, _png: PngStream, _zip: zipStore, _state: () => S };
})(window);
