// A diagnostic view of sampled heights. The oblique view reconstructs the
// survey DEM, not the tessellated GPU mesh or its shading normals.
const clamp = (v, top) => Math.min(top, Math.max(0, v));

export function transect(report, a, b) {
    const {
        spec: { width, rows },
        dx,
        dy,
        data
    } = report;
    const length = Math.hypot((a.x - b.x) * dx, (a.y - b.y) * dy);
    const steps = Math.max(1, Math.abs(b.x - a.x), Math.abs(b.y - a.y));
    const points = [];
    for (let j = 0; j <= steps; j++) {
        const x = clamp(Math.round(a.x + ((b.x - a.x) * j) / steps), width - 1);
        const y = clamp(Math.round(a.y + ((b.y - a.y) * j) / steps), rows - 1);
        const k = y * width + x;
        points.push({
            x,
            y,
            distance: (length * j) / steps,
            plane: data.plane[k],
            natural: data.natural[k],
            actual: data.actual[k]
        });
    }
    return points;
}

// Steepest descending neighbour. Boundary labels are local drainage outlets;
// continental catchments must still come from the global hydrology layer.
export function drainage({ spec: { width: w, rows: h }, dx, dy, data }) {
    const z = data.natural;
    const root = new Int32Array(z.length).fill(-1);
    const path = [];
    for (let i = 0; i < z.length; i++) {
        let k = i;
        while (root[k] < 0) {
            path.push(k);
            const x = k % w,
                y = Math.floor(k / w);
            let next = k,
                slope = 0;
            if (data.water[k] !== 255 && x > 0 && y > 0 && x < w - 1 && y < h - 1) {
                for (let j = -1; j <= 1; j++)
                    for (let p = -1; p <= 1; p++) {
                        if (!j && !p) continue;
                        const l = k + j * w + p;
                        const d = (z[k] - z[l]) / Math.hypot(p * dx, j * dy);
                        if (d > slope) {
                            slope = d;
                            next = l;
                        }
                    }
            }
            if (next === k) {
                root[k] = k;
                break;
            }
            k = next;
        }
        while (path.length) root[path.pop()] = root[k];
    }
    const mass = new Uint32Array(z.length);
    for (const r of root) mass[r]++;
    const lines = new Uint8Array(z.length);
    for (let y = 1; y < h - 1; y++)
        for (let x = 1; x < w - 1; x++) {
            const k = y * w + x;
            if (data.water[k] || mass[root[k]] < 12) continue;
            for (const l of [k + 1, k + w]) {
                if (
                    root[l] !== root[k] &&
                    mass[root[l]] >= 12 &&
                    Math.abs((root[l] % w) - (root[k] % w)) +
                        Math.abs(Math.floor(root[k] / w) - Math.floor(root[l] / w)) >=
                        5
                )
                    lines[k] = 1;
            }
        }
    return lines;
}

function relief(report, boundaries) {
    const {
        data,
        spec: { width: w, rows: h },
        dx,
        dy
    } = report;
    const { natural: z, water } = data;
    let min = Infinity,
        max = -Infinity;
    for (const v of z) {
        min = Math.min(min, v);
        max = Math.max(max, v);
    }
    const range = Math.max(1, max - min);
    return {
        min,
        range,
        color(k, layer, overlay) {
            const values = data[layer];
            if (layer === 'earth' || layer === 'delta' || layer === 'lod') {
                const v = values[k];
                const scale = Math.max(0.01, report.metrics[layer === 'delta' ? 'raw' : layer].max);
                const f = Math.sqrt(Math.abs(v) / scale);
                return v < 0 ? [33, 52 + 108 * f, 69 + 180 * f] : [33 + 222 * f, 52 + 92 * f, 69 - 14 * f];
            }
            if (overlay && water[k]) return water[k] === 255 ? [55, 117, 155] : [73, 200, 244];
            if (layer === 'plane' && (values[k] <= 0 || data.lake[k])) return [55, 117, 155];
            const x = k % w,
                a = x ? values[k - 1] : values[k],
                b = x < w - 1 ? values[k + 1] : values[k];
            const c = k >= w ? values[k - w] : values[k],
                d = k < values.length - w ? values[k + w] : values[k];
            const sx = (b - a) / (2 * dx),
                sy = (d - c) / (2 * dy);
            const shade = clamp(0.44 + (0.67 * (0.65 + 0.55 * sx + 0.55 * sy)) / Math.hypot(1, sx, sy), 1.13);
            const f = clamp((values[k] - min) / range, 1);
            if (overlay && boundaries[k]) return [255, 212, 125];
            return [(81 + 145 * f) * shade, (124 + 92 * f) * shade, (106 + 83 * f * f) * shade];
        }
    };
}

function drawSurvey(canvas, report, styles, layer, overlay, a, b) {
    const {
        spec: { width, rows },
        data
    } = report;
    const oblique = layer === 'oblique';
    const w = layer === 'lod' ? (width + 1) / 2 : width;
    const h = layer === 'lod' ? (rows + 1) / 2 : rows;
    const g = canvas.getContext('2d'),
        side = canvas.width;
    g.fillStyle = '#12232b';
    g.fillRect(0, 0, side, side);
    if (oblique) {
        const p = (x, y) => [
            side * (0.08 + (0.84 * x) / (w - 1)),
            side * (0.32 + (0.63 * y) / (h - 1) - (0.27 * (data.actual[y * w + x] - styles.min)) / styles.range)
        ];
        for (let y = 0; y < h - 1; y++)
            for (let x = 0; x < w - 1; x++) {
                const color = styles.color(y * w + x, 'actual', overlay);
                g.fillStyle = g.strokeStyle = 'rgb(' + color.join(',') + ')';
                g.beginPath();
                g.moveTo(...p(x, y));
                g.lineTo(...p(x + 1, y));
                g.lineTo(...p(x + 1, y + 1));
                g.lineTo(...p(x, y + 1));
                g.closePath();
                g.lineWidth = 1.2;
                g.stroke();
                g.fill();
            }
        return;
    }
    const image = g.createImageData(w, h);
    for (let k = 0; k < w * h; k++) image.data.set([...styles.color(k, layer, overlay), 255], k * 4);
    const buffer = document.createElement('canvas');
    buffer.width = w;
    buffer.height = h;
    buffer.getContext('2d').putImageData(image, 0, 0);
    g.imageSmoothingEnabled = false;
    g.drawImage(buffer, 0, 0, side, side);
    const point = (p) => [((p.x + 0.5) * side) / width, ((p.y + 0.5) * side) / rows];
    g.beginPath();
    g.moveTo(...point(a));
    g.lineTo(...point(b));
    g.strokeStyle = '#11242b';
    g.lineWidth = 4;
    g.stroke();
    g.strokeStyle = '#fff';
    g.lineWidth = 2;
    g.stroke();
    for (const [i, p] of [a, b].entries()) {
        const [x, y] = point(p);
        g.fillStyle = '#12232b';
        g.beginPath();
        g.arc(x, y, 13, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = '#fff';
        g.font = 'bold 16px sans-serif';
        g.fillText(i ? 'B' : 'A', x - 6, y + 6);
    }
}

function drawProfile(canvas, points) {
    const g = canvas.getContext('2d');
    const rows = points.flatMap((p) => [p.natural, p.actual, Math.max(0, p.plane), p.mesh ?? p.actual]);
    const low = Math.floor(Math.min(...rows)),
        high = Math.max(low + 1, Math.ceil(Math.max(...rows)));
    g.clearRect(0, 0, canvas.width, canvas.height);
    g.font = '19px system-ui';
    g.fillStyle = '#acc2ca';
    for (let i = 0; i <= 2; i++) {
        const y = 21 + 59 * i;
        g.fillText((high - (i * (high - low)) / 2).toFixed(1), 1, y + 6);
        g.fillRect(96, y, 885, 1);
    }
    for (const [name, col, stroke] of [
        ['plane', '#8cc7ff', 6],
        ['natural', '#90e4b1', 4],
        ['actual', '#f8cd80', 2],
        ['mesh', '#ff9fc7', 2]
    ]) {
        g.beginPath();
        let line = false;
        points.forEach((p, i) => {
            if (!Number.isFinite(p[name])) {
                line = false;
                return;
            }
            const level = name === 'plane' ? Math.max(0, p.plane) : p[name];
            const x = 96 + (885 * i) / (points.length - 1);
            const y = 21 + (118 * (high - level)) / (high - low);
            if (line) g.lineTo(x, y);
            else g.moveTo(x, y);
            line = true;
        });
        g.strokeStyle = col;
        g.lineWidth = stroke;
        g.stroke();
    }
    g.fillText('A    0 m', 96, 173);
    g.textAlign = 'right';
    g.fillText(points.at(-1).distance.toFixed(1) + ' m    B', 981, 173);
    g.textAlign = 'left';
}

export function installProfile(read, view, inspect) {
    const button = document.getElementById('globe-survey');
    if (!button) return () => {};
    button.hidden = false;
    const d = document.createElement('dialog');
    d.id = 'terrain-survey';
    d.setAttribute('aria-labelledby', 'survey-name');
    d.innerHTML = `<style>
#terrain-survey{box-sizing:border-box;width:min(1000px,94vw);max-height:94vh;padding:20px;border:1px solid #45616b;background:#12232b;color:#f3f7fa;border-radius:16px;font:14px/1.6 system-ui}
#terrain-survey::backdrop{background:#00131c99}
#terrain-survey header,#terrain-survey footer{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
#terrain-survey h2{font-size:20px;margin:0 auto 0 0}
#terrain-survey :is(select,button){background:#25414d;color:white;padding:6px 12px;border-radius:7px;border:1px solid #4b6c79;font:inherit;cursor:pointer}
#terrain-survey .pair{display:flex;justify-content:center;gap:14px}
#terrain-survey figure{margin:0;width:min(46%,43vh)}
#terrain-survey figcaption{height:36px;display:flex;align-items:center}
#terrain-survey figure select{height:36px}
#terrain-survey figure canvas{display:block;width:100%;height:auto;cursor:crosshair;margin-top:7px;border-radius:6px}
#terrain-survey [data-profile]{display:block;width:100%;height:auto}
#terrain-survey p{color:#c6d9e0;margin:9px 0}
#terrain-survey select{max-width:100%}
#terrain-survey [data-value]{color:#f8cd80;font-variant-numeric:tabular-nums}
</style>
<header><h2 id="survey-name">同址地形对照</h2><label>南北间距 <select data-step><option>4</option><option>16</option><option selected>32</option><option>128</option><option>512</option></select> 米</label>
<button data-close type="button">关闭</button></header>
<p role="status"></p>
<section hidden><div class="pair">
<figure><figcaption>平面导出 · 水面以上高程</figcaption><canvas width="516" height="516" aria-label="平面高程，点击选择剖面端点"></canvas></figure>
<figure><select aria-label="地形对照图" data-layer>
<option value="actual">三维俯视 · 实际高程</option><option value="oblique">三维斜视 · 高差归一化</option>
<option value="natural">自然高程 · 岸线校正后</option><option value="delta">同级误差 · 球面减平面</option>
<option value="earth">挖填量 · 实际减自然</option><option value="lod">跨级差 · 粗网格减细网格</option>
</select><canvas width="516" height="516" aria-label="三维地形与差值"></canvas></figure>
</div>
<p data-info></p><footer><label><input type="checkbox" data-water> 水系与局部分水线</label><button data-reset type="button">重置剖面</button><button data-save type="button">导出采样 JSON</button></footer>
<p data-value></p><canvas data-profile width="1000" height="184"></canvas>
<footer><span style="color:#8cc7ff">平面</span><span style="color:#90e4b1">自然</span><span style="color:#f8cd80">整地后</span><span style="color:#ff9fc7">场景网格</span>　剖面单位为米，海底按海面显示</footer>
<p data-mesh></p>
<p>俯视与斜视由同址高程重建。图上方为北，水系为蓝色，金色为样区内坡向推算的局部分水线。差值图蓝色为负，橙色为正。</p></section>`;
    document.body.appendChild(d);
    const find = (s) => d.querySelector(s);
    const [flat, globe] = d.querySelectorAll('figure canvas');
    const layer = find('[data-layer]'),
        step = find('[data-step]'),
        overlay = find('[data-water]');
    let report,
        section,
        scene,
        styles,
        origin,
        a,
        b,
        first = true,
        controller;
    function profile() {
        const points = transect(report, a, b);
        section = points;
        scene = inspect?.(report.spec, points);
        find('[data-mesh]').textContent = scene
            ? '场景网格命中 ' +
              scene.hits +
              '/' +
              scene.samples +
              ' 点' +
              (scene.hits ? '　·　网格与当前地形场最大差 ' + scene.meshToFieldMax.toFixed(2) + ' 米' : '') +
              (scene.hits ? '　·　命中区地形场与采样最大差 ' + scene.fieldToSurveyMax.toFixed(2) + ' 米' : '') +
              (scene.spacing ? '　·　中心间距 ' + scene.spacing.toFixed(2) + ' 米' : '　·　全球网格') +
              (scene.transitioning ? '　·　过渡中' : '')
            : '切至三维场景可读取当前地形网格剖面。';
        drawProfile(find('[data-profile]'), points);
        const max = Math.max(...points.map((p) => Math.abs(p.actual - p.natural)));
        find('[data-value]').textContent =
            '点击俯视图设定 ' +
            (first ? 'A' : 'B') +
            ' 点　·　端点海拔 ' +
            points[0].actual.toFixed(2) +
            ' → ' +
            points.at(-1).actual.toFixed(2) +
            ' 米　·　沿线最大挖填 ' +
            max.toFixed(3) +
            ' 米';
    }
    function paint() {
        if (!report) return;
        drawSurvey(flat, report, styles, 'plane', overlay.checked, a, b);
        drawSurvey(globe, report, styles, layer.value, overlay.checked, a, b);
        const m = report.metrics;
        const range = { delta: m.raw, earth: m.earth, lod: m.lod }[layer.value];
        find('[data-info]').textContent =
            '同级最大误差 ' +
            m.raw.max.toFixed(4) +
            ' 米　·　水陆不符 ' +
            m.waterMismatch +
            ' 点　·　跨级 P95 ' +
            m.lod.p95.toFixed(2) +
            ' 米　·　最大挖填 ' +
            m.earth.max.toFixed(3) +
            ' 米' +
            (m.ridges.missing ? '　·　缺失脊点 ' + m.ridges.missing : '') +
            (m.ridges.cells ? '　·　局部脊点最大偏移 ' + m.ridges.cells.max + ' 格' : '') +
            (range ? '　·　色标 ±' + Math.max(0.01, range.max).toFixed(3) + ' 米' : '');
        profile();
    }
    function reset() {
        if (!report) return;
        const w = report.spec.width;
        a = { x: 6, y: (w - 1) / 2 };
        b = { x: w - 7, y: a.y };
        first = true;
        paint();
    }
    for (const canvas of [flat, globe])
        canvas.onclick = (e) => {
            if (!report || (canvas === globe && layer.value === 'oblique')) return;
            const r = canvas.getBoundingClientRect(),
                w = report.spec.width;
            const p = {
                x: clamp(Math.floor(((e.clientX - r.left) * w) / r.width), w - 1),
                y: clamp(Math.floor(((e.clientY - r.top) * w) / r.height), w - 1)
            };
            if (first) a = p;
            else b = p;
            first = !first;
            paint();
        };
    async function refresh() {
        controller?.abort();
        controller = new AbortController();
        const { signal } = controller;
        const status = find('[role=status]');
        find('section').hidden = true;
        report = styles = section = scene = null;
        status.textContent = '正在读取同一位置的平面与三维高程，等待地形和视角稳定…';
        try {
            if (!origin) throw Error('请先回到星球视图');
            let result;
            for (let retry = 0; ; retry++) {
                try {
                    result = await read(origin.lon, origin.lat, Number(step.value), signal);
                    break;
                } catch (error) {
                    if (error.name !== 'InvalidStateError' || retry >= 2 || signal.aborted) throw error;
                }
            }
            if (signal.aborted) return;
            report = result;
            const { lon, lat, dx, dy, metrics: m } = report;
            styles = relief(report, drainage(report));
            status.textContent = [
                lat.toFixed(5) + '° 纬度',
                lon.toFixed(5) + '° 经度',
                '东西 × 南北间距 ' + dx.toFixed(1) + ' × ' + dy.toFixed(1) + ' 米',
                m.raw.count + ' 点',
                m.sameLevel ? '同级原始采样一致' : '发现同级差异'
            ].join('　·　');
            find('section').hidden = false;
            reset();
        } catch (e) {
            if (!signal.aborted)
                status.textContent = e.name === 'AbortError' ? '采样已取消，关闭后可重新定位' : e.message;
        }
    }
    layer.onchange = overlay.onchange = paint;
    step.onchange = refresh;
    find('[data-reset]').onclick = reset;
    find('[data-close]').onclick = () => d.close();
    find('[data-save]').onclick = () => {
        if (!report) return;
        const body = JSON.stringify({ ...report, section, scene }, (_, v) =>
            ArrayBuffer.isView(v) ? Array.from(v) : v
        );
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([body], { type: 'application/json' }));
        link.download = 'terrain-' + step.value + 'm-' + report.lat.toFixed(5) + '-' + report.lon.toFixed(5) + '.json';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    };
    d.onclose = () => {
        controller?.abort();
        report = styles = section = scene = null;
    };
    d.addEventListener('keydown', (event) => event.stopPropagation());
    button.onclick = () => {
        origin = view();
        layer.value = 'actual';
        d.showModal();
        refresh();
    };
    return () => {
        controller?.abort();
        button.onclick = null;
        button.hidden = true;
        d.remove();
    };
}
