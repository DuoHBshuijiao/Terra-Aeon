(() => {
    'use strict';
    if (window.parent === window)
        return;
    const channel = 'daylight-atlas';
    const byId = id => document.getElementById(id);
    const send = (type, fields = {}) => parent.postMessage({ channel, type, ...fields }, location.origin);
    const topics = new Map(Object.entries({
        geo: 'terrain compo koppen biome soil basin agri habit veg magic',
        human: 'pop species culture language religion country govern system province dejure poi heritage',
        season: 'sprecip stemp smonsoon scurrent',
        plates: 'plates',
    }).flatMap(([tab, keys]) => keys.split(' ').map(key => [key, tab])));
    const steps = new Set('outline terrain water magic country province roads culture language religion check history'.split(' '));
    let initialized = false;
    let lastWorldData = null;
    let lastWorldState = null;
    let lastWorldName = '';
    let lastWorldKey = '';
    let lastPlanet = null;
    let lastProgress = '';
    let lastMode = '';
    let editorView = null;
    let generationError = '';
    let importDialog;
    let commandQueue = Promise.resolve();
    function summary(record) {
        const { key, name, updated, thumb, summary, builtin } = record;
        return { key, name, updated, thumb, summary, builtin, seed: record.state?.seed };
    }
    function publishWorlds() {
        send('worlds', { worlds: WorldStore.list().map(summary) });
    }
    // 按默认地形风格补渲的星球纹理到了：把首页星球换上
    window.addEventListener('planet-rolls', () => { if (initialized)
        publishControls(); });
    window.addEventListener('planet-season-overlays', () => { if (initialized)
        publishControls(); });
    window.addEventListener('planet-texture', () => { if (initialized && byId('progress').hidden)
        publishCurrentWorld(); });
    let previewTries = 0;
    function publishCurrentWorld(force = false) {
        if (!app.data || !app.state || !byId('progress').hidden || Studio.isOpen && !Studio._S().follow)
            return;
        const name = byId('worldName').textContent;
        const key = app.state === lastWorldState ? lastWorldKey : Config.encode(app.state);
        const planet = app.planetData === app.data ? app.planetCanvas : null;
        if (!force && lastWorldData === app.data && name === lastWorldName && key === lastWorldKey && planet === lastPlanet)
            return;
        lastPlanet = planet;
        lastWorldData = app.data;
        lastWorldState = app.state;
        lastWorldName = name;
        lastWorldKey = key;
        const stats = app.data.stats;
        let preview = '';
        try {
            // 首页星球只用按默认地形风格渲染的那张纹理：别的地图风格里海不是蓝的，会分不出陆海、丢掉海岸线
            const c = planet;
            if (c && c.width) {
                const t = document.createElement('canvas');
                t.width = 720;
                t.height = 360;
                t.getContext('2d').drawImage(c, 0, 0, 720, 360);
                preview = t.toDataURL('image/jpeg', .78);
                t.width = 0;
            }
        }
        catch (_) { }
        if (!preview && !planet && (previewTries = (previewTries || 0) + 1) < 8)
            setTimeout(() => publishCurrentWorld(true), 1500);
        if (preview)
            previewTries = 0;
        // 只随总览纹理发送地貌网格，不让它进入工具栏的高频状态消息。
        const field = app.data.magic;
        const realms = preview && app.state.magic?.terrain && field?.regions ?
            { key, cW: field.cW, cH: field.cH, regions: field.regions } : null;
        send('world', { world: { preview, realms, key, name, builtin: app.isBuiltinEarth(), hasHistory: app.data.info.hasHistory !== false, summary: byId('worldStats').textContent, seed: app.state.seed,
                width: app.data.W, height: app.data.H, countries: stats.countries, provinces: stats.provinces,
                settlements: stats.settlements, population: stats.population } });
    }
    // 抽屉里的工具、历史专题与编辑步骤状态，镜像自引擎原生控件
    let lastControls = '';
    let controlsFrame = 0;
    function readControls() {
        const tools = {};
        for (const b of document.querySelectorAll('#rail .rail-btn[data-tool]'))
            tools[b.dataset.tool] = b.classList.contains('on');
        tools.style = !byId('stylePanel')?.hidden;
        tools.info = !byId('infoPanel')?.hidden;
        tools.layers = !byId('layerPanel')?.hidden;
        tools.globe = !byId('globeWrap')?.hidden;
        tools.panel = tools.style || tools.info || tools.layers || !!window.Evidence?.isOpen ||
            !byId('toolCard').hidden || !byId('tipPanel').hidden;
        tools.marker = !!window.Evidence?.isOpen;
        tools.dialog = !!document.querySelector('dialog[open]');
        const layers = [...document.querySelectorAll('#tlLayer [data-l]')].map(b => ({ key: b.dataset.l, label: b.textContent.trim(), on: b.classList.contains('on') }));
        const htools = {};
        for (const id of ['tlPowerBtn', 'tlWar', 'tlRiverBtn', 'tlWonders', 'tlPeople', 'tlRows', 'tlPrefix'])
            htools[id] = !!byId(id)?.classList.contains('on');
        const military = byId('tlWar')?.dataset.military || 'loading';
        const strips = Studio.isOpen ? Object.fromEntries([...steps].map(k => [k, Studio.stepStatus(k)])) : {};
        const compo = app && app.aux ? { hum: app.aux.hum || 'country', humA: +app.aux.humA || 0 } : null;
        let rolls = null;
        try {
            rolls = byId('progress').hidden && app.rollStates ? app.rollStates() : null;
        }
        catch (_) { }
        return { tools, deep: DeepMap.summary(), history: { layers, tools: htools, military }, strips, compo, rolls, magic: app.magic || null, seasonOverlays: app.seasonOverlays() };
    }
    // 历史与地图里的右侧详情栏同一时间只开一块：新打开的那块留下，其余按各自的关闭键收起
    const dockSel = '.tl-power, .tl-city, .tl-feedall, .tl-focus';
    function closeDockPanel(panel) {
        const close = panel.querySelector('[data-person-close], [data-military-close], [data-close], :scope > header [data-x], :scope > [data-act="x"], :scope > header .x, button[aria-label="关闭"], .tf-x, button.x');
        if (!close) return false;
        close.click();
        return true;
    }
    function closeHistoryPanel() {
        if (getMode() !== 'history' || document.querySelector('dialog[open], .overlay:not([hidden])'))
            return false;
        const river = byId('tlRiverX')?.getClientRects().length ? byId('tlRiverX') : byId('tlDrawerX');
        if (river?.getClientRects().length) {
            river.click();
            return true;
        }
        const panel = [...document.querySelectorAll(dockSel)].find(el => !el.hidden && !el.inert && el.getClientRects().length);
        return panel ? closeDockPanel(panel) : false;
    }
    let dockOpen = new Set();
    function settleDock() {
        const open = [...document.querySelectorAll(dockSel)].filter(el => !el.hidden && el.getClientRects().length > 0);
        const fresh = open.filter(el => !dockOpen.has(el));
        if (fresh.length) {
            const keep = fresh[fresh.length - 1];
            for (const el of open) {
                // 近期大事暂时替代国家卡，关闭后要返回原来位置和国统范围。
                if (el === keep || (el.id === 'tlFocus' && keep.id === 'tlFeedAll' && el.inert))
                    continue;
                if (!closeDockPanel(el)) el.hidden = true;
            }
        }
        dockOpen = new Set([...document.querySelectorAll(dockSel)].filter(el => !el.hidden && el.getClientRects().length > 0));
    }
    function publishControls() {
        if (controlsFrame)
            return;
        controlsFrame = requestAnimationFrame(() => {
            controlsFrame = 0;
            const controls = readControls();
            const serial = JSON.stringify(controls);
            if (serial !== lastControls) {
                lastControls = serial;
                send('controls', { controls });
            }
        });
    }
    async function publishHomeInfo() {
        try {
            window.Home?.renderHome();
        }
        catch (_) { }
        try {
            await window.RelLib?.load?.();
        }
        catch (_) { }
        const counts = (desk,id) => {
            try {return desk.enabled().length+'/'+desk.list().length;}
            catch {return (byId(id)?.textContent || '').trim();}
        };
        send('homeinfo', { info: {
                drafts: !!window.Studio?.hasDrafts,
                counts: { library: counts(window.Home?.desk,'homeLibCount'), religions: counts(window.RelLib?.desk,'homeRelCount'), species: counts(window.SpeciesLib?.desk,'homeSpeciesCount') },
            } });
    }
    // 库页与对话框以整页方式在首页展开；全部收起时通知外壳
    const sheetIds = ['libDesk', 'libPage', 'relPage', 'speciesPage', 'libModal', 'stModal'];
    let sheetOpen = false;
    function sheetVisible() { return sheetIds.some(id => byId(id) && !byId(id).hidden); }
    let nestedLibrary=false;
    function watchSheet() {
        const nested=!byId('wizard').hidden && !!window.LibDesk?.isOpen();
        if (nested!==nestedLibrary) {
            nestedLibrary=nested;
            send('wizard-library',{open:nested});
        }
        if (!sheetOpen || sheetVisible())
            return;
        sheetOpen = false;
        send('sheet', { open: false });
    }
    async function openSheet(target, key) {
        app.leaveGlobe?.();
        if (target === 'library')
            await window.Home.showLibrary();
        else if (target === 'religions')
            await window.RelLib.show();
        else if (target === 'species')
            window.SpeciesLib.show();
        else if (target === 'notes')
            byId('homeNotes').click();
        else if (target === 'drafts')
            window.Studio.startDialog(true);
        else if (target === 'settings')
            recordCard(key).querySelector('[data-settings]').click();
        else
            throw new Error('未知页面。');
        sheetOpen = true;
        setTimeout(watchSheet, 60);
    }
    function recordCard(key) {
        window.Home.renderHome();
        const matches = [...document.querySelectorAll('#homeSaved [data-fileinfo]')].filter(el => el.dataset.fileinfo === key).map(el => el.closest('.wcard')).filter(Boolean);
        const card = matches.find(c => !c.querySelector('.old-ver, [data-old-ver]')) || matches[0];
        if (!card)
            throw new Error('找不到这个世界的存档。');
        return card;
    }
    function recordAction(op, key) {
        if (window.BuiltinEarth.matches(key) && op === 'delete')
            throw new Error('默认地球固定保留。');
        const card = recordCard(key);
        if (op === 'export')
            card.querySelector('[data-export]').click();
        else if (op === 'delete')
            card.querySelector('[data-delete]').click();
        else if (op === 'rename')
            card.querySelector('[data-wname]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        else
            throw new Error('未知操作。');
        setTimeout(publishWorlds, 120);
    }
    // 左侧同一位置只交给一个工具。退出取点与删除测量、路线是两件事。
    function releaseMapPanel(except = '') {
        if (app.tool && app.tool !== except) app.pauseMapInput();
        if (except !== 'marker' && window.Evidence?.isOpen) window.Evidence.toggle(false);
        if (except !== 'layers') byId('layerPanel').hidden = true;
        for (const [key, id] of [['info', 'infoPanel'], ['style', 'stylePanel'], ['hover', 'tipPanel']]) {
            if (except !== key && !byId(id).hidden)
                document.querySelector('#rail [data-tool="' + key + '"]')?.click();
        }
    }
    // 仅“嵌字 → 风格 → 关闭风格”返回原标注，转入其他工具时不恢复画笔。
    let inscription = null;
    function dismissMapPanel() {
        if (!byId('stylePanel').hidden) {
            byId('stylePanel').querySelector('[data-close]').click();
            return;
        }
        releaseMapPanel();
    }
    function useTool(tool) {
        if (!app.data)
            throw new Error('请先创建或打开一个世界。');
        if (tool !== 'style') inscription = null;
        else {
            const title = byId('stylePanel').querySelector('h4');
            title.firstChild.textContent = inscription ? '底图样式 · 关闭后返回嵌字' : '底图样式 · 保留界面配色';
        }
        releaseMapPanel(tool);
        if (tool !== 'globe')
            app.leaveGlobe?.();
        if (tool === 'layers') {
            byId('layerBtn').click();
            publishControls();
            return;
        }
        const b = document.querySelector('#rail .rail-btn[data-tool="' + tool + '"]');
        if (!b)
            throw new Error('找不到这个工具。');
        b.click();
        publishControls();
    }
    function worldAct(act) {
        if (!app.data)
            throw new Error('请先创建或打开一个世界。');
        if ((act === 'viewport' || act === 'png') && window.ExportStudio) {
            if (act === 'viewport') window.ExportStudio.saveViewport();
            else window.ExportStudio.open('viewport');
            return;
        }
        const b = document.querySelector('#menu [data-act="' + act + '"]');
        if (!b)
            throw new Error('找不到这个操作。');
        b.click();
    }
    function press(target, key) {
        if (target === 'magic' && app.data?.magic && app.topic() === 'magic')
            app.magicCommand(key);
        else if (target === 'deep') {
            app.leaveGlobe?.();
            DeepMap.action(key);
        }
        else if (target === 'hlayer')
            document.querySelector('#tlLayer [data-l="' + key + '"]')?.click();
        else if (target === 'htool' && ['tlPowerBtn', 'tlWar', 'tlRiverBtn', 'tlWonders', 'tlPeople', 'tlRows', 'tlPrefix'].includes(key))
            byId(key)?.click();
        else if (target === 'season-overlay' && app.data && app.tab === 'season')
            app.toggleSeasonOverlay(key);
        publishControls();
    }
    function getMode() {
        return Studio.isOpen ? 'edit' : Timeline.on ? 'history' : 'map';
    }
    function publishMode() {
        const mode = getMode();
        const editor = mode === 'edit' ? Studio._S() : null;
        // Magic edits a temporary copy over the current step. Its promise settles after the modal closes.
        const step = editor?.step === 'people' ? editor.sub : editor?.step;
        const draft = editor && !editor.follow ? { name: editor.doc.name, seed: editor.doc.seed } : null;
        const state = { mode, step, draft, topicKey: app.topic(), season: app.season, overview: document.body.classList.contains('atlas-overview') };
        document.documentElement.dataset.shellMode = mode;
        const serial = JSON.stringify(state);
        if (serial !== lastMode) {
            lastMode = serial;
            send('mode', state);
        }
    }
    function editorPromptOpen() {
        return Studio.isOpen && byId('stModal')?.hidden === false;
    }
    // The frame and shell share one editor. Keep the parent controls out of the
    // tab order until this dialog has actually closed, including while previewing.
    function watchEditorPrompt(modal) {
        let open = false, opener = null;
        // Wizard appends its tooltip to body. Removing a hovered option with Esc
        // does not fire mouseout on the option.
        const hideOptionTip = () => document.querySelector('.opt-tip.show')?.classList.remove('show');
        modal.addEventListener('scroll', hideOptionTip, { capture: true, passive: true });
        modal.addEventListener('focusin', event => {
            if (!open && editorPromptOpen() && event.relatedTarget && !modal.contains(event.relatedTarget))
                opener = event.relatedTarget;
        });
        new MutationObserver(() => {
            const visible = editorPromptOpen();
            if (visible === open)
                return;
            open = visible;
            send('editor-prompt', { open });
            if (open) {
                if (!modal.contains(document.activeElement)) {
                    opener = document.activeElement;
                    modal.querySelector('[data-r="0"]')?.focus({ preventScroll: true });
                }
            } else {
                hideOptionTip();
                if (opener?.isConnected && document.activeElement === document.body)
                    opener.focus({ preventScroll: true });
                opener = null;
            }
        }).observe(modal, { attributes: true, attributeFilter: ['hidden'] });
        // A click where an outer step used to be must not cancel a build choice.
        for (const type of ['mousedown', 'click'])
            modal.addEventListener(type, event => {
                if (event.target === modal && modal.querySelector('.st-publish, .mge')) {
                    event.preventDefault();
                    event.stopImmediatePropagation();
                }
            }, true);
        window.addEventListener('keydown', event => {
            if (!editorPromptOpen() || event.isComposing)
                return;
            if (event.key === 'Escape' || (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
                event.preventDefault();
                event.stopImmediatePropagation();
                if (event.key === 'Escape' && !event.repeat && !modal.querySelector('[inert]'))
                    modal.querySelector('[data-r="0"]')?.click();
            } else if (event.key === 'Tab') {
                const targets = [...modal.querySelectorAll('button, input, select, textarea, summary, a[href], [tabindex]')]
                    .filter(el => !el.matches(':disabled') && !el.closest('[inert]') && el.tabIndex >= 0 && el.checkVisibility())
                    // Tab enters a checked radio group only once, even if the first option is unchecked.
                    .filter(el => el.type !== 'radio' || !el.name || el.checked ||
                        !modal.querySelector('input[type=radio][name="' + CSS.escape(el.name) + '"]:checked'));
                const first = targets[0], last = targets.at(-1);
                if (!targets.length || !modal.contains(event.target) || event.target === (event.shiftKey ? first : last)) {
                    event.preventDefault();
                    (event.shiftKey ? last : first)?.focus();
                }
            }
        }, true);
    }
    function publishProgress() {
        const active = !byId('progress').hidden;
        const failed = active && byId('generationErrorActions') && !byId('generationErrorActions').hidden;
        const stage = active ? byId('progStage').textContent : '';
        const percent = active ? parseInt(byId('progBar').style.width, 10) || 0 : 0;
        const task = byId('progress').dataset;
        const state = { active: active && !failed, stage, percent, ...(active ? task : {}) };
        if (failed) {
            const controls = byId('generationErrorActions');
            state.resume = controls.querySelector('[data-resume="return"]')?.textContent || (task.kind === '创建世界' || task.kind === '图片建图' ? '修改设置' : '');
            state.retry = controls.querySelector('button.primary')?.textContent;
        }
        const serial = JSON.stringify(state);
        if (lastProgress !== serial) {
            lastProgress = serial;
            send('progress', state);
        }
        const error = failed ? byId('progNote').textContent || '推演失败' : '';
        if (error && error !== generationError) {
            send('error', { message: error, context: 'generation' });
        }
        generationError = error;
        if (!active)
            publishCurrentWorld();
    }
    // The native lineage chart paints its chrome as pixels, outside the CSS cascade; its colours follow the current theme.
    const chartTokens = { '#e4ddc8': '--raised', '#f4f1ea': '--console', '#7a6e58': '--type',
        '#2e2a26': '--type', '#6b5a48': '--secondary', '#8b7f70': '--muted', '#8b96a0': '--muted' };
    let chartColors = null;
    const chartColor = value => {
        if (!chartColors) {
            const root = getComputedStyle(document.documentElement);
            chartColors = new Map(Object.entries(chartTokens).map(([hex, token]) => [hex, root.getPropertyValue(token).trim()]));
        }
        return chartColors.get(value) || value;
    };
    function themeTimelineCharts() {
        const proto = CanvasRenderingContext2D.prototype;
        const font = Object.getOwnPropertyDescriptor(proto, 'font');
        const fill = Object.getOwnPropertyDescriptor(proto, 'fillStyle');
        const ctx = byId('tlRowsCv').getContext('2d');
        Object.defineProperties(ctx, {
            font: {
                get() { return font.get.call(this); },
                set(value) { font.set.call(this, String(value).replace(/([\d.]+)px/, (_, size) => Math.max(13, Number(size)) + 'px')); }
            },
            fillStyle: {
                get() { return fill.get.call(this); },
                set(value) { fill.set.call(this, chartColor(value)); }
            }
        });
    }
    function applyTheme(theme) {
        document.documentElement.dataset.theme = theme === 'light' ? 'light' : 'dark';
        chartColors = null;
        // 画布上的时间轴与脉络图按新配色重画
        window.dispatchEvent(new Event('resize'));
        try {
            window.Timeline?.redraw?.();
        }
        catch (_) { }
    }
    try {
        applyTheme((window.PlanetPreferences ?? localStorage).getItem('atlas-theme'));
    }
    catch (_) { }
    // The engine only builds its controls after its IndexedDB and library reads finish.
    function initialize() {
        if (initialized || typeof byId('homeCreate')?.onclick !== 'function')
            return;
        initialized = true;
        bootObserver.disconnect();
        themeTimelineCharts();
        app.onDeepChange = publishControls;
        const styleClose = byId('stylePanel').querySelector('[data-close]');
        styleClose.addEventListener('click', () => {
            document.querySelector('#rail [data-tool="style"]')?.classList.remove('on');
            const previous = inscription;
            inscription = null;
            if (!previous || previous.world !== app.data || getMode() !== 'map' || app.tool ||
                document.documentElement.hasAttribute('data-map-drawer')) return;
            app.activeCustomLabelId = previous.id;
            useTool('inscribe');
        });
        const saveEarth = WorldStore.saveEarth;
        WorldStore.saveEarth = async (record, archive) => { const saved = await saveEarth(record, archive); publishWorlds(); publishCurrentWorld(); return saved; };
        const save = WorldStore.save;
        WorldStore.save = async (list) => {
            await save(list);
            publishWorlds();
            publishCurrentWorld();
        };
        const changes = new MutationObserver(records => {
            if (records.some(r => r.target.id === 'edStrip')) publishControls();
            publishProgress();
            publishMode();
        });
        const textChanges = { childList: true, characterData: true, subtree: true };
        for (const id of ['progStage', 'progNote', 'worldName', 'worldStats', 'legendTitle', 'edStrip'])
            changes.observe(byId(id), textChanges);
        const editorModal = byId('stModal');
        if (editorModal) {
            changes.observe(editorModal, { attributes: true, attributeFilter: ['hidden'] });
            watchEditorPrompt(editorModal);
        }
        for (const id of ['progress', 'progBar'])
            changes.observe(byId(id), { attributes: true, attributeFilter: ['hidden', 'style'] });
        changes.observe(document.body, { attributes: true, attributeFilter: ['class'] });
        byId('stName')?.addEventListener('change', publishMode);
        const errors = new MutationObserver(() => {
            const message = byId('toast').textContent;
            if (!byId('toast').hidden && /失败|无法导入|未能保存/.test(message)) {
                send('error', { message });
            }
        });
        errors.observe(byId('toast'), textChanges);
        // 平移、悬停时地图上的提示框与标签层每帧都会改 hidden / class：合并到下一帧处理一次；
        // 只有详情栏本身开合时才去量布局（getClientRects 会强制重排）
        let controlFrame = 0, dockDirty = false;
        const controlChanges = new MutationObserver(records => {
            if (!dockDirty)
                for (const r of records) {
                    const t = r.target;
                    if (t.nodeType === 1 && (t.matches(dockSel) || t.closest(dockSel))) {
                        dockDirty = true;
                        break;
                    }
                }
            if (controlFrame)
                return;
            controlFrame = requestAnimationFrame(() => { controlFrame = 0; if (dockDirty) {
                dockDirty = false;
                settleDock();
            } publishControls(); watchSheet(); });
        });
        controlChanges.observe(document.body, { attributes: true, attributeFilter: ['class', 'hidden', 'open', 'disabled'], subtree: true });
        byId('wizClose').addEventListener('click', () => send('cancel', { action: 'create' }));
        window.addEventListener('planet-import-cancel', () => send('cancel', { action: 'import' }));
        send('ready');
        publishWorlds();
        publishProgress();
        publishMode();
        publishControls();
    }
    const bootObserver = new MutationObserver(() => {
        initialize();
        const message = byId('toast')?.textContent || '';
        if (!initialized && message.startsWith('启动失败')) {
            bootObserver.disconnect();
            send('error', { message, context: 'boot' });
        }
    });
    bootObserver.observe(byId('home'), { attributes: true, attributeFilter: ['hidden'] });
    bootObserver.observe(byId('toast'), { childList: true, subtree: true });
    initialize();
    async function leaveEditor() {
        if (!Studio.isOpen)
            return;
        if (!byId('stBusy').hidden || !byId('stModal').hidden)
            throw new Error('请先完成当前编辑操作。');
        await new Promise((resolve, reject) => {
            const observer = new MutationObserver(() => {
                if (!Studio.isOpen) {
                    observer.disconnect();
                    resolve();
                }
                else if (byId('stBusy').hidden) {
                    observer.disconnect();
                    reject(new Error(byId('toast').textContent || '草稿尚未保存，请重试。'));
                }
            });
            observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
            observer.observe(byId('stBusy'), { attributes: true, attributeFilter: ['hidden'] });
            Studio.exit();
        });
    }
    function chooseTopic(key, season) {
        if (key === 'magic' && !app.data?.magic) key = 'terrain';
        const tab = topics.get(key);
        if (!tab)
            throw new Error('找不到所选专题图。');
        if ((tab === 'season' || key === 'magic') && Number.isInteger(season) && season >= 0 && season < 4)
            app.season = season;
        app.setTopic(tab, key);
        if (tab === 'season' || key === 'magic')
            app.ui.refresh();
    }
    function chooseStep(step) {
        if (!steps.has(step))
            throw new Error('找不到所选编辑工具。');
        Studio.chooseStep(step);
    }
    let searchSnapshot = null;
    function searchPlaces(command) {
        const query = String(command.query || '').trim(), deep = DeepMap.layer;
        const limit = Math.max(20, Number(command.limit) || 20);
        const history = Timeline.on ? Timeline.data : null;
        const month = history ? Timeline.year : null;
        if (command.action === 'locate') {
            const saved = searchSnapshot;
            const select = saved?.actions.get(command.key);
            if (!select || saved.query !== query || saved.data !== app.data || saved.deep !== deep ||
                saved.history !== history || saved.month !== month || saved.generation !== command.generation ||
                saved.revision !== app.placeRevision) {
                send('searchExpired', {query, generation:command.generation});
                return;
            }
            searchSnapshot = null;
            select();
            send('located', {query, generation:command.generation});
            return;
        }
        const results = deep ? (() => {
            const list = DeepMap.search(query);
            const rows = list.slice(0,limit).map(row => ({...row, key:'deep:'+row.kind+':'+row.index+':'+row.name}));
            return {items:rows, total:list.length, counts:{}, actions:new Map(rows.map(row=>[row.key,()=>DeepMap.action('city:'+row.index)]))};
        })() : app.findPlaces(query,command.group,limit);
        const {items,counts,total,notice,actions}=results;
        const generation=command.generation;
        searchSnapshot={query,deep,data:app.data,history,month,actions,generation,revision:app.placeRevision};
        send('results',{query,results:items,counts,total,notice,generation});
    }
    async function changeMode({ mode, topicKey, step, season, overview = false }) {
        if (!['map', 'history', 'edit'].includes(mode))
            throw new Error('未知工作区。');
        if (!app.data && !(mode === 'edit' && Studio.isOpen))
            throw new Error('请先创建或打开一个世界。');
        if (!byId('progress').hidden)
            throw new Error('请等本次推演完成。');
        if (!byId('wizard').hidden)
            throw new Error('请先完成或关闭创建向导。');
        if (mode !== 'edit' && Studio.isOpen && !Studio._S().follow)
            throw new Error('请先生成这个草稿的世界，或返回总览保存草稿。');
        if (mode !== 'edit')
            await leaveEditor();
        if (overview && DeepMap.layer) DeepMap.surface();
        if (overview || mode !== 'map')
            app.leaveGlobe?.();
        document.body.classList.toggle('atlas-overview', overview);
        if (overview || mode !== 'map') releaseMapPanel();
        if (mode !== 'history' && Timeline.on)
            Timeline.close(true);
        if (mode === 'map' && topicKey)
            chooseTopic(topicKey, season);
        if (mode === 'map' && !overview && !DeepMap.layer) {
            if (app.planetTheme() && !app.tool && !window.Evidence?.isOpen)
                app.presentMap();
            else app.leaveGlobe();
            publishControls();
        }
        if (mode === 'history' && !Timeline.on) {
            if (app.data?.info.hasHistory === false) {
                void Studio.buildHistoryCopy().catch(error => send('error', { message: error.message }));
                publishMode();
                return;
            }
            // History may still be computing when the user leaves its rail.
            void Timeline.open().catch(error => send('error', { message: error.message }));
        }
        if (mode === 'edit') {
            if (!Studio.isOpen) {
                const map = app.map;
                map.stopMotion();
                const center = map.toGrid(map.vw / 2, map.vh / 2), scale = map.view.s;
                const modal = byId('stModal');
                const prompts = new MutationObserver(() => send('editor-prompt', { open: !modal.hidden }));
                prompts.observe(modal, { attributes: true, attributeFilter: ['hidden'] });
                try {
                    await Studio.editWorld(app.state, byId('worldName').textContent);
                }
                finally {
                    prompts.disconnect();
                    send('editor-prompt', { open: false });
                }
                editorView = Studio.isOpen && Studio._S().follow ? { data: app.data, center, scale } : null;
            }
            if (!Studio.isOpen)
                throw new Error('未进入编辑器，请查看地图中的提示。');
            if (step)
                chooseStep(step);
        }
        publishMode();
    }
    function requestImport(file) {
        if (file instanceof File) {
            const transfer = new DataTransfer();
            transfer.items.add(file);
            const input = byId('importFile');
            input.files = transfer.files;
            input.dispatchEvent(new Event('change', { bubbles: true }));
            return;
        }
        if (!importDialog) {
            importDialog = document.createElement('dialog');
            importDialog.className = 'daylight-import';
            importDialog.innerHTML = '<form method="dialog"><h2>导入世界</h2><p>选择已导出的 .planet.zip 世界文件或完整世界数据包。</p><div><button class="btn ghost" value="cancel">取消</button><label class="btn primary">选择文件<input type="file" accept=".zip,application/zip" aria-label="选择世界文件"></label></div></form>';
            const picker = importDialog.querySelector('input');
            picker.addEventListener('change', () => {
                const file = picker.files[0];
                if (!file)
                    return;
                importDialog.close('file');
                requestImport(file);
                picker.value = '';
            });
            importDialog.addEventListener('close', () => {
                if (importDialog.returnValue !== 'file')
                    send('cancel', { action: 'import' });
            });
            document.body.append(importDialog);
        }
        importDialog.returnValue = '';
        if (!importDialog.open)
            importDialog.showModal();
    }
    function closeSheets() {
        if (!sheetVisible())
            return;
        try {
            window.LibNav?.(null);
        }
        catch (_) { }
        if(window.LibDesk?.isOpen()) window.LibDesk.close();
        const stModal = byId('stModal');
        if (stModal && !stModal.hidden) {
            const cancelBtn = stModal.querySelector('[data-r="0"], [data-close], .x');
            if (cancelBtn) cancelBtn.click();
            stModal.hidden = true;
        }
        for (const id of ['libPage', 'relPage', 'speciesPage', 'libModal'])
            if (byId(id))
                byId(id).hidden = true;
        sheetOpen = false;
    }
    async function handle(command) {
        const { action } = command;
        if (inscription && ['open', 'create', 'import', 'mode', 'overview', 'suspend', 'topic', 'ui', 'locate', 'evidence'].includes(action))
            inscription = null;
        // A second click can already be queued when the parent receives editor-prompt.
        if (editorPromptOpen() && ['open', 'create', 'import', 'mode', 'overview', 'topic', 'step', 'dismiss', 'suspend', 'closeSheets', 'key-action'].includes(action))
            throw new Error('请先完成或取消当前编辑操作。');
        if (action === 'closeSheets') {
            closeSheets();
            return;
        }
        if (['open', 'create', 'import', 'mode', 'overview', 'topic', 'step', 'dismiss'].includes(action))
            closeSheets();
        if (action === 'list') {
            publishWorlds();
            return;
        }
        if (action === 'theme') {
            applyTheme(command.theme);
            return;
        }
        if (action === 'key-action') {
            if (app.tool === 'inscribe' && window.Inscribe && window.Inscribe.handleShortcut(command.op))
                return;
            if (window.Evidence && window.Evidence.isOpen && window.Evidence.handleShortcut && window.Evidence.handleShortcut(command.op))
                return;
            return;
        }
        if (action === 'evidence-hidden') {
            if (window.Evidence)
                window.Evidence.setHidden(command.hidden);
            return;
        }
        if (action === 'drawer') {
            document.documentElement.toggleAttribute('data-map-drawer', !!command.open);
            if (command.open && getMode() === 'map') {
                inscription = app.tool === 'inscribe' ? { world: app.data, id: app.activeCustomLabelId } : null;
                releaseMapPanel();
            } else if (byId('stylePanel').hidden) inscription = null;
            return;
        }
        if (action === 'close-history-panel') {
            if (!closeHistoryPanel()) send('shortcut', { key: 'escape' });
            return;
        }
        if (action === 'close-map-panel') {
            dismissMapPanel();
            return;
        }
        if (action === 'evidence') {
            if (command.open) releaseMapPanel('marker');
            if (!app.data)
                throw new Error('请先创建或打开一个世界。');
            if (window.Evidence)
                window.Evidence.toggle(command.open);
            return;
        }
        if (action === 'anchor') {
            window.mapAnchor = { side: 'right', until: performance.now() + 900 };
            return;
        }
        if (action === 'editor-layout') {
            const view = editorView;
            editorView = null;
            if (view && app.data === view.data && Studio.isOpen && Studio._S().follow) {
                const map = app.map;
                window.mapAnchor = null;
                map.resize();
                map.view.s = view.scale;
                map.view.x = map.vw / 2 - view.center[0] * view.scale;
                map.view.y = map.vh / 2 - view.center[1] * view.scale;
                map.clamp();
                map.draw();
                map.scheduleFrame();
            }
            return;
        }
        if (action === 'ui') {
            // 外层 iframe 进入 inert 状态。保留当前工具和草稿，恢复时无需重建。
            const hideNotes = !!command.hidden && !command.keepAnnotations;
            document.documentElement.classList.toggle('ui-hidden', !!command.hidden);
            document.documentElement.classList.toggle('ui-hide-notes',hideNotes);
            if (app) {
                app.hideMapNotes = hideNotes;
                app.map?.draw();
            }
            window.dispatchEvent(new Event('resize'));
            return;
        }
        if (action === 'homeinfo') {
            await publishHomeInfo();
            return;
        }
        if (action === 'sheet') {
            await leaveEditor();
            if (Timeline.on)
                Timeline.close(true);
            await openSheet(command.target, command.key);
            return;
        }
        if (action === 'record') {
            recordAction(command.op, command.key);
            return;
        }
        if (action === 'map-view') {
            if (!app.data || getMode() !== 'map' || !['planet', 'flat'].includes(command.view)) return;
            releaseMapPanel();
            if (command.view === 'planet') {
                if (DeepMap.layer) DeepMap.surface();
                if (!app.planetTheme()) chooseTopic('terrain');
            }
            app.presentMap(command.view);
            publishMode();
            publishControls();
            return;
        }
        if (action === 'tool') {
            useTool(command.tool);
            return;
        }
        if (action === 'roll') {
            if (!app.data)
                throw new Error('请先创建或打开一个世界。');
            if (!byId('progress').hidden)
                throw new Error('请等本次推演完成。');
            if (Studio.isOpen)
                throw new Error('请先退出编辑，再重摇专题图。');
            if (command.topicKey && command.topicKey !== app.topic())
                chooseTopic(command.topicKey);
            app.rollDialog(command.topicKey || app.topic());
            return;
        }
        if (action === 'compo') {
            if (!app.data)
                throw new Error('请先创建或打开一个世界。');
            app.setCompoOverlay?.(command);
            return;
        }
        if (action === 'act') {
            if (command.act === 'scanOrphans' || command.act === 'cleanOrphans')
                return app.reviewOrphans(command.act === 'cleanOrphans');
            worldAct(command.act);
            return;
        }
        if (action === 'press') {
            press(command.target, command.key);
            return;
        }
        if (action === 'stopGeneration') {
            if (!app.stopGeneration(command.task)) throw new Error('任务已进入保存阶段或已经结束。');
            send('stopped', { edit: !byId('wizard').hidden, unloaded: !app.data });
            return;
        }
        if (action === 'resumeFailed') {
            const controls = byId('generationErrorActions');
            const button = controls?.querySelector('[data-resume="return"]') || controls?.querySelector('[data-resume="edit"]');
            if (!button || controls.hidden) throw new Error('已无待处理任务。');
            button.click();
            controls.hidden = true;
            send('stopped', { edit: !byId('wizard').hidden, unloaded: !app.data, editor: Studio.isOpen });
            return;
        }
        if (action === 'retry') {
            const retry = document.querySelector('#generationErrorActions:not([hidden]) button.primary');
            if (!retry || byId('progress').hidden)
                throw new Error('当前没有待重试的推演。');
            generationError = '';
            lastProgress = '';
            retry.click();
            return;
        }
        if (action === 'cancel') {
            if(window.LibDesk?.isOpen()) return window.LibDesk.close();
            if (importDialog?.open)
                importDialog.close('cancel');
            else if (!byId('wizard').hidden)
                byId('wizClose').click();
            return;
        }
        if (action === 'dismiss') {
            app.dismissGeneration();
            const actions = byId('generationErrorActions');
            if (actions) {
                actions.hidden = true;
                actions.replaceChildren();
            }
            byId('progress').hidden = true;
            byId('home').hidden = false;
            return;
        }
        if (action === 'overview')
            return changeMode({ mode: 'map', topicKey: 'terrain', overview: true });
        if (action === 'mode')
            return changeMode(command);
        if (action === 'topic')
            return changeMode({ ...command, mode: 'map' });
        if (action === 'step')
            return changeMode({ ...command, mode: 'edit' });
        if (action === 'layers' || action === 'export') {
            if (!app.data)
                throw new Error('请先创建或打开一个世界。');
            if (action === 'layers')
                byId('layerBtn').click();
            else
                document.querySelector('#menu [data-act="export"]').click();
            return;
        }
        if (action === 'search' || action === 'locate') {
            searchPlaces(command);
            return;
        }
        if (action === 'zoom') {
            const id = { in: 'zin', out: 'zout', fit: 'zfit' }[command.direction];
            if (id && !byId('globeWrap').hidden) {
                byId('globeFrame')?.contentWindow?.postMessage({ type: 'globe-zoom', direction: command.direction }, location.origin);
                return;
            }
            if (id && app.data)
                byId(id).click();
            return;
        }
        if (!['open', 'create', 'import', 'suspend'].includes(action))
            throw new Error('未知工作台操作：' + action);
        if (!byId('progress').hidden && action !== 'suspend')
            throw new Error('请先完成当前推演。');
        await leaveEditor();
        app.leaveGlobe?.();
        if (Timeline.on)
            Timeline.close(true);
        if (action === 'open') {
            if (!app.openWorldKey(command.key))
                throw new Error(byId('toast').textContent || '无法打开所选世界。');
        }
        else if (action === 'create') {
            byId('homeCreate').click();
            if (command.source)
                byId('wizBody').querySelector(`[data-world-source="${command.source}"]`)?.click();
        }
        else if (action === 'import') {
            requestImport(command.file);
        }
        publishMode();
    }
    window.addEventListener('message', event => {
        const command = event.data;
        if (event.origin !== location.origin || event.source !== parent || command?.channel !== channel || command.type !== 'command')
            return;
        if (!initialized)
            return;
        commandQueue = commandQueue.then(async () => {
            const result = await handle(command);
            if (command.requestId !== undefined)
                send('ack', { action: command.action, requestId: command.requestId, ...(command.action === 'act' && result ? { cleanup: result } : {}) });
        }).catch(error => {
            send('error', { message: error.message, action: command.action, requestId: command.requestId });
            lastMode = '';
            publishMode();
        });
    });
    // 先由右栏自己的关闭键处理，避免同一次 Esc 又收起外层时代抽屉。
    /* 键盘浏览地图和实景。菜单从候选列表取点，沿用鼠标的定位逻辑。 */
    const keyboardMap = byId('map');
    keyboardMap.setAttribute('aria-label', '世界地图，方向键移动，加减缩放，回车选取中心，Ctrl+K 搜索');
    const hint = document.createElement('div');
    hint.id = 'mapKeyHint';
    hint.setAttribute('aria-hidden', 'true');
    hint.textContent = '方向键移动 · + / − 缩放 · 回车选中心 · Ctrl+K 搜索';
    keyboardMap.after(hint);
    keyboardMap.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.defaultPrevented || event.isComposing || event.repeat ||
            !initialized || !app.data || getMode() === 'edit' || window.Evidence?.isOpen) return;
        event.preventDefault();
        const m = app.map, [sx, sy] = m.focusCenter(), [gx, gy] = m.toGrid(sx, sy);
        if (window.DeepMap?.layer) DeepMap.click(sx, sy);
        else if (m.detail?.active && m.detail.regionFade) m.detail.selectAt(sx, sy);
        else app.onMapClick?.(gx, gy, sx, sy);
    });
    byId('detailNav').addEventListener('click', event => {
        if (event.detail || !event.target.closest('button')) return;
        const id = event.target.closest('button').id;
        if (id === 'detailMenu' && !byId('detailSites').hidden) {
            (byId('detailChoices').querySelector('button') || byId('detailClose')).focus({preventScroll:true});
        } else if (id === 'detailClose') byId('detailMenu').focus({preventScroll:true});
        else if (id === 'detailInfoToggle' && !byId('detailInfo').hidden) byId('detailContent').focus({preventScroll:true});
        else if (id === 'detailInfoClose') byId('detailInfoToggle').focus({preventScroll:true});
    });
    window.addEventListener('keydown', event => {
        if (event.defaultPrevented || event.isComposing) return;
        const modal = event.target.closest?.('dialog[open], [role=dialog][aria-modal=true]');
        if (modal) {
            if (event.key !== 'Tab' || modal.closest('#stModal')) return;
            const list = [...modal.querySelectorAll('button,input,textarea,select,a[href],summary,[tabindex],[contenteditable=true]')]
                .filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && !el.closest('[inert]') && el.checkVisibility())
                .filter(el => el.type !== 'radio' || !el.name || el.checked || !modal.querySelector('input[type=radio][name="' + CSS.escape(el.name) + '"]:checked'));
            if (!list.length || event.target === (event.shiftKey ? list[0] : list.at(-1))) {
                event.preventDefault();
                (event.shiftKey ? list.at(-1) : list[0])?.focus();
            }
        } else if (event.key === 'Escape' && !byId('detailSites').hidden && event.target.closest?.('#detailSites')) {
            event.preventDefault();
            event.stopImmediatePropagation();
            byId('detailClose').click();
            byId('detailMenu').focus({preventScroll:true});
        }
    }, true);
    window.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || event.defaultPrevented || !initialized || getMode() !== 'history' ||
            document.documentElement.classList.contains('ui-hidden') ||
            event.target.closest?.('input, textarea, select, [contenteditable=true]')) return;
        if (event.isComposing || event.repeat) {
            event.stopPropagation();
            return;
        }
        if (closeHistoryPanel()) {
            event.preventDefault();
            event.stopImmediatePropagation();
        }
    }, true);
    window.addEventListener('keydown', event => {
        if (event.isComposing || event.repeat)
            return;
        if (event.key.toLowerCase() === 'k' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            send('shortcut', { key: 'search' });
        }
        else if (event.key === 'Escape') {
            if (!event.defaultPrevented && getMode() === 'map' && !document.documentElement.hasAttribute('data-map-drawer') &&
                !document.querySelector('dialog[open], .overlay:not([hidden])')) dismissMapPanel();
            const wizard = byId('wizard');
            const top = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
            if (!event.defaultPrevented && !wizard.hidden && wizard.contains(top))
                byId('wizClose').click();
            send('shortcut', { key: 'escape' });
        }
    });
})();
