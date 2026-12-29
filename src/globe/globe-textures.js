import { cubeDirection } from './globe-cube.js';

const SIZE = 256;
const SPAN = SIZE - 3;
const BYTES = SIZE * SIZE * 4;

// 1 和 254 号像素的中心在块边界上。两侧各多采一个像素，供双线性过滤使用。
// DataTexture 按 v 递增顺序上传。Worker 和主线程降级路径必须逐字节相同。
export function paintRows(field, radiusKm, tile, pixels, first = 0, end = SIZE) {
    const { face, x, y, z } = tile;
    const step = 1 / 2 ** z;
    const footprintMeters = (2 * radiusKm * 1000 * step) / SPAN;
    let i = first * SIZE * 4;
    for (let row = first; row < end; row++) {
        const v = (y + (row - 1) / SPAN) * step;
        for (let col = 0; col < SIZE; col++) {
            const u = (x + (col - 1) / SPAN) * step;
            const [nx, ny, nz] = cubeDirection(face, u, v);
            field.paint(nx, ny, nz, pixels, i, footprintMeters);
            i += 4;
        }
    }
}

export function createTextureQueue(terrain, field, useWorker = true) {
    let worker = null;
    let fallback = !useWorker;
    let disposed = false;
    let timer = null;
    let serial = 0;
    const pending = new Map();

    // 主线程兜底按到达顺序逐块处理，避免多个并发请求各自在同一帧占用时间。
    function nextRows() {
        timer = null;
        if (disposed || !pending.size) return;
        const [id, job] = pending.entries().next().value;
        try {
            job.pixels ??= new Uint8Array(BYTES);
            const start = performance.now();
            do {
                const end = Math.min(SIZE, job.row + 4);
                paintRows(field, terrain.radiusKm, job.tile, job.pixels, job.row, end);
                job.row = end;
            } while (job.row < SIZE && performance.now() - start < 3);
            if (job.row === SIZE) {
                pending.delete(id);
                job.resolve(job.pixels);
            }
        } catch {
            pending.delete(id);
            job.resolve(null);
        }
        if (pending.size) timer = setTimeout(nextRows, 0);
    }

    function switchToMain() {
        worker?.terminate();
        worker = null;
        fallback = true;
        if (!disposed && timer === null) timer = setTimeout(nextRows, 0);
    }

    function start() {
        const bundle = new URL(import.meta.url);
        const url = new URL('./globe-worker.js', bundle);
        url.search = bundle.search;
        worker = new Worker(url, { type: 'module' });
        worker.onerror = (event) => {
            event.preventDefault?.();
            switchToMain();
        };
        worker.onmessageerror = switchToMain;
        worker.onmessage = ({ data }) => {
            if (disposed || fallback) return;
            const job = pending.get(data?.id);
            if (!job || !(data.pixels instanceof Uint8Array) || data.pixels.length !== BYTES) {
                switchToMain();
                return;
            }
            pending.delete(data.id);
            job.resolve(data.pixels);
        };
        // 克隆一次。主线程仍持有高程场供网格、拾取、降级绘制使用。
        // The live habitat field stays on the main thread. It never changes cached base colour.
        const { width, height, seed, radiusKm, elevation, colors } = terrain;
        worker.postMessage({ terrain: { width, height, seed, radiusKm, elevation, colors } });
    }

    function render({ face, x, y, z }) {
        if (disposed) return Promise.resolve(null);
        return new Promise((resolve) => {
            const id = ++serial;
            const tile = { face, x, y, z };
            pending.set(id, { tile, resolve, row: 0 });
            if (fallback) {
                if (timer === null) timer = setTimeout(nextRows, 0);
                return;
            }
            try {
                if (!worker) start();
                worker.postMessage({ id, tile });
            } catch {
                switchToMain();
            }
        });
    }

    function dispose() {
        disposed = true;
        worker?.terminate();
        worker = null;
        if (timer !== null) clearTimeout(timer);
        for (const job of pending.values()) job.resolve(null);
        pending.clear();
    }

    return { render, dispose };
}
