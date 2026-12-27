interface PersonScope {
    Timeline: any;
    Config: any;
    Life: any;
    City: any;
    MilitaryMap: any;
    LifeText: LifeTextApi;
    LifePaths: any;
    HistoryDate: any;
    HistoryQuery: any;
    Navigation: any;
    Person: any;
    [key: string]: any;
}

(function (G: PersonScope) {
    'use strict';
    const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c: string) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]);
    let footAll = false, app: any, panel: any, selection: any = null, activeId: any = null, full = false, view: any = null, shownYear: any = null, shownMonth: any = null, journeyView: any = null, journeyRaf = 0, requestToken = 0, lastJourneyLabel = 0, scrubbing = false, filter = 'all', lastGroups: any = [], pendingDelete: any = null;
    const form = { path: '', temperament: '', name: '' };
    const $ = (id: string): any => document.getElementById(id), history = () => app.history || G.Timeline.data, cfg = () => G.Config.toCfg(app.state), records = () => app.people || [];
    const monthKey = (time: number) => Math.floor(time * 12 + 1e-7), monthText = (time: number) => `第 ${Math.floor(time)} 年 ${monthKey(time) % 12 + 1} 月`;
    const dateTime = (p: any, d: any) => d.year + ((d.day - 1) + (d.hour || 0) / p.calendar.hoursPerDay) / p.calendar.daysPerYear;
    const v3 = (p: any) => p.version === G.Life.VERSION;
    function init(a: any) {
        app = a;
        panel = document.createElement('section');
        panel.className = 'card tl-focus person-panel';
        panel.id = 'personPanel';
        panel.hidden = true;
        panel.setAttribute('aria-label', '人物人生');
        document.body.appendChild(panel);
        panel.addEventListener('click', (e: any) => { if (e.target.closest('[data-person-close]'))
            hide(); });
        document.addEventListener('keydown', (e: any) => { if (e.key === 'Escape' && !panel.hidden && !e.target.closest?.('input')) {
            hide();
            e.preventDefault();
            e.stopImmediatePropagation();
        } });
    }
    function reveal() { G.Timeline?.clearDetails?.(); G.City?.close(); G.MilitaryMap?.hide(); panel.hidden = false; }
    function render(title: string, html: string, footer = '', head = '') { panel.innerHTML = `<button class="tl-icon tl-city-x" data-person-close aria-label="关闭人物面板"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button>${head || `<header class="tf-head"><p class="tf-eyebrow"><i></i>人物人生</p><h3>${esc(title)}</h3></header>`}<div class="person-body">${html}</div>${footer ? `<footer class="tl-city-acts tf-acts">${footer}</footer>` : ''}`; panel.hidden = false; }
    // 人生事件刻字：类别决定颜色，字决定一眼可辨的事
    const GLYPH: any = { birth: '生', death: '卒', partnership: '婚', child: '子', education: '学', aspiration: '志', occupation: '业', retirement: '老', migration: '行', return: '归', displacement: '徙', trial: '挫', illness: '病', hardship: '灾', foodPressure: '饥', war: '兵', service: '役', recovery: '愈', achievement: '成', legacy: '传', unfinished: '憾', ruleChange: '易', culture: '俗', religion: '信', office: '仕', battle: '战', mission: '使', deed: '事', trade: '商', revolt: '义', sight: '见', court: '朝', faith: '道', injury: '险', captivity: '囚' };
    const glyph = (e: any) => e.kind === 'migration' && e.result?.march ? '军' : GLYPH[e.kind] || '·';
    const cat = (e: any) => G.LifeText.categoryOf(e);
    const ageAt = (p: any, t: number) => Math.max(0, Math.floor((t - dateTime(p, p.birth)) * (p.calendar.earthYearsPerYear || 1)));
    function hide() { stopJourney(); journeyView = null; G.Timeline?.personBand?.(null); if (panel)
        panel.hidden = true; app?.map?.drawDynamic(); }
    function acceptVersion(p: any) {
        if (p.version === G.Life.VERSION || p.version === G.Life.LEGACY_VERSION)
            return true;
        stopJourney();
        selection = null;
        activeId = null;
        full = false;
        view = 'unsupported';
        shownYear = null;
        shownMonth = null;
        journeyView = null;
        reveal();
        render(p.name, '<p role="alert">此人物使用旧版人生记录，当前版本无法打开。原记录已保留，请回到历史地图重新生成人物。</p>', '<button class="btn ghost" id="personList">人物列表</button>');
        $('personList').onclick = list;
        app.map?.drawDynamic();
        return false;
    }
    const option = (v: unknown, t: unknown) => `<option value="${esc(v)}">${esc(t)}</option>`;
    function personDialog(title: string, content: string, kind: string): HTMLDialogElement {
        G.Timeline.pause();
        stopJourney();
        const dialog = document.createElement('dialog');
        dialog.className = 'ch-dialog pp-dialog ' + kind;
        dialog.setAttribute('aria-labelledby', 'personDialogTitle');
        dialog.innerHTML = `<header><h2 id="personDialogTitle">${esc(title)}</h2><button type="button" data-ch-close aria-label="关闭">×</button></header>${content}`;
        dialog.querySelector('header button')!.addEventListener('click', () => dialog.close());
        dialog.addEventListener('keydown', event => event.stopPropagation());
        dialog.addEventListener('close', () => dialog.remove(), { once: true });
        document.body.append(dialog);
        dialog.showModal();
        return dialog;
    }
    interface PlaceRow {
        name?: string;
        names?: [number, string][];
        founded?: number;
        created?: number;
        ruined?: number;
        abolished?: number;
    }
    interface CountryRow {
        short: string;
        born: number;
        died?: number;
        rulers?: [number, string][];
    }
    function chooseOrigin(rulers: boolean): void {
        const H = history();
        if (!H) return;
        const current = G.Timeline.year;
        const placeholder = rulers ? '输入国名或君主姓名' : '输入城市或省份名称';
        const dialog = personDialog(rulers ? '查历代君主' : '选出生地创建', `
            <p>${rulers ? '选择国家查看历代君主。若该国当月尚未建立或已灭亡，将跳到建国月。' : '优先列出当月可选的地点。选择其他时期的地点会跳到标注的月份。'}</p>
            <div class="pp-pick-query">${rulers ? '' : '<select aria-label="地点类型"><option value="city">城市</option><option value="province">省份</option></select>'}<input type="search" aria-label="${placeholder}" placeholder="${placeholder}"></div>
            <div class="pp-pick-rows"></div><footer><button data-prev>上一页</button><small role="status"></small><button data-next>下一页</button></footer>`, 'pp-picker');
        const input = dialog.querySelector('input')!, select = dialog.querySelector('select');
        const body = dialog.querySelector<HTMLElement>('.pp-pick-rows')!;
        const prev = dialog.querySelector<HTMLButtonElement>('[data-prev]')!, next = dialog.querySelector<HTMLButtonElement>('[data-next]')!;
        const perPage = 24;
        let page = 0;
        const normalize = (s: string): string => s.replace(/\s+/g, '').toLowerCase();
        type Row = { id: number; name: string; detail: string; time: number; search: string; rulers?: [number, string][] };
        function rows(): Row[] {
            const data: Row[] = [];
            if (rulers) {
                H.polities.forEach((p: CountryRow, id: number) => {
                    if (!p.rulers?.length) return;
                    const time = current < p.born || (p.died != null && current >= p.died) ? p.born : current;
                    data.push({ id, time, name: p.short, search: normalize(p.short), rulers: p.rulers,
                        detail: `第 ${Math.floor(p.born)} 年建国 · ${p.rulers.length} 位君主` });
                });
            } else {
                const city = select!.value === 'city';
                (city ? H.cities : H.provinces).forEach((item: PlaceRow, id: number) => {
                    const first = item.founded ?? item.created ?? 0;
                    const end = item.ruined ?? item.abolished;
                    const last = end == null ? H.E + 11 / 12 : (monthKey(end) - 1) / 12;
                    if (last < first) return;
                    const time = Math.max(first, Math.min(current, last));
                    const name = G.HistoryQuery.rowAt(item.names, time)?.[1] || item.name || (city ? '城市' : '省份') + id;
                    const prefix = time < current ? (city ? '已毁弃' : '已撤销') : time > current ? (city ? '待建城' : '待设立') : '当月';
                    const search = normalize([name, item.name, ...(item.names || []).map(r => r[1])].join('|'));
                    data.push({ id, time, name, search, detail: prefix + ' · ' + monthText(time) });
                });
            }
            return data.sort((a, b) => Number(a.time !== current) - Number(b.time !== current));
        }
        let all = rows();
        function draw(): void {
            const query = normalize(input.value);
            const matches = query ? all.filter(row => row.search.includes(query) || row.rulers?.some(r => normalize(r[1]).includes(query))) : all;
            const start = page * perPage, visible = matches.slice(start, start + perPage);
            prev.disabled = page === 0;
            next.disabled = start + perPage >= matches.length;
            dialog.querySelector('small')!.textContent = matches.length ? `${start + 1}–${start + visible.length} / ${matches.length}` : '0 条';
            body.innerHTML = visible.map(row => `<button data-origin="${row.id}"><b>${esc(row.name)}</b><span>${esc(row.detail)}</span></button>`).join('') || '<p>没有匹配的记录，请换个名称试试。</p>';
            body.scrollTop = 0;
            body.querySelectorAll('button').forEach((button, i) => button.onclick = () => {
                const row = visible[i];
                dialog.close();
                if (history() !== H) return;
                if (!rulers) {
                    open({ kind: select!.value, id: row.id, year: row.time });
                    return;
                }
                if (row.time !== current) G.Timeline.setYear(row.time);
                G.Timeline.setFocus(row.id, false);
                const group = document.querySelector<HTMLDetailsElement>('#tlFocus [data-fold="focus:rulers"]');
                if (!group) return;
                group.open = true;
                const find = group.querySelector<HTMLInputElement>('[data-ruler-find]');
                if (find && query && !row.search.includes(query)) {
                    find.value = input.value.trim();
                    find.dispatchEvent(new Event('input'));
                }
                group.scrollIntoView({ block: 'start' });
                find?.focus({ preventScroll: true });
            });
        }
        input.oninput = () => { page = 0; draw(); };
        if (select) select.onchange = () => { page = 0; all = rows(); draw(); };
        prev.onclick = () => { page--; draw(); };
        next.onclick = () => { page++; draw(); };
        draw();
        input.focus();
    }
    // ---------- 生成表单 ----------
    function pathCards() {
        const P: { id: string; icon: string; label: string; group: string }[] = G.LifePaths.PATHS, groups = [...new Set(P.map(x => x.group))];
        const card = (id: string, icon: string, label: string, group: string) => `<button type="button" class="pf-path${form.path === id ? ' on' : ''}" data-path="${esc(id)}" data-group="${esc(group)}" aria-pressed="${form.path === id}"><i>${esc(icon)}</i><b>${esc(label)}</b></button>`;
        return `<div class="pf-paths">${card('', '缘', '随缘', '随缘')}${groups.map(g => P.filter(x => x.group === g).map((x) => card(x.id, x.icon, x.label, g)).join('')).join('')}</div>`;
    }
    const pathDesc = () => { const d = G.LifePaths.BY[form.path]; return d ? `<b>${esc(d.label)}</b>　${esc(d.blurb)}${d.ranks ? `<span class="pf-ranks">${d.ranks.map(esc).join(' → ')}${['official', 'general', 'envoy', 'physician', 'missionary', 'rebel'].includes(form.path) ? '<em>（以华夏官制为例；实际官称随效力之国的文化与政体而定）</em>' : ''}</span>` : ''}` : '<b>随缘</b>　出身、禀赋和地方习俗影响最初的选择，往后也可能因时局或家事改行。'; };
    function open({ kind, id, year }: any) {
        const H = history();
        if (!H)
            return;
        stopJourney();
        selection = { kind, id, year: G.HistoryDate.time(year) };
        view = 'form';
        G.Timeline.pause();
        G.Timeline.setYear(selection.year);
        reveal();
        const cal = G.Life.calendar(cfg()), place = G.HistoryQuery.location(H, { kind, id }, selection.year), T = G.LifePaths.TEMPERAMENTS;
        render('在此生成人物', `<div class="pf-place"><span>出生地</span><b>${esc(place.name)}</b><small>${monthText(selection.year)}</small></div><form id="personForm" class="pf-form" autocomplete="off">
      <fieldset><legend>姓名</legend><div class="pf-name"><input id="personName" maxlength="24" placeholder="留空则按家庭文化起名" value="${esc(form.name)}"><button type="button" id="personNameRoll" title="按所选家庭文化随机起一个名字"><svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="3.5"/><circle cx="9" cy="9" r="1.2"/><circle cx="15" cy="15" r="1.2"/><circle cx="15" cy="9" r="1.2"/><circle cx="9" cy="15" r="1.2"/></svg>起名</button></div></fieldset>
      <fieldset><legend>人生方向<small>大致走向，具体经历随时局展开</small></legend>${pathCards()}<p class="pf-path-desc" id="personPathDesc">${pathDesc()}</p></fieldset>
      <fieldset><legend>性情</legend><div class="pf-temper">${[['', '随机'], ...T.map((t: any) => [t.id, t.short])].map(([v, l]) => `<button type="button" data-temper="${v}" aria-pressed="${form.temperament === v}" class="${form.temperament === v ? 'on' : ''}" title="${esc(T.find((t: any) => t.id === v)?.label || '随机性情')}">${esc(l)}</button>`).join('')}</div></fieldset>
      <details class="pf-more"><summary>出生与出身<small>年份、种族、文化、信仰、家境</small></summary>
      <div class="pf-grid">
      <label class="pf-wide">生成方式<select id="personMode"><option value="birth">在此年出生</option><option value="resident">所选月份在世的本地居民</option></select></label>
      <label>出生年份<input id="personBirthYear" type="number" min="0" max="${H.E}" step="1" value="${Math.floor(selection.year)}"></label>
      <label id="personAgeLabel" hidden>当时年龄<input id="personAge" type="number" min="0" max="${Math.floor(selection.year)}" step="1" placeholder="随机"></label>
      <label>生日<small>年内第几日</small><input id="personBirthDay" type="number" min="1" max="${Math.ceil(cal.daysPerYear)}" step="1" placeholder="随机"></label>
      <label>种族<select id="personSpecies"></select></label><label>性别<select id="personSex">${option('', '随机')}${['女', '男', '其他'].map(s => option(s, s)).join('')}</select></label>
      <label class="pf-wide">家庭文化<select id="personCulture"></select></label><label class="pf-wide">出生信仰<select id="personReligion"></select></label>
      <label>家庭出身<select id="personClass">${option('', '随当地环境')}${Object.entries(G.Life.BACKGROUNDS as Record<string, { label: string }>).map(([k,v]) => option(k,v.label)).join('')}</select></label>
      <label>初始家境<small>0～100</small><input id="personWealth" type="number" min="0" max="100" step="1" placeholder="随机"></label>
      ${kind === 'city' ? '<label class="pf-check pf-wide"><input id="personRural" type="checkbox"> 改为同地区乡村出生（城市未建或已毁时可选）</label>' : ''}</div></details>
      <p id="personEvidence" class="pf-evidence"></p><div id="personPreview" class="pf-preview" role="status"></div><p id="personError" role="alert" class="pf-error"></p>
      <button type="submit" class="btn primary pf-go" id="personGenerate">推演这一生</button>
      <p class="lm-note">人物随所选方向在固定历史中行动：随国出征、随朝迁都、投奔起义、遇上改宗与瘟疫，都读自这个世界已有的编年史，不改写战争与人口。一年 ${cal.daysPerYear} 世界日，每日 ${cal.hoursPerDay} 小时。</p></form>`, '<button class="btn ghost" id="personSaved">已保存人物</button>');
        $('personSaved').onclick = list;
        panel.querySelectorAll('[data-path]').forEach((b: any) => b.onclick = () => { form.path = b.dataset.path; panel.querySelectorAll('[data-path]').forEach((x: any) => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); }); $('personPathDesc').innerHTML = pathDesc(); });
        const temperaments = (panel as HTMLElement).querySelectorAll<HTMLButtonElement>('[data-temper]');
        temperaments.forEach(button => button.onclick = () => {
            form.temperament = button.dataset['temper'] ?? '';
            temperaments.forEach(choice => {
                choice.classList.toggle('on', choice === button);
                choice.setAttribute('aria-pressed', String(choice === button));
            });
        });
        $('personName').oninput = (e: any) => { form.name = e.target.value; };
        let namePlace = '', nameTime = selection.year;
        $('personNameRoll').onclick = () => { try {
            const candidates = lastGroups.filter((g: any) => ['species','culture','religion'].every(k => {
                const v = $('person' + k[0].toUpperCase() + k.slice(1)).value;
                return v === '' || Number(v) === g[k];
            }));
            const group = candidates.reduce((best: any,g: any) => !best || g.population > best.population ? g : best, null);
            if (!group)
                throw Error('当地还没有可用的人口记录。');
            $('personName').value = form.name = G.Life.rollName(H, cfg(), group.culture, crypto.randomUUID(), $('personSex').value, group.region, nameTime, H.human.species[group.species].id, G.Life.BACKGROUNDS[$('personClass').value]?.group || '', namePlace);
            $('personError').textContent = '';
        }
        catch (error: any) {
            $('personError').textContent = '起名失败：' + error.message;
        } };
        const request = () => ({ mode: $('personMode').value, place: { kind, id }, year: selection.year, birthYear: Number($('personBirthYear').value), age: $('personAge').value === '' ? null : Number($('personAge').value), birthDay: $('personBirthDay').value || null, species: $('personSpecies').value, culture: $('personCulture').value, religion: $('personReligion').value, sex: $('personSex').value, background: $('personClass').value, familyClass: G.Life.BACKGROUNDS[$('personClass').value]?.group || '', wealth: $('personWealth').value, rural: !!$('personRural')?.checked, name: $('personName').value.trim(), path: form.path, temperament: form.temperament });
        type Identity = 'species' | 'culture' | 'religion';
        interface Group { species: number; culture: number; religion: number }
        const fields: { key: Identity; node: HTMLSelectElement; name: (id: number) => string }[] = [
            { key: 'species', node: $('personSpecies'), name: id => H.human.species[id].label },
            { key: 'culture', node: $('personCulture'), name: id => {
                if (id === -1) return '尚未形成文化';
                const c = G.HistoryQuery.culture(H, id);
                const label = H.human.species.find((s: { id: string }) => s.id === c.species)?.label;
                return label ? label + ' · ' + c.name : c.name;
            } },
            { key: 'religion', node: $('personReligion'), name: id => id >= 0 ? H.religions[id].name : '原始宗教' },
        ];
        // 把手动选择与暂时可用的选项分开，避免联动刷新抹掉旧设定。
        const preferred = { species: '', culture: '', religion: '' };
        const remembered = new Map<string, string>();
        const context = (key: Identity): string => {
            const r = request();
            return [key, r.mode, r.rural, r.birthYear, r.age, key !== 'species' ? r.species : '', key === 'religion' ? r.culture : ''].join(':');
        };
        for (const { key, node } of fields) {
            const hint = document.createElement('small');
            hint.className = 'pf-changed';
            hint.id = node.id + 'Hint';
            node.setAttribute('aria-describedby', hint.id);
            node.after(hint);
            node.onchange = () => {
                preferred[key] = node.value;
                remembered.set(context(key), node.value);
                refresh();
            };
        }
        function preview(): void {
            if (!lastGroups.length) return;
            const r = request(), resident = r.mode === 'resident', inferred = resident && r.age == null;
            const by = inferred ? '出生年随机' : (resident ? '推算出生于第 ' : '生于第 ') + r.birthYear + ' 年';
            const effect = resident ? monthText(r.year) + ' 在世' : r.birthDay ? monthText(nameTime) + ' 出生' : '出生月按生日确定';
            const fixed: string[] = [], random: string[] = [];
            const add = (label: string, value: string): void => {
                if (value) fixed.push(label + ' ' + value);
                else random.push(label);
            };
            add('姓名', r.name);
            add('方向', G.LifePaths.BY[form.path]?.label);
            add('性情', T.find((t: { id: string }) => t.id === form.temperament)?.label);
            add('生日', r.birthDay ? '第 ' + r.birthDay + ' 日' : '');
            for (const { key, node } of fields) add(({ species: '种族', culture: '文化', religion: '信仰' })[key],
                node.value ? node.selectedOptions[0].text : '');
            add('性别', r.sex);
            add('出身', G.Life.BACKGROUNDS[r.background]?.label);
            add('家境', r.wealth);
            $('personPreview').innerHTML = `<b>${esc(namePlace)} · ${esc(by)} · ${esc(effect)}</b>` +
                (fixed.length ? `<p>已指定　${esc(fixed.join('、'))}</p>` : '') +
                (random.length ? `<p>随机　${esc(random.join('、'))}</p>` : '') +
                (fields.some(({ node }) => $(node.id + 'Hint').textContent) ? '<p class="pf-changed">部分原选项暂不可用，详见“出生与出身”。</p>' : '');
        }
        function refresh(): void {
            const resident = $('personMode').value === 'resident';
            $('personAgeLabel').hidden = !resident;
            $('personBirthYear').disabled = resident;
            if (resident) $('personBirthYear').value = $('personAge').value === '' ? '' : String(Math.floor(selection.year) - Number($('personAge').value));
            try {
                const r = request(), inferred = resident && r.age == null;
                const choices = G.Life.choices(H, cfg(), { ...r, birthDay: inferred ? null : r.birthDay, species: null, culture: null, religion: null });
                const groups: Group[] = choices.groups;
                lastGroups = groups;
                namePlace = choices.place.name;
                nameTime = choices.birthTime;
                let eligible = groups;
                for (const { key, node, name } of fields) {
                    const ids = [...new Set(eligible.map(g => g[key]))];
                    const old = remembered.get(context(key)) ?? preferred[key];
                    node.innerHTML = option('', '按当地人口随机') + ids.map(id => option(id, name(id))).join('');
                    node.value = old !== '' && ids.includes(Number(old)) ? old : '';
                    if (node.value !== '') eligible = eligible.filter(g => g[key] === Number(node.value));
                    $(node.id + 'Hint').textContent = !old || node.value ? '' :
                        `“${name(Number(old))}”与当地该年人口或已选身份不符，暂按当地人口随机。恢复原条件后会自动选回。`;
                }
                $('personEvidence').textContent = `${inferred ? '年龄随机，先按所选月份预览。' : ''}第 ${choices.population.year} 年人口采样，推算至第 ${choices.population.calculatedThroughYear} 年。符合条件的当地身份组合有 ${eligible.length} 种。`;
                $('personError').textContent = '';
                preview();
            }
            catch (error) {
                lastGroups = [];
                namePlace = '';
                $('personError').textContent = error instanceof Error ? error.message : String(error);
                $('personEvidence').textContent = '请调整年份、地点或出生条件。';
                $('personPreview').textContent = '';
                for (const {node} of fields) {
                    node.innerHTML = option('', '请先调整出生条件');
                    $(node.id + 'Hint').textContent = '';
                }
            }
        }
        let birthYear = $('personBirthYear').value;
        $('personMode').onchange = () => {
            if ($('personMode').value === 'resident') birthYear = $('personBirthYear').value;
            else $('personBirthYear').value = birthYear;
            refresh();
        };
        for (const id of ['personBirthYear', 'personAge', 'personRural', 'personBirthDay'])
            if ($(id)) $(id).oninput = refresh;
        $('personForm').addEventListener('input', preview);
        $('personForm').addEventListener('click', (e: MouseEvent) => {
            if (e.target instanceof Element && e.target.closest('[data-temper],[data-path],#personNameRoll')) preview();
        });
        $('personForm').onsubmit = async (e: any) => {
            e.preventDefault();
            const btn = $('personGenerate'), formEl = $('personForm'), token = ++requestToken, originYear = selection.year, currentForm = () => !panel.hidden && view === 'form' && $('personForm') === formEl && token === requestToken;
            btn.disabled = true;
            btn.textContent = '正在推演这一生…';
            try {
                const r = request();
                if (r.mode !== 'resident' || r.age !== null)
                    G.Life.choices(H, cfg(), r);
                const person = await create(r);
                if (currentForm() && app.worldKey() === person.worldKey) {
                    form.name = '';
                    const time = r.mode === 'birth' ? dateTime(person, person.birth) : originYear;
                    G.Timeline.setYear(time);
                    filter = 'all';
                    show(person.id, { year: G.Timeline.year, full: r.mode === 'birth' });
                }
            }
            catch (error: any) {
                if (currentForm())
                    $('personError').textContent = error.message;
            }
            finally {
                if (btn.isConnected) {
                    btn.disabled = false;
                    btn.textContent = '推演这一生';
                }
            }
        };
        refresh();
    }
    interface SavedLife {
        id: string;
        name: string;
        nameParts?: { source: string };
        request: { mode: string; name?: string };
    }
    const originals = new Map<string, SavedLife>();
    async function saveRevision(list: SavedLife[]): Promise<void> {
        const before = records(), world = app.worldKey(), source = app.data;
        app.people = list;
        try {
            if (!await app.savePeople()) throw Error('未能写入本机存档。');
            if (app.worldKey() !== world || app.data !== source) throw Error('保存期间已切换世界。');
        } catch (error) {
            if (app.worldKey() === world && app.data === source && app.people === list) app.people = before;
            throw error;
        }
    }
    async function create(base: object, revision?: { original: SavedLife; replace: boolean }) {
        const id = crypto.randomUUID(), r = { ...base, id, worldKey: app.worldKey(), seed: String(app.state.seed) + ':person:' + id };
        const person = await app.generatePerson(r);
        G.Life.validateRecord(person, r.worldKey);
        if (app.worldKey() !== r.worldKey)
            throw Error('生成期间已切换世界。');
        const list: SavedLife[] = records().slice();
        if (revision) {
            const at = list.indexOf(revision.original);
            if (at < 0) throw Error('原人物已变更，请重新打开人物。');
            if (revision.replace) list[at] = person;
            else list.push(person);
            await saveRevision(list);
            if (revision.replace) originals.set(person.id, revision.original);
        } else {
            list.push(person);
            app.people = list;
            if (!await app.savePeople())
                throw Error('人物已保留在当前会话，但世界存档保存失败。请保存或导出世界后再关闭。');
        }
        return person;
    }
    // ---------- 人物视图 ----------
    function currentStop(p: any, limit: any) { let stop = p.trajectory[0]?.to || p.birth.place; for (const t of p.trajectory) {
        const e = p.events.find((x: any) => x.id === t.eventId);
        if (!e || G.Life.eventTime(p, e) >= limit)
            break;
        stop = t.to;
    } return stop; }
    function meter(label: string, value: number, max: number, cls: string) { const v = Math.max(0, Math.min(100, value / max * 100)); return `<div class="pp-meter ${cls}"><span>${label}</span><i><s style="width:${v.toFixed(1)}%"></s></i><b>${Math.round(value)}</b></div>`; }
    interface ProfilePanel {
        label: string; branch: string;
        resources: { wealth: number; network: number; standing: number; study: number };
    }
    function profileHTML(profile: ProfilePanel | undefined, st: {
        tier: number; skills: Record<string, number>; power: number; mood: number;
    }, visible: { result: { quirk?: string; trait?: string; strata?: number[] } }[]) {
        if (!profile || !st.skills) return '';
        const home = profile.resources;
        const details = visible.flatMap(e => e.result.quirk || e.result.trait || []);
        const changes = visible.filter(e => e.result.strata).length;
        const rows = Object.entries(G.Life.SKILLS).map(([k, name]) =>
            meter(esc(name), st.skills[k], 100, 'm-f')).join('');
        return `<details class="tf-sec pp-sec pp-fold" data-person-section="profile">
            <summary>人物档案 · ${esc(G.Life.STRATA[st.tier])}</summary>
            <p>${esc(profile.label)}${profile.branch ? ' · ' + esc(profile.branch) : ''} · 阶层变动 ${changes} 次</p>
            <div class="pp-meters">${meter('权势', st.power, 100, 'm-w')}${meter('心境', st.mood, 100, 'm-h')}</div>
            <p>当前能力</p><div class="pp-meters" style="grid-template-columns:repeat(2,minmax(0,1fr))">${rows}</div>
            <p>出生家境</p><div class="pp-tags">${[['家产',home.wealth],['家学',home.study],['人脉',home.network],['门望',home.standing]].map(([k,v]) => `<span>${k} ${esc(v)}</span>`).join('')}</div>
            ${details.length ? '<p>性情与习惯</p><div class="pp-tags">' + details.map(t => '<span>' + esc(t) + '</span>').join('') + '</div>' : ''}
        </details>`;
    }
    function chart(p: any, bt: number, et: number, nowT: number) {
        const pts = p.events.filter((e: any) => e.result?.s).map((e: any) => [G.Life.eventTime(p, e), ...e.result.s]);
        if (pts.length < 3)
            return '';
        const W = 300, Hh = 58, fx = (t: any) => ((t - bt) / Math.max(1e-6, et - bt)) * W, maxF = Math.max(10, ...pts.map((x: any) => x[1])), line = (k: any, max: any) => pts.map(([t, ...v]: any, i: any) => `${i ? 'L' : 'M'}${fx(t).toFixed(1)},${(Hh - 2 - v[k - 1] / max * (Hh - 6)).toFixed(1)}`).join('');
        return `<figure class="pp-chart" title="点击曲线跳到那一年"><svg viewBox="0 0 ${W} ${Hh}" preserveAspectRatio="none" id="personChart"><path class="f" d="${line(1, maxF)}"/><path class="w" d="${line(2, 100)}"/><path class="h" d="${line(3, 100)}"/><line x1="${fx(nowT).toFixed(1)}" x2="${fx(nowT).toFixed(1)}" y1="0" y2="${Hh}"/></svg><figcaption><span class="f">声望</span><span class="w">家资</span><span class="h">健康</span></figcaption></figure>`;
    }
    async function copyLife(button: HTMLButtonElement, title: string, text: string): Promise<void> {
        try {
            await navigator.clipboard.writeText(text);
            if (button.isConnected) {
                button.textContent = '已复制';
                button.title = title;
                setTimeout(() => {
                    if (button.isConnected) button.textContent = button.id === 'personCopy' ? '复制传记' : '复制人物小传';
                }, 1800);
            }
        } catch {
            if (!button.isConnected || panel.hidden) return;
            const dialog = personDialog(title, `
                <p role="status">无法直接复制。已选中全文，按 Ctrl+C 复制或保存为文本文件。</p>
                <textarea readonly spellcheck="false" aria-label="人物文本"></textarea>
                <footer><button data-select>全选</button><button class="ch-primary" data-save>保存文本</button></footer>`, 'pp-copy-fallback');
            const area = dialog.querySelector('textarea')!;
            area.value = text;
            const pick = () => { area.focus(); area.select(); };
            dialog.querySelector('[data-select]')!.addEventListener('click', pick);
            dialog.querySelector('[data-save]')!.addEventListener('click', () => {
                const a = document.createElement('a');
                a.href = URL.createObjectURL(new Blob(['\ufeff', text], { type: 'text/plain;charset=utf-8' }));
                a.download = title.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_') + '.txt';
                dialog.append(a);
                a.click();
                a.remove();
                setTimeout(() => URL.revokeObjectURL(a.href), 60000);
            });
            pick();
        }
    }
    function chooseCopy(p: LifeTextPerson, year: number, end: number, shown: LifeTextEvent[], all: boolean): void {
        const current = Math.min(year, p.endYear + 11 / 12);
        const category = G.LifeText.CATEGORY_NAME[filter], preferred = filter !== 'all' ? 'events' : all ? 'full' : 'now';
        const ranges = [
            ['now', '截至本月', monthText(current) + ' · 全部类别'],
            ['full', '完整人生', '记录至' + monthText(end) + ' · 全部类别'],
            ['events', '已筛选事件', `${category} · ${shown.length} 条 · 截至${monthText(all ? end : current)}`],
        ];
        const dialog = personDialog('复制传记', `<p>${esc(p.name)} · 选择要复制的内容</p>
            ${ranges.map(([key, label, detail]) => `<button class="pp-choice${key === preferred ? ' ch-primary' : ''}" data-copy-range="${key}"${key === 'events' && !shown.length ? ' disabled' : ''}><b>${label}</b><span>${esc(detail)}</span></button>`).join('')}`, 'pp-options');
        dialog.querySelectorAll<HTMLButtonElement>('[data-copy-range]').forEach((b, i) => b.onclick = () => {
            const [key, label] = ranges[i];
            const cutoff = key === 'full' || (key === 'events' && all) ? end : current;
            const title = `${p.name} · ${label}${key === 'events' ? ' · ' + category + ' ' + shown.length + ' 条' : ''}`;
            const body = key !== 'events' ? G.LifeText.biography(p, { year, full: key === 'full' }) :
                shown.map(e => {
                    const text = G.LifeText.eventText(p, e), world = e.result?.world?.text;
                    const date = e.date ? G.LifeText.dateText(p, e.date) : '';
                    return `${date}【${G.LifeText.titleOf(e)}】${e.place.name}　${text}` + (world && !text.includes(world) ? '\n时局　' + world : '');
                }).join('\n\n');
            dialog.close();
            void copyLife($('personCopy'), title, title + ' · 截至' + monthText(cutoff) + '\n\n' + body);
        });
    }
    function show(id: string, { year = G.Timeline.year, full: all = false } = {}) {
        const p = records().find((x: any) => x.id === id);
        if (!p || !acceptVersion(p))
            return;
        const entering = view !== 'person' || activeId !== id || panel.hidden, switching = view !== 'person' || activeId !== id;
        if (activeId !== id) {
            stopJourney();
            journeyView = null;
            filter = 'all';
        }
        activeId = id;
        full = all;
        view = 'person';
        shownYear = Math.floor(year);
        shownMonth = monthKey(year);
        const currentTrip = activeJourney();
        if (currentTrip && monthKey(dateTime(p, G.Navigation.journeyAt(currentTrip, journeyView.elapsedDays).date)) !== shownMonth) {
            stopJourney();
            journeyView = null;
        }
        if (entering)
            reveal();
        const visible = G.Life.eventsAt(p, year, all), limit = all ? p.endYear + 11 / 12 : Math.min(year, p.endYear + 11 / 12), born = visible.some((e: any) => e.kind === 'birth'), dead = visible.some((e: any) => e.kind === 'death');
        const status = !born ? '尚未出生' : dead ? `${G.LifeText.dateText(p, p.events.at(-1).date)}去世` : `截至${monthText(limit)}仍在世${Math.floor(limit) === p.endYear ? '，后续未推演' : ''}`;
        const bio = G.LifeText.biography(p, { year, full: all }), kin = new Set(visible.filter((e: any) => e.kind === 'partnership' || e.kind === 'child').flatMap((e: any) => e.participants || [])), relations = p.relations.filter((r: any) => r.role === 'parent' ? born : kin.has(r.id));
        const bt = dateTime(p, p.birth), deathEv = p.events.find((e: any) => e.kind === 'death'), et = deathEv ? G.Life.eventTime(p, deathEv) : p.endYear + 11 / 12, nowT = Math.min(Math.max(year, bt), et), span = Math.max(1e-6, et - bt), pos = (t: any) => Math.max(0, Math.min(100, (t - bt) / span * 100));
        const st = G.Life.summary(p, year, all), path = v3(p) && G.LifePaths.BY[st.role], epithet = st.epithet ? `<span class="pp-epithet">「${esc(st.epithet)}」</span>` : '';
        const role = st.rankTitle || st.occupation || (st.goal && path ? path.occupation : null), stop = currentStop(p, limit + 1e-9), trip = journeyView && activeJourney();
        const head = `<header class="tf-head pp-head"><p class="tf-eyebrow">${path ? `<em class="pp-path">${esc(path.icon)}</em>${esc(path.label)} · ` : '<i></i>'}${esc(p.speciesName)} · ${esc(p.sex)} · ${esc(p.profile?.label || G.Life.CLASSES[p.familyClass])}</p><h3 id="personTitle"><span>${esc(p.name)}</span><button class="pp-rename" id="personRename" title="修改姓名" aria-label="修改姓名"><svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/></svg></button>${epithet}</h3>${born && p.birth.surnameSource && p.nameParts?.source !== 'custom' ? `<p class="tf-sub">家名「${esc(p.nameParts.surname)}」取自出生时的「${esc(p.birth.surnameSource)}」</p>` : ''}<p class="tf-sub">${esc(status)}${role && born && !dead ? ` · ${esc(role)}${st.serving ? '（' + esc(st.serving) + '）' : ''}` : ''}</p></header>`;
        const kpis = `<div class="tf-kpis pp-kpis"><div><small>生于</small><b>${p.birth.year}<em>年</em></b><span>${esc(p.birth.place.name)}</span></div><div><small>${dead ? '享年' : born ? '此时' : '—'}</small><b>${born ? ageAt(p, dead ? et : nowT) : '—'}<em>${born ? '岁' : ''}</em></b><span>${dead ? '第 ' + Math.floor(et) + ' 年去世' : born ? '仍在世' : '尚未出生'}</span></div><div><small>足迹</small><b>${st.cities?.size || 1}<em>城</em></b><span>${st.polities ? `${st.polities.size} 国 · ${Math.round(st.km).toLocaleString()} 公里` : `游历 ${st.journeys?.length || 0} 次`}</span></div></div>`;
        const lifebar = `<div class="pp-life" title="一生：点击圆点跳到该事件"><i class="pp-life-fill" style="width:${pos(nowT)}%"></i>${p.events.map((e: any) => { const t = G.Life.eventTime(p, e); return `<button class="pp-dot c-${cat(e)}${t > limit + 1e-9 ? ' later' : ''}" style="left:${pos(t)}%" data-person-event="${esc(e.id)}" title="${esc(G.LifeText.titleOf(e))} · 第 ${Math.floor(t)} 年"></button>`; }).join('')}<u style="left:${pos(nowT)}%"></u></div><div class="pp-life-axis"><span>${Math.floor(bt)}</span><span>${deathEv ? Math.floor(et) : Math.floor(et) + ' · 推演终点'}</span></div>`;
        const here = trip ? `在路上：${esc(trip.from.name)} → ${esc(trip.to.name)}` : esc(stop.name);
        const now = born && v3(p) ? `<section class="pp-now"><div class="pp-now-row"><span>${dead ? '终于' : '此刻'}</span><b>${here}</b><small>${esc(st.religionName)}${st.cultureName && st.cultureName !== '尚未形成文化' ? ' · ' + esc(st.cultureName) : ''}</small></div><div class="pp-meters">${meter('声望', st.fame, Math.max(20, st.fame), 'm-f')}${meter('家资', st.wealth, 100, 'm-w')}${meter('健康', st.health, 100, 'm-h')}</div>${chart(p, bt, et, nowT)}</section>` : `<dl class="pp-ident"><div><dt>文化</dt><dd>${esc(p.birth.cultureName)}</dd></div><div><dt>信仰</dt><dd>${esc(p.birth.religionName)}</dd></div><div><dt>家境</dt><dd><i class="mr-meter"><s style="width:${p.initialWealth}%"></s></i>${p.initialWealth}</dd></div></dl>`;
        const counts: Record<string, number> = { all: visible.length };
        for (const e of visible) {
            const c = cat(e);
            counts[c] = (counts[c] || 0) + 1;
        }
        const shown = visible.filter((e: LifeTextEvent) => filter === 'all' || cat(e) === filter);
        const chips = `<div class="pp-filter" role="tablist">${Object.entries(G.LifeText.CATEGORY_NAME).filter(([k]) => k === 'all' || counts[k]).map(([k, n]) => `<button role="tab" data-person-filter="${k}" class="c-${k}${filter === k ? ' on' : ''}" aria-selected="${filter === k}">${esc(n)}<em>${counts[k] || 0}</em></button>`).join('')}</div>`;
        const events = shown.map((e: any) => { const t = G.Life.eventTime(p, e), cur = monthKey(t) === shownMonth, text = G.LifeText.eventText(p, e), w = e.result?.world; return `<li class="c-${cat(e)}${cur ? ' cur' : ''}"><button class="pp-ev" data-person-event="${esc(e.id)}"><i>${glyph(e)}</i><span><b>${esc(G.LifeText.titleOf(e))}</b><small>第 ${e.date.year} 年 ${e.date.month} 月 · ${born ? ageAt(p, t) + ' 岁 · ' : ''}${esc(e.place.name)}</small></span></button><p>${esc(text)}</p>${w && !text.includes(w.text) ? `<blockquote class="pp-world"><em>时局</em>${esc(w.text)}</blockquote>` : ''}</li>`; }).join('');
        const sketch: string = born ? G.LifeText.sketch(p, visible) : '';
        const excerpt = sketch ? `<details class="tf-sec pp-sec pp-fold" data-person-section="sketch">
            <summary>配角灵感 · ${all ? '一生选段' : '截至' + monthText(limit)}</summary>
            <div class="person-biography" id="personSketchText">${esc(sketch)}</div>
            <div class="tl-city-acts"><button type="button" id="personSketchCopy" aria-live="polite">复制人物小传</button></div>
        </details>` : '';
        render(p.name, `${kpis}${lifebar}${now}${excerpt}${born ? profileHTML(p.profile, st, visible) : ''}${storyHTML(p, year, all, st)}${footprintHTML(p, visible, st)}
      ${journeyHTML(p, limit)}
      <section class="tf-sec pp-sec" data-person-section="events"><h4><span>人生年表</span><small>${visible.length} / ${p.events.length} · 点击定位</small></h4>${chips}<ol class="pp-events">${events || '<li class="none">此类暂无经历</li>'}</ol>${!all && visible.length < p.events.length ? '<p class="tf-none">之后的经历随时间轴展开，或点下方“完整人生”。</p>' : ''}</section>
      ${born ? `<details class="tf-sec pp-sec pp-fold" data-person-section="family"><summary>家人</summary><p>成年 ${p.biology.maturity}、衰老 ${p.biology.oldAge} 生理年，按世界年长换算。</p><ul class="pp-kin">${relations.map((r: any) => `<li><i>${esc(({ parent: '亲', partner: '偶', child: '子', friend: '友', mentor: '师' } as Record<string, string>)[r.role])}</i><b>${esc(r.name)}</b><small>${esc(({ parent: '家长', partner: '伴侣', child: '孩子', friend: '朋友', mentor: '师长' } as Record<string, string>)[r.role])}${r.ageAtBirth != null ? ' · 人物出生时约 ' + r.ageAtBirth + ' 岁' : r.birthYear != null ? ' · 第 ' + r.birthYear + ' 年出生' : ''}</small></li>`).join('') || '<li class="none">暂无记录</li>'}</ul></details>` : ''}
      <details class="tf-sec pp-sec pp-fold" data-person-section="biography"><summary>传记全文</summary><div class="person-biography">${esc(bio)}</div><p class="lm-note">${esc(p.provenance.details)} 出身依据第 ${p.provenance.sampleYear} 年采样。${esc(p.conditioning || '')}</p></details>`, `<button class="pri" id="personMap"><svg viewBox="0 0 24 24"><path d="M12 21s-6.5-6.2-6.5-11a6.5 6.5 0 0 1 13 0c0 4.8-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/></svg>定位</button><button id="personFull">${all ? '只看到此时' : '完整人生'}</button><button id="personCopy">复制传记</button>${v3(p) ? '<button id="personReroll" title="同样的出身与方向，换一种命运">再推一次</button>' : ''}<button id="personList">人物列表</button>`, head);
        if (switching)
            panel.scrollTop = 0;
        G.Timeline.personBand?.({ from: bt, to: et, name: p.name, marks: p.events.map((e: any) => G.Life.eventTime(p, e)) });
        $('personFull').onclick = () => show(id, { year, full: !all });
        $('personList').onclick = list;
        if (sketch) $('personSketchCopy').onclick = () => {
            const title = p.name + ' · 人物小传';
            return copyLife($('personSketchCopy'), title, title + ' · 截至' + monthText(all ? et : limit) + '\n\n' + sketch);
        };
        $('personCopy').setAttribute('aria-haspopup', 'dialog');
        $('personCopy').onclick = () => chooseCopy(p, year, et, shown, all);
        $('personMap').onclick = () => { const trip = activeJourney(), point = trip && G.Navigation.journeyAt(trip, journeyView.elapsedDays), position = mapState(p, G.Timeline.year).position; if (point && monthKey(dateTime(p, point.date)) === monthKey(G.Timeline.year))
            focusJourney(trip);
        else if (position)
            focusPoint(position, 4); app.map.drawDynamic(); };
        $('personRename').onclick = () => rename(p);
        if ($('personReroll')) {
            $('personReroll').setAttribute('aria-haspopup', 'dialog');
            $('personReroll').onclick = () => reroll(p);
        }
        if (originals.has(id)) {
            panel.querySelector('.person-body').insertAdjacentHTML('afterbegin',
                '<div class="pp-undo"><span>已替换 · 本次会话可撤回</span><button id="personUndo">撤回替换</button></div>');
            $('personUndo').onclick = () => reroll(p, true);
        }
        panel.querySelectorAll('[data-person-event]').forEach((b: any) => b.onclick = () => focusEvent(id, b.dataset.personEvent));
        panel.querySelectorAll('[data-person-filter]').forEach((b: any) => b.onclick = () => { filter = b.dataset.personFilter; const keep = panel.scrollTop; show(id, { year, full: all }); panel.scrollTop = keep; });
        if ($('personFootMore'))
            $('personFootMore').onclick = () => { footAll = !footAll; const keep = panel.scrollTop; show(id, { year, full: all }); panel.scrollTop = keep; };
        const svg = $('personChart');
        if (svg)
            svg.onclick = (e: any) => { const r = svg.getBoundingClientRect(), t = bt + (e.clientX - r.left) / r.width * (et - bt); G.Timeline.pause(); G.Timeline.setYear(Math.max(bt, Math.min(et, t))); onYear(G.Timeline.year); };
        if ($('personJourneyRange')) {
            $('personJourneyRange').oninput = (e: any) => { stopJourney(); scrubbing = true; try {
                seekJourney(Number(e.target.value));
            }
            finally {
                scrubbing = false;
            } };
            $('personJourneyRange').onchange = () => onYear(G.Timeline.year);
            $('personJourneyPlay').onclick = () => journeyRaf ? stopJourney() : playJourney();
            updateJourneyControls();
        }
        app.map?.drawDynamic();
    }
    function rename(p: any) {
        const h = $('personTitle');
        if (!h)
            return;
        h.innerHTML = `<input id="personRenameInput" class="pp-rename-input" maxlength="24" value="${esc(p.name)}" aria-label="新的姓名">`;
        const input = $('personRenameInput');
        input.focus();
        input.select();
        let done = false;
        const finish = async (ok: any) => { if (done)
            return; done = true; const name = input.value.replace(/[\u0000-\u001f<>]/g, '').trim(); if (ok && name && name !== p.name) {
            const parts = G.Life.customName(name);
            const next = { ...p, name: parts.full, nameParts: { ...parts, original: p.nameParts?.original || p.nameParts?.full || p.name } };
            app.people = records().map((x: any) => x.id === p.id ? next : x);
            try {
                await app.savePeople();
            }
            catch (error: any) {
                app.toast?.(error.message);
            }
        } show(p.id, { year: G.Timeline.year, full }); };
        input.onkeydown = (e: any) => { if (e.key === 'Enter') {
            e.preventDefault();
            finish(true);
        }
        else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            finish(false);
        } };
        input.onblur = () => finish(true);
    }
    function reroll(p: SavedLife, undo = false): void {
        const old = originals.get(p.id);
        if (undo && !old) return;
        const dialog = personDialog(undo ? '撤回替换' : '再推一次', undo ? `
            <p>恢复“${esc(old?.name)}”原先的人生。当前这条新人生将被移除。</p>
            <footer><button data-cancel>取消</button><button class="ch-primary" data-undo>恢复原人生</button></footer>` : `
            <p>按“${esc(p.name)}”的设定重新推演。随机项将重新抽取。</p>
            <button class="pp-choice ch-primary" data-duplicate><b>另存一条人生</b><span>保留原人物，新人生加入“我的人物”。</span></button>
            <button class="pp-choice" data-replace><b>替换原人生…</b><span>本次会话内可撤回，离开世界后无法恢复。</span></button>
            <footer hidden><button data-cancel>取消</button><button data-confirm>确认替换</button></footer>`, 'pp-options');
        const status = dialog.querySelector('p')!;
        status.setAttribute('role', 'status');
        dialog.querySelector('[data-cancel]')!.addEventListener('click', () => dialog.close());
        dialog.querySelector('[data-replace]')?.addEventListener('click', () => {
            status.textContent = '将覆盖“' + p.name + '”原先的人生。确定继续吗？';
            dialog.querySelectorAll<HTMLButtonElement>('.pp-choice').forEach(b => b.hidden = true);
            dialog.querySelector('footer')!.hidden = false;
            dialog.querySelector<HTMLButtonElement>('[data-cancel]')!.focus();
        });
        let busy = false;
        dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
        async function apply(replace: boolean): Promise<void> {
            if (busy) return;
            busy = true;
            const token = ++requestToken;
            const buttons = dialog.querySelectorAll('button');
            buttons.forEach(b => b.disabled = true);
            status.textContent = undo ? '正在恢复原人生…' : '正在推演新人生…';
            try {
                let next: SavedLife;
                if (undo && old) {
                    const list: SavedLife[] = records().slice(), at = list.indexOf(p);
                    if (at < 0) throw Error('当前人物已变更，请重新打开人物。');
                    list[at] = old;
                    await saveRevision(list);
                    originals.delete(p.id);
                    next = old;
                } else {
                    const req = { ...p.request, name: p.nameParts?.source === 'custom' ? p.name : p.request.name || '' };
                    next = await create(req, { original: p, replace });
                }
                dialog.close();
                if (token !== requestToken || panel.hidden || activeId !== p.id || view !== 'person') return;
                show(next.id, { year: G.Timeline.year, full });
                app.toast?.(undo ? '已恢复原人生' : replace ? '已替换，本次会话可撤回' : '已另存，原人生仍在“我的人物”中');
            } catch (error) {
                status.textContent = '操作未完成，原记录已保留。' + (error instanceof Error ? error.message : String(error));
                buttons.forEach(b => b.disabled = false);
                busy = false;
            }
        }
        dialog.querySelector('[data-duplicate]')?.addEventListener('click', () => apply(false));
        dialog.querySelector('[data-confirm]')?.addEventListener('click', () => apply(true));
        dialog.querySelector('[data-undo]')?.addEventListener('click', () => apply(false));
    }
    function storyHTML(p: any, _time: unknown, _all: any, st: any) {
        if (!st.goal)
            return '';
        const state = ({ growing: '成长中', pursuing: '仍在路上', fulfilled: '功成名就', unfinished: '壮志未竟' } as Record<string, string>)[st.status];
        if (!v3(p))
            return `<section class="pp-story s-${st.status}"><header><b>${esc(st.title)}</b><span>${state}</span></header><p>${esc(st.goal)}</p><div class="pp-tags"><span>${esc(st.temperament)}</span><span>游历 ${st.journeys.length}</span><span>成果 ${st.achievements.length}</span><span>转折 ${st.costs.length}</span></div>${(st.works || []).map((w: any) => `<p class="pp-work">留下${esc(w.form)}<b>《${esc(w.title)}》</b></p>`).join('')}</section>`;
        const path = G.LifePaths.BY[st.role], ranks = st.ladder || path.ranks;
        const ladder = ranks && st.rank >= 0 && (st.ladder || st.role === st.path) ? `<ol class="pp-ladder">${ranks.map((r: any, i: any) => `<li class="${i < st.rank ? 'past' : i === st.rank ? 'on' : ''}">${esc(r)}</li>`).join('')}</ol>` : '';
        return `<section class="pp-story s-${st.status}"><header><b>${esc(st.title)}</b><span>${state}</span></header><p>${esc(st.goal)}</p>${ladder}<div class="pp-tags"><span>${esc(st.temperament)}</span><span>远行 ${st.journeys.length}</span><span>功业 ${st.achievements.length}</span><span>挫折 ${st.costs.length}</span></div>${(st.works || []).map((w: any) => `<p class="pp-work">${esc(w.form)}<b>《${esc(w.title)}》</b></p>`).join('')}</section>`;
    }
    function footprintHTML(p: any, visible: any, st: any) {
        if (!v3(p))
            return '';
        const cities = new Map(), pols = new Map(), faiths = [];
        cities.set('b', { name: p.birth.place.name, event: p.events[0].id, home: true });
        for (const e of visible) {
            const r = e.result || {};
            if (e.kind === 'migration' && !cities.has(e.place.kind + e.place.id))
                cities.set(e.place.kind + e.place.id, { name: e.place.name, event: e.id });
            if (e.kind === 'migration' && r.owner >= 0 && !pols.has(r.polity))
                pols.set(r.polity, { name: r.polity, event: e.id, served: false });
            if (r.serving) {
                const x = pols.get(r.serving) || { name: r.serving, event: e.id };
                x.served = true;
                pols.set(r.serving, x);
            }
            if (e.kind === 'religion')
                faiths.push({ name: r.religionName, year: e.date.year, event: e.id });
        }
        if (cities.size < 2 && !faiths.length)
            return '';
        return `<section class="tf-sec pp-sec pp-foot"><h4><span>阅历</span><small>${cities.size} 城 · ${pols.size} 国 · ${Math.round(st.km).toLocaleString()} 公里</small></h4>
      <div class="pp-chips">${[...cities.values()].slice(0, footAll ? 999 : 14).map(c => `<button class="pp-chip${c.home ? ' born' : ''}" data-person-event="${esc(c.event)}" title="${c.home ? '出生地' : '跳到抵达此地的那一程'}">${esc(c.name)}</button>`).join('')}${cities.size > 14 ? `<button class="pp-chip more" id="personFootMore">${footAll ? '收起' : '另 ' + (cities.size - 14) + ' 城'}</button>` : ''}</div>
      ${pols.size ? `<div class="pp-chips pp-pol">${[...pols.values()].map(c => `<button class="pp-chip${c.served ? ' served' : ''}" data-person-event="${esc(c.event)}" title="${c.served ? '曾效力于此国' : '到过此国'}">${c.served ? '<i>仕</i>' : ''}${esc(c.name)}</button>`).join('')}</div>` : ''}
      <p class="pp-faith"><span>信仰</span>${esc(p.birth.religionName)}${faiths.map(f => ` <em>→</em> <button class="tl-link" data-person-event="${esc(f.event)}">${esc(f.name)}</button><small>${f.year}</small>`).join('')}</p></section>`;
    }
    const dateText = (d: any) => `${G.HistoryDate.label(d.year + (d.day - 1) / G.Life.calendar(cfg()).daysPerYear)} · 年内第 ${d.day} 日 ${Math.floor(d.hour || 0)} 时`;
    function activeJourney() { const p = records().find((x: any) => x.id === journeyView?.personId); return p?.trajectory.find((t: any) => t.eventId === journeyView.eventId && t.journey); }
    function journeyHTML(p: any, limit: any) { const trip = activeJourney(); if (!trip || journeyView.personId !== p.id || trip.journey.departure.year > limit)
        return ''; const j = trip.journey; return `<section class="person-journey"><h4><span>${j.modeId === 'march' ? '行军' : '行程'}</span><small>${esc(j.mode)} · ${esc(j.modeId === 'march' ? '随大军' : j.routeKind === 'offroad' ? '越野' : j.routeKind === 'mixed' ? '道路与越野' : '沿路')}</small></h4><p class="pj-route"><b>${esc(trip.from.name)}</b><em>→</em><b>${esc(trip.to.name)}</b></p><p class="lm-note">${j.km.toFixed(0)} 公里 · ${j.days.toFixed(1)} 世界日<br>出发 ${dateText(j.departure)}<br>到达 ${dateText(j.arrival)}</p><label for="personJourneyRange">沿途进度</label><input id="personJourneyRange" type="range" min="0" max="${j.days}" step="any" value="${journeyView.elapsedDays}"><p id="personJourneyStatus" aria-live="polite"></p><div class="tl-city-acts"><button id="personJourneyPlay">沿路线播放</button></div></section>`; }
    function updateJourneyControls(throttle = false) { const trip = activeJourney(); if (!trip || !$('personJourneyStatus'))
        return; const point = G.Navigation.journeyAt(trip, journeyView.elapsedDays); $('personJourneyRange').value = point.elapsedDays; const now = performance.now(); if (throttle && now - lastJourneyLabel < 100)
        return; lastJourneyLabel = now; $('personJourneyStatus').textContent = `${dateText(point.date)} · 已走 ${point.elapsedDays.toFixed(2)} / ${trip.journey.days.toFixed(2)} 世界日`; $('personJourneyPlay').textContent = journeyRaf ? '暂停行程' : '沿路线播放'; }
    function seekJourney(days: any) { const trip = activeJourney(); if (!trip)
        return; journeyView.elapsedDays = Math.max(0, Math.min(trip.journey.days, days)); const p = records().find((x: any) => x.id === journeyView.personId), point = G.Navigation.journeyAt(trip, journeyView.elapsedDays), time = dateTime(p, point.date); if (monthKey(G.Timeline.year) !== monthKey(time))
        G.Timeline.setYear(time); updateJourneyControls(!!journeyRaf); keepVisible(point); app.map.drawDynamic(); }
    function focusPoint(point: any, zoom: any) { if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y))
        return; app.map.flyTo(point.x, point.y, zoom); } // 地图自己避开右侧纸页与时间轴
    function focusJourney(trip: any) { const pts = trip.journey.pts; let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity; for (let i = 0; i < pts.length; i += 2) {
        minX = Math.min(minX, pts[i]);
        maxX = Math.max(maxX, pts[i]);
        minY = Math.min(minY, pts[i + 1]);
        maxY = Math.max(maxY, pts[i + 1]);
    } const map = app.map, width = Math.max(80, panel.getBoundingClientRect().left - 140), height = Math.max(80, map.vh - 160), scale = Math.min(width * .7 / Math.max(1, maxX - minX), height * .7 / Math.max(1, maxY - minY)), zoom = Math.max(2, Math.min(48, scale / map.fitScale())); focusPoint({ x: (minX + maxX) / 2, y: (minY + maxY) / 2 }, zoom); }
    function keepVisible(point: any) { const map = app.map; if (map.motion)
        return; const right = Math.min(map.vw, panel.getBoundingClientRect().left) - 24, gx = ((point.x % map.W) + map.W) % map.W, visible = map.copies().some((k: any) => { const [x, y] = map.toScreen(gx + k * map.W, point.y); return x > Math.min(100, right / 3) && x < right && y > 24 && y < map.vh - 110; }); if (!visible)
        focusPoint(point, map.zoomRel()); }
    function stopJourney() { if (journeyRaf)
        cancelAnimationFrame(journeyRaf); journeyRaf = 0; if ($('personJourneyPlay'))
        $('personJourneyPlay').textContent = '沿路线播放'; }
    function playJourney() { const trip = activeJourney(); if (!trip)
        return; G.Timeline.pause(); if (journeyView.elapsedDays >= trip.journey.days)
        journeyView.elapsedDays = 0; let previous: any = null; const tick = (time: any) => { if (previous !== null)
        seekJourney(journeyView.elapsedDays + (time - previous) / 1000 * Math.max(.1, trip.journey.days / 10)); previous = time; if (journeyView && journeyView.elapsedDays < trip.journey.days)
        journeyRaf = requestAnimationFrame(tick);
    else {
        stopJourney();
        updateJourneyControls();
    } }; journeyRaf = requestAnimationFrame(tick); updateJourneyControls(); }
    function focusEvent(id: any, eventId: any) { const p = records().find((x: any) => x.id === id); if (!p || !acceptVersion(p))
        return; const e = p.events.find((x: any) => x.id === eventId); if (!e)
        return; if (activeId !== id || view !== 'person' || panel.hidden)
        show(id, { year: G.Life.eventTime(p, e), full }); stopJourney(); const trip = p.trajectory.find((t: any) => t.eventId === eventId && t.journey); journeyView = trip ? { personId: id, eventId, elapsedDays: 0 } : null; G.Timeline.pause(); const point = trip ? G.Navigation.journeyAt(trip, 0) : null, year = point ? dateTime(p, point.date) : G.Life.eventTime(p, e); G.Timeline.setYear(year); const keep = panel.scrollTop; show(id, { year, full }); panel.scrollTop = keep; if (trip)
        focusJourney(trip);
    else
        focusPoint(e.place, 5); app.map.drawDynamic(); }
    function onYear(year: number) { if (scrubbing || !panel || panel.hidden || view !== 'person' || monthKey(year) === shownMonth)
        return; const scroll = panel.scrollTop, sections = new Map([...panel.querySelectorAll('[data-person-section]')].map(el => [el.dataset.personSection, el.open])); show(activeId, { year, full }); for (const el of panel.querySelectorAll('[data-person-section]'))
        if (sections.has(el.dataset.personSection))
            el.open = sections.get(el.dataset.personSection); panel.scrollTop = scroll; }
    function current() { return { person: records().find((p: any) => p.id === activeId) || null, year: shownYear, full, journey: journeyView }; }
    function list() {
        stopJourney();
        view = 'list';
        reveal();
        G.Timeline.personBand?.(null);
        const items = records().map((p: any) => {
            const ok = p.version === G.Life.VERSION || p.version === G.Life.LEGACY_VERSION, d = ok && p.events.find((e: any) => e.kind === 'death'), path = p.version === G.Life.VERSION && G.LifePaths.BY[p.story.role || p.story.path], ep = path && G.LifePaths.epithetOf(p.story.role || p.story.path, p.state?.fame || 0);
            return `<li><button data-person-record="${esc(p.id)}"><i class="${path ? 'g-' + esc(path.group) : ''}">${esc(path ? path.icon : p.name.slice(0, 1))}</i><span><b>${esc(p.name)}${ep ? ` <em>「${esc(ep)}」</em>` : ''}</b><small>${ok ? `${p.birth.year}–${d ? d.date.year : '?'} · ${path ? esc(path.label) + ' · ' : ''}${esc(p.birth.place.name)}${p.footprint ? ` · ${p.footprint.cities.length} 城` : ''}` : '旧版人物 · 当前版本无法打开'}</small></span></button><button class="pp-del${pendingDelete === p.id ? ' armed' : ''}" data-person-delete="${esc(p.id)}" title="${pendingDelete === p.id ? '再点一次确认删除' : '删除这个人物'}" aria-label="删除">${pendingDelete === p.id ? '确认删除' : '<svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/></svg>'}</button></li>`;
        }).join('');
        render('我的人物', records().length ? `<p class="tf-none pp-count">${records().length} 位人物 · 点选查看一生</p><ul class="person-list">${items}</ul>` : '<p class="tf-none">这里保存你创建的人物。选择出生地或在历史地图上点一座城市、一个省份，即可推演人生。历代君主可按国名或姓名查阅。</p>',
            '<button class="pri" id="personNew" aria-haspopup="dialog">选出生地创建</button><button id="personRulers" aria-haspopup="dialog">查历代君主</button>');
        $('personNew').onclick = () => chooseOrigin(false);
        $('personRulers').onclick = () => chooseOrigin(true);
        panel.scrollTop = 0;
        panel.querySelectorAll('[data-person-record]').forEach((b: any) => b.onclick = () => { pendingDelete = null; show(b.dataset.personRecord); });
        panel.querySelectorAll('[data-person-delete]').forEach((b: any) => b.onclick = async () => { const id = b.dataset.personDelete; if (pendingDelete !== id) {
            pendingDelete = id;
            list();
            return;
        } pendingDelete = null; app.people = records().filter((x: any) => x.id !== id); if (activeId === id)
            activeId = null; try {
            await app.savePeople();
        }
        catch (error: any) {
            app.toast?.(error.message);
        } list(); app.map?.drawDynamic(); });
    }
    function draw(c: any, map: any, ks: any, year: any) {
        if (!panel || panel.hidden || view !== 'person')
            return;
        const p = records().find((x: any) => x.id === activeId);
        if (!p)
            return;
        const { position, lines, stops } = mapState(p, year);
        if (!position)
            return;
        c.save();
        c.setTransform(map.dpr, 0, 0, map.dpr, 0, 0);
        const v = map.view;
        // 走过的城市：小圆点
        c.fillStyle = 'rgba(141,61,98,.55)';
        for (const s of stops) {
            const gx = ((s.x % map.W) + map.W) % map.W;
            for (const k of ks) {
                const x = v.x + (k * map.W + gx) * v.s, y = v.y + s.y * v.s;
                c.beginPath();
                c.arc(x, y, 3.2, 0, Math.PI * 2);
                c.fill();
            }
        }
        lines.forEach((line, li) => { const march = line.march, last = li === lines.length - 1; c.strokeStyle = march ? '#b0402e' : '#8d3d62'; c.globalAlpha = last ? 1 : .55; c.lineWidth = last ? 3 : 2; c.setLineDash(march ? [6, 4] : []); const base = Math.floor(line.pts[0] / map.W) * map.W; for (let k = Math.min(...ks) - 1; k <= Math.max(...ks) + 1; k++) {
            c.beginPath();
            for (let i = 0; i < line.pts.length; i += 2) {
                const x = v.x + (k * map.W + line.pts[i] - base) * v.s, y = v.y + line.pts[i + 1] * v.s;
                i ? c.lineTo(x, y) : c.moveTo(x, y);
            }
            c.stroke();
        } });
        c.setLineDash([]);
        c.globalAlpha = 1;
        c.fillStyle = '#8d3d62';
        const gx = ((position.x % map.W) + map.W) % map.W;
        for (const k of ks) {
            const x = v.x + (k * map.W + gx) * v.s, y = v.y + position.y * v.s;
            c.beginPath();
            c.arc(x, y, 6, 0, Math.PI * 2);
            c.fill();
            c.font = '600 13px sans-serif';
            c.textAlign = 'left';
            c.strokeStyle = '#fff';
            c.lineWidth = 4;
            c.strokeText(p.name, x + 10, y - 10);
            c.fillText(p.name, x + 10, y - 10);
        }
        c.restore();
    }
    function mapState(p: any, time: any) {
        const lines = [], stops = [], cutoff = (monthKey(time) + 1) / 12, selected = activeJourney(), selectedPoint = selected && G.Navigation.journeyAt(selected, journeyView.elapsedDays), playing = selectedPoint && monthKey(dateTime(p, selectedPoint.date)) === monthKey(time);
        let position = null;
        for (const t of p.trajectory) {
            const e = p.events.find((e: any) => e.id === t.eventId), march = !!e?.result?.march;
            if (t.journey) {
                const j = t.journey;
                if (dateTime(p, j.departure) >= cutoff)
                    continue;
                const partial = playing && t === selected ? selectedPoint : dateTime(p, j.arrival) >= cutoff ? G.Navigation.journeyAt(t, Math.max(0, (cutoff - dateTime(p, j.departure)) * p.calendar.daysPerYear)) : null;
                if (partial) {
                    const line = [];
                    for (let i = 0; i < j.pointDays.length && j.pointDays[i] <= partial.elapsedDays; i++)
                        line.push(j.pts[2 * i], j.pts[2 * i + 1]);
                    line.push(partial.x, partial.y);
                    lines.push({ pts: line, march });
                    position = partial;
                    break;
                }
                lines.push({ pts: j.pts, march });
                position = t.to;
                stops.push(t.to);
            }
            else {
                if (e && (G.Life.eventTime(p, e) >= cutoff))
                    continue;
                position = t.to;
                stops.push(t.to);
            }
        }
        // 只画最近的四十段，避免一生的线路把地图涂满
        return { position, lines: lines.slice(-40), stops };
    }
    function reset() {
        requestToken++;
        originals.clear();
        document.querySelector<HTMLDialogElement>('.pp-dialog[open]')?.close();
        activeId = null; selection = null; view = null; shownYear = null; shownMonth = null; journeyView = null; pendingDelete = null; hide();
    }
    G.Person = { init, open, show, list, draw, reset, hide, onYear, focusEvent, current };
})(window as unknown as PersonScope);
