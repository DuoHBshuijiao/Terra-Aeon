declare let auxOpen: any;
    appMain.rollDialog = rollDialog;
    // ---------- 图层面板 ----------
    function toggleMain(key: string, label: string, on: unknown, group: string) { return `<button class="tg${on ? ' on' : ''}" data-${group}="${key}" aria-pressed="${!!on}"><span>${label}</span><i class="sw-ui"></i></button>`; }
    appMain.seasonOverlays = () => SEASON_OVERLAYS
      .filter(([key]: string[]) => allowsWeatherOverlay(appMain.topic(), key))
      .map(([key, label]: string[]) => ({ key, label, on: appMain.sx[key] }));
    appMain.toggleSeasonOverlay = (key: any) => {
        if (!Object.hasOwn(appMain.sx, key) || !allowsWeatherOverlay(appMain.topic(), key))
            return;
        appMain.sx[key] = !appMain.sx[key];
        if (!mainDollar('layerPanel').hidden)
            renderPanelMain();
        map.draw();
        renderLegendMain();
        window.dispatchEvent(new Event('planet-season-overlays'));
    };
    // 辅助图层面板：专题图在左侧栏里切换，这里只管叠在专题图上的辅助内容，按用途分四组
    const AUX_GROUPS: any = [
        ['地表', [['elev', '高程'], ['depth', '海深'], ['coast', '海岸与等高线'], ['landform', '地貌符号', '火山、湿地与林冠']]],
        ['水与冰', [['rivers', '河流'], ['lakes', '湖泊'], ['snow', '积雪与海冰', '估计'], ['frost', '冻土潜势', '按四季冻融与积雪估算']]],
        ['经纬', [['grid', '经纬线'], ['polar', '极圈与极点']]],
        ['注记与人文', [['names', '地理名称', '山脉湖海河流'], ['cities', '城市聚落'], ['roads', '交通网络'], ['borders', '国界与国名'], ['works', '重大工程', '运河、长城、驰道、灌区…'], ['wonders', '奇观', '城旁金印与城外圣域'], ['naturals', '自然胜景', '极峰、瀑布、峡谷、火山…'], ['nominal', '名义势力范围', '宣称地画条纹'], ['nopre', '去掉国号前缀', '后唐 → 唐']]],
    ];
    function auxTile(k: string, label: string, sub?: string) {
        const on = k === 'nopre' ? appMain.noPrefix : appMain.aux[k];
        return `<button class="ax-tg${on ? ' on' : ''}" ${k === 'nopre' ? 'data-pre="1"' : `data-aux="${k}"`} aria-pressed="${!!on}"><span class="ax-t"><b>${label}</b>${sub ? `<small>${sub}</small>` : ''}</span><i class="sw-ui"></i></button>`;
    }
    function gridControlsMain() {
        const o: MapGridOptions = map.coordinates.options;
        const step: MapGridStep = map.coordinates.step({ width: map.W * map.view.s, height: map.H * map.view.s }, o, map.gridStep);
        const modes = [['screen', '屏幕等距'], ['angle', '固定角度'], ['auto', '自动整度']];
        const button = (k: string, v: string | number, title: string, selected: boolean) =>
            `<button type="button" data-grid-${k}="${v}" aria-pressed="${selected}">${title}</button>`;
        const angle = (key: 'lon' | 'lat', title: string) =>
            `<label>${title}<input type="number" data-grid-val="${key}" min="1" max="90" step="any" value="${o[key]}"> °</label>`;
        const controls = o.mode === 'screen'
            ? '<div>' + [64, 96, 128].map(n => button('px', n, String(n), n === o.spacing)).join('') +
                `<label><input aria-label="自定间距（32 到 320 像素）" type="number" data-grid-val="spacing" min="32" max="320" value="${o.spacing}"> px</label></div>`
            : o.mode === 'angle' ? '<div>' + angle('lon', '经度') + angle('lat', '纬度') + '</div>' : '';
        const description = o.mode === 'screen' ? '以初始 0° 为锚，缩放与跨越 180° 时保持等距，只有经度读数折返。'
            : o.mode === 'angle' ? '经纬分别设为 1° 至 90°。缩放时角度不变，箭头指向画面外最近的网线。'
                : '随缩放优先取整度、分、秒，间距约 96 px。';
        return `<section class="ax-coordinates" aria-label="经纬线间距"><div>${modes.map(([key, title]) => button('mode', key, title, o.mode === key)).join('')}</div>
            ${controls}<output id="gridStep">${map.coordinates.describe(step)}</output><small>${description}</small></section>`;
    }
    function renderPanelMain() {
        const tab = appMain.tab;
        document.querySelectorAll('#tabs button').forEach((b: any) => b.classList.toggle('on', b.dataset.tab === tab));
        let h = `<p class="ax-now">当前专题 <b>${escMain(TOPIC_NAME[appMain.topic()] || '')}</b></p>`;
        if (usesWeatherOverlays(appMain.topic())) {
            h += '<h3>' + (appMain.topic() === 'scurrent' ? '洋流线束' : '风场与水文叠图') + '</h3>';
            h += '<div class="ax-grid">' + appMain.seasonOverlays().map(({ key, label, on }: any) =>
                '<button class="ax-tg' + (on ? ' on' : '') + '" data-sx="' + key + '" aria-pressed="' + on + '"><span class="ax-t"><b>' + label + '</b></span><i class="sw-ui"></i></button>').join('') + '</div>';
        }
        for (const [title, list] of AUX_GROUPS) {
            h += `<h3>${title}</h3><div class="ax-grid">${list.map(([k, n, sub]: any) => auxTile(k, k === 'coast' && G.Render.analyticalTopics.has(appMain.topic()) ? '海岸与湖岸' : n, sub)).join('')}</div>`;
            if (title === '经纬' && appMain.aux.grid) h += gridControlsMain();
        }
        h += `<p class="note">地貌、冰雪、河流、地名、城市、交通和国界的开关按专题分别记忆。</p>`;
        mainDollar('panelBody').innerHTML = h;
    }
    // ---------- 综合地图：人文叠图（选一张人文图 + 不透明度）----------
    const HUM_LAYERS = [['country', '国家疆域'], ['province', '省份疆域'], ['govern', '实际治理'], ['system', '行政制度'], ['culture', '文明'], ['language', '语言'], ['religion', '宗教'], ['species', '种族'], ['dejure', '法理疆域']];
    function compoPanel() {
        const a = appMain.aux, pct = Math.round((a.humA || 0) * 100);
        return `<h3>人文叠图</h3><div class="cm-hum">${HUM_LAYERS.map(([k, n]: any) => `<button class="cm-chip${a.hum === k ? ' on' : ''}" data-hum="${k}">${n}</button>`).join('')}</div>
      <label class="cm-range"><span>不透明度</span><input type="range" min="0" max="100" step="1" value="${pct}" data-huma><b id="cmHumPct">${pct}%</b></label>
      <p class="note">0% 只看地形、水系与植被；越往右，地理底色越褪成灰度、人文颜色越浓，拉满就是灰度底图上的人文图。山、林、草、沙的符号始终保留。</p>`;
    }
    let humTimer = 0;
    const applyHum = (refresh: boolean = true): void => { try {
        (window.PlanetPreferences ?? localStorage).setItem('planet-compo-hum', appMain.aux.hum);
        (window.PlanetPreferences ?? localStorage).setItem('planet-compo-huma', String(appMain.aux.humA));
    }
    catch { /* */ } if (refresh) {
        map.refreshRaster();
        map.draw();
        renderLegendMain();
    } };
    appMain.setCompoOverlay = ({ hum, humA }: { hum?: string; humA?: number | string }) => {
        if (hum && HUM_LAYERS.some(x => x[0] === hum))
            appMain.aux.hum = hum;
        if (humA !== undefined && isFinite(+humA))
            appMain.aux.humA = Math.max(0, Math.min(1, +humA));
        applyHum();
        if (!mainDollar('layerPanel').hidden)
            renderPanelMain();
    };
    mainDollar('panelBody').addEventListener('input', (e: any) => { const r = e.target.closest('[data-huma]'); if (!r)
        return; appMain.aux.humA = (+r.value) / 100; const p = mainDollar('cmHumPct'); if (p)
        p.textContent = r.value + '%'; clearTimeout(humTimer); humTimer = setTimeout(() => applyHum(), 140); });
    mainDollar('tabs').addEventListener('click', (e: any) => { const b = e.target.closest('button'); if (b)
        appMain.setTopic(b.dataset.tab); });
    mainDollar('panelBody').addEventListener('change', (e: Event) => {
        const input = e.target;
        if (!(input instanceof HTMLInputElement)) return;
        const key = input.dataset['gridVal'];
        if (key !== 'spacing' && key !== 'lon' && key !== 'lat') return;
        const o: MapGridOptions = map.coordinates.options;
        const n = input.valueAsNumber;
        if (Number.isFinite(n)) {
            o[key] = Math.max(+input.min, Math.min(+input.max, key === 'spacing' ? Math.round(n) : n));
        }
        input.value = String(o[key]);
        for (const btn of document.querySelectorAll<HTMLElement>('[data-grid-px]'))
            btn.setAttribute('aria-pressed', String(Number(btn.dataset['gridPx']) === o.spacing));
        map.drawGridLayer();
    });
    mainDollar('panelBody').addEventListener('click', (e: any) => {
        const gridBtn = e.target.closest('[data-grid-mode],[data-grid-px]');
        if (gridBtn) {
            const o: MapGridOptions = map.coordinates.options;
            const mode = gridBtn.dataset.gridMode;
            if (mode === 'screen' || mode === 'angle' || mode === 'auto') o.mode = mode;
            else o.spacing = Number(gridBtn.dataset.gridPx);
            renderPanelMain();
            map.drawGridLayer();
            document.querySelector<HTMLElement>(mode ? '[data-grid-mode][aria-pressed=true]' : '[data-grid-px][aria-pressed=true]')?.focus({ preventScroll: true });
            return;
        }
        const rb = e.target.closest('[data-roll]');
        if (rb) {
            e.stopPropagation();
            rollDialog(rb.dataset.roll);
            return;
        }
        const hb = e.target.closest('[data-hum]');
        if (hb) {
            appMain.aux.hum = hb.dataset.hum;
            renderPanelMain();
            applyHum();
            return;
        }
        const t = e.target.closest('[data-topic]');
        if (t) {
            appMain.setTopic(appMain.tab, t.dataset.topic);
            return;
        }
        const s = e.target.closest('[data-season]');
        if (s) {
            appMain.season = +s.dataset.season;
            renderPanelMain();
            onTopicChange();
            return;
        }
        const sb = e.target.closest('[data-sbase]');
        if (sb) {
            appMain.setTopic('season', sb.dataset.sbase);
            return;
        }
        const sx = e.target.closest('[data-sx]');
        if (sx) {
            appMain.toggleSeasonOverlay(sx.dataset.sx);
            return;
        }
        const a = e.target.closest('[data-aux]');
        if (a) {
            const k = a.dataset.aux;
            appMain.aux[k] = !appMain.aux[k];
            renderPanelMain();
            if (k === 'grid' || k === 'polar') {
                map.drawGridLayer();
                document.querySelector<HTMLElement>('[data-aux=' + k + ']')?.focus({ preventScroll: true });
                return;
            }
            map.refreshRaster();
            map.draw();
            renderLegendMain();
            return;
        }
        if (e.target.closest('[data-pre]')) {
            appMain.setNoPrefix(!appMain.noPrefix);
            return;
        }
    });
    function onTopicChange() { stopPickingSurface(); renderTipPanel(); refreshTip(); appMain.syncAux(); if (!mainDollar('layerPanel').hidden)
        renderPanelMain(); if (G.Studio?.isOpen)
        G.Studio.onMapTopic(appMain.tab, appMain.topic()); map.refreshRaster(); map.draw(); renderLegendMain(); syncRollBtn(); }
    // 编辑器切换要改的内容时，地图跟着换到对应的专题图（改国家就看国家疆域图）
    appMain.topicName = (k: string) => TOPIC_NAME[k] || '';
    appMain.setTopic = (tab: string, topic?: string): void => {
        if (topic === 'heritage') topic = 'poi';
        if (topic === 'magic' && !appMain.data?.magic) topic = 'terrain';
        const next = topic || appMain.topics[tab];
        if (G.DeepMap.layer && G.DeepMap.setTopic(next)) return;
        G.DeepMap.surface();
        if (appMain.tab === tab && next === appMain.topics[tab])
            return;
        const commit = () => {
            appMain.tab = tab;
            if (topic)
                appMain.topics[tab] = topic;
            if (mainDollar('layerPanel').hidden)
                document.querySelectorAll('#tabs button').forEach((b: any) => b.classList.toggle('on', b.dataset.tab === tab));
            onTopicChange();
            if (tab === 'human' && topic)
                appMain.syncHistoryLayer?.();
        };
        if (!G.Studio?.deferMapTopic?.(tab, next, commit))
            commit();
    };
    function syncRollBtn() { const b = mainDollar('rollBtn'); if (!b)
        return; const t = appMain.topic(), g = appMain.data && appMain.rollGroupOf(t); b.hidden = !g; if (g) {
        mainDollar('rollVer').textContent = appMain.rollVersion(t) > 1 ? '第 ' + appMain.rollVersion(t) + ' 版' : '';
        b.title = `单独重摇「${TOPIC_NAME[t] || ''}」：${ROLL_INFO[g][1]}`;
    } }
    appMain.syncRollBtn = syncRollBtn;
    mainDollar('rollBtn').onclick = () => rollDialog(appMain.topic());
    appMain.ui = { refresh() { renderPanelMain(); onTopicChange(); } };
    mainDollar('layerBtn').onclick = () => { mainDollar('layerPanel').hidden = !mainDollar('layerPanel').hidden; if (!mainDollar('layerPanel').hidden)
        renderPanelMain(); };
    document.querySelectorAll('[data-close]').forEach((b: any) => b.onclick = () => { mainDollar(b.dataset.close).hidden = true; if (b.dataset.close === 'infoPanel')
        setTool(null, 'info'); });
    // ---------- 图例 ----------
    const grad = (stops: any, lo: any, hi: any) => `linear-gradient(90deg,${stops.map(([v, c]: any) => `${c} ${((v - lo) / (hi - lo) * 100).toFixed(1)}%`).join(',')})`;
    const palColor = (arr: any, i: any) => `rgb(${arr[i * 3]},${arr[i * 3 + 1]},${arr[i * 3 + 2]})`;
    function symLegend() {
        return `<h5>符号（随缩放分级显示）</h5><div class="sym">
      <span><svg viewBox="0 0 28 14"><path d="M1 7c6-5 10 5 26 0" stroke="#4b8fc6" stroke-width="2"/></svg>河流（全图只显示干流，放大逐级显示支流）</span>
      <span><svg viewBox="0 0 28 14"><path d="M1 7c6-4 14 4 26 0" stroke="#76694f" stroke-width="1"/></svg>等高线（35 层，低地加密，每 6 层一条计曲线）</span>
      <span><svg viewBox="0 0 28 14"><rect width="28" height="14" rx="3" fill="rgba(214,204,160,.35)"/><path d="M3 4h6M15 4h6M8 10h6M20 10h6" stroke="#9a8556" stroke-width="1.1"/></svg>三角洲平原（地貌符号）</span>
            <span><svg viewBox="0 0 28 14"><rect width="28" height="14" rx="3" fill="rgba(150,186,170,.25)"/><path d="M2 4h5M4 5.5h2M14 4h5M8 10h6M20 10h6" stroke="#447d8c" stroke-width="1.1"/></svg>湿地范围（地貌符号）</span>
      <span><svg viewBox="0 0 28 14"><path d="M11 4h6M11 10h6" stroke="#5b4636" stroke-width="1.4"/></svg>桥梁（地方级起）</span>
      <span><svg viewBox="0 0 28 14"><path d="M1 7h26" stroke="#463428" stroke-width="1.6"/></svg>国界</span>
      <span>${G.MapIcons.svgFort('fort')}边境关塞（区域级起）</span>
      <span>${G.MapIcons.svgRuin()}撤守或废弃旧关（细部级）</span>
      <span><svg viewBox="0 0 28 14"><path d="M1 7h26" stroke="#6e503c" stroke-width="1.2" stroke-dasharray="1.5 2.5"/></svg>国家与部族边疆</span>
      ${G.MapView.roadStrokes(10, appMain.aux.style === 'modern').slice(-3).reverse().map(({color, width}: any, i: any) =>
          `<span><svg viewBox="0 0 28 14"><path d="M1 7h26" stroke="${color}" stroke-width="${width}"/></svg>${'一二三'[i]}级道路</span>`).join('')}
      <span><svg viewBox="0 0 28 14"><path d="M1 7h26" stroke="#24588c" stroke-width="1.5" stroke-dasharray="5 3.5"/><path d="M12 4.2l4 2.8-4 2.8" fill="none" stroke="#1c4e84" stroke-width="1.3"/></svg>${appMain.data?.travel?.maritime ? `海运航线 · ${appMain.data.travel.maritime.shipName}（${appMain.data.travel.maritime.label}）` : '洋流 / 远洋航线（顺流顺风，箭头示航向）'}</span>
      <span><svg viewBox="0 0 28 14"><path d="M1 7h26" stroke="#1a707e" stroke-width="1.4" stroke-dasharray="6 2.5 2 2.5"/></svg>季风航线（冬夏换季往返）</span>
      <span><svg viewBox="0 0 28 14"><path d="M1 7h26" stroke="#4b8fc6" stroke-width="1.6"/><path d="M1 7h26" stroke="#103e70" stroke-width="1.7" stroke-dasharray="5 3.2"/></svg>内河航道</span>
      ${appMain.data && appMain.data.travel.era === 'industrial' ? '<span><svg viewBox="0 0 28 14"><path d="M1 7h26" stroke="#3a3f46" stroke-width="2.5"/><path d="M1 7h26" stroke="#fff" stroke-dasharray="3 3"/></svg>铁路</span>' : ''}
      <span>${G.MapIcons.svgCity('capital')}首都</span>
      <span>${G.MapIcons.svgCity('metro')}大都会</span>
      <span>${G.MapIcons.svgCity('city')}城市</span><span>${G.MapIcons.svgCity('town')}城镇</span><span>${G.MapIcons.svgHoly()}圣城</span>
      <span>${G.MapIcons.svgCity('site')}小聚落</span><span>${G.MapIcons.svgPort()}港口城市（海港、岛港、湖港）</span></div>
      <p style="margin-top:8px">世界级显示首都与大都会。区域级可见一、二级道路，地方级逐步展开三级支路。放大到细部级可见完整路网、小聚落与更多地名。</p>`;
    }
    appMain.refreshLegend = () => renderLegendMain();
    const shareText = (share: any) => (share < 0.001 ? '<0.1' : (100 * share).toFixed(1).replace(/\.0$/, '')) + '%';
    const outletType: any = { ocean: '入海河口', lake: '内陆湖', inland: '内流洼地' };
    const basinLabel = (geo: any, id: any) => {
      const zone = geo.zones?.basin?.find((z: any) => z.c === id);
      const river = zone && geo.riverNames?.[zone.ri];
      return river ? river.name + '流域' : id + ' 号流域';
    };
    function scaleLegend(title: any, ramp: any, ticks: any) {
      const labels = ticks.map(([v, label]: any) => {
        const p = (v - ramp.lo) / (ramp.hi - ramp.lo) * 100;
        return `<span style="left:${p}%">${label}</span>`;
      }).join('');
      return `<h5>${title}</h5><div class="ramp" style="background:${grad(ramp.stops, ramp.lo, ramp.hi)}"></div><div class="geo-ticks">${labels}</div>`;
    }
    function areaLegend(types: any, shares: any, climate: any) {
      const groups = new Map(), groupNames: any = { A: '热带', B: '干旱带', C: '温带', D: '冷温带', E: '极地与高山寒带' };
      const ids = shares.map((_: any, i: any) => i).filter((i: any) => shares[i] > 0);
      if (!climate) ids.sort((a: any, b: any) => shares[b] - shares[a]);
      for (const i of ids) {
        const [name, color] = climate ? [types[i][0] + ' · ' + types[i][1], types[i][2]] : types[i];
        const group = climate ? groupNames[types[i][0][0]] : '生物群系';
        if (!groups.has(group)) groups.set(group, []);
        groups.get(group).push(`<div class="geo-row"><i style="background:${color}"></i><span>${name}</span><b>${escMain(shareText(shares[i]))}</b></div>`);
      }
      return groups.size ? Array.from(groups, ([k, rows]: any) => `<h5>${k}</h5>${rows.join('')}`).join('') : '<p>当前世界没有可分类的陆地。</p>';
    }
    function soilLegend(geo: any, d: any) {
        const share = geo.soilShare || d.soilShare || [], T = G.Soil.TYPES;
        const rows = T.map((_t: any, i: any) => [i, share[i] || 0]).filter(([, v]: any) => v > 0).sort((a: any, b: any) => b[1] - a[1]);
        let h: any = `<p>土类交界处会融入邻近土色。指向地图可查看当地的主要土类。</p><h5>土类（占陆地面积 · 肥力）</h5><div class="soil-leg">${rows.map(([i, v]: any) => `<div class="soil-row" title="${escMain(T[i][6])}"><i style="background:${T[i][2]}"></i><em>${escMain(T[i][1])}</em><span>${escMain(shareText(v))}</span><b title="典型肥力 ${Math.round(T[i][3] * 100)} 分"><u style="width:${Math.round(T[i][3] * 100)}%"></u></b></div>`).join('')}</div>`;
        h += `<p>按成土因素推出：母质（火山灰、河流冲积、盐湖与海滨）、气候（年均温、年降水）、地形（坡度、海拔、洼地）、植被与水文（河漫滩、三角洲、沼泽、冻土）。改地形、画河流后随之变化。</p>`;
        h += d.soilV >= 2 ? '<p>基岩、沉积物和气候共同决定土壤肥力。砂土容易失水，重黏土早期难耕，冶铁术传入后可改善耕作。土类用于描述当地成土条件。</p>'
            : (d.soilV || 0) >= 1 ? '<p>土壤肥力已计入农业潜力：冲积土、黑土、火山灰土最肥，盐碱土、冻土、泥炭与石质薄土最瘦，人口与城市随之分布。</p>'
            : '<p>当前农业估算沿用 1.6.3 以前的规则，未计入本图各土类的肥力差异。</p>';
        return h;
    }
    function topicRow(d: any, kind: any, i: any) {
        const item = topicItems(d, kind)[i];
        const pos = kind === 'country' ? (Number.isFinite(item.lx) && Number.isFinite(item.ly)
            ? { x: item.lx, y: item.ly } : d.cities[item.capital])
            : kind === 'province' ? (d.cities[item.seat] || d.topicAnchors.province[i]) : d.topicAnchors[kind][i];
        const keywords = kind === 'country' ? [item.short, item.formLabel, G.AdminSys.NAME[G.AdminSys.mapClass(item)]].join(' ')
            : kind === 'culture' ? cultureOwnerMain(d, item) : kind === 'religion' ? item.libLabel : '';
        return { kind, i, n: item.name, keywords, t: topicKinds[kind], x: pos?.x, y: pos?.y, z: kind === 'province' ? 7 : 4 };
    }
    function topicSummary(kind: any, i: any, point?: any) {
        const d = appMain.data, item = topicItems(d, kind)[i], panel = mainDollar('topicSummary');
        if (!panel) return;
        let h: any = item ? `<h5>${topicKinds[kind]} · ${escMain(item.name)}</h5>` : `<p>此处未划入${topicKinds[kind]}范围。</p>`;
        if (point && point.country >= 0 && appMain.topic() === 'govern')
            h += `<p>本格实际治理 ${Math.round(point.gov * 100)}%</p>`;
        if (kind === 'country' && item) h += countryProfile(d, item);
        if (kind === 'province' && item)
            h += factsList([['所属国家', d.countries[item.country]?.name || '未指定'], ['治所', d.cities[item.seat]?.name || '未设治所']]);
        if (kind === 'culture' && item) h += factsList([['种族', cultureOwnerMain(d, item)], ['文化库', item.library]]);
        if (kind === 'language' && item && d.mapTables.cultures[item.culture])
            h += factsList([['所属文明', d.mapTables.cultures[item.culture].name]]);
        if (kind === 'religion' && item) {
            const facts = [['宗教库', item.libLabel], ['信仰类型', G.RELIGION_TYPES[item.type]], ['传播方式', G.RELIGION_SPREAD[item.spread]]];
            if (item.doctrines) for (const doctrine of G.HumanRules.DOCTRINES)
                facts.push([doctrine.label, G.HumanRules.doctrineOption(item.doctrines, doctrine.id)?.label]);
            h += factsList(facts.filter(([key, value]: any) => key && value));
        }
        if (kind === 'species' && item) {
            const names = d.mapTables.cultures.filter((c: any) => c.species === item.id).map((c: any) => c.name);
            if (names.length) h += factsList([['所属文明', names.join('、')]]);
        }
        if (point && kind !== 'country' && d.countries[point.country]) {
            const country = d.countries[point.country];
            h += '<h5>' + escMain(country.name) + '</h5>' + countryProfile(d, country);
        }
        if (item && topicRow(d, kind, i).x == null) h += '<p>此项尚无可定位的范围。</p>';
        if (item && kind!=='species') {
            if (d.cfg.soloRolls?.[kind]) h+='<p>此专题单独生成，名称不写入原始世界。</p>';
            else h+='<button type="button" class="topic-rename">名称与改名</button>';
        }
        panel.innerHTML = h;
        panel.querySelector('.topic-rename')?.addEventListener('click',(event:MouseEvent)=>{
            appMain.onRename(kind+':'+i,item.name,event.clientX,event.clientY);
        });
        mainDollar('legend').hidden = false;
        mainDollar('legendBtn').classList.add('open');
        mainDollar('legend').scrollTop = 0;
    }
    document.addEventListener('click',async event=>{
        const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('[data-past]') : null;
        if (!button || button.disabled || !appMain.data) return;
        const id=Number(button.dataset['past']), present=Number(button.dataset['present']);
        const world=appMain.data, archive=!!button.closest('#countryRecord');
        const oldScroll=mainDollar(archive?'infoBody':'legend').scrollTop;
        const view={...map.view};
        const restore=()=>{
            if (appMain.data!==world) return;
            if (G.Timeline.on) G.Timeline.close(true);
            map.stopMotion();
            Object.assign(map.view,view);
            map.clamp();
            map.draw();
            if (archive) {
                mainDollar('infoPanel').hidden=false;
                document.querySelector('[data-tool=info]')?.classList.add('on');
                const field = mainDollar('countryArchive');
                field.value=String(present);
                field.dispatchEvent(new Event('change'));
            } else topicSummary('country',present);
            const panel=mainDollar(archive?'infoBody':'legend');
            panel.scrollTop=oldScroll;
            panel.querySelector(`[data-past="${id}"]`)?.focus({preventScroll:true});
        };
        if (G.Timeline.on) return;
        button.disabled=true;
        mainDollar('infoPanel').hidden=true;
        document.querySelector('[data-tool=info]')?.classList.remove('on');
        mainDollar('legend').hidden=true;
        try {
            await G.Timeline.open();
            if (!G.Timeline.on || world!==appMain.data) return;
            const h=G.Timeline.data, q=h?.polities[id];
            if (!q) {
                restore();
                toastMain('未找到本国对应的历史政权，已返回当代。');
                return;
            }
            G.Timeline.pause();
            G.Timeline.setYear(q.died==null?h.E:Math.max(q.born,q.died-1/12));
            G.Timeline.setFocus(id,false);
            const card = mainDollar('tlFocus');
            const back=document.createElement('button');
            back.type='button';
            back.textContent=archive?'返回国家档案':'返回当代国家';
            back.className='ch-records';
            back.addEventListener('click',restore);
            card.querySelector('.tf-head')?.after(back);
            card.scrollTop=0;
            back.focus({preventScroll:true});
        } catch {
            restore();
            toastMain('本国历史未载入。已保留原视野，可重试。');
        } finally {button.disabled=false;}
    });
    function flyTopic(e: MouseEvent) {
        if (!(e.target instanceof Element)) return;
        const row = e.target.closest<HTMLElement>('[data-fly]');
        if (!row || e.detail > 1) return;
        const [kind, id] = row.dataset['fly']!.split(':');
        pick(topicRow(appMain.data, kind, +id));
    }
    function topicSwatch(kind: any, i: any, name: any, color: any) {
        const id = kind + ':' + i, rename = kind !== 'species' && !appMain.data.cfg.soloRolls?.[kind];
        return `<button class="dj-pick" data-fly="${id}" ${rename ? 'data-name-id="' + id + '"' : ''} title="定位${rename ? ' · 双击改名' : ''}"><span><i style="background:${color}"></i><em>${escMain(name)}</em></span></button>`;
    }
    // 定点只读当前地表。点选时一次取回全年样本，换季只改变读表的两列。
    type PinRow = [string, string];
    type PinSeason = { ts: number; ps: number; monsoon: number };
    type PinPoint = [number, number];
    interface SurfacePin {
        world: object;
        point: PinPoint;
        position: string;
        rows: Record<string, PinRow[]>;
        seasons: PinSeason[];
        base: number;
        section?: [PinPoint, PinPoint];
    }
    let surfacePin: SurfacePin | null = null, pickingSurface = false, pinRequest = 0;
    function surfaceAvailable() {
        return !G.Timeline?.on && !G.Studio?.isOpen && !G.DeepMap?.layer;
    }
    function stopPickingSurface() {
        if (!pickingSurface) return;
        pickingSurface = false;
        pinRequest++;
        mainDollar('map').classList.remove('crosshair');
        refreshSurfacePin();
    }
    function pinSeasons(pin: SurfacePin, now: number) {
        const a = pin.seasons[pin.base], b = pin.seasons[now];
        if (!a || !b) return '<p>这处坐标没有四季样本。</p>';
        const comparison = (label: string, key: keyof PinSeason, digits: number) => {
            const start = a[key].toFixed(digits), end = b[key].toFixed(digits);
            const delta = (Number(end) - Number(start)).toFixed(digits);
            return `<tr><th scope="row">${label}</th><td>${start}</td><td>${end}</td><td>${Number(delta)>0?'+':''}${delta}</td></tr>`;
        };
        return `<label>基准季 <select data-pin-base>${SEASONS.map((s,i) =>
            `<option value="${i}"${pin.base === i ? ' selected' : ''}>${s}</option>`).join('')}</select></label>
            <table><thead><tr><th>同一地点</th><th>${SEASONS[pin.base]}</th><th>${SEASONS[now]}</th><th>差值</th></tr></thead>
            <tbody>${comparison('气温 °C','ts',1)}${comparison('降水 mm/季','ps',0)}${comparison('季风 m/s','monsoon',1)}</tbody></table>
            <p>差值为当季减基准季。切换季节时色标固定。</p>`;
    }
    function surfacePinContent() {
        const pin = surfacePin;
        let h = `<div class="pin-actions"><button type="button" data-probe="pick" aria-pressed="${pickingSurface}">${pickingSurface ? '取消取点' : pin ? '换个位置' : '定点对照'}</button>` +
            (pin ? '<button type="button" data-probe="clear">清除定位</button>' : '') + '</div>';
        if (pickingSurface) h += '<p>点选地图上的一处，Esc 取消。</p>';
        if (!pin) return h;
        const t = appMain.topic(), rows = pin.rows;
        h += '<h5>' + escMain(pin.position) + '</h5>';
        if (t === 'stemp' || t === 'sprecip' || t === 'smonsoon') return h + pinSeasons(pin, appMain.season);
        const keys = t === 'plates' || t === 'terrain' ? ['elev','section','plate','landform']
            : t === 'basin' ? ['basin','discharge','runoff']
            : t === 'scurrent' ? ['current']
            : t === 'koppen' || t === 'biome' ? ['koppen','biome','tann','pann']
            : ['country','govern','province','system','dejure'].includes(t) ? ['date','country','govern','province','admin','title']
            : ['pop','culture','language','religion','species'].includes(t) ? ['date','pop','speciesMix','culture','language','faith','cultureMix','religionMix','shares']
            : ['soil','soilfert','veg','agri','hab','stress'];
        const details = keys.flatMap(k => rows[k] || []);
        return h + (details.length ? factsList(details) : '<p>这处坐标没有本专题的陆地数据。</p>');
    }
    function refreshSurfacePin() {
        const panel = mainDollar('surfacePin');
        if (panel) panel.innerHTML = surfacePinContent();
    }
    // 沿最近的可见板块边界取一条短法线。只在板块图手动取点时查找。
    function plateSamples(groups: Float32Array[][], gx: number, gy: number, W: number, H: number) {
        const shortest = (x:number) => x - Math.round(x/W)*W;
        let best = Math.min(12, 9 / map.view.s) ** 2;
        let hit: { label: string; ends: [PinPoint, PinPoint] } | undefined;
        for (const [kind, lines] of groups.entries()) for (const line of lines) {
            for (let j=2; j<line.length; j+=2) {
                const dx = shortest(line[j] - line[j-2]), dy = line[j+1] - line[j-1];
                const x = shortest(line[j-2] - gx), y = line[j-1] - gy, l2 = dx*dx + dy*dy;
                if (!l2) continue;
                const f = Math.max(0, Math.min(1, -(dx*x + dy*y) / l2));
                const u = x + f*dx, v = y + f*dy, dist = u*u + v*v;
                if (dist >= best) continue;
                best = dist;
                const sample = (s:number):PinPoint => [wrapMeasure(gx + u - dy * s), Math.min(H - .01, Math.max(.01, gy + v + dx * s))];
                const step = 2 / Math.sqrt(l2);
                hit = { label: ['汇聚边界','离散边界','转换断层'][kind], ends: [sample(-step), sample(step)] };
            }
        }
        return hit;
    }
    async function pickSurface(gx: number, gy: number) {
        const world = appMain.data, topic = appMain.topic(), season = appMain.season;
        const request = ++pinRequest;
        gx = wrapMeasure(gx);
        try {
            const { data: p } = await call('probe', {gx, gy, season, topic, wantBasin: true, allSeasons: true});
            if (request !== pinRequest || world !== appMain.data || !surfaceAvailable()) return;
            if (!p) throw new Error('probe');
            const rows: Record<string,PinRow[]> = tipRows({...p, gx, gy}, world);
            const pin: SurfacePin = {
                world, point: [gx,gy], rows, seasons: p.seasons || [], base: (season+2)%4,
                position: `${Math.abs(p.lon).toFixed(2)}°${p.lon<0?'W':'E'} · ${Math.abs(p.lat).toFixed(2)}°${p.lat<0?'S':'N'}`
            };
            if (p.land && !p.lake) {
                if (p.basinOutlet && !world.basins[p.basin-1]) rows['basin'].unshift(['流域','其他小流域']);
                if (Number.isFinite(p.flow)) rows['discharge'] = [['本格年均流量', p.flow>0 && p.flow<1 ? '<1 m³/s' : Math.round(p.flow).toLocaleString()+' m³/s']];
                if (rows['localRunoff']) rows['runoff'] = rows['localRunoff'].slice(0,1);
                const country = world.countries[p.country];
                rows['date'] = [['时点', p.human ? G.HistoryDate.label(p.human.year) + ' · 当前地表' : '当前地表']];
                rows['country'] = [['国家', country?.name || '未划入国家']];
                if (!rows['govern']) rows['govern'] = [['实际治理','无国家治理记录']];
                if (!rows['province']) rows['province'] = [['省份', world.provinces ? '未设省' : '资料未载入']];
                rows['admin'] = rows['admin']?.slice(0,1) || [['行政制度','无制度记录']];
                rows['title'] = rows['dejure']?.slice(0,1) || [['法理','未划入法理范围']];
                if (rows['religion']) rows['faith'] = rows['religion'].slice(0,1);
                rows['shares'] = [['构成依据', rows['cultureMix'] ? '区域人口占比，语言仅列主导项' : '仅列已知主导项，无区域人口占比']];
            }
            const plate = world.plates[p.plate];
            if (plate && topic === 'plates') rows['plate'].unshift(['所属板块',plate.name]);
            const cross = topic === 'plates' && plate ? plateSamples(world.plateSegs, gx, gy, world.W, world.H) : null;
            if (cross) {
                const pair = await Promise.all(cross.ends.map(([x,y]) => call('probe', {gx:x, gy:y, season})));
                if (request !== pinRequest || world !== appMain.data || !surfaceAvailable()) return;
                const [a,b] = pair.map(s => s.data);
                if (a && b && a.plate !== b.plate) {
                    pin.section = cross.ends;
                    const side = (i:number, elev:number) => `${world.plates[i]?.name || '未命名'} · ${elev} m`;
                    rows['section'] = [['构造边界', cross.label],['A 侧',side(a.plate,a.elev)],['B 侧',side(b.plate,b.elev)]];
                } else rows['section'] = [['构造边界', cross.label + ' · 两侧样点未能区分板块']];
            }
            surfacePin = pin;
            map.drawDynamic();
        } catch {
            if (request === pinRequest) toastMain('这处坐标暂时无法读取，请重新取点。');
        } finally {
            if (request === pinRequest) stopPickingSurface();
        }
    }
    mainDollar('legend').addEventListener('click', (event: MouseEvent) => {
        const action = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-probe]')?.dataset['probe'] : '';
        if (!action || !surfaceAvailable()) return;
        if (action === 'clear') {
            surfacePin = null;
            stopPickingSurface();
            map.drawDynamic();
        } else if (pickingSurface) stopPickingSurface();
        else {
            pauseMapInput();
            pickingSurface = true;
            mainDollar('map').classList.add('crosshair');
        }
        refreshSurfacePin();
        mainDollar('surfacePin')?.querySelector('[data-probe="pick"]')?.focus({preventScroll:true});
    });
    mainDollar('legend').addEventListener('change', (event: Event) => {
        if (surfacePin && event.target instanceof HTMLSelectElement && event.target.hasAttribute('data-pin-base')) {
            surfacePin.base = Number(event.target.value);
            refreshSurfacePin();
            mainDollar('surfacePin')?.querySelector('select')?.focus({preventScroll:true});
        }
    });
    appMain.topicSource = (topic: string) => {
        if (!appMain.isBuiltinEarth()) return '';
        if (topic === 'terrain' || topic === 'plates') return '实测底图';
        if (topic === 'compo') return '实测底图与推演结果';
        return '推演结果';
    };
    function soilCopyState() {
        const st = appMain.state;
        if (!st || st.earthReference || st.creation || st.terrainInput || st.humanEdit) return null;
        const oldKey = G.Config.encode(st), next = { ...st, sv: G.Config.SOIL_V };
        const key = G.Config.encode(next);
        if (!recordOf(oldKey) || key === oldKey) return null;
        return { exists: !!recordOf(key), seed: Number(st.seed) };
    }
    function soilComparison() {
        const state = soilCopyState();
        if (!state) return '';
        if (state.exists) return '<p>此种子的新版土壤副本已在星图保存，不会覆盖。</p>';
        return '<p>副本沿用种子 ' + state.seed + '、地形和气候规则。农业、人口及历史会重新推演，人物和标注留在原档。</p>' +
            '<button type="button" class="btn" data-soil-copy>另建新版土壤副本</button>';
    }
    mainDollar('legend').addEventListener('click', (event: MouseEvent) => {
        if (!(event.target instanceof Element) || !event.target.closest('[data-soil-copy]') || !surfaceAvailable()) return;
        const state = soilCopyState();
        if (!state || state.exists) return;
        if (!confirm('保留旧世界，并按新版土壤规则另建副本？沿用原种子和地形规则，农业、人口及历史会重新推演。')) return;
        const next = structuredClone(appMain.state);
        next.sv = G.Config.SOIL_V;
        next.worldName = (appMain.names.world || mainDollar('worldName').textContent) + ' · 新版土壤';
        void generate(next);
    });
    function renderLegendMain() {
        if (!appMain.data)
            return;
        if (G.DeepMap?.layer) return G.DeepMap.legend(scaleLegend);
        const d = appMain.data, t = appMain.topic(), pal = d.pal, geo = G.Studio?.terrainPreview || d;
        mainDollar('legendTitle').textContent = (TOPIC_NAME[t] || '图') + '图例';
        const key = mainDollar('currentKey');
        key.hidden = !(t === 'scurrent' && appMain.sx.currents);
        if (!key.hidden && !key.firstChild) {
            const { warm, cold } = G.Render.CURRENT_INK;
            key.innerHTML = '<span style="--flow-ink:' + warm + '">暖流</span><span style="--flow-ink:' + cold + '">寒流</span>';
        }
        let h: any = '';
        if (t === 'terrain') {
            if (d.magic?.sites.length && appMain.aux.naturals) h += '<h5>魔法地貌</h5><p>海上旋纹是大漩涡，赭红火隙为永燃火原，青白冰脊为霜魂冰原。点选图上的地貌名称可查阅地方传闻。在综合地图中放大可看成片地物。</p>';
            const style = G.Render.STYLES[appMain.aux.style] || G.Render.STYLES.default;
            if (style.political) h += '<h5>政区底色</h5><p>陆地按国家着色，河流与海岸叠绘其上。</p>';
            else if (appMain.aux.elev) h += scaleLegend('海拔（米）', style.land || G.Render.RAMPS.land, [[0, '0'], [1500, '1500'], [3000, '3000'], [6000, '≥6000']]);
            if (appMain.aux.depth) h += scaleLegend('海深（米）', style.sea || G.Render.RAMPS.sea, [[-7000, '≥7000'], [-3500, '3500'], [0, '0']]);
            h += symLegend();
        }
        else if (t === 'compo') {
            const L = G.CompoMap ? G.CompoMap.legend() : '';
            h += `<p>地形水系与植被覆盖画在一张图上：分层淡彩与晕渲看高低，群系水彩看植被，符号按真实的起伏与植被落笔——山越高画得越大，雪线以上是雪山，林越密林冠挤得越紧。放大逐级加密。</p>`;
            h += typeof L === 'string' ? L : `<h5>地貌与植被</h5><div class="cm-legs">${L.t}</div><h5>聚落</h5><div class="cm-legs">${L.p}</div>`;
            h += '<h5>高程底色</h5><p>海拔 700 米以下以群系淡彩为主。向上逐渐叠加海拔色，积雪另由当地雪线决定。</p><div class="sw">' + G.Render.COMPO.hyp.slice(1).map(([m, color]: any) => `<span><i style="background:${color}"></i><em>${m} 米</em></span>`).join('') + '</div>';
            h += `<h5>交通</h5><div class="cm-legs">${typeof L === 'string' ? '' : L.r}</div><div class="sym"><span><svg viewBox="0 0 28 14"><path d="M1 7h26" stroke="#34546a" stroke-dasharray="4 3"/><path d="M12 4.5l3.5 2.5-3.5 2.5" fill="none" stroke="#2a4a62" stroke-width="1.2"/></svg>洋流 / 远洋航线</span><span><svg viewBox="0 0 28 14"><path d="M1 7h26" stroke="#226872" stroke-dasharray="5 2.5 2 2.5"/></svg>季风往返航线</span><span><svg viewBox="0 0 28 14"><path d="M1 7h26" stroke="#4b8fc6" stroke-width="1.6"/><path d="M1 7h26" stroke="#103e70" stroke-width="1.7" stroke-dasharray="5 3.2"/></svg>内河航道</span></div>`;
            h += `<h5>水系与界线</h5><div class="sym"><span><svg viewBox="0 0 28 14"><path d="M1 7c6-5 10 5 26 0" stroke="#4d7590" stroke-width="1.3" fill="none"/></svg>河流（放大逐级显示支流）</span><span><svg viewBox="0 0 28 14"><rect width="28" height="14" fill="#c3d5cf"/><path d="M1 3h26" stroke="#5a4a32" stroke-width="1.4"/><path d="M1 7h26" stroke="#5b7c80" stroke-width=".8" opacity=".75"/><path d="M1 10.5h26" stroke="#5b7c80" stroke-width=".8" opacity=".5"/></svg>海岸线与离岸水线</span><span><svg viewBox="0 0 28 14"><rect width="28" height="14" rx="3" fill="#aec7c4" stroke="#5a4a32" stroke-width=".8"/></svg>湖泊</span><span><svg viewBox="0 0 28 14"><path d="M1 7h26" stroke="#efe6cf" stroke-width="2.6"/><path d="M1 7h26" stroke="#5c3e28" stroke-width="1"/></svg>国界（叠人文图时）</span></div>`;
            if (appMain.aux.humA > 0)
                h += `<h5>人文叠图</h5><p>${escMain((HUM_LAYERS.find((x: any) => x[0] === appMain.aux.hum) || [])[1] || '')} · 不透明度 ${Math.round(appMain.aux.humA * 100)}%。颜色与「人文」里的同名专题图一致；叠图时符号褪成棕墨，只写够大的国名，放大后再显示部众与小国。</p>`;
        }
        else if (t === 'magic' && d.magic) {
            const m = d.magic, pick = m.schools[appMain.magic.mode];
            if (appMain.magic.mode !== 'dominant')
                h += scaleLegend((pick ? escMain(pick.name) : '魔力') + '强度', G.Render.RAMPS.magic, [0, 25, 50, 75, 100].map((n: any) => [n, String(n)]));
            h += '<h5>风系与流向</h5><div class="sw">' + m.schools.map((w: any) => '<span><i style="background:' + w.color + '"></i><em>' + escMain(w.name) + '</em></span>').join('') + '</div>';
            h += '<p>箭头指向魔风去向，金色虚线标出灵脉。圆环越大，节点越强。沿海域追踪风带，放大可看局地支流。</p>';
            h += '<h5>魔力节点 ' + m.nodes.length + ' · 灵脉 ' + m.ley.length + ' · 魔暴 ' + m.storms.length + '</h5>';
            if (d.cfg.magic.flow === 'tide') h += '<p>当前为' + SEASONS[appMain.season] + '。二至时南北半球交替涨落，二分时赤道潮差最大。</p>';
        }
        else if (t === 'koppen') {
          h += '<p>按四季温雨近似划分。冬干大陆性与冬干亚寒带按暖季长短和冬季严寒程度细分。指向陆地可查暖月数及夏冬雨量。表中列出各类占本世界陆地的面积比例。</p>';
          h += areaLegend(d.koppenTypes, geo.koppenShare, true);
        }
        else if (t === 'biome') {
          h += '<p>按热量、水分与海拔划分。颜色在相邻群系间渐变，各群系按其占陆地面积排序。</p>';
          h += areaLegend(d.biomeTypes, geo.biomeShare, false);
        }
        else if (t === 'soil') h += '<h5>类别 · 主要土类</h5>' + soilLegend(geo, d);
        else if (t === 'basin') {
          const colors = geo.basinPalette || pal.basin;
          const rows = geo.basins.map((outlet: any, i: any) => `<div class="geo-row"><i style="background:${palColor(colors, i + 1)}"></i><span>${escMain(basinLabel(geo, i + 1))}<small>${outletType[outlet.kind]}</small></span><b>${outlet.areaKm2.toLocaleString()}</b></div>`);
          if (rows.length) h += '<h5>汇水面积前 ' + Math.min(8, rows.length) + '（km²）</h5>' + rows.slice(0, 8).join('');
          if (rows.length > 8) h += `<details class="geo-more"><summary>其余 ${rows.length - 8} 个流域</summary>${rows.slice(8).join('')}</details>`;
          h += `<div class="geo-row"><i style="background:${palColor(colors, 0)}"></i><span>其他小流域</span></div><p>同色区域汇向同一终点。指向陆地可查出口与本地产流；河道流量还包含来自上游的水。</p>`;
        }
        else if (t === 'agri' || t === 'habit' || t === 'veg') {
          const cover = t === 'veg', ramp = G.Render.RAMPS[t], unit = cover ? '%' : '分';
          const metric = cover ? '比例' : t === 'agri' ? '潜力' : '综合分';
          const meaning = cover ? '根据热量和水分估算植被覆盖比例。' : t === 'agri'
            ? '表示积温、水分、灌溉、坡度和土壤提供的耕作条件。实际产量还取决于耕地和劳动力。'
            : '综合农业潜力、淡水、海岸可达性及季节水热压力。';
          h += scaleLegend(metric + ' · ' + TOPIC_NAME[t] + '（' + unit + '）', ramp, ramp.stops.map(([v]: number[]) => [v, Math.round(v * 100)]));
          h += '<p>' + meaning + ' 仅评估陆地。</p>';
        }
        else if (t === 'pop') {
            const mean = d.stats.populationDensityMean, stops = [[0, '#f6f1e8'], [1, '#f4dfb4'], [2, '#f2b46a'], [3, '#e07a46'], [4, '#b8403c'], [5, '#6e1d3c']];
            h += `<h5>人口密度（人/km²）</h5><div class="ramp" style="background:${grad(stops, 0, 5)}"></div><div class="ramp-l"><span>少</span><span>多</span></div><p>按本世界有人居住陆地的密度分布分级（地图区域经过平滑），无人区不参与分级。有人陆地平均密度 ${fmtDensity(mean)} 人/km²；总人口 ${fmtPopMain(d.stats.population)}</p>`;
        }
        else if (weatherTopics.has(t)) {
          const scales: any = {
            sprecip: ['降水（mm/季）', [[0, '0'], [500, '500'], [1000, '1000'], [1500, '≥1500']]],
            stemp: ['近地气温（°C）', [[-45, '≤−45'], [0, '0'], [20, '20'], [44, '≥44']]],
            smonsoon: ['季风分量（相对年均风，m/s）', [[-5, '≤−5'], [-2.5, '−2.5'], [0, '0'], [2.5, '+2.5'], [5, '≥+5']]],
            scurrent: ['洋流热量贡献（°C）', [[-5, '≤−5'], [-2, '−2'], [0, '0'], [2, '+2'], [5, '≥+5']]]
          };
          const [title, ticks] = scales[t];
          h += scaleLegend((t === 'scurrent' ? '全年' : SEASONS[appMain.season]) + ' · ' + title, G.Render.RAMPS[t], ticks);
          if (t === 'smonsoon') h += '<p>青绿表示相对全年平均风更偏向陆地，棕色表示更偏向海洋。浅灰蓝为海面，米白为陆地。底色显示区域季风，箭头显示当季实际风向。切换冬夏可检查风向是否反转。</p>';
          if (t === 'scurrent') h += '<p>底色表示全年洋流对海温和沿岸气温的影响。粗线描绘主要环流，细线沿邻近海水的真实流向展开。放大可查看区域支流。</p>';
          h += seasonSym();
        }
        else if (t === 'plates') {
            if (d.info.geologyStatus === 'not-generated')
                h += '<p>这张图纸未定义板块构造；当前仅展示地图范围。</p>';
            else if (d.info.geologyStatus === 'hypothetical')
                h += '<p>假想构造：依照导入地形生成，并非从图片反推出真实板块历史。</p>';
            h += `<h5>构造边界</h5><div class="sym"><span><svg viewBox="0 0 28 14"><path d="M1 7h26" stroke="#2f5b4f" stroke-width="2.4"/><path d="M9 7l3-5 3 5z" fill="#2f5b4f"/></svg>汇聚边界（造山 / 海沟 / 岛弧）</span><span><svg viewBox="0 0 28 14"><path d="M1 7h26" stroke="#d14b42" stroke-width="2"/></svg>离散边界（洋中脊 / 裂谷）</span><span><svg viewBox="0 0 28 14"><path d="M1 7h26" stroke="#e09a37" stroke-width="1.7" stroke-dasharray="5 3"/></svg>转换断层</span></div>`;
            if (d.plates.length) {
                h += '<p>汇聚表示相向挤压，离散表示相互远离，转换断层表示侧向错动。底色区分板块。地貌和交通标线在这张图中隐藏，便于辨认边界。</p>';
                h += `<h5>板块</h5><div class="sw">${d.plates.map((p: {name:string}, i: number) => `<span data-name-id="plate:${i}"><i style="background:${palColor(pal.plate, i)}"></i><em>${escMain(p.name)}</em></span>`).join('')}</div>`;
            }
        }
        else if (t === 'poi' || t === 'heritage') {
            h += G.PoiUI ? G.PoiUI.renderLegendHtml(appMain, d) : '<p>兴趣点地图</p>';
        }
        else if (t === 'dejure') {
            if (appMain.djData !== d) {
                appMain.djData = d;
                appMain.djSel = -1;
            }
            const L = (d.dejure || []).map((o: any, i: any) => [o, i]), fam = L.some(([o]: any) => o.chain && o.chain.length), root = !!appMain.djRoot && fam;
            const nm = (o: any) => root ? appMain.dejureRootName(o) : appMain.dejureName(o);
            const inView = ([o]: any) => root ? (o.isRoot && (!o.chain || !o.chain.length)) : o.isTop !== false;
            const size = (o: any) => root ? (o.regionsAll || o.regions) : o.regions;
            const emp = L.filter((x: any) => x[0].rank === 'e' && inView(x)).sort((a: any, b: any) => size(b[0]) - size(a[0])), kin = L.filter((x: any) => x[0].rank === 'k' && inView(x)).sort((a: any, b: any) => size(b[0]) - size(a[0]));
            const row = ([o, i]: any) => `<span class="dj-pick${appMain.djSel === i ? ' on' : ''}" data-dj="${i}" title="${escMain(nm(o) + ' · ' + G.HistoryDate.label(o.created) + '由' + o.founder + '所立' + (o.vacant ? ' · 空缺' : o.holderName ? ' · 今属' + o.holderName : '') + ' · 点击看法理内的国家')}"><i style="background:${palColor(pal.dejure, i)}${o.vacant ? ';opacity:.75' : ''}"></i><em>${escMain(nm(o))}${o.formName && o.form !== 'unitary' ? `<small> ${escMain(o.formName)}</small>` : ''}${o.vacant ? '<small> 空缺</small>' : ''}</em></span>`;
            if (fam)
                h += `<div class="dj-seg"><button data-djv="0" class="${root ? '' : 'on'}">直属头衔</button><button data-djv="1" class="${root ? 'on' : ''}">按法统</button></div>`;
            h += root ? `<p>按法统看：在旧帝国法理之内兴起的帝国，仍画作旧帝国的一部分（淡虚线是法统内部各帝国的分界）。帝国的法理一旦确立便很难消亡——无人承继只是空缺，只有下辖王国尽数离去才断绝。</p>`
                : `<p>每片土地法理上直属的最高头衔：在帝国之内画帝国，否则画王国。法理只沿陆路与窄海峡连成一片；被一国连续统治够久（无法理 30 年、空缺头衔 60 年、他人头衔 120 年）就并入他相邻的王国。帝国无人承继只是空缺，法理照旧存在。帝位怎样运转看法理内的地形：平原大河是<b>大一统</b>，山地破碎是<b>共主邦联</b>，门户向草原敞开是<b>松散宗主</b>，牧地为主是<b>草原汗统</b>。${fam ? '切到“按法统”看各帝国的承继关系。' : ''}</p>`;
            const sel = appMain.djSel >= 0 ? (d.dejure || [])[appMain.djSel] : null;
            if (sel) {
                const o = sel, i = appMain.djSel, all = root && o.membersAll, M = all ? o.membersAll : o.members || [], n = all ? o.memberAllN : o.memberN, none = all ? o.unruledAll : o.unruled;
                const cname = (k: any) => { const c = d.countries[k]; if (!c)
                    return ['—', '']; const L2 = c.liege !== undefined && c.liege >= 0 ? d.countries[c.liege] : null; return [appMain.nameOf ? appMain.nameOf('country:' + k, c.name) : c.name, L2 ? '奉' + (L2.short || L2.name) + '为宗主' : '']; };
                const bar = (k: any, f: any) => { const [a, b] = cname(k); return `<span class="dj-mem" data-name-id="country:${k}" title="${escMain(a + (b ? ' · ' + b : '') + ' · 占法理之地 ' + Math.round(f * 100) + '%')}"><i style="background:${palColor(pal.country, k)}"></i><b>${escMain(a)}${b ? `<small>${escMain(b)}</small>` : ''}</b><s><u style="width:${Math.max(2, f * 100).toFixed(1)}%"></u></s><em>${f < 0.01 ? '<1' : Math.round(f * 100)}%</em></span>`; };
                h += `<div class="dj-card"><div class="dj-hd"><i style="background:${palColor(pal.dejure, i)}"></i><b>${escMain(nm(o))}</b><small>${o.rank === 'e' ? '帝国' : '王国'}</small>${o.x !== null && o.x !== undefined ? `<button data-djfly="${i}" title="在地图上找到它">定位</button>` : ''}<button data-djx="1" title="收起">✕</button></div>`
                    + `<p>${G.HistoryDate.label(o.created)}由${escMain(o.founder)}所立 · ${o.vacant ? '空缺（' + G.HistoryDate.label(o.vacantSince) + '起无人承继）' : (o.holderTitle || '持有者') + ' ' + escMain(o.holderName || '—')}</p>`
                    + (o.formName ? `<p class="dj-form"><b>${escMain(o.formName)}</b>${o.reformed ? '<small>由共主邦联改革而来</small>' : ''}<br>${escMain(o.formDesc)}${o.terrain ? `<span>法理之内：崎岖 ${Math.round(o.terrain.rug * 100)} · 牧地 ${Math.round(o.terrain.pasture * 100)}% · 草原门户 ${Math.round(o.terrain.exposure * 100)}%</span>` : ''}</p>` : '')
                    + (o.chain && o.chain.length ? `<p class="dj-chain">法理上仍属 ${o.chain.map((x: any) => `<b>${escMain(x)}</b>`).join(' · ')}</p>` : '')
                    + (o.heirs && o.heirs.length ? `<p class="dj-chain">其法理之内另立 ${o.heirs.map((x: any) => `<b>${escMain(x)}</b>`).join('、')}</p>` : '')
                    + `<h6>法理范围内现存的国家 <small>${n} 国${all ? ' · 含整个法统' : ''}${o.form === 'confed' && !o.vacant ? ' · 各自独立，共奉 ' + escMain(o.holderName || '') + ' 为共主' : o.form === 'suzerain' && !o.vacant ? ' · 名义上奉 ' + escMain(o.holderName || '') + ' 为宗主' : ''}</small></h6>`
                    + (M.length ? `<div class="dj-mems">${M.map(([k, f]: any) => bar(k, f)).join('')}${n > M.length ? `<span class="dj-more">另有 ${n - M.length} 国</span>` : ''}</div>` : '<p>法理之内已没有国家。</p>')
                    + (none > 0.005 ? `<p class="dj-none">另有 ${Math.round(none * 100)}% 是无国家的部族与荒野</p>` : '');
                if (o.rank === 'e' && o.kingdomsInfo && o.kingdomsInfo.length && (!root || !o.membersAll || true)) {
                    const KI = root ? o.kingdomsInfo : o.kingdomsInfo.filter((K: any) => !K.sub);
                    if (KI.length)
                        h += `<h6>法理王国 <small>${KI.length}</small></h6><div class="dj-kings">${KI.map((K: any) => `<p><b>${escMain(appMain.noPrefix && K.bare ? K.bare + K.suffix : K.name)}</b>${K.sub ? `<small>属${escMain(K.sub)}</small>` : ''}<span>${K.vacant ? '空缺' : '持有 ' + escMain(K.holderName || '—')}</span><em>${K.members.slice(0, 4).map(([k, f]: any) => escMain(cname(k)[0]) + ' ' + Math.round(f * 100) + '%').join('、') || '无国家'}</em></p>`).join('')}</div>`;
                }
                h += '</div>';
            }
            if (emp.length)
                h += `<h5>法理帝国 <small>${emp.length}${root ? ' 个法统' : ''}</small></h5><div class="sw">${emp.map(row).join('')}</div>`;
            h += `<h5>法理王国 <small>${kin.length}</small></h5><div class="sw">${kin.slice(0, 24).map(row).join('')}</div>`;
            if (kin.length > 24)
                h += `<p>另有 ${kin.length - 24} 个王国；在地图上点一处也能看它的法理。</p>`;
            h += `<div class="sw" style="margin-top:8px"><span><i style="background:#e4ddcf"></i><em>有国家而尚无法理</em></span><span><i style="background:#efe6d2"></i><em>部落与游牧空间</em></span></div><p>点名称或在地图上点一处，查看这个头衔法理之内现存的国家。颜色较浅的是空缺头衔：法统犹在，无人承继。</p>`;
        }
        else if (t === 'system' && G.AdminSys) {
            const A = G.AdminSys, cnt: any = {}, area: any = {}, list: any = {};
            let tot: any = 0;
            d.countries.forEach((k: any, i: any) => { const c = A.mapClass(k); cnt[c] = (cnt[c] || 0) + 1; area[c] = (area[c] || 0) + (k.area || 0); tot += k.area || 0; (list[c] = list[c] || []).push([k, i]); });
            const arcane=d.magic ? A.MAGIC_KEYS.filter((c: any)=>cnt[c]) : [];
            const n=arcane.reduce((v: any,c: any)=>v+cnt[c],0);
            h += '<p>同一制度使用同一颜色，附庸颜色较浅。点击国名定位，点地图查看一国详情。' + (d.info.hasHistory ? '历史的「制度」图层可回看历次变化。' : '') + '</p>';
            if (n) h += '<p><b>法师参政 · '+n+' 国</b>　按原有权力结构分别着色。君主个人会施法并不代表法师集团已参政。</p>';
            for (const c of [...arcane,...A.ORDER.filter((k: any)=>!A.MAGIC_KEYS.includes(k))]) {
                if (!cnt[c])
                    continue;
                const col = palColor(pal.system, (list[c].find(([k]: any) => !d.countries[k.liege]) || list[c][0])[1]);
                const top = list[c].sort((a: any,b: any) => b[0].pop - a[0].pop).slice(0, 4);
                h += `<h5><i class="sys-sw" style="background:${col}"></i>${A.NAME[c]} <small>${cnt[c]} 国 · ${Math.round(area[c] / Math.max(1, tot) * 100)}% 国土</small></h5><p class="sys-desc">${A.DESC[c]}</p><div class="sw">${top.map(([k, i]: any) => topicSwatch('country', i, k.name, palColor(pal.system, i))).join('')}${list[c].length > 4 ? `<span><em>等 ${list[c].length} 国</em></span>` : ''}</div>`;
            }
            if (!d.countries.length) h += '<p>当前地图还没有国家。</p>';
            h += `<div class="sw" style="margin-top:8px"><span><i style="background:#efe6d2"></i><em>无国家的部落与游牧空间</em></span><span><i style="background:#f3efe6;border:1px solid #ddd"></i><em>无人荒野 / 冰盖</em></span></div>`;
        }
        else {
            const pk = topicKind(t), list = topicItems(d, pk);
            const items = (list || []).map((x: {name:string}, i: number) => [x, i]);
            if (pk === 'country')
                items.sort((a: any, b: any) => b[0].pop - a[0].pop);
            if (t === 'language')
                h += '<p>仅标主要语言的影响范围，未统计使用者占比。推演初值来自初始人文阶段，手动设定以编辑结果为准。</p>';
            if (t === 'culture' || t === 'religion')
                h += '<p>底色标出主导' + (t === 'culture' ? '文明' : '宗教') + '的影响范围。定点可查当地记录的区域人口构成，色块边界不代表人口比例。</p>';
            if (t === 'species') h += d.info.hasHistory ? '<p>按当地主要种族着色，区域人口可以混居。</p>' : '<p>按绘制的文明所属种族着色。</p>';
            h += `<h5>${TOPIC_NAME[t]}${t === 'govern' ? ' · 颜色越淡，实际控制越弱' : ''}</h5>`;
            if (!items.length) h += !list ? `<p>${topicKinds[pk]}资料未载入。</p>`
                : t === 'province' ? '<p>' + (d.countries.length ? '当前世界尚未设省。国家疆域和治理范围仍可分别查看。' : '当前地表尚无国家，未划分省份。') + '</p>'
                : `<p>暂无${topicKinds[pk]}。</p>`;
            else h += `<p>点击名称定位，点地图查看当地详情。</p><div class="sw">${items.slice(0, 24).map(([x,i]: any) => topicSwatch(pk, i, x.name, palColor(pal[pk], i))).join('')}</div>`;
            if (items.length > 24)
                h += `<p>另有 ${items.length - 24} 项，可在搜索框中查找。</p>`;
            if (pk === 'country') h += `<div class="sw" style="margin-top:8px"><span><i style="background:#efe6d2"></i><em>部落与游牧空间</em></span><span><i style="background:#f3efe6;border:1px solid #ddd"></i><em>无人荒野 / 冰盖</em></span></div>`;
            else h += `<div class="sw" style="margin-top:8px"><span><i style="background:#f3efe6;border:1px solid #ddd"></i><em>未划入${topicKinds[pk]}</em></span></div>`;
            if (pk === 'country') {
                const vas = d.countries.map((k: any, i: any) => [k, i]).filter(([k]: any) => k.liege !== undefined && d.countries[k.liege]);
                if (vas.length)
                    h += `<h5>附庸国 <small>${vas.length} 国 · 内填国色，边框为宗主色</small></h5><div class="sw">${vas.slice(0, 12).map(([k, i]: any) => { const L = d.countries[k.liege], c = palColor(pal.country, i), lc = palColor(pal.country, k.liege); return `<span class="dj-pick" data-fly="country:${i}" data-name-id="country:${i}" title="${escMain(k.name)} 奉 ${escMain(L.name)} 为宗主"><i style="background:${c};box-shadow:inset 0 0 0 1.5px ${lc}"></i><em>${escMain(k.short || k.name)} → ${escMain(L.short || L.name)}</em></span>`; }).join('')}</div>`;
            }
        }
        if (appMain.isBuiltinEarth())
            h = '<h5>地球 · ' + appMain.topicSource(t) + '</h5><p>地形、板块、河流与湖泊采用实测底图。其他专题按当前设定推演，人口和国界不代表现实。</p>' + h;
        if (['soil','agri','habit'].includes(t) && (d.soilV || 0) < G.Config.SOIL_V)
            h = '<h5>此档按旧规则估算</h5><p>' + (d.soilV ? '按土类查表计算肥力。' : '按气候带粗估土壤。') +
                '可对照同种子的地形与气候。新版会按土壤成分重算农业潜力，分值不宜直接比较。</p>' + (surfaceAvailable() ? soilComparison() : '') + h;
        if (surfacePin?.world !== d) surfacePin = null;
        if (surfaceAvailable() && (surfacePin || !['poi','heritage','magic','compo'].includes(t)))
            h = '<section id="surfacePin" aria-label="定点对照">' + surfacePinContent() + '</section>' + h;
        if (topicKinds[topicKind(t)]) h = '<div id="topicSummary"></div>' + h;
        mainDollar('legend').innerHTML = h;
    }
    function seasonSym() {
      const available: {key:string; label:string; on:boolean}[] = appMain.seasonOverlays();
      const active = new Set(available.filter(o => o.on).map(o => o.key));
      const currents = active.has('currents');
      const arrow = (color: string, text: string) => `<span><svg viewBox="0 0 28 14"><path d="M3 7h20M23 7l-5-3M23 7l-5 3" fill="none" stroke="${color}" stroke-width="1.7"/></svg>${text}</span>`;
      let symbols = active.has('wind') ? arrow('currentColor', '箭头指向风吹去的方向，长度表示风速') : '';
      if (currents) {
        const ink = G.Render.CURRENT_INK;
        const stream = (color: any, name: any) => `<span><svg viewBox="0 0 28 14" aria-hidden="true"><g fill="none" stroke="${color}" stroke-linecap="round"><path d="M1 9C10 10 13 3 20 4" stroke-width="1.8"/><path d="M2 6C10 7 12 1 18 2M4 12C11 12 15 6 19 7" stroke-width=".75"/></g><path d="m26 4-7-3 1 3-1 3z" fill="${color}"/></svg>${name}</span>`;
        symbols += stream(ink.warm, '暖流') + stream(ink.cold, '寒流') + stream(ink.neutral, '近中性洋流');
      }
      if (active.has('pressure')) symbols += '<span><b>H / L</b>参考气压的高压 / 低压中心，等压距 4 hPa</span>';
      if (active.has('srivers')) symbols += '<span>蓝色虚线 · 当季流量低于该河段年平均的四分之一</span>';
      const off = available.filter(o => !o.on).map(o => o.label);
      const note = currents ? '<p>箭头指向下游。流经海水的温度偏差超过 +' + G.Render.CURRENT_INK.threshold + ' °C 标为暖流，低于 −' + G.Render.CURRENT_INK.threshold + ' °C 标为寒流。在辅助图层中开启「道路与航线」，可对照观察航线如何顺应洋流与季风展开。</p>' : '';
      return '<h5>当前叠图</h5><div class="sym">' + symbols + '</div>' + note +
          (off.length ? '<p>已关闭 · ' + off.join('、') + '。底色与色标保持不变。</p>' : '') +
          (appMain.topic() === 'scurrent' ? '' : '<p>四季共用同一色标，可定点比较两季。</p>');
    }
    mainDollar('legend').addEventListener('change', (e: any) => {
        const pfEl = e.target.closest('[data-pf]');
        if (pfEl) { appMain.poiFilter = appMain.poiFilter || { wonders: 1, works: 1, naturals: 1, heritage: 1, status: 'all' }; appMain.poiFilter[pfEl.dataset.pf] = pfEl.checked ? 1 : 0; map.draw(); return; }
        const wbEl = e.target.closest('[data-wb]');
        if (wbEl) { appMain.wonderBase = appMain.wonderBase || {}; appMain.wonderBase[wbEl.dataset.wb] = wbEl.checked ? 1 : 0; map.draw(); return; }
        const wkEl = e.target.closest('[data-wkc]');
        if (wkEl) { appMain.workCat = appMain.workCat || { water: 1, transport: 1, defense: 1, reclaim: 1 }; appMain.workCat[wkEl.dataset.wkc] = wkEl.checked ? 1 : 0; map.draw(); return; }
        const ncEl = e.target.closest('[data-nc]');
        if (ncEl) { appMain.natCat = appMain.natCat || { peak: 1, water: 1, canyon: 1, coast: 1, wild: 1 }; appMain.natCat[ncEl.dataset.nc] = ncEl.checked ? 1 : 0; map.draw(); return; }
        const c = e.target.closest('[data-her]');
        if (!c) return;
        appMain.herCat = appMain.herCat || { religious: 1, war: 1, culture: 1 };
        appMain.herCat[c.dataset.her] = c.checked ? 1 : 0;
        map.draw();
    });
    mainDollar('legend').addEventListener('click', flyTopic);
    mainDollar('legend').addEventListener('click', (e: any) => {
        if (!appMain.data)
            return;
        const stBtn = e.target.closest('[data-poi-st]');
        if (stBtn) {
            appMain.poiFilter = appMain.poiFilter || { wonders: 1, works: 1, naturals: 1, heritage: 1, status: 'all' };
            appMain.poiFilter.status = stBtn.dataset.poiSt;
            appMain.poiFilter.showLost = stBtn.dataset.poiSt === 'ruin';
            renderLegendMain();
            map.draw();
            return;
        }
        if (e.target.closest('[data-poi-lists]')) {
            G.PoiUI && G.PoiUI.openWonderLists(appMain);
            return;
        }
        const v = e.target.closest('[data-djv]');
        if (v) {
            appMain.djRoot = v.dataset.djv === '1';
            map.refreshRaster();
            map.draw();
            renderLegendMain();
            return;
        }
        if (e.target.closest('[data-djx]')) {
            appMain.djSel = -1;
            renderLegendMain();
            return;
        }
        const f = e.target.closest('[data-djfly]');
        if (f) {
            const o = appMain.data.dejure[+f.dataset.djfly];
            if (o && o.x !== null)
                map.flyTo(o.x, o.y, Math.max(1.6, map.zoomRel ? map.zoomRel() : 2));
            return;
        }
        const p = e.target.closest('[data-dj]');
        if (p) {
            const i = +p.dataset.dj;
            appMain.djSel = appMain.djSel === i ? -1 : i;
            renderLegendMain();
            mainDollar('legend').scrollTop = 0;
        }
    });
    appMain.selectDejure = (i: any) => { if (!(i >= 0))
        return; appMain.djSel = i; mainDollar('legend').hidden = false; mainDollar('legendBtn').classList.add('open'); renderLegendMain(); mainDollar('legend').scrollTop = 0; };
    mainDollar('legendBtn').onclick = () => {
        const legend = mainDollar('legend');
        legend.hidden = !legend.hidden;
        mainDollar('legendBtn').classList.toggle('open', !legend.hidden);
        if (legend.hidden) stopPickingSurface();
    };
    // ---------- 信息 ----------
    function renderInfo() {
        const d = appMain.data;
        if (!d)
            return;
        const c = d.cfg, s = d.stats, st = appMain.state;
        const q = (id: any) => { const qq = G.Config.Q.find((x: any) => x.id === id); const o = G.Config.optOf(qq, st.a[id]) || qq.o[0]; return o[1] + (o[2] ? ' · ' + o[2] : ''); };
        const polarName: any = { land: '有大陆', ocean: '以海洋为主', separate: '单独大陆', imported: '按导入图纸' };
        const kv = (rows: (string | number)[][]) => `<dl class="kv">${rows.map(([label, value]) => {
            const long = typeof value === 'string' && (value.length > 17 || value.includes(' · '));
            return `<dt${long ? ' class="wide"' : ''}>${label}</dt><dd>${value}</dd>`;
        }).join('')}</dl>`;
        const pal = d.pal;
        const missing=(d.info.ancientSelection||[]).filter((k: any)=>!d.naturals.some((n: any)=>n.proto==='magic-'+G.DataNaturals.ancientKeys[k]));
        const ranked = d.countries.map((k: any,i: any) => [k,i]).sort((a: any,b: any) => b[0].pop - a[0].pop);
        const group = (kind: any,i: any,k: any,sub: any = '') => `<button data-fly="${kind}:${i}" ${kind !== 'species' && !d.cfg.soloRolls?.[kind] ? 'data-name-id="' + kind + ':' + i + '"' : ''}><i style="background:${palColor(pal[kind], i)}"></i><em>${escMain(k.name)}</em><small>${escMain(sub)}</small></button>`;
        mainDollar('infoBody').innerHTML = `
      <h3>${escMain(appMain.names.world || s.worldName + '星')}</h3>
      ${kv([['种子', c.seed], ['网格', `${d.W} × ${d.H}`], ['推演用时', (d.info.ms / 1000).toFixed(1) + ' 秒']])}
      <h3>天文</h3>
      ${kv([['恒星', q('star')], ['半径', c.radius + ' km'], ['一天', c.day + ' 小时'], ['自转', c.retro ? '逆行' : '顺行'], ['公转', `${c.yearDays} 日 · 轴倾角 ${c.tilt}°`], ['卫星与星环', q('moons')], ['环流带', `哈德来 ${d.info.hE}° · 费雷尔 ${d.info.fE}°`]])}
      <h3>地质</h3>
      ${c.magic?.terrain && (c.magic.ancient!=='none' || d.naturals.some((n: any)=>n.metrics?.ancient)) ? kv([['远古地貌',d.naturals.filter((n: any)=>n.metrics.ancient).map((n: any)=>escMain(n.name)+' · '+n.metrics.spanKm+' km').join('、') || ((d.info.terrain && !st.creation) || appMain.isBuiltinEarth() ? '保留底图原始岸线' : c.magic.ancient==='rare' ? '本次没有形成远古地貌' : '未找到符合地形要求的地点')]]) : ''}
      ${missing.length ? kv([['未形成', (c.magic.ancient==='mixed' ? '目标 '+d.info.ancientTarget+' 种，剩余候选 ' : '')+missing.map((k: any)=>G.DataNaturals.ancientNames[k]).join('、')+'（没有足够的适宜海岸或连续陆地）']]) : ''}
      ${d.info.terrainEdited ? kv([['当前地形', '按编辑后的高程更新气候与水系']]) : ''}
      ${appMain.isBuiltinEarth() ? kv([['底图', '实测板块、地形、河流与湖泊'], ['其余图层', '按当前引擎推演']]) : ''}
      ${d.info.terrain && st.terrainInput ? kv([['原始图纸', escMain((st.terrainInput.source?.asset || st.terrainInput.asset).name)], ['算法介入', d.info.terrain.intervention + ' / 100'], ['高程依据', st.terrainInput.processing ? '根据上传图片自动估算' : '原始灰度高度图']]) : ''}
      ${kv([['板块', appMain.isBuiltinEarth() ? d.info.plates + ' 块 · 实测' : d.info.geologyStatus === 'not-generated' ? '图纸未提供构造信息' : d.info.geologyStatus === 'hypothetical' ? `${d.info.plates} 块 · 假想构造` : `${d.info.plates} 块 · ${q('plates').split(' · ')[1]}`], ['初始陆地占比', appMain.isBuiltinEarth() ? '依实测地形' : c.terrainInput ? '依导入图纸及介入设置' : Math.round(c.land * 100) + '%'], ['湖面占陆域（含湖）', (d.info.lakeLandShare * 100).toFixed(2) + '%'], ['北极', polarName[d.info.polar.N]], ['南极', polarName[d.info.polar.S]], ['新大陆', d.info.newWorld ? (appMain.isBuiltinEarth() ? '北美洲、南美洲及其附属岛屿' : '有') : '无'], ['最高峰', Math.round(d.info.maxE) + ' m'], ['最深海沟', Math.round(-d.info.minE) + ' m']])}
      <h3>文明</h3>
      ${kv([['时代', !d.info.hasHistory ? '当前编辑地图 · 尚未推演历史' : s.endYear ? `文明纪元第 ${s.endYear} 年 · ${G.Config.ageLabel(s.endYear)}` : q('era')], ...(d.travel?.maritime ? [['航海能力', `${d.travel.maritime.shipName} · ${d.travel.maritime.label}（单程约 ${d.travel.maritime.maxKm.toLocaleString()} km）`]] : []), ['人口规模', q('era')], ['总人口', fmtPopMain(s.population)], ['环境承载区间', fmtPopMain(s.supportRange[0]) + ' – ' + fmtPopMain(s.supportRange[1])], ['道路 / 海运航线 / 桥梁', `${s.roads} / ${s.seaRoutes} / ${s.bridges}`], ['边疆部族', s.tribes], ['国家', s.countries], ...(s.looseCountries !== undefined ? [['其中游牧、部落等松散政体', s.looseCountries]] : []), ['省份', s.provinces], ['聚落', s.settlements], ['种族 / 文明 / 语言 / 宗教', `${d.species.length} / ${s.cultures} / ${s.languages} / ${s.religions}`], ['无国家管辖陆地（含无人区）', Math.round(s.tribalShare * 100) + '%'], ['有人陆地中的无国家管辖区', (s.independentInhabitedShare * 100).toFixed(1) + '%']])}
      <h3>国家档案</h3>
      ${ranked.length ? `<select id="countryArchive" aria-label="选择国家">${ranked.map(([k,i]: any) => `<option value="${i}">${escMain(k.name)} · ${fmtPopMain(k.pop)}</option>`).join('')}</select><div id="countryRecord"></div>` : '<p>暂无国家</p>'}
      <h3>种族与文明</h3>
      ${d.species.map((s: any,j: any) => {
          const civs = d.mapTables.cultures.map((c: any,i: any) => [c,i]).filter(([c]: any) => c.species === s.id);
          return `<div class="list">${group('species', j, s, civs.length + ' 个文明')}${civs.map(([k,i]: any) => group('culture', i, k, k.library)).join('')}</div>`;
      }).join('')}
      <h3>语言</h3>
      <div class="list">${d.mapTables.languages.map((k: any,i: any) => group('language', i, k, d.mapTables.cultures[k.culture]?.name)).join('')}</div>
      <h3>宗教</h3>
      <div class="list">${d.mapTables.religions.map((k: any,i: any) => group('religion', i, k, k.libLabel)).join('')}</div>`;
        const info = document.getElementById('infoBody');
        if (info) {
            const sections = Array.from(info.querySelectorAll(':scope > h3')).slice(1);
            const jump = document.createElement('select');
            jump.setAttribute('aria-label', '跳转星球档案分组');
            jump.add(new Option('跳转分组', ''));
            sections.forEach((heading, index) => jump.add(new Option(heading.textContent || '', String(index))));
            jump.onchange = () => {
                if (jump.value === '') return;
                sections[Number(jump.value)]?.scrollIntoView({ block: 'start' });
                jump.value = '';
            };
            info.parentElement?.querySelector('header select')?.remove();
            info.parentElement?.querySelector('header h2')?.after(jump);
        }
        const select = mainDollar('countryArchive');
        if (select) {
            const update = () => {
                const i = +select.value, k = d.countries[i];
                mainDollar('countryRecord').innerHTML = `<div class="list">${group('country', i, k, '地图定位')}</div>` + countryProfile(d, k);
            };
            select.onchange = update;
            update();
        }
    }
    mainDollar('infoBody').addEventListener('click', flyTopic);
    // ---------- 地图风格预设 ----------
    const STYLE_LIST = [['default', '地形（默认）', '分层设色与晕渲，外海测绘十字', ['#bcd98f', '#e6b878', '#a6d2ea']], ['antique', '古典羊皮纸', '褐色纸本，宋体注记', ['#e2cf9f', '#a87e58', '#bcc8b7']],
        ['modern', '现代简洁', '浅色地形、橙色道路与蓝色水系', ['#f7f8f7', '#f59c32', '#abcaf7']], ['nautical', '航海图', '海洋分深度带，陆地素色', ['#f2e2ae', '#a6cfe2', '#dceaf2']],
        ['blueprint', '蓝图', '工程蓝底白线', ['#1a4478', '#3a76b4', '#e8f2ff']], ['ink', '水墨', '宣纸水墨，浓淡晕渲', ['#ece7dc', '#8f877b', '#3b3732']], ['night', '夜间', '仅改变地图明暗', ['#0f1c2e', '#344030', '#5e7d99']],
        ['political', '政区图', '粉彩国家色块，细线国界', ['#f7c8d8', '#f8efa2', '#a9d4ee']]];
    function renderStyles() {
        mainDollar('styleGrid').innerHTML = STYLE_LIST.map(([k, n, d, c]: any) => `<button class="style-card${appMain.aux.style === k ? ' on' : ''}" data-style="${k}" aria-pressed="${appMain.aux.style === k}"><i style="background:linear-gradient(135deg,${c[0]} 0 40%,${c[1]} 40% 70%,${c[2]} 70%)"></i><b>${n}</b><small>${d}</small></button>`).join('');
    }
    mainDollar('styleGrid').addEventListener('click', (e: any) => {
        const b = e.target.closest('[data-style]');
        if (!b)
            return;
        appMain.aux.style = b.dataset.style;
        try {
            (window.PlanetPreferences ?? localStorage).setItem('planet-map-style', appMain.aux.style);
        }
        catch { /* */ }
        document.body.dataset['mapStyle'] = appMain.aux.style;
        renderStyles();
        renderLegendMain();
        map.refreshRaster();
        map.draw();
    });
    document.body.dataset['mapStyle'] = appMain.aux.style;
    // ---------- 搜索 ----------
    let index: any = [];
    function buildIndex() {
        appMain.placeRevision = (appMain.placeRevision||0)+1;
        const d = appMain.data;
        index = [];
        for (const kind of Object.keys(topicKinds))
            topicItems(d, kind).forEach((_o: any,i: any) => index.push(topicRow(d, kind, i)));
        const TIER: any = { metropolis: '大都会', city: '城市', town: '城镇', site: '聚落' };
        d.cities.forEach((c: any, ci: any) => index.push({ ci, n: c.name, keywords:c.treeCity?'树下城 树中城 树洞城':'' , t: c.pop === 0 ? '无人聚落' : c.treeCity ? '树中城' : c.refuge ? (({monastery:'冰原隐修城',geothermal:'冰原地热谷城',dome:'冰原冰穹城'} as any))[c.refuge.kind] : c.ancientPort ? (c.ancientPort==='root'?'母树根港':'环海海峡港') : (c.capital !== undefined ? '首都 · ' : c.seat !== undefined ? '省会 · ' : '') + (c.tier === 'site' ? '聚落' : TIER[c.populationTier || c.tier] || '城镇'), x: c.x, y: c.y, z: 10, pop: c.pop }));
        (d.forts || []).forEach((f: any) => { const info = G.FortLifecycle.search(f, Infinity, d.cities, false); if (info)
            index.push({ fort: f.id, n: appMain.nameOf('fort:' + f.id, f.name), keywords:'边关 关塞 '+info.t, ...info }); });
        const tn: any = { ridge: '山岭', hills: '丘陵', range: '山脉', plateau: '高原', plain: '平原', basin: '盆地', peninsula: '半岛', bay: '海湾', snow: '雪山', peak: '山峰', ocean: '大洋', sea: '海域', continent: '大陆', island: '岛屿', lake: '湖泊' };
        d.labels.forEach((l: {name:string;_orig?:string;type:string;x:number;y:number;h:number}) => index.push({ original:l._orig, n: l.name, t: tn[l.type] || '地貌', x: l.x, y: l.y, z: l.type === 'ocean' || l.type === 'continent' ? 1.6 : l.type === 'peak' || l.type === 'snow' ? 12 : 4, pop: l.h }));
        d.plates.forEach((p: any) => index.push({ n: p.name, t: '板块', x: p.x, y: p.y, z: 1.4, plate: true }));
        (d.tribes || []).forEach((t: any) => index.push({ n: t.name, t: '部族', x: t.x, y: t.y, z: 4 }));
        (d.jimis || []).forEach((t: any) => index.push({ n: t.name, t: '羁縻', x: t.x, y: t.y, z: 5 }));
        (d.riverNames || []).forEach((r: any) => { if (!r.offRiver)
            index.push({ n: r.name, t: '河流', x: r.x, y: r.y, z: r.tier >= 2 ? 9 : r.tier === 1 ? 6 : 5 }); });
        (d.wonders || []).forEach((w: any) => {
            const b = G.DataWonders && G.DataWonders.BASES[w.base];
            index.push({ n: appMain.nameOf('wonder:' + w.id, w.name), t: '奇观 · ' + (b ? b.name : w.base), x: w.x, y: w.y, z: 8, wonder: w.id, pop: (w.prestige || 70) * 1e5 });
        });
        (d.works || []).forEach((wk: any) => {
            const c = G.DataWorks && G.DataWorks.CATS[wk.cat];
            index.push({ n: appMain.nameOf('work:' + wk.id, wk.name), t: '重大工程 · ' + (c ? c.name : wk.cat), x: wk.x, y: wk.y, z: 6, work: wk.id, pop: (wk.prestige || 70) * 8e4 });
        });
        (d.naturals || []).forEach((nat: any) => {
            const c = G.DataNaturals && G.DataNaturals.CATS[nat.cat];
            index.push({ n: appMain.nameOf('natural:' + nat.id, nat.name), t: '自然胜景 · ' + (c ? c.name : nat.cat), keywords:nat.proto==='magic-spine'?'巨兽遗脊 巨大生物残骸 巨兽遗骸 巨兽残骸 骸骨 化石':nat.proto==='magic-worldtree'?'望海母树 巨树 世界树':G.DataNaturals.BY_ID[nat.proto]?.name, x: nat.x, y: nat.y, z: 7, natural: nat.id, pop: (nat.prestige || 75) * 9e4 });
        });
        (appMain.customLabels || []).forEach((cl: any) => {
            if (!cl?.text || !cl.pts?.length)
                return;
            const c = G.Inscribe ? G.Inscribe.centerOf(cl, d.W) : cl.pts[0];
            if (c) {
                const flyZ = G.Inscribe?.LEVELS?.[cl.minLv ?? 0]?.fly || 2.5;
                index.push({ n: cl.text, t: '嵌字', x: c[0], y: c[1], z: flyZ, customLabel: cl.id });
            }
        });
    }
    type AtlasEntryMain = { original?:string; n:string; t:string; keywords?:string; ci?:number; i?:number; kind?:string; x?:number; y?:number;
        fort?:string; wonder?:string; work?:string; natural?:string; customLabel?:string; pop?:number; plate?:boolean };
    type AtlasHitMain = {key:string;name:string;kind:string;group:string;weight?:number;aliases?:string[];visit:()=>void};
    appMain.findPlaces = (raw:string,group:string,limit:number) => {
        const query=raw.trim();
        const data=appMain.data;
        const rows:AtlasHitMain[]=[];
        if (!data||!query) return G.PlaceSearch.select(rows,query,group,limit);
        const history=G.Timeline?.on ? G.Timeline.data : null;
        const point=G.PlaceSearch.coordinates(query);
        if (point) {
            const empty=G.PlaceSearch.select([],query,'',limit);
            if (typeof point==='string') return {...empty,notice:point};
            const name=G.CoordReport.formatCoords(point.lat,point.lon,5);
            const x=(point.lon+180)*data.W/360, y=(90-point.lat)*data.H/180;
            const visit=()=>{
                showGlobe(false);
                map.flyTo(x,y,10);
                appMain.highlight={x,y,t:performance.now(),n:name};
            };
            const key='point:'+point.lat+','+point.lon;
            return {...empty,total:1,items:[{name,key,group:'坐标',kind:'定位坐标 · 纬度在前'}],actions:new Map([[key,visit]])};
        }
        const norm=G.PlaceSearch.clean(query);
        const places:AtlasEntryMain[]=index;
        const forts = new Map<string,object>();
        if (history) for (const fort of history.forts||[]) forts.set(fort.id,fort);
        for (const [idx,entry] of places.entries()) {
            let row=entry;
            if (history && row.fort) {
                const fort=forts.get(row.fort);
                const info=fort && G.FortLifecycle.search(fort,G.Timeline.year,history.cities,true);
                if (!info) continue;
                row={...row,...info};
            }
            const source=row.ci!=null ? data.cities[row.ci] : row.kind && row.i!=null ? topicItems(data,row.kind)[row.i] : null;
            const aliases = [row.original, source?._orig,source?._s0,source?._n0,source?.bare,source?.short,row.keywords,
                row.ci!=null && (source.treeCity||source.refuge||source.ancientPort) ? row.t : ''].filter(Boolean);
            if (!row.n || (!G.PlaceSearch.clean(row.n).includes(norm) && !aliases.some((name:string)=>G.PlaceSearch.clean(name).includes(norm)))) continue;
            const domain=row.ci!=null?'城市':row.kind?'人文':row.fort||row.wonder||row.work||row.natural?'兴趣点':row.customLabel?'嵌字':'地理';
            const ref=row.ci??row.i??row.fort??row.wonder??row.work??row.natural??row.customLabel??idx;
            const key=[domain,row.kind||row.t,ref].join(':');
            const detail=[history && row.ci!=null?'当代城市':row.t];
            const country=row.ci!=null ? data.countries?.[source.country] : null;
            if (country?.name) detail.push(country.name);
            if (Number.isFinite(row.x)&&Number.isFinite(row.y)) detail.push(G.CoordReport.formatCoords(90-Number(row.y)/data.H*180,Number(row.x)/data.W*360-180,2));
            rows.push({key,group:domain,name:row.n,kind:detail.join(' · '),aliases,weight:row.pop??0,visit:()=>pick(row)});
        }
        if (history) for (const hit of G.Timeline.archiveSearch(query)) rows.push(hit);
        return G.PlaceSearch.select(rows,query,group,limit);
    };
    let resSel = 0, resList: AtlasEntryMain[] = [];
    mainDollar('q').addEventListener('input', () => {
        const v = mainDollar('q').value.trim();
        if (!v || !appMain.data) {
            mainDollar('results').hidden = true;
            return;
        }
        const history = G.Timeline && G.Timeline.on ? G.Timeline.data : null, selectedYear = history ? G.Timeline.year : Infinity;
        resList = index.map((r: any) => {
            if (!history || !r.fort)
                return r;
            const f = (history.forts || []).find((x: any) => x.id === r.fort), info = f && G.FortLifecycle.search(f, selectedYear, history.cities, true);
            return info ? { ...r, ...info } : null;
        }).filter((r: any) => r && (r.n.includes(v) || r.keywords?.includes(v) || (r.ci!=null && (appMain.data.cities[r.ci].treeCity||appMain.data.cities[r.ci].refuge||appMain.data.cities[r.ci].ancientPort) && r.t.includes(v)))).sort((a: any, b: any) => (Number(!a.n.includes(v)) - Number(!b.n.includes(v))) || (a.n.indexOf(v) - b.n.indexOf(v)) || ((b.pop || 1e9) - (a.pop || 1e9))).slice(0, 9);
        resSel = 0;
        mainDollar('results').innerHTML = resList.length ? resList.map((r: any, i: any) => `<button data-i="${i}" class="${i ? '' : 'on'}"><span>${escMain(r.n)}</span><small>${escMain(r.t)}</small></button>`).join('') : '<button disabled><span>没有找到</span></button>';
        mainDollar('results').hidden = false;
    });
    mainDollar('q').addEventListener('keydown', (e: any) => {
        if (mainDollar('results').hidden)
            return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            resSel = (resSel + (e.key === 'ArrowDown' ? 1 : -1) + resList.length) % resList.length;
            [...mainDollar('results').children].forEach((b: any, i: any) => b.classList.toggle('on', i === resSel));
            e.preventDefault();
        }
        if (e.key === 'Enter' && resList[resSel])
            pick(resList[resSel]);
        if (e.key === 'Escape')
            mainDollar('results').hidden = true;
    });
    mainDollar('results').addEventListener('click', (e: any) => { const b = e.target.closest('[data-i]'); if (b)
        pick(resList[+b.dataset.i]); });
    function pick(r: any) {
        mainDollar('results').hidden = true;
        mainDollar('q').value = r.n;
        if (r.kind) {
            if (!G.Timeline?.on && !G.Studio?.isOpen) {
                if (appMain.tab !== 'human' || topicKind(appMain.topic()) !== r.kind) appMain.setTopic('human', r.kind);
                topicSummary(r.kind, r.i);
            }
            if (r.x == null) return;
        }
        if (r.plate && appMain.tab !== 'plates') {
            appMain.tab = 'plates';
            renderPanelMain();
            onTopicChange();
        }
        if ((r.ci !== undefined || r.fort) && !appMain.aux.cities) {
            appMain.aux.cities = true;
            renderPanelMain();
        } // 搜到的城市要看得见：当前专题关着城市时为它打开
        if (r.wonder && appMain.data) {
            const w = (appMain.data.wonders || []).find((x: any) => x.id === r.wonder);
            if (w && !appMain.aux.wonders) { appMain.aux.wonders = true; renderPanelMain(); }
        }
        if (r.work && appMain.data) {
            const wk = (appMain.data.works || []).find((x: any) => x.id === r.work);
            if (wk && !appMain.aux.works) { appMain.aux.works = true; renderPanelMain(); }
        }
        if (r.natural && appMain.data) {
            const nat = (appMain.data.naturals || []).find((x: any) => x.id === r.natural);
            if (nat && !appMain.aux.naturals) { appMain.aux.naturals = true; renderPanelMain(); }
        }
        if (r.t === '河流' && !appMain.aux.rivers) {
            appMain.aux.rivers = true;
            renderPanelMain();
        }
        if ((r.customLabel || /山|高原|平原|盆地|半岛|海|湾|湖|岛|大陆|大洋|丘陵|岭|地貌/.test(r.t)) && !appMain.aux.names) {
            appMain.aux.names = true;
            renderPanelMain();
        }
        showGlobe(false);
        map.flyTo(r.x, r.y, r.z);
        appMain.highlight = { x: r.x, y: r.y, t: performance.now(), n: r.n };
        if (r.wonder && appMain.data) {
            const w = (appMain.data.wonders || []).find((x: any) => x.id === r.wonder);
            if (w) {
                if (G.PoiUI && G.PoiUI.openWonder) G.PoiUI.openWonder(appMain, w);
                else if (G.City && G.City.openWonder) G.City.openWonder(w);
            }
        }
        else if (r.work && appMain.data) {
            const wk = (appMain.data.works || []).find((x: any) => x.id === r.work);
            if (wk && G.PoiUI && G.PoiUI.openWork) G.PoiUI.openWork(appMain, wk);
        }
        else if (r.natural && appMain.data) {
            const nat = (appMain.data.naturals || []).find((x: any) => x.id === r.natural);
            if (nat && G.PoiUI && G.PoiUI.openNatural) G.PoiUI.openNatural(appMain, nat);
        }
        else if (r.fort && G.City) {
            const f = (appMain.data.forts || []).find((x: any) => x.id === r.fort);
            if (f)
                G.City.openFort(f, G.Timeline && G.Timeline.on ? G.Timeline.year : Infinity);
        }
        else if (r.ci !== undefined && G.City)
            G.City.open(r.ci);
        const tick = () => { map.draw(); if (performance.now() - appMain.highlight.t < 2600)
            requestAnimationFrame(tick); };
        tick();
    }
    document.addEventListener('pointerdown', (e: any) => { if (!e.target.closest('.search'))
        mainDollar('results').hidden = true; if (!e.target.closest('#menu') && !e.target.closest('[data-tool=menu]'))
        mainDollar('menu').hidden = true; });
    // ---------- 工具 ----------
    const tools: any = { route: [null, null], routeRes: null, pick: -1, markers: [] }; // route：起点、途经点…、终点
    type MeasurePoint = [number, number];
    type MeasureMode = 'arc' | 'line' | 'curve' | 'trace';
    type RoutePoint = { x: number; y: number; n: string; city?: number; offset?: number };
    interface MeasureState {
        points: MeasurePoint[];
        bends: (MeasurePoint | undefined)[];
        mode: MeasureMode;
        selected: number;
    }
    const measure: MeasureState = { points: [], bends: [], mode: 'arc', selected: -1 };
    const measureUndo: MeasureState[] = [];
    const routeUndo: (RoutePoint | null)[][] = [];
    const routing = { access: 'mixed', objective: 'time', snapCity: true };
    let clearedTogether = false;
    function rememberRoute() {
        clearedTogether = false;
        routeUndo.push(tools.route.slice());
        if (routeUndo.length > 32) routeUndo.shift();
    }
    function resetMeasurement() {
        measure.points = [];
        measure.bends = [];
        measure.selected = -1;
        measureLegs.length = 0;
    }
    function setTool(t: string | null, btnKey?: string) {
        stopPickingSurface();
        if (t && t!=='hover' && t!=='history') G.DeepMap.surface();
        if (btnKey === 'hover') {
            appMain.hover = !appMain.hover;
            document.querySelector('[data-tool=hover]')!.classList.toggle('on', appMain.hover);
            if (!appMain.hover)
                if (!mainDollar('tip').hidden)
                    mainDollar('tip').hidden = true;
            return;
        }
        // 路线沿“现在”的道路网规划：在历史地图里发起导航时先回到现在
        if (t === 'route' && appMain.tool !== 'route' && G.Timeline && G.Timeline.on) {
            if (!confirm('路线使用当前道路网。要退出历史视角，回到现在规划路线吗？')) return;
            tools.parked = null;
            G.Timeline.close();
            toastMain('路线按现在的道路网规划，已回到现在的地图');
        }
        cancelMeasureGesture();
        if (t !== null)
            tools.parked = null;
        appMain.tool = appMain.tool === t ? null : t;
        if (appMain.tool !== 'inscribe')
            appMain.activeCustomLabelId = null;
        document.querySelectorAll('.rail-btn').forEach((b: any) => { if (b.dataset.tool !== 'hover')
            b.classList.toggle('on', b.dataset.tool === appMain.tool || (b.dataset.tool === 'globe' && !mainDollar('globeWrap').hidden) || (b.dataset.tool === 'info' && !mainDollar('infoPanel').hidden)); });
        mainDollar('map').classList.toggle('crosshair', !!appMain.tool && appMain.tool !== 'info');
        updateToolCard();
        map.draw();
    }
    // 交出左侧栏时只暂停取点，保留路线、量线和已写入的标注。
    function pauseMapInput() {
        stopPickingSurface();
        if (!appMain.tool) return;
        tools.pick = -1;
        setTool(null);
    }
    appMain.pauseMapInput = pauseMapInput;
    function clearTools() {
        surfacePin = null;
        stopPickingSurface();
        cancelMeasureGesture();
        resetMeasurement();
        clearedTogether = false;
        measureUndo.length = routeUndo.length = 0;
        tools.route = [null, null]; invalidateRoute(); tools.pick = -1; appMain.tool = null; appMain.activeCustomLabelId = null; mainDollar('toolCard').hidden = true; document.querySelectorAll('.rail-btn').forEach((b: any) => { if (b.dataset.tool !== 'hover')
        b.classList.remove('on'); }); }
    mainDollar('rail').addEventListener('click', (e: any) => {
        const b = e.target.closest('.rail-btn');
        if (!b)
            return;
        if (!appMain.data && b.dataset.tool !== 'menu') {
            toastMain('先创建或打开一个世界');
            return;
        }
        const t = b.dataset.tool;
        if (t !== 'menu' && !mainDollar('home').hidden)
            G.Home.hide(); // 首页上点工具：回到地图再用
        if (t === 'menu') {
            mainDollar('menu').hidden = !mainDollar('menu').hidden;
            return;
        }
        if (t === 'style') {
            const p = mainDollar('stylePanel');
            p.hidden = !p.hidden;
            renderStyles();
            document.querySelector('[data-tool=style]')!.classList.toggle('on', !p.hidden);
            return;
        }
        if (t === 'hover') {
            openTipPanel(mainDollar('tipPanel').hidden);
            return;
        }
        if (t === 'globe') {
            appMain.presentMap(mainDollar('globeWrap').hidden ? 'planet' : 'flat');
            return;
        }
        if (t === 'history' && appMain.data?.info.hasHistory === false) {
            void G.Studio.buildHistoryCopy();
            return;
        }
        if (t === 'history') {
            if (!G.Timeline)
                return;
            const entering = !G.Timeline.on;
            G.Timeline.toggle();
            if (entering) {
                if (G.DeepMap.kind) {
                    toastMain('拖动时间轴查看本层纪年，点选事件回到当年的城址');
                    return;
                }
                const h = appMain.topics.human, l = HIST_OF[h] || 'state', n = TOPIC_NAME[h] || '';
                toastMain(TOPIC_OF[l] === h ? `「${n}」进入历史视角：拖动时间轴看它的演变` : `「${n}」没有单独的历史记录，以${HIST_NAME[l]}的历史展开`);
            }
            return;
        }
        if (t === 'marker' && G.Evidence) {
            if (G.DeepMap.layer) G.DeepMap.surface();
            if (G.Studio?.isOpen) {
                toastMain('先退出编辑，再在地图上摆标签');
                return;
            }
            G.Evidence.toggle();
            return;
        } // 标记升级为标签系统（侦探墙）
        if (t === 'edit') {
            if (G.Studio) {
                if (G.Studio.isOpen)
                    G.Studio.exit();
                else if (appMain.state)
                    G.Studio.editWorld(appMain.state, appMain.names.world || mainDollar('worldName').textContent);
            }
            return;
        }
        if (t === 'info') {
            mainDollar('infoPanel').hidden = !mainDollar('infoPanel').hidden;
            b.classList.toggle('on', !mainDollar('infoPanel').hidden);
            return;
        }
        if (!mainDollar('globeWrap').hidden)
            showGlobe(false);
        setTool(t);
    });
    mainDollar('searchRoute').onclick = () => { if (appMain.data) {
        showGlobe(false);
        if (appMain.tool !== 'route')
            setTool('route');
    } };
    // 打开历史地图：规划好的路线属于“现在”，先收起（路线保留），关闭历史后原样恢复
    const hasRoute = () => tools.route.some(Boolean) || !!tools.routeRes;
    // 历史并入人文图：点「历史」时，当前（或上次选的）人文专题图进入它自己的历史视角；在历史里换图层，人文专题跟着换，回到现在仍是同一张图
    const HIST_OF: any = { country: 'state', govern: 'state', pop: 'pop', poi: 'state', heritage: 'state', province: 'prov', dejure: 'dejure', system: 'sys', culture: 'culture', language: 'culture', species: 'culture', religion: 'religion' };
    appMain.addPoiMarker = (gx: any, gy: any, label: any) => {
        if (!appMain.data) return;
        const wx = ((gx % appMain.data.W) + appMain.data.W) % appMain.data.W;
        if (G.Evidence && typeof G.Evidence.addWorldPin === 'function') {
            G.Evidence.addWorldPin({ x: wx, y: gy, label: String(label || '') });
        } else {
            tools.markers.push({ x: wx, y: gy, n: label });
            saveMarkers();
        }
        map.draw();
    };
    appMain.jumpToHistoryYear = (year: any, gx: any, gy: any) => {
        const go = () => {
            if (G.Timeline && G.Timeline.on) {
                if (typeof G.Timeline.setYear === 'function') G.Timeline.setYear(year);
                else if (typeof G.Timeline.jump === 'function') G.Timeline.jump(year);
                if (gx !== undefined && gy !== undefined) map.flyTo(gx, gy, 5.5);
            }
        };
        if (G.Timeline && G.Timeline.on) { go(); return; }
        const btn = document.querySelector<HTMLButtonElement>('[data-tool="history"]')!;
        if (btn) btn.click();
        let tries = 0;
        const iv = setInterval(() => {
            tries++;
            if (G.Timeline && G.Timeline.on && G.Timeline.data) { clearInterval(iv); go(); }
            else if (tries > 40) clearInterval(iv);
        }, 180);
    };
    const TOPIC_OF: any = { pop: 'pop', state: 'country', prov: 'province', dejure: 'dejure', sys: 'system', culture: 'culture', religion: 'religion' };
    const HIST_NAME: any = { state: '国家疆域', prov: '省份疆域', dejure: '法理疆域', sys: '行政制度', culture: '文明影响范围', religion: '宗教影响范围' };
    appMain.historyLayerFor = () => HIST_OF[appMain.topics.human] || 'state';
    appMain.onHistoryLayer = (l: any) => { const t = TOPIC_OF[l]; if (t && HIST_OF[appMain.topics.human] !== l)
        appMain.topics.human = t; };
    // 取同一年、同一辖区的人口与法师数，避免与含附庸的户口总数混用。
    appMain.mageCount = (state: any) => {
        const pct = state.mages * 100 / state.population;
        const share = pct < .01 ? '不足 0.01' : String(+pct.toFixed(2));
        return state.mages.toLocaleString('zh-CN')+' 人（占 '+share+'%）';
    };
    appMain.syncHistoryLayer = () => { if (!G.Timeline || !G.Timeline.on)
        return; const l = HIST_OF[appMain.topics.human]; if (l && G.Timeline.layer !== l)
        G.Timeline.setLayer(l); };
    appMain.onHistory = (on: any) => {
        setTimeout(() => appMain.renderTipPanel && appMain.renderTipPanel(), 0); // 悬浮信息面板换成历史 / 现在的那一套
        if (on) {
            if (appMain.tool !== 'route') pauseMapInput();
            const wasRoute = appMain.tool === 'route';
            if (wasRoute) {
                tools.pick = -1;
                setTool('route');
            }
            tools.parked = wasRoute ? 'route' : null;
            if (hasRoute())
                toastMain('已收起规划的路线，关闭历史地图后恢复');
        }
        else {
            const p = tools.parked;
            tools.parked = null;
            if (p === 'route' && !appMain.tool && hasRoute())
                setTool('route');
        }
    };
    // ---------- 球体：沿用用户生成器的天体与球面显示（独立页面，按需加载） ----------
    let globeSent = false, globeLoaded = false, globeHadWorld = false, globeGen = 0;
    function showGlobe(on: boolean): void {
        const wrap = mainDollar('globeWrap');
        let frame = mainDollar('globeFrame') as HTMLIFrameElement | null;
        if (!on && !wrap.hidden && globeSent) {
            // Keep the old viewport dimensions until the ground has been picked.
            (frame?.contentWindow as (Window & { globeSyncMap?: () => void }) | null)?.globeSyncMap?.();
        }
        // Both projections request their own visible tiles. Do not schedule
        // a competing queue for the hidden editor at its previous location.
        map.planetViewport = on;
        if (on) map.cancelTiles();
        wrap.hidden = !on;
        document.querySelector('[data-tool=globe]')!.classList.toggle('on', on);
        if (!on) {
            if (frame && frame.contentWindow)
                frame.contentWindow.postMessage({ type: 'globe-visibility', visible: false }, location.origin);
            map.resize();
            return;
        }
        if (!mainDollar('tip').hidden)
            mainDollar('tip').hidden = true;
        if (!frame) {
            frame = document.createElement('iframe');
            frame.id = 'globeFrame';
            frame.src = 'globe/globe.html';
            frame.title = '球体';
            wrap.appendChild(frame);
        }
        else if (!globeSent && globeLoaded) {
            if (globeHadWorld) {
                globeLoaded = false;
                globeHadWorld = false;
                globeGen++;
                frame.contentWindow?.location.reload();
            } else if (frame.contentWindow) {
                frame.contentWindow.postMessage({ type: 'globe-visibility', visible: true }, location.origin);
                sendGlobe(frame.contentWindow).catch((err: Error) => {
                    console.error(err);
                    (frame?.contentWindow as (Window & { WorldAtlasMapLoading?: { fail?: (m: string) => void } }) | null)?.WorldAtlasMapLoading?.fail?.('球体数据准备失败：' + err.message);
                });
            }
        }
        else if (frame.contentWindow) {
            frame.contentWindow.postMessage({ type: 'globe-visibility', visible: true }, location.origin);
            if (globeSent && appMain.magic && ['magic','compo'].includes(appMain.topic()))
                frame.contentWindow.postMessage({type:'globe-magic-view',options:G.MagicMap.globeOptions(appMain)},location.origin);
        }
    }
    function bitmapFrom(rgba: ArrayBufferView | ArrayBuffer, w: number, h: number) {
        let bytes: Uint8ClampedArray<ArrayBuffer>;
        if (ArrayBuffer.isView(rgba)) {
            bytes = rgba.buffer instanceof ArrayBuffer
                ? new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength)
                : new Uint8ClampedArray(new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength));
        } else {
            bytes = new Uint8ClampedArray(rgba);
        }
        const data = new ImageData(bytes, w, h);
        return createImageBitmap(data, { imageOrientation: 'flipY', colorSpaceConversion: 'none' });
    }
    // The 3D natural surface owns "terrain". All cartographic keys resolve to
    // the editor's live topic, with the same season, style and layer settings.
    const planetTopicsMain = new Map<string, string>([
        ...TOPICS.geo.map(([key]): [string, string] => [key, 'geo']),
        ...TOPICS.human.map(([key]): [string, string] => [key, 'human']),
        ['sprecip', 'season'], ['stemp', 'season'], ['smonsoon', 'season'], ['scurrent', 'season'], ['plates', 'plates']
    ]);
    appMain.selectPlanetTheme = (key: string): void => {
        const topic = key === 'terrainMap' ? 'terrain' : key;
        const tab = planetTopicsMain.get(topic);
        if (tab && topic !== appMain.topic()) appMain.setTopic(tab, topic);
    };
    let preferPlanetMain = true;
    try { preferPlanetMain = (window.PlanetPreferences ?? localStorage).getItem('planet-map-view') !== 'flat'; }
    catch { /* A session preference still works without persistent settings. */ }
    function planetThemeMain(): string | null {
        const topic: string = appMain.topic();
        if (!planetTopicsMain.has(topic) || (topic === 'magic' && !appMain.data?.magic)) return null;
        return topic === 'terrain' ? 'terrainMap' : topic;
    }
    appMain.planetTheme = planetThemeMain;
    appMain.setPlanetSeason = (index: number): void => {
        if (appMain.tab !== 'season' || !Number.isInteger(index) || !SEASONS[index]) return;
        appMain.season = index;
        onTopicChange();
    };
    appMain.planetLayers = () => AUX.filter(([key]) => TOPIC_AUX.includes(key))
        .map(([key, label]) => ({ key, label, on: !!appMain.aux[key] }));
    appMain.setPlanetLayer = (key: string, visible: boolean): void => {
        if (!TOPIC_AUX.includes(key)) return;
        appMain.aux[key] = visible;
        if (!mainDollar('layerPanel').hidden) renderPanelMain();
        map.refreshRaster();
        map.draw();
        renderLegendMain();
    };
    function sendPlanetThemeMain(): void {
        if (!globeSent || mainDollar('globeWrap').hidden) return;
        const frame = mainDollar('globeFrame') as HTMLIFrameElement | null;
        frame?.contentWindow?.postMessage({ type: 'globe-theme', key: planetThemeMain() ?? 'terrain' }, location.origin);
    }
    appMain.presentMap = (choice?: 'planet' | 'flat'): void => {
        // Tools and unsupported topics temporarily use the drafting canvas.
        // Only an explicit choice should replace the preferred scene.
        if (choice) {
            preferPlanetMain = choice === 'planet';
            try { (window.PlanetPreferences ?? localStorage).setItem('planet-map-view', choice); }
            catch { /* Keep the preference in this session. */ }
        }
        const visible = preferPlanetMain && !!appMain.data && !G.DeepMap.layer &&
            !G.Timeline?.on && !G.Studio?.isOpen && (choice === 'planet' || !!planetThemeMain());
        if (visible === mainDollar('globeWrap').hidden) showGlobe(visible);
        if (visible) sendPlanetThemeMain();
    };
    // Magic retains its interactive wind texture. The other projections both
    // composite the live MapView through renderViewportExport.
    appMain.globeTheme = async function(key: string, options: unknown) {
        if (key === 'magic' && appMain.data?.magic) return G.MagicMap.globeTexture(appMain, options);
        throw new Error('没有这个球体专题');
    };
    function isGlobeAssets(value: unknown, pixels: number): value is GlobeAssetsWor {
        if (!value || typeof value !== 'object') return false;
        const a = value as Partial<GlobeAssetsWor>, t = a.terrain, c = a.climate;
        if (c !== undefined && (!c || !Number.isInteger(c.width) || c.width < 1 || c.width > 1024
            || !Number.isInteger(c.height) || c.height < 1 || c.height > 512
            || !(c.air instanceof Uint8Array) || !(c.surface instanceof Uint8Array)
            || c.air.length !== 16 * c.width * c.height || c.surface.length !== c.air.length)) return false;
        return [a.albedo, a.water, a.relief].every(buf => buf instanceof Uint8ClampedArray && buf.length === pixels * 4)
            && !!t && Number.isInteger(t.width) && t.width > 0 && Number.isInteger(t.height) && t.height > 0
            && t.elevation instanceof Int16Array && t.elevation.length === t.width * t.height
            && t.colors instanceof Uint8Array && t.colors.length === 4 * t.elevation.length
            && (t.ecology === undefined || (t.ecology instanceof Uint8Array && t.ecology.length === 2 * t.elevation.length))
            && Number.isFinite(t.seed) && Number.isFinite(t.radiusKm) && t.radiusKm > 0;
    }
    async function sendGlobe(win: Window): Promise<void> {
        const d = appMain.data;
        if (!d)
            return;
        const myGen = ++globeGen;
        const w = 4096, h = 2048; // 全球总览，近景由球体按需分块生成。
        const a: unknown = await call('globeAssets', { w, h });
        if (!isGlobeAssets(a, w * h)) throw new Error('球体地表数据不完整');
        const settled = await Promise.allSettled([bitmapFrom(a.albedo, w, h), bitmapFrom(a.water, w, h), bitmapFrom(a.relief, w, h)]);
        const firstErr = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
        if (firstErr) {
            for (const r of settled) if (r.status === 'fulfilled') r.value.close();
            throw firstErr.reason;
        }
        const [albedo, water, relief] = settled.map(r => (r as PromiseFulfilledResult<ImageBitmap>).value);
        if (myGen !== globeGen || appMain.data !== d || win !== (mainDollar('globeFrame') as HTMLIFrameElement | null)?.contentWindow) {
            for (const img of [albedo, water, relief]) img.close();
            return;
        }
        const themes: Record<string, { label: string }> = {};
        const magic = d.magic && G.MagicMap.globeOptions(appMain);
        for (const key of planetTopicsMain.keys()) {
            if (key !== 'magic' || magic) themes[key === 'terrain' ? 'terrainMap' : key] = { label: TOPIC_NAME[key] };
        }
        const lon = (gx: number) => gx / d.W * 360 - 180, lat = (gy: number) => 90 - gy / d.H * 180;
        const places = magic ? G.MagicMap.globePlaces(appMain) : [];
        d.countries.forEach((k: { lx?: number; ly: number; lsize?: number; short?: string; name: string }, ki: number) => { if (k.lx !== undefined && (k.lsize || 0) >= 3)
            places.push({ name: appMain.names['country:' + ki] || k.short || k.name, kind: 'state', lon: lon(k.lx), lat: lat(k.ly) }); });
        d.cities.forEach((c: { x: number; y: number; name: string; capital?: number; tier?: string; magicCity?: { legendary?: boolean } }) => { if (c.capital !== undefined || c.tier === 'metropolis')
            places.push({ name: c.name + (c.magicCity?.legendary ? ' · 传说方位' : ''), kind: 'city', major: c.capital !== undefined, lon: lon(c.x), lat: lat(c.y) }); });
        const wonders: { x: number; y: number; name: string; legendary?: boolean; now: string; prestige?: number }[] = d.wonders || [];
        wonders.filter(w => w.now !== 'lost' && w.now !== 'ruin').sort((a, b) => (b.prestige || 0) - (a.prestige || 0)).slice(0, 14).forEach(w => {
            places.push({ name: '◆ ' + w.name + (w.legendary ? ' · 传说方位' : ''), kind: 'city', major: true, lon: lon(w.x), lat: lat(w.y) });
        });
        const c = d.cfg;
        const { terrain, climate } = a;
        const buffers: Transferable[] = [albedo, water, relief, terrain.elevation.buffer, terrain.colors.buffer];
        if (terrain.ecology) buffers.push(terrain.ecology.buffer);
        if (climate) buffers.push(climate.surface.buffer, climate.air.buffer);
        const msg = { type: 'globe-world', worldKey: appMain.worldKey(), visible: !mainDollar('globeWrap').hidden, name: mainDollar('worldName').textContent, cfg: { seed: c.seed >>> 0, radius: c.radius, day: c.day, retro: c.retro, yearDays: c.yearDays, tilt: c.tilt, moons: c.moons, moonCount: c.moonCount }, albedo, water, relief, terrain, climate, themes, places, magic };
        win.postMessage({ ...msg, themeKey: planetThemeMain() ?? 'terrain' }, location.origin, buffers);
        globeHadWorld = true;
        globeSent = true;
    }
    window.addEventListener('message', (e: MessageEvent) => {
        const f = mainDollar('globeFrame') as HTMLIFrameElement | null;
        if (!f || e.source !== f.contentWindow || e.origin !== location.origin || !e.data || typeof e.data !== 'object')
            return;
        if (e.data.type === 'globe-loaded') {
            globeLoaded = true;
            globeHadWorld = false;
            const visible = !mainDollar('globeWrap').hidden;
            f.contentWindow?.postMessage({ type: 'globe-visibility', visible }, location.origin);
            if (!visible || !f.contentWindow) return;
            const loading = (f.contentWindow as Window & { WorldAtlasMapLoading?: { fail?: (m: string) => void } }).WorldAtlasMapLoading;
            sendGlobe(f.contentWindow).catch((err: Error) => {
                console.error(err);
                loading?.fail?.('球体数据准备失败：' + err.message);
            });
        }
        if (e.data.type === 'globe-ready') sendPlanetThemeMain();
        if (e.data.type === 'globe-error') {
            globeSent = false;
            globeHadWorld = false;
            if (!mainDollar('globeWrap').hidden) {
                showGlobe(false);
                toastMain('星球地图载入失败，已切换到平面制图');
            }
        }
        if (appMain.data?.magic && ['globe-magic-texture','globe-magic-probe'].includes(e.data.type))
            G.MagicMap.globeRequest(appMain,e);
        if (e.data.type === 'globe-close')
            appMain.presentMap('flat');
    });
    const D2R = Math.PI / 180;
    function gc(a: MeasurePoint, b: MeasurePoint) {
        const d = appMain.data, la1 = (90 - a[1] / d.H * 180) * D2R, la2 = (90 - b[1] / d.H * 180) * D2R, dl = (b[0] - a[0]) / d.W * 2 * Math.PI;
        const h = Math.sin((la2 - la1) / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dl / 2) ** 2;
        return 2 * d.cfg.radius * Math.asin(Math.min(1, Math.sqrt(h)));
    }
    function wrapMeasure(x: number): number {
        const W = appMain.data.W;
        return (x % W + W) % W;
    }
    function nearMeasure(x: number, ref: number): number {
        const W = appMain.data.W;
        const dx = (x - ref) % W;
        return ref + (Math.abs(dx) > W / 2 ? dx - Math.sign(dx) * W : dx);
    }
    function gcPath(a: MeasurePoint, b: MeasurePoint, radians: number): MeasurePoint[] {
        const { W, H } = appMain.data;
        const vector = ([x, y]: MeasurePoint) => {
            const lat = (0.5 - y / H) * Math.PI, lon = (x / W - 0.5) * 2 * Math.PI;
            return [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)];
        };
        const A = vector(a), B = vector(b), n = Math.max(2, Math.ceil(radians / D2R));
        let tangent = B.map((v, i) => v - A[i] * Math.cos(radians));
        // 对跖点选一条确定的短弧，反转时仍经过相同的半球。
        if (Math.hypot(...tangent) < 1e-10) {
            if (radians < 1e-6) return [a, b];
            const axis = Math.abs(A[2]) > .95 ? 0 : 2;
            tangent = A.map((v, i) => Number(i === axis) - v * A[axis]);
        }
        const length = Math.hypot(...tangent);
        const path: MeasurePoint[] = [a];
        for (let i = 1; i < n; i++) {
            const t = i / n * radians;
            const [x, y, z] = A.map((v, j) => v * Math.cos(t) + tangent[j] / length * Math.sin(t));
            const lon = Math.atan2(y, x), lat = Math.atan2(z, Math.hypot(x, y));
            path.push([(lon / (2 * Math.PI) + .5) * W, (.5 - lat / Math.PI) * H]);
        }
        path.push(b);
        return path;
    }
    function blendPoint(a: MeasurePoint, b: MeasurePoint, t: number): MeasurePoint {
        return [a[0] * (1 - t) + b[0] * t, a[1] * (1 - t) + b[1] * t];
    }
    function measureLeg(a: MeasurePoint, b: MeasurePoint, bend: MeasurePoint | undefined, mode: MeasureMode) {
        const { W, H, cfg } = appMain.data;
        const direct = gc(a, b), radians = direct / cfg.radius;
        const end: MeasurePoint = [nearMeasure(b[0], a[0]), b[1]];
        const middle = blendPoint(a, end, .5);
        const control: MeasurePoint = bend ? [nearMeasure(bend[0], middle[0]), bend[1]] : middle;
        let path: MeasurePoint[], km = direct;
        if (mode === 'arc') {
            path = gcPath(a, b, radians);
        } else {
            // 图上直线、描线和二次贝塞尔按经纬度加密，在球面累加，与画布比例无关。
            const span = (p: MeasurePoint, q: MeasurePoint) =>
                Math.hypot((p[0] - q[0]) * 360 / W, (p[1] - q[1]) * 180 / H);
            const curve = mode === 'curve';
            const degrees = curve ? 2 * Math.max(span(a, control), span(control, end)) : span(a, end);
            const n = Math.max(curve ? 16 : 2, Math.ceil(degrees * 4));
            path = [a];
            km = 0;
            for (let i = 1; i <= n; i++) {
                const t = i / n;
                const point = curve ? blendPoint(blendPoint(a, control, t), blendPoint(control, end, t), t) : blendPoint(a, end, t);
                km += gc(path[i - 1], point);
                path.push(point);
            }
        }
        const p = path[1], lat = (.5 - a[1] / H) * Math.PI, lat2 = (.5 - p[1] / H) * Math.PI;
        const dl = (p[0] - a[0]) / W * 2 * Math.PI;
        const bearing = Math.atan2(Math.sin(dl) * Math.cos(lat2),
            Math.cos(lat) * Math.sin(lat2) - Math.sin(lat) * Math.cos(lat2) * Math.cos(dl));
        const antipodal = mode === 'arc' && Math.PI - radians < 1e-5;
        const direction = km < .0005 || antipodal || Math.abs(Math.cos(lat)) < 1e-10
            ? '—' : Math.round(bearing / D2R + 360) % 360 + '°';
        return { a, b, bend, mode, control, end, path, km, direction, antipodal };
    }
    const measureLegs: ReturnType<typeof measureLeg>[] = [];
    function measureTotal() {
        const { points, bends, mode } = measure;
        measureLegs.length = Math.max(0, points.length - 1);
        let sum = 0;
        for (let i = 0; i < measureLegs.length; i++) {
            const old = measureLegs[i], a = points[i], b = points[i + 1];
            if (!old || old.a !== a || old.b !== b || old.bend !== bends[i] || old.mode !== mode)
                measureLegs[i] = measureLeg(a, b, bends[i], mode);
            sum += measureLegs[i].km;
        }
        return sum;
    }
    function formatMeasure(km: number) {
        if (km < 1) return Math.round(km * 1000).toLocaleString() + ' m';
        return km.toLocaleString(undefined, { maximumFractionDigits: km < 10 ? 2 : km < 100 ? 1 : 0 }) + ' km';
    }
    function measureSnapshot(): MeasureState {
        return { ...measure, points: measure.points.slice(), bends: measure.bends.slice() };
    }
    function rememberMeasure(before = measureSnapshot()) {
        clearedTogether = false;
        measureUndo.push(before);
        if (measureUndo.length > 32) measureUndo.shift();
    }
    function insertMeasurement(index: number, point: MeasurePoint, fraction = .5) {
        const { points, bends } = measure;
        if (index && index < points.length) {
            measureTotal();
            const leg = measureLegs[index - 1];
            // 用 de Casteljau 分割曲线，插入原曲线上的点不会抹掉两侧弯度。
            const split = measure.mode === 'curve';
            bends.splice(index - 1, 1, split ? blendPoint(leg.a, leg.control, fraction) : undefined,
                split ? blendPoint(leg.control, leg.end, fraction) : undefined);
        } else if (points.length) bends.push(undefined);
        points.splice(index, 0, point);
        measure.selected = index;
    }
    function removeMeasurement(index: number) {
        const { points, bends } = measure;
        if (index === 0) bends.shift();
        else if (index === points.length - 1) bends.pop();
        else bends.splice(index - 1, 2, undefined);
        points.splice(index, 1);
        measure.selected = Math.min(index, points.length - 1);
    }
    type ToolCity = { name: string; x: number; y: number; tier: string; country: number; prov: number };
    function nearestCity(sx: number, sy: number, r = 16) {
        let best: ToolCity | null = null, bd = r;
        for (const c of appMain.data.cities)
            for (const k of map.copies()) {
                const [x, y] = map.toScreen(c.x + k * appMain.data.W, c.y);
                const dd = Math.hypot(x - sx, y - sy);
                if (dd < bd) {
                    bd = dd;
                    best = c;
                }
            }
        return best;
    }
    function routePoint([x, y]: MeasurePoint, snap: boolean): RoutePoint {
        const [sx, sy] = map.toScreen(x, y);
        const c = snap ? nearestCity(sx, sy) : null;
        return c ? { x: c.x, y: c.y, n: c.name, city: appMain.data.cities.indexOf(c), offset: gc([x, y], [c.x, c.y]) }
            : { x, y, n: (x / appMain.data.W * 360 - 180).toFixed(3) + '°, ' + (90 - y / appMain.data.H * 180).toFixed(3) + '°' };
    }
    appMain.onMapClick = async (gx: number, gy: number, sx: number, sy: number) => {
        const d = appMain.data;
        if (!d || gy < 0 || gy >= d.H)
            return;
        if (pickingSurface && !appMain.tool && surfaceAvailable() && !mainDollar('legend').hidden) {
            await pickSurface(gx,gy);
            return;
        }
        if (appMain.tool === 'route') {
            const slot = routeSlot();
            if (slot < 0) {
                const index = routeSectionAt(gx, gy);
                if (index >= 0) selectSection(index, true);
                else toastMain('要改点，请先在路线卡中点对应的“选点”。');
                return;
            }
            const p = routePoint([wrapMeasure(gx), gy], routing.snapCity);
            rememberRoute();
            tools.route[slot] = p;
            tools.pick = -1;
            invalidateRoute();
            updateToolCard();
            map.draw();
            if (tools.route.every(Boolean))
                await runRoute();
        }
        else if (appMain.tool === 'measure') {
            rememberMeasure();
            insertMeasurement(measure.points.length, [wrapMeasure(gx), gy]);
            updateToolCard();
            map.draw();
        }
        else if (appMain.tool === 'inscribe' && G.Inscribe) {
            G.Inscribe.onMapClick(gx, gy, sx, sy);
        }
        else if (appMain.tool === 'marker') {
            tools.markers.push({ x: ((gx % d.W) + d.W) % d.W, y: gy, n: '标记 ' + (tools.markers.length + 1) });
            saveMarkers();
            updateToolCard(true);
            map.draw();
        }
        else if (G.Timeline && G.Timeline.on) {
            const fort = G.Timeline.fortAt(sx, sy);
            if (fort)
                G.City.openFort(fort, G.Timeline.year);
            else
                G.Timeline.click(sx, sy); // 时间线：点城市看它的兴衰
        }
        else if (G.City) {
            const target = map.detailAt(sx, sy);
            if (target) {
                map.detail.inspect(target, [gx, gy]);
                return;
            }
            const topic = appMain.topic(), kind = topicKind(topic);
            if (appMain.tab === 'human' && topicKinds[kind] && !TOUCH && !G.Studio?.isOpen) {
                const { data: point } = await call('probe', {gx, gy, season: appMain.season});
                if (d === appMain.data && topic === appMain.topic() && point?.land)
                    topicSummary(kind, point[kind], point);
                return;
            }
            if (appMain.tab === 'human' && appMain.topic() === 'dejure' && !TOUCH) {
                const m = await call('probe', { gx, gy, season: appMain.season });
                const p = m && m.data;
                if (p && p.land) {
                    const k = appMain.djRoot && p.dejureRoot >= 0 ? p.dejureRoot : p.dejure;
                    if (k >= 0)
                        appMain.selectDejure(k);
                    else {
                        appMain.djSel = -1;
                        renderLegendMain();
                    }
                }
            }
            else if (TOUCH && appMain.hover) {
                if (!mainDollar('tip').hidden)
                    mainDollar('tip').hidden = true;
                else
                    appMain.onHover({ offsetX: sx, offsetY: sy });
            } // 触屏没有悬停：轻点查看该处信息，再点收起
        }
    };
    appMain.routeFromCity = (idx: number, slot: number) => {
        const c = appMain.data.cities[idx];
        if (appMain.tool !== 'route') {
            document.querySelector<HTMLElement>('[data-tool=route]')?.click();
            if (appMain.tool !== 'route') return;
        }
        rememberRoute();
        tools.pick = -1;
        const p = { x: c.x, y: c.y, n: c.name, city: idx };
        if (slot === 0)
            tools.route[0] = p;
        else
            tools.route[tools.route.length - 1] = p;
        invalidateRoute();
        updateToolCard();
        map.draw();
        if (tools.route.every(Boolean))
            runRoute();
    };
    let routeRevision = 0;
    let currentRouteRequest: number | undefined;
    function routeSlot(): number {
        return tools.pick >= 0 ? tools.pick : tools.route.findIndex((v: RoutePoint | null) => !v);
    }
    function cancelRouteRequest(reason = 'AbortError') {
        if (currentRouteRequest === undefined) return;
        const request = pending.get(currentRouteRequest);
        pending.delete(currentRouteRequest);
        currentRouteRequest = undefined;
        request?.reject(new DOMException('本次路线请求已结束', reason));
    }
    function invalidateRoute() {
        cancelRouteRequest();
        routeRevision++;
        tools.busy = false;
        tools.routeRes = null;
        tools.segment = -1;
    }
    async function runRoute() {
        if (!tools.route.every(Boolean))
            return;
        invalidateRoute();
        const revision = routeRevision;
        tools.busy = true;
        updateToolCard();
        map.draw();
        let timeout: number | undefined;
        try {
            const points = tools.route.map(({ x, y, city }: RoutePoint) => ({ x, y, city }));
            points[0].policy = { access: routing.access, objective: routing.objective };
            const request = call('route', { points, mode: tools.mode || 'walk' });
            currentRouteRequest = request.requestId;
            timeout = window.setTimeout(() => {
                if (revision === routeRevision) cancelRouteRequest('TimeoutError');
            }, 45000);
            const m = await request;
            if (revision === routeRevision)
                tools.routeRes = m.data ? prepareRoute(m.data) : { fail: true, reason: '路网尚未就绪，请等地图加载完成后重试。' };
        } catch (error: unknown) {
            if (revision === routeRevision) {
                const name = error instanceof Error ? error.name : '';
                const reason = name === 'AbortError' ? '本次规划已取消。' : name === 'TimeoutError'
                    ? '规划超时，请减少途经点后重试。' : '路线计算失败，请重试。';
                tools.routeRes = { fail: true, reason };
            }
        } finally {
            window.clearTimeout(timeout);
            if (revision === routeRevision) {
                currentRouteRequest = undefined;
                tools.busy = false;
                updateToolCard();
                map.draw();
            }
        }
    }
    const fmtDays = (d: number) => d === 0 ? '0 小时' : d < 1 ? Math.max(1, Math.round(d * (appMain.data ? appMain.data.cfg.day : 24))) + ' 小时' : d < 10 ? d.toFixed(1) + ' 天' : Math.round(d) + ' 天';
    function pointText([x, y]: MeasurePoint, digits = 3) {
        const { W, H } = appMain.data;
        return (wrapMeasure(x) / W * 360 - 180).toFixed(digits) + '°, ' + (90 - y / H * 180).toFixed(digits) + '°';
    }
    function cityCandidate(c: ToolCity, index: number) {
        const d = appMain.data;
        const tiers: Record<string, string> = { metropolis: '大都会', city: '城市', town: '城镇', site: '聚落' };
        const region = [d.countries[c.country]?.name, d.provinces[c.prov]?.name].filter(Boolean).join(' / ') || '未划区';
        return `${c.name} · ${region} · ${tiers[c.tier] || '聚落'} · ${pointText([c.x, c.y])} · #${index + 1}`;
    }
    function toolCities() {
        return '<datalist id="navCities"></datalist>';
    }
    mainDollar('toolCard').addEventListener('focusin', (e: FocusEvent) => {
        if (!(e.target instanceof HTMLInputElement) || e.target.getAttribute('list') !== 'navCities') return;
        const options = e.target.list;
        if (options && !options.children.length)
            options.innerHTML = appMain.data.cities.map((c: ToolCity, i: number) =>
                '<option value="' + escMain(cityCandidate(c, i)) + '">').join('');
    });
    function resolveToolCity(value: string): number {
        const cities: ToolCity[] = appMain.data.cities;
        const suffix = value.match(/ · #(\d+)$/);
        if (suffix) {
            const index = Number(suffix[1]) - 1;
            if (cities[index] && cityCandidate(cities[index], index) === value) return index;
        }
        const both = cities.flatMap((city, i) => city.name === value ? [i] : []);
        if (both.length === 1) return both[0];
        toastMain(both.length ? '有多个同名地点，请按国省和坐标选择。' : '没有找到这个地点，已保留原点。请从候选中选择。');
        return -1;
    }
    interface ToolSection {
        cls: string;
        start: number;
        end: number;
        startDay: number;
        endDay: number;
        label: string;
        from: string;
        to: string;
        km: number;
    }
    interface ToolJourney {
        pts: Float32Array;
        shipName: string;
        segments: ToolSection[];
    }
    function prepareRoute(result: ToolJourney | { fail: true }) {
        if ('fail' in result) return result;
        const names: Record<string, string> = {
            trunk: '一级道路', regional: '二级道路', local: '三级道路', sea: result.shipName + '渡运',
            canal: '运河水运', rail: '铁路', path: '小路', offroad: '越野', river: '河运', imperial: '工程道路'
        };
        const d = appMain.data, p = result.pts, lookup = new Map<string, string>();
        const key = (x: number, y: number) => wrapMeasure(x).toFixed(3) + ',' + y.toFixed(3);
        for (const c of d.cities) lookup.set(key(c.x, c.y), c.name);
        const at = (k: number): MeasurePoint => [p[2 * k], p[2 * k + 1]];
        const where = (k: number) => lookup.get(key(...at(k))) || pointText(at(k), 2);
        for (const part of result.segments) {
            part.label = names[part.cls] || part.cls;
            part.from = where(part.start);
            part.to = where(part.end);
            part.km = 0;
            for (let i = part.start; i < part.end; i++) {
                const a = at(i), b = at(i + 1);
                const dx = (nearMeasure(b[0], a[0]) - a[0]) * Math.cos((.5 - (a[1] + b[1]) / 2 / d.H) * Math.PI);
                part.km += part.cls === 'offroad' ? gc(a, b) : Math.hypot(dx, a[1] - b[1]) * 2 * Math.PI * d.cfg.radius / d.W;
            }
        }
        return result;
    }
    function routeSectionAt(x: number, y: number) {
        const route: ToolJourney | null = tools.routeRes;
        if (!route?.segments) return -1;
        const p = route.pts;
        let best = -1, limit = 8 / map.view.s;
        route.segments.forEach((part, index) => {
            for (let k = 2 * part.start; k < 2 * part.end; k += 2) {
                const dx = p[k + 2] - p[k], dy = p[k + 3] - p[k + 1];
                const rx = nearMeasure(x, p[k]) - p[k], ry = y - p[k + 1];
                const t = Math.max(0, Math.min(1, (rx * dx + ry * dy) / (dx * dx + dy * dy || 1)));
                const distance = Math.hypot(rx - dx * t, ry - dy * t);
                if (distance < limit) { best = index; limit = distance; }
            }
        });
        return best;
    }
    function selectSection(index: number, fromMap = false) {
        tools.segment = tools.segment === index && !fromMap ? -1 : index;
        document.querySelectorAll<HTMLElement>('#toolCard [data-route-section]').forEach(button => {
            const selected = Number(button.dataset['routeSection']) === tools.segment;
            button.setAttribute('aria-pressed', String(selected));
            if (selected && fromMap) button.scrollIntoView({ block: 'center' });
        });
        map.draw();
    }
    async function copyToolReport() {
        let rows: string[];
        if (appMain.tool === 'measure') {
            const km = measureTotal();
            let sum = 0;
            rows = [`测距 · ${formatMeasure(km)}${measure.mode === 'arc' ? ' · 大圆短弧' : ' · 估算'}`, '节点\t经纬度\t本段\t累计\t初始方位'];
            measure.points.forEach((p, i) => {
                const leg = measureLegs[i - 1];
                sum += leg?.km || 0;
                rows.push([i + 1, pointText(p, 5), formatMeasure(leg?.km || 0), formatMeasure(sum), leg?.direction || '—'].join('\t'));
                if (i && measure.mode === 'curve') rows.push('控制点\t' + pointText(leg.control, 5));
            });
        } else {
            const result = tools.routeRes;
            rows = tools.route.map((p: RoutePoint, i: number) => [i + 1, p.n, pointText([p.x, p.y], 5)].join('\t'));
            const stops = result.passed.map((stop: {city: number}) => appMain.data.cities[stop.city]?.name).filter(Boolean);
            rows.push(`交通 · ${result.km} km · ${fmtDays(result.days)}`, '途经地点\t' + stops.join(' → '), '方式\t起点\t终点\t里程\t耗时');
            for (const s of result.segments as ToolSection[])
                rows.push([s.label, s.from, s.to, formatMeasure(s.km), fmtDays(s.endDay - s.startDay)].join('\t'));
        }
        const ok = await G.CoordReport.copyText(rows.join('\n'));
        toastMain(ok ? '已复制坐标和分段表' : '未能复制，请检查剪贴板权限。');
    }
    function clearBothButton(): string {
        if (!measure.points.length || !hasRoute()) return '';
        return '<div class="tool-actions"><button class="chip" data-tc="clear-both">同时清除测量与路线…</button></div>';
    }
    function updateToolCard(focusName?: boolean) {
        const card = mainDollar('toolCard');
        if (!appMain.tool) {
            card.hidden = true;
            return;
        }
        card.hidden = false;
        if (appMain.tool === 'route') {
            const r = tools.route, res = tools.routeRes, tp = appMain.data.travel || { modes: [], note: '' }, last = r.length - 1;
            const mode = tools.mode || 'walk';
            const modes = tp.modes.map((m: { id: string; label: string }) =>
                `<button class="chip${mode === m.id ? ' on' : ''}" data-mode="${m.id}" aria-pressed="${mode === m.id}">${escMain(m.label)}</button>`).join('');
            const slot = (p: RoutePoint | null, i: number) => {
                const tag = i === 0 ? '起' : i === last ? '终' : '经', cls = i === 0 ? 'st' : i === last ? 'en' : 'vi';
                const name = i === 0 ? '起点' : i === last ? '终点' : '途经点 ' + i;
                return `<div class="nav-slot"><i class="nav-dot ${cls}">${tag}</i><input list="navCities" data-slot="${i}" aria-label="${name}" placeholder="${name}地名或地图选点" value="${p ? escMain(p.n) : ''}">
                    <button class="nav-pick${tools.pick === i ? ' on' : ''}" data-pick="${i}" title="在地图上选点">选点</button>${i > 0 && i < last ? `<button class="nav-x" data-unvia="${i}" aria-label="移除${name}">✕</button>` : ''}</div>
                    ${p?.offset ? `<small>已吸附${p.city === undefined ? '节点' : '城市'}，偏移 ${formatMeasure(p.offset)}</small>` : ''}`;
            };
            const policy = (key: 'access' | 'objective', options: Record<string, string>) =>
                Object.entries(options).map(([id, label]) => `<option value="${id}"${routing[key] === id ? ' selected' : ''}>${label}</option>`).join('');
            const year = appMain.data.info.hasHistory && appMain.data.stats.endYear;
            const slotIndex = routeSlot();
            const editing = slotIndex === 0 ? '起点' : slotIndex === last ? '终点' : '途经点 ' + slotIndex;
            let h = `<h4>${year ? G.Config.ageLabel(year) : '路线导航'} · 当前路网<button class="chip" data-tc="finish">完成</button></h4>
                ${res && !res.fail ? `<div class="nav-total">交通 ${formatMeasure(res.km)} · ${fmtDays(res.days)}</div>` : ''}
                ${slotIndex >= 0 ? `<p class="nav-hint">正在选取${editing}，可输入地名或点击地图。</p>` : ''}
                <div class="nav-slots">${r.map(slot).join('')}</div>
                <div class="tool-actions"><button class="chip" data-tc="via">＋ 途经点</button><button class="chip" data-tc="ends">交换两端</button>
                ${last > 1 ? '<button class="chip" data-tc="swap">倒转整程</button>' : ''}
                <button class="chip" data-tc="undo"${routeUndo.length ? '' : ' disabled'}>${clearedTogether ? '撤销全清' : '撤销'}</button><button class="chip" data-tc="clear">清除路线</button></div>
                <label class="tool-snap"><input type="checkbox" data-route-snap${routing.snapCity ? ' checked' : ''}>地图取点吸附城市（16 像素内）</label>
                <div class="tool-actions">${modes}</div>
                <div class="tool-actions"><select data-policy="access" aria-label="允许的道路">${policy('access', {road:'只走道路', ferry:'可渡运', mixed:'可越野'})}</select>
                <select data-policy="objective" aria-label="路线偏好">${policy('objective', {distance:'距离最短', time:'时间最少'})}</select>
                <button class="chip" title="只沿道路检查各段能否连通" data-tc="check"${r.every(Boolean) ? '' : ' disabled'}>检查连通</button></div>
                <small>${routing.access === 'road' ? '仅沿道路，不含渡运、铁路和越野。' : routing.access === 'ferry' ? '道路与水运，须从路网节点出发。' : '允许道路、水运、所选铁路和越野接驳。'}</small>${toolCities()}`;
            if (r.every(Boolean)) {
                let direct = 0;
                for (let i = 1; i <= last; i++) direct += gc([r[i - 1].x, r[i - 1].y], [r[i].x, r[i].y]);
                const delta = res && !res.fail ? res.km - direct : null;
                h += `<p class="nav-hint">大圆 ${formatMeasure(direct)}${delta === null ? '' : ` · 交通 ${formatMeasure(res.km)} · 差值 ${delta < -.5 ? '−' : '+'}${Math.round(Math.abs(delta)).toLocaleString()} km`}</p>`;
            }
            if (res?.access) {
                h += `<details class="nav-stops"${res.fail ? ' open' : ''}><summary>${res.fail ? '接入点检查' : '路网连通 · 查看接入点'}</summary>${res.access.map((a: {node: number; km: number; joined: boolean}, i: number) =>
                    a.node < 0 ? `<small>第 ${i + 1} 点 · 无接入点</small>` : `<small>第 ${i + 1} 点 · 节点 #${a.node} · 偏移 ${formatMeasure(a.km)}${!a.joined ? ` <button class="chip" data-join="${i}">吸附到节点</button>` : ''}</small>`).join('')}</details>`;
            }
            if (tools.busy)
                h += '<p class="nav-hint" role="status">正在按所选条件规划… <button class="chip" data-tc="cancel">取消请求</button></p>';
            else if (res && res.fail)
                h += `<p class="nav-hint" role="status">${Number.isInteger(res.leg) ? '第 ' + (res.leg + 1) + ' 段不可达。' : ''}${escMain(res.reason || '请核对起终点、交通方式和航线。')}</p>
                    <button class="chip" data-tc="retry">重新规划</button>`;
            else if (res) {
                const stops: string[] = [];
                for (const stop of res.passed) {
                    const name = appMain.data.cities[stop.city]?.name;
                    if (name && stops.at(-1) !== name) stops.push(name);
                }
                if (res.seaKm || res.canalKm || res.railKm) {
                    const transfers = [[res.shipName, res.seaKm], ['运河水运', res.canalKm], ['铁路', res.railKm]];
                    h += `<small>${transfers.filter(([, km]) => km).map(([name, km]) =>
                        escMain(name) + ' ' + formatMeasure(km)).join(' · ')}</small>`;
                }
                if (res.worksPassed?.length) h += `<small>经由重大工程 · ${res.worksPassed.map(escMain).join('、')}</small>`;
                if (res.legs.length > 1)
                    h += `<div class="nav-legs">${res.legs.map((L: { km: number; days: number }, k: number) => `<span>第 ${k + 1} 段 ${L.km.toLocaleString()} km · ${fmtDays(L.days)}</span>`).join('')}</div>`;
                if (stops.length) h += `<details class="nav-stops"><summary>途经地点 · ${stops.length}</summary>${stops.map(escMain).join(' → ')}</details>`;
                h += '<div class="tool-actions"><button class="chip" data-tc="copy">复制行程与坐标</button><button class="chip" data-tc="export">导出路线</button></div>';
                const segments: ToolSection[] = res.segments || [];
                if (segments.length) {
                    h += '<p class="nav-hint">点击分段高亮地图，点击路线查看分段。</p>';
                    h += `<ol class="nav-steps">${segments.map((part, index) =>
                        `<li><button data-route-section="${index}" aria-pressed="${tools.segment === index}"><span>${index + 1}</span><b>${escMain(part.label)}</b><span>${formatMeasure(part.km)} · ${fmtDays(part.endDay - part.startDay)}</span><span class="nav-ends">${escMain(part.from)} → ${escMain(part.to)}</span></button></li>`
                    ).join('')}</ol>`;
                }
                const note = routing.access === 'road' ? tp.note.split('。')[0] + '。' : tp.note;
                h += `<p class="nav-note">交通技术档 · ${tp.era === 'industrial' ? '早期工业' : '前工业'}。${escMain(note)}${routing.access === 'mixed' ? ' 越野按实际地形和坡度减速。' : ''}</p>`;
            }
            else
                h += '<p class="nav-hint">填好起点和终点后自动规划；可添加多个途经点，按顺序经过。</p>';
            card.innerHTML = h + clearBothButton();
        }
        else if (appMain.tool === 'measure') {
            const { points, mode, selected } = measure, p = points[selected], count = points.length;
            const names = { arc: '大圆短弧', line: count > 2 ? '图上折线' : '图上直线', curve: '自由曲线', trace: '手绘描线' };
            const total = measureTotal(), open = card.querySelector('.measure-edit')?.open;
            let cumulative = 0;
            const rows = measureLegs.map((leg, i) => {
                cumulative += leg.km;
                return `<tr><th scope="row">${i + 1}→${i + 2}</th><td>${formatMeasure(leg.km)}</td><td>${formatMeasure(cumulative)}</td><td>${leg.direction}</td></tr>`;
            });
            card.innerHTML = `<h4>测距<button class="chip" data-tc="finish">完成并保留</button></h4>
                <div class="tool-actions">${Object.entries({arc:'大圆', line:'直线 / 折线', curve:'曲线', trace:'描线'}).map(([id, label]) =>
                    `<button class="chip${mode === id ? ' on' : ''}" data-shape="${id}" aria-pressed="${mode === id}">${label}</button>`).join('')}</div>
                <div class="measure-readout" aria-live="polite"><div class="big">${count > 1 ? formatMeasure(total) : ''}</div>
                ${names[mode]} · ${count} 个点${mode === 'arc' ? '' : ' · 估算，每步 ≤ 0.25°'}</div>
                <p class="nav-hint">${mode === 'trace' ? '按住拖动描线，按住 Shift 拖动可平移。' : mode === 'curve' ? '拖动蓝色控制点弯曲线段，点线上的 ＋ 插入节点。' : '点击地图加点，拖动编号改位置，点线上的 ＋ 补点。'}</p>
                ${measureLegs.some(leg => leg.antipodal) ? '<p class="nav-hint">接近对跖点，路径可能不唯一。请加途经点指定方向。</p>' : ''}
                <div class="tool-actions"><button class="chip" data-tc="undo"${measureUndo.length ? '' : ' disabled'}>${clearedTogether ? '撤销全清' : '撤销'}</button>
                    <button class="chip" data-tc="reverse"${count < 2 ? ' disabled' : ''}>反转</button>
                    <button class="chip" data-tc="clear"${count ? '' : ' disabled'}>清除测量</button></div>
                ${p ? `<details class="measure-edit"${open ? ' open' : ''}><summary>编辑节点 · ${selected + 1} ${selected === 0 ? '起点' : selected === count - 1 ? '终点' : '途经点'}</summary>
                    <div class="tool-actions"><select aria-label="选择节点" data-node-select>${points.map((_, i) =>
                        `<option value="${i}"${selected === i ? ' selected' : ''}>${i + 1} ${i === 0 ? '起点' : i === count - 1 ? '终点' : '途经点'}</option>`).join('')}</select>
                    <button class="chip" data-tc="insert"${count < 2 ? ' disabled' : ''}>${selected === count - 1 ? '向前' : '向后'}插点</button>
                    <button class="chip" data-tc="delete">删除</button></div>
                    <div class="tool-actions"><label>经度<input type="number" min="-180" max="180" step="any" required id="pointLon" value="${(p[0] / appMain.data.W * 360 - 180).toFixed(5)}"></label>
                    <label>纬度<input type="number" min="-90" max="90" step="any" required id="pointLat" value="${(90 - p[1] / appMain.data.H * 180).toFixed(5)}"></label>
                    <button class="chip" data-tc="coordinates">应用</button></div>
                    <div class="tool-actions"><input list="navCities" id="pointCity" aria-label="节点城市" placeholder="输入或选择城市"><button class="chip" data-tc="city">设为节点</button></div>${toolCities()}</details>` : ''}
                ${count > 1 ? `<div class="measure-table"><table aria-label="测距分段"><thead><tr><th>起止点</th><th>本段</th><th>累计</th><th>初始方位</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>
                <label class="tool-snap"><input type="checkbox" data-snap>吸附附近城市（16 像素内）</label>
                <div class="tool-actions"><button class="chip primary" data-tc="plan">按这些点规划路线</button>
                <button class="chip" data-tc="copy">复制分段</button><button class="chip" data-tc="export">导出测线</button></div>` : ''}
                <details class="nav-stops"><summary>测距详情</summary><small>星球周长 ${formatMeasure(2 * Math.PI * appMain.data.cfg.radius)}。方位从正北顺时针计算。路线按编号节点规划。</small></details>` + clearBothButton();
        }
        else if (appMain.tool === 'inscribe' && G.Inscribe) {
            G.Inscribe.renderCard(card, focusName);
        }
        else if (appMain.tool === 'marker') {
            const ms = tools.markers;
            card.innerHTML = `<h4>标记</h4>${ms.length ? '' : '点击地图放置标记，可在此改名。'}<div class="list">${ms.map((m: any, i: any) => `<div style="display:flex;gap:6px;align-items:center"><input data-mk="${i}" value="${escMain(m.n)}" style="flex:1;height:30px;border:1px solid #e3e8ec;border-radius:8px;padding:0 8px;font:13px inherit"><button class="chip" data-go="${i}">定位</button><button class="chip" data-del="${i}">删除</button></div>`).join('')}</div>`;
            if (focusName) {
                const ins = card.querySelectorAll('input');
                const last = ins[ins.length - 1];
                if (last) {
                    last.focus();
                    last.select();
                }
            }
        }
    }
