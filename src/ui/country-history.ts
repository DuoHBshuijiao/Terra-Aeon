/* 从已加载的世界史按需编纂。没有 Worker 注册、定时轮询或存档写入。 */
(function (G) {
    'use strict';
    type Entry = [number, string];
    type Ruler = [number, string, string, number, unknown?, unknown?, string?, number?, string?, number?];
    interface Polity {
        born: number;
        died?: number | null;
        lin?: number;
        restoreOf?: number;
        restoreYear?: number;
        names?: Entry[];
        gov?: Entry[];
        houses?: Entry[];
        rulers?: Ruler[];
        caps?: [number, number, number][];
        ideaAdopt?: [number, number][];
        creationCurrent?: { year: number; rulerUnresolved?: boolean };
    }
    interface RecordEvent {
        eventId?: string | number;
        kind: string;
        time: number;
        text?: string;
        brief?: string;
        p?: number;
        q?: number;
        kids?: number[];
        paths?: { country: number }[];
        campaign?: number | string;
        allianceId?: number;
    }
    type Side = 'attacker' | 'defender';
    interface Campaign {
        id: number | string;
        attacker: number;
        defender: number;
        startTime: number;
        endTime?: number;
        resultTime?: number;
        battle?: unknown;
        status?: string;
        allies?: Partial<Record<Side, { p: number; deaths?: number }[]>>;
        forces?: Partial<Record<Side, { deaths?: { combat: number; disease: number; starvation: number } }>>;
    }
    interface History {
        E: number;
        events: RecordEvent[];
        polities: Polity[];
        military?: { campaigns: Campaign[] };
        ideas?: { name: string }[];
        provinces?: { hist: (string | number)[]; abolished?: number | null }[];
    }
    interface Life {
        summary: string;
        events: { year: number; month: number; text: string }[];
    }
    interface Context {
        data: History;
        country: number;
        year: number;
        world: string;
        seed: string | number;
        version: string;
        date: HistoryDateApi;
        name: (p: number, time: number) => string;
        city: (id: number, time: number) => string;
        province: (id: number, time: number) => string;
        concerns: (e: RecordEvent, p: number) => boolean;
        campaignName: (c: Campaign) => string;
        life: (h: History, p: number, i: number) => Life | null;
        accession: Record<string, string>;
        fates: Record<string, string>;
    }
    interface Options {
        lineage: boolean;
        throughMonth: boolean;
        stories: boolean;
        markdown: boolean;
    }
    interface Result {
        text: string;
        file: string;
        stats: string;
        missing: string[];
    }
    interface Job {
        cancelled(): boolean;
        progress(done: number, total: number): void;
    }
    interface Binding {
        read(): Context;
        valid(): boolean;
        changeTime(limited: boolean): void;
        military(): 'ready' | 'failed' | 'loading';
        wait(): Promise<unknown>;
    }
    const defaults: Options = { lineage: false, throughMonth: false, stories: true, markdown: false };
    const textOf = (value: string) => value.replace(/[\r\n\t]+/g, ' ').trim();
    const named = (ctx: Context, p: number, time: number) => {
        const q = ctx.data.polities[p];
        if (!q) return '地方部族';
        const y = Math.max(q.born, Math.min(q.died ?? time, time));
        return ctx.name(p, y) || '未详国名';
    };
    const until = (ctx: Context, opt: Options) => (opt.throughMonth ? ctx.date.time(ctx.year) : ctx.data.E + 11 / 12);
    // 复国链可跨多代。只沿显式国统和复国关系，不能按同名、父国、藩属或地图高亮合并。
    function members(ctx: Context, opt: Options): number[] {
        if (!opt.lineage) return [ctx.country];
        const { polities } = ctx.data,
            end = until(ctx, opt);
        const lines = new Map<number, number[]>(),
            links = new Map<number, number[]>();
        const add = (map: Map<number, number[]>, a: number, b: number) => {
            const row = map.get(a);
            if (row) row.push(b);
            else map.set(a, [b]);
        };
        polities.forEach((q, p) => {
            if (q.born > end) return;
            if (q.lin != null && q.lin >= 0) add(lines, q.lin, p);
            const r = q.restoreOf;
            if (r != null && r >= 0 && polities[r]?.born <= end && (q.restoreYear ?? q.born) <= end) {
                add(links, p, r);
                add(links, r, p);
            }
        });
        const ids = new Set([ctx.country]);
        for (const p of ids) {
            const line = polities[p].lin;
            if (line != null) {
                for (const id of lines.get(line) ?? []) ids.add(id);
                lines.delete(line);
            }
            for (const id of links.get(p) ?? []) ids.add(id);
        }
        return [...ids]
            .filter((p) => polities[p].born <= end)
            .sort((a, b) => polities[a].born - polities[b].born || a - b);
    }
    function roles(c: Campaign, ids: Set<number>) {
        const roles: [number, Side, boolean][] = [];
        for (const side of ['attacker', 'defender'] as const) {
            if (ids.has(c[side])) roles.push([c[side], side, false]);
            for (const aid of c.allies?.[side] ?? []) if (ids.has(aid.p)) roles.push([aid.p, side, true]);
        }
        return roles;
    }
    function deaths(c: Campaign, p: number, side: Side, ally: boolean) {
        const allies = c.allies?.[side] ?? [];
        if (ally) return allies.find((a) => a.p === p)?.deaths;
        const d = c.forces?.[side]?.deaths;
        if (!d) return undefined;
        const total = d.combat + d.disease + d.starvation - allies.reduce((n, a) => n + (a.deaths ?? 0), 0);
        return Number.isFinite(total) && total >= 0 ? total : undefined;
    }
    function check(job: Job) {
        if (job.cancelled()) throw new DOMException('已取消整理', 'AbortError');
    }
    const nextFrame = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
    // 分段让出主线程，每次任务只有一份临时索引。事件总量再大也不为每位君主重扫世界史。
    async function compile(ctx: Context, opt: Options, job: Job): Promise<Result> {
        const { data: h, date } = ctx,
            end = until(ctx, opt),
            last = date.index(end);
        const within = (time: number | undefined | null): time is number =>
            time != null && Number.isFinite(time) && date.index(time) <= last;
        if (!h.polities[ctx.country] || !within(h.polities[ctx.country].born))
            throw new Error('所选月份早于本国建国。');
        const ids = new Set(members(ctx, opt)),
            detailed = opt.stories && !opt.throughMonth;
        const missing: string[] = [],
            lines: string[] = [],
            tag = (level: number, label: string) => {
                if (lines.length) lines.push('');
                lines.push(opt.markdown ? '#'.repeat(level) + ' ' + label : level === 1 ? label : '【' + label + '】');
            };
        const append = (label: string) => lines.push((opt.markdown ? '- ' : '') + textOf(label));
        const dateOf = (time: number) => date.shortLabel(time);
        const countries = [...ids].map((p) => {
            const q = h.polities[p],
                title = named(ctx, p, end);
            const rulers = (q.rulers ?? []).map((r, i) => ({ r, i })).filter(({ r }) => within(r[0]));
            return { p, q, title, rulers, local: [] as RecordEvent[] };
        });
        const byId = new Map(countries.map((c) => [c.p, c]));
        const primary = named(ctx, ctx.country, end),
            since = Math.min(...countries.map((c) => c.q.born));
        const total = countries.reduce((n, c) => n + c.rulers.length, 0);
        let done = 0,
            chapters = 0,
            mark = performance.now();
        const pause = async () => {
            job.progress(done, total);
            await nextFrame();
            check(job);
            mark = performance.now();
        };
        check(job);
        tag(1, primary + ' · ' + (opt.throughMonth ? '截至' + dateOf(end) : '全史'));
        append(`世界　${ctx.world}　种子 ${ctx.seed}　星球推演 ${ctx.version}　国史档案 v1`);
        append(
            `范围　${opt.lineage ? '同国统含复国' : '本政权'} · ${dateOf(since)} 至 ${dateOf(end)} · ${detailed ? '模拟记录及生成叙事' : '仅模拟记录'}`
        );
        append(`所选政权　${ctx.country} · 标题取范围内最后在册的国名。`);
        if (opt.throughMonth) append('按所选月末截取。为免提前透露后事，不附完整生平推写和跨月战事综述。');
        tag(2, '政权沿革与统治概况');
        for (const { p, q, title, rulers } of countries) {
            tag(3, `${title}（政权 ${p}）`);
            append(
                `${dateOf(q.born)} 立国 · ${within(q.died) ? dateOf(q.died) + ' 终结' : '截至期末仍存续'} · ${rulers.length} 位君主`
            );
            if (q.restoreOf != null && q.restoreOf >= 0 && within(q.restoreYear ?? q.born))
                append('复国自 ' + named(ctx, q.restoreOf, q.restoreYear ?? q.born) + '（政权 ' + q.restoreOf + '）');
            for (const [type, items] of [
                ['国名', q.names],
                ['王朝', q.houses],
                ['官制', q.gov]
            ] as const)
                for (const [t, label] of items ?? []) if (within(t)) append(dateOf(t) + '　' + type + '　' + label);
            for (const [t, ci, region] of q.caps ?? [])
                if (within(t)) append(dateOf(t) + '　都城　' + ((ci >= 0 && ctx.city(ci, t)) || '地区 ' + region));
            for (const [id, t] of q.ideaAdopt ?? [])
                if (within(t)) append(dateOf(t) + '　接纳思潮　' + (h.ideas?.[id]?.name || '未详'));
            if (!rulers.length) missing.push(title + '无已载入的君主世系');
        }
        const provinces: string[] = [];
        h.provinces?.forEach((v, i) => {
            for (let j = 0; j < v.hist.length; j += 3) {
                const p = Number(v.hist[j + 1]),
                    t = Number(v.hist[j]);
                if (!ids.has(p) || !within(t)) continue;
                const next = Number(v.hist[j + 3] ?? v.abolished ?? Infinity),
                    stop = Math.min(next, h.polities[p].died ?? Infinity);
                provinces.push(
                    `${dateOf(t)} 至 ${within(stop) ? dateOf(stop) : '期末'}　${ctx.province(i, t)} · 政权 ${p}`
                );
            }
        });
        if (provinces.length) {
            tag(3, '辖省沿革');
            provinces.forEach(append);
        }
        await pause();
        const entries: { time: number; id: number; line: string }[] = [],
            seen = new Set<RecordEvent | string>();
        for (let i = 0; i < h.events.length; i++) {
            if (i % 256 === 0 && performance.now() - mark > 10) await pause();
            const e = h.events[i];
            if (!within(e.time)) continue;
            // 通常只有一两个直接当事国。只有盟约需要按当时的成员表认定。
            const match = new Set<number>();
            const include = (id?: number) => {
                if (id != null && ids.has(id)) match.add(id);
            };
            include(e.p);
            include(e.q);
            e.kids?.forEach(include);
            e.paths?.forEach((item) => include(item.country));
            if (e.allianceId != null) {
                for (const id of ids) if (ctx.concerns(e, id)) match.add(id);
            }
            if (!match.size) continue;
            const key = e.eventId == null ? e : 'event:' + e.eventId;
            if (seen.has(key)) continue;
            seen.add(key);
            for (const id of match) byId.get(id)!.local.push(e);
            const body = opt.throughMonth && e.kind === 'campaign' ? '战事纪要，详见当期战役记录' : e.text || e.brief;
            if (!body) missing.push('事件 ' + (i + 1) + ' 缺少原文');
            entries.push({
                time: e.time,
                id: i,
                line: `${dateOf(e.time)}　${body || '未载入原文'}　〔事件 ${i + 1}〕`
            });
        }
        entries.sort((a, b) => a.time - b.time || a.id - b.id);
        tag(2, `编年 · 模拟记录（${entries.length} 条）`);
        let year = NaN;
        for (const row of entries) {
            if (date.year(row.time) !== year) {
                year = date.year(row.time);
                tag(3, '第 ' + year + ' 年');
            }
            append(row.line);
        }
        if (!entries.length) append('本期未查到相关事件。');
        const battles = new Map<string | number, { time: number; line: string }>();
        if (!h.military) missing.push('军史未载入，战役明细不完整');
        for (const c of h.military?.campaigns ?? []) {
            if (!within(c.startTime) || battles.has(c.id)) continue;
            const participants = roles(c, ids);
            if (!participants.length) continue;
            if (performance.now() - mark > 10) await pause();
            const result = within(c.resultTime),
                closed = within(c.endTime);
            const sides = participants
                .map(([p, side, ally]) => {
                    const dead = closed ? deaths(c, p, side, ally) : undefined;
                    const role = (side === 'attacker' ? '攻方' : '守方') + (ally ? '援军' : '主力');
                    return `政权 ${p} · ${role}${dead == null ? '' : ' · 本国损失 ' + dead + ' 人'}`;
                })
                .join('，');
            const name =
                opt.throughMonth || !result
                    ? named(ctx, c.attacker, c.startTime) + ' 对 ' + named(ctx, c.defender, c.startTime)
                    : ctx.campaignName(c);
            let status = '本期未见结局';
            if (result)
                status = !c.battle
                    ? '未交战'
                    : c.status === 'won'
                      ? '攻方胜'
                      : c.status === 'lost'
                        ? '守方胜'
                        : '已结战';
            battles.set(c.id, {
                time: c.startTime,
                line: `${dateOf(c.startTime)}　${name}　${sides} · ${status}　〔战役 ${c.id}〕`
            });
        }
        tag(2, `战役明细（${battles.size} 场）`);
        [...battles.values()].sort((a, b) => a.time - b.time).forEach((b) => append(b.line));
        if (!battles.size) append(h.military ? '本期未查到参战记录。' : '军史未载入。');
        const chaptersByCountry = countries.map((c) => {
            const { p, q, title, rulers } = c;
            const index = rulers.map(({ r, i }) => {
                const stop = q.rulers?.[i + 1]?.[0] ?? q.died;
                const unknown = q.creationCurrent?.rulerUnresolved && within(q.creationCurrent.year) && !within(stop);
                const fate = within(stop)
                    ? dateOf(stop) + ' 结束在位' + (r[8] && ctx.fates[r[8]] ? ' · ' + ctx.fates[r[8]] : '')
                    : unknown
                      ? '终局在任情况未详'
                      : '截至期末在位';
                const house = q.houses?.[r[3]];
                const label = `${title} · 第 ${i + 1} 位　${r[1] || '姓名未详'}`;
                const facts = [
                    house && within(house[0]) ? house[1] : '王朝未详',
                    r[2],
                    dateOf(r[0]) + ' 即位',
                    r[6] ? ctx.accession[r[6]] : '',
                    r[7] ? r[7] + ' 岁即位' : '',
                    fate
                ]
                    .filter(Boolean)
                    .join(' · ');
                return { label, facts, i, p };
            });
            return { index, c };
        });
        tag(2, `历代君主索引（${total} 位）`);
        for (const { index } of chaptersByCountry) for (const item of index) append(item.label + '　' + item.facts);
        if (!total) append('无已载入的君主记录。');
        if (detailed && total) {
            tag(2, '逐君生平 · 生成叙事');
            lines.push(
                '以下叙事依照世系与史事生成。生卒日期、婚育、私事、动机与史评含推写。事实以编年与君主索引为准。'
            );
            for (const { index, c } of chaptersByCountry) {
                const view = { ...h, events: c.local };
                for (const item of index) {
                    check(job);
                    tag(3, item.label);
                    append('模拟记录　' + item.facts);
                    let life: Life | null = null;
                    try {
                        life = ctx.life(view, item.p, item.i);
                    } catch {
                        life = null;
                    }
                    if (life?.events?.length) {
                        chapters++;
                        lines.push('生成叙事　' + textOf(life.summary));
                        for (const entry of life.events)
                            append(`${date.year(entry.year)} 年 ${entry.month} 月　${entry.text}`);
                    } else {
                        missing.push(item.label + ' 无法生成生平');
                        append('生平缺档，保留原始世系记录。');
                    }
                    done++;
                    if (done % 5 === 0 || performance.now() - mark > 10) await pause();
                }
            }
        }
        tag(2, '来源与校验');
        append('编年按世界事件身份归集，战役按战役编号单列。战争综述与单场战役的数量分别计算。');
        const stats = `${ids.size} 个政权 · ${entries.length} 条事件 · ${battles.size} 场战役 · ${total} 位君主 · ${chapters} 篇生平 · ${missing.length} 处缺项`;
        append(stats);
        if (missing.length) missing.forEach(append);
        else append('本次整理未检测到缺项。');
        check(job);
        const text = lines.join('\n');
        const file =
            (primary + '-' + (opt.throughMonth ? dateOf(end) : '全史')).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_') +
            (opt.markdown ? '.md' : '.txt');
        let chars = 0;
        for (const _ch of text) chars++;
        return { text, file, stats: stats + ' · ' + chars + ' 字符', missing };
    }

    function preview(result: Result, reason: string): void {
        const dlg = document.createElement('dialog');
        dlg.className = 'ch-dialog';
        dlg.setAttribute('aria-label', '国史全文');
        dlg.innerHTML = `<header><h2>国史全文</h2><button type="button" data-ch-close aria-label="关闭国史全文">×</button></header>
            <p role="status"></p><small></small><textarea readonly spellcheck="false" aria-label="国史正文"></textarea>
            <footer><button data-ch-select>全选</button><button data-ch-save>下载文本</button><button class="ch-primary" data-ch-copy>复制全文</button></footer>`;
        const area = dlg.querySelector('textarea')!,
            status = dlg.querySelector('p')!;
        area.value = result.text;
        status.textContent = reason;
        dlg.querySelector('small')!.textContent = result.stats;
        const select = () => {
            area.focus();
            area.select();
        };
        dlg.querySelector('[data-ch-close]')!.addEventListener('click', () => dlg.close());
        dlg.querySelector('[data-ch-select]')!.addEventListener('click', select);
        dlg.querySelector('[data-ch-copy]')!.addEventListener('click', async () => {
            try {
                await navigator.clipboard.writeText(result.text);
                status.textContent = '已复制全文';
            } catch {
                select();
                status.textContent = '已选中全文，按 Ctrl+C 复制，或下载留存。';
            }
        });
        dlg.querySelector('[data-ch-save]')!.addEventListener('click', () => {
            const url = URL.createObjectURL(new Blob(['\ufeff', result.text], { type: 'text/plain;charset=utf-8' }));
            const a = document.createElement('a');
            a.href = url;
            a.download = result.file;
            dlg.append(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 60000);
        });
        dlg.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') event.stopPropagation();
        });
        dlg.addEventListener('close', () => dlg.remove(), { once: true });
        document.body.append(dlg);
        dlg.showModal();
    }
    function mount(root: HTMLElement, bind: Binding): () => void {
        root.innerHTML = `<div class="ch-actions">
            <button class="ch-primary" data-ch-start>复制本国全史</button>
            <button data-ch-preview>预览</button>
            <button data-ch-settings aria-expanded="false" aria-controls="chChoices">范围</button>
            <button data-ch-cancel hidden>取消整理</button>
        </div>
        <div class="ch-period" role="group" aria-label="国史时间范围"><button data-ch-now aria-pressed="false">截至当月</button><button data-ch-all aria-pressed="true">全史</button></div>
        <p class="ch-scope"></p>
        <p class="ch-status" role="status" hidden></p>
        <div id="chChoices" hidden>
            <label>政权<select data-ch-range><option value="single">本政权</option><option value="all">同国统含复国</option></select></label>
            <label>时段<select data-ch-time><option value="full">全时段</option><option value="month">截至当前月</option></select></label>
            <label>内容<select data-ch-content><option value="lives">含逐君生平</option><option value="records">仅模拟记录</option></select></label>
            <label>格式<select data-ch-format><option value="text">纯文本</option><option value="md">Markdown</option></select></label>
            <div class="ch-members"></div>
        </div>`;
        const field = (name: string) => root.querySelector<HTMLSelectElement>('[data-ch-' + name + ']')!;
        const button = (name: string) => root.querySelector<HTMLButtonElement>('[data-ch-' + name + ']')!;
        const start = button('start'),
            view = button('preview'),
            settings = button('settings'),
            cancel = button('cancel');
        const scope = root.querySelector<HTMLElement>('.ch-scope')!,
            status = root.querySelector<HTMLElement>('.ch-status')!;
        const choices = root.querySelector<HTMLElement>('#chChoices')!;
        const controls = [field('range'), field('time'), field('content'), field('format')];
        let stopped = false,
            running = false,
            previousContent = 'lives';
        const options = (): Options => ({
            throughMonth: field('time').value === 'month',
            lineage: field('range').value === 'all',
            stories: field('content').value === 'lives',
            markdown: field('format').value === 'md'
        });
        function describe() {
            const opt = options();
            if (opt.throughMonth) {
                if (!field('content').disabled) previousContent = field('content').value;
                field('content').value = 'records';
            } else if (field('content').disabled) field('content').value = previousContent;
            field('content').disabled = opt.throughMonth;
            const active = options();
            button('now').setAttribute('aria-pressed', String(active.throughMonth));
            button('all').setAttribute('aria-pressed', String(!active.throughMonth));
            start.textContent = active.throughMonth ? '复制至当月' : active.lineage ? '复制国统全史' : '复制本国全史';
            scope.textContent = [
                active.lineage ? '同国统含复国' : '本政权',
                active.throughMonth ? '截至当月' : '全时段（含后事）',
                active.stories ? '含逐君生平' : '仅模拟记录',
                active.markdown ? 'Markdown' : ''
            ]
                .filter(Boolean)
                .join(' · ');
            if (choices.hidden) return;
            const ctx = bind.read(),
                end = until(ctx, active);
            root.querySelector<HTMLElement>('.ch-members')!.textContent =
                members(ctx, active)
                    .map((p) => {
                        const q = ctx.data.polities[p];
                        return `${named(ctx, p, end)}（${p}）　${ctx.date.shortLabel(q.born)} 至 ${ctx.date.shortLabel(Math.min(q.died ?? end, end))}`;
                    })
                    .join('\n') || '截至当月未建国';
        }
        function say(msg: string) {
            status.hidden = !msg;
            status.textContent = msg;
        }
        settings.onclick = () => {
            choices.hidden = !choices.hidden;
            settings.setAttribute('aria-expanded', String(!choices.hidden));
            describe();
        };
        function change() {
            if (running) return;
            say('');
            describe();
            bind.changeTime(options().throughMonth);
        }
        choices.onchange = change;
        button('now').onclick = () => {
            if (!running) {
                field('time').value = 'month';
                change();
            }
        };
        button('all').onclick = () => {
            if (!running) {
                field('time').value = 'full';
                change();
            }
        };
        let interrupt: () => void = () => {};
        cancel.onclick = () => {
            stopped = true;
            interrupt();
        };
        async function run(copy: boolean, recordsOnly = false) {
            if (running || !bind.valid()) return;
            running = true;
            stopped = false;
            const opt = options(),
                snapshot = bind.read();
            if (recordsOnly) {
                opt.stories = false;
                opt.lineage = false;
            }
            const job: Job = {
                cancelled: () => stopped || !root.isConnected || !bind.valid(),
                progress: (done, total) =>
                    say(opt.stories && total ? `已整理 ${done} / ${total} 位君主` : '正在核对记录…')
            };
            choices.hidden = true;
            settings.setAttribute('aria-expanded', 'false');
            root.closest('#tlFocus')?.scrollTo({ top: 0 });
            const blocked = new Set<HTMLElement>(controls.filter((c) => c.disabled));
            for (const control of [...controls, start, settings, view]) control.disabled = true;
            start.hidden = true;
            cancel.hidden = false;
            say('正在整理国史…');
            try {
                if (bind.military() === 'loading') {
                    say('等待军史载入…');
                    await Promise.race([
                        bind.wait().catch(() => {}),
                        new Promise<void>((resolve) => {
                            interrupt = resolve;
                        })
                    ]);
                    check(job);
                }
                const input = bind.read();
                // 地图先到时 military 可能仍然是空壳。不能把加载失败当成没有参战。
                if (bind.military() !== 'ready') {
                    input.data = { ...input.data };
                    delete input.data.military;
                }
                input.year = snapshot.year;
                const result = await compile(input, opt, job);
                check(job);
                cancel.disabled = true;
                if (copy) {
                    try {
                        await navigator.clipboard.writeText(result.text);
                        const point = opt.throughMonth ? '截至' + snapshot.date.shortLabel(snapshot.year) + '。' : '';
                        say((result.missing.length ? '已复制，部分资料缺失。' : '已复制。') + point + result.stats);
                        return;
                    } catch {
                        if (job.cancelled()) return;
                        say('未能写入剪贴板，已保留全文。');
                    }
                } else say(result.stats);
                preview(
                    result,
                    copy
                        ? '剪贴板不可用。请全选后按 Ctrl+C，或下载文本。'
                        : result.missing.length
                          ? '部分资料缺失，详见文末校验。'
                          : '已整理完成。'
                );
            } catch (error: unknown) {
                say(
                    job.cancelled()
                        ? '已取消，未写入剪贴板。'
                        : error instanceof Error
                          ? error.message
                          : '未能整理国史。'
                );
            } finally {
                running = false;
                for (const control of [...controls, start, settings, view]) control.disabled = blocked.has(control);
                cancel.disabled = false;
                cancel.hidden = true;
                start.hidden = false;
            }
        }
        start.onclick = () => void run(true);
        view.onclick = () => void run(false);
        const recorded = root.closest('#tlFocus')?.querySelector<HTMLButtonElement>('[data-ch-records]');
        if (recorded) recorded.onclick = () => void run(false, true);
        describe();
        return () => {
            if (!running && !choices.hidden && field('time').value === 'month') describe();
        };
    }
    Object.assign(G, { CountryHistory: { members, compile, mount, defaults } });
})(globalThis);
