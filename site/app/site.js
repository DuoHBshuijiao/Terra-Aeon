(() => {
    'use strict';
    const $ = id => document.getElementById(id);
    const shell = $('shell');
    const engine = $('engine');
    const channel = 'daylight-atlas';
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const { android, compactPortrait, compactLandscape: phoneMQ, navigationTiming, oncePerFrame } = window.AtlasViewport;
    const motion = navigationTiming(reduced);
    /* 手机横屏（高 ≤ 540）与窄屏一样：抽屉盖在地图上，选完就收起 */
    const narrow = () => innerWidth <= 820 || phoneMQ.matches;
    /* ---------- 工作区目录 ---------- */
    const MODES = {
        overview: { name: '世界总览', code: 'O', en: 'OVERVIEW' },
        map: { name: '地图', code: 'M', en: 'SURVEY', tabs: [['topics', '专题'], ['tools', '工具'], ['search', '搜索'], ['archive', '世界存档']] },
        history: { name: '历史', code: 'H', en: 'CHRONO', tabs: [['history', '时代'], ['search', '搜索'], ['archive', '世界存档']] },
        edit: { name: '编辑', code: 'E', en: 'BUILD', tabs: [['steps', '步骤']] },
    };
    const topicGroups = [
        ['A', '地理', [['terrain', '地形与水系'], ['compo', '综合地图'], ['biome', '生物群系'], ['soil', '土壤分析'], ['basin', '水文流域'], ['agri', '农业潜力'], ['habit', '宜居度'], ['veg', '植被覆盖'], ['magic', '魔法之风']]],
        ['B', '人文', [['pop', '人口分布'], ['species', '种族分布'], ['culture', '文明影响范围'], ['language', '语言影响范围'], ['religion', '宗教影响范围'], ['country', '国家疆域'], ['govern', '实际治理'], ['system', '行政制度'], ['province', '省份疆域'], ['dejure', '法理疆域'], ['poi', '兴趣点地图']]],
        ['C', '气候', [['koppen', '柯本气候分类'], ['sprecip', '季节降水'], ['stemp', '季节气温'], ['smonsoon', '季风风场'], ['scurrent', '洋流与沿岸气温']]],
        ['D', '板块', [['plates', '板块构造']]],
    ];
    /* 编辑步骤在右侧细条里只露两个字，悬停再展开全名 */
    const stepShort = { outline: '海陆', terrain: '地势', water: '水系', magic: '魔法', country: '国家', province: '省市', roads: '道路', culture: '文明', language: '语言', religion: '宗教', check: '检查', history: '历史' };
    const editGroups = [
        ['1', '自然环境', [['outline', '海陆轮廓'], ['terrain', '地势起伏'], ['water', '湖泊与水系'], ['magic', '魔法地貌']]],
        ['2', '文明、语言与宗教', [['culture', '文明'], ['language', '语言'], ['religion', '宗教']]],
        ['3', '行政与聚落', [['country', '国家'], ['province', '省份与城市'], ['roads', '陆路与水路']]],
        ['4', '世界推演', [['check', '检查世界'], ['history', '生成历史']]],
    ];
    const mapTools = [['globe', '星球地图', 'i-globe'], ['route', '路线', 'i-route'], ['measure', '测距', 'i-measure'], ['marker', '标签与图钉', 'i-marker'], ['inscribe', '沿线嵌字', 'i-draft'], ['style', '底图样式', 'i-style'], ['hover', '悬浮信息', 'i-hover'], ['info', '星球档案', 'i-info'], ['layers', '辅助图层', 'i-layers']];
    const worldActs = [['export', '保存到文件', 'i-export'], ['saveAs', '另存为', 'i-save'], ['exportPack', '完整数据包', 'i-archive'], ['viewport', '快速截屏 PNG', 'i-png'], ['png', '导出地图', 'i-png'], ['reseed', '换一颗星球', 'i-dice']];
    const historyTools = [['tlPowerBtn', '国力', 'g-steps'], ['tlWar', '战事', 'g-burst'], ['tlRiverBtn', '国统兴衰', 'g-waves'], ['tlWonders', '奇观榜', 'g-ring'], ['tlPeople', '我的人物', 'g-head'], ['tlRows', '脉络', 'g-tally'], ['tlPrefix', '简写国名', 'g-diamond']];
    const codeOf = (groups, key) => { for (const [g, , list] of groups) {
        const i = list.findIndex(([k]) => k === key);
        if (i >= 0)
            return g + (i + 1);
    } return ''; };
    const topics = Object.fromEntries(topicGroups.flatMap(([, , list]) => list));
    const steps = Object.fromEntries(editGroups.flatMap(([, , list]) => list));
    const seasons = ['春分', '夏至', '秋分', '冬至'];
    const seasonal = () => topic === 'magic' ? !!controls?.magic : ['sprecip', 'stemp', 'smonsoon', 'scurrent'].includes(topic);
    /* ---------- 状态 ---------- */
    let mode = 'overview';
    let topic = 'terrain';
    let step = 'terrain';
    let season = 0;
    let nativeMode = 'map';
    let world = null;
    let records = [];
    let homeInfo = null;
    let controls = null, lastRolls = '';
    let job = null;
    let enterGeneratedMap = false;
    let progress = { active: false };
    let failure = null;
    let draft = null;
    let sheet = false;
    let drawerOpen = false;
    let mapDrawer = false;
    let returnStep = '';
    let theme = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
    let uiHidden = false;
    let evidenceOpen = false; // 标签面板（侦探墙）在地图里是否展开
    let evidenceHidden = false, evidenceCount = 0; // 地图上的标签是否被隐藏、一共有几件
    const tabs = { map: 'topics', history: 'history', edit: 'steps' };
    let searchQuery = '';
    let pendingNav = null;
    let gateBusy = false;
    let searchRows = null, searchCounts = {}, searchTotal = 0, searchNotice = '', searchGroup = '';
    let searchLimit = 20, searchPosition = 0, searchGeneration = 0, searchReload = false;
    let ready = false;
    let bootFailed = false;
    let shownKey = null;
    const dropped = new Set();
    let bootPromise, bootResolve, bootReject, bootTimer;
    let sequence = 0;
    let navigation = 0;
    let navigating = false;
    let toastTimer;
    const requests = new Map();
    const el = (tag, props = {}, ...kids) => {
        const node = document.createElement(tag);
        for (const [k, v] of Object.entries(props)) {
            if (v == null || v === false)
                continue;
            if (k === 'class')
                node.className = v;
            else if (k === 'text')
                node.textContent = v;
            else if (k === 'data')
                Object.assign(node.dataset, v);
            else
                node.setAttribute(k, v === true ? '' : v);
        }
        node.append(...kids.filter(k => k != null));
        return node;
    };
    const glyph = id => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('class', 'g'); s.setAttribute('aria-hidden', 'true'); const u = document.createElementNS('http://www.w3.org/2000/svg', 'use'); u.setAttribute('href', '#' + id); s.append(u); return s; };
    const icon = id => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('class', 'icon'); const u = document.createElementNS('http://www.w3.org/2000/svg', 'use'); u.setAttribute('href', '#' + id); s.append(u); return s; };
    const pad = (n, w = 2) => String(n).padStart(w, '0');
    const fmt = n => Number.isFinite(n) ? n.toLocaleString('zh-CN') : '—';
    function toast(message) {
        clearTimeout(toastTimer);
        $('toast').textContent = message;
        $('toast').classList.add('visible');
        toastTimer = setTimeout(() => $('toast').classList.remove('visible'), 3600);
    }
    /* ---------- 引擎通讯 ---------- */
    function ensureEngine() {
        if (ready)
            return Promise.resolve();
        if (bootPromise)
            return bootPromise;
        bootPromise = new Promise((resolve, reject) => {
            bootResolve = resolve;
            bootReject = reject;
            bootTimer = setTimeout(() => failBoot('地图引擎未响应，请重试。'), 30000);
            const worldHash = location.hash.startsWith('#w=') ? location.hash : '';
            engine.src = 'engine/index.html?v=1711r144' + worldHash;
        });
        bootPromise.catch(() => { });
        return bootPromise;
    }
    function failBoot(message) {
        if (ready || !bootPromise)
            return;
        clearTimeout(bootTimer);
        bootReject(new Error(message));
        bootPromise = null;
    }
    function post(fields) { engine.contentWindow.postMessage({ channel, type: 'command', ...fields }, location.origin); }
    async function command(fields) {
        // 就绪时按调用顺序发送，避免随后的收起抽屉消息先于工具切换到达。
        if (!ready) await ensureEngine();
        const requestId = ++sequence;
        return new Promise((resolve, reject) => {
            requests.set(requestId, { resolve, reject });
            try { post({ ...fields, requestId }); }
            catch (error) { requests.delete(requestId); reject(error); }
        });
    }
    const issue = fields => command(fields).catch(error => toast(error.message));
    /* ---------- 阶段 ---------- */
    const isWizard = () => job?.action === 'create' && !job.started;
    function phase() {
        if (failure && mode !== 'overview')
            return 'error';
        if (isWizard() && ready)
            return 'wizard';
        if (mode === 'overview')
            return sheet ? 'sheet' : 'cover';
        if (job || progress.active)
            return 'busy';
        return world || draft ? 'live' : 'cover';
    }
    /* ---------- 抽屉开合：抽屉盖在静止的地图上滑动，地图只在一端改一次尺寸，且右缘锚定、画面不动 ---------- */
    let mapTimer = 0;
    function syncMapWidth(full, state) {
        const cur = shell.dataset.mapfull === '1';
        clearTimeout(mapTimer);
        mapTimer = 0;
        if (full === cur)
            return;
        const live = state === 'live' && (mode === 'map' || mode === 'history');
        if (!live || reduced) {
            shell.dataset.mapfull = full ? '1' : '0';
            return;
        }
        const apply = () => { post({ action: 'anchor' }); requestAnimationFrame(() => { shell.dataset.mapfull = full ? '1' : '0'; }); };
        if (full)
            apply(); // 收起：地图先铺到抽屉底下，抽屉再退去
        else
            mapTimer = setTimeout(() => { mapTimer = 0; if (drawerOpen)
                apply(); }, 560); // 展开：抽屉先盖过来，再让出位置
    }
    /* ---------- 渲染 ---------- */
    function renderStatus() {
        const info = MODES[mode], deep = (mode === 'map' || mode === 'history') && controls?.deep;
        if (deep) {
            $('topicStatus').textContent = deep.label + (mode === 'history' ? '历史' : deep.title);
            $('sbCode').textContent = info.code + '·' + (deep.label === '地下' ? 'C' : 'S');
            $('worldStats').textContent = deep.summary;
            return;
        }
        const label = mode === 'edit' ? steps[step] : mode === 'history' ? '历史时间轴' : topics[topic];
        const source = world?.builtin && mode === 'map' ? engine.contentWindow?.app?.topicSource?.(topic) : '';
        $('topicStatus').textContent = [label, mode === 'map' && seasonal() ? (topic === 'scurrent' ? '全年' : seasons[season]) : '', source].filter(Boolean).join(' · ');
        $('sbCode').textContent = info.code + '·' + (mode === 'map' ? codeOf(topicGroups, topic) : mode === 'edit' ? codeOf(editGroups, step) : 'T');
        $('worldStats').textContent = draft ? draft.name : world?.summary || '';
    }
    function render() {
        const state = phase();
        shell.dataset.mode = mode;
        shell.dataset.engine = state;
        shell.dataset.drawer = drawerOpen ? 'open' : 'closed';
        const ownsLeft = (mode === 'map' || mode === 'history') && state === 'live' && drawerOpen && !uiHidden;
        if ($('drawer').inert === ownsLeft) $('drawer').inert = !ownsLeft;
        if (ready && ownsLeft !== mapDrawer) {
            mapDrawer = ownsLeft;
            post({ action: 'drawer', open: ownsLeft });
        }
        // 桌面和安卓横屏都让抽屉覆盖地图，避免开合时改变画布尺寸。
        syncMapWidth(!android || !drawerOpen || phoneMQ.matches, state);
        if (mode === 'overview' || state !== 'live')
            uiHidden = false;
        if (engine.inert!==uiHidden) engine.inert=uiHidden;
        shell.dataset.ui = uiHidden ? 'hidden' : 'shown';
        for (const rail of $('rails').querySelectorAll('[data-mode]')) {
            rail.setAttribute('aria-pressed', String(rail.dataset.mode === mode));
            if (rail.dataset.mode === 'history') {
                const missing = !draft && world?.hasHistory === false;
                rail.querySelector('.rail-label').textContent = missing ? '尚未推演' : '历史';
                rail.title = missing ? '历史尚未推演，可保留原档并生成历史' : '历史';
                rail.setAttribute('aria-label', rail.title);
            }
        }
        const info = MODES[mode];
        renderStatus();
        $('drawerCode').textContent = info.code;
        $('drawerTitle').textContent = info.name;
        $('drawerEn').textContent = info.en;
        $('drawerWorld').textContent = draft?.name || world?.name || '—';
        const name = $('workspaceName'), label = (mode==='edit'?'草稿 · ':'') + $('drawerWorld').textContent;
        name.dataset.full = label;
        name.title = label + ' · 点击折叠或展开';
        name.textContent = name.getAttribute('aria-expanded')==='true' ? label : '…';
        name.setAttribute('aria-label', label + '，点击折叠或展开');
        $('drawerStats').textContent = draft || world ? 'SEED ' + (draft || world).seed : '';
        $('pullLabel').textContent = info.tabs ? (info.tabs.find(([k]) => k === tabs[mode]) || info.tabs[0])[1] : '';
        for (const b of $('spine').querySelectorAll('[data-tab]'))
            b.setAttribute('aria-pressed', String(drawerOpen && tabs[mode] === b.dataset.tab));
        renderHome();
        renderStrip();
        renderTopicDock();
        renderBoot(state);
        $('failure').hidden = state !== 'error';
        if (failure) {
            $('failure').querySelector('p').textContent = [progress.name, progress.seed && '种子 ' + progress.seed, failure.message].filter(Boolean).join(' · ');
            $('resumeFailed').hidden = !progress.resume;
            $('resumeFailed').textContent = progress.resume || '';
            $('retry').textContent = progress.retry || '重试';
        }
    }
    /* ---------- 首页：观测窗 ---------- */
    let globe = null;
    function placeFacts(geo) {
        const stage = $('obStage');
        stage.classList.toggle('compact', geo.compact);
        stage.classList.toggle('tight', !!geo.tight);
        stage.classList.toggle('phone', !!geo.phone);
        const stats = $('obFacts');
        if (geo.phone || android && compactPortrait.matches) {
            fitName();
            return;
        }
        if (geo.compact || geo.tight) {
            const top = Math.round(geo.cy + geo.R + 20);
            stage.style.setProperty('--facts-top', top + 'px');
            if (geo.compact) {
                const want = top + 86 + ($('obStage').querySelector('.ob-base').offsetHeight || 140) + 28;
                if (Math.abs(stage.offsetHeight - want) > 2)
                    stage.style.setProperty('--stage-h', want + 'px');
            }
            return;
        }
        const col = Math.min(geo.W - 146,geo.cx + geo.R + 28);
        stats.style.setProperty('--stats-x',col+'px');
        stats.style.setProperty('--stats-y',geo.cy+'px');
        stage.style.setProperty('--caption-x',col+'px');
        stage.style.setProperty('--caption-y',geo.cy+'px');
        fitName();
    }
    function fitName() {
        const stage = $('obStage'), name = $('currentName').textContent || '';
        const h = stage.clientHeight || 600;
        const len = Math.max(1, [...name].length);
        /* 手机横屏：名字横排在左栏，按左栏宽度定字号 */
        if (android && compactPortrait.matches)
            return;
        const size = phoneMQ.matches ? Math.max(22, Math.min(stage.clientWidth * .44 / len, h * .14, 40)) : Math.max(40, Math.min(h * .6 / len, h * .17, 150));
        const next = Math.round(size) + 'px';
        if (stage.style.getPropertyValue('--name-size') !== next) {
            stage.style.setProperty('--name-size', next);
            if (globe)
                requestAnimationFrame(() => globe.layout());
        }
    }
    function ensureGlobe() {
        if (globe || !window.AtlasPlanet)
            return globe;
        globe = new AtlasPlanet.Globe($('planet'), { reduced, onDemand: android, onLayout: placeFacts });
        return globe;
    }
    const popText = v => v >= 1e8 ? [(v / 1e8).toFixed(2), '亿'] : v >= 1e4 ? [String(Math.round(v / 1e4)), '万'] : [fmt(v), ''];
    /* 重新播放一次 CSS 入场动画 */
    function replay(node, cls) { if (reduced)
        return; node.classList.remove(cls); void node.offsetWidth; node.classList.add(cls); }
    function setName(name) {
        const node = $('currentName');
        if (node.textContent === name)
            return;
        node.textContent = name;
        fitName();
        if (name.trim())
            replay(node, 'swap');
    }
    /* 数字从 0 走到读数；单位跟着淡入 */
    function setStat(dd, text, unit, animate) {
        const sig = text + '|' + unit;
        if (dd.dataset.sig === sig)
            return;
        dd.dataset.sig = sig;
        cancelAnimationFrame(dd._raf);
        const target = Number(String(text).replace(/,/g, ''));
        const paint = v => dd.replaceChildren(v, unit ? el('span', { class: 'u', text: unit }) : '');
        if (!animate || reduced || android || !Number.isFinite(target)) {
            paint(text);
            return;
        }
        const dec = (String(text).split('.')[1] || '').length;
        const t0 = performance.now(), dur = 900 + Math.min(500, String(text).length * 60);
        const step = now => {
            const p = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - p, 4);
            paint(p < 1 ? (target * e).toLocaleString('zh-CN', { minimumFractionDigits: dec, maximumFractionDigits: dec }) : text);
            if (p < 1)
                dd._raf = requestAnimationFrame(step);
        };
        dd._raf = requestAnimationFrame(step);
    }
    let lastSignal = 0;
    function renderHome() {
        const latest = world ? null : latestRecord();
        /* 引擎回话之前不知道本机有没有世界：先不猜，等它答了再一次性过渡到结果 */
        const pending = !world && !ready && !bootFailed && !records.length;
        const empty = !pending && !world && !latest;
        /* 等待时用四个全角空格占住名字那一栏，星球不会先占位再让开 */
        const running = progress.active && progress.task;
        const name = running ? progress.name : pending ? '\u3000\u3000\u3000\u3000' : world?.name || latest?.name || '尚无星球';
        const key = pending ? null : world?.key || latest?.key || '';
        const swap = key !== shownKey;
        shownKey = key;
        setName(name);
        $('obStage').classList.toggle('pending', pending);
        $('obStage').classList.toggle('empty', empty);
        if (swap && !pending)
            replay($('obStage'), 'arrive');
        $('currentSeed').textContent = running ? progress.seed || '—' : world?.seed ?? latest?.seed ?? '—';
        $('currentSeed').parentElement.hidden = empty;
        const template = !!running || !world && latest?.builtin && !latest.updated;
        $('homeStatsScope').textContent=running ? '后台进度 ' + progress.percent + '%' : template?'待推演':'全球统计';
        $('obStage').classList.toggle('await-stats',!!template);
        $('obFacts').hidden = !!template;
        $('enterLabel').textContent = running ? '查看推演进度' : empty ? '推演第一颗星球' : template?'首次推演地球':world||latest?.updated?'继续查看':'进入地图';
        $('currentName').title = name+' · '+$('enterLabel').textContent;
        $('enterLabel').closest('button').dataset.go = $('currentName').dataset.go = empty ? 'create' : 'map';
        const st = $('currentState');
        st.textContent = running ? '后台进行中' : world ? '已推演' : job || progress.active ? '推演中' : !ready ? '正在连接本机引擎' : latest?.builtin ? (latest.updated ? '个人地球已保存在本机' : '内置地球 · 尚未生成') : latest ? '上次打开的世界 · 进入地图后在本机推演' : (android && compactPortrait.matches ? '本机还没有世界' : '本机还没有世界，从右侧选一种起点');
        st.classList.toggle('live', !!world);
        $('obStage').querySelector('.ob-hint').textContent=running ? progress.stage : template?'首次推演耗时随配置变化，完成后保存到本机存档。':'拖动星球可以转动它';
        const es = $('engineState'), esText = ready ? '本机引擎就绪' : bootFailed ? '引擎未连接' : '正在连接本机引擎';
        if (es.textContent !== esText) {
            es.textContent = esText;
            if (ready)
                replay(es, 'flip');
        }
        es.classList.toggle('on', ready);
        es.classList.toggle('wait', !ready && !bootFailed);
        const fromSummary = latest ? summaryStats(latest.summary) : null;
        for (const dd of document.querySelectorAll('[data-stat]')) {
            const k = dd.dataset.stat;
            if (!world && fromSummary?.[k]) {
                const [n, u] = fromSummary[k];
                setStat(dd, n, u, swap);
                continue;
            }
            const v = world?.[k];
            if (!world || !Number.isFinite(v)) {
                setStat(dd, '—', '', false);
                continue;
            }
            if (k === 'population') {
                const [n, u] = popText(v);
                setStat(dd, n, u, swap);
            }
            else
                setStat(dd, fmt(v), '', swap);
        }
        const rec = world ? records.find(r => r.key === world.key) : latest;
        const src = running ? '' : world?.preview || rec?.thumb || '';
        const g = ensureGlobe();
        if (g) {
            g.setPending(pending);
            g.setSource(src, running ? undefined : world?.realms);
            if (mode === 'overview' && !sheet && !document.hidden)
                g.start();
            else
                g.stop();
        }
        $('worldGrid').textContent = running ? clockText(performance.now() - boot.t0) : world ? '地图 ' + world.width + ' × ' + world.height : '';
        const busy = !!job || progress.active;
        $('exportCurrent').disabled = !world || busy;
        for (const b of $('obStage').querySelectorAll('.ob-actions button, #currentName'))
            b.inert = pending;
        for (const b of document.querySelectorAll('[data-create]'))
            b.disabled = busy;
        $('importWorld').disabled = busy;
        const drafts = !!homeInfo?.drafts;
        $('homeDrafts').disabled = !drafts || busy;
        $('draftNote').textContent = drafts ? '回到编辑器里的草稿' : '暂无草稿';
        for (const s of document.querySelectorAll('[data-count]')) {
            const n = (homeInfo?.counts?.[s.dataset.count] || '').match(/\d+(?:\/\d+)?/);
            const text = n ? n[0] : '—';
            if (s.textContent !== text) {
                s.textContent = text;
                if (n)
                    replay(s, 'arrive');
            }
        }
        renderCatalog();
        const templates=records.filter(r=>r.builtin&&!r.updated).length, n=records.length-templates;
        $('savedCount').textContent = String(n);
        $('worldTally').textContent = '已存 '+n+(templates?' · 模板 '+templates:'');
    }
    $('catalogStyle').onclick=()=>{
        const on=$('savedWorlds').classList.toggle('catalog-list');
        $('catalogStyle').setAttribute('aria-pressed',String(on));
        $('catalogStyle').textContent=on?'收起详情':'详细列表';
    };
    function catalogLabel(r,date) {
        if (r.builtin && !r.updated) return '内置地球 · 尚未生成';
        return [r.seed!=null?'种子 '+r.seed:'',date,r.summary].filter(Boolean).join(' · ');
    }
    function renderCatalog() {
        const box = $('savedWorlds');
        const busy = !!job || progress.active;
        if (!ready && !records.length && !bootFailed) {
            if (box.dataset.sig !== 'wait') {
                box.dataset.sig = 'wait';
                box.replaceChildren(el('p', { class: 'saved-empty wait', text: '正在连接本机世界存档' }));
            }
            return;
        }
        const rows = records.slice().sort((a, b) => Number(!!a.builtin && !a.updated) - Number(!!b.builtin && !b.updated));
        const sig = JSON.stringify([rows.map(r => [r.key, r.name, r.updated, (r.thumb || '').length]), world?.key, busy]);
        if (sig === box.dataset.sig)
            return;
        const arriving = box.dataset.sig === 'wait' || !box.dataset.sig;
        box.dataset.sig = sig;
        if (arriving)
            replay(box, 'arrive');
        if (!rows.length) {
            box.replaceChildren(el('p', { class: 'saved-empty', text: '还没有保存的世界。推演完成的星球会自动出现在这里。' }));
            return;
        }
        box.replaceChildren(...rows.map((r, i) => {
            const date = r.updated ? new Date(r.updated).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
            const sph = el('span', { class: 'sph', 'aria-hidden': 'true' });
            const cv = el('canvas');
            sph.append(cv);
            const acts = el('span', { class: 'acts' });
            acts.append(actBtn('settings', r.key, 'i-gear', r.builtin ? '编辑地球生成设置' : '查看生成设置'), actBtn('export', r.key, 'i-export', r.builtin ? '导出地球存档' : '保存到文件'));
            if (!r.builtin) acts.append(actBtn('delete', r.key, 'i-trash', '删除世界', 'danger'));
            const current = world ? world.key : latestRecord()?.key;
            const card = el('div', { class: 'orb', style: '--i:' + i, role: 'listitem', 'aria-current': String(r.key === current && !(r.builtin && !r.updated)), title: [r.name, r.seed != null ? '种子 ' + r.seed : '', date].filter(Boolean).join(' · ') }, sph, el('b', { text: r.name }), el('small', { text: r.seed != null ? String(r.seed) : '—' }), acts, el('button', { type: 'button', class: 'open', data: { world: r.key }, disabled: busy, 'aria-label': '打开「' + r.name + '」' }));
            const hint=catalogLabel(r,date);
            const open=card.querySelector('.open');
            card.title=open.title=[r.name,hint].join(' · ');
            open.setAttribute('aria-label',((r.builtin && !r.updated)?'首次推演 ':'打开 ')+card.title);
            const desc=card.querySelector('small');
            desc.textContent = r.builtin && !r.updated ? '内置地球 · 尚未生成' : String(r.seed??'—');
            desc.append(el('span',{class:'orb-details',text:(r.builtin&&!r.updated?'首次推演后保存至本机': [date,r.summary].filter(Boolean).join(' · '))}));
            if (window.AtlasPlanet)
                AtlasPlanet.mini(cv, r.thumb || '', { size: 64, host: card, rot: 120 + i * 47, onDemand: android });
            return card;
        }));
    }
    /* 存档摘要形如「12 国 · 86 省 · 1204 聚落 · 3.2亿人 · 2048×1024」 */
    function summaryStats(text) {
        if (!text)
            return null;
        const num = re => { const m = text.match(re); return m ? [Number(m[1]).toLocaleString('zh-CN'), ''] : null; };
        const pop = text.match(/([\d.,]+)\s*(亿|万)?\s*人/);
        return { countries: num(/(\d+)\s*国/), provinces: num(/(\d+)\s*省/), settlements: num(/(\d+)\s*聚落/), population: pop ? [pop[1], pop[2] || ''] : null };
    }
    /* 没有打开中的世界时，首页显示最近一次保存的世界 */
    function latestRecord() {
        return records.reduce((a, r) => !a || (r.updated || 0) > (a.updated || 0) ? r : a, null);
    }
    function renderRecords(box, withThumb) {
        const busy = !!job || progress.active;
        const rows = records;
        if (!ready && !records.length) {
            box.replaceChildren(el('p', { class: 'saved-empty', text: '正在连接本机世界存档…' }));
            return;
        }
        box.replaceChildren(...rows.map((r, i) => {
            const date = r.updated ? new Date(r.updated).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
            const meta = [r.seed != null ? 'SEED ' + r.seed : '', date, r.summary || ''].filter(Boolean).join(' · ');
            const thumb = withThumb ? el('span', { class: 'thumb', 'aria-hidden': 'true' }) : null;
            if (thumb && r.thumb)
                thumb.style.backgroundImage = `url("${r.thumb}")`;
            const acts = el('span', { class: 'acts' });
            acts.append(actBtn('settings', r.key, 'i-gear', r.builtin ? '编辑地球生成设置' : '查看生成设置'), actBtn('export', r.key, 'i-export', r.builtin ? '导出地球存档' : '保存到文件'));
            if (!r.builtin) acts.append(actBtn('delete', r.key, 'i-trash', '删除世界', 'danger'));
            return el('div', { class: 'wrow', role: 'listitem', 'aria-current': String(r.key === world?.key) }, el('span', { class: 'idx', text: pad(i + 1) }), thumb, el('button', { type: 'button', class: 'open', data: { world: r.key }, disabled: busy, title: '打开「' + r.name + '」' }, el('b', { text: r.name }), el('small', { text: meta })), acts);
        }));
    }
    function actBtn(op, key, ic, title, cls) {
        const b = el('button', { type: 'button', class: cls, title, 'aria-label': title, data: { op, key } });
        b.append(icon(ic));
        return b;
    }
    /* ---------- 抽屉 ---------- */
    let lastDrawerKey = '';
    function renderDrawer(animate) {
        const info = MODES[mode];
        if (!info.tabs)
            return;
        const tab = tabs[mode], tabFocus = $('drawerTabs').contains(document.activeElement);
        $('drawerTabs').replaceChildren(...info.tabs.map(([k, label]) => el('button', { type: 'button', role: 'tab', 'aria-selected': String(k === tab), data: { tab: k } }, label)));
        const body = $('drawerBody');
        const parts = tab === 'topics' ? drawTopics() : tab === 'tools' ? drawTools() : tab === 'history' ? drawHistory()
            : tab === 'steps' ? drawSteps() : tab === 'search' ? drawSearch() : drawArchive();
        const key = mode + ':' + tab;
        const fresh = animate || key !== lastDrawerKey;
        /* 同一页里按按钮只换状态：不重播入场动画、不跳滚动、焦点留在刚按的那一格 */
        const scroll = body.scrollTop;
        const focused = !fresh && body.contains(document.activeElement) ? focusKey(document.activeElement) : null;
        body.classList.remove('enter');
        body.replaceChildren(...parts);
        if (fresh) {
            void body.offsetWidth;
            body.classList.add('enter');
            body.scrollTop = 0;
        }
        else {
            body.scrollTop = scroll;
            if (focused)
                body.querySelector(focused)?.focus({ preventScroll: true });
        }
        lastDrawerKey = key;
        if (tabFocus) $('drawerTabs').querySelector('[aria-selected=true]')?.focus({ preventScroll: true });
        if (tab === 'search' && drawerOpen && (fresh || tabFocus))
            requestAnimationFrame(() => body.querySelector('input')?.focus({ preventScroll: true }));
    }
    function focusKey(node) {
        if (node.id)
            return '#' + CSS.escape(node.id);
        if (node.dataset?.seasonOverlay)
            return `[data-season-overlay="${CSS.escape(node.dataset.seasonOverlay)}"]`;
        for (const k of ['topic', 'roll', 'hum', 'group', 'season', 'magic', 'step', 'tool', 'act', 'hlayer', 'htool', 'deep', 'result']) {
            if (node.dataset?.[k] !== undefined)
                return `[data-${k}="${CSS.escape(node.dataset[k])}"]`;
        }
        return null;
    }
    const sec = (code, title, ...kids) => el('section', { class: 'd-sec' }, el('h3', {}, el('span', { class: 'code', text: code }), title, el('i', { class: 'h3-rule', 'aria-hidden': 'true' })), ...kids);
    function rowBtn(code, label, pressed, data, tail) {
        return el('button', { type: 'button', class: 'd-row', 'aria-pressed': String(!!pressed), data }, el('span', { class: 'code', text: code }), el('span', { text: label }), tail || null);
    }
    /* 综合地图的人文叠图：选一张人文图，拖不透明度（0 只看地理；拉满 = 灰度底图上的人文图） */
    const humLayers = [['country', '国家'], ['province', '省份'], ['govern', '治理'], ['system', '行政制度'], ['culture', '文明'], ['language', '语言'], ['religion', '宗教'], ['species', '种族'], ['dejure', '法理']];
    let compoState = null, compoDragging = false, compoTimer = 0, compoLast = .6;
    function compoVisibility(pct) {
        return pct ? '隐藏叠图' : '显示叠图 · ' + Math.round(compoLast * 100) + '%';
    }
    function drawCompo() {
        const st = compoState || { hum: 'country', humA: 0 }, pct = Math.round(st.humA * 100);
        const range = el('input', { type: 'range', id: 'cmHumA', min: '0', max: '100', step: '1', value: String(pct), 'aria-label': '人文叠图不透明度' });
        if (pct > 0) compoLast = st.humA;
        return sec('A·L', '人文叠图',
            el('div', { class: 'd-seg d-seg-wrap' }, ...humLayers.map(([k, label]) => el('button', { type: 'button', 'aria-pressed': String(k === st.hum), data: { hum: k } }, label))),
            el('label', { class: 'd-range' }, el('span', { text: '不透明度' }), range, el('b', { id: 'cmHumPct', text: pct + '%' })),
            el('button', { type: 'button', id: 'cmHumToggle', data: { humToggle: '1' }, text: compoVisibility(pct) }),
            el('p', { class: 'd-note', text: '0% 只看彩色地形。100% 在灰度底图上显示人文颜色。切换人文专题会保留当前不透明度。' }));
    }
    /* 专题图重摇：每张能重摇的图行尾一枚骰子（第 2 版起标版本号）；编辑过的图上一把锁，重摇时保留 */
    function rollTail(k) {
        const r = controls?.rolls?.[k];
        if (!r || !world || job)
            return null;
        if (r.locked) {
            const t = el('button', { type: 'button', class: 'd-roll locked', title: r.note || '', 'aria-label': topics[k] + '已保护，查看原因', data: { roll: k } });
            t.append(icon('i-lock'));
            return t;
        }
        const t = el('button', { type: 'button', class: 'd-roll', title: `查看重摇选项（当前第 ${r.ver} 版）`, 'aria-label': (topics[k] || '') + '重摇选项，当前第 ' + r.ver + ' 版', 'aria-haspopup': 'dialog', data: { roll: k } });
        t.append(icon('i-dice'));
        if (r.ver > 1)
            t.append(el('em', { text: String(r.ver) }));
        return t;
    }
    function drawRoll() {
        const r = controls?.rolls?.[topic];
        if (!r || !world || job)
            return null;
        if (r.locked)
            return sec('R', '重摇本图', el('p', { class: 'd-note', text: r.note }));
        const b = el('button', { type: 'button', class: 'd-tile act d-roll-go', data: { roll: topic } }, `重摇「${topics[topic] || ''}」` + (r.ver > 1 ? ` · 第 ${r.ver} 版` : ''));
        b.prepend(icon('i-dice'));
        return sec('R', '重摇本图', el('div', { class: 'd-tiles one' }, b), el('p', { class: 'd-note', text: '点击可选择「只重置本图」或「相关图一起重摇」；编辑过的图保留不动，并可回到上一版。' }));
    }
    function magicPanel(m) {
        const option = (key, label, active) => el('button', { type: 'button', 'aria-pressed': String(active), data: { magic: key } }, label);
        const buttons = (...items) => el('div', { class: 'd-seg d-seg-wrap magic-seg' }, ...items);
        const winds = m.schools.map(({name, color}, i) => {
            const b = option('mode:' + i, name, m.mode === String(i));
            b.style.setProperty('--wind', color);
            return b;
        });
        const layers = [['flows','流线'], ['ley','灵脉'], ['labels','标注']];
        if (m.sites) layers.push(['marks','异境']);
        const visits = [['node','节点'], ['city','城市'], ['natural','胜景'], ['wonder','奇观']];
        return sec('A·10', '魔法之风', el('div', {class:'magic-panel'},
            buttons(option('mode:total','魔力强度',m.mode === 'total'), option('mode:dominant','主导风系',m.mode === 'dominant')),
            el('div', {class:'magic-winds'}, ...winds),
            el('div', { class: 'd-seg' }, ...seasons.map((s,i) => el('button',{ type:'button','aria-pressed':String(i===season),data:{season:String(i)} },s))),
            buttons(...layers.map(([k,n]) => option(k,n,m[k]))),
            buttons(option('monsoon','季风',m.monsoon),option('currents','冷暖洋流',m.currents)),
            m.monsoon || m.currents ? el('p',{class:'d-note',text:[m.monsoon?'箭头表示当季盛行风':'', m.currents?'红色为暖流，蓝色为寒流':''].filter(Boolean).join(' · ')}) : null,
            el('p',{class:'d-note',text:m.source + ' · ' + m.count.node + ' 处节点 · ' + m.leys + ' 条灵脉'}),
            el('b',{text:'循迹探访'}),
            buttons(...visits.filter(([k]) => m.count[k]).map(([k,n]) => option('visit:' + k, n + ' ' + m.count[k], false))),
            el('p',{class:'d-note',text: m.focus || '点选一类地点，再点一次前往下一处。'})));
    }
    function deepCities(d) {
        return sec('D', d.label + '聚落', el('div', { class: 'd-list' },
            ...d.cities.map((c, i) => rowBtn(pad(i + 1), c.name, false, { deep: 'city:' + c.id }, el('small', { text: c.species + ' · ' + fmt(c.pop) + ' 人' })))),
            el('p', { class: 'd-note', text: d.empty || '总人口 ' + fmt(d.population) + ' 人' }));
    }
    function deepTopics(d) {
        return topicGroups.slice(0,2).map(([g, title, list]) => {
            const rows = list.flatMap(([k, label], i) => ['terrain', 'species', 'country', 'province'].includes(k)
                ? [rowBtn(g + (i + 1), label, d.topic === k, { topic: k })] : []);
            const notes = g === 'B' ? d.residents.map(s =>
                el('p', { class: 'd-note', text: s.name + '　' + fmt(s.pop) + ' 人 · ' + (s.pop * 100 / d.population).toFixed(1) + '%' })) : [];
            return sec(g, title, el('div', { class: 'd-list' }, ...rows), ...notes);
        });
    }
    function deepHistory(d) {
        const rows = d.groups.map((g, i) => rowBtn('H' + (i + 1), g.name, d.filter === g.key, { deep: 'event:' + g.key }, el('small', { text: fmt(g.count) + ' 条' })));
        return [
            sec('H', d.label + '纪事', el('div', { class: 'd-list' }, ...rows),
                el('p', { class: 'd-note', text: '选择事件类别，在底部时间轴定位。再点一次可查看全部。' })),
            ...deepTopics(d),
            deepCities(d),
            sec('M', '空间', rowBtn('01', '切换到地表历史', false, { deep: 'surface' })),
        ];
    }
    function drawTopics() {
        if (controls?.deep) return [...deepTopics(controls.deep), deepCities(controls.deep)];
        const groups = [topicGroups[0], topicGroups[2], topicGroups[1], topicGroups[3]];
        const jumps = el('nav', { class: 'topic-jumps', 'aria-label': '专题分组' });
        const planet = !!controls?.tools?.globe;
        const view = el('div', { class: 'd-seg', role: 'group', 'aria-label': '地图视图' },
            el('button', { type: 'button', 'aria-pressed': String(planet), data: { view: 'planet' } }, '星球地图'),
            el('button', { type: 'button', 'aria-pressed': String(!planet), data: { view: 'flat' } }, '平面制图'));
        const out = [view, jumps];
        for (const [g, title, list] of groups) {
            const items = list.filter(([k]) => k !== 'magic' || controls?.magic);
            const rows = items.map(([k, label], i) => el('div', { class: 'topic-line' },
                rowBtn(g + (i + 1), label, k === topic, { topic: k }), rollTail(k)));
            const section = sec(g, title, el('div', { class: 'd-list' }, ...rows));
            section.id = 'topicSection' + g;
            jumps.append(el('button', { type: 'button', 'aria-controls': section.id, data: { group: g },
                'aria-current': items.some(([k]) => k === topic) ? 'true' : null }, title));
            out.push(section);
            if (g === 'A') {
                if (topic === 'compo') out.push(drawCompo());
                if (topic === 'magic' && controls?.magic) out.push(magicPanel(controls.magic));
            }
            if (g === 'C' && seasonal() && topic !== 'magic') {
                const currents = topic === 'scurrent';
                const info = currents ? '洋流和沿岸气温采用全年平均，切换季节不影响这张图。' : '底色显示' + seasons[season] + '的数据。箭头和等压线可单独切换。';
                const choices = currents ? null : el('div', { class: 'd-seg' }, ...seasons.map((s, i) =>
                    el('button', { type: 'button', 'aria-pressed': String(i === season), data: { season: String(i) } }, s)));
                const overlays = controls?.seasonOverlays || [];
                const switches = el('div', { class: 'd-seg topic-overlays' }, ...overlays.map(({ key, label, on }) =>
                    el('button', { type: 'button', 'aria-pressed': String(on), data: { seasonOverlay: key } }, label)));
                out.push(sec('C·S', topics[topic] + (currents ? ' · 全年' : ' · ' + seasons[season]), choices,
                    overlays.length ? switches : null, el('p', { class: 'd-note', text: info })));
            }
        }
        const roll = drawRoll();
        if (roll) out.push(roll);
        return out;
    }
    function drawTools() {
        const on = controls?.tools || {};
        const tiles = mapTools.map(([k, label, ic]) => {
            const surface = controls?.deep && ['measure','route','inscribe','marker'].includes(k);
            const b = el('button', { type: 'button', class: 'd-tile', 'aria-pressed': String(!!on[k]), data: { tool: k } }, label);
            if (surface) {
                b.title = label + '需回到地表，可从层选择栏返回' + controls.deep.label;
                b.append(el('small', { text: '需回到地表' }));
            }
            b.prepend(icon(ic));
            return b;
        });
        const canChoose = typeof window.showSaveFilePicker === 'function';
        const details = {
            export: canChoose ? '更新关联配方，首次选位置 · 需推演' : '下载配方 · 需推演',
            saveAs: canChoose ? '另选配方位置 · 需推演' : '下载配方副本 · 需推演',
            exportPack: (canChoose ? '选择位置' : '下载') + ' · 同版本免推演',
            viewport: '含留边 · 直接下载',
            png: '调整构图后下载',
        };
        const acts = worldActs.map(([k, label, ic]) => {
            const title = world?.builtin && k === 'reseed' ? '保留底图，重掷地球' : label;
            const body = el('span', {}, title, details[k] && el('small', { text: details[k] }));
            return el('button', { type: 'button', class: 'd-tile act', data: { act: k } }, icon(ic), body);
        });
        if (world?.builtin) { const settings = el('button', { type: 'button', class: 'd-tile act', data: { op: 'settings', key: world.key } }, '编辑地球生成设置'); settings.prepend(icon('i-gear')); acts.unshift(settings); }
        const pictures = acts.filter(b => ['viewport', 'png'].includes(b.dataset.act));
        const files = acts.filter(b => ['export', 'saveAs', 'exportPack'].includes(b.dataset.act));
        return [
            sec('T0', '图片与数据', el('div', { class: 'd-tiles' }, ...pictures)),
            sec('T1', controls?.deep ? controls.deep.label + ' · ' + controls.deep.title : '地图工具 · ' + tiles.length, el('div', { class: 'd-tiles' }, ...tiles), el('p', { class: 'd-note', text: '打开其他面板会暂停取点。再次选择测距或路线可继续。' })),
            sec('T2', '备份与副本', el('div', { class: 'd-tiles' }, ...files), el('p', { class: 'd-note', text: '世界配方 .planet.zip 适合跨版本。完整包 .planet-pack.zip 另含快照与城图布局。' })),
            sec('T3', '重新推演', el('div', { class: 'd-tiles one' }, ...acts.filter(b => b.dataset.act === 'reseed' || b.dataset.op === 'settings')), el('p', { class: 'd-note', text: world?.builtin ? '重掷会沿用实测底图和已编辑的人文图层。' : '「换一颗星球」沿用同样设定、换一个种子重新推演。' })),
        ];
    }
    function drawHistory() {
        if (controls?.deep) return deepHistory(controls.deep);
        const h = controls?.history;
        if (!h || !h.layers?.length)
            return [el('p', { class: 'd-empty', text: '历史正在推演，完成后可在这里切换历史专题与时间轴工具。' })];
        const loading = h.military === 'loading', failed = h.military === 'failed', empty = h.military === 'empty';
        const tools = historyTools.map(([id, label, ic]) => {
            const power = id === 'tlPowerBtn', war = id === 'tlWar';
            const b = el('button', { type: 'button', class: 'd-tile', 'aria-pressed': String(!!h.tools?.[id]),
                disabled: (power && (loading || failed)) || (war && (loading || empty)), data: { htool: id } },
                war && failed ? '重试战事' : war && loading ? '正在载入' : war && empty ? '无战事' : label);
            if (power || war) b.title = loading ? '正在读取军队与战役' : failed ? '请重试载入战事' : war && empty ? '本世界没有记录战役' : label;
            if (id === 'tlPrefix') b.title = (h.tools?.[id] ? '已开启' : '已关闭') + ' · 地图和人文图同步，国史保留全称';
            if (id === 'tlRiverBtn') b.title = '查国家兴衰和历代君主';
            if (id === 'tlPeople') b.title = '创建或查看普通人物，也可按国名或姓名查历代君主。';
            b.prepend(glyph(ic));
            return b;
        });
        const hint = loading ? '正在读取军队与战役，数据就绪后可查看国力与战事。' :
            failed ? '军队与战役读取失败。点“重试战事”重新加载，完成后可查看国力。' :
            empty ? '本世界没有记录战役。仍可查看国力排行。' :
            '播放与拖动年份在画布底部的时间轴上进行。';
        return [
            sec('H1', '历史专题', el('div', { class: 'd-list' }, ...h.layers.map((l, i) => rowBtn('H' + (i + 1), l.label, l.on, { hlayer: l.key })))),
            sec('H2', '时间轴工具', el('div', { class: 'd-tiles' }, ...tools)),
            el('p', { class: 'd-note', role: 'status', style: 'padding:0 12px', text: hint }),
        ];
    }
    function drawSteps() {
        const dots = controls?.strips || {};
        return editGroups.map(([g, title, list]) => sec('E' + g, title, el('div', { class: 'd-list' }, ...list.map(([k, label], i) => {
            const dot = el('i', { class: 'dot ' + (dots[k]?.tone || ''), 'aria-hidden': 'true' });
            return rowBtn('E' + g + '.' + (i + 1), label, k === step, { step: k }, dot);
        }))));
    }
    /* 编辑步骤细条：贴在画布右缘，一格一步 */
    let stripSig = '';
    function renderStrip() {
        const box = $('stepStrip');
        const dots = controls?.strips || {};
        const sig = JSON.stringify([step, dots, !!world?.builtin]);
        if (sig === stripSig)
            return;
        stripSig = sig;
        const kids = [el('span', { class: 'ss-head', 'aria-hidden': 'true' }, el('b', { class: 'x-ext', text: 'E' }))];
        for (const [g, title, list] of editGroups) {
            if (world?.builtin && g === '1') continue;
            kids.push(el('span', { class: 'ss-group', title, 'aria-hidden': 'true', text: 'E' + g }));
            list.forEach(([k, label], i) => {
                const state = dots[k];
                const tip = state ? label + ' · ' + state.label : label;
                kids.push(el('button', { type: 'button', class: 'ss-step', 'aria-pressed': String(k === step), 'aria-label': label, 'aria-description': state?.label, data: { step: k } }, el('span', { class: 'code', text: g + '.' + (i + 1) }), el('b', { text: stepShort[k] || label }), el('i', { class: 'dot ' + (state?.tone || ''), 'aria-hidden': 'true' }), el('span', { class: 'ss-tip', 'aria-hidden': 'true' }, el('span', { class: 'code', text: 'E' + g + '.' + (i + 1) }), tip)));
            });
        }
        box.replaceChildren(...kids);
        requestAnimationFrame(() => box.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' }));
    }
    $('stepStrip').addEventListener('click', event => {
        const b = event.target.closest('[data-step]');
        if (!b || b.dataset.step === step && nativeMode === 'edit')
            return;
        returnStep = b.dataset.step === 'magic' ? 'magic' : '';
        driveMode('edit', b.dataset.step);
    });
    /* 黑白两套界面；隐藏界面只留地图 */
    function applyTheme(next) {
        theme = next;
        document.documentElement.dataset.theme = theme;
        try {
            (window.PlanetPreferences ?? localStorage).setItem('atlas-theme', theme);
        }
        catch (_) { }
        document.querySelector('meta[name="theme-color"]').content = theme === 'light' ? '#f3f6fb' : '#20252c';
        for (const b of document.querySelectorAll('[data-theme-toggle]')) {
            b.removeAttribute('aria-pressed');
            b.title = '界面配色 · ' + (theme === 'light' ? '切换到深色界面' : '切换到浅色界面') + '，保留底图样式';
            b.setAttribute('aria-label',b.title);
            const n = b.querySelector('.theme-name');
            if (n)
                n.textContent = theme === 'light' ? '切到深色' : '切到浅色';
        }
        if (ready)
            post({ action: 'theme', theme });
    }
    $('workspaceName').onclick=()=>{
        const name=$('workspaceName'), expand=name.getAttribute('aria-expanded')!=='true';
        name.setAttribute('aria-expanded',String(expand));
        name.textContent=expand?name.dataset.full:'…';
    };
    let keepAnnotations = false;
    $('uiAnnotations').onclick=()=>{
        keepAnnotations=!keepAnnotations;
        $('uiAnnotations').textContent=keepAnnotations?'隐藏标注':'保留标注';
        $('uiAnnotations').setAttribute('aria-pressed',String(keepAnnotations));
        if (uiHidden) post({action:'ui',hidden:true,keepAnnotations});
    };
    function setUiHidden(hidden) {
        if (hidden && (mode === 'overview' || phase() !== 'live'))
            return;
        uiHidden = hidden;
        render();
        if (ready)
            post({ action: 'ui', hidden: uiHidden, keepAnnotations });
        if (!hidden)
            $('uiHide').focus({ preventScroll: true });
        else
            $('uiShow').focus({ preventScroll: true });
    }
    document.addEventListener('click', event => { if (event.target.closest('[data-theme-toggle]'))
        applyTheme(theme === 'light' ? 'dark' : 'light'); });
    $('uiHide').addEventListener('click', () => setUiHidden(true));
    $('uiShow').addEventListener('click', () => setUiHidden(false));
    applyTheme(theme);
    function drawSearch() {
        const input = el('input', { type: 'search', id: 'searchInput', placeholder: controls?.deep ? controls.deep.label + '城市、国家或省份' : mode==='history' ? '国名、君主、在位年份或坐标' : '地名、别名或纬度, 经度', autocomplete: 'off', 'aria-label': '搜索地名', role:'combobox', 'aria-controls':'searchList', 'aria-expanded':String(!!searchRows?.length), 'aria-autocomplete':'list' });
        input.value = searchQuery;
        const box = el('label', { class: 'd-search' }, icon('i-search'), input);
        const results = el('div', { class: 'd-results', id: 'searchResults' });
        fillResults(results);
        return [box, results];
    }
    function activeSearch(scroll = false) {
        const input = $('searchInput'), list = $('searchList');
        if (!input) return;
        input.setAttribute('aria-expanded',String(!!searchRows?.length));
        input.removeAttribute('aria-activedescendant');
        if (!list || !searchRows?.length) return;
        const item = list.children[searchPosition];
        for (const row of list.children) row.setAttribute('aria-selected',String(row===item));
        if (item) {
            input.setAttribute('aria-activedescendant',item.id);
            if (scroll) item.scrollIntoView({block:'nearest'});
        }
    }
    function fillResults(box) {
        const note = text=>el('p',{class:'d-empty',role:'status',text});
        if (!searchQuery) return box.replaceChildren(note(controls?.deep ? '搜索当前空间层，切回地表可搜索坐标。'
            : '支持原名、别名与坐标，如 30°N, 120°E。上下键选择，回车定位。'));
        if (!world || job || progress.active) return box.replaceChildren(note('正在载入世界，稍后显示搜索结果。'));
        if (!searchRows) return box.replaceChildren(note('检索中…'));
        const filter = el('select',{'aria-label':'搜索分类',id:'searchGroup'},el('option',{value:'',text:'全部分类'}));
        for (const group of new Set([...Object.keys(searchCounts),searchGroup].filter(Boolean))) {
            filter.append(el('option',{value:group,text:group+' '+(searchCounts[group]||0)}));
        }
        filter.value = searchGroup;
        filter.hidden = filter.options.length<2;
        filter.onchange = ()=>{
            searchGroup = filter.value;
            searchLimit = 20;
            querySearch();
            $('searchInput')?.focus();
        };
        const bar = el('div',{class:'d-found'},filter,
            el('span',{role:'status',text:'显示 '+searchRows.length+' / '+searchTotal+' 项'}));
        const list = el('div',{role:'listbox', id:'searchList','aria-label':'匹配结果'});
        searchRows.forEach((row,i) => list.append(el('button', {
            type:'button',class:'d-row',role:'option',id:'placeOpt'+i,'aria-selected':String(i===searchPosition),
            data:{result:row.key},title:row.name+' · '+row.kind
        },el('span',{text:row.name}),el('small',{text:row.kind}))));
        box.replaceChildren(bar);
        if (searchReload) box.append(note('时间、图层或名称发生变化。已重新查询，请重新选择。'));
        if (!searchRows.length) box.append(note(searchNotice||'没有匹配的结果。试试简称、原名或其他分类，也可切换空间层。'));
        box.append(list);
        if (searchRows.length<searchTotal) box.append(el('button',{type:'button',class:'key key-line wide',data:{morePlaces:'1'}},'再显示 '+Math.min(20,searchTotal-searchRows.length)+' 项'));
    }
    function drawArchive() {
        const list = el('div', { class: 'd-list' });
        renderRecords(list, false);
        const busy = !!job || progress.active;
        const actions = el('div', { class: 'd-actions' }, el('button', { type: 'button', class: 'key key-build wide', data: { home: 'create' }, disabled: busy }, '＋ 创建世界'), el('button', { type: 'button', class: 'key key-line', data: { home: 'import' }, disabled: busy }, '导入存档'), el('button', { type: 'button', class: 'key key-line', data: { home: 'export' }, disabled: !world || busy }, '导出当前'), el('button', { type: 'button', class: 'key key-line wide', data: { home: 'storage' }, disabled: busy }, '存储与缓存'));
        return [sec('A1', '已保存的世界', list), actions];
    }
    /* ---------- 加载：逐步记录真实的推演阶段与用时 ---------- */
    const boot = { shown: false, last: '', t0: 0, stepT: 0, n: 0, timer: 0 };
    function renderBoot(state) {
        const show = state === 'busy';
        if (show && !boot.shown)
            startBoot();
        if (!show && boot.shown)
            stopBoot();
        if (!show && !progress.active || !progress.active && job?.started && boot.last) return;
        $('bootTask').textContent = [progress.kind, progress.snapshot].filter(Boolean).join(' · ');
        $('stopGeneration').hidden = !progress.active || !progress.cancelMode;
        $('stopGeneration').textContent = progress.cancelMode === 'edit' ? '取消推演并保留设定' : '取消打开';
        const stage = progress.active && progress.stage ? progress.stage : ready ? '正在打开世界' : '正在载入地图引擎';
        const percent = progress.active ? Math.max(0, Math.min(100, progress.percent | 0)) : 0;
        $('bootStage').textContent = stage;
        $('bootPercent').textContent = String(percent);
        $('bootFill').style.width = percent + '%';
        $('bootFill').parentElement.classList.toggle('wait', !progress.active);
        const target = job?.action === 'open' ? records.find(r => r.key === job.fields.key) : job ? null : world;
        $('bootWorld').textContent = progress.name || target?.name || '正在准备';
        const seed = progress.seed ?? target?.seed;
        $('bootSeed').textContent = seed != null && seed !== '' ? 'SEED ' + seed : '';
        if (stage !== boot.last) {
            logStage(stage);
            boot.last = stage;
        }
    }
    function clockText(ms) {
        const s = ms / 1000;
        const seconds = android ? pad(Math.floor(s % 60)) : (s % 60).toFixed(1).padStart(4, '0');
        return pad(Math.floor(s / 60)) + ':' + seconds;
    }
    function logStage(stage) {
        const log = $('bootLog');
        const now = performance.now();
        const prev = log.querySelector('li.run');
        if (prev) {
            prev.classList.replace('run', 'ok');
            prev.querySelector('.s').textContent = '完成';
            prev.querySelector('.t').textContent = ((now - boot.stepT) / 1000).toFixed(1) + 's';
        }
        boot.stepT = now;
        boot.n += 1;
        log.append(el('li', { class: 'run' }, el('span', { class: 'n', text: pad(boot.n) }), el('span', { text: stage }), el('span', { class: 't', text: '' }), el('span', { class: 's', text: '进行中' })));
        while (log.children.length > 12)
            log.firstElementChild.remove();
        $('bootPost').textContent = 'STEP ' + pad(boot.n);
    }
    function startBoot() {
        boot.shown = true;
        if (!progress.task || progress.task !== boot.task) {
            boot.last = '';
            boot.n = 0;
            boot.t0 = boot.stepT = performance.now();
            $('bootLog').replaceChildren();
        }
        const node = $('boot');
        node.classList.remove('off');
        node.hidden = false;
        $('bootTime').textContent = clockText(performance.now() - boot.t0);
        syncBootClock();
    }
    function stopBoot() {
        boot.shown = false;
        syncBootClock();
        const prev = $('bootLog').querySelector('li.run');
        if (prev && !progress.active) {
            prev.classList.replace('run', 'ok');
            prev.querySelector('.s').textContent = '完成';
        }
        const node = $('boot');
        if (reduced) {
            node.hidden = true;
            return;
        }
        node.classList.add('off');
        setTimeout(() => { if (!boot.shown) {
            node.hidden = true;
            node.classList.remove('off');
        } }, 470);
    }
    function syncBootClock() {
        clearInterval(boot.timer);
        if ((!boot.shown && !progress.active) || document.hidden) return;
        const update = () => {
            const now = performance.now();
            if (!boot.shown && !progress.active) { clearInterval(boot.timer); return; }
            const time = clockText(now - boot.t0);
            if (mode === 'overview' && progress.active) {
                $('worldGrid').textContent = time;
                return;
            }
            $('bootTime').textContent = time;
            const idle = Math.floor((now - lastSignal) / 1000);
            $('bootActivity').textContent = !progress.active ? '正在连接本机引擎' : idle < 2 ? '刚收到进展' : '上次进展 ' + idle + ' 秒前' + (idle >= 60 ? ' · 等待新消息' : '');
        };
        update();
        boot.timer = setInterval(update, android || !boot.shown ? 1000 : 250);
    }
    /* ---------- 导航 ---------- */
    const wait = ms => ms ? new Promise(r => setTimeout(r, ms)) : Promise.resolve();
    /* 闸门：两扇门合拢，门缝里写着要去的工作区，工作区在门后切换 */
    const gateNames = { overview: ['00', '总览', 'Overview'], map: ['01', '地图', 'Survey'], history: ['02', '历史', 'Chrono'], edit: ['03', '编辑', 'Build'] };
    /* 闸门颜色直接取样式表里的任务色，黑白两版各自对得上 */
    const gateVar = { overview: '--ink', map: '--survey', history: '--chrono', edit: '--build' };
    async function gateClose(next) {
        const g = $('gate');
        g.style.setProperty('--g', `var(${gateVar[next]})`);
        $('gateNo').textContent = gateNames[next][0];
        $('gateName').textContent = gateNames[next][1];
        $('gateEn').textContent = gateNames[next][2];
        if (reduced)
            return;
        g.classList.remove('opening');
        g.classList.add('shut');
        await wait(motion.gateClose);
    }
    let gateOpening = null;
    function gateOpen() {
        if (gateOpening)
            return gateOpening;
        const g = $('gate');
        gateOpening = (async () => {
            g.classList.add('opening');
            g.classList.remove('shut');
            await wait(motion.gateOpen);
            g.classList.remove('opening');
        })();
        gateOpening.then(() => { gateOpening = null; }, () => { gateOpening = null; });
        return gateOpening;
    }
    function setWorkspace(next) {
        const changed = next !== mode;
        if (changed && uiHidden) {
            uiHidden = false;
            if (ready)
                post({ action: 'ui', hidden: false });
        }
        if (changed) {
            drawerOpen = false;
            returnStep = '';
            shell.removeAttribute('data-editor-modal');
        }
        mode = next;
        render();
        if (next !== 'overview')
            renderDrawer(changed);
        if (next === 'edit' && changed)
            requestAnimationFrame(() => post({ action: 'editor-layout' }));
    }
    async function driveMode(target = mode, requestedStep) {
        const id = ++navigation;
        if (!world && !draft || job || progress.active)
            return;
        const fields = target === 'overview' ? { action: 'suspend' }
            : target === 'map' ? { action: 'mode', mode: 'map', topicKey: controls?.deep ? undefined : topic, season }
                : target === 'edit' ? { action: 'mode', mode: 'edit', step: requestedStep }
                    : { action: 'mode', mode: 'history' };
        navigating = true;
        try {
            await command(fields);
            return id === navigation && !(target === 'history' && world?.hasHistory === false);
        }
        catch (error) {
            if (id === navigation)
                toast(error.message);
            return false;
        }
        finally {
            if (id === navigation)
                navigating = false;
        }
    }
    function navigate(next) {
        // 推演失败后回到总览：把这次没跑完的推演放下（引擎那边也收起失败卡），首页恢复可用
        if (next === 'overview' && failure) {
            if (progress.unload) world = null;
            progress = {active:false};
            failure = null;
            job = null;
            post({ action: 'dismiss' });
            setWorkspace('overview');
            refreshHomeInfo();
            return;
        }
        if (isWizard()) {
            pendingNav = next;
            post({ action: 'cancel' });
            return;
        }
        if (sheet)
            closeSheet();
        if (gateBusy)
            return;
        if (job && !failure) {
            job.destination = next;
            if (next === 'overview') {
                setWorkspace(next);
                refreshHomeInfo();
            }
            else if (mode === 'overview')
                setWorkspace('map');
            return;
        }
        // 引擎自己开始的推演（例如首页的「进入地图」）：没有 job，进度已经在跑，直接切去看进度
        if (progress.active && mode === 'overview' && (next === 'map' || next === 'history')) {
            setWorkspace(next);
            return;
        }
        if (next === mode) {
            if (next !== 'overview' && next !== 'edit')
                setDrawer(!drawerOpen);
            return;
        }
        if (draft && (next === 'map' || next === 'history')) {
            toast('请先生成这个草稿的世界，或返回总览保存草稿。');
            return;
        }
        if ((world || draft) && !job && !progress.active && !failure) {
            gated(next);
            return;
        }
        if (next === 'overview') {
            setWorkspace(next);
            refreshHomeInfo();
            return;
        }
        if (!world && !draft && !job && !failure) {
            const latest = latestRecord();
            if (latest)
                begin({ action: 'open', key: latest.key }, next);
            else
                toast(ready ? '请先从总览创建、导入世界，或打开创作草稿。' : '正在读取本机存档，请稍候。');
        }
    }
    async function gated(next) {
        gateBusy = true;
        try {
            await gateClose(next);
            const hadActiveEditor = nativeMode === 'edit';
            if (next === 'overview') {
                if ((nativeMode !== 'map' || controls?.tools?.globe) && !await driveMode('overview'))
                    return;
                draft = null;
                setWorkspace(next);
                refreshHomeInfo();
                await wait(motion.workspaceSlide);
            }
            else if (next === 'edit' || hadActiveEditor) {
                /* 进出编辑器要在引擎里搬整张地形与人文图层，前后要几秒：这期间门就是加载页（扫描线），
                   引擎备好后轨道竖条再扫过去，然后开门；开关不会卡在半途。 */
                $('gate').classList.add('loading');
                const done = await driveMode(next);
                $('gate').classList.remove('loading');
                if (done) {
                    setWorkspace(next);
                    await wait(motion.workspaceSlide);
                }
            }
            else {
                if (await driveMode(next))
                    setWorkspace(next);
                await wait(motion.workspaceSlide);
            }
        }
        finally {
            gateBusy = false;
            $('gate').classList.remove('loading');
            gateOpen();
            render();
        }
    }
    function openTab(tab) {
        if (mode === 'overview') {
            if (tab === 'search' || tab === 'archive') {
                tabs.map = tab;
                navigate('map');
                drawerOpen = true;
                render();
                renderDrawer(true);
            }
            return;
        }
        const fresh = !drawerOpen || tabs[mode] !== tab;
        if (MODES[mode].tabs.some(([k]) => k === tab))
            tabs[mode] = tab;
        drawerOpen = true;
        render();
        renderDrawer(fresh);
        if (tab==='search' && searchQuery) querySearch();
    }
    function setDrawer(open) {
        const restoring = !open && $('drawer').contains(document.activeElement);
        drawerOpen = open;
        render();
        if (open) renderDrawer(true);
        else if (restoring) keyboardDrawerOrigin()?.focus({ preventScroll: true });
    }
    function jobFailure(operation, message, context) {
        if (!operation)
            return;
        if (mode === 'overview' && context === 'generation') {
            job = null;
            setWorkspace('map');
            failure = { message, context, fields: operation.fields, destination: 'map' };
            render();
            return;
        }
        if (job !== operation)
            return;
        if ((world || draft || operation.action === 'create' || operation.action === 'import') &&
            (!operation.started || operation.action === 'import') && context !== 'boot' && context !== 'generation') {
            job = null;
            failure = null;
            setWorkspace(operation.previous);
            toast(message);
            return;
        }
        failure = { message, context, fields: operation.fields, destination: operation.destination };
        render();
    }
    function begin(fields, destination = 'map') {
        if (job)
            return;
        if (sheet)
            closeSheet();
        boot.last = '';
        const op = { fields, action: fields.action, previous: mode, destination, started: false, incoming: null };
        job = op;
        failure = null;
        progress = { active: false };
        setWorkspace('map');
        command(fields).catch(error => jobFailure(op, error.message, ready ? 'command' : 'boot'));
    }
    async function acceptWorld(data) {
        if (!job && dropped.has(data.key))
            return;
        dropped.delete(data.key);
        if (job?.action === 'open' && job.fields.key !== data.key)
            return;
        if ((job?.action === 'create' || job?.action === 'import') && !job.started)
            return;
        // Engine-initiated opens have no shell job. Consume their intent
        // once; later preview/rename notifications must not dismiss tools.
        const generated = enterGeneratedMap && !progress.active && mode === 'map' && nativeMode === 'map';
        if (!progress.active) enterGeneratedMap = false;
        const destination = job?.destination ?? (generated ? 'map' : null);
        world = data;
        job = null;
        failure = null;
        render();
        if (mode !== 'overview')
            renderDrawer();
        if (destination && await driveMode(destination))
            setWorkspace(destination);
        if (searchQuery)
            querySearch();
    }
    /* ---------- 首页：库与草稿以整页方式展开 ---------- */
    function openSheet(target, key) {
        if (job || progress.active) {
            toast('请等本次推演完成。');
            return;
        }
        ensureEngine().then(() => {
            sheet = true;
            render();
            return command({ action: 'sheet', target, key });
        }).catch(error => { sheet = false; render(); toast(error.message); });
    }
    function closeSheet() { if (!sheet)
        return; sheet = false; if (ready) post({ action: 'closeSheets' }); render(); refreshHomeInfo(); }
    function refreshHomeInfo() { if (ready)
        post({ action: 'homeinfo' }); }
    /* ---------- 搜索 ---------- */
    function querySearch(append=false, expired=false) {
        const generation = ++searchGeneration;
        searchReload = expired;
        if (!append) {
            searchRows = null;
            searchPosition = 0;
            const box = $('searchResults');
            if (box) fillResults(box);
            activeSearch();
        }
        if (searchQuery && world && !job && !progress.active)
            post({action:'search',query:searchQuery,group:searchGroup,limit:searchLimit,generation});
    }
    function visitSearch(key) {
        post({action:'locate',query:searchQuery,key,generation:searchGeneration});
    }
    function shortcuts(key, fromEngine = false) {
        if (shell.hasAttribute('data-editor-modal') || shell.hasAttribute('data-engine-dialog'))
            return;
        if (key === 'search' && mode !== 'edit' && !uiHidden)
            openTab('search');
        if (key === 'escape' && uiHidden) {
            setUiHidden(false);
            return;
        }
        if (key === 'escape') {
            if (sheet)
                return;
            if (!fromEngine && mode === 'history' && (!drawerOpen || tabs.history === 'history'))
                post({ action: 'close-history-panel' });
            else if (mode !== 'overview' && drawerOpen)
                setDrawer(false);
            else if (!fromEngine && mode === 'map')
                post({ action: 'close-map-panel' });
        }
    }
    /* ---------- 消息 ---------- */
    window.addEventListener('message', event => {
        const msg = event.data;
        if (event.origin !== location.origin || event.source !== engine.contentWindow || msg?.channel !== channel)
            return;
        if (msg.type === 'ready') {
            ready = true;
            bootFailed = false;
            clearTimeout(bootTimer);
            bootResolve?.();
            post({ action: 'theme', theme });
            post({ action: 'ui', hidden: uiHidden, keepAnnotations });
            render();
            refreshHomeInfo();
        }
        else if (msg.type === 'ack' || (msg.type === 'error' && requests.has(msg.requestId))) {
            const request = requests.get(msg.requestId);
            requests.delete(msg.requestId);
            if (msg.type === 'error')
                request?.reject(new Error(msg.message));
            else
                request?.resolve(msg.cleanup);
        }
        else if (msg.type === 'worlds') {
            const before = new Set(records.map(r => r.key));
            records = msg.worlds;
            /* 正在看的世界的存档被删掉了：首页不再挂着它 */
            if (world && !job && !progress.active && before.has(world.key) && !records.some(r => r.key === world.key)) {
                dropped.add(world.key);
                world = null;
            }
            render();
            if (mode !== 'overview' && tabs[mode] === 'archive')
                renderDrawer();
        }
        else if (msg.type === 'homeinfo') {
            homeInfo = msg.info;
            renderHome();
        }
        else if (msg.type === 'controls') {
            const nextOverlays = msg.controls.seasonOverlays, previousOverlays = controls?.seasonOverlays;
            const seasonOverlaysChanged = nextOverlays?.length !== previousOverlays?.length || nextOverlays?.some(({ key, on }, i) => key !== previousOverlays?.[i]?.key || on !== previousOverlays?.[i]?.on);
            const magicChanged = JSON.stringify(controls?.magic) !== JSON.stringify(msg.controls.magic);
            const deepChanged = JSON.stringify(controls?.deep) !== JSON.stringify(msg.controls.deep);
            const oldTools = controls?.tools;
            controls = msg.controls;
            if (deepChanged) renderStatus();
            if (deepChanged && $('searchInput')) {
                $('searchInput').placeholder = controls.deep ? controls.deep.label + '城市、国家或省份' : '城市、国家、省份或地貌';
                querySearch();
            }
            if (!controls.magic && topic === 'magic') topic = 'terrain';
            shell.toggleAttribute('data-globe', !!controls.tools?.globe);
            shell.toggleAttribute('data-map-panel', !!controls.tools?.panel);
            shell.toggleAttribute('data-engine-dialog', !!controls.tools?.dialog);
            syncPanelKeyboard(oldTools, controls.tools);
            shell.toggleAttribute('data-aux-open', !!controls.tools?.layers); // 辅助图层面板开着时，「标签」拉手让到面板右边，不压住面板
            if (controls.compo && !compoDragging) {
                const c = controls.compo, changed = !compoState || compoState.hum !== c.hum || Math.abs(compoState.humA - c.humA) > 0.005;
                compoState = { hum: c.hum, humA: c.humA };
                if (changed && mode === 'map' && tabs.map === 'topics' && topic === 'compo')
                    renderDrawer();
            }
            renderStrip();
            const rollKey = JSON.stringify(controls.rolls || null), rollsChanged = rollKey !== lastRolls;
            lastRolls = rollKey;
            if (mode !== 'overview' && (['tools', 'history', 'steps'].includes(tabs[mode]) || mode === 'map' && tabs.map === 'topics' && (oldTools?.globe !== controls.tools?.globe || deepChanged || magicChanged || rollsChanged || (seasonal() || topic === 'koppen') && seasonOverlaysChanged)))
                renderDrawer();
        }
        else if (msg.type === 'evidence') {
            evidenceOpen = !!msg.open;
            const pull=$('tagPull'), label=msg.scope ? (msg.scope==='city' ? '城市标签' : '实景标签') : '标签与图钉';
            pull.setAttribute('aria-pressed',String(evidenceOpen));
            pull.toggleAttribute('data-local',!!msg.scope);
            evidenceHidden = !!msg.hidden;
            evidenceCount = msg.count || 0;
            const scope = msg.scope === 'city' ? '本城' : '实景';
            const counts = msg.scope ? scope + ' ' + evidenceCount + ' 条 / 世界 ' + (msg.worldCount ?? 0) + ' 条' : '世界 ' + evidenceCount + ' 条';
            pull.firstElementChild.textContent = msg.scope ? counts : '标签 · ' + counts;
            pull.title = label + (msg.scope ? ' · ' + msg.place : '') + ' · ' + counts;
            pull.setAttribute('aria-label', pull.title);
            const eye = $('tagEye');
            eye.hidden = !evidenceHidden && !evidenceCount;
            eye.setAttribute('aria-pressed', String(evidenceHidden));
            eye.querySelector('use').setAttribute('href', evidenceHidden ? '#i-eye-off' : '#i-eye');
            eye.querySelector('span').textContent = evidenceHidden ? '显示标签' : '隐藏标签';
            eye.title = (evidenceHidden ? '显示' : '隐藏') + (msg.scope ? msg.place+'的标签' : '世界地图的标签');
            eye.setAttribute('aria-label', eye.title + ' · ' + evidenceCount + ' 条');
        }
        else if (msg.type === 'editor-prompt') {
            if (mode === 'edit') {
                shell.toggleAttribute('data-editor-modal', msg.open);
                if (!msg.open && returnStep) {
                    const stepKey = returnStep;
                    returnStep = '';
                    requestAnimationFrame(() => $('stepStrip').querySelector('[data-step="' + stepKey + '"]')?.focus({ preventScroll: true }));
                }
            }
            if (msg.open && gateBusy)
                gateOpen();
            if (mode === 'overview') {
                sheet = msg.open;
                render();
            }
        }
        else if (msg.type === 'wizard-library') {
            $('wizardExit').style.display=msg.open?'none':'';
        }
        else if (msg.type === 'sheet') {
            if (!msg.open)
                closeSheet();
        }
        else if (msg.type === 'world') {
            if (progress.active && job)
                job.incoming = msg.world;
            else
                acceptWorld(msg.world);
        }
        else if (msg.type === 'progress') {
            const startedInEngine = msg.active && !progress.active && !job;
            progress = msg;
            lastSignal = performance.now();
            if (msg.active && msg.task && boot.task !== msg.task) {
                boot.task = msg.task;
                boot.t0 = boot.stepT = lastSignal;
                boot.last = '';
                boot.n = 0;
                $('bootLog').replaceChildren();
                syncBootClock();
            }
            if (startedInEngine) {
                enterGeneratedMap = nativeMode === 'map' && (mode === 'overview' || !world);
                sheet = false;
                draft = null;
                setWorkspace('map');
            }
            if (msg.active && job)
                job.started = true;
            if (!msg.active && job?.incoming)
                acceptWorld(job.incoming);
            else
                render();
        }
        else if (msg.type === 'stopped') {
            enterGeneratedMap = false;
            if (msg.unloaded) world = null;
            failure = null;
            progress = { active: false };
            job = msg.edit ? { previous: 'overview', destination: 'map', action: 'create', fields: { action: 'create' }, started: false } : null;
            setWorkspace(msg.edit ? 'map' : msg.editor ? 'edit' : world ? 'map' : 'overview');
            if (!msg.edit && !msg.editor && !world) refreshHomeInfo();
        }
        else if (msg.type === 'cancel') {
            if (job && job.action === msg.action) {
                const previous = job.previous;
                job = null;
                failure = null;
                setWorkspace(previous);
                if (world && previous !== 'overview')
                    driveMode();
                if (pendingNav) {
                    const n = pendingNav;
                    pendingNav = null;
                    if (n !== mode)
                        navigate(n);
                }
            }
        }
        else if (msg.type === 'mode') {
            const enteringEditor = nativeMode !== 'edit' && msg.mode === 'edit';
            nativeMode = msg.mode;
            if (msg.step && steps[msg.step])
                step = msg.step;
            if (msg.mode === 'edit')
                draft = msg.draft;
            if (job?.action === 'create' && draft && msg.mode === 'edit' && !progress.active) {
                job = null;
                setWorkspace('edit');
                return;
            }
            if (enteringEditor && !job && !navigating && (sheet || mode === 'overview')) {
                sheet = false;
                setWorkspace('edit');
                return;
            }
            if (job || navigating || mode === 'overview') {
                if (msg.mode === 'edit' && mode === 'edit') {
                    render();
                    renderDrawer();
                }
                return;
            }
            if (draft && msg.mode === 'map') {
                draft = null;
                setWorkspace(progress.active ? 'map' : 'overview');
                refreshHomeInfo();
                return;
            }
            if (msg.mode === 'map' && topics[msg.topicKey])
                topic = msg.topicKey;
            if (Number.isInteger(msg.season))
                season = msg.season;
            if (world || draft) {
                setWorkspace(msg.mode);
                renderDrawer();
            }
        }
        else if (msg.type === 'results') {
            if (msg.query === searchQuery && msg.generation === searchGeneration) {
                searchRows = msg.results;
                searchTotal = msg.total;
                searchNotice = msg.notice;
                searchCounts = msg.counts;
                searchPosition = Math.max(0,Math.min(searchPosition,searchRows.length-1));
                const box = $('searchResults');
                if (box) {
                    const more = document.activeElement?.dataset.morePlaces;
                    fillResults(box);
                    activeSearch(!!more);
                    if (more) $('searchInput')?.focus({preventScroll:true});
                }
            }
        }
        else if (msg.type==='searchExpired' && msg.generation===searchGeneration) querySearch(false,true);
        else if (msg.type==='located' && msg.generation===searchGeneration) {
            if (tabs[mode]==='search') setDrawer(false);
            const doc = engine.contentDocument;
            const target = doc?.querySelector('#infoPanel:not([hidden]) [data-close], #tlFocus:not([hidden]) button:not(:disabled)');
            (target || doc?.getElementById('map') || engine).focus({preventScroll:true});
        }
        else if (msg.type === 'shortcut') {
            shortcuts(msg.key, true);
        }
        else if (msg.type === 'error') {
            if (msg.context === 'boot')
                failBoot(msg.message);
            else if (msg.context === 'generation') {
                if (!job)
                    job = { fields: { action: 'retry' }, action: 'retry', previous: mode, started: true };
                jobFailure(job, msg.message, 'generation');
            }
            else if (job && !progress.active)
                jobFailure(job, msg.message, 'command');
            else
                toast(msg.message);
        }
    });
    /* ---------- 交互 ---------- */
    $('rails').addEventListener('click', event => {
        const rail = event.target.closest('[data-mode]');
        if (!rail)
            return;
        navigate(rail.dataset.mode);
    });
    document.addEventListener('click', event => {
        const go = event.target.closest('[data-go]');
        if (go) {
            if (go.dataset.go === 'create')
                begin({ action: 'create' });
            else
                navigate(go.dataset.go);
            return;
        }
        const tab = event.target.closest('#spine [data-tab]');
        if (tab) {
            if (drawerOpen && tabs[mode] === tab.dataset.tab)
                setDrawer(false);
            else
                openTab(tab.dataset.tab);
            return;
        }
        const sh = event.target.closest('[data-sheet]');
        if (sh) {
            openSheet(sh.dataset.sheet);
            return;
        }
        const open = event.target.closest('button[data-world]');
        if (open && !open.disabled) {
            const key = open.dataset.world;
            if (world?.key === key)
                navigate(mode === 'overview' ? 'map' : mode);
            else
                begin({ action: 'open', key });
            return;
        }
        const op = event.target.closest('button[data-op]');
        if (op) {
            if (op.dataset.op === 'settings')
                openSheet('settings', op.dataset.key);
            else
                issue({ action: 'record', op: op.dataset.op, key: op.dataset.key });
            return;
        }
        const home = event.target.closest('[data-home]');
        if (home) {
            if (home.dataset.home === 'create')
                begin({ action: 'create' });
            if (home.dataset.home === 'import')
                $('worldFile').click();
            if (home.dataset.home === 'export' && world)
                issue({ action: 'export' });
            if (home.dataset.home === 'storage')
                openStorageDialog();
        }
    });
    $('drawerFold').addEventListener('click', () => setDrawer(false));
    $('scrim').addEventListener('click', () => setDrawer(false));
    $('wizardExit').addEventListener('click', () => { pendingNav = 'overview'; post({ action: 'cancel' }); });
    $('drawerPull').addEventListener('click', () => setDrawer(true));
    $('tagPull').addEventListener('click', () => {
        if (!ready) return;
        if (drawerOpen) setDrawer(false);
        post({ action: 'evidence', open: !evidenceOpen });
    });
    $('tagEye').addEventListener('click', () => { if (ready)
        post({ action: 'evidence-hidden', hidden: !evidenceHidden }); });
    $('drawerTabs').addEventListener('click', event => {
        const b = event.target.closest('[data-tab]');
        if (b) {
            const fresh = tabs[mode] !== b.dataset.tab;
            tabs[mode] = b.dataset.tab;
            render();
            renderDrawer(fresh);
        }
    });
    $('drawerBody').addEventListener('click', event => {
        const rb = event.target.closest('[data-roll]');
        if (rb) {
            event.stopPropagation();
            if (!world || job)
                return;
            const r = controls?.rolls?.[rb.dataset.roll];
            if (r?.locked) return toast(r.note || '这张图已保护，不能单独重摇。');
            issue({ action: 'roll', topicKey: rb.dataset.roll });
            if (narrow())
                setDrawer(false);
            return;
        }
        const b = event.target.closest('button');
        if (!b)
            return;
        const d = b.dataset;
        if (d.group) {
            const section = $('topicSection' + d.group);
            if (section) section.scrollIntoView({ block: 'start' });
            if (event.detail === 0) section?.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
            return;
        }
        if (d.view || d.tool === 'globe') {
            if (!world || job) return;
            issue({ action: 'map-view', view: d.view || (controls?.tools?.globe ? 'flat' : 'planet') });
            setDrawer(false);
            return;
        }
        if (d.topic && controls?.deep) {
            issue({ action: 'press', target: 'deep', key: 'topic:' + d.topic });
            if (narrow()) setDrawer(false);
        }
        else if (d.topic) {
            topic = d.topic;
            render();
            renderDrawer();
            if (topic === 'magic' && !narrow())
                $('drawerBody').querySelector('.magic-panel')?.scrollIntoView({block:'nearest'});
            if (!narrow() && (topic === 'compo' || (seasonal() && topic !== 'magic'))) {
                const section = $(topic === 'compo' ? 'topicSectionA' : 'topicSectionC');
                section?.nextElementSibling?.scrollIntoView({ block: 'nearest' });
            }
            driveMode();
            if (narrow())
                setDrawer(false);
        }
        else if (d.season) {
            season = Number(d.season);
            render();
            renderDrawer();
            driveMode();
        }
        else if (d.magic) {
            issue({ action: 'press', target: 'magic', key: d.magic });
            if (narrow() && d.magic.startsWith('visit:')) setDrawer(false);
        }
        else if (d.seasonOverlay)
            issue({ action: 'press', target: 'season-overlay', key: d.seasonOverlay });
        else if (d.hum || d.humToggle) {
            if (!world || job)
                return;
            clearTimeout(compoTimer);
            const old = compoState || { hum: 'country', humA: 0 };
            const humA = d.humToggle ? (old.humA > 0 ? 0 : compoLast) : old.humA;
            compoState = { hum: d.hum || old.hum, humA };
            renderDrawer();
            issue({ action: 'compo', hum: compoState.hum, humA: compoState.humA });
        }
        else if (d.step)
            driveMode('edit', d.step);
        else if (d.tool) {
            if (!world || job) {
                toast('地图就绪后可使用工具。');
                return;
            }
            issue({ action: 'tool', tool: d.tool });
            if (d.tool === 'inscribe')
                setTimeout(() => { try { engine.contentWindow?.focus?.(); } catch (_) { } }, 60);
            setDrawer(false);
        }
        else if (d.act) {
            if (!world || job)
                return;
            setDrawer(false);
            issue({ action: 'act', act: d.act });
        }
        else if (d.deep) {
            issue({ action: 'press', target: 'deep', key: d.deep });
            if (narrow()) setDrawer(false);
        }
        else if (d.hlayer)
            issue({ action: 'press', target: 'hlayer', key: d.hlayer });
        else if (d.htool) {
            if (d.htool === 'tlWonders') setDrawer(false);
            issue({ action: 'press', target: 'htool', key: d.htool });
        }
        else if (d.morePlaces) {
            searchPosition = searchRows.length;
            searchLimit += 20;
            querySearch(true);
        }
        else if (d.result) visitSearch(d.result);
    });
    $('drawerBody').addEventListener('pointerdown', event => { if (event.target.id === 'cmHumA')
        compoDragging = true; });
    addEventListener('pointerup', () => { compoDragging = false; });
    $('drawerBody').addEventListener('input', event => {
        if (event.target.id === 'cmHumA') {
            const v = Number(event.target.value) / 100;
            if (v > 0) compoLast = v;
            const toggle = $('cmHumToggle');
            if (toggle) toggle.textContent = compoVisibility(v);
            compoState = { hum: compoState?.hum || 'country', humA: v };
            const p = $('cmHumPct');
            if (p)
                p.textContent = event.target.value + '%';
            clearTimeout(compoTimer);
            compoTimer = setTimeout(() => { if (world && !job)
                issue({ action: 'compo', humA: v }); }, 120);
            return;
        }
        if (event.target.id !== 'searchInput')
            return;
        searchQuery = event.target.value.trim();
        searchLimit = 20;
        searchGroup = '';
        if (!event.isComposing) querySearch();
    });
    $('drawerBody').addEventListener('compositionend',event=>{
        if (event.target.id==='searchInput') event.target.dispatchEvent(new Event('input',{bubbles:true}));
    });
    $('importWorld').addEventListener('click', () => $('worldFile').click());
    for (const b of document.querySelectorAll('[data-create]'))
        b.addEventListener('click', () => begin({ action: 'create', source: b.dataset.create }));
    $('homeDrafts').addEventListener('click', () => openSheet('drafts'));
    $('exportCurrent').addEventListener('click', () => { if (world)
        issue({ action: 'export' }); });
    $('worldFile').addEventListener('change', () => {
        const input = $('worldFile');
        const file = input.files[0];
        input.value = '';
        if (file)
            begin({ action: 'import', file });
    });
    if (android) {
        window.__androidBack = () => {
            const stDlg = $('storageDlg');
            if (stDlg?.open) {
                if (!storageBusy) stDlg.close();
                return true;
            }
            if (uiHidden) {
                setUiHidden(false);
                return true;
            }
            if (isWizard()) {
                navigate('overview');
                return true;
            }
            if (gateBusy || job || progress.active)
                return true;
            if (sheet && engine.contentWindow?.__androidBack?.())
                return true;
            if (sheet) {
                closeSheet();
                return true;
            }
            if ((mode === 'map' || mode === 'history') && drawerOpen && narrow()) {
                setDrawer(false);
                return true;
            }
            if (mode === 'overview')
                return false;
            if (!draft && engine.contentWindow?.__androidBack?.(mode === 'history'))
                return true;
            if (mode === 'edit' && engine.contentWindow?.__atlasCloseEditorPanel?.())
                return true;
            navigate('overview');
            return true;
        };
    }
    document.addEventListener('keydown', event => {
        if (event.isComposing || shell.hasAttribute('data-editor-modal') || shell.hasAttribute('data-engine-dialog'))
            return;
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
            event.preventDefault();
            shortcuts('search');
            return;
        }
        if (event.target.id==='searchInput') {
            if (event.key==='Escape' && searchQuery) {
                event.preventDefault();
                event.target.value = '';
                event.target.dispatchEvent(new Event('input',{bubbles:true}));
                return;
            }
            if (searchRows?.length && (event.key==='ArrowDown'||event.key==='ArrowUp')) {
                event.preventDefault();
                searchPosition = (searchPosition+(event.key==='ArrowDown'?1:-1)+searchRows.length)%searchRows.length;
                activeSearch(true);
                return;
            }
            if (event.key==='Enter' && event.keyCode!==229 && searchRows?.[searchPosition]) {
                event.preventDefault();
                visitSearch(searchRows[searchPosition].key);
                return;
            }
        }
        if (event.key === 'Escape') {
            if (!event.repeat && !event.defaultPrevented) shortcuts('escape');
            return;
        }
        const ae = document.activeElement;
        if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT' || ae.isContentEditable))
            return;
        if (ready && world && !job && mode === 'map') {
            const k = event.key.toLowerCase();
            if ((event.ctrlKey || event.metaKey) && k === 'z') {
                event.preventDefault();
                post({ action: 'key-action', op: event.shiftKey ? 'redo' : 'undo' });
            }
            else if ((event.ctrlKey || event.metaKey) && k === 'y') {
                event.preventDefault();
                post({ action: 'key-action', op: 'redo' });
            }
            else if (event.key === 'Delete' || event.key === 'Backspace') {
                event.preventDefault();
                post({ action: 'key-action', op: 'delete' });
            }
        }
    });
    $('stopGeneration').addEventListener('click', () => {
        command({ action: 'stopGeneration', task: progress.task }).catch(error => toast(error.message));
    });
    $('resumeFailed').addEventListener('click', () => command({action: 'resumeFailed'}).catch(error => toast(error.message)));
    $('copyFailure').addEventListener('click', async () => {
        const details = $('failure').querySelector('p');
        try {
            await navigator.clipboard.writeText([location.origin, progress.kind, details.textContent].filter(Boolean).join(' · '));
            toast('已复制诊断');
        } catch {
            const range = document.createRange();
            range.selectNodeContents(details);
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
            toast('诊断已选中，按 Ctrl+C 复制');
        }
    });
    $('retry').addEventListener('click', () => {
        if (!failure)
            return;
        const prevFailure = failure;
        const { fields, context, destination } = failure;
        failure = null;
        if (context === 'generation') {
            render();
            command({ action: 'retry' }).catch(error => {
                if (job) {
                    jobFailure(job, error.message, context);
                } else {
                    failure = { message: error.message || prevFailure.message, context, fields, destination: destination || 'map' };
                    render();
                }
            });
        }
        else {
            job = null;
            begin(fields, destination);
        }
    });
    /* ---------- 自定义存档位置（桌面原生存储管理） ---------- */
    const desktopStorage = !!document.querySelector('meta[name="planet-storage"][content="desktop"]');
    const GiB = 1024 ** 3;
    const storageHeaders = { 'Content-Type': 'application/json' };
    if (window.PlanetPreferenceSeed?.storageID) storageHeaders['X-Planet-Storage'] = window.PlanetPreferenceSeed.storageID;
    window.addEventListener('planet-preferences-error', () => toast('偏好设置未保存，请检查数据目录。'));
    let storageInfo = null;
    let storageInspect = null;
    let storageBusy = false;
    let storageInspectSeq = 0;
    let storageInspectTimer = 0;
    let storageModeTouched = false;
    const fmtStorageBytes = n => {
        if (!Number.isFinite(n) || n <= 0)
            return '0 B';
        if (n < 1024)
            return Math.round(n) + ' B';
        if (n < 1024 * 1024)
            return (n / 1024).toFixed(1) + ' KiB';
        if (n < 1024 * 1024 * 1024)
            return (n / (1024 * 1024)).toFixed(1) + ' MiB';
        return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GiB';
    };
    function shortStoragePath(dir) {
        if (!dir)
            return '';
        if (dir.length <= 28)
            return dir;
        const sep = dir.includes('\\') ? '\\' : '/';
        const parts = dir.split(/[\\/]+/).filter(Boolean);
        if (parts.length >= 3)
            return parts[0] + sep + '…' + sep + parts[parts.length - 1];
        return '…' + dir.slice(-24);
    }
    function updateStorageBar() {
        const bar = $('storageBar');
        const note = $('storagePathNote');
        const act = $('storageActLabel');
        if (!bar || !note || !act)
            return;
        if (!storageInfo) {
            bar.dataset.custom = '0';
            note.textContent = desktopStorage ? '本机数据目录不可用' : android ? '应用私有目录' : '浏览器本地存储';
            act.textContent = '说明';
            bar.title = '查看存档保存位置说明';
            return;
        }
        bar.dataset.custom = storageInfo.isCustom ? '1' : '0';
        const sizeText = storageInfo.stats?.bytes > 0 ? ' · ' + fmtStorageBytes(storageInfo.stats.bytes) : '';
        note.textContent = (storageInfo.isCustom ? shortStoragePath(storageInfo.dataRoot || storageInfo.currentDir) : '默认位置') + sizeText;
        act.textContent = '管理';
        bar.title = storageInfo.dataRoot || storageInfo.currentDir;
        const footNote = document.querySelector('.ob-foot .note');
        if (footNote)
            footNote.textContent = '世界保存在本机。可在「存储与缓存」中查看数据目录、迁移存档或调整地图缓存上限。';
    }
    async function refreshStorageInfo() {
        if (android) {
            storageInfo = null;
            updateStorageBar();
            return null;
        }
        try {
            const res = await fetch('/__planet_data__/location', { cache: 'no-store' });
            if (!res.ok)
                throw new Error('HTTP ' + res.status);
            const data = await res.json();
            if (!data || typeof data.currentDir !== 'string' || !data.currentDir || (desktopStorage && data.exists === false))
                throw new Error('empty');
            storageInfo = data;
        }
        catch (_) {
            storageInfo = null;
        }
        updateStorageBar();
        return storageInfo;
    }
    let cacheInfo = null, cacheSeq = 0;
    const mapNamespace = () => engine.contentWindow?.app?.map?.tileStore?.prefix;
    function updateCacheButtons() {
        const disabled = storageBusy || !cacheInfo;
        $('stCacheLimit').disabled = disabled;
        $('stCacheSave').disabled = disabled;
        $('stClearWorld').hidden = !mapNamespace();
        $('stClearWorld').disabled = $('stClearCache').disabled = disabled || !cacheInfo.entries;
    }
    function cacheMessage(message, tone = 'ok') {
        const label = $('stCacheMessage');
        label.hidden = !message;
        label.dataset.tone = tone;
        label.textContent = message;
    }
    function showCacheInfo(data) {
        cacheInfo = data;
        const { limitBytes, usedBytes, freeBytes, reserveBytes, entries, maxBytes } = data;
        const fmt = fmtStorageBytes;
        $('stCacheStats').textContent = limitBytes
            ? fmt(usedBytes) + ' / ' + fmt(limitBytes) + ' · ' + entries.toLocaleString() + ' 块'
            : '磁盘缓存已关闭';
        $('stCacheMeter').max = limitBytes || 1;
        $('stCacheMeter').value = usedBytes;
        $('stCacheLimit').max = maxBytes / GiB;
        $('stCacheLimit').value = String(limitBytes / GiB);
        $('stCacheHint').textContent = '磁盘可用 ' + fmt(freeBytes) + '，预留 ' + fmt(reserveBytes)
            + '。上限 0–' + maxBytes / GiB + ' GiB，设为 0 会清空并关闭缓存。';
        const mem = engine.contentWindow?.app?.map?.memoryStats?.();
        const level = { normal: '正常', low: '收紧', critical: '紧张' };
        $('stMemory').textContent = (data.memoryTotalBytes ? '内存可用 ' + fmt(data.memoryAvailableBytes) + ' / ' + fmt(data.memoryTotalBytes) : '')
            + (mem ? ' · 动态缓存预算 ' + fmt(mem.limitBytes) + '（' + level[mem.pressure] + '）' : '');
        updateCacheButtons();
    }
    async function refreshDiskCache(action = '') {
        const seq = ++cacheSeq;
        const section = $('stCacheSec');
        section.hidden = !storageInfo?.dataRoot;
        if (section.hidden || storageBusy) return;
        const namespace = action === 'world' ? mapNamespace() : null;
        const clear = action === 'clear' || action === 'world';
        if (action === 'world' && !namespace) return;
        const input = $('stCacheLimit');
        const limitBytes = Math.round(input.valueAsNumber * GiB);
        if (action === 'save' && !input.reportValidity()) return;
        if (action && (clear || limitBytes < cacheInfo.usedBytes)) {
            const msg = clear ? (namespace ? '清空当前地图的缓存？' : '清空所有地图的缓存？') : '降低上限会立即清理超额的旧瓦片，继续吗？';
            if (!confirm(msg + ' 世界存档和快照会保留。')) return;
        }
        cacheMessage('');
        if (action) storageBusy = true;
        else cacheInfo = null;
        updateStorageControls();
        try {
            if (action) await engine.contentWindow?.TileStore?.pauseDisk?.();
            const res = await fetch('/__planet_data__/cache' + (clear ? '/clear' : ''), {
                cache: 'no-store',
                ...(action ? { method: 'POST', headers: storageHeaders,
                    body: JSON.stringify(clear ? (namespace ? { namespace } : {}) : { limitBytes }) } : {})
            });
            if (!res.ok) throw new Error((await res.text()).trim() || '无法读取磁盘缓存');
            const data = await res.json();
            if (seq !== cacheSeq) return;
            showCacheInfo(data);
            engine.contentWindow?.TileStore?.configureDisk?.(data.enabled, clear);
            if (action) cacheMessage(clear ? '已清理地图缓存。' : '已保存磁盘缓存上限。');
        } catch (error) {
            if (seq === cacheSeq) cacheMessage(error.message || '无法访问地图缓存。', 'err');
        } finally {
            if (action) {
                engine.contentWindow?.TileStore?.resumeDisk?.();
                storageBusy = false;
            }
            updateStorageControls();
        }
    }
    $('stCacheSave')?.addEventListener('click', () => refreshDiskCache('save'));
    $('stClearWorld')?.addEventListener('click', () => refreshDiskCache('world'));
    $('stClearCache')?.addEventListener('click', () => refreshDiskCache('clear'));
    function selectedStorageMode() {
        return document.querySelector('input[name="stMode"]:checked')?.value || 'migrate';
    }
    function setStorageMode(val) {
        const radio = document.querySelector(`input[name="stMode"][value="${val}"]`);
        if (radio)
            radio.checked = true;
        updateStorageControls();
    }
    function setStorageStatus(msg, tone) {
        const box = $('stStatus');
        if (!box)
            return;
        box.hidden = !msg;
        box.textContent = msg || '';
        box.dataset.tone = tone || 'info';
    }
    function updateStorageControls() {
        const modeVal = selectedStorageMode();
        const cleanupWrap = $('stCleanupWrap');
        if (cleanupWrap)
            cleanupWrap.hidden = modeVal !== 'migrate';
        const applyBtn = $('stApplyBtn');
        const pickBtn = $('stPickBtn');
        const openBtn = $('stOpenBtn');
        const cancelBtn = $('stCancelBtn');
        const closeBtn = $('stClose');
        const input = $('stTargetInput');
        const cleanupChk = $('stCleanupOld');
        $('stCleanBtn').disabled = storageBusy || !ready;
        $('stCleanApply').disabled = storageBusy;
        const nativeOk = Boolean(storageInfo);
        const locked = Boolean(storageInfo?.locked);
        if (applyBtn) {
            applyBtn.hidden = !nativeOk || locked;
            const inspectOk = Boolean(storageInspect?.valid && !storageInspect.sameAsCurrent && storageInspect.input === input.value.trim());
            const conflictMigrate = Boolean(storageInspect?.hasExistingData && modeVal === 'migrate');
            applyBtn.disabled = storageBusy || !nativeOk || locked || !inspectOk || conflictMigrate;
        }
        if (pickBtn)
            pickBtn.disabled = storageBusy || locked;
        if (openBtn)
            openBtn.disabled = storageBusy || !nativeOk;
        updateCacheButtons();
        if (cancelBtn)
            cancelBtn.disabled = storageBusy;
        if (closeBtn)
            closeBtn.disabled = storageBusy;
        if (input)
            input.disabled = storageBusy || locked;
        if (cleanupChk)
            cleanupChk.disabled = storageBusy || locked;
        for (const r of document.querySelectorAll('input[name="stMode"]'))
            r.disabled = storageBusy || locked;
    }
    function renderStorageInspect() {
        const box = $('stInspectBox');
        if (!box)
            return;
        if (!storageInspect) {
            box.hidden = true;
            updateStorageControls();
            return;
        }
        box.hidden = false;
        if (!storageInspect.valid) {
            box.dataset.tone = 'err';
            box.textContent = storageInspect.error || '目标文件夹不可用';
            const retry = el('button', { type: 'button', class: 'st-btn', text: '重新检查' });
            retry.addEventListener('click', () => runStorageInspect($('stTargetInput').value));
            box.append(retry);
            updateStorageControls();
            return;
        }
        if (storageInspect.sameAsCurrent) {
            box.dataset.tone = 'info';
            box.textContent = '这就是当前正在使用的存档文件夹，无需更改。';
            updateStorageControls();
            return;
        }
        const moving = selectedStorageMode() === 'migrate';
        const count = (moving ? storageInfo?.stats : storageInspect.stats)?.worlds;
        const keep = moving && $('stCleanupOld').checked ? '校验通过后清理原位置的存档。' : '原位置的存档保留。';
        const dirs = `${storageInfo.dataRoot || storageInfo.currentDir} → ${storageInspect.resolvedPath}\n`;
        const preview = `${dirs}应用后预计可见 ${Number.isInteger(count) ? count : '数量待确认的'} 个已存世界。${keep}\n`;
        if (storageInspect.hasExistingData) {
            const st = storageInspect.stats || {};
            const worldPart = st.worlds > 0 ? st.worlds + ' 颗世界、' : '';
            const infoText = `检测到目标文件夹内已有星球推演存档（${worldPart}${st.files || 0} 个文件，共 ${fmtStorageBytes(st.bytes || 0)}）。`;
            if (selectedStorageMode() === 'migrate') {
                box.dataset.tone = 'err';
                box.textContent = dirs + infoText + '不能迁移到已有存档的目录。请直接切换或另选空目录。';
            }
            else {
                box.dataset.tone = 'info';
                box.textContent = preview + infoText + '直接切换只读取目标目录。';
            }
            updateStorageControls();
            return;
        }
        box.dataset.tone = 'ok';
        box.textContent = preview + (storageInspect.exists ? '目标目录没有存档。' : '应用时将新建目标目录。') + (moving ? '逐文件复制并校验。' : '直接切换不会复制存档。');
        updateStorageControls();
    }
    async function runStorageInspect(pathValue) {
        clearTimeout(storageInspectTimer);
        storageInspect = null;
        updateStorageControls();
        const trimmed = String(pathValue || '').trim();
        const mySeq = ++storageInspectSeq;
        if (!trimmed) {
            storageInspect = null;
            renderStorageInspect();
            return;
        }
        const box = $('stInspectBox');
        if (box) {
            box.hidden = false;
            box.dataset.tone = 'info';
            box.textContent = '正在检查目标文件夹权限与内容…';
        }
        try {
            const res = await fetch('/__planet_data__/location/inspect', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ path: trimmed }),
            });
            if (mySeq !== storageInspectSeq)
                return;
            if (!res.ok)
                throw new Error(await res.text() || ('检查失败（HTTP ' + res.status + '）'));
            const data = await res.json();
            if (mySeq !== storageInspectSeq)
                return;
            storageInspect = { ...data, input: trimmed };
            if (data.valid && data.hasExistingData && !storageModeTouched)
                setStorageMode('switch');
            renderStorageInspect();
        }
        catch (err) {
            if (mySeq !== storageInspectSeq)
                return;
            storageInspect = { valid: false, error: err instanceof Error ? err.message : String(err) };
            renderStorageInspect();
        }
    }
    function renderStorageDialogBody() {
        const browserOnly = $('stBrowserOnly');
        const nativePane = $('stNativePane');
        $('stDisconnected').hidden = !desktopStorage || !!storageInfo;
        if (!storageInfo) {
            $('stOrigin').textContent = location.origin;
            browserOnly.hidden = desktopStorage;
            nativePane.hidden = true;
            updateStorageControls();
            return;
        }
        browserOnly.hidden = true;
        nativePane.hidden = false;
        $('stCurrentDir').textContent = storageInfo.dataRoot || storageInfo.currentDir;
        $('stCurrentDir').title = '存档文件夹 ' + storageInfo.currentDir;
        const badge = $('stBadge');
        if (storageInfo.locked) {
            badge.textContent = '启动参数固定';
            badge.dataset.tone = 'locked';
        }
        else if (storageInfo.isCustom) {
            badge.textContent = '自定义位置';
            badge.dataset.tone = 'custom';
        }
        else {
            badge.textContent = '默认位置';
            badge.dataset.tone = 'default';
        }
        const st = storageInfo.stats || {};
        const worldText = st.worlds > 0 ? st.worlds + ' 颗世界 · ' : '';
        $('stStats').textContent = st.files > 0 ? `${worldText}${st.files} 个文件 · ${fmtStorageBytes(st.bytes || 0)}` : '当前目录暂无存档文件';
        const lockNote = $('stLockNote');
        if (storageInfo.locked) {
            lockNote.hidden = false;
            lockNote.textContent = `当前存档位置已由${storageInfo.lockReason}固定，如需在界面里自由更改，请取消该环境变量或启动参数后重启程序。`;
        }
        else {
            lockNote.hidden = true;
        }
        $('stChangeSec').hidden = Boolean(storageInfo.locked);
        $('stPickBtn').hidden = !storageInfo.canPickFolder;
        $('stOpenBtn').hidden = !storageInfo.canOpenFolder;
        updateStorageControls();
    }
    async function openStorageDialog() {
        if (job || progress.active) {
            toast('请先等当前世界推演完成后再查看或更改存档位置。');
            return;
        }
        const dlg = $('storageDlg');
        if (!dlg)
            return;
        clearTimeout(storageInspectTimer);
        ++storageInspectSeq;
        storageInspect = null;
        storageModeTouched = false;
        setStorageStatus('');
        $('stTargetInput').value = '';
        $('stCleanNotice').hidden = true;
        $('stCleanupOld').checked = false;
        setStorageMode('migrate');
        renderStorageInspect();
        renderStorageDialogBody();
        if (!dlg.open)
            dlg.showModal();
        await refreshStorageInfo();
        renderStorageDialogBody();
        await refreshDiskCache();
    }
    $('storageBar')?.addEventListener('click', () => openStorageDialog());
    for (const [id, suffix] of [['stImportRecipe', '.planet.zip'], ['stImportPack', '.planet-pack.zip']]) {
        $(id).addEventListener('click', () => {
            const picker = el('input', { type: 'file', accept: suffix });
            picker.onchange = () => {
                const file = picker.files?.[0];
                if (!file) return;
                $('storageDlg').close();
                begin({ action: 'import', file });
            };
            picker.click();
        });
    }
    async function checkStorageCleanup(apply) {
        if (storageBusy || !ready) return;
        const notice = $('stCleanNotice'), text = $('stCleanText'), confirm = $('stCleanApply');
        storageBusy = true;
        updateStorageControls();
        confirm.hidden = true;
        notice.hidden = false;
        text.textContent = apply ? '正在复核引用…' : '正在检查原图和照片…';
        try {
            const report = await command({ action: 'act', act: apply ? 'cleanOrphans' : 'scanOrphans' });
            text.textContent = report.message;
            confirm.hidden = apply || !report.count;
            if (apply && storageInfo) await refreshStorageInfo();
        } catch (error) {
            text.textContent = error.message || '检查失败，请重试。';
        } finally {
            storageBusy = false;
            renderStorageDialogBody();
            notice.scrollIntoView({ block: 'nearest' });
        }
    }
    $('stCleanBtn').addEventListener('click', () => checkStorageCleanup(false));
    $('stCleanApply').addEventListener('click', () => checkStorageCleanup(true));
    $('stCleanupOld').addEventListener('change', renderStorageInspect);
    $('stClose')?.addEventListener('click', () => { if (!storageBusy) $('storageDlg')?.close(); });
    $('stCancelBtn')?.addEventListener('click', () => { if (!storageBusy) $('storageDlg')?.close(); });
    $('storageDlg')?.addEventListener('cancel', event => { if (storageBusy) event.preventDefault(); });
    $('storageDlg')?.addEventListener('click', event => { if (event.target === $('storageDlg') && !storageBusy) $('storageDlg').close(); });
    $('stOpenBtn')?.addEventListener('click', async () => {
        if (storageBusy || !storageInfo)
            return;
        try {
            const res = await fetch('/__planet_data__/location/open', { method: 'POST' });
            if (!res.ok)
                throw new Error((await res.text()).trim() || '无法打开文件夹');
        }
        catch (err) {
            setStorageStatus('打开文件夹失败：' + (err instanceof Error ? err.message : String(err)), 'err');
        }
    });
    $('stPickBtn')?.addEventListener('click', async () => {
        if (storageBusy || !storageInfo || storageInfo.locked)
            return;
        const btn = $('stPickBtn');
        const oldLabel = btn.textContent;
        storageBusy = true;
        btn.textContent = '等待选择…';
        setStorageStatus('');
        updateStorageControls();
        try {
            const res = await fetch('/__planet_data__/location/pick', { method: 'POST' });
            const data = await res.json().catch(() => ({}));
            if (!res.ok)
                throw new Error(data.error || ('打开文件夹选择器失败（HTTP ' + res.status + '）'));
            if (data.supported === false) {
                setStorageStatus('当前系统未安装图形文件夹选择工具，请直接将目标文件夹的完整路径粘贴到输入框中。', 'info');
            }
            else if (!data.cancelled && data.path) {
                $('stTargetInput').value = data.path;
                storageModeTouched = false;
                storageBusy = false;
                updateStorageControls();
                await runStorageInspect(data.path);
                return;
            }
        }
        catch (err) {
            setStorageStatus('选择文件夹失败：' + (err instanceof Error ? err.message : String(err)), 'err');
        }
        finally {
            btn.textContent = oldLabel;
            storageBusy = false;
            updateStorageControls();
        }
    });
    $('stTargetInput')?.addEventListener('input', event => {
        clearTimeout(storageInspectTimer);
        ++storageInspectSeq;
        storageInspect = null;
        renderStorageInspect();
        storageModeTouched = false;
        setStorageStatus('');
        const val = event.target.value;
        storageInspectTimer = setTimeout(() => runStorageInspect(val), 350);
    });
    for (const r of document.querySelectorAll('input[name="stMode"]')) {
        r.addEventListener('change', () => {
            storageModeTouched = true;
            renderStorageInspect();
        });
    }
    $('stApplyBtn')?.addEventListener('click', async () => {
        if (storageBusy || !storageInfo || storageInfo.locked)
            return;
        if (job || progress.active) {
            setStorageStatus('请先等当前世界推演完成后再更换存档位置。', 'err');
            return;
        }
        const targetPath = $('stTargetInput').value.trim();
        if (!targetPath || $('stApplyBtn').disabled || storageInspect?.input !== targetPath)
            return;
        const modeVal = selectedStorageMode();
        const cleanupOld = modeVal === 'migrate' && Boolean($('stCleanupOld')?.checked);
        storageBusy = true;
        updateStorageControls();
        setStorageStatus(modeVal === 'migrate' ? '正在复制并逐文件校验存档，请勿关闭页面…' : '正在切换存档目录…', 'info');
        try {
            await engine.contentWindow?.TileStore?.pauseDisk?.();
            await window.PlanetPreferences?.flush();
            const res = await fetch('/__planet_data__/location/set', {
                method: 'POST',
                headers: storageHeaders,
                body: JSON.stringify({ path: targetPath, mode: modeVal, cleanupOld }),
            });
            if (!res.ok)
                throw new Error((await res.text()).trim() || ('操作失败（HTTP ' + res.status + '）'));
            const result = await res.json();
            if (!result.location?.currentDir || result.mode !== modeVal)
                throw new Error('未收到新目录的确认信息，请刷新后检查存档位置。');
            storageInfo = result.location;
            updateStorageBar();
            const summary = modeVal === 'migrate'
                ? `已完成迁移（复制 ${result.copiedFiles || 0} 个文件，共 ${fmtStorageBytes(result.copiedBytes || 0)}；${result.cleanedOld ? '已清理旧目录备份' : (result.keptBackup ? '原目录保留为备份' : '无需搬运')}）`
                : '已切换至目标存档文件夹';
            const warnPart = result.cleanupWarn ? '；提示：' + result.cleanupWarn : '';
            setStorageStatus(summary + warnPart + '，正在重新加载世界列表…', 'info');
            setTimeout(() => location.reload(), 900);
        }
        catch (err) {
            storageBusy = false;
            updateStorageControls();
            engine.contentWindow?.TileStore?.resumeDisk?.();
            setStorageStatus('更换存档位置失败：' + (err instanceof Error ? err.message : String(err)), 'err');
        }
    });

    /* 快捷专题条（左下角 Google 地图式双层切换：SVG 示意缩略图 + 展开抽屉） */
    const QUICK_TOPICS = [
        ['terrain', '地形', '地形与水系'],
        ['compo', '综合', '综合地图'],
        ['koppen', '气候', '柯本气候分类'],
        ['country', '疆域', '国家疆域'],
        ['pop', '人口', '人口分布'],
    ];
    const TOPIC_THUMBS = {
        terrain: '<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg"><rect width="64" height="64" fill="#9cc5e4"/><path d="M-2 46c10-12 20-26 32-24 11 2 18 14 36 10v34H-2z" fill="#88b88a"/><path d="M4 52c10-14 20-22 30-16 8 5 16 4 32-4v34H4z" fill="#c7bc88"/><path d="M12 58c8-11 16-17 24-11 8 6 14 2 28-4v22H12z" fill="#b49e72"/><path d="M18 32c6 6 8 10 4 18s-2 10 2 16" fill="none" stroke="#6aa9d8" stroke-width="3.2" stroke-linecap="round"/><path d="M22 20c5-3 10-1 14 4" fill="none" stroke="#eef3ee" stroke-width="2" stroke-linecap="round" opacity=".65"/></svg>',
        compo: '<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg"><rect width="64" height="64" fill="#b7d3e8"/><path d="M0 16h26c6 0 10 10 20 12 8 2 12-4 18-4v40H0z" fill="#cfe0bc"/><path d="M0 32c10-6 18 4 28 0s14-14 36-8v40H0z" fill="#a8c99d"/><path d="M0 44c16-4 24 6 40 2s16-8 24-6v24H0z" fill="#d9cca2"/><path d="M6 12c10 12 24 10 34 22s14 14 18 24" fill="none" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" opacity=".8"/><path d="M20 0v22c0 8-8 14-8 24v18" fill="none" stroke="#6c8fa8" stroke-width="1.8" stroke-dasharray="3 3"/></svg>',
        koppen: '<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg"><rect width="64" height="12" fill="#d8e6f0"/><rect y="12" width="64" height="14" fill="#7fa87f"/><rect y="26" width="64" height="14" fill="#dfb368"/><rect y="40" width="64" height="12" fill="#4f9d7c"/><rect y="52" width="64" height="12" fill="#d8c08b"/><path d="M0 12q16 5 32 0t32 0M0 26q16-4 32 1t32-1M0 40q16 5 32-1t32 1M0 52q16-3 32 2t32-2" fill="none" stroke="#ffffff" stroke-width="1.2" opacity=".45"/></svg>',
        country: '<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg"><rect width="64" height="64" fill="#9bc2e0"/><path d="M0 0h34l-6 26-14 10L0 32z" fill="#e69e8c"/><path d="M34 0h30v28l-18 6-18-8z" fill="#9ac99b"/><path d="M14 36l14-10 18 8-8 22-22 8H0V32z" fill="#e5c87b"/><path d="M46 34l18-6v36H38z" fill="#a9a5d8"/><path d="M34 0l-6 26-14 10L0 32M28 26l18 8 18-6M46 34l-8 22-22 8" fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linejoin="round"/><circle cx="24" cy="20" r="2.8" fill="#ffffff" stroke="#8a3d2e" stroke-width="1.2"/><circle cx="48" cy="18" r="2.8" fill="#ffffff" stroke="#2c6b3a" stroke-width="1.2"/></svg>',
        pop: '<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg"><rect width="64" height="64" fill="#d9e3ec"/><path d="M4 12c14-8 30-4 44 6 8 6 12 16 10 28-4 14-20 16-34 14-14-2-24-12-22-28 0-8 0-16 2-20z" fill="#eef2f6"/><circle cx="24" cy="26" r="14" fill="#f3a65e" opacity=".42"/><circle cx="24" cy="26" r="8" fill="#e36d3f" opacity=".78"/><circle cx="24" cy="26" r="3.5" fill="#9e2a1f"/><circle cx="42" cy="40" r="11" fill="#f3a65e" opacity=".45"/><circle cx="42" cy="40" r="6" fill="#e36d3f" opacity=".8"/><circle cx="42" cy="40" r="2.5" fill="#9e2a1f"/><circle cx="38" cy="20" r="6" fill="#f0b65e" opacity=".6"/><circle cx="18" cy="44" r="5" fill="#f0b65e" opacity=".55"/></svg>',
    };
    const topicDockFallbackThumb = '<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg"><rect width="64" height="64" fill="#cad8ea"/><path d="M32 14l20 10-20 10-20-10z" fill="#175fb8"/><path d="M12 32l20 10 20-10" fill="none" stroke="#4c78b3" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/><path d="M12 42l20 10 20-10" fill="none" stroke="#7ea0cf" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    function shortTopicLabel(key) {
        const hit = QUICK_TOPICS.find(([k]) => k === key);
        if (hit)
            return hit[1];
        const shortNames = { sprecip: '降水', stemp: '气温', smonsoon: '季风', scurrent: '洋流' };
        if (shortNames[key]) return shortNames[key];
        const full = topics[key] || '';
        return full.length > 2 ? full.slice(0, 2) : full || '专题';
    }
    let lastDockTopic = '';
    function renderTopicDock() {
        const dock = $('topicDock');
        if (!dock)
            return;
        const active = topic || 'terrain';
        if (lastDockTopic === active && dock.childElementCount)
            return;
        lastDockTopic = active;
        const curBtn = el('button', { type: 'button', class: 'td-current', title: '切换专题（当前：' + (topics[active] || active) + '）', 'aria-label': '切换专题，当前：' + (topics[active] || active), data: { dockToggle: '1' } });
        const curThumb = el('span', { class: 'td-thumb', 'aria-hidden': 'true' });
        curThumb.innerHTML = TOPIC_THUMBS[active] || topicDockFallbackThumb;
        curBtn.append(curThumb, el('span', { class: 'td-current-label', text: shortTopicLabel(active) }));
        const strip = el('div', { class: 'td-strip', role: 'toolbar', 'aria-label': '常用专题' });
        for (const [key, shortLabel, fullLabel] of QUICK_TOPICS) {
            const btn = el('button', { type: 'button', class: 'td-item', title: fullLabel, 'aria-label': fullLabel, 'aria-pressed': String(active === key), data: { topic: key } });
            const thumb = el('span', { class: 'td-thumb', 'aria-hidden': 'true' });
            thumb.innerHTML = TOPIC_THUMBS[key];
            btn.append(thumb, el('span', { text: shortLabel }));
            strip.append(btn);
        }
        const expand = el('button', { type: 'button', class: 'td-item td-expand', title: '展开全部专题', 'aria-label': '展开全部专题', data: { dockExpand: '1' } });
        const expandThumb = el('span', { class: 'td-thumb', 'aria-hidden': 'true' });
        expandThumb.append(icon('i-layers'));
        expand.append(expandThumb, el('span', { text: '展开' }));
        strip.append(expand);
        dock.replaceChildren(curBtn, strip);
    }
    const topicDockEl = $('topicDock');
    if (topicDockEl) {
        topicDockEl.addEventListener('click', event => {
            const toggle = event.target.closest('[data-dock-toggle]');
            if (toggle) {
                topicDockEl.dataset.open = topicDockEl.dataset.open === 'true' ? 'false' : 'true';
                return;
            }
            if (event.target.closest('[data-dock-expand]')) {
                topicDockEl.dataset.open = 'false';
                tabs.map = 'topics';
                setDrawer(true);
                renderDrawer();
                return;
            }
            const btn = event.target.closest('[data-topic]');
            if (!btn)
                return;
            topicDockEl.dataset.open = 'false';
            const next = btn.dataset.topic;
            if (controls?.deep) {
                issue({ action: 'press', target: 'deep', key: 'topic:' + next });
                return;
            }
            topic = next;
            render();
            renderDrawer();
            driveMode();
        });
        document.addEventListener('click', event => {
            if (topicDockEl.dataset.open === 'true' && !topicDockEl.contains(event.target))
                topicDockEl.dataset.open = 'false';
        });
    }

    /* 工作区键盘焦点。抽屉每次换页都会重建，回焦使用常驻按钮。 */
    let drawerOrigin = null, panelOrigin = null;
    function keyboardDrawerOrigin() {
        const trigger = drawerOrigin?.checkVisibility() ? drawerOrigin : $('spine').querySelector('[data-tab="' + tabs[mode] + '"]');
        return trigger?.checkVisibility() ? trigger : $('spine').querySelector('[data-tab=tools]');
    }
    function syncPanelKeyboard(previous, tools) {
        if (!panelOrigin || mode !== 'map') return;
        const doc = engine.contentDocument;
        if (!doc) return;
        if (tools?.panel && !previous?.panel && !tools.dialog && !drawerOpen) {
            const visible = doc.querySelector('#toolCard:not([hidden]), #infoPanel:not([hidden]), #stylePanel:not([hidden]), #layerPanel:not([hidden]), #tipPanel:not([hidden]), .ev-panel:not([hidden])');
            if (!visible || visible.contains(doc.activeElement)) return;
            const first = visible.querySelector('[data-p=quick], [data-ins-tab=edit]') ||
                [...visible.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled)')].find(el => el.checkVisibility());
            (first || doc.getElementById('map')).focus({ preventScroll:true });
        } else if ((previous?.panel || previous?.dialog) && !tools?.panel && !tools?.dialog) {
            if (!drawerOpen && !uiHidden && !tools?.globe && panelOrigin.checkVisibility())
                panelOrigin.focus({ preventScroll:true });
            panelOrigin = null;
        }
    }
    document.addEventListener('click', event => {
        const b = event.target.closest('button');
        if (!b || android) return;
        if (b.matches('#drawerPull, #spine [data-tab]')) {
            drawerOrigin = b;
            panelOrigin = null;
            if (!event.detail) requestAnimationFrame(() => {
                if (!drawerOpen || tabs[mode] === 'search' || $('drawer').inert) return;
                const target = $('drawerBody').querySelector('button:not(:disabled), input:not(:disabled), select:not(:disabled)');
                (target || $('drawerFold')).focus({ preventScroll:true });
            });
        } else if (b.matches('#tagPull, #drawerBody [data-tool], #drawerBody [data-act]')) {
            panelOrigin = event.detail ? null : b.id === 'tagPull' ? b : keyboardDrawerOrigin();
        }
    }, true);
    $('drawerTabs').addEventListener('keydown', event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        const all = [...$('drawerTabs').querySelectorAll('[role=tab]')], i = all.indexOf(event.target);
        if (i < 0) return;
        event.preventDefault();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? all.length - 1 :
            (i + (event.key === 'ArrowLeft' ? -1 : 1) + all.length) % all.length;
        all[next].click();
    });
    /* 开场：标题逐字、操作台逐块 */
    document.querySelectorAll('.way').forEach((s, i) => s.style.setProperty('--i', String(i)));
    document.querySelectorAll('.ob-facts > div').forEach((s, i) => s.style.setProperty('--i', String(i)));
    document.addEventListener('visibilitychange', () => { render(); syncBootClock(); });
    addEventListener('resize', oncePerFrame(fitName));
    if (document.fonts)
        document.fonts.ready.then(fitName);
    document.querySelectorAll('.rail').forEach((s, i) => s.style.setProperty('--i', String(i)));
    setTimeout(() => { shell.dataset.intro = 'done'; }, reduced || android ? 0 : 1000);
    /* 首页安静地连上本机存档，不触发推演 */
    void refreshStorageInfo();
    setTimeout(() => ensureEngine().catch(() => { bootFailed = true; render(); }), motion.preload);
    render();
})();

if (window.AndroidDownload?.isCameraBarEnabled && window.AndroidDownload?.setCameraBarEnabled) {
    const bar = document.createElement('button');
    bar.id = 'cameraBar';
    bar.className = 'theme-btn';
    bar.type = 'button';
    bar.title = '开启后在摄像头一侧留出黑边';
    document.querySelector('.ob-top-r [data-theme-toggle]').before(bar);
    function showCameraMode() {
        const enabled = window.AndroidDownload.isCameraBarEnabled();
        bar.setAttribute('aria-pressed', String(enabled));
        bar.textContent = enabled ? '摄像头条 · 开' : '摄像头条 · 关';
    }
    bar.onclick = () => {
        window.AndroidDownload.setCameraBarEnabled(bar.getAttribute('aria-pressed') !== 'true');
        showCameraMode();
    };
    showCameraMode();
}
