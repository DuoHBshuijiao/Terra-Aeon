interface Window {
    showSaveFilePicker?: (options?: Record<string, unknown>) => Promise<{
        name: string;
        queryPermission?: (opts: { mode: string }) => Promise<string>;
        requestPermission?: (opts: { mode: string }) => Promise<string>;
        createWritable(): Promise<{ write(data: Blob): Promise<void>; close(): Promise<void>; abort?(): Promise<void> }>;
    }>;
    showOpenFilePicker?: (options?: Record<string, unknown>) => Promise<Array<{ name: string; getFile(): Promise<File> }>>;
}
    type MeasureHit = { kind: 'point' | 'control' | 'insert' | 'trace'; index: number; point: MeasurePoint; fraction?: number };
    type MeasureDrag = { hit: MeasureHit; before: MeasureState; changed: boolean; sx: number; sy: number };
    let measureDrag: MeasureDrag | null = null;
    let measureHover: MeasureHit | null = null;
    function cancelMeasureGesture() {
        if (measureDrag) Object.assign(measure, measureDrag.before);
        measureDrag = measureHover = null;
    }
    function measureHit(e: PointerEvent): MeasureHit | null {
        const [x, y]: MeasurePoint = map.toGrid(e.offsetX, e.offsetY), scale = map.view.s;
        const distance = (p: MeasurePoint) => Math.hypot(nearMeasure(p[0], x) - x, p[1] - y) * scale;
        const { points, mode } = measure;
        const i = points.findIndex(p => distance(p) <= 10);
        if (i >= 0) return { kind: 'point', index: i, point: points[i] };
        measureTotal();
        if (mode === 'curve') {
            const k = measureLegs.findIndex(leg => distance(leg.control) <= 9);
            if (k >= 0) return { kind: 'control', index: k, point: measureLegs[k].control };
        }
        if (mode === 'trace') return null;
        let nearest: MeasureHit | null = null, limit = 7;
        for (const [k, leg] of measureLegs.entries()) {
            const path = leg.path;
            for (let j = 1; j < path.length; j++) {
                const a = path[j - 1], b = path[j], dx = nearMeasure(b[0], a[0]) - a[0], dy = b[1] - a[1];
                const t = Math.max(0, Math.min(1, ((nearMeasure(x, a[0]) - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1)));
                const p: MeasurePoint = [wrapMeasure(a[0] + dx * t), a[1] + dy * t];
                const d = distance(p);
                if (d < limit) {
                    limit = d;
                    nearest = { kind: 'insert', index: k + 1, point: p, fraction: (j - 1 + t) / (path.length - 1) };
                }
            }
        }
        return nearest;
    }
    function gesturePoint(e: PointerEvent): MeasurePoint {
        const [x, y] = map.toGrid(e.offsetX, e.offsetY);
        return [wrapMeasure(x), Math.max(0, Math.min(y, appMain.data.H))];
    }
    // 复用地图的指针捕获。只有节点、曲线控制点、插入点或显式描线模式拦截拖动。
    const previousDown = appMain.onCanvasPointerDown, previousMove = appMain.onCanvasPointerMove;
    const previousUp = appMain.onCanvasPointerUp, previousCursor = appMain.getCanvasCursor;
    appMain.getCanvasCursor = (e: PointerEvent, mv: unknown) => {
        if (appMain.tool !== 'measure' || !appMain.data) return previousCursor?.(e, mv);
        const hit = measureHit(e);
        if (hit?.kind === 'insert' || hit?.kind !== measureHover?.kind || hit?.index !== measureHover?.index)
            map.draw();
        measureHover = hit;
        return hit?.kind === 'insert' ? 'copy' : hit ? 'grab' : 'crosshair';
    };
    appMain.onCanvasPointerDown = (e: PointerEvent, mv: unknown) => {
        if (appMain.tool !== 'measure' || !appMain.data) return previousDown?.(e, mv);
        let hit = measureHit(e);
        if (!hit && measure.mode === 'trace' && !e.shiftKey)
            hit = { kind: 'trace', index: measure.points.length, point: gesturePoint(e) };
        if (!hit) return false;
        const added = hit.kind === 'insert' || hit.kind === 'trace';
        measureDrag = { hit, before: measureSnapshot(), changed: added, sx: e.offsetX, sy: e.offsetY };
        measureHover = null;
        if (added) insertMeasurement(hit.index, hit.point, hit.fraction);
        else measure.selected = hit.index;
        updateToolCard();
        map.draw();
        return true;
    };
    appMain.onCanvasPointerMove = (e: PointerEvent, mv: unknown) => {
        if (!measureDrag) return previousMove?.(e, mv);
        const drag = measureDrag, { hit } = drag;
        const moved = Math.hypot(e.offsetX - drag.sx, e.offsetY - drag.sy);
        if (hit.kind === 'trace' ? moved < 8 : !drag.changed && moved < 2) return;
        const p = gesturePoint(e);
        if (hit.kind === 'trace') {
            insertMeasurement(measure.points.length, p);
            drag.sx = e.offsetX;
            drag.sy = e.offsetY;
        } else if (hit.kind === 'control') measure.bends[hit.index] = p;
        else measure.points[hit.index] = p;
        drag.changed = true;
        const total = document.querySelector('#toolCard .measure-readout .big');
        if (total) total.textContent = formatMeasure(measureTotal());
        map.draw();
    };
    appMain.onCanvasPointerUp = (e: PointerEvent, mv: unknown) => {
        if (!measureDrag) return previousUp?.(e, mv);
        if (e.type === 'pointercancel') cancelMeasureGesture();
        else {
            if (measureDrag.hit.kind === 'trace' && Math.hypot(e.offsetX - measureDrag.sx, e.offsetY - measureDrag.sy) >= 2)
                insertMeasurement(measure.points.length, gesturePoint(e));
            if (measureDrag.changed) rememberMeasure(measureDrag.before);
            measureDrag = null;
        }
        updateToolCard();
        map.draw();
    };
    mainDollar('map').addEventListener('pointerleave', () => {
        if (measureHover) { measureHover = null; map.draw(); }
    });
    function confirmClearBothMain(): void {
        const world = appMain.data;
        const dialog = reviewDialog('同时清除测量与路线？', [
            `将移除 ${measure.points.length} 个测量点和 ${tools.route.filter(Boolean).length} 个路线点，不影响图钉和嵌字。`,
            '可从任一工具撤销本次全清。'
        ]);
        const buttons = document.createElement('div');
        const keep = reviewButton('取消'), clear = reviewButton('全部清除', true);
        keep.onclick = () => dialog.close();
        clear.onclick = () => {
            dialog.close();
            if (world !== appMain.data || !measure.points.length || !hasRoute()) return;
            rememberMeasure();
            rememberRoute();
            clearedTogether = true;
            resetMeasurement();
            tools.route = [null, null];
            tools.pick = -1;
            invalidateRoute();
            updateToolCard();
            map.draw();
        };
        buttons.append(keep, clear);
        dialog.append(buttons);
        dialog.showModal();
    }
    function measureAction(action: string) {
        const { points, selected } = measure;
        if (action === 'undo') {
            const previous = measureUndo.pop();
            if (previous) Object.assign(measure, previous);
        } else if (action === 'plan') {
            const snap = document.querySelector<HTMLInputElement>('#toolCard [data-snap]')?.checked || false;
            setTool('route');
            if (appMain.tool !== 'route') return;
            rememberRoute();
            tools.route = points.map(p => routePoint(p, snap));
            tools.pick = -1;
            invalidateRoute();
            runRoute();
            return;
        } else if (action === 'clear') {
            rememberMeasure();
            resetMeasurement();
        } else if (action === 'reverse') {
            rememberMeasure();
            points.reverse();
            measure.bends.reverse();
            measure.selected = points.length - 1 - selected;
        } else if (action === 'delete') {
            rememberMeasure();
            removeMeasurement(selected);
        } else if (action === 'insert') {
            rememberMeasure();
            const k = Math.min(selected, points.length - 2);
            const { path } = measureLegs[k], mid = (path.length - 1) / 2;
            const p = path[Math.floor(mid)], q = path[Math.ceil(mid)];
            insertMeasurement(k + 1, [wrapMeasure((p[0] + nearMeasure(q[0], p[0])) / 2), (p[1] + q[1]) / 2]);
        } else if (action === 'coordinates') {
            const lon: HTMLInputElement = mainDollar('pointLon'), lat: HTMLInputElement = mainDollar('pointLat');
            if (!lon.reportValidity() || !lat.reportValidity()) return;
            rememberMeasure();
            points[selected] = [wrapMeasure((lon.valueAsNumber + 180) / 360 * appMain.data.W), (90 - lat.valueAsNumber) / 180 * appMain.data.H];
        } else if (action === 'city') {
            const name = mainDollar('pointCity').value.trim();
            const city = appMain.data.cities[resolveToolCity(name)];
            if (!city) return;
            rememberMeasure();
            points[selected] = [city.x, city.y];
        }
        measureHover = null;
        updateToolCard();
        map.draw();
    }
    mainDollar('toolCard').addEventListener('click', (e: any) => {
        if (G.Inscribe && G.Inscribe.handleCardClick(e))
            return;
        const shape = e.target.closest('[data-shape]')?.dataset.shape;
        if (shape && shape !== measure.mode) {
            if (measure.points.length) rememberMeasure();
            measure.mode = shape;
            measureHover = null;
            updateToolCard();
            map.draw();
            return;
        }
        const join = e.target.closest('[data-join]')?.dataset.join;
        if (join !== undefined) {
            const node = tools.routeRes.access[+join];
            rememberRoute();
            tools.route[+join] = { x: node.x, y: node.y, n: '节点 #' + node.node, offset: node.km };
            tools.pick = -1;
            runRoute();
            return;
        }
        const section = e.target.closest('[data-route-section]');
        if (section) {
            selectSection(Number(section.dataset.routeSection));
            return;
        }
        const md = e.target.closest('[data-mode]');
        if (md) {
            tools.mode = md.dataset.mode;
            if (tools.route.every(Boolean))
                runRoute();
            else
                updateToolCard();
            return;
        }
        const pk = e.target.closest('[data-pick]');
        if (pk) {
            tools.pick = tools.pick === +pk.dataset.pick ? -1 : +pk.dataset.pick;
            updateToolCard();
            return;
        }
        const uv = e.target.closest('[data-unvia]');
        if (uv) {
            rememberRoute();
            const slot = +uv.dataset.unvia;
            tools.route.splice(slot, 1);
            if (tools.pick === slot) tools.pick = -1;
            else if (tools.pick > slot) tools.pick--;
            invalidateRoute();
            updateToolCard();
            map.draw();
            if (tools.route.every(Boolean))
                runRoute();
            return;
        }
        const t = e.target.closest('[data-tc]');
        if (t) {
            if (t.dataset.tc === 'finish') {
                pauseMapInput();
                return;
            }
            if (t.dataset.tc === 'clear-both') return confirmClearBothMain();
            if (t.dataset.tc === 'undo' && clearedTogether) {
                clearedTogether = false;
                Object.assign(measure, measureUndo.pop());
                tools.route = routeUndo.pop() || [null, null];
                tools.pick = -1;
                invalidateRoute();
                if (tools.route.every(Boolean)) void runRoute();
                else { updateToolCard(); map.draw(); }
                return;
            }
            if (t.dataset.tc === 'copy') return copyToolReport();
            if (t.dataset.tc === 'export') return G.ExportStudio.open('viewport', appMain.tool);
            if (t.dataset.tc === 'retry') return runRoute();
            if (t.dataset.tc === 'cancel') return cancelRouteRequest();
            if (appMain.tool === 'measure') return measureAction(t.dataset.tc);
            if (t.dataset.tc === 'check') {
                routing.access = 'road';
                runRoute();
                return;
            }
            if (t.dataset.tc === 'undo') {
                const previous = routeUndo.pop();
                if (previous) tools.route = previous;
                tools.pick = -1;
                invalidateRoute();
                if (tools.route.every(Boolean)) runRoute();
            }
            if (t.dataset.tc === 'clear' && appMain.tool === 'route') {
                rememberRoute();
                tools.route = [null, null];
                invalidateRoute();
                tools.pick = -1;
            }
            if (t.dataset.tc === 'via') {
                rememberRoute();
                tools.route.splice(tools.route.length - 1, 0, null);
                tools.pick = tools.route.length - 2;
                invalidateRoute();
            }
            if (t.dataset.tc === 'swap' || t.dataset.tc === 'ends') {
                rememberRoute();
                const last = tools.route.length - 1;
                if (t.dataset.tc === 'swap') tools.route.reverse();
                else [tools.route[0], tools.route[last]] = [tools.route[last], tools.route[0]];
                if (tools.pick >= 0 && (t.dataset.tc === 'swap' || tools.pick === 0 || tools.pick === last))
                    tools.pick = last - tools.pick;
                invalidateRoute();
                if (tools.route.every(Boolean)) {
                    runRoute();
                    return;
                }
            }
            updateToolCard();
            map.draw();
        }
        const del = e.target.closest('[data-del]');
        if (del) {
            tools.markers.splice(+del.dataset.del, 1);
            saveMarkers();
            updateToolCard();
            map.draw();
        }
        const go = e.target.closest('[data-go]');
        if (go) {
            const m = tools.markers[+go.dataset.go];
            map.flyTo(m.x, m.y, 6);
        }
    });
    mainDollar('toolCard').addEventListener('change', (e: any) => {
        if (e.target.matches('[data-node-select]')) {
            measure.selected = Number(e.target.value);
            updateToolCard();
            map.draw();
            return;
        }
        if (e.target.matches('[data-route-snap]')) {
            routing.snapCity = e.target.checked;
            return;
        }
        const policy: string | undefined = e.target.dataset.policy;
        if (policy === 'access' || policy === 'objective') {
            routing[policy] = e.target.value;
            if (tools.route.every(Boolean)) runRoute();
            else updateToolCard();
            return;
        }
        const i = e.target.dataset.slot;
        if (i === undefined)
            return;
        const v = e.target.value.trim(), d = appMain.data;
        const ci = resolveToolCity(v);
        if (ci < 0) {
            e.target.value = tools.route[+i]?.n || '';
            return;
        }
        rememberRoute();
        tools.pick = -1;
        const c = d.cities[ci];
        tools.route[+i] = { x: c.x, y: c.y, n: c.name, city: ci };
        invalidateRoute();
        updateToolCard();
        map.draw();
        if (tools.route.every(Boolean))
            runRoute();
    });
    mainDollar('toolCard').addEventListener('input', (e: any) => {
        if (G.Inscribe && G.Inscribe.handleCardInput(e))
            return;
        const i = e.target.dataset.mk; if (i !== undefined) {
        tools.markers[+i].n = e.target.value;
        saveMarkers();
        map.draw();
    } });
    mainDollar('toolCard').addEventListener('change', (e: any) => {
        if (G.Inscribe && e.target.dataset.insProp && G.Inscribe.handleCardInput(e))
            return;
    });
    function saveMarkers() { saveWorld(); }
    function loadMarkers() { tools.markers = recordOf(G.Config.encode(appMain.state))?.markers || []; }
    let hideCapturedPaths = false;
    appMain.toolPaths = () => {
        const route: Float32Array | null = !G.Timeline?.on && tools.routeRes?.pts || null;
        const showMeasure = appMain.tool === 'measure' || (!appMain.tool && !G.Timeline?.on && !hasRoute());
        measureTotal();
        return {
            measure: measureLegs.length ? measureLegs.flatMap(leg => leg.path.flat()) : null,
            route,
            showMeasure,
            showRoute: !G.Timeline?.on && appMain.tool !== 'measure',
            visible: showMeasure && measure.points.length > 0 || !G.Timeline?.on && appMain.tool !== 'measure' && hasRoute()
        };
    };
    // 截屏前单独绘制不带节点和编辑手柄的底图，随后按本次导出选项合成路径。
    appMain.captureBaseMap = () => {
        hideCapturedPaths = true;
        try {
            map.draw();
            map.render();
            const frame = document.createElement('canvas');
            frame.width = map.cv.width;
            frame.height = map.cv.height;
            const ctx = frame.getContext('2d');
            if (!ctx) throw Error('无法创建截屏画布');
            ctx.drawImage(map.cv, 0, 0);
            return frame;
        } finally {
            hideCapturedPaths = false;
            map.draw();
        }
    };
    appMain.drawTools = (c: any, mv: any, ks: number[]) => {
        if (appMain.hideMapNotes) return;
        const d = appMain.data, W = d.W;
        const line = (pts: number[][], color: string, width: number, dash?: number[]) => {
            if (pts.length < 2)
                return;
            const path = new Path2D() as Path2D & { west: number; east: number };
            G.MapView.traceLine(path, pts.flat(), W);
            c.save();
            for (const k of mv.lineCopies(path.west, path.east)) {
                const v = mv.view, scale = v.s * mv.dpr;
                c.setTransform(scale, 0, 0, scale, (v.x + k * W * v.s) * mv.dpr, v.y * mv.dpr);
                c.setLineDash(dash ? dash.map((n: number) => n / v.s) : []);
                c.lineWidth = (width + 3) / v.s;
                c.strokeStyle = 'rgba(255,255,255,.85)';
                c.stroke(path);
                c.lineWidth = width / v.s;
                c.strokeStyle = color;
                c.stroke(path);
            }
            c.restore();
        };
        const badges: MeasurePoint[] = [];
        const dot = (x: number, y: number, color: string, label: string, selected = false, road = false) => {
            for (const k of ks) {
                const [sx, sy] = mv.toScreen(wrapMeasure(x) + k * W, y);
                if (sx < 0 || sy < 0 || sx > mv.vw || sy > mv.vh) continue;
                // 名字交给底图。徽标始终完整显示，挤在一起的点折叠成一个。
                const r = label ? Math.max(selected ? 12 : 10, 3 + label.length * 3.6) : 5;
                if (badges.some(([x0, y0]) => Math.hypot(sx - x0, sy - y0) < r + 8)) continue;
                const free = (cx: number, cy: number) => cx >= r + 2 && cy >= r + 2 && cx <= mv.vw - r - 2 && cy <= mv.vh - r - 2 &&
                    !(road && mv.hits?.some(({ box }: { box: number[] }) =>
                        cx + r > box[0] && cx - r < box[2] && cy + r > box[1] && cy - r < box[3]));
                let bx = sx, by = sy;
                if (road && !free(sx, sy)) {
                    search: for (const radius of [22, 34, 48]) for (let i = 0; i < 8; i++) {
                        const dx = Math.round(Math.sin(i * Math.PI / 4) * radius);
                        const dy = -Math.round(Math.cos(i * Math.PI / 4) * radius);
                        if (!free(sx + dx, sy + dy) || badges.some(([x0, y0]) => Math.hypot(sx + dx - x0, sy + dy - y0) < 22))
                            continue;
                        bx += dx; by += dy;
                        c.beginPath();
                        c.moveTo(sx, sy);
                        c.lineTo(bx, by);
                        c.strokeStyle = color;
                        c.lineWidth = 2;
                        c.stroke();
                        break search;
                    }
                }
                const fits = free(bx, by);
                badges.push([bx, by]);
                c.beginPath();
                c.arc(bx, by, fits ? r : 4, 0, Math.PI * 2);
                c.fillStyle = color;
                c.fill();
                c.lineWidth = selected ? 3 : 2;
                c.strokeStyle = '#fff';
                c.stroke();
                if (label && fits) {
                    c.font = '600 12px sans-serif';
                    c.textAlign = 'center';
                    c.textBaseline = 'middle';
                    c.fillStyle = '#fff';
                    c.fillText(label, bx, by + .5);
                }
            }
        };
        if (surfacePin && surfacePin.world === d && mv === map && surfaceAvailable()) {
            const {point, section} = surfacePin;
            if (section && ['terrain', 'plates'].includes(appMain.topic())) {
                line(section, '#15599e', 2);
                dot(...section[0], '#15599e', 'A');
                dot(...section[1], '#15599e', 'B');
            } else dot(...point, '#15599e', '＋');
        }
        const routeOn = !hideCapturedPaths && !G.Timeline?.on && appMain.tool !== 'measure';
        if (routeOn && tools.routeRes && tools.routeRes.pts) {
            const a = tools.routeRes.pts, pts = [];
            for (let i = 0; i < a.length; i += 2)
                pts.push([a[i], a[i + 1]]);
            line(pts, '#1a73e8', 3.5);
            const part = appMain.tool === 'route' && tools.routeRes.segments?.[tools.segment];
            if (part) line(pts.slice(part.start, part.end + 1), '#a62962', 6);
        }
        if (routeOn)
            tools.route.forEach((p: RoutePoint | null, i: number) => {
                if (!p) return;
                const last = i === tools.route.length - 1;
                dot(p.x, p.y, i === 0 ? '#18643c' : last ? '#9b3743' : '#795621', i === 0 ? '起' : last ? '终' : String(i), false, true);
            });
        if (!hideCapturedPaths && measure.points.length && (appMain.tool === 'measure' || (!appMain.tool && !G.Timeline?.on && !hasRoute()))) {
            measureTotal();
            line(measureLegs.flatMap(leg => leg.path), '#c35208', 2.2, [7, 5]);
            const editing = appMain.tool === 'measure' && !mv.exportFitScale;
            if (editing && measure.mode === 'curve') {
                for (const leg of measureLegs) line([leg.a, leg.control, leg.b], '#256484', 1.25, [3, 3]);
                for (const leg of measureLegs) dot(...leg.control, '#256484', '◆');
            }
            if (editing && measureHover?.kind === 'insert') dot(...measureHover.point, '#18643c', '+');
            const selected = editing ? (measureHover?.kind === 'point' ? measureHover.index : measure.selected) : -1;
            if (selected >= 0 && measure.points[selected])
                dot(...measure.points[selected], '#8b3613', String(selected + 1), true);
            measure.points.forEach(([x, y], i) => {
                if (i !== selected) dot(x, y, '#a6440b', editing ? String(i + 1) : '');
            });
        }
        if (G.Inscribe)
            G.Inscribe.drawOverlay(c, mv, ks);
        if (!G.Evidence)
            for (const mk of tools.markers)
                for (const k of ks) { // 有标签系统时，标记由它画成图钉
                    const [sx, sy] = mv.toScreen(mk.x + k * W, mk.y);
                    c.beginPath();
                    c.moveTo(sx, sy);
                    c.bezierCurveTo(sx - 9, sy - 12, sx - 9, sy - 24, sx, sy - 24);
                    c.bezierCurveTo(sx + 9, sy - 24, sx + 9, sy - 12, sx, sy);
                    c.fillStyle = '#d93025';
                    c.fill();
                    c.beginPath();
                    c.arc(sx, sy - 17, 3.2, 0, 7);
                    c.fillStyle = '#fff';
                    c.fill();
                    c.font = '600 12px sans-serif';
                    c.textAlign = 'center';
                    c.textBaseline = 'bottom';
                    c.lineWidth = 3;
                    c.strokeStyle = '#fff';
                    c.strokeText(mk.n, sx, sy - 27);
                    c.fillStyle = '#1f2933';
                    c.fillText(mk.n, sx, sy - 27);
                }
        if (appMain.highlight) {
            const t = (performance.now() - appMain.highlight.t) / 1000;
            if (t < 2.6)
                for (const k of ks) {
                    const [sx, sy] = mv.toScreen(appMain.highlight.x + k * W, appMain.highlight.y);
                    c.beginPath();
                    c.arc(sx, sy, 8 + (t % 0.9) * 26, 0, 7);
                    c.strokeStyle = `rgba(26,115,232,${1 - (t % 0.9) / 0.9})`;
                    c.lineWidth = 2.5;
                    c.stroke();
                }
        }
    };
    document.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.isComposing || e.defaultPrevented) return;
        if (e.key === 'Escape' && measureDrag) {
            e.preventDefault();
            cancelMeasureGesture();
            updateToolCard();
            map.draw();
            return;
        }
        if (e.key === 'Escape') pauseMapInput();
        if (appMain.tool === 'measure' && !measureDrag && e.ctrlKey && e.key.toLowerCase() === 'z' &&
            !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
            e.preventDefault();
            measureAction('undo');
        }
    });
    // ---------- 悬浮信息 ----------
    // 悬浮信息显示哪些内容：默认跟随当前专题图，只显示该专题相关的几项；可在「悬浮信息」面板里按专题自定义（本机记住）
    const TIP_FIELDS = [
        ['coord', '经纬度', '位置'], ['landform', '地貌', '地理'], ['elev', '海拔 / 水深', '地理'], ['basin', '流域终点', '地理'], ['flow', '全年估计流量', '地理'], ['frost', '冻土潜势', '地理'], ['plate', '板块构造', '地理'],
        ['koppen', '气候类型', '气候'], ['climateLimits', '气候分类依据', '气候'], ['localRunoff', '本地产流', '水文'], ['tann', '年均气温', '气候'], ['pann', '年降水', '气候'], ['sst', '海表气温', '气候'], ['seaice', '海冰', '气候'],
        ['season', '季节气温与降水', '季节'], ['wind', '气压与风', '季节'], ['monsoon', '季风分量（相对年均风）', '季节'], ['current', '洋流热量与流向', '季节'],
        ['biome', '生物群系', '生态'], ['veg', '植被覆盖', '生态'], ['soil', '土壤', '生态'], ['soilfert', '土壤肥力', '生态'], ['soilprofile', '土壤成分', '生态'], ['soilph', '酸碱度', '生态'], ['soildepth', '土层厚度', '生态'], ['stress', '季节水热胁迫', '生态'], ['agri', '农业潜力', '生态'], ['hab', '宜居度', '生态'],
        ['pop', '人口密度', '人口'], ['food', '粮食供需', '人口'], ['speciesMix', '种族构成', '人口'], ['fortGuard', '要塞驻守', '人口'],
        ['culture', '文明', '文化'], ['cultureMix', '文化构成', '文化'], ['language', '语言', '文化'], ['religion', '宗教', '文化'], ['religionMix', '信仰构成', '文化'],
        ['province', '省份 / 部众 / 羁縻', '政治'], ['nominal', '名义宣称', '政治'], ['identity', '国家档案', '政治'], ['polity', '政体与盟约', '政治'], ['admin', '行政制度与政府', '政治'], ['ideas', '思潮与国力', '政治'], ['ruler', '在位君主', '政治'], ['govern', '实际治理', '政治'], ['dejure', '法理头衔', '政治']
    ];
    const TIP_LABEL = Object.fromEntries(TIP_FIELDS.map(([k, n]: any) => [k, n]));
    const TIP_DEFAULT: any = {
        magic: ['coord', 'elev'],
        terrain: ['coord', 'elev', 'flow', 'frost', 'seaice'], compo: ['coord', 'landform', 'elev', 'flow', 'biome', 'veg', 'koppen', 'tann', 'pann', 'province', 'culture', 'religion', 'pop'], koppen: ['coord', 'koppen', 'climateLimits', 'tann', 'pann', 'sst', 'seaice'], biome: ['coord', 'biome', 'veg', 'koppen', 'soil'], soil: ['coord', 'soil', 'soilfert', 'soilprofile', 'soilph', 'soildepth', 'stress', 'agri', 'koppen', 'elev'],
        basin: ['coord', 'basin', 'flow', 'localRunoff', 'pann', 'elev'], agri: ['coord', 'agri', 'soil', 'soilfert', 'stress', 'koppen', 'pann'], habit: ['coord', 'hab', 'agri', 'stress', 'tann', 'pann'], veg: ['coord', 'veg', 'biome', 'stress', 'pann'],
        pop: ['coord', 'pop', 'food'], species: ['coord', 'speciesMix', 'pop'], culture: ['coord', 'culture', 'cultureMix'], language: ['coord', 'language', 'culture'],
        religion: ['coord', 'religion', 'religionMix'], country: ['coord', 'province', 'identity', 'polity', 'admin', 'ruler'], govern: ['coord', 'govern', 'polity'], system: ['coord', 'admin', 'polity'],
        province: ['coord', 'province', 'govern'], dejure: ['coord', 'dejure', 'province'], poi: ['coord', 'province', 'religion', 'culture'], heritage: ['coord', 'province', 'religion', 'culture'], sprecip: ['coord', 'season', 'wind', 'monsoon'], stemp: ['coord', 'season', 'wind', 'current'], smonsoon: ['coord', 'monsoon', 'wind', 'season'], scurrent: ['coord', 'current', 'season', 'wind'], plates: ['coord', 'plate', 'elev']
    };
    // 历史地图另有一套：按当年的国家、法理、文明……分组，每个历史图层默认只显示两三项
    const TL_TIP_FIELDS = [
        ['polity', '国家与宗藩', '政治'], ['province', '省份', '政治'], ['admin', '行政制度', '政治'], ['army', '军制', '政治'], ['dejure', '法理头衔', '政治'],
        ['stage', '发展阶段', '文化'], ['ideas', '思潮', '文化'], ['culture', '文明', '文化'], ['religion', '宗教', '文化'],
        ['density', '人口与密度', '人口'], ['pop', '人口记录', '人口'], ['speciesMix', '种族构成', '人口'], ['cultureMix', '文化构成', '人口'], ['religionMix', '信仰构成', '人口'], ['traits', '种族与文化词条', '人口'], ['exchange', '交流与迁徙', '人口'], ['food', '粮食供需（终年）', '人口'],
        ['city', '主要城市', '位置'], ['today', '如今归属', '位置'], ['coord', '经纬度', '位置'], ['elev', '海拔', '地理'], ['koppen', '气候类型', '地理']
    ];
    const TL_TIP_LABEL = Object.fromEntries(TL_TIP_FIELDS.map(([k, n]: any) => [k, n]));
    const TL_TIP_DEFAULT: any = { 'tl-alliance': ['polity'], 'tl-state': ['polity', 'city'], 'tl-prov': ['polity', 'province'], 'tl-dejure': ['dejure', 'polity'], 'tl-sys': ['polity', 'admin'], 'tl-army': ['polity', 'army'], 'tl-stage': ['stage', 'ideas'], 'tl-pop': ['density', 'city'], 'tl-culture': ['culture', 'cultureMix'], 'tl-religion': ['religion', 'religionMix'] };
    const TL_LAYER_NAME: any = { state: '国家', alliance: '同盟', prov: '省份', dejure: '法理', sys: '制度', army: '军制', stage: '思潮', pop: '人口', culture: '文明', religion: '宗教' };
    const histTip = () => !!(G.Timeline && G.Timeline.on);
    const tipList = () => histTip() ? TL_TIP_FIELDS : TIP_FIELDS, tipLabel = () => histTip() ? TL_TIP_LABEL : TIP_LABEL, tipDefaults = (t: any) => (histTip() ? TL_TIP_DEFAULT : TIP_DEFAULT)[t] || [];
    const TIP_KEY = 'planet-tip-fields';
    let tipCustom: any = (() => { try {
        const o = JSON.parse((window.PlanetPreferences ?? localStorage).getItem(TIP_KEY) || '{}');
        return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
    }
    catch (er: any) {
        return {};
    } })();
    const tipTopic = () => histTip() ? 'tl-' + (G.Timeline.layer || 'state') : appMain.tab === 'plates' ? 'plates' : appMain.topic();
    const tipTopicName = (t: any) => t.startsWith('tl-') ? '历史地图 · ' + (TL_LAYER_NAME[t.slice(3)] || '') : t === 'season' ? '季节' : TOPIC_NAME[t] || t;
    function tipFields() { const t = tipTopic(), c = tipCustom[t], L = tipLabel(); return new Set(Array.isArray(c) ? c.filter((k: any) => L[k]) : tipDefaults(t).length ? tipDefaults(t) : ['coord', 'elev']); }
    function saveTipCustom() { try {
        (window.PlanetPreferences ?? localStorage).setItem(TIP_KEY, JSON.stringify(tipCustom));
    }
    catch (er: any) { /* */ } }
    // 每一项只在该处有意义时给出行；没有的就不显示
    function tipRows(p: any, d: any) {
        const number=(n: number)=>Math.round(n).toLocaleString('zh-CN');
        const F: any = {}, put = (k: any, ...r: any[]) => { if (r.length)
            (F[k] || (F[k] = [])).push(...r); };
        const nm = (kind: any, i: any, o: any) => appMain.nameOf ? appMain.nameOf(kind + ':' + i, o.name) : o.name;
        if (p.lake)
            put('elev', ['湖面海拔', p.elev + ' m'], ['湖深', p.lakeDepth + ' m']);
        else
            put('elev', [p.land ? '海拔' : '水深', Math.abs(p.elev) + ' m']);
        if (p.basinOutlet) {
            const { kind, lat, lon } = p.basinOutlet;
            const geo = G.Studio?.terrainPreview || d, name = outletType[kind];
            const basin = geo.basins[p.basin - 1];
            put('basin', ...(basin ? [['流域', basinLabel(geo, p.basin)], ['汇水面积', basin.areaKm2.toLocaleString() + ' km²']] : []), ['流域终点', `${name} · ${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? 'E' : 'W'}`]);
        }
        if (p.land && G.CompoMap && p.gx !== undefined) {
            const lf = G.CompoMap.landformAt(p.gx, p.gy);
            if (lf)
                put('landform', ['地貌', lf[0] + ' · ' + lf[1]]);
        }
        const plate = d.plates[p.plate];
        if (plate)
            put('plate', ...(appMain.tab === 'plates' ? [] : [['所属板块', plate.name]]), ['板块类型', plate.continental ? '大陆板块' : '大洋板块'], ['运动速度', plate.speed.toFixed(1) + ' cm/年']);
        else
            put('plate', ['板块构造', '导入图纸只定义了地形']);
        if (d.info.geologyStatus === 'hypothetical')
            put('plate', ['构造来源', '依据导入地形生成的假想板块']);
        put('season', ['季节', SEASONS[appMain.season]], [p.land || p.lake ? '气温' : '海表气温', p.ts.toFixed(1) + ' °C'], ['降水', Math.round(p.ps) + ' mm/季']);
        put('wind', ['当地气压（估算）', p.pres.toFixed(0) + ' hPa'], ['环流参考气压', p.referencePressure.toFixed(0) + ' hPa'], ['风', windStr(p.wind)]);
        const signed = (n: number) => (Math.abs(n) < 0.05 ? '0.0' : (n > 0 ? '+' : '−') + Math.abs(n).toFixed(1));
        put('monsoon', ['季风分量（相对年均风）', signed(p.monsoon) + ' m/s' + (Math.abs(p.monsoon) < 0.05 ? '' : p.monsoon > 0 ? ' · 偏向陆地' : ' · 偏向海洋')]);
        if (!p.lake) {
          put('current', [p.land ? '洋流对陆地气温贡献' : '洋流海温异常', signed(p.currentHeat) + ' °C']);
          if (p.current && Math.hypot(...p.current) >= 0.08) {
            const towards = Math.atan2(p.current[0], p.current[1]) * 180 / Math.PI;
            const direction = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'][Math.round((towards + 360) / 45) % 8];
            put('current', ['表层洋流', '向' + direction + ' · ' + Math.hypot(...p.current).toFixed(2) + ' m/s']);
          }
        }
        if (!p.land || p.lake) {
            const metrics: Record<string, [string,string]> = {soil:['soil','土类'], veg:['veg','植被覆盖'], agri:['agri','农业潜力'], habit:['hab','宜居度']};
            const metric = metrics[appMain.topic()];
            if (metric) put(metric[0], [metric[1], '水域不参与陆地评估']);
        }
        if (p.lake)
            return F;
        if (!p.land) {
            put('sst', ['海表气温', p.ts.toFixed(1) + ' °C']);
            if (p.snow >= 3)
                put('seaice', ['海冰', p.snow === 4 ? '常年海冰' : '季节性海冰']);
            return F;
        }
        put('koppen', ['气候', p.koppen < 255 ? d.koppenTypes[p.koppen][0] + ' ' + d.koppenTypes[p.koppen][1] : '—']);
        if (p.climateCell) {
            const c = p.climateCell;
            put('climateLimits', ['估计最暖月 / 最冷月', c.tmax.toFixed(1) + ' / ' + c.tmin.toFixed(1) + ' °C'],
                ['月均温 > 10 °C', c.warmMonths + ' 个月（四季推估）'],
                ['夏 / 冬代表季降水', Math.round(c.summerRain) + ' / ' + Math.round(c.winterRain) + ' mm']);
            if (typeof c.monsoonReversal === 'boolean') {
                put('climateLimits', ['季风证据', c.monsoonReversal ? '夏季偏向陆地、冬季偏向海洋，主风向反转' : '当地冬夏主风向未出现明显季风反转']);
            }
            put('localRunoff', ['本地产流（全年）', Math.round(c.annualRunoff) + ' mm'],
                ['本地产流（' + SEASONS[appMain.season] + '）', Math.round(c.seasonRunoff) + ' mm']);
        }
        put('biome', ['群系', p.biome < 255 ? d.biomeTypes[p.biome][0] : '—']);
        put('veg', ['植被覆盖', p.veg != null && p.veg >= 0 ? Math.round(p.veg * 100) + '%' : '无覆盖率记录']);
        if (!p.soil || !G.Soil) put('soil', ['土壤', '无土类记录']);
        if (p.soil && G.Soil) {
            const t = G.Soil.TYPES[p.soil.type];
            put('soil', ['土壤', t[1]]);
            if (p.soil.type) {
              const stresses = [['旱季缺水', p.soil.dryStress], ['湿季积涝', p.soil.wetStress], ['冷热胁迫', p.soil.thermalStress]];
              for (const [label, value] of stresses) {
                if (Number.isFinite(value)) put('stress', [label, Math.round(value * 100) + ' / 100']);
              }
                put('soilfert', ['土壤肥力', Math.round(p.soil.fert * 100) + '%']);
                if (p.soil.clay != null) {
                    const pct = (v: number) => Math.round(v * 100) + '%';
                    put('soilprofile', ['土壤成分', '黏粒 ' + pct(p.soil.clay) + ' · 矿质指数 ' + pct(p.soil.mineral)
                        + ' · 有机质指数 ' + pct(p.soil.organic) + ' · 盐渍化 ' + pct(p.soil.salinity)]);
                }
                put('soilph', ['酸碱度', 'pH ' + p.soil.ph.toFixed(1) + (p.soil.ph < 5.5 ? '（酸性）' : p.soil.ph > 8 ? '（碱性）' : '（近中性）')]);
                put('soildepth', ['土层厚度', '约 ' + (p.soil.depth >= 100 ? (p.soil.depth / 100).toFixed(1) + ' m' : p.soil.depth + ' cm')]);
            }
        }
        const { stemp, sprecip } = d.cfg.soloRolls || {};
        const cell = p.climateCell, total = (a: any) => a.reduce((s: any,v: any) => s + v, 0);
        if (stemp && cell) put('tann', ['本图四季均温', (total(cell.temperatures) / 4).toFixed(1) + ' °C']);
        if (sprecip && cell) put('pann', ['本图四季合计', Math.round(total(cell.rain)) + ' mm']);
        put('tann', [stemp ? '原世界年均气温' : '年均气温', p.tann.toFixed(1) + ' °C']);
        put('pann', [sprecip ? '原世界年降水' : '年降水', Math.round(p.pann) + ' mm']);
        put('agri', ['农业潜力', Number.isFinite(p.agri) && p.agri >= 0 ? Math.round(p.agri * 100) + ' 分' : '无潜力评估']);
        put('hab', ['宜居度', Number.isFinite(p.hab) && p.hab >= 0 ? Math.round(p.hab * 100) + ' 分' : '无宜居评估']);
        if (p.irrigation != null) put('flow', ['生长季缺水时河水可用度', Math.round(100 * p.irrigation) + '%']);
        if (p.flow > (G.Studio?.terrainPreview?.qth ?? d.qth) * 0.5)
            put('flow', ['全年估计流量', Math.round(p.flow).toLocaleString() + ' m³/s']);
        if (p.frost)
            put('frost', ['冻土潜势', p.frost === 2 ? '连续' : '不连续']);
        if (p.province >= 0) {
            const pv = d.provinces && d.provinces[p.province];
            if (pv) {
                // 省名已带政体后缀（伯爵领、郡、总督区……），这里只标都城那一块与封臣
                const ROYAL: Record<string, string> = { feudal: '王室直领', admin: '京畿', monarchy: '王畿', clan: '王族本支', city: '主城', republic: '首府', theo: '圣城直辖', rebel: '大本营', tribal: '酋长直辖', unspecified: '首府' };
                const direct = (pv.kind === 'admin' && pv.rank && pv.rank !== '府') ||
                    (pv.kind === 'monarchy' && pv.rank === '王室直辖地');
                const kw = pv.royal && (direct ? '首都直辖' : ROYAL[pv.kind]);
                put('province', ['省份', nm('province', p.province, pv) + (kw ? ' · ' + kw : '')]);
                if (pv.holder)
                    put('province', [pv.kind === 'clan' ? '支系' : '封臣', pv.holder + '家']);
            }
        }
        else if (p.country >= 0 && p.tribe >= 0 && d.tribes[p.tribe] && d.tribes[p.tribe].unit)
            put('province', ['所属部众', nm('tribe', p.tribe, d.tribes[p.tribe]) + '（松散政体，不设省份）']);
        else if (p.country >= 0) put('province', ['省份', '未划省']);
        if (p.jimi >= 0 && d.jimis && d.jimis[p.jimi])
            put('province', ['羁縻', nm('jimi', p.jimi, d.jimis[p.jimi])]);
        if (p.land && d.dejure && d.dejure.length) {
            const o = p.dejure >= 0 ? d.dejure[p.dejure] : null; // 法理：最高法理头衔、其下的法理王国与持有者
            if (o) {
                put('dejure', ['法理', appMain.dejureName(o) + (o.rank === 'e' ? ' · 帝国' : ' · 王国')]);
                if (o.rank === 'e' && p.dejureKing >= 0 && d.dejureKings && d.dejureKings[p.dejureKing])
                    put('dejure', ['法理王国', d.dejureKings[p.dejureKing]]);
                put('dejure', ['持有', o.vacant ? '空缺（' + G.HistoryDate.label(o.vacantSince) + '起无人承继）' : o.holderName || '—']);
                if (o.formName)
                    put('dejure', ['帝位', o.formName + (o.vacant ? '' : ' · ' + (o.holderTitle || '') + ' ' + (o.holderName || ''))]);
                if (o.chain && o.chain.length)
                    put('dejure', ['法统', '法理上仍属' + o.chain.join(' · ')]);
                if (o.members && o.members.length)
                    put('dejure', ['法理内国家', o.members.slice(0, 5).map(([k, f]: any) => ((d.countries[k] || {}).short || (d.countries[k] || {}).name || '—') + ' ' + (f < 0.01 ? '<1' : Math.round(f * 100)) + '%').join('、') + (o.memberN > 5 ? ` 等 ${o.memberN} 国` : '')]);
                if (o.holder >= 0 && p.country >= 0 && o.holder !== p.country && !(d.countries[p.country] && d.countries[p.country].liege === o.holder))
                    put('dejure', ['实控', (d.countries[p.country] || {}).name + '（法理不属其国）']);
            }
            else if (p.country >= 0)
                put('dejure', ['法理', '尚无法理归属']);
        }
        if (p.nominal >= 0 && p.country < 0 && d.countries[p.nominal])
            put('nominal', ['名义宣称', d.countries[p.nominal].name]);
        if (p.culture >= 0 && d.mapTables.cultures[p.culture])
            put('culture', ['文明', cultureOwnerMain(d, d.mapTables.cultures[p.culture]) + ' · ' + d.mapTables.cultures[p.culture].name]);
        if (p.language >= 0 && d.mapTables.languages[p.language])
            put('language', ['语言', d.mapTables.languages[p.language].name]);
        if (p.religion >= 0 && d.mapTables.religions[p.religion]) {
            const RG = d.mapTables.religions[p.religion], TY = G.RELIGION_TYPES;
            put('religion', [d.cfg.soloRolls?.religion ? '本图主导宗教' : '宗教', RG.name + (TY[RG.type] ? ' · ' + TY[RG.type] : '') + (RG.parent >= 0 && d.mapTables.religions[RG.parent] ? '（' + d.mapTables.religions[RG.parent].name + (RG.kind === 'heresy' ? '的异端）' : '的一派）') : '')]);
            if (RG.libLabel) put('religion', ['宗教库', RG.libLabel]);
            if (RG.doctrines && G.HumanRules) {
                const o = (id: any) => G.HumanRules.doctrineOption(RG.doctrines, id);
                put('religion', ['教义', [o('head') && o('head').label, o('structure') && o('structure').label, o('theocracy') && o('theocracy').label, o('appointment') && '任命权' + o('appointment').label].filter(Boolean).join(' · ') + (d.info.hasHistory ? '（历史地图的宗教图层可看宗座、教区与异端）' : '')]);
            }
        }
        if (d.species[p.species]) put('speciesMix', [d.info.hasHistory ? '主要种族' : '文明所属种族', d.species[p.species].label]);
        put('pop', ['本格人口密度', fmtDensity(p.pop) + ' 人/km²']);
        if (p.populationMap != null) put('pop', ['图面邻域密度', fmtDensity(p.populationMap) + ' 人/km²']);
        if (p.human && p.human.groups.length) {
            const total = p.human.groups.reduce((s: any, g: any) => s + g.population, 0);
            for (const [key, field, label, defs] of [['speciesMix', 'species', '区域种族', d.species], ['cultureMix', 'culture', '区域文化', d.cultures], ['religionMix', 'religion', '区域信仰', d.religions]]) {
                const counts = new Map();
                for (const g of p.human.groups)
                    counts.set(g[field], (counts.get(g[field]) || 0) + g.population);
                const nameOf = (id: any) => (field === 'culture' ? p.human.groups.find((g: any) => g.culture === id)?.cultureName : field === 'religion' ? p.human.groups.find((g: any) => g.religion === id)?.religionName : null) || defs[id]?.name || defs[id]?.label || (field === 'religion' ? '未归属宗教' : '早期文化');
                if (total > 0) {
                    const share = (n: number) => n < total * .0005 ? '<0.1%' : n < total && n >= total * .9995 ? '>99.9%' : (100 * n / total).toFixed(1) + '%';
                    put(key, [label, [...counts].filter(([,n]) => n > 0).sort((a,b) => b[1] - a[1]).map(([id,n]) => `${nameOf(id)} ${share(n)}`).join('、')]);
                }
            }
            const food = p.human.economy;
            if (food) {
                put('food', ['区域年度粮食', `可用 ${number(food.available)} / 需求 ${number(food.demand)} 人年粮`], ['粮食来源', `本地净产 ${number(food.production)} + 输入 ${number(food.imported)} − 输出 ${number(food.exported)}${food.extra > 0 ? ` − 驻军加餐 ${number(food.extra)}` : ''} 人年粮`]);
                if (Number.isFinite(food.hoursPerFoodYear))
                    put('food', ['单位供粮劳动', `${food.hoursPerFoodYear.toFixed(1)} 工时/人年粮`]);
                if (food.guards > 0)
                    put('fortGuard', ['要塞驻守', `${number(food.guards)} 人${food.laborLoss > 0 ? ` · 净产已扣除驻守减产 ${number(food.laborLoss)} 人年粮` : ''} · 供养后余粮 ${number(food.afterFort - food.demand)} 人年粮`]);
            }
        }
        const k = p.country >= 0 ? d.countries[p.country] : null;
        if (k) {
            const {identity, polity} = countryFacts(d, k);
            put('identity', ...identity);
            put('polity', ...polity);
            if (k.community) {
                const q=k.community;
                put('polity',['国策',q.policy]);
                if (q.policyReason) put('polity',['施政缘由',q.policyReason]);
                if (d.magic && q.mageRuler) put('polity',['法师君主',q.mageRuler.name+' · '+d.magic.schools[q.mageRuler.wind].name+' · 在位 '+G.HistoryDate.duration(q.mageRuler.from,q.year)]);
                put('polity',['居民',q.speciesCount+' 个种族 · '+q.ethnicCount+' 个民族']);
                if(d.magic && q.mages) put('polity',['境内法师',appMain.mageCount(q)]);
                if(q.victims || q.refugees || q.asylum) put('polity',['历年动荡','遇害 '+number(q.victims)+' · 逃离 '+number(q.refugees)+' · 接纳 '+number(q.asylum)]);
            }
            if (k.allies && k.allies.length)
                put('polity', ['盟约', '与 ' + k.allies.map((i: any) => d.countries[i]?.name).filter(Boolean).join('、') + ' 结盟']);
            if (G.AdminSys)
                put('admin', ['行政制度', G.AdminSys.NAME[G.AdminSys.mapClass(k)]]);
            if (k.gov)
                put('admin', ['政府组织', k.gov]);
            if (k.ideas && k.ideas.length)
                put('ideas', ['思潮', `已接纳 ${k.ideas.length} 条 · 最新：${k.ideas[k.ideas.length - 1]}${k.ideas.includes('远洋航海') ? ' · 可远洋殖民' : ''}`], ['军事 / 治理', `${'●'.repeat(Math.round(k.mil * 2))}${'○'.repeat(Math.max(0, 7 - Math.round(k.mil * 2)))} / ${'●'.repeat(Math.round(k.adm * 2))}${'○'.repeat(Math.max(0, 6 - Math.round(k.adm * 2)))}`]);
            if (k.ruler && !k.rulerUnresolved)
                put('ruler', ['在位君主', k.ruler[2] + ' ' + k.ruler[1] + (k.house ? ' · ' + k.house : '') + ' · ' + G.HistoryDate.label(k.ruler[0]) + '即位']);
            put('govern', ['实际治理', Math.round(p.gov * 100) + '%' + (isFinite(p.govDays) ? ` · 距治所 ${p.govDays < 1 ? '<1' : Math.round(p.govDays)} 日` : '')]);
        }
        else if (p.tribe >= 0 && d.tribes[p.tribe])
            put('polity', ['生计', ({ pastoral: '游牧', highland: '山地', forest: '林地狩猎', maritime: '海岸', foraging: '采集渔猎' } as any)[d.tribes[p.tribe].livelihood] || '—']);
        return F;
    }
    // 「悬浮信息」面板：总开关 + 当前专题要显示的项目
    function renderTipPanel() {
        const box = mainDollar('tipPanel');
        if (!box || box.hidden)
            return;
        const t = tipTopic(), on = tipFields(), custom = Array.isArray(tipCustom[t]);
        const groups: [string, [string, string][]][] = [];
        const defaults = new Set<string>(tipDefaults(t));
        const focused = document.activeElement;
        const activeField = focused instanceof HTMLElement && box.contains(focused) ? focused.dataset['tf'] : undefined;
        const activeToggle = focused instanceof HTMLElement && box.contains(focused) && focused.dataset['tp'];
        for (const [k, n, g] of tipList()) {
            let gr = groups.find(x => x[0] === g);
            if (!gr)
                groups.push(gr = [g, []]);
            gr[1].push([k, n]);
        }
        box.innerHTML = `<div class="tp-head"><h4 aria-live="polite">悬浮信息 · 已选 ${on.size} 项</h4>${toggleMain('on', appMain.hover ? '开' : '关', appMain.hover, 'tp')}<button class="x" data-tp="close" aria-label="关闭悬浮信息"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>
      <div class="tp-topic"><span>当前${histTip() ? '图层' : '专题'} <b>${escMain(tipTopicName(t))}</b> · ${custom ? '已自定义' : histTip() ? '跟随图层默认' : '跟随专题默认'}</span>${custom ? '<button class="tp-reset" data-tp="reset">恢复默认</button>' : ''}</div>
      <p class="tp-key">${appMain.hover ? '✓ 已选　● 默认推荐' : '已暂停显示，点选字段会重新开启'}</p>
      <div class="tp-groups${appMain.hover ? '' : ' off'}">${groups.map(([g, list]) => `<div class="tp-group"><span class="tp-cap">${g}</span><div class="tp-chips">${list.map(([k, n]) => `<button class="tp-chip${on.has(k) ? ' on' : ''}${defaults.has(k) ? ' def' : ''}" data-tf="${k}" aria-pressed="${on.has(k)}"${defaults.has(k) ? ' aria-description="默认推荐"' : ''}>${n}</button>`).join('')}</div></div>`).join('')}</div>
      <p class="note">${histTip() ? '每个历史图层' : '每张专题图'}分别记住选择。城市、要塞和遗迹单独显示详情。</p>`;
        const toggle = box.querySelector('[data-tp=on]');
        toggle?.setAttribute('aria-label', '显示悬浮信息');
        if (activeField) box.querySelector('[data-tf="' + CSS.escape(activeField) + '"]')?.focus({ preventScroll: true });
        else if (activeToggle) toggle?.focus({ preventScroll: true });
    }
    function openTipPanel(show: boolean) {
        const box = mainDollar('tipPanel');
        box.hidden = !show;
        document.querySelector('[data-tool=hover]')!.classList.toggle('open', show);
        if (show)
            renderTipPanel();
    }
    mainDollar('tipPanel').addEventListener('click', (e: any) => {
        const t = tipTopic();
        if (e.target.closest('[data-tp=close]')) return openTipPanel(false);
        if (e.target.closest('[data-tp=on]')) {
            appMain.hover = !appMain.hover;
            document.querySelector('[data-tool=hover]')!.classList.toggle('on', appMain.hover);
            if (!appMain.hover)
                if (!mainDollar('tip').hidden)
                    mainDollar('tip').hidden = true;
            renderTipPanel();
            return;
        }
        if (e.target.closest('[data-tp=reset]')) {
            delete tipCustom[t];
            saveTipCustom();
            renderTipPanel();
            refreshTip();
            return;
        }
        const c = e.target.closest('[data-tf]');
        if (!c)
            return;
        const set = tipFields(), k = c.dataset.tf;
        set.has(k) ? set.delete(k) : set.add(k);
        const def = tipDefaults(t);
        if (set.size === def.length && def.every((x: any) => set.has(x)))
            delete tipCustom[t];
        else
            tipCustom[t] = tipList().map((f: any) => f[0]).filter((x: any) => set.has(x));
        saveTipCustom();
        if (!appMain.hover) {
            appMain.hover = true;
            document.querySelector('[data-tool=hover]')!.classList.add('on');
        }
        renderTipPanel();
        refreshTip();
    });
    document.addEventListener('pointerdown', (e: any) => { const box = mainDollar('tipPanel'); if (box && !box.hidden && !e.target.closest('#tipPanel') && !e.target.closest('[data-tool=hover]') && !e.target.closest('#map'))
        openTipPanel(false); });
    appMain.renderTipPanel = renderTipPanel;
    let hoverBusy: any = false, hoverNext: any = null;
    appMain.onHover = (e: any) => {
        if (!e || map.detail.entry || (!appMain.hover && !e.force) || !appMain.data || appMain.tool) {
            hoverNext = appMain._lastHover = null;
            if (!mainDollar('tip').hidden)
                mainDollar('tip').hidden = true;
            return;
        }
        hoverNext = appMain._lastHover = e;
        if (!hoverBusy)
            doHover();
    };
    // 换专题或改了显示项目时，就地刷新正在显示的悬浮信息
    function refreshTip() { const h = appMain._lastHover; if (h && !mainDollar('tip').hidden)
        appMain.onHover({ offsetX: h.offsetX, offsetY: h.offsetY, force: h.force }); }
    async function doHover() {
        const e = hoverNext;
        hoverNext = null;
        if (!e)
            return;
        hoverBusy = true;
        const data = appMain.data;
        let gx: any, gy: any, m: any;
        try {
            [gx, gy] = map.toGrid(e.offsetX, e.offsetY);
            m = await call('probe', { gx, gy, season: appMain.season, topic: appMain.topic(), wantBasin: tipFields().has('basin'), terrainKey: G.Studio?.terrainPreview?.key });
        } catch (error: any) {
            if (appMain._lastHover === e) mainDollar('tip').hidden = true;
            if (hoverNext) queueMicrotask(doHover);
            return;
        } finally { hoverBusy = false; }
        // 切换到实景或指针已离开时，丢弃尚在计算的世界地图查询。
        if (data !== appMain.data || map.detail.entry || appMain._lastHover !== e) {
            if (hoverNext) doHover();
            return;
        }
        const p = m.data;
        if (p) {
            p.gx = gx;
            p.gy = gy;
        }
        if (!p || (!appMain.hover && !e.force)) {
            if (!mainDollar('tip').hidden)
                mainDollar('tip').hidden = true;
        }
        else
            showTip(p, e);
        if (hoverNext)
            doHover();
    }
    const TOUCH = matchMedia('(hover: none)').matches || matchMedia('(pointer: coarse)').matches;
    function showTip(p: any, e: any) {
        const d = appMain.data, tip = mainDollar('tip');
        const isPoiTopic = appMain.tab === 'human' && (appMain.topic() === 'poi' || appMain.topic() === 'heritage');
        const entryHint=map.detail.supported ? '单击居中放大 · 滚轮按画面中心缩放' : '';
        if (!histTip() && d) {
            const wHit = map.wonderAt(e.offsetX, e.offsetY);
            if (wHit) {
                const baseMeta = G.DataWonders && G.DataWonders.BASES[wHit.base];
                const stTxt = (G.PoiUI && G.PoiUI.STATE_LABEL[wHit.now]) || wHit.now;
                const nm = appMain.nameOf ? appMain.nameOf('wonder:' + wHit.id, wHit.name) : wHit.name;
                const wRows = [
                    ['兴建', `${wHit.builder?.country || '古邦'} · ${G.HistoryDate.shortLabel(wHit.start)}`]
                ];
                if (wHit.legendary) wRows.unshift(['位置', '传说方位，确址未明']);
            if (wHit.city >= 0 && d.cities && d.cities[wHit.city]) {
                    wRows.push(['所在', appMain.nameOf ? appMain.nameOf('city:' + wHit.city, d.cities[wHit.city].name) : d.cities[wHit.city].name]);
                }
                if (wHit.core) wRows.push(['特征', wHit.core]);
                tip.innerHTML = `<h4>${escMain(nm)}</h4><div class="sub">奇观 · ${escMain(baseMeta ? baseMeta.name : wHit.base)} · ${escMain(stTxt)}</div><dl>${wRows.slice(0, 3).map(([a, b]: any) => `<dt>${escMain(a)}</dt><dd>${escMain(b)}</dd>`).join('')}</dl><div class="sub" style="margin-top:4px;color:var(--signal, #ff4f00)">${entryHint}</div>`;
                placeTip(tip, e);
                return;
            }
            const nHit = !map.cityAt(e.offsetX,e.offsetY) && map.naturalAt(e.offsetX, e.offsetY);
            if (nHit) {
                const cMeta = G.DataNaturals && G.DataNaturals.CATS[nHit.cat];
                const pMeta = G.DataNaturals && G.DataNaturals.BY_ID && G.DataNaturals.BY_ID[nHit.proto];
                const nm = appMain.nameOf ? appMain.nameOf('natural:' + nHit.id, nHit.name) : nHit.name;
                const mt = nHit.metrics || {};
                const nRows = [['地貌', pMeta ? pMeta.name : (cMeta ? cMeta.name : '胜景')]];
                if (mt.drop > 0) nRows.push(['落差', `约 ${Math.round(mt.drop).toLocaleString('zh-CN')} m`]);
                else if (mt.areaKm2 > 0) nRows.push(['面积', `约 ${Math.round(mt.areaKm2).toLocaleString('zh-CN')} km²`]);
                else if (mt.elev > 0) nRows.push(['海拔', `${Math.round(mt.elev).toLocaleString('zh-CN')} m`]);
                if (nHit.cat === 'magic' && d.magic) {
                    const m = nHit.metrics;
                    nRows.push(['主导风系',d.magic.schools[m.wind].name],['年均魔力',m.mana+' / 100']);
                }
                nRows.push(['声望', `${Math.min(100, Math.round(nHit.prestige || 75))} / 100`]);
                if(pMeta?.worldOnly) {
                    tip.innerHTML='<h4>'+escMain(nm)+'</h4><div class="sub">地貌跨度约 '+mt.spanKm.toLocaleString('zh-CN')+
                        ' km · 点击查看全貌</div><p style="max-width:19em;white-space:normal;line-height:1.55">'+escMain(nHit.text)+'</p>';
                } else tip.innerHTML = `<h4>${escMain(nm)}</h4><div class="sub">自然胜景 · ${escMain(cMeta ? cMeta.name : nHit.cat)}${nHit.holyRel >= 0 ? ' · 宗教圣地' : ''}</div><dl>${nRows.map(([a, b]: any) => `<dt>${escMain(a)}</dt><dd>${escMain(b)}</dd>`).join('')}</dl><div class="sub" style="margin-top:4px;opacity:.85">${entryHint}</div>`;
                placeTip(tip, e);
                return;
            }
            const wkHit = !map.cityAt(e.offsetX,e.offsetY) && (!isPoiTopic || map.heritageAt(e.offsetX,e.offsetY)<0) && map.workAt(e.offsetX, e.offsetY, isPoiTopic ? 10 : 7);
            if (wkHit) {
                const wk = wkHit.work, seg = wkHit.seg;
                const cMeta = G.DataWorks && G.DataWorks.CATS[wk.cat];
                const pMeta = G.DataWorks && G.DataWorks.BY_ID && G.DataWorks.BY_ID[wk.proto];
                const stTxt = (G.PoiUI && G.PoiUI.STATE_LABEL[seg?.now || wk.now]) || wk.now;
                const nm = appMain.nameOf ? appMain.nameOf('work:' + wk.id, wk.name) : wk.name;
                const scaleTxt = wk.geom === 'line'
                    ? `约 ${(wk.lenKm || 0).toLocaleString('zh-CN')} km${wk.locks ? ` · ${wk.locks} 闸` : ''}`
                    : wk.areaKm2 > 0 ? `约 ${wk.areaKm2.toLocaleString('zh-CN')} km²` : '关键枢纽';
                const wkRows = [
                    ['类型', pMeta ? pMeta.name : (cMeta ? cMeta.name : '工程')],
                    ['修建', `${seg?.builder?.country || '古国'} · ${G.HistoryDate.shortLabel(seg?.start || 0)}`],
                    ['规模', scaleTxt]
                ];
                tip.innerHTML = `<h4>${escMain(nm)}</h4><div class="sub">重大工程 · ${escMain(cMeta ? cMeta.name : wk.cat)} · ${escMain(stTxt)}</div><dl>${wkRows.map(([a, b]: any) => `<dt>${escMain(a)}</dt><dd>${escMain(b)}</dd>`).join('')}</dl><div class="sub" style="margin-top:4px;opacity:.85">${entryHint}</div>`;
                placeTip(tip, e);
                return;
            }
        }
        if (isPoiTopic && d.heritage) {
            const hi = map.heritageAt(e.offsetX, e.offsetY);
            if (hi >= 0) {
                const o=d.heritage[hi], rows=G.DetailInfo.heritageFacts(d,o);
                tip.innerHTML=`<h4>${escMain(appMain.nameOf('heritage:'+hi,o.name))}</h4><div class="sub">${escMain(rows[0][1])}</div><dl>${rows.slice(1).map(([a,b]: any)=>`<dt>${escMain(a)}</dt><dd>${escMain(b)}</dd>`).join('')}</dl><div class="sub">${entryHint}</div>`;
                placeTip(tip, e);
                return;
            }
        }
        const ll = `${Math.abs(p.lat).toFixed(1)}°${p.lat >= 0 ? 'N' : 'S'} · ${Math.abs(p.lon).toFixed(1)}°${p.lon >= 0 ? 'E' : 'W'}`;
        const on = tipFields(), F: any = tipRows(p, d), rows = [];
        if (!histTip())
            for (const key of new Set([...(TIP_DEFAULT[tipTopic()] || []), ...TIP_FIELDS.map((f: any) => f[0])]))
                if (on.has(key) && F[key])
                    rows.push(...F[key]); // 本专题的主项排在前面
        let title: any;
        if (appMain.tab === 'plates')
            title = d.plates[p.plate] ? d.plates[p.plate].name : '未设定板块构造';
        else if (!p.land)
            title = p.lake ? '湖泊' : '海洋';
        else {
            const k = p.country >= 0 ? d.countries[p.country] : null;
            title = p.lake ? '湖泊' : k ? k.name : p.pop > 0 ? (p.tribe >= 0 && d.tribes[p.tribe] ? d.tribes[p.tribe].name : '未归国家的居民区') : '无人荒野';
        }
        let sub: any = on.has('coord') ? ll : '';
        if (!histTip() && p.magic && ['terrain','compo','magic'].includes(appMain.topic())) {
            if (p.magic.root>12) rows.unshift(['地貌','望海母树 · 板根']);
            if (p.magic.canopy>6) rows.unshift(['树冠','望海母树 · 林冠相对高度 '+p.magic.canopy+'%']);
        }
        if (!histTip() && p.magic?.zone && p.magic.strength >= 24 && ['terrain','compo','magic'].includes(appMain.topic())) {
            const proto = ['','maelstrom','ember','frost','crystal','grove','rift','miasma','null'][p.magic.zone];
            const site = G.DataNaturals.BY_ID['magic-' + proto];
            rows.unshift(['地貌',site.name + (p.magic.strength < 96 ? ' · 边缘' : '')]);
        }
        if (!histTip() && appMain.topic() === 'magic' && p.magic) {
            const m = p.magic, name = d.magic.schools[m.wind].name;
            title = name + ' · ' + title;
            rows.unshift(['魔力强度', m.mana + ' / 100'], ['主导风系', name + ' · ' + m.share + '%'],
                ['魔风去向', '向' + m.direction + ' · 流速 ' + m.speed], ['最近节点', m.node]);
        }
        if (histTip()) {
            const ht = p.land && !p.lake ? G.Timeline.tip(map.toGrid(e.offsetX, e.offsetY)) : null; // 历史地图：当年的情况，只列面板里选中的几组（本图层的主项在前）
            if (ht) {
                title = ht.title;
                sub = ht.sub + (on.has('coord') ? ' · ' + ll : '');
                for (const key of new Set([...tipDefaults(tipTopic()), ...TL_TIP_FIELDS.map((f: any) => f[0])]))
                    if (on.has(key))
                        rows.push(...(key === 'elev' || key === 'koppen' ? F[key] || [] : ht.F[key] || []));
            }
            else
                for (const key of ['elev', 'koppen'])
                    if (on.has(key) && F[key])
                        rows.push(...F[key]);
        }
        const historical = G.Timeline && G.Timeline.on, fort = historical ? G.Timeline.fortAt(e.offsetX, e.offsetY) : map.fortAt(e.offsetX, e.offsetY);
        if (fort) {
            const info = appMain.fortInfo(fort, historical ? G.Timeline.year : Infinity);
            title = info.title;
            rows.splice(0, rows.length, ...info.rows);
        }
        else {
            const cityHit = historical ? G.Timeline.dots().find((dot: any) => Math.hypot(dot.x - e.offsetX, dot.y - e.offsetY) < dot.r + 4)?.i : (() => { const id = map.cityAt(e.offsetX, e.offsetY); return id ? +id.split(':')[1] : undefined; })();
            if (cityHit !== undefined) {
                if(!historical && entryHint) {
                    title=appMain.nameOf('city:'+cityHit,d.cities[cityHit].name);
                    sub=[sub,entryHint].filter(Boolean).join(' · ');
                }
                const cityMagic = !historical && d.cities[cityHit]?.magicCity;
                if (cityMagic) rows.unshift([cityMagic.kind, cityMagic.wind + (cityMagic.legendary ? ' · 传说方位' : '')]);
                const when = historical ? G.Timeline.year : Infinity, source = historical ? G.Timeline.data : appMain.data;
                if (!historical && source.cities[cityHit]?.pop === 0) {
                    title = appMain.nameOf('city:' + cityHit, source.cities[cityHit].name);
                    rows.unshift(['聚落状态', '无人聚落']);
                }
                for (const [old, st] of G.FortLifecycle.linked(source.forts || [], cityHit, when, !!historical))
                    rows.push(['旧关沿革', `${appMain.nameOf('fort:' + old.id, old.name)} · ${G.HistoryDate.label(old.year)}建造，${G.HistoryDate.label(st.since)}并入已有聚落`]);
            }
        }
        tip.innerHTML = `<h4>${escMain(title)}</h4>${sub ? `<div class="sub">${sub}</div>` : ''}${rows.length ? `<dl>${rows.map(([a, b]: any) => `<dt>${escMain(a)}</dt><dd>${escMain(b)}</dd>`).join('')}</dl>` : ''}`;
        placeTip(tip, e);
    }
    function placeTip(tip: HTMLElement, e: { offsetX: number; offsetY: number }) {
        tip.hidden = map.detail.active;
        if (innerWidth <= 760) {
            tip.style.left = '';
            tip.style.top = '';
            return;
        } // 手机：固定为底部信息卡（见样式）
        const r = mainDollar('stage').getBoundingClientRect();
        let x = e.offsetX + r.left + 16, y = e.offsetY + r.top + 16;
        const tw = tip.offsetWidth, th = tip.offsetHeight;
        if (x + tw > innerWidth - 8)
            x = e.offsetX + r.left - tw - 16;
        if (y + th > innerHeight - 8)
            y = e.offsetY + r.top - th - 16;
        x = Math.max(8, x);
        y = Math.max(8, Math.min(y, innerHeight - th - 8)); // 再长也不出屏幕
        tip.style.left = x + 'px';
        tip.style.top = y + 'px';
    }
    appMain.fortInfo = (fort: any, year: any = Infinity) => {
        let entry: any = null;
        for (const log of fort.log) {
            if (log[0] > year)
                break;
            entry = log;
        }
        const state = G.FortLifecycle.at(fort, year), history = G.Timeline && G.Timeline.on ? G.Timeline.data : null;
        const city = state && state.status === 'settlement' ? (history ? history.cities[state.cityIndex] : appMain.data.cities[state.settlementIndex]) : null;
        return { title: appMain.nameOf('fort:' + fort.id, fort.name), rows: [
                ['建造年代', `${G.HistoryDate.label(fort.year)}`],
                ['当前状态', state ? `${G.FortLifecycle.label(fort, year)} · 第 ${state.since} 年起` : '尚未建成'],
                ...(state && G.FortLifecycle.reasons[state.reason] ? [['变更缘由', G.FortLifecycle.reasons[state.reason]]] : []),
                ...(city ? [['关联聚落', history && city.names ? city.names.filter((n: any) => n[0] <= year).at(-1)?.[1] || city.name : city.name]] : []),
                ['选址依据', '当年道路、边界威胁、绕行代价与供养能力'],
                ['额外绕行', fort.detourDisconnected ? '区域陆路图上无替代路径' : `${fort.detourDays.toFixed(1)} 日（区域陆路估计）`],
                ['筑防劳动', `${Math.round(fort.constructionPersonDays).toLocaleString('zh-CN')} 人日`],
                ['当期驻守', entry ? `${entry[1].toLocaleString('zh-CN')} 人 · 第 ${entry[0]} 年记录` : '尚未建成'],
                ['额外供养', entry ? `${entry[2].toLocaleString('zh-CN')} 人年粮/年` : '—']
            ] };
    };
    function windStr([u, v]: [number, number]): string {
        const sp = Math.hypot(u, v);
        if (sp < 0.5)
            return '静风';
        const from = (Math.atan2(-u, -v) / D2R + 360) % 360;
        return ['北', '东北', '东', '东南', '南', '西南', '西', '西北'][Math.round(from / 45) % 8] + '风 ' + sp.toFixed(1) + ' m/s';
    }
    // ---------- 地图右键菜单：复制此地点报告 ----------
    async function copyLocationMain(text: string, success: string): Promise<void> {
        if (await G.CoordReport.copyText(text)) {
            toastMain(success);
            return;
        }
        const dialog = document.createElement('dialog');
        dialog.className = 'place-copy';
        dialog.setAttribute('aria-label', '手动复制地点资料');
        const label = document.createElement('p');
        label.textContent = '剪贴板不可用。已选中全文，按 Ctrl+C 复制。';
        const area = document.createElement('textarea');
        area.readOnly = true;
        area.setAttribute('aria-label', '地点资料全文');
        area.value = text;
        const close = document.createElement('button');
        close.className = 'btn ghost';
        close.textContent = '关闭';
        close.onclick = () => dialog.close();
        dialog.append(label, area, close);
        dialog.addEventListener('close', () => dialog.remove(), { once: true });
        document.body.append(dialog);
        dialog.showModal();
        area.focus();
        area.select();
        area.scrollTop = 0;
    }
    function probeLandmarkAt(sx: number, sy: number) {
        const d = appMain.data;
        if (!d) return null;
        const historical = !!(G.Timeline && G.Timeline.on);
        const fort = historical ? G.Timeline.fortAt(sx, sy) : map.fortAt(sx, sy);
        if (fort) {
            const info = appMain.fortInfo(fort, historical ? G.Timeline.year : Infinity);
            return { kindLabel: '要塞', name: info.title as string, rows: info.rows as [string, string][] };
        }
        const cityHit = historical
            ? G.Timeline.dots().find((dot: { x: number; y: number; r: number; i: number }) => Math.hypot(dot.x - sx, dot.y - sy) < dot.r + 4)?.i
            : (() => { const id = map.cityAt(sx, sy); return id ? +id.split(':')[1] : undefined; })();
        if (cityHit !== undefined) {
            const source = historical ? G.Timeline.data : d;
            const city = source?.cities?.[cityHit];
            if (city) {
                const name = appMain.nameOf ? appMain.nameOf('city:' + cityHit, city.name) : city.name;
                const rows: [string, string][] = [];
                if (!historical && G.City?.cityProfile) {
                    const prof = G.City.cityProfile(d, cityHit);
                    if (prof?.facts) rows.push(...prof.facts);
                } else if (Number.isFinite(city.pop)) {
                    rows.push(['人口', Math.round(city.pop).toLocaleString('zh-CN') + ' 人']);
                }
                if (!historical && city.magicCity) {
                    rows.unshift([city.magicCity.kind, city.magicCity.wind + (city.magicCity.legendary ? ' · 传说方位' : '')]);
                }
                return { kindLabel: '城市', name, rows };
            }
        }
        if (historical) return null;
        const wHit = map.wonderAt(sx, sy);
        if (wHit) {
            const baseMeta = G.DataWonders && G.DataWonders.BASES[wHit.base];
            const stTxt = (G.PoiUI && G.PoiUI.STATE_LABEL[wHit.now]) || wHit.now;
            const name = appMain.nameOf ? appMain.nameOf('wonder:' + wHit.id, wHit.name) : wHit.name;
            const rows: [string, string][] = [
                ['类型', `${baseMeta ? baseMeta.name : wHit.base} · ${stTxt}`],
                ['兴建', `${wHit.builder?.country || '古邦'} · ${G.HistoryDate.shortLabel(wHit.start)}`]
            ];
            if (wHit.city >= 0 && d.cities?.[wHit.city]) {
                rows.push(['所在城市', appMain.nameOf ? appMain.nameOf('city:' + wHit.city, d.cities[wHit.city].name) : d.cities[wHit.city].name]);
            }
            if (wHit.core) rows.push(['特征', wHit.core]);
            return { kindLabel: '奇观', name, rows };
        }
        const nHit = map.naturalAt(sx, sy);
        if (nHit) {
            const cMeta = G.DataNaturals && G.DataNaturals.CATS[nHit.cat];
            const pMeta = G.DataNaturals && G.DataNaturals.BY_ID && G.DataNaturals.BY_ID[nHit.proto];
            const name = appMain.nameOf ? appMain.nameOf('natural:' + nHit.id, nHit.name) : nHit.name;
            const mt = nHit.metrics || {};
            const rows: [string, string][] = [['地貌', pMeta ? pMeta.name : (cMeta ? cMeta.name : '胜景')]];
            if (mt.drop > 0) rows.push(['落差', `约 ${Math.round(mt.drop).toLocaleString('zh-CN')} m`]);
            else if (mt.areaKm2 > 0) rows.push(['面积', `约 ${Math.round(mt.areaKm2).toLocaleString('zh-CN')} km²`]);
            else if (mt.elev > 0) rows.push(['海拔', `${Math.round(mt.elev).toLocaleString('zh-CN')} m`]);
            rows.push(['声望', `${Math.min(100, Math.round(nHit.prestige || 75))} / 100`]);
            return { kindLabel: '自然胜景', name, rows };
        }
        const wkHit = map.workAt(sx, sy, 8);
        if (wkHit) {
            const wk = wkHit.work, seg = wkHit.seg;
            const cMeta = G.DataWorks && G.DataWorks.CATS[wk.cat];
            const pMeta = G.DataWorks && G.DataWorks.BY_ID && G.DataWorks.BY_ID[wk.proto];
            const stTxt = (G.PoiUI && G.PoiUI.STATE_LABEL[seg?.now || wk.now]) || wk.now;
            const name = appMain.nameOf ? appMain.nameOf('work:' + wk.id, wk.name) : wk.name;
            const scaleTxt = wk.geom === 'line'
                ? `约 ${(wk.lenKm || 0).toLocaleString('zh-CN')} km${wk.locks ? ` · ${wk.locks} 闸` : ''}`
                : wk.areaKm2 > 0 ? `约 ${wk.areaKm2.toLocaleString('zh-CN')} km²` : '关键枢纽';
            const rows: [string, string][] = [
                ['类型', `${pMeta ? pMeta.name : (cMeta ? cMeta.name : '工程')} · ${stTxt}`],
                ['修建', `${seg?.builder?.country || '古国'} · ${G.HistoryDate.shortLabel(seg?.start || 0)}`],
                ['规模', scaleTxt]
            ];
            return { kindLabel: '重大工程', name, rows };
        }
        if (d.heritage) {
            const hi = map.heritageAt(sx, sy);
            if (hi >= 0) {
                const o = d.heritage[hi];
                const name = appMain.nameOf ? appMain.nameOf('heritage:' + hi, o.name) : o.name;
                return { kindLabel: '历史遗迹', name, rows: G.DetailInfo.heritageFacts(d, o) as [string, string][] };
            }
        }
        return null;
    }
    appMain.onMapContextMenu = (e: MouseEvent) => {
        const d = appMain.data;
        if (!d || !G.CoordReport || map.detail.active || map.detail.entry || G.DeepMap?.layer)
            return false;
        const [rawGx, gy] = map.toGrid(e.offsetX, e.offsetY);
        if (gy < 0 || gy >= d.H)
            return false;
        const gx = ((rawGx % d.W) + d.W) % d.W;
        const lat = 90 - gy / d.H * 180;
        const lon = gx / d.W * 360 - 180;
        const coordText = G.CoordReport.formatCoords(lat, lon, 2);
        const sx = e.offsetX, sy = e.offsetY;
        const landmark = probeLandmarkAt(sx, sy);

        G.CoordReport.openContextMenu({
            clientX: e.clientX,
            clientY: e.clientY,
            coordText,
            subtitle: landmark ? `${landmark.kindLabel} · ${landmark.name}` : undefined,
            actions: [
                {
                    id: 'copy-all',
                    label: '复制此地点报告',
                    hint: '地理、气候、生态与人文。单国全史请到历史中的国家详情复制。',
                    onSelect: async () => {
                        try {
                            const m = await call('probe', {
                                gx,
                                gy,
                                season: appMain.season,
                                topic: appMain.topic(),
                                wantBasin: true,
                                allSeasons: true,
                                terrainKey: G.Studio?.terrainPreview?.key
                            });
                            if (d !== appMain.data || !m?.data) {
                                toastMain('未能读取该坐标的信息');
                                return;
                            }
                            const p = m.data;
                            p.gx = gx;
                            p.gy = gy;
                            const rows = tipRows(p, d);
                            let title: string;
                            if (!p.land)
                                title = p.lake ? '湖泊' : '海洋';
                            else {
                                const k = p.country >= 0 ? d.countries[p.country] : null;
                                title = p.lake ? '湖泊' : k ? k.name : p.pop > 0 ? (p.tribe >= 0 && d.tribes[p.tribe] ? d.tribes[p.tribe].name : '未归国家的居民区') : '无人荒野';
                            }
                            let magic: { rows: [string, string][] } | null = null;
                            if (p.magic && d.magic) {
                                const school = d.magic.schools?.[p.magic.wind]?.name || '未知风系';
                                const mRows: [string, string][] = [
                                    ['魔力强度', `${p.magic.mana} / 100`],
                                    ['主导风系', `${school} · ${p.magic.share}%`],
                                    ['魔风去向', `向${p.magic.direction} · 流速 ${p.magic.speed}`],
                                    ['最近节点', p.magic.node]
                                ];
                                if (p.magic.root > 12) mRows.push(['魔力地貌', '望海母树 · 板根']);
                                if (p.magic.canopy > 6) mRows.push(['树冠', `望海母树 · 林冠相对高度 ${p.magic.canopy}%`]);
                                if (p.magic.zone && p.magic.strength >= 24) {
                                    const proto = ['', 'maelstrom', 'ember', 'frost', 'crystal', 'grove', 'rift', 'miasma', 'null'][p.magic.zone];
                                    const site = proto && G.DataNaturals?.BY_ID?.['magic-' + proto];
                                    if (site) mRows.push(['魔力异象', site.name + (p.magic.strength < 96 ? ' · 边缘' : '')]);
                                }
                                magic = { rows: mRows };
                            }
                            let history: { yearLabel: string; title: string; sub?: string; rows: Record<string, [string, string][]> } | null = null;
                            if (histTip() && p.land && !p.lake && G.Timeline?.tip) {
                                const ht = G.Timeline.tip([gx, gy]);
                                if (ht) {
                                    history = {
                                        yearLabel: G.HistoryDate.label(G.Timeline.year),
                                        title: ht.title,
                                        sub: ht.sub,
                                        rows: ht.F || {}
                                    };
                                }
                            }
                            const worldName = mainDollar('worldName')?.textContent?.trim() || '';
                            const report = G.CoordReport.formatReport({
                                probe: p,
                                title,
                                worldName: worldName && worldName !== '尚未推演' ? worldName : undefined,
                                rows,
                                landmark,
                                history,
                                magic
                            });
                            const source = appMain.isBuiltinEarth() ? '地球资料来源 · 实测底图含地形、板块、河流与湖泊，其他资料为推演结果。\n' : '';
                            const date = d.stats?.endYear ? G.HistoryDate.label(d.stats.endYear) : '尚未推演历史';
                            const when = '地表时点 · ' + date + (history ? ' · 历史对照 ' + history.yearLabel : '');
                            await copyLocationMain(source + when + '\n' + report, `已复制地点报告（${coordText}）`);
                        } catch {
                            toastMain('读取该坐标信息失败');
                        }
                    }
                },
                {
                    id: 'copy-coord',
                    label: '仅复制经纬度坐标',
                    hint: coordText,
                    onSelect: async () => {
                        await copyLocationMain(coordText, `已复制坐标：${coordText}`);
                    }
                }
            ]
        });
        return true;
    };
    // ---------- 世界保存（浏览器本地 + 文件导入导出） ----------
    const VER = G.Config.VERSION, APP_VER = G.Config.APP_VERSION;
    const RESTORE_NOTE = '文件包含生成设定、地图资源、人物与标记。手绘或编辑过的地形随创作底稿保存，打开时按世界设定还原。';
    const loadSaved = () => G.WorldStore.list();
    const storeSaved = (list: any) => G.WorldStore.save(list).then(() => true).catch((error: any) => { toastMain('世界保存失败：' + error.message + '，请导出世界文件', 9000); return false; });
    const currentRecord = (w: any) => w?.engineVersion === VER && w.rulesVersion === G.HumanRules.VERSION;
    function recordOf(key: any, records: any = loadSaved()) {
        return records.find((w: any) => w.key === key && currentRecord(w));
    }
    const requireCurrent = (w: any) => { if (!currentRecord(w))
        throw new Error('该世界使用旧版或未知规则，请用原版本打开；原记录已保留'); };
    const stateOf = (w: any) => { requireCurrent(w); return w.builtin && !w.updated ? G.BuiltinEarth.state(w.state.seed) : G.Config.validateState(JSON.parse(JSON.stringify(w.state))); };
    const freshRules = (st: any) => { delete st.humanEdit; if (st.creation && !st.terrainInput)
        delete st.creation; if (!st.creation)
        delete st.rivers; st.tv = G.Config.TERRAIN_V; st.sv = G.Config.SOIL_V; st.cv = G.Config.CLIMATE_V; st.hv = G.Config.HISTORY_V; return st; }; // 新推演的世界用最新地形、土壤与气候规则；手绘河流只跟着编辑过的地形走
    // 创建向导从当前世界的设置起步：编辑器做出来的世界（带创作底稿与它的地形图）不把底稿和编辑地形带进新世界，新世界照常按设置推演
    const wizardState = () => { if (!appMain.state || appMain.isBuiltinEarth())
        return G.Config.defaults(); const st = JSON.parse(JSON.stringify(appMain.state)); delete st.humanEdit; delete st.rivers; delete st.slibs; st.sv = G.Config.SOIL_V; st.cv = G.Config.CLIMATE_V; st.hv = G.Config.HISTORY_V; if (st.creation) {
        delete st.creation;
        delete st.terrainInput;
    } return st; };
    const checkWorld = (w: any) => { try {
        stateOf(w);
        return true;
    }
    catch (e) {
        toastMain(e instanceof Error ? e.message : String(e), 8000);
        return false;
    } };
    function rebuildEarth(record: any, state: any) {
        const edited = state.humanEdit || state.creation;
        if (edited) edited.partial = true;
        delete state.rolls;
        delete state.soloRolls;
        generate(state, null, undefined, { reroll: {
            scope: 'related', group: 'c', label: '地球', name: record.name, oldKey: record.key,
            markers: record.markers || [], customLabels: record.customLabels || [], evidence: record.evidence
        } });
    }
    function worldThumb() { const c = planetCurrent() ? appMain.planetCanvas : null; if (!c)
        return ''; const t = document.createElement('canvas'); t.width = 224; t.height = 112; t.getContext('2d')!.drawImage(c, 0, 0, 224, 112); return t.toDataURL('image/jpeg', 0.72); }
    async function saveWorld(silent = true, replacesKey?: string, earthArchive?: Blob, importedRecord?: Record<string, unknown>) {
        if (!appMain.data || !appMain.state)
            return;
        const pack = importedRecord && packReceipts.get(importedRecord);
        if (pack) {
            // The worker sends ready before its commit response. Never persist an uncommitted import.
            await pack.committed;
            if (G.Config.encode(appMain.state) !== importedRecord?.['key']) throw new Error('导入目标已改变，未写入城图。');
        }
        const key = G.Config.encode(appMain.state), list = loadSaved(), s = appMain.data.stats;
        const existing = importedRecord || recordOf(replacesKey || key, list);
        const rec: Record<string, unknown> = { key, engineVersion: VER, rulesVersion: G.HumanRules.VERSION, state: appMain.state, names: appMain.names, markers: G.Evidence ? G.Evidence.markers() : tools.markers, customLabels: appMain.customLabels || [], evidence: G.Evidence ? G.Evidence.snapshot() : existing?.evidence, people: appMain.people, name: appMain.names.world || existing?.name || s.worldName + '星', created: existing?.created || Date.now(), updated: Date.now(), ...(() => { const thumb = worldThumb(); return thumb ? { thumb, thumbV: PLANET_THUMB_V } : { thumb: existing?.thumb || '', thumbV: existing?.thumbV }; })(),
            summary: `${s.countries} 国 · ${s.provinces} 省 · ${s.settlements} 聚落 · ${fmtPopMain(s.population)}人 · ${appMain.data.W}×${appMain.data.H}`, ms: appMain.data.info.ms, ver: VER };
        if (appMain.isBuiltinEarth()) rec['builtin'] = true;
        const next = [rec, ...list.filter((w: { key?: string; engineVersion?: string; rulesVersion?: string | number }) => (w.key !== key && w.key !== replacesKey) || !currentRecord(w))];
        let stored: boolean = rec['builtin'] ? await G.WorldStore.saveEarth(rec, earthArchive).catch((error: Error) => { toastMain('地球存档保存失败：' + error.message, 9000); return false; }) : await storeSaved(next);
        if (stored && worker) {
            try { await call('flushMeso', {}); }
            catch (error) {
                stored = false;
                toastMain('局部河床保存失败：' + String(error), 9000);
            }
        }
        if (stored && G.WorldRepository) {
            try {
                await G.WorldRepository.mirrorRecords(loadSaved(), 'save');
            } catch (e) { console.warn('世界保存镜像到统一仓库失败：', e); }
        }
        if (stored && pack?.layouts.length) {
            try {
                const count = await G.WorldRepository.putCityLayouts(pack.layouts);
                if (count !== pack.layouts.length) throw new Error('城图数量不完整。');
            } catch (error: unknown) {
                stored = false;
                toastMain('世界已保存，城图导入未完成。请保留原数据包并重试保存。' + (error instanceof Error ? error.message : String(error)), 9000);
            }
        }
        appMain._lastSaveSucceeded = stored;
        if (stored && !silent)
            toastMain('已保存到“我的世界”');
        if (!mainDollar('savedPanel').hidden)
            renderSaved();
        if (stored && importedRecord && pack)
            void verifyImportedPack(importedRecord, stored);
        return rec;
    }
    // 文件写入授权不能序列化到数据盘。桌面只在当前页面内保留，浏览器版保留原有 IndexedDB 行为。
    const fileHandleKey = (recOrKey: any) => {
        if (recOrKey && typeof recOrKey === 'object')
            return `${recOrKey.key ?? ''}\0${recOrKey.engineVersion ?? ''}\0${recOrKey.rulesVersion ?? ''}`;
        const s = String(recOrKey ?? '');
        return s.includes('\0') ? s : `${s}\0${VER}\0${G.HumanRules.VERSION}`;
    };
    const fileLegacyKey = (recOrKey: any) => {
        if (recOrKey && typeof recOrKey === 'object') return String(recOrKey.key ?? '');
        const s = String(recOrKey ?? '');
        const idx = s.indexOf('\0');
        return idx >= 0 ? s.slice(0, idx) : s;
    };
    const files = (() => {
        if (G.WorldRepository?.desktop) {
            type FileHandle = Awaited<ReturnType<NonNullable<Window['showSaveFilePicker']>>>;
            const handles = new Map<string, FileHandle>();
            return {
                get: async (rec: unknown) => handles.get(fileHandleKey(rec)),
                set: async (rec: unknown, handle: FileHandle) => { handles.set(fileHandleKey(rec), handle); },
                del: async (rec: unknown) => { handles.delete(fileHandleKey(rec)); },
                transfer: async (from: unknown, to: unknown) => {
                    const a = fileHandleKey(from), b = fileHandleKey(to), handle = handles.get(a);
                    if (!handle || a === b) return;
                    if (!handles.has(b)) handles.set(b, handle);
                    handles.delete(a);
                }
            };
        }
        const open = () => G.WorldStore.openDb('planet-forge-files', 1, 'h');
        const tx = (mode: any, fn: any) => open().then((db: any) => new Promise((res: any, rej: any) => { const t = db.transaction('h', mode), q = fn(t.objectStore('h')); t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error); }));
        const move = (a: string, b: string) => G.WorldStore.moveFileHandle
            ? G.WorldStore.moveFileHandle(a, b).catch(() => null)
            : tx('readwrite', (s: any) => s.get(a)).then((h: any) => h ? tx('readwrite', (s: any) => s.put(h, b)) : null).catch(() => null);
        return {
            get: async (k: any) => {
                const vk = fileHandleKey(k), lk = fileLegacyKey(k);
                const h = await tx('readonly', (s: any) => s.get(vk)).catch(() => null);
                if (h) return h;
                if (lk && lk !== vk) return tx('readonly', (s: any) => s.get(lk)).catch(() => null);
                return null;
            },
            set: (k: any, h: any) => tx('readwrite', (s: any) => s.put(h, fileHandleKey(k))).catch(() => null),
            del: async (k: any, keepLegacy?: boolean) => {
                const vk = fileHandleKey(k), lk = fileLegacyKey(k);
                await tx('readwrite', (s: any) => s.delete(vk)).catch(() => null);
                if (!keepLegacy && lk && lk !== vk) await tx('readwrite', (s: any) => s.delete(lk)).catch(() => null);
            },
            transfer: async (from: any, to: any) => {
                const fv = fileHandleKey(from), tv = fileHandleKey(to), fl = fileLegacyKey(from);
                const hasVer = await tx('readonly', (s: any) => s.get(fv)).catch(() => null);
                if (hasVer) return move(fv, tv);
                if (fl && fl !== fv) return move(fl, tv);
                return null;
            }
        };
    })();
    const canPick = () => typeof window.showSaveFilePicker === 'function';
    const FILE_TYPES = [{ description: '星球推演世界文件', accept: { 'application/zip': ['.zip'] } }];
    function safeWorldFileName(name: string): string {
        const cleaned = String(name || '世界').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/[. ]+$/g, '').trim();
        return (cleaned || '世界').slice(0, 120);
    }
    async function writeHandle(h: { queryPermission?: (opts: { mode: string }) => Promise<string>; requestPermission?: (opts: { mode: string }) => Promise<string>; createWritable(): Promise<{ write(data: Blob): Promise<void>; close(): Promise<void>; abort?(): Promise<void> }> }, text: Blob) {
        if (h.queryPermission && (await h.queryPermission({ mode: 'readwrite' })) !== 'granted' && (!h.requestPermission || (await h.requestPermission({ mode: 'readwrite' })) !== 'granted'))
            throw new Error('没有获得写入这个文件的权限');
        const w = await h.createWritable();
        try {
            await w.write(text);
            await w.close();
        } catch (err: unknown) {
            try { await w.abort?.(); } catch { /* 忽略中止失败 */ }
            throw err;
        }
    }
    async function worldFile(rec: any, extra: any) {
        if (rec.builtin && !rec.updated) return { blob: await G.BuiltinEarth.archive(), markers: [], names: {} };
        stateOf(rec);
        const markers = rec.markers || [], customLabels = rec.customLabels || [], names = rec.names || {};
        const file = Object.assign({ engineVersion: rec.engineVersion, rulesVersion: rec.rulesVersion, name: rec.name, note: RESTORE_NOTE, state: rec.state, people: rec.people || [], markers, customLabels, names, evidence: rec.evidence || null, evidencePhotos: G.Evidence ? await G.Evidence.photosFor(rec.evidence) : {}, summary: rec.summary, created: rec.created, exported: Date.now(), ms: rec.ms || null,
            engine: `星球推演 ${APP_VER} · 规则移植自世界生成器 1.4.0.dev164` }, extra || {}, { engineVersion: rec.engineVersion, rulesVersion: rec.rulesVersion });
        return { blob: await G.WorldPackage.encode(file, G.WorldAssets, rec.builtin ? await G.BuiltinEarth.archive() : null), markers, names };
    }
    const secs = (ms: number): number => Math.max(1, Math.round(ms / 1000));
    // mode：undefined = 有关联文件就直接更新，否则选位置；'saveAs' = 总是重新选位置
    async function exportWorld(rec: any, mode?: any, extra?: any) {
        let data: any;
        try {
            data = await worldFile(rec, extra);
        }
        catch (e: any) {
            toastMain(e.message, 8000);
            return false;
        }
        const { blob, markers, names } = data;
        const what = ['生成设置与种子', rec.state?.terrainInput ? '原始地图' : '', rec.people?.length ? `${rec.people.length} 位人物` : '', Object.keys(names).length ? '改名' : '', markers.length ? `${markers.length} 个标记` : ''].filter(Boolean).join('、');
        const tail = G.BuiltinEarth.matches(rec.key) ? "已包含实测底图。个人档案同时保存推演设置、编辑和标注。" : `记录了${what}；打开时会按同样设置重新推演${rec.ms ? `（约 ${secs(rec.ms)} 秒）` : ''}。`;
        const linked = mode === 'saveAs' ? null : await files.get(rec);
        if (linked) {
            try {
                await writeHandle(linked, blob);
                toastMain(`已更新世界文件「${linked.name}」（${APP_VER}）：${tail}`, 6500);
                renderFileInfo();
                return true;
            }
            catch (e: any) {
                if (e.name === 'AbortError')
                    return false;
                toastMain('原位置写不进去（' + (e.message || e.name) + '），请重新选择保存位置');
            }
        }
        const safeName = safeWorldFileName(rec.name);
        if (canPick() && typeof window.showSaveFilePicker === 'function') {
            try {
                const h = await window.showSaveFilePicker({ suggestedName: `${safeName}.planet.zip`, types: FILE_TYPES, id: 'planet-world' });
                await writeHandle(h, blob);
                await files.set(rec, h);
                renderFileInfo();
                toastMain(`已保存到你选的位置「${h.name}」（${APP_VER}）：${tail}本次打开期间，再次保存会直接更新这个文件。`, 7000);
                return true;
            }
            catch (e: unknown) {
                if (e instanceof Error && e.name === 'AbortError') {
                    toastMain('已取消保存。');
                    return false;
                }
                if (e instanceof Error && e.name === 'QuotaExceededError') {
                    toastMain('保存失败。空间不足，请更换位置或释放空间。', 8000);
                    return false;
                }
                if (e instanceof Error && (e.name === 'SecurityError' || e.name === 'NotSupportedError')) {
                    download(blob, safeName);
                    toastMain(`无法选择位置，已请求下载世界配方。${tail}`, 8000);
                    return true;
                }
                toastMain('保存失败。' + (e instanceof Error && e.name === 'NotAllowedError'
                    ? '未获准写入，请另选位置。' : e instanceof Error ? e.message : String(e)), 8000);
                return false;
            }
        }
        download(blob, safeName);
        if (!G.AndroidDownload)
            toastMain(`已请求下载世界配方（${APP_VER}）。${tail}`, 7000);
        return true;
    }
    function download(blob: Blob, name: string): void { const a = document.createElement('a'); const url = URL.createObjectURL(blob); a.href = url; a.download = `${safeWorldFileName(name)}.planet.zip`; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 120000); }
    function downloadFile(blob: Blob, fileName: string): void { const a = document.createElement('a'); const url = URL.createObjectURL(blob); a.href = url; a.download = fileName; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 120000); }
    // ---------- 完整世界数据包：收集、估算、打包与免推演导入 ----------
    interface PackPhotoEntry {
        id: string;
        blob: Blob;
        mime: string;
    }
    interface PackAssetEntry {
        hash: string;
        mime: string;
        blob: Blob;
    }
    interface PackCityLayoutEntry {
        worldId: string;
        cityId: string;
        record: unknown;
    }
    interface PackEstimateInfo {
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
    function bytesToBase64Pack(bytes: Uint8Array): string {
        const chunks: string[] = [];
        for (let i = 0; i < bytes.length; i += 0x8000) {
            const end = Math.min(i + 0x8000, bytes.length);
            let part = '';
            for (let j = i; j < end; j++) part += String.fromCharCode(bytes[j]);
            chunks.push(part);
        }
        return btoa(chunks.join(''));
    }
    function sniffImageMime(bytes: Uint8Array, fallback?: string): string {
        if (fallback && /^image\/(webp|png|jpeg|jpg|bmp|gif)$/i.test(fallback)) {
            return fallback.toLowerCase() === 'image/jpg' ? 'image/jpeg' : fallback.toLowerCase();
        }
        if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
            && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
            return 'image/webp';
        }
        if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
            return 'image/png';
        }
        if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
            return 'image/jpeg';
        }
        return 'image/webp';
    }
    function dataUrlToPackPhoto(id: string, dataUrl: string): PackPhotoEntry {
        const m = /^data:([^;,]+);base64,(.+)$/.exec(String(dataUrl || ''));
        if (!m) throw new Error(`照片「${id}」格式异常，无法打包进完整世界数据包`);
        const mime = m[1].trim().toLowerCase();
        const bin = atob(m[2]);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return { id, mime, blob: new Blob([bytes], { type: mime }) };
    }
    async function packPhotoToDataUrl(photo: { id: string; blob: Blob; mime?: string }): Promise<string> {
        const bytes = new Uint8Array(await photo.blob.arrayBuffer());
        const mime = sniffImageMime(bytes, photo.mime || photo.blob.type);
        return `data:${mime};base64,${bytesToBase64Pack(bytes)}`;
    }
    function collectStateAssetRefs(st: Record<string, unknown>): Array<{ hash: string; mime: string }> {
        const refs: Array<{ hash: string; mime: string }> = [];
        const pushRef = (asset: unknown) => {
            if (!asset || typeof asset !== 'object') return;
            const obj = asset as Record<string, unknown>;
            if (typeof obj['hash'] === 'string' && typeof obj['mime'] === 'string') {
                refs.push({ hash: obj['hash'], mime: obj['mime'] });
            }
        };
        const ti = st['terrainInput'] as Record<string, unknown> | undefined;
        if (ti && typeof ti === 'object') {
            pushRef(ti['asset']);
            const src = ti['source'] as Record<string, unknown> | undefined;
            if (src && typeof src === 'object') pushRef(src['asset']);
        }
        const cr = st['creation'] as Record<string, unknown> | undefined;
        if (cr && typeof cr === 'object') pushRef(cr['pack']);
        const he = st['humanEdit'] as Record<string, unknown> | undefined;
        if (he && typeof he === 'object') pushRef(he['pack']);
        const byHash = new Map<string, { hash: string; mime: string }>();
        for (const r of refs) if (!byHash.has(r.hash)) byHash.set(r.hash, r);
        return [...byHash.values()];
    }
    async function collectWorldPackAssets(st: Record<string, unknown>): Promise<PackAssetEntry[]> {
        const refs = collectStateAssetRefs(st);
        const out: PackAssetEntry[] = [];
        for (const ref of refs) {
            const blob = await G.WorldAssets.get(ref.hash);
            if (!(blob instanceof Blob)) {
                throw new Error(`世界引用的原始底图或编辑资产缺失（${ref.hash.slice(0, 12)}），无法打包`);
            }
            out.push({ hash: ref.hash, mime: ref.mime, blob });
        }
        return out;
    }
    function snapshotSignatureFor(st: Record<string, unknown>, cfg: Record<string, unknown>): string | undefined {
        if (st['earthReference'] || st['creation'] || st['humanEdit'] || st['terrainInput']) return undefined;
        return [G.Config.encode(st), VER, G.HumanRules.VERSION].join('\0') + '|'
            + [cfg['terrainV'], cfg['soilV'], cfg['climateV'], cfg['histV'], JSON.stringify(cfg['rolls'] || {})].join('|');
    }
    function countEvidenceItems(ev: unknown): number {
        if (!ev || typeof ev !== 'object') return 0;
        const doc = ev as Record<string, unknown>;
        const countOf = (page: unknown): number => {
            if (!page || typeof page !== 'object') return 0;
            const rec = page as Record<string, unknown>;
            if (Array.isArray(rec['items'])) return rec['items'].length;
            if (Array.isArray(rec['nodes'])) return rec['nodes'].length;
            return 0;
        };
        let total = countOf(doc);
        const towns = doc['towns'];
        if (towns && typeof towns === 'object' && !Array.isArray(towns)) {
            for (const sub of Object.values(towns as Record<string, unknown>)) {
                total += countOf(sub);
            }
        }
        return total;
    }
    async function listCurrentCityLayouts(worldKey: string): Promise<PackCityLayoutEntry[]> {
        if (!G.WorldRepository?.listCityLayouts) return [];
        const wid = G.WorldRepository.cityWorldIdForKey(worldKey);
        return await G.WorldRepository.listCityLayouts(wid);
    }
    appMain.estimateWorldPack = async (): Promise<PackEstimateInfo> => {
        if (!appMain.data || !appMain.state) throw new Error('请先创建或打开一个世界');
        const st = appMain.state as Record<string, unknown>;
        const key = String(G.Config.encode(st));
        const rec = recordOf(key);
        const worldName = String(appMain.names?.world || mainDollar('worldName')?.textContent || (appMain.data.stats?.worldName + '星') || '世界').trim();
        const evidence = G.Evidence ? G.Evidence.snapshot() : (rec?.evidence ?? null);
        const markers = G.Evidence ? G.Evidence.markers() : (tools.markers || []);
        const people = Array.isArray(appMain.people) ? appMain.people : [];
        const customLabels = Array.isArray(appMain.customLabels) ? appMain.customLabels : [];
        const names = appMain.names && typeof appMain.names === 'object' ? appMain.names as Record<string, unknown> : {};
        const [workerEstRes, cityLayouts] = await Promise.all([
            call('estimateWorldPack', {}) as Promise<{ data?: { W: number; H: number; hasHistory: boolean; campaignCount: number; estimatedSnapshotBytes: number } | null }>,
            listCurrentCityLayouts(key),
        ]);
        const workerEst = workerEstRes?.data || {
            W: Number(appMain.data.W) || 0,
            H: Number(appMain.data.H) || 0,
            hasHistory: Boolean(appMain.data.info?.hasHistory),
            campaignCount: 0,
            estimatedSnapshotBytes: 0,
        };
        let photoCount = 0;
        let photoBytes = 0;
        let missingPhotoError: string | null = null;
        if (G.Evidence && typeof G.Evidence.photosFor === 'function') {
            try {
                const photoMap = await G.Evidence.photosFor(evidence) as Record<string, string>;
                for (const [id, dataUrl] of Object.entries(photoMap || {})) {
                    const converted = dataUrlToPackPhoto(id, dataUrl);
                    photoCount++;
                    photoBytes += converted.blob.size;
                }
            } catch (err: unknown) {
                missingPhotoError = err instanceof Error ? err.message : String(err);
            }
        }
        let cityLayoutBytes = 0;
        for (const c of cityLayouts) {
            try { cityLayoutBytes += JSON.stringify(c.record).length; } catch { /* 忽略估算误差 */ }
        }
        let assetCount = 0, missingAssetCount = 0;
        let assetBytes = 0;
        for (const ref of collectStateAssetRefs(st)) {
            assetCount++;
            try {
                const blob = await G.WorldAssets.get(ref.hash);
                if (blob instanceof Blob) assetBytes += blob.size;
                else missingAssetCount++;
            } catch { missingAssetCount++; }
        }
        const estimatedTotalBytes = workerEst.estimatedSnapshotBytes + photoBytes + assetBytes + Math.round(cityLayoutBytes * 0.35);
        return {
            worldName,
            W: workerEst.W,
            H: workerEst.H,
            hasHistory: workerEst.hasHistory,
            campaignCount: workerEst.campaignCount,
            peopleCount: people.length,
            markerCount: Array.isArray(markers) ? markers.length : 0,
            nameCount: Object.keys(names).length,
            customLabelCount: customLabels.length,
            evidenceItemCount: countEvidenceItems(evidence),
            photoCount,
            photoBytes,
            missingPhotoError,
            cityLayoutCount: cityLayouts.length,
            cityLayoutBytes,
            assetCount,
            missingAssetCount,
            assetBytes,
            estimatedSnapshotBytes: workerEst.estimatedSnapshotBytes,
            estimatedTotalBytes,
        };
    };
    appMain.exportWorldPack = async (onProgressCb?: (stage: string, fraction: number) => void): Promise<{ blob: Blob; suggestedName: string; stats: PackEstimateInfo }> => {
        if (!appMain.data || !appMain.state) throw new Error('请先创建或打开一个世界');
        if (pendingGeneration) throw new Error('当前世界仍在推演，请等待完成');
        onProgressCb?.('数据包 · 收集覆盖层、照片与城图', 0.02);
        if (G.Evidence && typeof G.Evidence.flush === 'function') G.Evidence.flush();
        const savedRec = await saveWorld(true) as Record<string, unknown> | undefined;
        const st = JSON.parse(JSON.stringify(appMain.state)) as Record<string, unknown>;
        const key = String(G.Config.encode(st));
        const cfg = G.Config.toCfg(st) as Record<string, unknown>;
        const signature = snapshotSignatureFor(st, cfg) ?? [key, VER, G.HumanRules.VERSION].join('\0');
        const evidence = G.Evidence ? G.Evidence.snapshot() : (savedRec?.['evidence'] ?? null);
        const markers = G.Evidence ? G.Evidence.markers() : (tools.markers || []);
        const people = Array.isArray(appMain.people) ? appMain.people : [];
        const names = appMain.names && typeof appMain.names === 'object' ? { ...(appMain.names as Record<string, unknown>) } : {};
        const customLabels = Array.isArray(appMain.customLabels) ? appMain.customLabels : [];
        // 照片口径与旧导出完全一致：文档引用的照片有任何缺失即停止导出并列出缺失编号，避免生成残包。
        const photoMap = G.Evidence && typeof G.Evidence.photosFor === 'function'
            ? (await G.Evidence.photosFor(evidence) as Record<string, string>)
            : {};
        const photos: PackPhotoEntry[] = [];
        for (const id of Object.keys(photoMap || {}).sort()) {
            photos.push(dataUrlToPackPhoto(id, photoMap[id]));
        }
        const [cityLayouts, assets] = await Promise.all([
            listCurrentCityLayouts(key),
            collectWorldPackAssets(st),
        ]);
        const worldName = String(names['world'] || savedRec?.['name'] || mainDollar('worldName')?.textContent || (appMain.data.stats?.worldName + '星') || '世界').trim();
        const meta = {
            engineVersion: VER,
            rulesVersion: String(G.HumanRules.VERSION),
            signature,
            state: st,
            assets,
            name: worldName,
            summary: typeof savedRec?.['summary'] === 'string' ? savedRec['summary'] : '',
            created: typeof savedRec?.['created'] === 'number' ? savedRec['created'] : Date.now(),
            ms: appMain.data.info?.ms ?? null,
            builtin: Boolean(appMain.isBuiltinEarth?.()),
            worldKey: key,
        };
        const overlays = {
            people,
            markers: Array.isArray(markers) ? markers : [],
            names,
            customLabels,
            evidence: evidence ?? null,
            photos,
        };
        const res = await call('exportWorldPack', { meta, cityLayouts, overlays }, (stage, f) => {
            onProgressCb?.(stage, 0.05 + 0.95 * Math.max(0, Math.min(1, f)));
        }) as { blob?: Blob };
        if (!(res?.blob instanceof Blob)) throw new Error('打包线程未返回有效的数据包');
        const stats = await appMain.estimateWorldPack().catch(() => ({
            worldName, W: Number(appMain.data.W) || 0, H: Number(appMain.data.H) || 0, hasHistory: Boolean(appMain.data.info?.hasHistory),
            campaignCount: 0, peopleCount: people.length, markerCount: overlays.markers.length, nameCount: Object.keys(names).length,
            customLabelCount: customLabels.length, evidenceItemCount: countEvidenceItems(evidence), photoCount: photos.length,
            photoBytes: photos.reduce((s, p) => s + p.blob.size, 0), missingPhotoError: null,
            cityLayoutCount: cityLayouts.length, cityLayoutBytes: 0, assetCount: assets.length, missingAssetCount: 0,
            assetBytes: assets.reduce((s, a) => s + a.blob.size, 0), estimatedSnapshotBytes: 0, estimatedTotalBytes: res.blob!.size,
        }));
        return { blob: res.blob, suggestedName: `${safeWorldFileName(worldName)}.planet-pack.zip`, stats };
    };
    appMain.saveWorldPackFile = async (source: Blob | (() => Promise<Blob>), suggestedName: string): Promise<{ saved: boolean; cancelled?: boolean; fileName: string; picked: boolean }> => {
        const fileName = typeof source !== 'function' && suggestedName.endsWith('.zip') ? suggestedName : `${safeWorldFileName(suggestedName)}.planet-pack.zip`;
        const build = () => typeof source === 'function' ? source() : source;
        if (canPick() && typeof window.showSaveFilePicker === 'function') {
            // 文件选择依赖当前点击的临时授权，必须早于耗时的快照生成。
            let handle: Awaited<ReturnType<typeof window.showSaveFilePicker>>;
            try {
                handle = await window.showSaveFilePicker({
                    suggestedName: fileName,
                    types: [{ description: '星球推演完整世界数据包', accept: { 'application/zip': ['.zip'] } }],
                    id: 'planet-world-pack',
                });
            } catch (e: unknown) {
                if (e instanceof Error && e.name === 'AbortError') {
                    return { saved: false, cancelled: true, fileName, picked: false };
                }
                if (e instanceof Error && (e.name === 'NotAllowedError' || e.name === 'SecurityError'))
                    throw new Error('未获准写入，请选择可写位置后重试。');
                throw e;
            }
            const blob = await build();
            try {
                await writeHandle(handle, blob);
                return { saved: true, fileName: handle.name || fileName, picked: true };
            } catch (e: unknown) {
                if (e instanceof Error && (e.name === 'NotAllowedError' || e.name === 'SecurityError'))
                    throw new Error('未获准写入，请选择可写位置后重试。');
                if (e instanceof Error && e.name === 'QuotaExceededError')
                    throw new Error('保存空间不足，请释放空间或更换位置。');
                throw e;
            }
        }
        downloadFile(await build(), fileName);
        return { saved: true, fileName, picked: false };
    };
    // 各处显示“已关联的世界文件”
    async function fileInfo(key: unknown): Promise<string> { const h = await files.get(key); return h ? h.name : ''; }
    function renderFileInfo() {
        document.querySelectorAll('[data-fileinfo]').forEach(async (el: any) => { const n = await fileInfo(el.dataset.filever || el.dataset.fileinfo); el.hidden = !n; if (n)
            el.querySelector('b')!.textContent = n; });
        const cur = appMain.state ? G.Config.encode(appMain.state) : null, mi = mainDollar('menuFile');
        if (mi) {
            if (!cur)
                mi.textContent = '设置 + 改名 + 标记，重新推演局部河床';
            else
                fileInfo(cur).then((n: any) => { mi.textContent = n ? `更新「${n}」` : canPick() ? '首次保存时选择位置' : '设置 + 改名 + 标记，重新推演局部河床'; });
        }
    }
    appMain.renderFileInfo = renderFileInfo;
    // 导入：能拿到文件句柄时（showOpenFilePicker）关联保存位置。
    async function pickImport() {
        if (typeof window.showOpenFilePicker === 'function') {
            try {
                const [h] = await window.showOpenFilePicker({ types: FILE_TYPES, id: 'planet-world' });
                if (h)
                    importWorld(await h.getFile(), h);
                return;
            }
            catch (e: any) {
                if (e.name === 'AbortError')
                    return;
            }
        }
        mainDollar('importFile').click();
    }
    function bindPersonToWorld(person: any, key: any) {
        return G.Life.validateRecord({ ...person, worldKey: key, request: person.request ? { ...person.request, worldKey: key } : person.request }, key);
    }
    function recordSummaryMain(rec: RepoRecord): string {
        const st = rec.state as { seed?: number } | undefined;
        const when = Number(rec['updated'] || rec.created);
        const date = when ? new Date(when).toLocaleString('zh-CN', { hour12: false }) : '时间未知';
        return `「${String(rec['name'] || '世界')}」 · 种子 ${st?.seed ?? '未知'} · ${date} · 记录 ${formatOrphanBytesMain(new Blob([JSON.stringify(rec)]).size)}`;
    }
    function confirmWorldDeletion(list: RepoRecord[], target: RepoRecord): boolean {
        const plan: RepoDeletionPlan | undefined = G.WorldRepository?.planDeletion(list, target, readDraftLinksMain());
        const active = appMain.state && G.Config.encode(appMain.state) === target.key;
        const assets = plan ? `将清理专属原图 ${plan.assetHashes.length} 项、照片 ${plan.photoIds.length} 项、草稿 ${plan.draftIds.length} 项，以及该世界的快照与城市布局。共享原图 ${plan.sharedAssetHashes.length} 项、共享照片 ${plan.sharedPhotoIds.length} 项会保留。`
            : '删除世界记录，保留已导出的文件。';
        return confirm(`删除${active ? '当前世界' : '本机世界'} ${recordSummaryMain(target)}？\n\n${assets}\n\n本机删除不可撤销。已导出的文件不会被删除，可重新导入。无引用数据需另行检查。`);
    }
    function reviewDialog(title: string, lines: string[]): HTMLDialogElement {
        const dlg = document.createElement('dialog');
        dlg.className = 'daylight-import save-review';
        dlg.setAttribute('aria-label', title);
        const heading = document.createElement('h2');
        heading.textContent = title;
        dlg.append(heading);
        for (const line of lines) {
            const paragraph = document.createElement('p');
            paragraph.textContent = line;
            dlg.append(paragraph);
        }
        dlg.addEventListener('close', () => dlg.remove(), { once: true });
        document.body.append(dlg);
        return dlg;
    }
    function reviewButton(label: string, primary = false): HTMLButtonElement {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = primary ? 'btn primary' : 'btn ghost';
        button.textContent = label;
        return button;
    }
    async function resolveWorldImport(file: File, key: string, name: string, seed: unknown, created: unknown): Promise<string | null> {
        const records: RepoRecord[] = loadSaved();
        const existing: RepoRecord | undefined = recordOf(key, records);
        const matching = existing || records.find(r => r['name'] === name);
        if (!matching || (matching.builtin && !matching['updated'])) return name;
        const used = new Set(records.map(r => r['name']));
        let copyName = name + '（副本）';
        for (let i = 2; used.has(copyName); i++) copyName = name + '（副本 ' + i + '）';
        const same = Boolean(existing);
        const time = Number(created) || file.lastModified;
        const dialog = reviewDialog(same ? '同一世界已存在' : '发现同名世界', [
            '本机 · ' + recordSummaryMain(matching),
            `导入 · 「${name}」 · 种子 ${seed} · ${new Date(time).toLocaleString('zh-CN', { hour12: false })} · 文件 ${formatOrphanBytesMain(file.size)}`,
            same ? '相同设定与版本共用本机存档。可先下载原档配方副本，包含设定与标记。城图和快照请先从原世界导出完整包。替换本机记录后无法撤销。'
                : `设定不同，将另存为「${copyName}」，保留原档。`
        ]);
        const actions = document.createElement('div');
        const cancel = reviewButton('取消导入'), proceed = reviewButton(same ? '替换本机记录' : '另存副本', !same);
        cancel.onclick = () => dialog.close();
        actions.append(cancel);
        if (same) {
            const backup = reviewButton('下载原档配方副本', true);
            backup.autofocus = true;
            const result = document.createElement('p');
            result.setAttribute('role', 'status');
            dialog.append(result);
            backup.onclick = async () => {
                backup.disabled = proceed.disabled = true;
                try {
                    const data = await worldFile(matching, {});
                    if (dialog.open) {
                        download(data.blob, String(matching['name']) + '（副本）');
                        result.textContent = '已请求下载。请核对副本后再决定是否替换。';
                    }
                } catch (err: unknown) {
                    result.textContent = '备份失败。' + (err instanceof Error ? err.message : String(err));
                } finally { backup.disabled = proceed.disabled = false; }
            };
            actions.append(backup);
        } else proceed.autofocus = true;
        proceed.onclick = () => {
            if (!same || confirm(`确认用导入文件替换「${String(matching['name'])}」？原记录上的个人修改将被覆盖。`))
                dialog.close('continue');
        };
        actions.append(proceed);
        dialog.append(actions);
        const revision: number | null = G.WorldStore.cleanupRevision();
        dialog.showModal();
        return new Promise(resolve => dialog.addEventListener('close', () => {
            if (dialog.returnValue !== 'continue') return resolve(null);
            if (revision === null || revision !== G.WorldStore.cleanupRevision()) {
                toastMain('存档已变化，已取消导入。请重新选择文件。', 6000);
                return resolve(null);
            }
            resolve(same ? name : copyName);
        }, { once: true }));
    }
    function offerRetryMain(title: string, lines: string[], primary: string, cancel: string, replace?: (file: File) => void): Promise<boolean> {
        return new Promise(resolve => {
            const dlg = reviewDialog(title, lines);
            const actions = document.createElement('div');
            const exit = reviewButton(cancel), retry = reviewButton(primary, true);
            exit.onclick = () => dlg.close();
            retry.onclick = () => dlg.close('retry');
            actions.append(exit);
            if (replace) {
                const other = reviewButton('换一个文件');
                const file = document.createElement('input');
                file.type = 'file';
                file.accept = '.zip,application/zip';
                file.hidden = true;
                other.onclick = () => file.click();
                file.onchange = () => {
                    const next = file.files?.[0];
                    if (!next) return;
                    dlg.close('replace');
                    replace(next);
                };
                actions.append(other, file);
            }
            actions.append(retry);
            dlg.append(actions);
            dlg.addEventListener('close', () => {
                if (replace && !dlg.returnValue) cancelImportMain();
                resolve(dlg.returnValue === 'retry');
            }, { once: true });
            dlg.showModal();
        });
    }
    function reportImportFailureMain(file: File, error: unknown, handle?: unknown): void {
        const message = error instanceof Error ? error.message : String(error);
        void offerRetryMain('导入失败 · ' + file.name, [message,
            '已保留本次选择和原存档。临时读取失败可直接重试，文件损坏请换用完整备份。'],
            '重试此文件', '取消导入', next => void importWorld(next)).then(retry => {
                if (retry) void importWorld(file, handle);
            });
    }
    function cancelImportMain(): void { window.dispatchEvent(new Event('planet-import-cancel')); }
    const receiptItems = [
        ['peopleCount', '人物'], ['markerCount', '标记'], ['nameCount', '改名'], ['customLabelCount', '嵌字'],
        ['evidenceItemCount', '标签'], ['photoCount', '照片'], ['cityLayoutCount', '城图'], ['assetCount', '原图与底稿']
    ] as const;
    type PackReceipt = Pick<PackEstimateInfo, (typeof receiptItems)[number][0]> & {
        layouts: PackCityLayoutEntry[];
        committed: Promise<unknown>;
    };
    const packReceipts = new WeakMap<Record<string, unknown>, PackReceipt>();
    async function verifyImportedPack(imported: Record<string, unknown>, stored: boolean): Promise<void> {
        const expected = packReceipts.get(imported);
        if (!expected) return;
        packReceipts.delete(imported);
        const data = appMain.data, errors: string[] = [];
        const lines = [`「${String(imported['name'])}」 · 快照 ${data.W} × ${data.H} · 免推演装载`];
        if (!stored) errors.push('本机保存失败，请另存完整数据包。');
        const rec = recordOf(imported['key']);
        const versions = `引擎 ${imported['engineVersion']} · 规则 ${imported['rulesVersion']}`;
        if (rec?.engineVersion === imported['engineVersion'] && rec?.rulesVersion === imported['rulesVersion'])
            lines.push(versions + ' · 版本一致');
        else errors.push(versions + ' · 未能确认本机存档版本。');
        try {
            const actual: PackEstimateInfo = await appMain.estimateWorldPack();
            if (actual.missingAssetCount) errors.push(`${actual.missingAssetCount} 项原图或底稿无法读取。`);
            if (actual.missingPhotoError) errors.push('照片无法读取。' + actual.missingPhotoError);
            const counts = receiptItems.map(([key, label]) => {
                const count = key === 'assetCount' ? actual.assetCount - actual.missingAssetCount : actual[key];
                if (count !== expected[key]) errors.push(`${label}数量不一致。`);
                return `${label} ${count}/${expected[key]}`;
            });
            lines.push('本机读取数 / 包内数', counts.slice(0, 4).join(' · '), counts.slice(4).join(' · '));
        } catch (err: unknown) {
            errors.push('无法完成逐项核对。' + (err instanceof Error ? err.message : String(err)));
        }
        if (appMain.data !== data) return;
        const dialog = reviewDialog(errors.length ? '数据包有待核对的项目' : '数据包已载入并核对', [...lines, ...errors]);
        const close = reviewButton('返回地图', true);
        close.onclick = () => dialog.close();
        dialog.append(close);
        dialog.showModal();
    }
    async function importWorldPack(fileObj: File): Promise<void> {
        if (pendingGeneration) {
            toastMain('当前世界仍在推演，请等待完成');
            return;
        }
        let stagedToken = 0;
        const importJob: { state: Record<string, unknown> | null; cfg: unknown; earthGeography: unknown; opts: unknown } = {
            state: { worldName: fileObj.name || '世界数据包' }, cfg: null, earthGeography: null, opts: null,
        };
        try {
            G.Timeline?.cancelLoading?.();
            if (G.Evidence && typeof G.Evidence.flush === 'function') G.Evidence.flush();
            if (G.City) G.City.close();
            mainDollar('savedPanel').hidden = true;
            G.Wizard.close();
            G.Home.hide();
            mainDollar('libPage').hidden = true;
            pendingGeneration = importJob;
            showTaskMain(fileObj.name || '世界数据包', null, '导入完整包');
            progMax = 0;
            funKey = 'restore';
            const actions = mainDollar('generationErrorActions');
            if (actions) {
                actions.hidden = true;
                actions.style.display = 'none';
            }
            const note = mainDollar('progNote');
            if (note) {
                note.hidden = true;
                note.textContent = '';
            }
            mainDollar('terrainPreviewWrap').hidden = true;
            mainDollar('spinGlobe').hidden = false;
            mainDollar('progress').querySelector('.progress-card')!.classList.remove('has-terrain-preview');
            mainDollar('progTitle').textContent = '正在导入完整世界数据包';
            mainDollar('progTitle').style.opacity = '1';
            mainDollar('progBar').style.width = '0%';
            mainDollar('progStage').textContent = '数据包 · 解压与逐块校验…';
            mainDollar('progress').hidden = false;
            G.Home.setJob({ name: fileObj.name || '世界数据包', seed: null, stage: '数据包 · 解压与逐块校验', f: 0 });
            spinT = performance.now();
            spinGlobe(importJob);

            const decoded = await call('decodeWorldPack', {
                file: fileObj,
                engineVersion: VER,
                rulesVersion: String(G.HumanRules.VERSION),
            }, (stage, f) => {
                onProgress({ stage, f: Math.min(0.75, (Number(f) || 0) * 0.75) });
            }) as {
                token: number;
                manifest: { engineVersion: string; rulesVersion: string; signature: string | null };
                state: Record<string, unknown> | null;
                record: { name?: string; summary?: string; created?: number; ms?: number | null; builtin?: boolean; worldKey?: string } | null;
                cityLayouts: PackCityLayoutEntry[];
                overlays: {
                    people: unknown[];
                    markers: unknown[];
                    names: Record<string, unknown>;
                    customLabels: unknown[];
                    evidence: unknown;
                    photos: { id: string; blob: Blob; mime?: string }[];
                } | null;
                assets: PackAssetEntry[];
            };
            stagedToken = decoded.token;
            if (!decoded.state || typeof decoded.state !== 'object' || Array.isArray(decoded.state)) {
                throw new Error('此完整世界数据包缺少世界设定，无法导入');
            }
            await Promise.all([G.Home.loadBuiltin(), G.RelLib.load()]);
            const st = decoded.state;
            G.Config.validateState(st);
            const key = String(G.Config.encode(st));

            const overlays = decoded.overlays;
            const rawPeople = Array.isArray(overlays?.people) ? [...overlays.people] : [];
            if (rawPeople.length > 10000) throw new Error('人物数量超过本版存档上限');
            const seenPeopleIds = new Set<string>();
            for (let i = 0; i < rawPeople.length; i++) {
                const validated = G.Life.validateRecord(rawPeople[i], key);
                if (seenPeopleIds.has(validated.id)) throw new Error('人物编号重复');
                seenPeopleIds.add(validated.id);
                rawPeople[i] = validated;
            }

            const incoming = String(overlays?.names?.['world'] || decoded.record?.name || '导入的世界');
            Object.assign(mainDollar('progress').dataset, { name: incoming, seed: String(st['seed'] ?? '') });
            const worldName = await resolveWorldImport(fileObj, key, incoming, st['seed'], decoded.record?.created);
            if (worldName === null) throw new DOMException('已取消导入', 'AbortError');
            const layouts: PackCityLayoutEntry[] = [];
            if (decoded.cityLayouts?.length) {
                if (!G.WorldRepository?.putCityLayouts) throw new Error('无法访问城市布局库，未导入数据包。');
                const worldId = G.WorldRepository.cityWorldIdForKey(key);
                const ids = new Set<string>();
                for (const { cityId, record } of decoded.cityLayouts) {
                    if (!cityId || ids.has(cityId) || !record || typeof record !== 'object' || Array.isArray(record))
                        throw new Error('数据包中存在无效或重复的城图布局。');
                    ids.add(cityId);
                    layouts.push({ worldId, cityId, record });
                }
            }
            onProgress({ stage: '数据包 · 写入原图与照片，暂存城图布局', f: 0.8 });
            for (const asset of decoded.assets || []) {
                if (asset && asset.blob instanceof Blob && typeof asset.hash === 'string') {
                    await G.WorldAssets.put(asset.blob, asset.hash);
                }
            }
            const evidenceDoc = overlays?.evidence && typeof overlays.evidence === 'object' && (overlays.evidence as Record<string, unknown>)['v'] === 1
                ? overlays.evidence
                : null;
            if (G.Evidence && overlays) {
                const photoMap: Record<string, string> = {};
                for (const photo of overlays.photos || []) {
                    photoMap[photo.id] = await packPhotoToDataUrl(photo);
                }
                if (Object.keys(photoMap).length > 0 || evidenceDoc) {
                    await G.Evidence.importPhotos(photoMap, evidenceDoc);
                }
            }
            const earthReference = st['earthReference'] ? await G.BuiltinEarth.load() : undefined;
            const cfg = G.Config.toCfg(st) as Record<string, unknown>;
            const namesObj = overlays?.names && typeof overlays.names === 'object' && !Array.isArray(overlays.names)
                ? overlays.names
                : {};
            if (worldName !== incoming) namesObj['world'] = worldName;
            const importedRecord = {
                key,
                engineVersion: decoded.manifest.engineVersion,
                rulesVersion: decoded.manifest.rulesVersion,
                state: st,
                names: namesObj,
                markers: Array.isArray(overlays?.markers) ? overlays.markers : [],
                customLabels: G.Inscribe ? G.Inscribe.normalizeList(overlays?.customLabels) : (Array.isArray(overlays?.customLabels) ? overlays.customLabels : []),
                evidence: evidenceDoc,
                people: rawPeople,
                name: worldName,
                created: typeof decoded.record?.created === 'number' ? decoded.record.created : Date.now(),
                updated: Date.now(),
                thumb: '',
                summary: typeof decoded.record?.summary === 'string' ? decoded.record.summary : '',
                ms: decoded.record?.ms ?? null,
                ver: decoded.manifest.engineVersion,
            };
            const counts = {
                peopleCount: rawPeople.length, markerCount: overlays?.markers?.length || 0,
                nameCount: Object.keys(namesObj).length, customLabelCount: overlays?.customLabels?.length || 0,
                evidenceItemCount: countEvidenceItems(overlays?.evidence), photoCount: overlays?.photos?.length || 0,
                cityLayoutCount: layouts.length, assetCount: decoded.assets?.length || 0
            };
            mainDollar('progress').dataset.name = worldName;
            importJob.state = st;
            importJob.cfg = cfg;
            importJob.earthGeography = earthReference;
            importJob.opts = { importedRecord };
            genCfg = cfg;
            map.cancelTiles();

            const editRef = (st['humanEdit'] as { partial?: boolean } | undefined)?.partial ? st['humanEdit'] : undefined;
            const earthCacheKey = st['earthReference'] ? G.Config.encode({ ...st, earthReference: false, soloRolls: {}, humanEdit: editRef }) : undefined;
            const snapshotSignature = snapshotSignatureFor(st, cfg);

            onProgress({ stage: '数据包 · 免推演装载世界', f: 0.9 });
            const tokenToCommit = stagedToken;
            stagedToken = 0;
            const committed: Promise<unknown> = call('commitWorldPack', {
                token: tokenToCommit,
                cfg,
                earthReference,
                earthCacheKey,
                snapshotSignature,
            });
            packReceipts.set(importedRecord, { ...counts, layouts, committed });
            await committed;
        } catch (err: unknown) {
            if (stagedToken) {
                call('discardWorldPack', { token: stagedToken }).catch(() => {});
                stagedToken = 0;
            }
            if (pendingGeneration === importJob) pendingGeneration = null;
            G.Home.setJob(null);
            mainDollar('progress').hidden = true;
            if (!appMain.data) G.Home.show();
            if (err instanceof DOMException && err.name === 'AbortError') return cancelImportMain();
            reportImportFailureMain(fileObj, err);
        }
    }
    async function importWorld(fileObj: any, handle?: any) {
        try {
            const schema = typeof G.WorldPackage?.peekSchema === 'function'
                ? await G.WorldPackage.peekSchema(fileObj)
                : null;
            if (schema === 'planet-world-pack') {
                await importWorldPack(fileObj);
                return;
            }
            const f = await G.WorldPackage.decode(fileObj, { engineVersion: VER, rulesVersion: G.HumanRules.VERSION, validateState: G.Config.validateState, validatePeople: (people: any, state: any, upgradedFrom: any) => {
                    if (people.length > 10000)
                        throw new Error('人物数量超过本版存档上限');
                    const ids = new Set(), key = G.Config.encode(state);
                    const sourceKey = upgradedFrom ? people[0]?.worldKey : key;
                    for (let i: any = 0; i < people.length; i++) {
                        const person = people[i];
                        if (upgradedFrom && (!sourceKey || person?.worldKey !== sourceKey))
                            throw new Error('人物的世界归属与旧存档不一致');
                        const validated = upgradedFrom ? bindPersonToWorld(person, key) : G.Life.validateRecord(person, key);
                        if (ids.has(validated.id))
                            throw new Error('人物编号重复');
                        ids.add(validated.id);
                        people[i] = validated;
                    }
                }, assets: G.WorldAssets, decodeEarth: G.BuiltinEarth.decode });
            if (pendingGeneration) return toastMain('当前世界仍在推演，请等待完成');
            if (f.earthReference) {
                const earth = recordOf(G.BuiltinEarth.record.key);
                mainDollar('savedPanel').hidden = true;
                G.Wizard.close();
                await generate(stateOf(earth), { name: earth.name }, undefined, { earthReference: f.earthReference, earthArchive: fileObj });
                return;
            }
            const st = f.state, key = G.Config.encode(st), incoming = f.names?.world || f.name || '导入的世界';
            const name = await resolveWorldImport(fileObj, key, incoming, st.seed, f.created);
            if (name === null) return cancelImportMain();
            if (name !== incoming) f.names = { ...f.names, world: name };
            const terrainRaster = st.terrainInput && !st.creation ? await G.MapImport.prepare(st.terrainInput) : undefined;
            if (G.Evidence && f.evidencePhotos && typeof f.evidencePhotos === 'object' && !Array.isArray(f.evidencePhotos)) {
                await G.Evidence.importPhotos(f.evidencePhotos, f.evidence);
            }
            const importedRecord = { key, engineVersion: f.engineVersion, rulesVersion: f.rulesVersion, state: st, names: f.names || {}, markers: f.markers || [], customLabels: G.Inscribe ? G.Inscribe.normalizeList(f.customLabels) : (f.customLabels || []), evidence: f.evidence && f.evidence.v === 1 ? f.evidence : null, people: f.people, name, created: f.created || Date.now(), updated: Date.now(), thumb: '', summary: f.summary || '', ms: f.ms || null, ver: f.engineVersion };
            // 推演未成功前，保留同键旧世界和原来的文件关联；失败重试复用此次导入参数。
            const options: any = { importedRecord, importHandle: f.upgradedFrom ? null : handle };
            if (st.earthReference) Object.assign(options, { earthReference: f.earthData, earthArchive: f.earthArchive });
            mainDollar('savedPanel').hidden = true;
            G.Wizard.close();
            await generate(st, { name, ms: f.ms, upgradedFrom: f.upgradedFrom }, terrainRaster, options);
        }
        catch (e: unknown) {
            reportImportFailureMain(fileObj, e, handle);
        }
    }
    function readDraftLinksMain(): Record<string, string> {
        try {
            const key = 'planet-creation-world-drafts-v1';
            const repo = G.WorldRepository;
            const raw: unknown = JSON.parse((repo?.desktop ? repo.draftMeta(key) : (window.PlanetPreferences ?? localStorage).getItem(key)) || '{}');
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
            const out: Record<string, string> = {};
            for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
                if (typeof v === 'string') out[k] = v;
            }
            return out;
        } catch {
            return {};
        }
    }
    function formatOrphanBytesMain(bytes: number): string {
        if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
        if (bytes < 1024) return `${Math.round(bytes)} B`;
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
        return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
    }
    interface OrphanSummaryMain {
        contents: string[];
        photos: string[];
        drafts: string[];
        totalCount: number;
        totalBytes: number;
    }
    let lastOrphanReportMain: OrphanSummaryMain | null = null;
    async function scanOrphansQuietly(): Promise<OrphanSummaryMain | null> {
        if (!G.WorldRepository?.scanOrphans) return null;
        try {
            const report: OrphanSummaryMain = await G.WorldRepository.scanOrphans(cleanupRecords(), readDraftLinksMain(), { protectDrafts: true });
            lastOrphanReportMain = report;
            if (report.totalCount > 0) {
                console.info(`[WorldRepository] 启动静默扫描：发现 ${report.totalCount} 项无引用数据（原图 ${report.contents.length}、照片 ${report.photos.length}、草稿 ${report.drafts.length}，预计可回收 ${formatOrphanBytesMain(report.totalBytes)}），未自动删除。`);
            } else {
                console.info('[WorldRepository] 启动静默扫描：未发现无引用数据。');
            }
            G.Home?.setOrphanSummary?.(report);
            if (!mainDollar('savedPanel').hidden) renderSaved();
            return report;
        } catch (err: unknown) {
            console.warn('[WorldRepository] 启动静默扫描失败：', err);
            return null;
        }
    }
    type CleanupInfoMain = { message: string; count: number };
    function cleanupRecords(): RepoRecord[] {
        const records: RepoRecord[] = [...loadSaved()];
        if (appMain.data && appMain.state) records.push({ state: appMain.state, evidence: G.Evidence?.snapshot?.() });
        return records;
    }
    let cleanupPreview: { revision: number; report: OrphanSummaryMain } | null = null;
    async function reviewOrphansMain(apply: boolean): Promise<CleanupInfoMain> {
        if (!G.WorldRepository?.scanOrphans || !G.WorldRepository?.purgeOrphans)
            throw new Error('当前环境无法检查无引用数据。');
        const revision: number | null = G.WorldStore.cleanupRevision();
        const check = () => {
            if (pendingGeneration || revision === null || revision !== G.WorldStore.cleanupRevision())
                throw new Error('世界正在保存或存档已变化，清理暂停。请稍后重新检查。');
        };
        const scan = (): Promise<OrphanSummaryMain> => G.WorldRepository.scanOrphans(cleanupRecords(), readDraftLinksMain(), { protectDrafts: true });
        const update = (report: OrphanSummaryMain) => {
            lastOrphanReportMain = report;
            G.Home?.setOrphanSummary?.(report);
            if (!mainDollar('savedPanel').hidden) renderSaved();
        };
        check();
        if (!apply) {
            cleanupPreview = null;
            const report = await scan();
            check();
            update(report);
            if (report.totalCount && revision !== null) cleanupPreview = { revision, report };
            const summary = report.totalCount
                ? `未引用原图 ${report.contents.length} 项、照片 ${report.photos.length} 项，预计释放 ${formatOrphanBytesMain(report.totalBytes)}。确认后将重新核对引用，删除后不可撤销。`
                : '没有可清理的无引用原图或照片。';
            return { count: report.totalCount, message: summary + ' 已排除当前地图、所有已存世界引用的资源和创作草稿。' };
        }
        const preview = cleanupPreview;
        cleanupPreview = null;
        if (!preview || preview.revision !== revision) throw new Error('存档有变化，请重新检查后再清理。');
        return G.WorldStore.withCleanupLock(async (): Promise<CleanupInfoMain> => {
            check();
            await G.WorldRepository.purgeOrphans(cleanupRecords(), readDraftLinksMain(), { protectDrafts: true, preview: preview.report, check });
            check();
            const after = await scan();
            update(after);
            if (after.totalCount) return { count: 0, message: `复核时仍有 ${after.totalCount} 项无引用数据，请重新检查。` };
            return { count: 0, message: `已清理 ${preview.report.totalCount} 项，预计释放 ${formatOrphanBytesMain(preview.report.totalBytes)}。已复核，无剩余项目。` };
        });
    }
    appMain.reviewOrphans = reviewOrphansMain;
    async function cleanupOrphansMain(): Promise<void> {
        try {
            const preview = await reviewOrphansMain(false);
            if (!preview.count) return toastMain(preview.message, 5000);
            if (confirm(preview.message + '\n\n确认清理？')) toastMain((await reviewOrphansMain(true)).message, 6000);
        } catch (err: unknown) {
            toastMain('清理暂停。' + (err instanceof Error ? err.message : String(err)), 7000);
        }
    }
    function renderSaved() {
        const list = loadSaved();
        const orphanNote = lastOrphanReportMain && lastOrphanReportMain.totalCount > 0
            ? `（发现 ${lastOrphanReportMain.totalCount} 项 · 约 ${formatOrphanBytesMain(lastOrphanReportMain.totalBytes)}）`
            : '';
        mainDollar('savedBody').innerHTML = (list.length ? list.map((w: any, i: any) => `<div class="saved-item"><img src="${escMain(w.builtin || /^data:image\/(jpeg|png);base64,/.test(w.thumb || '') ? w.thumb : '')}" alt=""><div><b>${escMain(w.name)}</b><small>${escMain(w.summary || '')}<br>种子 ${w.state.seed}${w.builtin ? (w.updated ? ' · 本机个人地球' : ' · 待推演') : ' · 保存于 ' + new Date(w.updated).toLocaleString('zh-CN', { hour12: false })}</small>
      <small class="file-info" data-fileinfo="${escMain(w.key)}" data-filever="${escMain(fileHandleKey(w))}" hidden>世界文件：<b></b></small>
      <div class="row"><button class="chip primary" data-open="${i}">打开</button>${w.builtin ? `<button class="chip" data-export="${i}">导出地球存档</button>` : `<button class="chip" data-rename="${i}">改名</button><button class="chip" data-export="${i}">保存到文件</button><button class="chip" data-saveas="${i}">另存为…</button><button class="chip" data-delete="${i}">删除</button>`}</div></div></div>`).join('')
            : '<p class="saved-empty">还没有保存的世界。每次推演完成都会自动保存在这个浏览器里；也可以从菜单导入之前导出的世界文件。</p>')
            + '<p class="saved-note">世界文件包含生成设置、原始地图、人物、改名与标记；打开时按当前规则重新推演世界。保存到文件时可以自选位置。换端口或换浏览器看不到旧世界时，请先回到旧端口导出 .planet.zip 再导入。</p>'
            + `<div class="row" style="display:flex;gap:8px;margin-top:6px;flex-wrap:wrap"><button class="btn ghost" id="savedImport">导入世界文件…</button><button class="btn ghost" id="savedCleanOrphans" type="button">清理无引用数据${orphanNote}</button></div>`;
        renderFileInfo();
    }
    function openSaved() { G.Home.show(); }
    async function renameSavedWorld(w: { key: string; engineVersion?: string; rulesVersion?: number }, name: string) {
        const list = loadSaved(), record = list.find((item: { key: string; engineVersion?: string; rulesVersion?: number }) => item.key === w.key && item.engineVersion === w.engineVersion && (w.rulesVersion === undefined || item.rulesVersion === w.rulesVersion));
        if (!record)
            return;
        record.name = name;
        record.names = { ...record.names, world: name };
        if (record.builtin ? !await G.WorldStore.saveEarth(record) : !await storeSaved(list))
            return;
        if (G.WorldRepository) {
            try {
                await G.WorldRepository.mirrorRecords(loadSaved(), 'rename');
            } catch (e) { console.warn('世界重命名镜像到统一仓库失败：', e); }
        }
        if (appMain.state && G.Config.encode(appMain.state) === w.key && currentRecord(record)) {
            appMain.names.world = name;
            mainDollar('worldName').textContent = name;
        }
        return record;
    }
    appMain.renameCurrentWorld = (name: string) => renameSavedWorld({ key: G.Config.encode(appMain.state), engineVersion: VER, rulesVersion: G.HumanRules.VERSION }, name);
    mainDollar('savedBody').addEventListener('click', async (e: MouseEvent) => {
        const list = loadSaved(), b = (e.target as Element | null)?.closest('button') as HTMLButtonElement | null;
        if (!b)
            return;
        if (b.id === 'savedImport') {
            pickImport();
            return;
        }
        if (b.id === 'savedCleanOrphans') {
            await cleanupOrphansMain();
            return;
        }
        const i = +(b.dataset['open'] ?? b.dataset['rename'] ?? b.dataset['export'] ?? b.dataset['saveas'] ?? b.dataset['delete'] ?? -1), w = list[i];
        if (!w)
            return;
        if (b.dataset['open'] !== undefined && checkWorld(w)) {
            mainDollar('savedPanel').hidden = true;
            G.Wizard.close();
            generate(stateOf(w), { name: w.name, ms: w.ms });
        }
        if (!w.builtin && b.dataset['rename'] !== undefined) {
            const n = prompt('新的名称', w.name);
            if (n?.trim()) {
                await renameSavedWorld(w, n.trim());
                renderSaved();
            }
        }
        if (b.dataset['export'] !== undefined)
            exportWorld(w);
        if (b.dataset['saveas'] !== undefined)
            exportWorld(w, 'saveAs');
        if (!w.builtin && b.dataset['delete'] !== undefined && confirmWorldDeletion(list, w)) {
            const nextList = list.filter((_: any, k: any) => k !== i);
            const ok = await storeSaved(nextList);
            if (ok) {
                await files.del(w, nextList.some((x: { key: string }) => x.key === w.key));
                if (G.WorldRepository) {
                    try {
                        const links = readDraftLinksMain();
                        await G.WorldRepository.executeDeletion(G.WorldRepository.planDeletion(list, w, links));
                    } catch (e) { console.warn('世界关联数据清理不完整，已记录待续跑：', e); }
                }
            }
            renderSaved();
        }
    });
    mainDollar('importFile').addEventListener('change', (e: any) => { const f = e.target.files[0]; if (f)
        importWorld(f); e.target.value = ''; });
    mainDollar('wizSaved').addEventListener('click', openSaved);
    // ---------- 菜单 ----------
    mainDollar('menu').addEventListener('click', async (e: any) => {
        const b = e.target.closest('[data-act]');
        if (!b)
            return;
        mainDollar('menu').hidden = true;
        const act = b.dataset.act;
        if (act === 'home')
            G.Home.show();
        if (act === 'studio') {
            if (appMain.data && appMain.state)
                G.Studio.editWorld(appMain.state, appMain.names.world || mainDollar('worldName').textContent);
            else
                toastMain('先创建或打开一个世界');
        }
        if (act === 'library')
            G.Home.showLibrary();
        if (act === 'religions')
            G.RelLib.show();
        if (act === 'species')
            G.SpeciesLib.show();
        if ((act === 'export' || act === 'saveAs') && appMain.data) {
            const rec: any = await saveWorld();
            if (rec)
                exportWorld(rec, act === 'saveAs' ? 'saveAs' : undefined);
        }
        if (act === 'exportPack' && appMain.data) {
            if (G.ExportStudio) G.ExportStudio.open('pack');
            else toastMain('导出台尚未就绪，请稍候重试');
        }
        if (act === 'import')
            pickImport();
        if (act === 'wizard')
            G.Wizard.open(wizardState(), (st: any) => { freshRules(st); st.libs = G.Home.snapshot(); st.rlibs = G.RelLib.snapshot(); st.slibs ||= G.SpeciesLib.snapshot(); generate(st); }, true);
        if (act === 'reseed' && appMain.state) {
            if (appMain.isBuiltinEarth()) {
                const record = recordOf(G.BuiltinEarth.record.key);
                const st = stateOf(record);
                st.seed = G.BuiltinEarth.newSeed();
                rebuildEarth(record, st);
                return;
            }
            const st = freshRules(JSON.parse(JSON.stringify(appMain.state)));
            st.seed = (Math.random() * 1e9) | 0;
            delete st.rolls;
            delete st.soloRolls;
            generate(st);
        }
        if (act === 'png' && appMain.data) {
            if (G.ExportStudio)
                G.ExportStudio.open();
            else {
                const worldName = String(appMain.data.stats?.worldName || '世界');
                mainDollar('map').toBlob((b2: Blob | null) => {
                    if (!b2) {
                        toastMain('无法生成截图');
                        return;
                    }
                    const a = document.createElement('a');
                    a.href = URL.createObjectURL(b2);
                    a.download = `${worldName}星.png`;
                    document.body.append(a);
                    a.click();
                    a.remove();
                    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
                });
            }
        }
        if (act === 'share' && appMain.data) {
            const rec = await saveWorld();
            if (rec)
                exportWorld(rec, 'saveAs');
        }
    });
    let toastT = 0;
    appMain.toast = (s: string, ms?: number) => toastMain(s, ms);
    // 创作台接口：生成历史、打开某一版历史、关闭后回到地图或首页
    appMain.loadSaved = () => loadSaved();
    appMain.recordOf = recordOf;
    let applyingHuman: any = false;
    appMain.applyCreationCurrent = async (st: any, input: any, worldName: any) => {
        if (applyingHuman || pendingGeneration || !appMain.data)
            throw new Error('当前无法应用人文修改');
        G.Config.validateState(st);
        applyingHuman = true;
        const oldState = appMain.state, oldNames = appMain.names, oldPeople = appMain.people, oldData = appMain.data, oldView = { ...map.view };
        let committed: any = false;
        const install = (m: any, state: any, names: any, people: any, worldKey: any, pending: any = false) => {
            if (m.worldGen !== undefined)
                appMain._worldGen = m.worldGen;
            appMain.state = state;
            appMain.names = names;
            appMain.people = people;
            m.cfg = G.Config.toCfg(state);
            G.Timeline?.reset();
            appMain.data = m;
            G.DeepMap.reset(appMain);
            appMain.magic = m.magic ? G.MagicMap.create(m) : null;
            mainDollar('worldName').textContent = names.world || m.stats.worldName + '星';
            applyNames();
            applyPrefix();
            buildIndex();
            map.setData(m, G.Config.tileKey ? G.Config.tileKey(state) : worldKey, pending);
            Object.assign(map.view, oldView);
            map.clamp();
            map.draw();
            map.scheduleFrame();
            const s = m.stats;
            mainDollar('worldStats').textContent = `${s.countries} 个国家${s.looseCountries ? `（含 ${s.looseCountries} 个游牧与部落政体）` : ''} · ${s.provinces} 个省份 · ${s.settlements} 处聚落`;
            globeSent = false;
            appMain.thumbs = {};
            renderPanelMain();
            renderLegendMain();
            renderInfo();
            appMain.editInfo = null;
            if (!pending) appMain.loadEditInfo().then(syncRollBtn, console.warn);
            syncRollBtn();
        };
        try {
            const key = G.Config.encode(st), people = oldPeople.map((person: any) => bindPersonToWorld(person, key));
            const prepared = G.PlayTrace?.begin('world.prepare');
            await call('creationPrepareCurrent', { input });
            prepared?.();
            const submitted = G.PlayTrace?.begin('world.commit');
            const hasGeography = !!(oldData.contours && oldData.isobars && oldData.plateSegs && oldData.rivers);
            const m = await call('creationCommitCurrent', { hasGeography });
            submitted?.();
            committed = true;
            if (m.reuseGeography) {
                for (const field of ['rivers', 'plateSegs', 'plateMarks', 'smallLakes', 'deltas',
                    'weatherGridWidth', 'winds', 'currents', 'koppenShare', 'biomeShare', 'basins',
                    'contours', 'isobars'])
                    m[field] = oldData[field];
            }
            const names = Object.fromEntries(Object.entries(oldNames).filter(([k]: any) => !/^(country|province|city|culture|language|religion):/.test(k)));
            if (worldName)
                names['world'] = worldName;
            const oldKey = G.Config.encode(oldState);
            const installed = G.PlayTrace?.begin('world.install');
            install(m, st, names, people, key, true);
            installed?.();
            const saved = G.PlayTrace?.begin('world.save');
            const rec: any = await saveWorld(true, oldKey);
            saved?.();
            if (!rec || !appMain._lastSaveSucceeded)
                throw new Error('世界未能保存，已撤回人文修改');
            const confirmed = G.PlayTrace?.begin('world.confirm');
            await call('creationConfirmCurrent', {});
            committed = false;
            confirmed?.();
            map.deferRaster = false;
            map.refreshRaster();
            map.draw();
            map.scheduleFrame();
            appMain.loadEditInfo().then(syncRollBtn, console.warn);
            if (oldKey !== key)
                await files.transfer(oldKey, key);
            history.replaceState(null, '', '#' + key);
            return rec;
        }
        catch (error: any) {
            map.deferRaster = false;
            if (committed) {
                try {
                    const m = await call('creationRollbackCurrent', {});
                    install(m, oldState, oldNames, oldPeople, G.Config.encode(oldState));
                }
                catch (rollbackError: any) {
                    throw new Error(error.message + '；恢复原地图失败：' + rollbackError.message);
                }
            }
            else {
                try {
                    await call('creationCancelCurrent', {});
                }
                catch (_: any) { }
            }
            throw error;
        }
        finally {
            map.deferRaster = false;
            applyingHuman = false;
        }
    };
    appMain.startCreationBuild = (st: any, cb: any) => generate(st, null, null, { creationBuild: cb });
    appMain.openWorldKey = (key: any, opts: any) => {
        const rec: any = recordOf(key);
        if (!rec) {
            toastMain('找不到这版世界的存档');
            return false;
        }
        if (pendingGeneration) {
            toastMain('请等当前世界推演完成后再打开草稿');
            return false;
        }
        if (!checkWorld(rec))
            return false;
        generate(stateOf(rec), { name: rec.name, ms: rec.ms }, undefined, opts);
        return true;
    };
    appMain.studioClosed = () => { if (!appMain.data && !pendingGeneration)
        G.Home.show(); };
    appMain.leaveGlobe = () => { if (!mainDollar('globeWrap').hidden) showGlobe(false); };
    function toastMain(s: string, ms?: number): void { const t = mainDollar('toast'); t.textContent = s; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, ms || 3200); }
    // ---------- 启动 ----------
    async function boot() {
        await Promise.all([G.WorldStore.init(), G.Home.loadBuiltin(), G.RelLib.load()]);
        if (G.WorldRepository) {
            try {
                await G.WorldRepository.migrateLegacy(loadSaved());
            } catch (e) { console.warn('世界仓库迁移失败，旧库数据保持不变：', e); }
            try {
                await G.WorldRepository.resumeDeletions();
            } catch (e) { console.warn('世界仓库删除续跑失败：', e); }
        }
        startWorker();
        map.resize();
        const fromHash = G.Config.decode(location.hash);
        if (G.City)
            G.City.init(appMain);
        if (G.Person)
            G.Person.init(appMain);
        if (G.MilitaryMap)
            G.MilitaryMap.init(appMain);
        if (G.Timeline)
            G.Timeline.init(appMain);
        if (G.Studio)
            G.Studio.init(appMain);
        G.Home.init({
            loadSaved, exportWorld, pickImport, fileInfo, currentRecord, checkWorld, rebuildEarth,
            cleanupOrphans: cleanupOrphansMain,
            openWorld: (w: any) => { if (!checkWorld(w))
                return false; generate(stateOf(w), { name: w.name, ms: w.ms }); return true; },
            recreate: (w: any) => { if (!checkWorld(w))
                return false; const st = freshRules(stateOf(w)); st.seed = (Math.random() * 1e9) | 0; delete st.rolls; delete st.soloRolls; generate(st); return true; },
            deleteWorld: async (w: RepoRecord) => {
                if (w.builtin) return false;
                const all = loadSaved();
                if (!confirmWorldDeletion(all, w)) return false;
                const nextList = all.filter((x: any) => !(x.key === w.key && x.engineVersion === w.engineVersion && (w.rulesVersion === undefined || x.rulesVersion === w.rulesVersion)));
                const ok = await storeSaved(nextList);
                if (!ok) return false;
                await files.del(w, nextList.some((x: { key: string }) => x.key === w.key));
                if (G.WorldRepository) {
                    try {
                        const links = readDraftLinksMain();
                        const plan = G.WorldRepository.planDeletion(all, w, links);
                        await G.WorldRepository.executeDeletion(plan);
                    } catch (e) { console.warn('世界关联数据清理不完整，已记录待续跑：', e); }
                }
                return ok;
            },
            renameWorld: renameSavedWorld,
            createWorld: () => G.Wizard.open(wizardState(), (st: any) => { freshRules(st); st.libs = G.Home.snapshot(); st.rlibs = G.RelLib.snapshot(); st.slibs ||= G.SpeciesLib.snapshot(); generate(st); }, true)
        });
        // 启动后静默扫描孤儿数据（只统计不删除），不阻塞首屏。
        void scanOrphansQuietly();
        if (G.BuiltinEarth.matches(location.hash.slice(1))) {
            const rec: any = recordOf(G.BuiltinEarth.record.key);
            await generate(stateOf(rec), { name: rec.name });
        }
        else if (fromHash) {
            const records = loadSaved().filter((w: any) => w.key === G.Config.encode(fromHash));
            const rec: any = records.find(currentRecord) || records[0];
            if (rec && checkWorld(rec))
                await generate(stateOf(rec), { name: rec.name, ms: rec.ms });
            else if (rec)
                G.Home.show();
            else {
                G.Home.show();
                toastMain('此链接缺少本机世界设定，请导入完整世界文件或创建世界', 8000);
            }
        }
        // 本机只有一颗待推演的地球时，不再一打开就自动推演：首页应当立刻可用，
        // 由「进入地图」开始推演，推演中回首页也不会卡住。
        else {
            G.Home.show();
            if (location.hash)
                toastMain('世界链接不完整，请导入完整世界文件', 7000);
        }
    }
    boot().catch((error: unknown) => toastMain('启动失败：' + (error instanceof Error ? error.message : String(error)), 9000));
