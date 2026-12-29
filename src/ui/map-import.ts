/* 普通图片先自动转换为高度图；原图和推演输入分别保存。 */
interface ImportedHeightGrid {
    asset: { hash: string; name: string; byteLength: number };
    width: number;
    height: number;
    source?: { asset: { hash: string; name: string; mime: string } };
    processing: { method: string; sourceRect?: { x0: number; x1: number; y0: number; y1: number } };
    bitDepth: number;
    seaGray: number;
    minElevation: number;
    maxElevation: number;
    invert: boolean;
    intervention: number;
    protectCoast: boolean;
    protectIslands: boolean;
    protectLakes: boolean;
    regions: readonly unknown[];
}
interface MapImportScope {
    WorldAssets: { put(file: File): Promise<unknown>; get(hash: string): Promise<Blob> };
    TerrainImport: {
        validateInput(value: unknown): ImportedHeightGrid & { asset: { hash: string; byteLength: number } };
        inspectPNG(bytes: Uint8Array): { width: number; height: number; bitDepth: number };
        decodePixels(data: Uint8Array | Uint16Array, input: ImportedHeightGrid): {
            width: number; height: number; gray: Uint8Array | Uint16Array;
        };
        grayElevation(value: number, input: ImportedHeightGrid): number;
        inlandLakes(mask: Uint8Array, width: number, height: number): Uint8Array;
        components(mask: Uint8Array, width: number, height: number, land: boolean, visit: (cells: Int32Array) => void): void;
    };
    PngDecoder: { rgba(bytes: Uint8Array): { width: number; height: number; bitDepth: number; data: Uint8Array | Uint16Array } };
    Config: { gridOf(state: object): { W: number; H: number } };
    MapImport: { html(state: { terrainInput?: ImportedHeightGrid }): string; [method: string]: unknown };
}

(function (G: MapImportScope) {
    'use strict';
    interface ImportDraft {
        input: ImportedHeightGrid | null;
        gray: Uint16Array | Uint8Array | null;
        grayCanvas?: HTMLCanvasElement;
        grayPainted?: Uint16Array | Uint8Array;
        histogram?: Uint32Array;
        histogramGray?: Uint16Array | Uint8Array;
        reference?: Uint8Array;
        opacity?: number;
        retryFile?: File;
        retryMethod?: string;
        container?: HTMLElement;
        controller?: AbortController | null;
        frame?: number | null;
        pending: boolean;
        failed: boolean;
        message: string;
        serial: number;
    }
    const drafts = new WeakMap<object, ImportDraft>();
    const clamp = (value: number, low: number, high: number): number => Math.max(low, Math.min(high, value));
    const esc = (value: unknown) => String(value).replace(/[&<>"']/g, (c: string) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]);
    const seaPercent = (m: { seaGray: number; bitDepth: number }) => m.seaGray * 100 / (2 ** m.bitDepth - 1);
    const meters = (value: number) => `${Math.round(value).toLocaleString('zh-CN')} 米`;
    function landCount(d: { gray?: ArrayLike<number> | null; histogramGray?: ArrayLike<number> | null; histogram?: Uint32Array }, m: { bitDepth: number; seaGray: number; invert?: boolean }) {
        if (!d.gray)
            return null;
        let histogram = d.histogram;
        if (!histogram || d.histogramGray !== d.gray) {
            histogram = new Uint32Array(2 ** m.bitDepth + 1);
            for (let i = 0; i < d.gray.length; i++)
                histogram[d.gray[i] + 1]++;
            for (let i = 1; i < histogram.length; i++)
                histogram[i] += histogram[i - 1];
            d.histogram = histogram;
            d.histogramGray = d.gray;
        }
        return m.invert ? histogram[Math.ceil(m.seaGray)] : d.gray.length - histogram[Math.floor(m.seaGray) + 1];
    }
    function state(st: { terrainInput?: ImportedHeightGrid }): ImportDraft {
        let d = drafts.get(st);
        if (!d) {
            d = { input: st.terrainInput || null, gray: null, pending: false, failed: false, message: '', serial: 0 };
            drafts.set(st, d);
        }
        return d;
    }
    function level(value: number) {
        if (value === 0)
            return '保留图纸：按调整后的海陆与高程生成。';
        if (value <= 25)
            return '轻度修整：细修岸线，平滑地形，补充小范围起伏。';
        if (value <= 50)
            return '地理补全：逐步加入造山与盆地。';
        if (value < 100)
            return '强化自然过程：明显重塑山脉、盆地，加入侵蚀。';
        return '深度重塑山脉与盆地，消除岸线的像素台阶；保留大陆轮廓、小岛与水道，也可形成新湖。';
    }
    function html(st: { terrainInput?: ImportedHeightGrid }): string {
        const d = state(st), m = d.input, accept = 'image/png,image/jpeg,image/webp,image/bmp,.png,.jpg,.jpeg,.webp,.bmp';
        const slider = (key: string, label: string, min: number, max: number, step: number, value: number | string, out: string | number, note: string, outAttr: string) => `<div class="mi-slider"><label><span>${label}</span><input data-map-key="${key}" type="range" min="${min}" max="${max}" step="${step}" value="${value}"><b ${outAttr}>${out}</b></label><small${key === 'intervention' ? ' data-map-level' : ''}>${note}</small></div>`;
        return `<div class="q mi-wrap" data-map-import aria-busy="${d.pending}">
      <label class="mi-drop${m ? ' has' : ''}${d.pending ? ' busy' : ''}"><input data-map-file type="file" accept="${accept}" aria-label="${m || d.pending ? '更换世界地图图片' : '上传世界地图图片'}">
        <svg viewBox="0 0 48 48"><rect x="6" y="10" width="36" height="28" rx="4"/><path d="M6 32l10-10 8 7 6-5 12 9"/><circle cx="33" cy="18" r="3"/></svg>
        <span><b>${d.pending ? '正在处理图片…' : m ? '更换图片' : '选择或拖入一张世界地图'}</b><small>PNG、JPG、WebP、BMP · 最高 128 MB · 建议 2∶1。其他比例会等比缩放，空白处补海。</small></span>
      </label>
      <p data-map-message role="status" aria-live="polite" class="mi-msg${d.failed || d.retryFile || d.retryMethod ? ' bad' : ''}">${esc(d.message || (m ? '已处理：可以继续设置世界。' : ''))}</p>
      <button type="button" class="btn ghost" data-map-retry ${!d.pending && (d.retryFile || d.retryMethod || (d.failed && m)) ? '' : 'hidden'}>${d.retryFile ? '重试这张图片' : d.retryMethod ? '重新解读原图' : '重新加载高度图'}</button>
      ${m && !d.pending ? `<div data-map-ready>
        <p class="mi-file">${esc((m.source?.asset || m.asset).name)}</p>
        ${m.source ? `<label>原图解读方式 <select data-map-method ${d.pending ? 'disabled' : ''}>
          <option value="grayscale" ${m.processing.method === 'grayscale' ? 'selected' : ''}>按高程读取</option>
          <option value="color-map" ${m.processing.method === 'color-map' ? 'selected' : ''}>按彩色地图估算</option>
        </select></label><p class="mi-foot">使用灰度高度图时请选择高程，线稿与彩色地图请选择估算。切换时用原图重算，保留海平面与地形设置。</p>` : ''}
        <div class="mi-previews"><figure><div class="mi-compare"><canvas data-map-preview width="512" height="256"></canvas>${m.source ? '<canvas data-map-original width="512" height="256" aria-hidden="true"></canvas>' : ''}</div><figcaption>地形预览 · 算法介入前</figcaption></figure><figure><canvas data-map-gray-preview width="512" height="256"></canvas><figcaption>自动高度图 · 越亮越高</figcaption></figure></div>
        ${m.source ? `<div class="mi-slider"><label><span>原图叠加</span><input type="range" data-map-overlay min="0" max="100" step="5" value="${d.opacity || 0}"><b data-map-opacity>${d.opacity || 0}%</b></label><small data-map-comparison>左右拖动可按同一位置核对岸线。</small></div>` : ''}
        <p data-map-coverage role="status" aria-live="polite" class="mi-cov">正在更新地形预览…</p>
        <div class="mi-group"><h6>海陆与高程</h6>
        ${slider('seaGray', '海平面', 0, 100, 0.1, seaPercent(m).toFixed(1), seaPercent(m).toFixed(1) + '%', '调高会淹没低地、扩大海与湖；调低会露出陆地。', 'data-map-sea-value')}
        ${slider('maxElevation', '地形起伏', 500, 12000, 100, m.maxElevation, meters(m.maxElevation), '图纸高程的最高值，海底同比调整；算法介入后仍可能继续造山。', 'data-map-height-value')}</div>
        <div class="mi-group"><h6>算法介入</h6>
        ${slider('intervention', '介入程度', 0, 100, 1, m.intervention, m.intervention, level(m.intervention), 'data-map-value')}</div>
        <p class="mi-foot">彩色图的高程由画面估算。原图完整保留，非宽幅图片会保持比例补齐海域。</p>
        <button class="btn ghost mi-alt" data-map-remove type="button">不用图纸，改为程序生成</button></div>` : `<button class="btn ghost mi-alt" data-map-remove type="button">不用图纸，改为程序生成</button>`}</div>`;
    }
    function processFile(file: unknown, grid: { W: number; H: number }, { signal, method = 'auto', onProgress = () => { } }: { signal?: AbortSignal; method?: string | undefined; onProgress?: (msg: string) => void } = {}) {
        if (!(file instanceof Blob) || !file.size || file.size > 128 * 1024 * 1024)
            return Promise.reject(new Error('请选择 128 MB 以内的图片。'));
        type ProcessedHeightmap = { input: ImportedHeightGrid; gray: Uint16Array; landFraction: number };
        return new Promise<ProcessedHeightmap>((resolve, reject) => {
            const worker = new Worker('app/image-import-worker.js?build=1711r144');
            let finished = false;
            const done = (error?: unknown, value?: ProcessedHeightmap) => { if (finished)
                return; finished = true; worker.terminate(); signal?.removeEventListener('abort', abort); error ? reject(error) : resolve(value!); };
            const abort = () => done(new DOMException('图片处理已取消', 'AbortError'));
            signal?.addEventListener('abort', abort, { once: true });
            if (signal?.aborted) {
                abort();
                return;
            }
            worker.onerror = event => { event.preventDefault(); done(new Error('图片处理失败，请重新选择图片。')); };
            worker.onmessageerror = () => done(new Error('图片处理结果无法读取，请重试。'));
            worker.onmessage = async ({ data }) => {
                if (data.type === 'progress') {
                    onProgress(data.message);
                    return;
                }
                if (data.type === 'error') {
                    done(new Error(data.message));
                    return;
                }
                if (data.type !== 'ready')
                    return;
                try {
                    onProgress('正在保存原图与高度图…');
                    const original = new File([file], file instanceof File && file.name || '世界地图', { type: data.mime });
                    const heightmap = new File([data.bytes], '自动高度图.png', { type: 'image/png' });
                    const [sourceAsset, asset] = await Promise.all([G.WorldAssets.put(original), G.WorldAssets.put(heightmap)]);
                    if (finished)
                        return;
                    const input = G.TerrainImport.validateInput({ version: 1, kind: 'heightmap-png', bitDepth: 16, asset,
                        source: { asset: sourceAsset, width: data.sourceWidth, height: data.sourceHeight },
                        processing: { method: data.method, sourceRect: data.sourceRect },
                        width: data.width, height: data.height, projection: 'equirectangular', seaGray: data.seaGray,
                        minElevation: data.minElevation, maxElevation: data.maxElevation, invert: false,
                        intervention: 0, protectCoast: true, protectIslands: true, protectLakes: true, regions: [] });
                    done(null, { input, gray: data.gray, landFraction: data.landFraction });
                }
                catch (error) {
                    done(error);
                }
            };
            worker.postMessage({ file, grid: { W: grid.W, H: grid.H }, method });
        });
    }
    async function read(blob: Blob) {
        const bytes = new Uint8Array(await blob.arrayBuffer()), header = G.TerrainImport.inspectPNG(bytes), decoded = G.PngDecoder.rgba(bytes);
        if (decoded.width !== header.width || decoded.height !== header.height || decoded.bitDepth !== header.bitDepth)
            throw new Error('高度图样本与文件头不一致。');
        return decoded;
    }
    async function prepare(input: unknown) {
        const m = G.TerrainImport.validateInput(input), blob = await G.WorldAssets.get(m.asset.hash);
        if (blob.size !== m.asset.byteLength)
            throw new Error('高度图文件长度与清单不一致。');
        const decoded = await read(blob);
        if (decoded.width !== m.width || decoded.height !== m.height || decoded.bitDepth !== m.bitDepth)
            throw new Error('高度图样本与清单不一致。');
        return G.TerrainImport.decodePixels(decoded.data, m);
    }
    async function originalPreview(st: { terrainInput?: ImportedHeightGrid }, root: Element, m: ImportedHeightGrid): Promise<void> {
        const source = m.source, rect = m.processing?.sourceRect;
        const cv = root.querySelector<HTMLCanvasElement>('[data-map-original]');
        if (!source || !rect || !cv) return;
        const d = state(st);
        cv.style.opacity = String((d.opacity || 0) / 100);
        if (!d.opacity || cv.dataset['requested']) return;
        cv.dataset['requested'] = 'true';
        const serial = d.serial;
        try {
            const blob = await G.WorldAssets.get(source.asset.hash);
            if (d.serial !== serial || !cv.isConnected) return;
            const width = Math.max(1, Math.round((rect.x1 - rect.x0) * cv.width));
            const height = Math.max(1, Math.round((rect.y1 - rect.y0) * cv.height));
            const image = await createImageBitmap(blob, { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' });
            try {
                if (d.serial !== serial || !cv.isConnected) return;
                cv.getContext('2d')?.drawImage(image, rect.x0 * cv.width, rect.y0 * cv.height);
                cv.dataset['ready'] = 'true';
            } finally { image.close(); }
        } catch {
            delete cv.dataset['requested'];
            if (d.serial === serial && cv.isConnected) message(st, '暂时无法读取原图，仍可查看地形和高度图。');
        }
    }
    async function paint(st: { terrainInput?: ImportedHeightGrid }, root: Element) {
        const d = state(st), m = d.input;
        if (!m || d.pending)
            return;
        try {
            const loading = !d.gray;
            const gray = d.gray || (await prepare(m)).gray;
            if (!root.isConnected || d.input !== m || d.pending)
                return;
            d.gray = gray;
            if (loading && !d.failed) message(st, '已加载高度图，原有设定已保留。');
            const land = landCount(d, m);
            for (const selector of ['[data-map-preview]', '[data-map-gray-preview]']) {
                const canvas = root.querySelector<HTMLCanvasElement>(selector);
                if (!canvas)
                    continue;
                if (selector === '[data-map-gray-preview]' && d.grayCanvas === canvas && d.grayPainted === gray)
                    continue;
                const ctx = canvas.getContext('2d');
                if (!ctx)
                    continue;
                const image = ctx.createImageData(canvas.width, canvas.height);
                const mask = selector === '[data-map-preview]' ? new Uint8Array(canvas.width * canvas.height) : null;
                for (let y = 0; y < canvas.height; y++)
                    for (let x = 0; x < canvas.width; x++) {
                        const i = Math.min(m.height - 1, Math.floor((y + .5) * m.height / canvas.height)) * m.width + Math.min(m.width - 1, Math.floor((x + .5) * m.width / canvas.width)), k = (y * canvas.width + x) * 4;
                        if (selector === '[data-map-gray-preview]')
                            image.data[k] = image.data[k + 1] = image.data[k + 2] = Math.round(gray[i] * 255 / (2 ** m.bitDepth - 1));
                        else {
                            const h = G.TerrainImport.grayElevation(gray[i], m);
                            if (h <= 0) {
                                const depth = Math.min(1, -h / 6000);
                                image.data[k] = 120 - 65 * depth;
                                image.data[k + 1] = 182 - 65 * depth;
                                image.data[k + 2] = 201 - 45 * depth;
                            }
                            else {
                                if (mask) mask[k >> 2] = 1;
                                const t = Math.min(1, h / 6000);
                                image.data[k] = 133 + 108 * t;
                                image.data[k + 1] = 167 + 69 * t;
                                image.data[k + 2] = 110 + 112 * t;
                            }
                        }
                        image.data[k + 3] = 255;
                    }
                if (mask) {
                    const compare = root.querySelector('[data-map-comparison]');
                    if (compare) {
                        const reference: Uint8Array = d.reference ??= mask.slice();
                        let changed = 0;
                        for (let i = 0; i < mask.length; i++) if (mask[i] !== reference[i]) changed++;
                        compare.textContent = `较首次解读，约 ${(100 * changed / mask.length).toFixed(2)}% 的预览采样点发生海陆变化。叠加原图可检查岸线。`;
                    }
                    // 与推演共用环绕连通规则，标注按预览尺寸估算的内湖与小岛。
                    const W = canvas.width, H = canvas.height, lakes = G.TerrainImport.inlandLakes(mask, W, H);
                    const color = (i: number, r: number, g: number, b: number) => { image.data[i*4]=r; image.data[i*4+1]=g; image.data[i*4+2]=b; };
                    for (let i = 0; i < lakes.length; i++)
                        if (lakes[i]) color(i, 48, 211, 222);
                    G.TerrainImport.components(mask, W, H, true, (cells) => {
                        if (cells.length <= Math.max(8, mask.length * .0012))
                            for (const i of cells) color(i, 255, 202, 83);
                    });
                }
                ctx.putImageData(image, 0, 0);
                if (selector === '[data-map-gray-preview]') {
                    d.grayCanvas = canvas;
                    d.grayPainted = gray;
                }
                else {
                    const coverage = root.querySelector('[data-map-coverage]'), fraction = (land ?? 0) / gray.length;
                    if (coverage)
                        coverage.textContent = `预览陆地约 ${(fraction * 100).toFixed(1)}% · 水域约 ${((1 - fraction) * 100).toFixed(1)}% · 高程 ${meters(m.minElevation)} 至 ${meters(m.maxElevation)} · 亮青为内湖，金黄为小岛`;
                }
            }
            if (d.opacity) void originalPreview(st, root, m);
        }
        catch (error: unknown) {
            if (root.isConnected && d.input === m) {
                d.failed = true;
                const retry = root.querySelector<HTMLButtonElement>('[data-map-retry]');
                if (retry) retry.hidden = false;
                message(st, `无法加载高度图。已保留设定，请重新加载或更换图片。${error instanceof Error ? error.message : String(error)}`);
            }
        }
    }
    function schedulePaint(st: { terrainInput?: ImportedHeightGrid }, root: HTMLElement): void {
        const d = state(st);
        if (d.frame)
            return;
        d.frame = requestAnimationFrame(() => { d.frame = null; if (root.isConnected)
            paint(st, root); });
    }
    function message(st: { terrainInput?: ImportedHeightGrid }, text: string) {
        const d = state(st);
        d.message = text;
        const el = d.container?.querySelector('[data-map-message]');
        if (el)
            el.textContent = text;
    }
    function redraw(st: { terrainInput?: ImportedHeightGrid }): void {
        const d = state(st), container = d.container, root = container?.querySelector('[data-map-import]');
        if (!root || !container)
            return;
        const holder = document.createElement('div');
        holder.innerHTML = html(st);
        root.replaceWith(holder.firstElementChild!);
        bind(container, st);
        container.dispatchEvent(new CustomEvent('mapinputchanged', { detail: { source: 'upload' } }));
    }
    function cancel(st: { [key: string]: unknown } | null | undefined) {
        if (!st) return;
        const d = drafts.get(st);
        if (!d) return;
        d.serial++;
        delete d.retryFile;
        delete d.retryMethod;
        d.controller?.abort();
        d.controller = null;
        if (d.frame) {
            cancelAnimationFrame(d.frame);
            d.frame = null;
        }
        if (d.pending) {
            d.pending = false;
            if (!d.input || !d.gray) {
                d.failed = true;
                d.message = '处理已取消，请重新上传图片。';
            } else {
                d.message = '已取消重算，继续使用上次结果。';
            }
        }
    }
    function bind(container: HTMLElement, st: { terrainInput?: ImportedHeightGrid; [key: string]: unknown }) {
        const root = container.querySelector<HTMLElement>('[data-map-import]');
        if (!root)
            return;
        const d = state(st);
        d.container = container;
        async function chooseFile(file: File): Promise<void> {
            cancel(st);
            const serial = d.serial, controller = new AbortController();
            d.controller = controller;
            // Only replace the current heightmap and comparison mask after processing succeeds.
            d.pending = true;
            d.failed = false;
            d.message = '正在读取图片…';
            redraw(st);
            try {
                const result = await processFile(file, G.Config.gridOf(st), { signal: controller.signal, onProgress: (text: string) => {
                    if (serial === d.serial) message(st, text);
                } });
                if (serial !== d.serial) return;
                st.terrainInput = d.input = result.input;
                d.gray = result.gray;
                delete d.reference;
                d.opacity = 0;
                d.message = '已处理：海陆与高度图已生成，可以继续设置世界。';
            }
            catch (error: unknown) {
                if (serial !== d.serial) return;
                d.failed = !d.input;
                if (file.size > 0 && file.size <= 128 * 1024 * 1024) d.retryFile = file;
                const reason = error instanceof DOMException && error.name === 'QuotaExceededError'
                    ? '本机可用空间不足，请先释放空间。'
                    : error instanceof Error ? error.message : String(error);
                const kept = d.input ? '仍在使用上一张图，已保留原有设定。' : '已保留世界设定。';
                d.message = `${file.name} 导入失败。${reason} ${kept}${d.retryFile ? '可重试或更换图片。' : '请更换图片。'}`;
            }
            finally {
                if (serial === d.serial) {
                    d.pending = false;
                    d.controller = null;
                    redraw(st);
                }
            }
        }
        root.addEventListener('change', async (event: Event) => {
            const t = event.target;
            if (!(t instanceof HTMLInputElement || t instanceof HTMLSelectElement)) return;
            if (t.matches('[data-map-method]')) {
                delete d.retryMethod;
                delete d.retryFile;
                t.disabled = true;
                root.setAttribute('aria-busy', 'true');
                const previews = root.querySelector<HTMLElement>('[data-map-ready]');
                if (previews) previews.inert = true;
                const note = root.querySelector('[data-map-coverage]');
                if (note) note.textContent = '正在重新解读，已隐藏旧预览。';
                container.dispatchEvent(new CustomEvent('mapinputchanged', { detail: { source: 'upload' } }));
                try {
                    await ensureGrid(st, t.value);
                }
                catch (error: unknown) {
                    const errObj = error instanceof Error ? error : new Error(String(error));
                    if (errObj.name === 'AbortError' || !root.isConnected) return;
                    d.retryMethod = t.value;
                    message(st, '原图重算失败，已保留上次结果和设定。可重新解读或更换图片。' + errObj.message);
                }
                finally {
                    if (root.isConnected) redraw(st);
                }
                return;
            }
            if (!(t instanceof HTMLInputElement) || !t.matches('[data-map-file]')) return;
            const file = t.files?.[0];
            if (file) await chooseFile(file);
        });
        root.querySelector('[data-map-retry]')?.addEventListener('click', () => {
            if (d.pending) return;
            if (d.retryFile) return void chooseFile(d.retryFile);
            const selector = root.querySelector<HTMLSelectElement>('[data-map-method]');
            if (d.retryMethod && selector) {
                selector.value = d.retryMethod;
                selector.dispatchEvent(new Event('change', { bubbles: true }));
                return;
            }
            if (!d.input) return;
            d.failed = false;
            d.message = '正在重新加载高度图…';
            redraw(st);
        });
        root.addEventListener('input', (event: Event) => {
            const t = event.target;
            if (!(t instanceof HTMLInputElement || t instanceof HTMLSelectElement)) return;
            const key = t.dataset['mapKey'], value = Number(t.value);
            if (!d.input || !Number.isFinite(value))
                return;
            if (t.matches('[data-map-overlay]')) {
                d.opacity = clamp(value, 0, 100);
                root.querySelector('[data-map-opacity]')!.textContent = d.opacity + '%';
                void originalPreview(st, root, d.input);
                return;
            }
            if (key === 'intervention') {
                d.input.intervention = clamp(value, 0, 100);
                root.querySelector('[data-map-value]')!.textContent = String(d.input.intervention);
                root.querySelector('[data-map-level]')!.textContent = level(d.input.intervention);
            }
            else if (key === 'seaGray') {
                const maximum = 2 ** d.input.bitDepth - 1;
                d.input.seaGray = clamp(Math.round(value * maximum / 100), 1, maximum - 1);
                root.querySelector('[data-map-sea-value]')!.textContent = `${seaPercent(d.input).toFixed(1)}%`;
                const land = landCount(d, d.input);
                if (land !== null && d.gray)
                    message(st, land === 0 ? '当前海平面使地图全部成为水域，请调低海平面。' : land === d.gray.length ? '当前海平面使地图全部成为陆地，请调高海平面。' : '已处理：海陆与高程已按当前设置更新。');
                schedulePaint(st, root);
            }
            else if (key === 'maxElevation') {
                const height = clamp(value, 500, 12000);
                d.input.minElevation = clamp(d.input.minElevation * height / d.input.maxElevation, -30000, -0.01);
                d.input.maxElevation = height;
                root.querySelector('[data-map-height-value]')!.textContent = meters(height);
                schedulePaint(st, root);
            }
            else
                return;
            st.terrainInput = d.input;
        });
        root.addEventListener('click', (event: Event) => {
            if (!(event.target instanceof Element) || !event.target.closest('[data-map-remove]'))
                return;
            cancel(st);
            delete st.terrainInput;
            d.input = null;
            d.gray = null;
            d.failed = false;
            d.message = '';
            container.dispatchEvent(new CustomEvent('mapinputchanged', { detail: { source: 'procedural' } }));
        });
        paint(st, root);
    }
    async function ensureGrid(st: { terrainInput?: ImportedHeightGrid }, method = st.terrainInput?.processing?.method): Promise<void> {
        const m = st.terrainInput, grid = G.Config.gridOf(st);
        if (!m?.source || (m.width === grid.W && m.height === grid.H && method === m.processing.method))
            return;
        const d = state(st), controller = new AbortController(), serial = ++d.serial;
        d.controller?.abort();
        d.controller = controller;
        d.pending = true;
        try {
            message(st, '正在按世界设置适配高度图…');
            const blob = await G.WorldAssets.get(m.source.asset.hash);
            const result = await processFile(new File([blob], m.source.asset.name, { type: m.source.asset.mime }), grid, { method, signal: controller.signal, onProgress: (text: string) => { if (serial === d.serial)
                    message(st, text); } });
            if (serial !== d.serial)
                throw new DOMException('图片处理已取消', 'AbortError');
            const seaMax = Math.max(1, 2 ** result.input.bitDepth - 2);
            const seaGray = Math.max(1, Math.min(seaMax, Math.round(seaPercent(m) * (2 ** result.input.bitDepth - 1) / 100)));
            const input = G.TerrainImport.validateInput({ ...result.input,
                seaGray, minElevation: m.minElevation, maxElevation: m.maxElevation, invert: m.invert,
                intervention: m.intervention, protectCoast: m.protectCoast, protectIslands: m.protectIslands, protectLakes: m.protectLakes, regions: m.regions });
            st.terrainInput = d.input = input;
            d.gray = result.gray;
            d.failed = false;
            d.message = '已处理：高度图已适配世界设置。';
        }
        finally {
            if (serial === d.serial) {
                d.pending = false;
                d.controller = null;
            }
        }
    }
    // Returning from a failed run restores the heightmap reference, not the temporary preview buffers.
    async function restorePreview(st: { terrainInput?: ImportedHeightGrid }, container: HTMLElement): Promise<void> {
        const d = state(st);
        if (!d.input || d.pending || d.gray) return;
        const serial = d.serial, input = d.input;
        d.container = container;
        message(st, '正在检查已保存的高度图…');
        const { gray } = await prepare(input);
        if (serial !== d.serial || input !== d.input) return;
        d.gray = gray;
        d.failed = false;
        message(st, '已恢复高度图和原有设定。');
    }
    function validateForGenerate(st: { terrainInput?: ImportedHeightGrid }, container: HTMLElement) {
        const d = state(st);
        if (!d.pending && !d.failed) {
            if (!d.input) return true;
            const land = landCount(d, d.input);
            if (land === null || !d.gray) {
                d.container = container;
                message(st, '正在加载高度图预览，请稍候再生成。');
                container.querySelector('[data-map-import]')?.scrollIntoView({ block: 'center' });
                return false;
            }
            if (land > 0 && land < d.gray.length)
                return true;
            d.container = container;
            message(st, land === 0 ? '当前海平面使地图全部成为水域，请调低海平面。' : '当前海平面使地图全部成为陆地，请调高海平面。');
            container.querySelector('[data-map-import]')?.scrollIntoView({ block: 'center' });
            return false;
        }
        d.container = container;
        message(st, d.pending ? '正在处理图片，完成后即可继续。' : d.message || '请重新上传有效图片，或改用程序生成。');
        container.querySelector('[data-map-import]')?.scrollIntoView({ block: 'center' });
        return false;
    }
    G.MapImport = { html, bind, processFile, prepare, ensureGrid, restorePreview, cancel, validateForGenerate };
})(window as typeof window & MapImportScope);
