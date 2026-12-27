/* 按月回放真实战役。底图为行军通道留白，动态层绘制进军、撤退和战地纪年。 */
(function (G: any) {
    'use strict';
    interface CampaignSpan {
        startTime: number;
        endTime: number;
        battle?: object;
        route?: object;
        attacker: number;
        allies?: Record<string, object[]>;
    }
    interface CampaignCalendar {
        offsets: Uint32Array;
        ids: Uint32Array;
    }
    interface MarchPath {
        points: number[][];
        lengths: number[];
        total: number;
        west: number;
        east: number;
        north: number;
        south: number;
    }
    const indexes = new WeakMap<object, CampaignCalendar>();
    const paths = new WeakMap<object, MarchPath>();
    const PAGE = 12, month = (t: number) => Math.floor(t * 12 + 1e-7);
    interface WarEntry {
        id: string;
        startTime: number;
        resultTime: number;
        endTime: number;
        attacker: number;
        defender: number;
        target: number;
        status: string;
        battle?: object;
        siege?: { outcome: string };
        route?: { points: number[][] };
        allies?: { attacker: { p: number }[]; defender: { p: number }[] };
    }
    interface WarArea { x: number; y: number; width: number; height: number; wrap: number }
    const initialLog = (country = -1) => ({
        q: '', sort: 'recent', big: false, page: 0, open: '', country,
        period: 'now', role: 'all', stage: 'all', from: '', to: '', area: null as WarArea | null,
        more: country >= 0,
    });
    let view = 'here', log = initialLog(), app: any, panel: any, world: any = null, time: any = null, enabled = true, revision = 0, drawn: any[] = [], selection: any = null, selected: any = null, page = 0, frame: any = null, animation: any = null, raf = 0;
    // 按年压缩倒排索引。只筛选所查月份，不为数万个月分别分配战役数组。
    function rows(H: { E: number; military?: { campaigns: CampaignSpan[] } }, t: number): CampaignSpan[] {
        const list = H.military?.campaigns;
        if (!list?.length) return [];
        const m = month(t), year = Math.floor(m / 12);
        const last = H.E;
        if (year < 0 || year > last) return [];
        let index = indexes.get(H);
        if (!index) {
            const offsets = new Uint32Array(last + 2);
            const eachYear = (visit: (y: number, i: number) => void): void => {
                for (let i = 0; i < list.length; i++) {
                    const c = list[i];
                    if (!c.battle || !c.route) continue;
                    const from = Math.max(0, Math.floor(month(c.startTime) / 12));
                    const to = Math.min(last, Math.floor(month(c.endTime) / 12));
                    for (let y = from; y <= to; y++) visit(y, i);
                }
            };
            eachYear(y => offsets[y + 1]++);
            for (let y = 1; y < offsets.length; y++) offsets[y] += offsets[y - 1];
            const ids = new Uint32Array(offsets[last + 1]), cursor = offsets.slice();
            eachYear((y, i) => { ids[cursor[y]++] = i; });
            indexes.set(H, index = { offsets, ids });
        }
        const result: CampaignSpan[] = [];
        for (let i = index.offsets[year]; i < index.offsets[year + 1]; i++) {
            const c = list[index.ids[i]];
            if (month(c.startTime) <= m && m <= month(c.endTime)) result.push(c);
        }
        return result;
    }
    let searchTimer = 0;
    function init(a: any) {
        app = a;
        panel = document.createElement('section');
        panel.id = 'militaryPanel';
        panel.className = 'card tl-focus military-panel';
        panel.hidden = true;
        panel.setAttribute('aria-label', '战事记录');
        document.body.appendChild(panel);
        panel.addEventListener('click', (e: any) => {
            if (e.target.closest('[data-military-close]'))
                return hide();
            if (e.target.closest('[data-mreset]')) {
                log = initialLog();
                renderPanel();
                panel.scrollTop = 0;
                return;
            }
            if (e.target.closest('[data-mcountry]') && log.country >= 0) {
                const country = log.country;
                hide();
                G.Timeline.pause();
                G.Timeline.setFocus(country, false);
                const box = document.getElementById('tlMilitary');
                const fold = box?.closest('details');
                if (fold) fold.open = true;
                requestAnimationFrame(() => box?.querySelector<HTMLButtonElement>('[data-act=war-log]')?.focus());
                return;
            }
            const tab = e.target.closest('[data-mtab]');
            if (tab) {
                view = tab.dataset.mtab;
                log.page = 0;
                log.open = '';
                page = 0;
                renderPanel();
                panel.scrollTop = 0;
                return;
            }
            const nav = e.target.closest('[data-military-page]');
            if (nav) {
                const list = currentList(), n = Math.max(1, Math.ceil(list.length / PAGE));
                if (view === 'history') {
                    log.page = Math.max(0, Math.min(n - 1, log.page + Number(nav.dataset.militaryPage)));
                    log.open = '';
                }
                else {
                    page = Math.max(0, Math.min(n - 1, page + Number(nav.dataset.militaryPage)));
                    selected = list[page * PAGE] || selected;
                }
                renderPanel();
                if (view === 'history') focusRow();
                else panel.scrollTop = 0;
                revision++;
                app.map.drawDynamic();
                return;
            }
            const go = e.target.closest('[data-mgo]');
            if (go) {
                const c = world.military.campaigns.find((x: any) => x.id === go.dataset.mgo);
                if (c) {
                    selected = c;
                    G.Timeline?.pause();
                    G.Timeline?.setYear(resolved(c) ? Math.min(c.resultTime, c.endTime) : c.startTime);
                    fly(c);
                    renderPanel();
                }
                return;
            }
            const row = e.target.closest('[data-mrow]');
            if (row) {
                log.open = log.open === row.dataset.mrow ? '' : row.dataset.mrow;
                selected = world.military.campaigns.find((x: any) => x.id === log.open) || selected;
                renderPanel();
                focusRow(row.dataset.mrow);
                revision++;
                app.map.drawDynamic();
                return;
            }
            if (e.target.closest('[data-military-fly]') && selected) {
                fly(selected);
                return;
            }
            const summary = e.target.closest('summary'), detail = summary?.parentElement;
            if (detail?.dataset.militaryCampaign) {
                selected = world.military.campaigns.find((c: any) => c.id === detail.dataset.militaryCampaign) || selected;
                revision++;
                app.map.drawDynamic();
            }
        });
        panel.addEventListener('toggle', (e: Event) => {
            if (e.target instanceof HTMLDetailsElement && e.target.id === 'mlMore' && e.target.isConnected) log.more = e.target.open;
        }, true);
        panel.addEventListener('input', (e: Event) => {
            const node = e.target;
            if (!(node instanceof HTMLInputElement) || (e instanceof InputEvent && e.isComposing)) return;
            if (node.id === 'mlQ') log.q = node.value;
            else if (node.id === 'mlFrom') log.from = node.value.trim();
            else if (node.id === 'mlTo') log.to = node.value.trim();
            else return;
            log.page = 0;
            log.open = '';
            clearTimeout(searchTimer);
            searchTimer = window.setTimeout(() => {
                if (!panel.hidden && view === 'history' && node.isConnected) renderPanel();
            }, 220);
        });
        panel.addEventListener('change', (e: Event) => {
            const node = e.target;
            if (node instanceof HTMLSelectElement) {
                if (node.id === 'mlSort') log.sort = node.value;
                else if (node.id === 'mlPeriod') log.period = node.value;
                else if (node.id === 'mlRole') log.role = node.value;
                else if (node.id === 'mlStage') log.stage = node.value;
                else return;
            } else if (node instanceof HTMLInputElement && node.id === 'mlBig') log.big = node.checked;
            else if (node instanceof HTMLInputElement && node.id === 'mlMap') {
                const map = app.map, [x, y] = map.toGrid(0, 0);
                log.area = node.checked ? { x, y, width: map.vw / map.view.s, height: map.vh / map.view.s, wrap: map.W } : null;
            } else return;
            log.page = 0;
            log.open = '';
            renderPanel();
        });
        document.addEventListener('keydown', e => { if (e.key === 'Escape' && !panel.hidden && !e.defaultPrevented && !document.querySelector('dialog[open]')) {
            if (view === 'history' && log.open) {
                const id = log.open;
                log.open = '';
                renderPanel();
                focusRow(id);
                e.preventDefault();
                e.stopImmediatePropagation();
                return;
            }
            hide();
            e.preventDefault();
        } });
    }
    function fly(c: any) {
        const map = app.map, p = route(c, map.W);
        if (!p) return;
        if (!['state', 'alliance', 'army', 'sys'].includes(G.Timeline.layer))
            G.Timeline.setLayer('state');
        if (!enabled) {
            enabled = true;
            const toggle = document.getElementById('tlMilitaryToggle');
            if (toggle) (toggle as any).checked = true;
        }
        // 展示完整行程，避开战事簿。经度跨接缝时仍取短边的中心。
        const sx = map.vw * .37 / Math.max(p.east - p.west, 1);
        const sy = map.vh * .44 / Math.max(p.south - p.north, 1);
        map.flyTo((p.west + p.east) / 2, (p.north + p.south) / 2, Math.max(3, Math.min(sx, sy) / map.fitScale()));
    }
    function stopAnimation() { animation = null; if (raf)
        cancelAnimationFrame(raf); raf = 0; }
    function clear() { clearTimeout(searchTimer); stopAnimation(); drawn = []; routes = []; occupied = null; selection = null; selected = null; page = 0; frame = null; if (panel)
        panel.hidden = true; revision++; }
    function hide() { clearTimeout(searchTimer); selection = null; selected = null; log.open = ''; if (panel)
        panel.hidden = true; revision++; app?.map?.drawDynamic(); }
    function reset() { world = null; time = null; log = initialLog(); enabled = true; clear(); }
    function animate() { raf = 0; if (!animation)
        return; if (G.Timeline?.on === false) {
        stopAnimation();
        return;
    } app?.map?.drawDynamic(); if (performance.now() - animation.start < animation.duration)
        raf = requestAnimationFrame(animate);
    else
        animation = null; }
    function onTime(t: number, { animate: move = false, duration = 420 }: { animate?: boolean; duration?: number } = {}) {
        if (t === time)
            return;
        const previous = time;
        time = t;
        drawn = [];
        frame = null;
        stopAnimation();
        if (enabled && world && previous !== null && visible) {
            const prior = rows(world, previous), next = rows(world, t);
            if (prior.length !== next.length || next.some((c: any, i: number) => c !== prior[i]))
                app.map.draw();
        }
        if (enabled && visible && world && move && previous !== null && month(t) - month(previous) === 1 && rows(world, t).length) {
            animation = { from: previous, start: performance.now(), duration: Math.max(40, Math.min(600, duration)) };
            raf = requestAnimationFrame(animate);
        }
        if (selection) {
            selection = selection.filter((c: any) => G.MilitaryUI.atMonth(c, t));
            if (!selection.length) {
                selection = null;
                if (view === 'here')
                    view = 'month';
            }
            else if (view === 'here' && !selection.includes(selected))
                selected = selection[0];
        }
        if (panel && !panel.hidden && world && (view !== 'history' || !G.Timeline?.playing))
            renderPanel();
        revision++;
    }
    function setEnabled(value: boolean) { if (enabled === !!value)
        return; enabled = !!value; clear(); app?.map?.draw(); }
    const BATTLE_PHASES = ['naval', 'encounter', 'siege', 'battle'];
    function monthList() { return world ? rows(world, time).filter((c: any) => c.battle && G.MilitaryUI.atMonth(c, time)) : []; }
    function totalMob(c: any) { return (c.forces?.attacker?.mobilized || 0) + (c.forces?.defender?.mobilized || 0); }
    function totalDead(c: any) { let n = 0; for (const k of ['attacker', 'defender']) {
        const d = c.forces?.[k]?.deaths;
        if (d)
            n += d.combat + d.disease + d.starvation;
    } return n; }
    function focusRow(id?: string): void {
        const rows = (panel as HTMLElement).querySelectorAll<HTMLButtonElement>('.ml-row');
        const button = id ? Array.from(rows).find(b => b.dataset['mrow'] === id) : rows[0];
        if (!button) return;
        const offset = panel.querySelector('.mr-head')?.offsetHeight || 88;
        panel.scrollTop += button.getBoundingClientRect().top - panel.getBoundingClientRect().top - offset - 6;
        button.focus({ preventScroll: true });
    }
    function limitMonth(): number {
        return log.period === 'full' ? world.E * 12 + 11 : month(time);
    }
    function resolved(c: WarEntry): boolean {
        return Number.isFinite(c.resultTime) && month(c.resultTime) <= limitMonth();
    }
    function dateBound(raw: string, end: boolean): number {
        if (!raw) return end ? Infinity : 0;
        const m = raw.match(/^(\d+)(?:[.年\/-](\d{1,2})月?)?$/);
        if (!m || (m[2] && (Number(m[2]) < 1 || Number(m[2]) > 12))) return NaN;
        return Number(m[1]) * 12 + (m[2] ? Number(m[2]) - 1 : end ? 11 : 0);
    }
    function inArea(c: WarEntry, area: WarArea): boolean {
        const point = c.route?.points?.at(-1);
        if (!point) return false;
        const [x, y] = point, dx = ((x - area.x) % area.wrap + area.wrap) % area.wrap;
        return dx <= area.width && y >= area.y && y <= area.y + area.height;
    }
    function historyList(): WarEntry[] {
        const U = G.MilitaryUI, through = limitMonth(), raw = log.q.trim();
        const from = dateBound(log.from, false), to = dateBound(log.to, true);
        if (!(from <= to)) return [];
        const id = /^#\d+$/.test(raw) ? Number(raw.slice(1)) : log.country;
        const q = /^#\d+$/.test(raw) ? '' : raw;
        const list: WarEntry[] = world.military.campaigns.filter((c: WarEntry) => {
            const start = month(c.startTime), done = resolved(c);
            if (!c.battle || start > through || start < from || start > to) return false;
            if ((log.stage === 'done' && !done) || (log.stage === 'active' && done)) return false;
            if ((log.big && totalMob(c) < 1e4) || (log.sort === 'siege' && !c.siege)) return false;
            if (log.area && !inArea(c, log.area)) return false;
            const lead = (check: (p: number) => boolean) => check(c.attacker) || (c.defender >= 0 && check(c.defender));
            const aid = (check: (p: number) => boolean) => c.allies?.attacker?.some(a => check(a.p)) || c.allies?.defender?.some(a => check(a.p));
            const matches = (check: (p: number) => boolean) => (log.role !== 'aid' && lead(check)) || (log.role !== 'main' && aid(check));
            if (log.country >= 0 && !matches(p => p === log.country)) return false;
            if (id !== log.country && !matches(p => p === id)) return false;
            if (q) {
                const stamp = done ? c.resultTime : time;
                const title = done ? U.title(world, c) : U.placeName(world, c.target, stamp, '边地');
                if (!matches(p => U.name(world, p, stamp).includes(q) || world.polities[p]?.short?.includes(q)) &&
                    (log.role !== 'all' || !title.includes(q))) return false;
            } else if (id < 0 && log.role === 'aid' && !aid(() => true)) return false;
            return true;
        });
        const recent = (a: WarEntry, b: WarEntry) => b.startTime - a.startTime;
        if (log.sort === 'size') list.sort((a, b) => totalMob(b) - totalMob(a) || recent(a, b));
        else if (log.sort === 'deaths') list.sort((a, b) => deathCount(b) - deathCount(a) || recent(a, b));
        else list.sort(recent);
        return list;
    }
    function deathCount(c: WarEntry): number {
        return month(c.endTime) <= limitMonth() ? totalDead(c) : 0;
    }
    function currentList() { return view === 'here' ? (selection || []) : view === 'month' ? monthList() : historyList(); }
    function logRow(c: WarEntry): string {
        const U = G.MilitaryUI, done = resolved(c), t = done ? c.resultTime : time;
        const won = c.status === 'won', open = log.open === c.id, id = esc(c.id);
        const title = done ? U.title(world, c) : U.placeName(world, c.target, t, '边地') + '战事';
        const result = !done ? '战' : c.siege ? (won ? (c.siege.outcome === 'surrender' ? '降' : '克') : (c.siege.outcome === 'relieved' ? '解' : '退')) : (won ? '克' : '退');
        const country = log.country >= 0 ? log.country : /^#\d+$/.test(log.q.trim()) ? Number(log.q.trim().slice(1)) : -1;
        const side = country < 0 ? '' : c.attacker === country ? '主攻' : c.defender === country ? '主守' :
            c.allies?.attacker?.some(a => a.p === country) ? '援攻' : '援守';
        const support = (['attacker', 'defender'] as const).map(k => {
            const allies = c.allies?.[k];
            return allies?.length ? `<small>${k === 'attacker' ? '援攻' : '援守'} · ${allies.map(a => esc(U.name(world, a.p, t))).join('、')}</small>` : '';
        }).join('');
        const stamp = limitMonth() / 12;
        return `<li class="ml-item${open ? ' open' : ''}"><button class="ml-row" data-mrow="${id}" aria-expanded="${open}">
            <time>${U.dateShort(c.startTime)}<small>${done ? '至 ' + U.dateShort(c.resultTime) : '进行中'}</small></time>
            <span class="ml-main"><b>${side ? side + ' · ' : ''}${esc(title)}</b><small><i style="background:${U.colorOf(world, c.attacker)}"></i>${esc(U.name(world, c.attacker, t))} <em>对</em> <i style="background:${U.colorOf(world, c.defender)}"></i>${esc(U.name(world, c.defender, t))}</small>${support}</span>
            <span class="ml-num"><b>${U.short(totalMob(c))}</b><small>${month(c.endTime) <= limitMonth() ? '亡 ' + U.short(totalDead(c)) : '未结算'}</small></span>
            <span class="ml-seal ${done ? won ? 'win' : 'lose' : ''}">${result}</span></button>
            ${open ? `<div class="ml-open">${U.campaign(world, c, { open: true, time: stamp, perspective: country < 0 ? undefined : country })}<div class="tl-city-acts"><button data-mrow="${id}">收起并返回本行</button><button data-mgo="${id}">${done ? '定位决战月' : '定位开战月'}</button></div></div>` : ''}</li>`;
    }
    function warFilters(): string {
        const select = (id: string, label: string, value: string, options: string[][]) =>
            `<select id="${id}" aria-label="${label}">${options.map(([k, text]) => `<option value="${k}"${value === k ? ' selected' : ''}>${text}</option>`).join('')}</select>`;
        return `<div class="ml-filter">
            ${select('mlPeriod', '时间范围', log.period, [['now','截至本月'],['full','全史（含后事）']])}
            ${select('mlStage', '战役状态', log.stage, [['all','全部状态'],['active','进行中'],['done','已结束']])}
            <input id="mlQ" type="search" aria-label="搜索国名、援军、战名或国家编号" placeholder="国名、援军、战名或 #编号" value="${esc(log.q)}" autocomplete="off">
        </div><details id="mlMore"${log.more ? ' open' : ''}><summary>参战角色、日期与地图范围</summary>
        <div class="ml-filter">
            ${select('mlRole', '参战身份', log.role, [['all','主战与支援'],['main','仅主战'],['aid','仅支援']])}
            ${select('mlSort', '排序与类型', log.sort, [['recent','最近开战'],['size','规模最大'],['deaths','伤亡最重'],['siege','只看攻守城']])}
            <input type="text" id="mlFrom" aria-label="开战起始年月" placeholder="起年或 年.月" value="${esc(log.from)}">
            <input type="text" id="mlTo" aria-label="开战结束年月" placeholder="止年或 年.月" value="${esc(log.to)}">
            <label><input id="mlBig" type="checkbox"${log.big ? ' checked' : ''}>万人以上</label>
            <label><input id="mlMap" type="checkbox"${log.area ? ' checked' : ''}>锁定当前视野</label>
        </div><p class="ml-count">按开战月筛选，以胜负已定为结束。锁定视野后按行军终点筛选。伤亡仅含已收兵战役。</p></details>`;
    }
    const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]);
    function renderPanel() {
        if (!world?.military)
            return;
        clearTimeout(searchTimer);
        const scroll = panel.scrollTop, U = G.MilitaryUI;
        const active = document.activeElement, keep = panel.contains(active) && (active instanceof HTMLInputElement || active instanceof HTMLSelectElement) ? active : null;
        if (view === 'here' && !selection?.length)
            view = 'month';
        const list = currentList(), n = Math.max(1, Math.ceil(list.length / PAGE));
        const pg = Math.max(0, Math.min(n - 1, view === 'history' ? log.page : page));
        if (view === 'history') log.page = pg;
        else page = pg;
        const slice = list.slice(pg * PAGE, (pg + 1) * PAGE);
        if (view === 'history' && !slice.some((c: WarEntry) => c.id === log.open)) log.open = '';
        const month0 = monthList(), fighting = month0.filter((c: any) => BATTLE_PHASES.includes(U.atMonth(c, time)?.phase)).length;
        const tabs = `<nav class="ml-tabs">${selection?.length ? `<button data-mtab="here" class="${view === 'here' ? 'on' : ''}">此处<small>${selection.length}</small></button>` : ''}<button data-mtab="month" class="${view === 'month' ? 'on' : ''}">当月战斗<small>${month0.length}</small></button><button data-mtab="history" class="${view === 'history' ? 'on' : ''}">历代战役</button></nav>`;
        let body = '', headline = U.date(time);
        let info = `本月 ${month0.length} 场战役${fighting ? ' · ' + fighting + ' 场正在交战' : ''}`;
        if (view === 'history') {
            const results: WarEntry[] = list, done = results.filter(resolved);
            const big = results.filter(c => totalMob(c) >= 1e4).length, dead = results.reduce((s, c) => s + deathCount(c), 0);
            const country = log.country < 0 ? '' : world.polities[log.country]?.short + ' #' + log.country;
            const scope = [country, log.period === 'full' ? '全史' : '截至' + U.date(time), log.q.trim(),
                log.role === 'main' ? '主战' : log.role === 'aid' ? '支援' : '',
                log.stage === 'done' ? '已结束' : log.stage === 'active' ? '进行中' : '',
                log.from || log.to ? (log.from || '起初') + '–' + (log.to || '至今') : '',
                log.big ? '万人以上' : '', log.sort === 'siege' ? '攻守城' : '', log.area ? '已锁定视野' : ''].filter(Boolean);
            headline = `历代战役 · ${list.length.toLocaleString('zh-CN')} 场`;
            info = esc(scope.join(' · '));
            const invalid = !(dateBound(log.from, false) <= dateBound(log.to, true));
            body = `<div class="mr-sum ml-sum"><div><b>${done.length.toLocaleString('zh-CN')}</b><small>已结束</small></div><div><b>${big.toLocaleString('zh-CN')}</b><small>万人以上</small></div><div><b>${results.filter(c => c.siege).length.toLocaleString('zh-CN')}</b><small>攻守城</small></div><div><b>${U.short(dead)}</b><small>战病饥亡</small></div></div>
                ${warFilters()}
                <div class="tl-city-acts ml-tools">${country ? '<button data-mcountry>返回本国战史</button>' : ''}<button data-mreset>清除全部筛选</button></div>
                <ol class="ml-list">${slice.map(logRow).join('') || `<li class="tf-none" role="status">${invalid ? '请输入年份或年.月，月份为 1 至 12，起点不得晚于终点。' : '没有符合条件的战役。'}</li>`}</ol>`;
        }
        else {
            body = `<div class="military-body">${slice.map((c: any) => U.campaign(world, c, { open: c === selected, time })).join('') || '<p class="tf-none">这个月没有交战。可以切到“历代战役”查看过去的战斗。</p>'}</div>`;
        }
        const pager = list.length > PAGE ? `<div class="tl-city-acts mr-pager"><button data-military-page="-1"${pg === 0 ? ' disabled' : ''}>上一页</button><span>${pg + 1} / ${n}</span><button data-military-page="1"${pg + 1 >= n ? ' disabled' : ''}>下一页</button></div>` : '';
        panel.innerHTML = `<button class="tl-icon tl-city-x" data-military-close aria-label="关闭战事簿"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
      <header class="tf-head mr-head"><p class="tf-eyebrow"><i></i>战事簿</p><h3>${headline}</h3><p class="tf-sub" role="status">${info}</p></header>${tabs}${body}${pager}
      ${selected && view !== 'history' ? `<footer class="tl-city-acts tf-acts"><button class="pri" data-military-fly>定位所选战役</button></footer>` : ''}`;
        panel.hidden = false;
        panel.scrollTop = scroll;
        if (keep && view === 'history') {
            const target = document.getElementById(keep.id);
            target?.focus({ preventScroll: true });
            if (target instanceof HTMLInputElement && keep instanceof HTMLInputElement && keep.selectionStart != null)
                target.setSelectionRange(keep.selectionStart, keep.selectionEnd);
        }
    }
    function openCampaign(id: string) {
        if (G.Timeline?.data)
            world = G.Timeline.data;
        const c = world?.military?.campaigns.find((x: any) => x.id === id);
        if (!c)
            return;
        G.Timeline?.clearDetails();
        G.Person?.hide();
        G.City?.close();
        if (!world.military.campaigns.length)
            return;
        if (time === null && G.Timeline)
            time = G.Timeline.year;
        const st = G.MilitaryUI.atMonth(c, time);
        if (st && c.resultTime > (month(time) + 1) / 12 - 1e-7) {
            view = 'here';
            selection = [c];
            selected = c;
            page = 0;
            renderPanel();
            revision++;
            app.map.drawDynamic();
            return;
        }
        view = 'history';
        log = initialLog();
        if (month(c.startTime) > month(time)) log.period = 'full';
        log.open = id;
        selected = c;
        const L = historyList(), k = L.indexOf(c);
        log.page = k < 0 ? 0 : Math.floor(k / PAGE);
        renderPanel();
        revision++;
        app.map.drawDynamic();
        requestAnimationFrame(() => { if (!panel.hidden && log.open === id) focusRow(id); });
    }
    function openLog(tab = 'month', country = -1) {
        if (G.Timeline?.data) world = G.Timeline.data;
        if (!world?.military) return;
        G.Timeline?.clearDetails();
        G.Person?.hide();
        G.City?.close();
        log = initialLog(country);
        view = tab;
        time = G.Timeline.year;
        selection = null;
        renderPanel();
        panel.scrollTop = 0;
    }
    function markerAt(sx: number, sy: number) {
        if (!enabled) return null;
        for (let i = drawn.length-1; i>=0; i--) {
            const m = drawn[i];
            if (m.box ? sx>=m.box[0] && sx<=m.box[2] && sy>=m.box[1] && sy<=m.box[3]
                : Math.hypot(sx-m.x,sy-m.y)<=m.r) return m;
        }
        return null;
    }
    function hit(sx: number, sy: number) {
        const marker = markerAt(sx,sy);
        if (!marker) return false;
        G.Timeline?.pause();
        G.Timeline?.clearDetails();
        G.Person?.hide();
        G.City?.close();
        selection = marker.camps ? [...marker.camps] : [marker.cp];
        selected = selection[0];
        page = 0;
        view = 'here';
        renderPanel();
        revision++;
        app?.map?.drawDynamic();
        return true;
    }
    // 在连续的世界坐标中平滑格网转角。端点与真实路线一致，不把相邻战役拼成一条行军线。
    function route(cp: { route?: { points?: number[][]; kind?: string } }, W: number): MarchPath | null {
        const cached = paths.get(cp);
        if (cached) return cached;
        const raw: number[][] | undefined = cp.route?.points;
        if (!raw?.length)
            return null;
        const line = [raw[0]];
        for (const [x, y] of raw.slice(1)) {
            const last = line.at(-1) as number[], next = x - Math.round((x - last[0]) / W) * W;
            if (next !== last[0] || y !== last[1])
                line.push([next, y]);
        }
        const points = [line[0]], lengths = [0];
        let west = line[0][0], east = west, north = line[0][1], south = north;
        const add = ([x, y]: number[]) => {
            const p = points.at(-1) as number[], d = Math.hypot(x - p[0], y - p[1]);
            if (d < 1e-6) return;
            points.push([x, y]);
            lengths.push((lengths.at(-1) as number) + d);
            west = Math.min(west, x);
            east = Math.max(east, x);
            north = Math.min(north, y);
            south = Math.max(south, y);
        };
        // 直线航程略作弯曲；陆路只在原有通道内圆角。
        if (cp.route?.kind === 'sea-crossing' && line.length <= 3) {
            const [a, b] = line[0], [x, y] = line.at(-1) as number[];
            line.splice(1, line.length - 2, [(a + x) / 2 - (y - b) * .19, (b + y) / 2 + (x - a) * .19]);
        }
        const mid = (a: number[], b: number[]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        const smooth = line.map((p: any, i: number) => i && i < line.length - 1 ? mid(p, mid(line[i - 1], line[i + 1])) : p);
        for (let i = 1; i < smooth.length - 1; i++) {
            const a = points.at(-1) as number[], p = smooth[i], b = i === smooth.length - 2 ? smooth.at(-1) : mid(p, smooth[i + 1]);
            const n = smooth.length === 3 ? 20 : 6;
            for (let j = 1; j <= n; j++) {
                const t = j / n, u = 1 - t;
                add([a[0] * u * u + p[0] * 2 * u * t + b[0] * t * t, a[1] * u * u + p[1] * 2 * u * t + b[1] * t * t]);
            }
        }
        add(line.at(-1) as number[]);
        const path = { points, lengths, total: lengths[lengths.length - 1], west, east, north, south };
        paths.set(cp, path);
        return path;
    }
    function position(path: MarchPath, progress: number) {
        const d = Math.max(0, Math.min(1, progress)) * path.total;
        let lo = 0, hi = path.points.length - 1;
        if (!hi) return path.points[0];
        while (hi > lo + 1) {
            const i = (lo + hi) >>> 1;
            if (path.lengths[i] < d) lo = i;
            else hi = i;
        }
        const a = path.points[lo], b = path.points[hi], t = (d - path.lengths[lo]) / (path.lengths[hi] - path.lengths[lo]);
        return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
    const PAPER = '#fffef8';
    // 从领土原色派生深色墨线，三个通道同倍率拉开，保持色相。灰色国保持灰色。
    function armyInk(p: number, label = false) {
        const rgb = world.polities[p].color;
        const hi = Math.max(...rgb), lo = Math.min(...rgb), mid = (hi + lo) / 2;
        const light = Math.min(mid, label ? 74 : 109);
        const gain = Math.min(2.5, 2 * light / Math.max(1, hi - lo));
        return 'rgb(' + Array.from(rgb, (v: any) => Math.round(light + (v - mid) * gain)).join(',') + ')';
    }
    const SERIF = '"Noto Serif SC", "Source Han Serif SC", "Songti SC", SimSun, serif';
    const flame = new Path2D('M0 10 C-8 10 -10 2 -5 -5 Q-5 -1 -3 0 C-4 -5 2 -8 0 -14 C9 -6 11 9 0 10Z');
    let routes: any[] = [], occupied: any = null, visible = false;
    // 先让地名避开当月通道，播放时只更新前锋和战报，画面不会逐帧跳字。
    function layout(map: any, H: any, t: number, filter: ((c: any) => boolean) | undefined, reserve: (box: number[]) => void, overlaps: (...box: number[]) => boolean) {
        if (world !== H) {
            world = H;
            time = null;
            clear();
        }
        onTime(t);
        frame = null;
        routes = [];
        occupied = overlaps;
        visible = !!(enabled && filter && H.military);
        if (!visible) return;
        const v = map.view, s = v.s;
        function project(cp: any, unit: any, side: string | null) {
            const p = route(unit, map.W);
            if (!p || p.north * s + v.y > map.vh + 40 || p.south * s + v.y < -40) return;
            for (const k of map.lineCopies(p.west - 40 / s, p.east + 40 / s)) {
                const ox = v.x + k * map.W * s;
                const at = (t: number) => {
                    const [x, y] = position(p, t);
                    return [ox + s * x, v.y + s * y];
                };
                const len = p.total * s;
                routes.push({ cp, side, at, len, ink: armyInk(side ? unit.p : cp.attacker) });
                if (side) continue;
                const r = len > 125 ? 13 : 9, n = Math.ceil(len / r);
                for (let i = 0; i <= n; i++) {
                    const [x, y] = at(i / (n || 1));
                    if (x >= -r && x <= map.vw + r && y >= -r && y <= map.vh + r)
                        reserve([x - r, y - r, x + r, y + r]);
                }
            }
        }
        for (const cp of rows(H, t)) {
            if (!filter?.(cp)) continue;
            project(cp, cp, null);
            for (const side of ['attacker', 'defender'])
                for (const ally of cp.allies?.[side] || [])
                    project(cp, ally, side);
        }
    }
    // 以屏幕弧长控制箭身粗细与箭镞长度，短程与远征在不同缩放下都能看出方向。
    function arrow(c: CanvasRenderingContext2D, at: (t: number) => number[], length: number, start: number, end: number, ink: string, width: number, dash: boolean) {
        const span = length * Math.abs(end - start);
        if (span < 5) return;
        const L = Math.min(span * .44, width * 2.45), tip = at(end), neck = end - Math.sign(end - start) * L / length;
        const n = Math.ceil((span - L) / 5);
        const axis = Array.from({ length: n + 1 }, (_: any, i: number) => at(start + (neck - start) * i / n));
        const left: number[][] = [], right: number[][] = [];
        for (let i = 0; i <= n; i++) {
            const a = axis[Math.max(0, i - 1)], b = axis[i + 1] || tip, p = axis[i];
            const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
            const off = (w: number) => [p[0] - Math.sin(angle) * w, p[1] + Math.cos(angle) * w];
            const radius = width * (.21 + .29 * i / n);
            left.push(off(radius));
            right.push(off(-radius));
            if (i === n) {
                const wing = Math.min(width * 1.32, L * .62);
                left.push(off(wing));
                right.push(off(-wing));
            }
        }
        const outline = new Path2D();
        if (dash) {
            outline.moveTo(...(axis[0] as [number, number]));
            for (const p of axis.slice(1)) outline.lineTo(...(p as [number, number]));
            c.setLineDash([6, 5]);
            c.strokeStyle = PAPER;
            c.lineWidth = width + 2;
            c.stroke(outline);
            c.strokeStyle = ink;
            c.lineWidth = width;
            c.stroke(outline);
            c.setLineDash([]);
            left.splice(0, n);
            right.splice(0, n);
        }
        const shape = new Path2D();
        shape.moveTo(...(left[0] as [number, number]));
        for (const pt of [...left.slice(1), tip, ...right.reverse()]) shape.lineTo(...(pt as [number, number]));
        shape.closePath();
        c.strokeStyle = PAPER;
        c.lineWidth = Math.max(2.4, Math.min(5.8, width * .37));
        c.stroke(shape);
        c.fillStyle = ink;
        c.fill(shape);
    }
    function draw(c: CanvasRenderingContext2D, map: any) {
        drawn = [];
        if (!enabled || !routes.length) return;
        const mix = animation ? Math.min(1, (performance.now() - animation.start) / animation.duration) : 1;
        if (!frame) {
            frame = new Map<any, any>();
            for (const { cp } of routes)
                if (!frame.has(cp))
                    frame.set(cp, { state: G.MilitaryUI.atMonth(cp, time), before: animation && G.MilitaryUI.atMonth(cp, animation.from) });
        }
        const active = frame.has(selected), notes: any[] = [], fires: any[] = [], U = G.MilitaryUI;
        const detail = map.zoomRel() >= 7;
        c.save();
        c.lineCap = c.lineJoin = 'round';
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        const order = routes.slice().sort((a: any, b: any) => Number(a.cp === selected) - Number(b.cp === selected) || Number(!!b.side) - Number(!!a.side) || a.len - b.len);
        for (const { cp, at, len, side, ink } of order) {
            const { state, before } = frame.get(cp);
            if (!state) continue;
            const on = selected === cp, dim = active && !on;
            c.globalAlpha = dim ? .32 : 1;
            const unit = side || 'attacker', prev = before?.[unit], now = state[unit];
            const progress = prev?.active ? prev.progress + (now.progress - prev.progress) * mix : now.progress;
            const back = state.finished && cp.status !== 'won';
            const sea = cp.route.kind === 'sea-crossing';
            if (side) {
                if (!back && (detail || on))
                    arrow(c, at, len, 0, progress, ink, 3.6, true);
                continue;
            }
            const nodes: { at: number; phase: string; attacker: { progress: number } }[] = U.timelineOf ? U.timelineOf(cp) : (cp.timeline || []);
            const peak = back ? nodes.reduce((mx, n) => Math.max(mx, n.attacker?.progress || 0), progress) : progress;
            const width = Math.min(on ? 21 : 17, 4.4 + len * .027, Math.max(3, len * peak * .16));
            const decided = state.finished && month(cp.resultTime) === month(time);
            const clash = BATTLE_PHASES.includes(state.phase) || decided;
            const naval = sea && cp.naval?.fought && nodes.find((n) => n.phase === 'naval');
            const showNaval = naval && month(naval.at) === month(time);
            const atSea = cp.battle?.kind === 'naval' || state.phase === 'naval';
            const contact = nodes.find((n) => n.phase === 'battle');
            const front = atSea ? .5 : cp.siege ? 1 : contact?.attacker.progress ?? peak;
            const tip = clash && len > 36 ? Math.min(peak, front - Math.min(.25, (width * .55 + 10) / len)) : peak;
            if (!back && !state.finished && progress < .97 && (detail || on)) {
                c.strokeStyle = ink;
                c.globalAlpha *= .58;
                c.lineWidth = 1.6;
                c.setLineDash([3, 5]);
                c.beginPath();
                c.moveTo(...(at(progress) as [number, number]));
                for (let i = 1; i <= 40; i++) c.lineTo(...(at(progress + (1 - progress) * i / 40) as [number, number]));
                c.stroke();
                c.setLineDash([]);
                c.globalAlpha = dim ? .32 : 1;
            }
            if (back) {
                if (decided) {
                    c.save();
                    c.globalAlpha *= .52;
                    arrow(c, at, len, 0, tip, ink, width * .75, false);
                    c.restore();
                }
                arrow(c, at, len, peak, progress, ink, Math.min(5, width), true);
            }
            else {
                arrow(c, at, len, 0, tip, ink, width, false);
                // 渡海用白色短划标出航道，仍保留出兵国的箭身底色。
                if (sea && len * tip > 55) {
                    c.beginPath();
                    c.moveTo(...(at(0) as [number, number]));
                    for (let j = 1; j <= 32; j++) c.lineTo(...(at(tip * .65 * j / 32) as [number, number]));
                    c.strokeStyle = PAPER;
                    c.lineWidth = Math.max(1.2, width * .14);
                    c.setLineDash([5, 7]);
                    c.stroke();
                    c.setLineDash([]);
                }
            }
            const [x, y] = at(0);
            if (len > 44 || !clash) {
                c.fillStyle = PAPER;
                c.strokeStyle = ink;
                c.lineWidth = 1.9;
                c.beginPath();
                c.arc(x, y, on || len > 165 ? 4.2 : 3.1, 0, Math.PI * 2);
                c.fill();
                c.stroke();
            }
            const steps = Math.ceil(len * peak / 11);
            for (let j = 0; j <= steps; j++) {
                const [x, y] = at(peak * j / (steps || 1));
                drawn.push({ x, y, r: Math.max(7, width * .64), cp });
            }
            if (dim) continue;
            if (showNaval)
                fires.push({ pt: at(.5), cp, stamp: naval.at, text: state.phase === 'naval' ? '海战' : cp.naval.won ? '海战告捷' : '海战失利' });
            if (clash && !atSea) {
                const stamp = decided ? cp.resultTime : time;
                const place = U.placeName(world, cp.target, stamp, '');
                let text;
                if (!decided) text = cp.siege ? '围攻' + place : place + '交战';
                else if (back) text = place + '败退';
                else if (cp.control?.to === cp.attacker) text = '攻取' + (place || '边地');
                else text = place + '告捷';
                fires.push({ pt: at(front), cp, stamp, text });
            }
            if (on || len > 112 || (detail && len >= 68)) {
                const label = U.name(world, cp.attacker, cp.startTime);
                const force = U.short(cp.forces.attacker.mobilized);
                notes.push({ pt: [x, y], cp, text: label, sub: Math.floor(cp.startTime) + ' 年 · ' + force + ' 人' });
            }
        }
        c.globalAlpha = 1;
        const boxes: number[][] = [];
        const groups: any[] = [];
        for (const f of fires.reverse()) {
            const [x, y] = f.pt;
            if (x < -16 || x > map.vw + 16 || y < -16 || y > map.vh + 16) continue;
            const group = groups.find((g: any) => Math.hypot(g.pt[0] - x, g.pt[1] - y) < 20);
            if (group) {
                group.camps.add(f.cp);
                continue;
            }
            f.camps = new Set([f.cp]);
            groups.push(f);
            boxes.push([x - 9, y - 13, x + 9, y + 11]);
            c.save();
            c.translate(x, y);
            const z = f.cp === selected ? 1.3 : detail ? 1 : .79;
            c.scale(z, z);
            c.strokeStyle = PAPER;
            c.lineWidth = 3.7;
            c.stroke(flame);
            c.fillStyle = '#d63928';
            c.fill(flame);
            c.restore();
        }
        const caption = ({ pt: [x, y], cp, text, sub, camps }: any) => {
            const fs = sub ? 17 : 15, font = 'bold ' + fs + 'px ' + SERIF;
            c.font = font;
            const w = Math.max(c.measureText(text).width, sub ? c.measureText(sub).width * .76 : 0) / 2 + 5, h = sub ? 20 : 11;
            for (const [dx, dy] of [[1,0],[-1,0],[0,-1],[0,1],[1,-1],[-1,-1],[1,1],[-1,1]]) {
                const sx = x + dx * (w + 13), sy = y + dy * (h + 16), box = [sx-w, sy-h, sx+w, sy+h];
                if (box[0] < 3 || box[2] > map.vw - 3 || box[1] < 3 || box[3] > map.vh - 3 || occupied(...box) ||
                    boxes.some(b => b[0] < box[2] && b[2] > box[0] && b[1] < box[3] && b[3] > box[1])) continue;
                boxes.push(box);
                c.strokeStyle = PAPER;
                c.lineWidth = 4;
                c.strokeText(text, sx, sy - (sub ? 8 : 0));
                c.fillStyle = armyInk(cp.attacker, true);
                c.fillText(text, sx, sy - (sub ? 8 : 0));
                if (sub) {
                    c.font = '600 12px ' + SERIF;
                    c.strokeText(sub, sx, sy + 9);
                    c.fillText(sub, sx, sy + 9);
                }
                drawn.push({ box, cp, camps });
                break;
            }
        };
        for (const f of groups) {
            drawn.push({ x: f.pt[0], y: f.pt[1], r: 14, cp: f.cp, camps: f.camps });
            if (detail || selected === f.cp || f.camps.size > 1 || map.zoomRel() >= 4)
                caption({ ...f, text: f.camps.size > 1 ? f.camps.size + ' 场交战' : U.dateShort(f.stamp) + '  ' + f.text });
        }
        for (const note of notes.reverse()) caption(note);
        c.restore();
    }
    G.MilitaryMap = { openLog, openCampaign, get open() { return !!panel && !panel.hidden; }, init, layout, draw, hit, hasHit: (sx:number,sy:number) => !!markerAt(sx,sy), onTime, reset, hide, setEnabled, get enabled() { return enabled; }, get revision() { return revision; } };
})(window);
