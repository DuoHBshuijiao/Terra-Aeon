    // 按分派类型收窄本入口直接读取的字段，编辑器委托的其余内容由各处理器解释。
    type WorkerRequest = {
        id?: number;
        natureKey?: string;
        useCurrentNature?: boolean;
        bindNature?: boolean;
        cfg?: unknown;
    } & (
        | { type: 'globeGrid'; id: number; worldGen: number; x0: number; y0: number; step: number; stepX: number;
            width: number; rows: number }
        | { type: 'cancelGlobeGrid'; id: number; requestId: number }
        | { type: 'globeAssets'; id: number; w: number; h: number }
        | { type: 'generate'; cfg: WorkerPublishedWorld['cfg'] & { W: number; H: number; magic?: { terrain?: boolean } }; creation?: unknown;
            current?: unknown; creationFull?: unknown; terrainRaster?: unknown; earthReference?: { identity: string };
            earthCacheKey?: string; snapshotSignature?: string }
        | { type: 'mapCacheBudget'; limitBytes: unknown }
        | { type: 'soloReroll'; topic: string; count: number; cfg: WorkerPublishedWorld['cfg'] }
        | { type: 'creationPrepareCurrent'; input: unknown }
        | { type: 'creationCommitCurrent'; hasGeography?: boolean }
        | { type: 'creationRenderBrush'; lakeKey?: unknown; req: object; patch: object }
        | { type: 'creationClearTerrain'; key?: number; close?: boolean }
        | { type: 'creationTerrain' | 'creationLakePreview' | 'creationRebuildTerrain' | 'creationMagicPreview'
            | 'creationNature' | 'creationExport' | 'creationRelief' | 'creationTheme' | 'creationHuman'
            | 'creationTransport' | 'creationCities' | 'creationSuitability' | 'creationProvinces' | 'creationSeatScores';
            [key: string]: unknown }
        | { type: 'render'; id: number; req: StripRenderReq & { terrainKey?: number; strips?: boolean } }
        | { type: 'exportHeight'; req: Record<string, unknown> }
        | { type: 'compoFields'; terrainKey?: number }
        | { type: 'probe'; terrainKey?: number; gx: number; gy: number; season?: number; topic?: string;
            allSeasons?: boolean; wantBasin?: boolean }
        | { type: 'deepAtlas'; layerKind: string }
        | { type: 'deepCityInput'; layerKind: string; idx: number; worldKey: string }
        | { type: 'regionInput'; x: number; y: number; half: number }
        | { type: 'cityInput'; idx: number; worldKey: string }
        | { type: 'fortInput' | 'fortSite'; fortId: string | { refugeIndex: number }; year?: number; worldKey?: string }
        | { type: 'wonderInput'; wonderId: string; year?: number; worldKey: string }
        | { type: 'workInput'; workId: string; segIndex: number; year?: number; worldKey: string }
        | { type: 'heritageInput'; heritageId: string; worldKey: string }
        | { type: 'naturalInput'; naturalId: string; worldKey: string }
        | { type: 'historyCampaign'; historyId: number; campaignId: string }
        | { type: 'route'; points: WorkerRoutePoint[]; mode?: string; year?: number }
        | { type: 'exportWorldPack'; meta?: Record<string, unknown>; cityLayouts?: unknown[]; overlays?: unknown }
        | { type: 'decodeWorldPack'; file: Blob; engineVersion?: string; rulesVersion?: string }
        | { type: 'commitWorldPack'; token: number; cfg: Record<string, unknown>; earthReference?: Record<string, unknown>;
            terrainRaster?: Record<string, unknown>; earthCacheKey?: string; snapshotSignature?: string }
        | { type: 'discardWorldPack'; token?: number }
        | { type: 'personGenerate'; request: { worldKey: string } }
        | { type: 'creationConfirmCurrent' | 'creationRollbackCurrent' | 'creationCancelCurrent' | 'flushMeso' | 'estimateWorldPack' }
        | { type: 'cancelRender' | 'history' | 'historyNext' | 'historyCancel'; id: number }
    );
    // 当前世界只有一个球体视口。复用已打开的平面渲染器、河网和 FastScape 缓存。
    // 每次只在同步采样期间绑定海岸上下文，切片之间允许平面地图抢占和切换世界。
    let regionalJobWor: { id: number; cancel(): void } | undefined;
    function startGlobeGrid(m: Extract<WorkerRequest, { type: 'globeGrid' }>, post: StripRenderJob['post']): void {
        const renderer = RWor, owner = world;
        if (!renderer?.sampleGlobeGrid || !owner || m.worldGen !== worldGen) {
            post({ type: 'aborted', id: m.id, requestType: m.type });
            return;
        }
        const { x0, y0, step, stepX, width, rows } = m;
        const { W, H } = owner.P;
        if (![x0, y0, step, stepX].every(Number.isFinite) || !Number.isInteger(width) || !Number.isInteger(rows) ||
            width < 2 || rows < 2 || width > 321 || rows > 321 || step <= 0 || stepX <= 0 ||
            x0 < -W || x0 > W * 2 || y0 < 0 || y0 + (rows - 1) * step > H ||
            (width - 1) * stepX > Math.min(W, 96) || (rows - 1) * step > Math.min(H, 64))
            throw Error('区域地形采样范围无效');
        const km = step * (2 * Math.PI * owner.cfg.radius / W);
        regionalJobWor?.cancel();
        // 河流线宽按屏幕像素标定，高程只求解一次。水系图层限制在 2 MiB 以内。
        const channelScale = Math.min(8, Math.floor(Math.sqrt(2097152 / (width * rows))));
        const slice: GlobeGridSliceWor = { deadline: 0, channelScale };
        const sample = renderer.sampleGlobeGrid;
        const job = {
            id: m.id,
            cancel() {
                if (regionalJobWor !== job) return;
                regionalJobWor = undefined;
                GWor.MesoTerrain?.cancelWait?.(slice);
                post({ type: 'aborted', id: m.id, requestType: m.type });
            }
        };
        regionalJobWor = job;
        function advance(): void {
            if (regionalJobWor !== job) return;
            if (owner !== world || RWor !== renderer || m.worldGen !== worldGen) return job.cancel();
            try {
                slice.deadline = performance.now() + 16;
                const result = sample(x0, y0, step, width, rows, km, stepX, slice);
                if (!result) {
                    setTimeout(advance, GWor.MesoTerrain?.waitingForChunk?.(slice) ? 8 : 0);
                    return;
                }
                regionalJobWor = undefined;
                const transfer = [result.elevation.buffer, result.water.buffer];
                if (result.channels) transfer.push(result.channels.buffer);
                post({ type: m.type, id: m.id, worldGen, km, ...result, ...(slice.meso ? { meso: slice.meso } : {}) }, transfer);
            } catch (error) {
                regionalJobWor = undefined;
                GWor.MesoTerrain?.cancelWait?.(slice);
                post({ type: 'error', id: m.id, requestType: m.type, message: error instanceof Error ? error.message : String(error) });
            }
        }
        advance();
    }
    function handle(m: WorkerRequest, post: StripRenderJob['post']): void {
        let prevCoastVersion: number | undefined;
        try {
            if (m.natureKey != null && (!boundNature || boundNature.key !== m.natureKey || boundNature.world !== world ||
                boundNature.current !== !!m.useCurrentNature || boundNature.config !== natureConfigKey(m.cfg))) {
                post({ type: m.type, id: m.id, needsTerrain: true });
                return;
            }
            if (m.bindNature) {
                const send = post;
                post = (message: { type?: unknown; natureRef?: unknown }, buffers?: Transferable[]) => {
                    if (message.type === m.type && boundNature)
                        message.natureRef = { key: boundNature.key, current: boundNature.current };
                    send(message, buffers);
                };
            }
            // 编辑器的地形、湖泊、自然与人文预览都是作者画定的海岸（应用后按 terrainInput 渲染）：海岸不加 v2 扭曲，预览与应用一致
            if (/^creation(Terrain|LakePreview|RebuildTerrain|Nature|Relief|MagicPreview|Theme|Human|Transport|Cities|Suitability|Provinces|SeatScores)$/.test(m.type)) {
                // 预览用 v1 海岸，处理完（同步分支或抛错）恢复进入时的版本，避免污染在跑的 v2 后台任务
                prevCoastVersion = GWor.Noise.coastVersionOf ? GWor.Noise.coastVersionOf() : undefined;
                GWor.Noise.setCoastVersion(1);
            }
            if (m.type === 'generate' && m.earthReference && m.earthCacheKey) {
                const myEpoch = ++genEpoch;
                const key = '1703r9:' + m.earthCacheKey + ':' + m.earthReference.identity;
                const run = async () => {
                    if (myEpoch !== genEpoch)
                        return;
                    post({ type: 'progress', stage: '地球 · 检查本机存档', f: 0 });
                    const base = await GWor.EarthCache.read(key).catch(() => null);
                    if (myEpoch !== genEpoch)
                        return;
                    post({ type: 'progress', stage: base ? '地球 · 本机存档命中' : '地球 · 本机存档未命中，开始推演', f: 0 });
                    await generateWor(m.cfg, post, m.terrainRaster, m.creation, m.current, m.creationFull, m.earthReference, { key, base, epoch: myEpoch });
                };
                const task = GWor.navigator?.locks ? GWor.navigator.locks.request('planet-earth-generation', run) : run();
                task.catch((error: unknown) => {
                    if (myEpoch !== genEpoch)
                        return;
                    post({ type: 'error', id: m.id, requestType: 'generate', message: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? String(error.stack || error.message) : String(error) });
                });
            }
            else if (m.type === 'generate') {
                // 普通世界完整快照：带创作底稿/手绘/当前编辑/魔法地形塑形的世界不走快照
                // （魔法地形塑形会改动 P.elev 且 reconcile 会原地裁剪 M），
                // 命中走 checkpoint.base 复用路径，未命中照常推演并在收尾存快照；读失败静默回退重算。
                const magicTerrain = !!(m.cfg?.magic?.enabled && m.cfg.magic.terrain);
                const signature = m.snapshotSignature;
                const snapshotUsable = signature && !magicTerrain && !m.earthReference && !m.creation && !m.creationFull && !m.current && !m.terrainRaster && GWor.WorldSnapshot?.readGenerated;
                if (snapshotUsable) {
                    const myEpoch = ++genEpoch;
                    const run = async () => {
                        if (myEpoch !== genEpoch)
                            return;
                        post({ type: 'progress', stage: '世界 · 检查本机快照', f: 0 });
                        const base = await GWor.WorldSnapshot.readGenerated(signature, m.cfg.W, m.cfg.H, m.cfg.soloRolls).catch(() => null);
                        if (myEpoch !== genEpoch)
                            return;
                        post({ type: 'progress', stage: base ? '世界 · 本机快照命中' : '世界 · 本机快照未命中，开始推演', f: 0 });
                        await generateWor(m.cfg, post, m.terrainRaster, m.creation, m.current, m.creationFull, m.earthReference, { key: signature, base, epoch: myEpoch, snapshot: true });
                    };
                    run().catch((error: unknown) => {
                        if (myEpoch !== genEpoch)
                            return;
                        post({ type: 'error', id: m.id, requestType: 'generate', message: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? String(error.stack || error.message) : String(error) });
                    });
                }
                else {
                    ++genEpoch;
                    generateWor(m.cfg, post, m.terrainRaster, m.creation, m.current, m.creationFull, m.earthReference);
                }
            }
            else if (m.type === 'mapCacheBudget') {
                const bytes: unknown = m.limitBytes;
                if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) ||
                    bytes < 128 * 1024 * 1024 || bytes > 4096 * 1024 * 1024)
                    throw Error('地图缓存预算无效');
                // 子线程持有地形和气候输入副本。停止预取时唤醒待算的图块，交还原渲染线程。
                useMapHelpersWor = bytes > 256 * 1024 * 1024;
                if (!useMapHelpersWor) {
                    GWor.MesoTerrain?.stopParallel?.();
                    GWor.Noise?.stopCoastTiles?.();
                    roadNet = null;
                }
                RWor?.setCacheBudget?.(bytes);
                for (const preview of terrainPreviews.values())
                    preview.renderer?.setCacheBudget?.(Math.min(bytes, 256 * 1024 * 1024));
                for (const job of STRIP_JOBS.values()) {
                    const budget = job.req['terrainBudget'];
                    if (typeof budget === 'number')
                        job.req['terrainBudget'] = Math.min(budget, Math.floor(bytes / 12));
                }
                post({ type: m.type, id: m.id });
            }
            else if (m.type === 'flushMeso') {
                GWor.WorldSnapshot.flushMeso(world?.Hy).then(
                    () => post({ type: m.type, id: m.id }),
                    (error: unknown) => post({ type: 'error', requestType: m.type, id: m.id, message: String(error) })
                );
            }
            else if (m.type === 'soloReroll') {
                if (!world)
                    throw Error('当前没有打开的世界');
                const t0 = Date.now();
                const progress = (stage: string, f: number) => post({ type: 'progress', stage, f });
                const prevCfg = world.cfg, prevCount = prevCfg?.soloRolls?.[m.topic] | 0;
                try {
                    world.cfg = m.cfg;
                    applySoloTopic(world, m.topic, m.count | 0, progress);
                }
                catch (err: unknown) {
                    // 没算完就放回这张图原来的那一版，世界保持原样
                    world.cfg = prevCfg;
                    restoreSoloBackup(world, m.topic);
                    if (prevCount > 0)
                        applySoloTopic(world, m.topic, prevCount, null);
                    throw err;
                }
                world.generationMs = Date.now() - t0;
                progress('地图 · 准备图层与渲染', 0.99);
                publishWorld(world, post, 'ready');
            }
            else if (m.type === 'creationPrepareCurrent') {
                if (!world)
                    throw Error('当前没有打开的世界');
                if (preparedCurrent || rollbackCurrent)
                    throw Error('已有待完成的修改');
                const next = prepareCurrentWorld(world, m.input), renderer = GWor.Render.create(next);
                renderer.political();
                preparedCurrent = { base: world, next, renderer };
                post({ type: m.type, id: m.id });
            }
            else if (m.type === 'creationCommitCurrent') {
                if (!preparedCurrent || preparedCurrent.base !== world)
                    throw Error('人文修改已过期');
                const prior = world, next = preparedCurrent.next, renderer = preparedCurrent.renderer;
                preparedCurrent = null;
                // Both sides must have the same complete physical layers. A river
                // or terrain edit creates new field objects and forces a full publish.
                const reuse = m.hasGeography && next.P === prior.P && next.Hy === prior.Hy &&
                    next.K === prior.K && next.Cl === prior.Cl;
                publishWorld(next, post, m.type, m.id, renderer, reuse);
                rollbackCurrent = prior;
            }
            else if (m.type === 'creationConfirmCurrent') {
                rollbackCurrent = null;
                scheduleOverlays();
                preparedCurrent = null;
                post({ type: m.type, id: m.id });
            }
            else if (m.type === 'creationRollbackCurrent') {
                preparedCurrent = null;
                if (!rollbackCurrent)
                    throw Error('没有可撤回的人文提交');
                const prior = rollbackCurrent;
                rollbackCurrent = null;
                publishWorld(prior, post, m.type, m.id);
            }
            else if (m.type === 'creationCancelCurrent') {
                preparedCurrent = null;
                post({ type: m.type, id: m.id });
            }
            else if (m.type === 'creationTerrain')
                creationTerrain(m, post);
            else if (m.type === 'creationLakePreview')
                creationLakePreview(m, post);
            else if (m.type === 'creationRebuildTerrain')
                creationRebuildTerrain(m, post);
            else if (m.type === 'creationRenderBrush') {
                if (!RWor)
                    throw Error('请先打开要编辑的地图');
                const water = brushLakes?.base === world && brushLakes?.key === m.lakeKey ? brushLakes : null;
                const pixels = RWor.renderTerrainPatch(m.req, m.patch, water);
                post({ type: m.type, id: m.id, data: pixels || { empty: true } }, pixels ? [pixels.buffer] : []);
            }
            else if (m.type === 'creationClearTerrain') {
                terrainPreviews.delete(m.key);
                if (m.close) {
                    brushLakes = null;
                    editorNature = null;
                    boundNature = null;
                }
                post({ type: m.type, id: m.id });
            }
            else if (m.type === 'creationMagicPreview') {
                const {P,M,Hy}=editorNatureFields(m,()=>{});
                post({type:m.type,id:m.id,data:{elev:P.elev,lakes:Hy.lake,sites:editorMagicSites({P,M}),zone:M?.surface?.zone,
                    strength:M?.surface?.strength,
                    rivers:Hy.riversView ||= riversForView(P,Hy),selection:P.ancientSelection}});
            }
            else if (m.type === 'creationNature')
                creationNature(m, post);
            else if (m.type === 'creationExport')
                creationExport(m, post);
            else if (m.type === 'creationRelief')
                creationRelief(m, post);
            else if (m.type === 'creationTheme')
                creationTheme(m, post);
            else if (['creationHuman', 'creationTransport', 'creationCities', 'creationSuitability', 'creationProvinces', 'creationSeatScores'].includes(m.type))
                creationHuman(m, post);
            else if (m.type === 'render') {
                if (!RWor)
                    throw Error('当前没有打开的世界');
                const renderer = m.req.terrainKey ? terrainPreviews.get(m.req.terrainKey)?.renderer : RWor;
                if (!renderer)
                    throw new Error('地形预览已更新');
                if (m.req.overview || (m.req.strips && m.req.s > 0 && m.req.s < 0.9)) {
                    STRIP_JOBS.set(m.id, { id: m.id, req: m.req, renderer, post, previewed: m.req.overview ? !m.req.firstFrame : !!m.req.nativeBands, row: 0 });
                    if (STRIP_JOBS.size === 2 && m.req.nativeBands && m.req.topic === 'terrain')
                        GWor.Noise?.offerCoastTile?.();
                    scheduleStrips();
                }
                else {
                    const buf = renderer.render(m.req);
                    const mask = buf.surfaceMask;
                    post({ type: 'frame', id: m.id, req: m.req, buf, mask }, mask ? [buf.buffer, mask.buffer] : [buf.buffer]);
                }
            }
            else if (m.type === 'exportHeight') { // 导出：按带取高程场（与地图同一张地表）
                if (!RWor)
                    throw new Error('当前没有打开的世界');
                const f = RWor.render(Object.assign({}, m.req, { field: 'height' as const }));
                post({ type: m.type, id: m.id, data: f }, [f.height.buffer, f.lake.buffer]);
            }
            else if (m.type === 'cancelRender') {
                const j = STRIP_JOBS.get(m.id);
                if (j) {
                    j.cancelled = true;
                    STRIP_JOBS.delete(m.id);
                    // The queue can be asleep on this exact surface. Detach
                    // its timeout and wake the next visible job immediately.
                    if (j.work) GWor.MesoTerrain?.cancelWait?.(j.work);
                }
            }
            else if (m.type === 'compoFields') {
                const fields = m.terrainKey ? terrainPreviews.get(m.terrainKey)?.previewWorld : world;
                const f = fields ? compoFields(fields) : null;
                post({ type: 'compoFields', id: m.id, data: f }, f ? [f.ev.buffer, f.rg.buffer, f.bi.buffer, f.vg.buffer, f.fl.buffer, f.sd.buffer, f.rd.buffer, ...(f.magicStrength ? [f.magicStrength.buffer] : [])] : []);
            }
            else if (m.type === 'globeGrid') startGlobeGrid(m, post);
            else if (m.type === 'cancelGlobeGrid') {
                if (regionalJobWor && regionalJobWor.id === m.requestId) regionalJobWor.cancel();
                post({ type: m.type, id: m.id });
            }
            else if (m.type === 'globeAssets') {
                const a = globeAssets(m.w, m.h);
                const buffers = [a.albedo.buffer, a.water.buffer, a.relief.buffer, a.terrain.elevation.buffer, a.terrain.colors.buffer];
                if (a.terrain.ecology) buffers.push(a.terrain.ecology.buffer);
                if (a.climate) buffers.push(a.climate.surface.buffer, a.climate.air.buffer);
                post({ type: 'globeAssets', id: m.id, ...a }, buffers);
            }
            else if (m.type === 'probe') {
                const preview = m.terrainKey ? terrainPreviews.get(m.terrainKey) : null;
                const fields = m.terrainKey ? preview?.previewWorld : world;
                const renderer = (m.topic === 'pop' || m.allSeasons) ? (preview?.renderer || RWor) : null;
                post({ type: 'probe', id: m.id, data: fields ? probe(m.gx, m.gy, m.season || 0, fields, m.wantBasin, renderer, !!m.allSeasons) : null });
            }
            else if (m.type === 'deepAtlas') {
                post({type:m.type,id:m.id,data:deepLayer(m.layerKind)});
            }
            else if (m.type === 'deepCityInput') {
                const input=GWor.CityInput.buildDeep(world,deepLayer(m.layerKind),m.idx,m.worldKey);
                post({type:m.type,id:m.id,data:input},input?GWor.CityInput.transfers(input):[]);
            }
            else if (m.type === 'regionInput') {
                const input = world ? GWor.CityInput.buildRegion(atlas, RWor, m.x, m.y, m.half) : null;
                post({ type: m.type, id: m.id, data: input }, input ? GWor.CityInput.transfers(input) : []);
            }
            else if (m.type === 'cityInput') {
                const input = world ? GWor.CityInput.build(atlas, RWor, m.idx, m.worldKey) : null;
                post({ type: 'cityInput', id: m.id, data: input }, input ? GWor.CityInput.transfers(input) : []);
            }
            else if (m.type === 'fortInput') {
                const input = world ? GWor.CityInput.buildFort(Number.isFinite(m.year) ? world : atlas, RWor, m.fortId, m.year, m.worldKey) : null;
                post({ type: 'fortInput', id: m.id, data: input }, input ? GWor.CityInput.transfers(input) : []);
            }
            else if (m.type === 'wonderInput') {
                const input = world ? GWor.CityInput.buildWonder(Number.isFinite(m.year) ? world : atlas, RWor, m.wonderId, m.year, m.worldKey) : null;
                post({ type: 'wonderInput', id: m.id, data: input }, input ? GWor.CityInput.transfers(input) : []);
            }
            else if (m.type === 'workInput') {
                const input = world ? GWor.CityInput.buildWork(Number.isFinite(m.year) ? world : atlas, RWor, m.workId, m.segIndex, m.year, m.worldKey) : null;
                post({ type: 'workInput', id: m.id, data: input }, input ? GWor.CityInput.transfers(input) : []);
            }
            else if (m.type === 'heritageInput') {
                const input = world ? GWor.CityInput.buildHeritage(atlas, RWor, m.heritageId, m.worldKey) : null;
                post({ type: 'heritageInput', id: m.id, data: input }, input ? GWor.CityInput.transfers(input) : []);
            }
            else if (m.type === 'naturalInput') {
                const input = world ? GWor.CityInput.buildNatural(atlas, RWor, m.naturalId, m.worldKey) : null;
                post({ type: 'naturalInput', id: m.id, data: input }, input ? GWor.CityInput.transfers(input) : []);
            }
            else if (m.type === 'fortSite')
                post({ type: 'fortSite', id: m.id, data: world ? GWor.CitySite.fortPayload(world, m.fortId, m.year) : null });
            else if (m.type === 'history') {
                // 首包只需要已生成的历史地图。快照中独立压缩的军史在首次拉取批次时还原。
                if (!world?.Hc)
                    post({ type: 'history', id: m.id, data: null });
                else {
                    prepareTimelineWor((stage, f) => post({ type: 'histProgress', stage, f }));
                    const military = world.history.military;
                    if (!historyIds.has(world.history)) historyIds.set(world.history, m.id);
                    historyJobs.set(m.id, { military, fields: ['campaigns', 'armies'], field: 0, offset: 0 });
                    const historyWorld = world.historySource || world, lanes = world.history.lanes;
                    const views = riverLaneViews(historyWorld.Hy, lanes.filter((l: { kind: string }) => l.kind === 'river').flatMap((l: { lines: unknown[] }) => l.lines));
                    const visibleLanes = views.size ? lanes.map((l: { kind: string; lines: unknown[] }) =>
                        l.kind === 'river' ? { ...l, lines: l.lines.map(line => views.get(line) || line) } : l) : lanes;
                    post({ type: 'historyStart', id: m.id, data: { ...world.history, lanes: visibleLanes, military: { ...military, historyId: historyIds.get(world.history), campaigns: [], effects: undefined, armies: [] } } });
                }
            }
            else if (m.type === 'historyCampaign') {
                const H = world?.history;
                if (!H || !historyIds.has(H) || historyIds.get(H) !== m.historyId)
                    throw Error('世界已切换，请重新打开历史。');
                const report = H.military.campaigns[Number(m.campaignId.slice(9))];
                if (!report || report.id !== m.campaignId) throw Error('未找到这场战役。');
                post({ type: 'historyCampaign', id: m.id, data: report });
            }
            else if (m.type === 'historyNext') {
                const job = historyJobs.get(m.id);
                if (!job) return;
                const pending: Promise<void> | null = !job.field && !job.offset && GWor.EarthCache
                    ? GWor.EarthCache.history(job.military) : null;
                if (!pending) sendHistoryBatch(m.id, post);
                else {
                    // 每个 id 只在一个集合里，取消及切换世界都只回执一次。
                    historyJobs.delete(m.id);
                    waitingHistory.add(m.id);
                    pending.then(() => {
                        if (!waitingHistory.delete(m.id)) return;
                        if (world?.history?.military !== job.military) {
                            post({ type: 'aborted', requestType: 'history', id: m.id });
                            return;
                        }
                        historyJobs.set(m.id, job);
                        handle(m, post);
                    }, (error: unknown) => {
                        if (waitingHistory.delete(m.id))
                            post({ type: 'error', requestType: 'history', id: m.id, message: error instanceof Error ? error.message : String(error) });
                    });
                }
            }
            else if (m.type === 'historyCancel') {
                waitingHistory.delete(m.id);
                historyJobs.delete(m.id);
            }
            else if (m.type === 'route')
                post({ type: 'route', id: m.id, data: world ? roadRoute(m.points, m.mode || 'walk', m.year) : null });
            else if (m.type === 'estimateWorldPack') {
                post({ type: 'estimateWorldPack', id: m.id, data: world ? estimateWorldPackSummary(world as Record<string, unknown>) : null });
            }
            else if (m.type === 'exportWorldPack') {
                if (!world) throw Error('当前没有打开的世界');
                if (!GWor.WorldPackage?.encodeFull || !GWor.WorldSnapshot) throw Error('完整世界数据包核心未加载');
                const reqId = m.id;
                const activeWorld = world as Record<string, unknown>;
                const meta = {
                    ...(m.meta as Record<string, unknown>),
                    includeTerrain: true,
                    onProgress: (stage: string, f: number) => post({ type: 'packProgress', id: reqId, stage, f }),
                };
                Promise.resolve(GWor.WorldPackage.encodeFull(activeWorld, meta, Array.isArray(m.cityLayouts) ? m.cityLayouts : [], GWor.WorldSnapshot, m.overlays))
                    .then((blob: Blob) => {
                        post({ type: 'exportWorldPack', id: reqId, blob });
                    }, (error: unknown) => {
                        post({
                            type: 'error', id: reqId, requestType: 'exportWorldPack',
                            message: error instanceof Error ? error.message : String(error),
                            stack: error instanceof Error ? String(error.stack || error.message) : String(error),
                        });
                    });
            }
            else if (m.type === 'decodeWorldPack') {
                if (!GWor.WorldPackage?.decodeFull || !GWor.WorldSnapshot) throw Error('完整世界数据包核心未加载');
                const reqId = m.id;
                Promise.resolve(GWor.WorldPackage.decodeFull(m.file, GWor.WorldSnapshot, {
                    engineVersion: typeof m.engineVersion === 'string' ? m.engineVersion : undefined,
                    rulesVersion: typeof m.rulesVersion === 'string' ? m.rulesVersion : undefined,
                    onProgress: (stage: string, f: number) => post({ type: 'packProgress', id: reqId, stage, f }),
                })).then((decoded: {
                    world: Record<string, unknown>;
                    cityLayouts: unknown[];
                    overlays: unknown;
                    manifest: unknown;
                    state: unknown;
                    assets: unknown[];
                    record: unknown;
                }) => {
                    const token = ++stagedPackSeq;
                    stagedPack = { token, world: decoded.world, manifest: decoded.manifest };
                    post({
                        type: 'decodeWorldPack',
                        id: reqId,
                        token,
                        manifest: decoded.manifest,
                        state: decoded.state,
                        record: decoded.record,
                        cityLayouts: decoded.cityLayouts,
                        overlays: decoded.overlays,
                        assets: decoded.assets,
                    });
                }, (error: unknown) => {
                    post({
                        type: 'error', id: reqId, requestType: 'decodeWorldPack',
                        message: error instanceof Error ? error.message : String(error),
                        stack: error instanceof Error ? String(error.stack || error.message) : String(error),
                    });
                });
            }
            else if (m.type === 'commitWorldPack') {
                if (!stagedPack || stagedPack.token !== m.token) throw Error('待装载的世界数据包已过期，请重新导入');
                const packedWorld = stagedPack.world;
                stagedPack = null;
                const cfg = m.cfg as Record<string, unknown>;
                const earthReference = m.earthReference as Record<string, unknown> | undefined;
                const terrainRaster = m.terrainRaster as Record<string, unknown> | undefined;
                const prevPackCoastV = GWor.Noise.coastVersionOf ? GWor.Noise.coastVersionOf() : undefined;
                const targetCoastV = earthReference || cfg['terrainInput'] ? 1 : cfg['terrainV'];
                let packPublished = false;
                try {
                    ++genEpoch;
                    editorNature = null;
                    boundNature = null;
                    abortStripJobs();
                    GWor.Noise.setCoastVersion(targetCoastV);
                    post({ type: 'progress', stage: '数据包 · 绑定图层与准备渲染', f: 0.92 });
                    const nextWorld = hydrateWorldPack(packedWorld, cfg, earthReference, terrainRaster);
                    publishWorld(nextWorld, post, 'ready');
                    packPublished = true;
                    post({ type: 'commitWorldPack', id: m.id });
                    // 等待首帧瓦片与覆盖层补算空闲后再异步写入本机快照库，避免抢占首帧出图
                    const snapshotSignature = typeof m.snapshotSignature === 'string' ? m.snapshotSignature : '';
                    const earthCacheKey = typeof m.earthCacheKey === 'string' ? m.earthCacheKey : '';
                    let pendingSave: (() => Promise<unknown>) | null = null;
                    if (earthReference && earthCacheKey && GWor.EarthCache?.save) {
                        const earthIdentity = String((earthReference as { identity?: unknown }).identity || '');
                        if (earthIdentity) {
                            const key = '1703r9:' + earthCacheKey + ':' + earthIdentity;
                            pendingSave = () => GWor.EarthCache.save(key, nextWorld);
                        }
                    } else if (snapshotSignature && GWor.WorldSnapshot?.save) {
                        const magicCfg = cfg['magic'] as { enabled?: boolean; terrain?: boolean } | undefined;
                        if (!(magicCfg?.enabled && magicCfg.terrain) && !cfg['terrainInput'] && !cfg['creation'] && !cfg['humanEdit']) {
                            const owner = nextWorld['Hy'];
                            if (owner && typeof owner === 'object') {
                                GWor.WorldSnapshot.bindMeso?.(snapshotSignature, owner);
                                GWor.WorldSnapshot.markMeso?.(owner);
                            }
                            pendingSave = () => GWor.WorldSnapshot.save(snapshotSignature, nextWorld);
                        }
                    }
                    if (pendingSave) {
                        const runSave = pendingSave;
                        const scheduleSnapshotSave = (delayMs: number): void => {
                            packSnapshotTimer = setTimeout(() => {
                                packSnapshotTimer = null;
                                if (world !== nextWorld) return;
                                if (STRIP_JOBS.size > 0 || OVERLAY_TASKS.length > 0) {
                                    scheduleSnapshotSave(1000);
                                    return;
                                }
                                runSave().catch(() => {});
                            }, delayMs);
                        };
                        scheduleSnapshotSave(2000);
                    }
                } finally {
                    if (!packPublished && prevPackCoastV !== undefined) {
                        GWor.Noise.setCoastVersion(prevPackCoastV);
                    }
                }
            }
            else if (m.type === 'discardWorldPack') {
                if (stagedPack && (m.token === undefined || stagedPack.token === m.token)) {
                    stagedPack = null;
                }
                post({ type: 'discardWorldPack', id: m.id });
            }
            else if (m.type === 'personGenerate') {
                if (!world || !world.history)
                    throw Error('请先载入该世界已有历史。');
                // 人物经历可能引用战役，不能读取快照中尚未展开的空占位。
                const source = world.history;
                const archived: Promise<void> | null = GWor.EarthCache?.history(source.military);
                if (archived) {
                    archived.then(() => {
                        if (world?.history === source) handle(m, post);
                        else post({ type: 'aborted', requestType: m.type, id: m.id });
                    }, (error: unknown) => post({ type: 'error', requestType: m.type, id: m.id,
                        message: error instanceof Error ? error.message : String(error) }));
                    return;
                }
                const environment = world.historySource || world;
                const person = GWor.Life.generate(world.history, world.cfg, m.request, GWor.Navigation.historyRouter(environment), environment);
                GWor.Life.validateRecord(person, m.request.worldKey);
                post({ type: 'personGenerate', id: m.id, data: person });
            }
            else throw Error('未知推演请求：' + m.type);
            if (prevCoastVersion !== undefined)
                GWor.Noise.setCoastVersion(prevCoastVersion);
        }
        catch (err) {
            if (prevCoastVersion !== undefined)
                GWor.Noise.setCoastVersion(prevCoastVersion);
            if (m.type === 'history' || m.type === 'historyNext')
                historyJobs.delete(m.id);
            const failure: Record<string, unknown> = { type: 'error', id: m.id, requestType: m.type === 'historyNext' ? 'history' : m.type, message: err instanceof Error ? err.message : String(err && (err as { message?: unknown }).message || err), stack: err instanceof Error ? String(err.stack || err.message) : String(err && (err as { stack?: unknown }).stack || err) };
            if (typeof err === 'object' && err && 'provinceSeat' in err && err.provinceSeat)
                failure['provinceSeat'] = err.provinceSeat;
            post(failure);
        }
    }
