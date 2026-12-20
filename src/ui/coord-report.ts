/* 坐标全量信息格式化与地图右键复制菜单。 */
(function (G: typeof globalThis) {
    'use strict';

    interface SeasonSample {
        ts: number;
        ps: number;
        pres: number;
        referencePressure: number;
        wind: [number, number];
        monsoon: number;
        runoff: number | null;
    }

    interface ProbeClimateCell {
        tmax: number;
        tmin: number;
        warmMonths: number;
        temperatures: number[];
        rain: number[];
        summerRain: number;
        winterRain: number;
        annualRunoff: number;
        seasonRunoff: number;
        monsoonReversal?: boolean;
    }

    interface ProbeMagic {
        mana: number;
        wind: number;
        share: number;
        direction: string;
        speed: string;
        node: string;
        root?: number;
        canopy?: number;
        zone?: number;
        strength?: number;
    }

    interface ProbePayload {
        lat: number;
        lon: number;
        gx?: number;
        gy?: number;
        elev: number;
        land: boolean;
        lake: boolean;
        lakeDepth: number | null;
        newWorld?: boolean;
        tann: number;
        pann: number;
        ts: number;
        ps: number;
        pres: number;
        referencePressure: number;
        wind: [number, number];
        monsoon: number;
        currentHeat: number;
        current: [number, number] | null;
        climateCell: ProbeClimateCell | null;
        seasons?: SeasonSample[] | null;
        magic?: ProbeMagic | null;
    }

    type FactRow = [string, string];

    interface LandmarkSection {
        kindLabel: string;
        name: string;
        rows: FactRow[];
    }

    interface HistorySection {
        yearLabel: string;
        title: string;
        sub?: string;
        rows: Record<string, FactRow[]>;
    }

    interface MagicSection {
        schoolName?: string;
        rows: FactRow[];
    }

    interface CoordReportInput {
        probe: ProbePayload;
        title: string;
        worldName?: string;
        rows: Record<string, FactRow[]>;
        landmark?: LandmarkSection | null;
        history?: HistorySection | null;
        magic?: MagicSection | null;
    }

    interface ContextMenuAction {
        id: string;
        label: string;
        hint?: string;
        onSelect: () => void | Promise<void>;
    }

    interface ContextMenuOptions {
        clientX: number;
        clientY: number;
        coordText: string;
        subtitle?: string;
        actions: ContextMenuAction[];
    }

    interface CoordReportApi {
        formatCoords: (lat: number, lon: number, decimals?: number) => string;
        formatWind: (wind: readonly [number, number] | null | undefined) => string;
        formatCurrent: (current: readonly [number, number] | null | undefined) => string | null;
        formatReport: (input: CoordReportInput) => string;
        copyText: (text: string) => Promise<boolean>;
        openContextMenu: (opts: ContextMenuOptions) => void;
        closeContextMenu: () => void;
    }

    const SEASONS = ['春分', '夏至', '秋分', '冬至'] as const;
    const COMPASS = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'] as const;
    const D2R = Math.PI / 180;

    function formatCoords(lat: number, lon: number, decimals = 2): string {
        const latStr = `${Math.abs(lat).toFixed(decimals)}°${lat >= 0 ? 'N' : 'S'}`;
        const lonStr = `${Math.abs(lon).toFixed(decimals)}°${lon >= 0 ? 'E' : 'W'}`;
        return `${latStr}, ${lonStr}`;
    }

    function formatSigned(n: number): string {
        return Math.abs(n) < 0.05 ? '0.0' : (n > 0 ? '+' : '−') + Math.abs(n).toFixed(1);
    }

    function formatWind(wind: readonly [number, number] | null | undefined): string {
        if (!wind) return '—';
        const [u, v] = wind;
        const sp = Math.hypot(u, v);
        if (sp < 0.5) return '静风';
        const from = (Math.atan2(-u, -v) / D2R + 360) % 360;
        const dir = COMPASS[Math.round(from / 45) % 8] ?? '北';
        return `${dir}风 ${sp.toFixed(1)} m/s`;
    }

    function formatCurrent(current: readonly [number, number] | null | undefined): string | null {
        if (!current) return null;
        const [u, v] = current;
        const sp = Math.hypot(u, v);
        if (sp < 0.08) return `微弱（${sp.toFixed(2)} m/s）`;
        const towards = (Math.atan2(u, v) * 180) / Math.PI;
        const dir = COMPASS[Math.round((towards + 360) / 45) % 8] ?? '北';
        return `向${dir} · ${sp.toFixed(2)} m/s`;
    }

    function formatMonsoonTag(val: number): string {
        const base = `${formatSigned(val)} m/s`;
        if (Math.abs(val) < 0.05) return base;
        return `${base}（${val > 0 ? '偏向陆地' : '偏向海洋'}）`;
    }

    function appendSection(out: string[], heading: string, lines: string[]): void {
        if (!lines.length) return;
        out.push(`【${heading}】`);
        for (const line of lines) out.push(line);
        out.push('');
    }

    function collectRows(rows: Record<string, FactRow[]>, keys: readonly string[]): string[] {
        const lines: string[] = [];
        const seen = new Set<string>();
        for (const key of keys) {
            const list = rows[key];
            if (!list) continue;
            for (const [k, v] of list) {
                if (v == null || v === '') continue;
                const line = `${k}：${v}`;
                if (seen.has(line)) continue;
                seen.add(line);
                lines.push(line);
            }
        }
        return lines;
    }

    function formatReport(input: CoordReportInput): string {
        const { probe: p, title, worldName, rows, landmark, history, magic } = input;
        const out: string[] = [];
        const coords = formatCoords(p.lat, p.lon, 2);
        const headerPrefix = worldName ? `${worldName} · ` : '';
        out.push(`${headerPrefix}${title}（${coords}）`);
        out.push('');

        // 1. 基本地理
        const geoLines: string[] = [];
        geoLines.push(`经纬度：${coords}`);
        const surface = p.lake ? '湖泊' : p.land ? (p.newWorld ? '陆地（新大陆）' : '陆地') : '海洋';
        geoLines.push(`地表类型：${surface}`);
        geoLines.push(...collectRows(rows, ['landform', 'elev', 'plate', 'basin', 'flow', 'frost', 'seaice']));
        if (p.climateCell) {
            geoLines.push(`本地产流（全年）：${Math.round(p.climateCell.annualRunoff)} mm`);
        }
        appendSection(out, '基本地理', geoLines);

        // 2. 季风与洋流
        const circulationLines: string[] = [];
        const seasons = p.seasons;
        if (seasons && seasons.length === 4) {
            const summerIdx = p.lat >= 0 ? 1 : 3;
            const winterIdx = p.lat >= 0 ? 3 : 1;
            const su = seasons[summerIdx];
            const wi = seasons[winterIdx];
            if (su && wi) {
                circulationLines.push(
                    `夏季（${SEASONS[summerIdx]}）风与季风：${formatWind(su.wind)} · 季风分量 ${formatMonsoonTag(su.monsoon)}`
                );
                circulationLines.push(
                    `冬季（${SEASONS[winterIdx]}）风与季风：${formatWind(wi.wind)} · 季风分量 ${formatMonsoonTag(wi.monsoon)}`
                );
                const dot = su.wind[0] * wi.wind[0] + su.wind[1] * wi.wind[1];
                const reversal =
                    p.climateCell?.monsoonReversal ??
                    (su.monsoon > 0.5 &&
                        wi.monsoon < -0.5 &&
                        Math.hypot(su.wind[0], su.wind[1]) > 0.5 &&
                        Math.hypot(wi.wind[0], wi.wind[1]) > 0.5 &&
                        dot < 0);
                circulationLines.push(
                    `季风特征：${reversal ? '冬夏主风向反转明显（夏季偏向陆地、冬季偏向海洋）' : '冬夏主风向未出现明显季风反转'}`
                );
            }
        } else {
            circulationLines.push(...collectRows(rows, ['wind', 'monsoon']));
        }
        if (!p.lake) {
            circulationLines.push(
                `${p.land ? '洋流对陆地气温贡献' : '洋流海温异常'}：${formatSigned(p.currentHeat)} °C`
            );
            const curStr = formatCurrent(p.current);
            if (curStr) {
                circulationLines.push(`表层洋流：${curStr}`);
            }
        }
        appendSection(out, '季风与洋流', circulationLines);

        // 3. 降水与全年气温（气候）
        const climateLines: string[] = [];
        climateLines.push(...collectRows(rows, ['koppen', 'tann', 'pann', 'climateLimits']));
        if (!p.land && !p.lake && seasons && seasons.length === 4) {
            const avgSst = seasons.reduce((acc, s) => acc + s.ts, 0) / 4;
            const sumRain = seasons.reduce((acc, s) => acc + s.ps, 0);
            climateLines.push(`全年海表均温：${avgSst.toFixed(1)} °C`);
            climateLines.push(`全年海面降水合计：${Math.round(sumRain)} mm`);
        } else if (p.lake && seasons && seasons.length === 4) {
            const avgT = seasons.reduce((acc, s) => acc + s.ts, 0) / 4;
            const sumRain = seasons.reduce((acc, s) => acc + s.ps, 0);
            climateLines.push(`全年湖面均温：${avgT.toFixed(1)} °C`);
            climateLines.push(`全年降水合计：${Math.round(sumRain)} mm`);
        }
        if (seasons && seasons.length === 4) {
            const tempLabel = p.land || p.lake ? '气温' : '海温';
            for (let i = 0; i < 4; i++) {
                const s = seasons[i];
                if (!s) continue;
                const parts: string[] = [
                    `${tempLabel} ${s.ts.toFixed(1)} °C`,
                    `降水 ${Math.round(s.ps)} mm/季`,
                    `气压 ${s.pres.toFixed(0)} hPa（参考 ${s.referencePressure.toFixed(0)} hPa）`,
                    formatWind(s.wind),
                    `季风 ${formatMonsoonTag(s.monsoon)}`
                ];
                if (s.runoff != null && Number.isFinite(s.runoff)) {
                    parts.push(`产流 ${Math.round(s.runoff)} mm`);
                }
                climateLines.push(`${SEASONS[i]}：${parts.join(' | ')}`);
            }
        } else {
            climateLines.push(...collectRows(rows, ['sst', 'season']));
        }
        appendSection(out, '降水与全年气温', climateLines);

        // 4. 生态与土壤
        const ecoLines = collectRows(rows, [
            'biome',
            'veg',
            'soil',
            'soilfert',
            'soilph',
            'soildepth',
            'stress',
            'agri',
            'hab'
        ]);
        appendSection(out, '生态与土壤', ecoLines);

        // 5. 魔力（仅魔力世界）
        if (magic && magic.rows.length) {
            const magicLines = magic.rows.filter(([, v]) => v !== '').map(([k, v]) => `${k}：${v}`);
            appendSection(out, '魔力环境', magicLines);
        }

        // 6. 人文数据
        const humanLines = collectRows(rows, [
            'pop',
            'food',
            'speciesMix',
            'fortGuard',
            'culture',
            'cultureMix',
            'language',
            'religion',
            'religionMix',
            'province',
            'nominal',
            'identity',
            'polity',
            'admin',
            'ideas',
            'ruler',
            'govern',
            'dejure'
        ]);
        appendSection(out, '人文数据', humanLines);

        // 7. 指针所在地点 / 地标
        if (landmark) {
            const lmLines = [
                `名称：${landmark.name}`,
                ...landmark.rows.filter(([, v]) => v !== '').map(([k, v]) => `${k}：${v}`)
            ];
            appendSection(out, `所在${landmark.kindLabel}`, lmLines);
        }

        // 8. 历史视角（仅时间轴开启时）
        if (history) {
            const histKeys = [
                'polity',
                'province',
                'admin',
                'army',
                'dejure',
                'stage',
                'ideas',
                'culture',
                'religion',
                'density',
                'pop',
                'speciesMix',
                'cultureMix',
                'religionMix',
                'traits',
                'exchange',
                'food',
                'city',
                'today'
            ];
            const histLines: string[] = [];
            if (history.title) {
                histLines.push(`当年归属：${history.title}${history.sub ? ' · ' + history.sub : ''}`);
            }
            histLines.push(...collectRows(history.rows, histKeys));
            appendSection(out, `历史地图（${history.yearLabel}）`, histLines);
        }

        return out.join('\n').trimEnd();
    }

    async function copyText(text: string): Promise<boolean> {
        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            try {
                await navigator.clipboard.writeText(text);
                return true;
            } catch {
                // 回退到传统复制路径
            }
        }
        if (typeof document === 'undefined' || !document.body) return false;
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        ta.style.top = '0';
        document.body.appendChild(ta);
        ta.select();
        let ok = false;
        try {
            ok = document.execCommand('copy');
        } catch {
            ok = false;
        } finally {
            ta.remove();
        }
        return ok;
    }

    let activeMenu: HTMLDivElement | null = null;
    let cleanupListeners: (() => void) | null = null;

    function closeContextMenu(): void {
        if (cleanupListeners) {
            cleanupListeners();
            cleanupListeners = null;
        }
        if (activeMenu) {
            activeMenu.remove();
            activeMenu = null;
        }
    }

    function openContextMenu(opts: ContextMenuOptions): void {
        closeContextMenu();
        if (typeof document === 'undefined' || !document.body) return;

        const menu = document.createElement('div');
        menu.id = 'mapContextMenu';
        menu.className = 'map-ctx-menu';
        menu.setAttribute('role', 'menu');

        const head = document.createElement('div');
        head.className = 'map-ctx-head';
        const coordEl = document.createElement('span');
        coordEl.className = 'map-ctx-coord';
        coordEl.textContent = opts.coordText;
        head.appendChild(coordEl);
        if (opts.subtitle) {
            const subEl = document.createElement('small');
            subEl.textContent = opts.subtitle;
            head.appendChild(subEl);
        }
        menu.appendChild(head);

        for (const action of opts.actions) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'map-ctx-item';
            btn.setAttribute('role', 'menuitem');
            btn.dataset['action'] = action.id;

            const label = document.createElement('span');
            label.textContent = action.label;
            btn.appendChild(label);

            if (action.hint) {
                const hint = document.createElement('small');
                hint.textContent = action.hint;
                btn.appendChild(hint);
            }

            btn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                closeContextMenu();
                void action.onSelect();
            });
            menu.appendChild(btn);
        }

        document.body.appendChild(menu);
        activeMenu = menu;

        // 定位在指针旁，避免超出视口边界
        const rect = menu.getBoundingClientRect();
        const pad = 8;
        let x = opts.clientX + 2;
        let y = opts.clientY + 2;
        if (x + rect.width > window.innerWidth - pad) {
            x = opts.clientX - rect.width - 2;
        }
        if (y + rect.height > window.innerHeight - pad) {
            y = opts.clientY - rect.height - 2;
        }
        x = Math.max(pad, Math.min(x, window.innerWidth - rect.width - pad));
        y = Math.max(pad, Math.min(y, window.innerHeight - rect.height - pad));
        menu.style.left = `${x}px`;
        menu.style.top = `${y}px`;

        const onPointerDown = (ev: PointerEvent): void => {
            if (!activeMenu) return;
            const target = ev.target;
            if (target instanceof Node && activeMenu.contains(target)) return;
            closeContextMenu();
        };
        const onKeyDown = (ev: KeyboardEvent): void => {
            if (ev.key === 'Escape') closeContextMenu();
        };
        const onDismiss = (): void => closeContextMenu();

        document.addEventListener('pointerdown', onPointerDown, true);
        document.addEventListener('keydown', onKeyDown, true);
        window.addEventListener('wheel', onDismiss, { passive: true, capture: true });
        window.addEventListener('resize', onDismiss);
        window.addEventListener('blur', onDismiss);

        cleanupListeners = () => {
            document.removeEventListener('pointerdown', onPointerDown, true);
            document.removeEventListener('keydown', onKeyDown, true);
            window.removeEventListener('wheel', onDismiss, true);
            window.removeEventListener('resize', onDismiss);
            window.removeEventListener('blur', onDismiss);
        };
    }

    const api: CoordReportApi = {
        formatCoords,
        formatWind,
        formatCurrent,
        formatReport,
        copyText,
        openContextMenu,
        closeContextMenu
    };
    Object.assign(G, { CoordReport: api });
})(globalThis);
