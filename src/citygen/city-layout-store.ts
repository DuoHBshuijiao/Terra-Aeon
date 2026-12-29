/* User-owned city plans. Temporary viewer caches must never evict these records. */
declare const WorldAtlasCitySite: any;
interface Window {
    WorldAtlasCityLayouts?: any;
}
(() => {
    'use strict';
    const schema = 'world-atlas-city-layout-v3';
    const generatorId = WorldAtlasCitySite.generatorId;
    if (typeof generatorId !== 'string' || !/^[a-f0-9]{64}$/.test(generatorId))
        throw new Error('城市生成器身份未载入');
    const planArrays = ['blocks', 'districts', 'streets', 'buildings', 'walls', 'innerWalls', 'towers', 'plazas', 'landmarks',
        'countryside', 'farmland', 'gates', 'barbicans', 'moats', 'countryLanes', 'hamlets', 'annotations', 'cores',
        'wallSpans', 'innerWallSpans', 'enclosures', 'innerEnclosures', 'gateStreets'];
    const nonempty = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
    const aborted = () => new DOMException('城市操作已取消', 'AbortError');
    function checkGeometry(value: any): void {
        if (typeof value === 'number' && !Number.isFinite(value))
            throw new Error('已保存城市几何损坏，原记录已保留');
        if (Array.isArray(value)) {
            for (const item of value)
                checkGeometry(item);
            return;
        }
        if (!value || typeof value !== 'object')
            return;
        if (Object.hasOwn(value, 'points') && (!Array.isArray(value.points) || value.points.some((point: any) => !Number.isFinite(point?.row) || !Number.isFinite(point?.column))))
            throw new Error('已保存城市几何损坏，原记录已保留');
        for (const item of Object.values(value))
            checkGeometry(item);
    }
    function validate(record: any, { worldId, cityId, gridDigest }: any = {}): any {
        // A saved plan owns its complete geometry; this hash records its source.
        const plan = record?.cityPlan, recipe = record?.recipe, site = recipe?.localSite, surface = site?.surface, domain = surface?.waterDomain;
        if (record?.schema !== schema || !nonempty(record.worldId) || !nonempty(record.cityId) || !nonempty(record.gridDigest)
            || typeof record.generatorId !== 'string' || !/^[a-f0-9]{64}$/.test(record.generatorId)
            || !nonempty(record.layoutRevision) || !Number.isSafeInteger(record.revision) || record.revision < 1
            || !Number.isSafeInteger(record.seed) || record.seed < 0 || record.seed > 0xffffffff
            || recipe?.id !== record.cityId || recipe.seed !== record.seed
            || !Number.isFinite(recipe.location?.row) || !Number.isFinite(recipe.location?.column)
            || !recipe.urban || !surface || !domain || !site.bounds || !site.waterSource || !site.elevationRange
            || !Number.isSafeInteger(domain.rows) || domain.rows < 2 || !Number.isSafeInteger(domain.columns) || domain.columns < 2
            || !Array.isArray(domain.shorelineClearanceNativeCells) || domain.shorelineClearanceNativeCells.length !== domain.rows * domain.columns
            || !domain.shorelineClearanceNativeCells.every(Number.isFinite) || !Array.isArray(domain.waterBodies)
            || domain.waterBodies.some((body: any) => !['sea', 'finite'].includes(body.kind) || !Number.isFinite(body.headMetres)
                || !['Polygon', 'MultiPolygon'].includes(body.geometry?.type))
            || !Number.isSafeInteger(surface.rows) || surface.rows < 2 || !Number.isSafeInteger(surface.columns) || surface.columns < 2
            || !Array.isArray(surface.elevationMetres) || surface.elevationMetres.length !== surface.rows * surface.columns
            || !surface.elevationMetres.every(Number.isFinite) || !surface.bounds
            || ['north', 'south', 'east', 'west'].some(key => !Number.isFinite(site.bounds[key]) || !Number.isFinite(surface.bounds[key]))
            || ['terrainBands', 'contours', 'channels', 'lakes', 'bridges', 'ruralRoads'].some(key => !Array.isArray(site[key]))
            || !Array.isArray(recipe.transport?.corridors)
            || !Number.isSafeInteger(record.grid?.width) || record.grid.width < 2
            || !Number.isSafeInteger(record.grid?.height) || record.grid.height < 2
            || !plan || planArrays.some(key => !Array.isArray(plan[key])) || !Array.isArray(plan.buildable?.allowedCells)
            || !Number.isFinite(plan.gridCellKilometres) || plan.gridCellKilometres <= 0
            || !Number.isFinite(plan.footprintRadiusRows) || plan.footprintRadiusRows <= 0
            || !plan.streetWidths || !plan.character
            || worldId !== undefined && record.worldId !== worldId || cityId !== undefined && record.cityId !== cityId
            || gridDigest !== undefined && record.gridDigest !== gridDigest) {
            throw new Error('已保存城市布局损坏或不属于当前世界，原记录已保留');
        }
        for (const annotation of plan.annotations)
            if (!nonempty(annotation.id) || typeof annotation.name !== 'string'
                || !Number.isFinite(annotation.anchor?.row) || !Number.isFinite(annotation.anchor?.column))
                throw new Error('已保存城市标签损坏，原记录已保留');
        for (const key of ['blocks', 'streets', 'buildings', 'towers', 'plazas', 'landmarks', 'countryside', 'farmland', 'gates', 'barbicans', 'moats', 'hamlets'])
            if (plan[key].some((item: unknown) => !item || typeof item !== 'object'))
                throw new Error('已保存城市几何损坏，原记录已保留');
        checkGeometry(plan);
        return record;
    }
    function create({ worldId, gridDigest }: { worldId: string; gridDigest: string }) {
        if (!nonempty(worldId) || !nonempty(gridDigest))
            throw new TypeError('城市保存需要稳定的世界身份');
        let opening: Promise<IDBDatabase> | null = null;
        function database() {
            if (!opening) {
                const p = new Promise<IDBDatabase>((resolve, reject) => {
                    let rejectedByBlock = false;
                    const request = indexedDB.open('world-atlas-city-layouts-v3', 1);
                    request.onupgradeneeded = () => request.result.createObjectStore('layouts');
                    request.onerror = () => reject(request.error);
                    request.onblocked = () => {
                        rejectedByBlock = true;
                        reject(new Error('城市保存数据库被其他页面占用，请关闭旧页面后重试'));
                    };
                    request.onsuccess = () => {
                        const db = request.result;
                        if (rejectedByBlock) {
                            db.close();
                            return;
                        }
                        db.onversionchange = () => { db.close(); if (opening === p) opening = null; };
                        db.onclose = () => { if (opening === p) opening = null; };
                        resolve(db);
                    };
                }).catch(error => { if (opening === p) opening = null; throw error; });
                opening = p;
            }
            return opening;
        }
        const key = (cityId: string): string => JSON.stringify([worldId, cityId]);
        const desktop = typeof document !== 'undefined' && !!document.querySelector?.('meta[name="planet-storage"][content="desktop"]');
        const headers: HeadersInit = desktop && window.PlanetPreferenceSeed?.storageID
            ? { 'X-Planet-Storage': window.PlanetPreferenceSeed.storageID } : {};
        const endpoint = (cityId: string): string => '/__planet_data__/kv/city-layouts/' + encodeURIComponent(key(cityId));
        async function readDesktop(cityId: string): Promise<{ revision?: number } | null> {
            const response = await fetch(endpoint(cityId), { headers, cache: 'no-store' });
            if (response.status === 404) return null;
            if (!response.ok) throw new Error('无法从数据目录读取城市布局');
            const rec: unknown = await response.json();
            if (rec && typeof rec === 'object' && 'worldId' in rec && rec.worldId === worldId &&
                'cityId' in rec && rec.cityId === cityId && 'gridDigest' in rec && typeof rec.gridDigest === 'string' &&
                rec.gridDigest !== gridDigest) return null;
            return validate(rec, { worldId, cityId, gridDigest });
        }
        async function read(cityId: string): Promise<unknown> {
            if (desktop) return readDesktop(cityId);
            const db = await database();
            return new Promise((resolve, reject) => {
                const transaction = db.transaction('layouts', 'readonly'), request = transaction.objectStore('layouts').get(key(cityId));
                let value: unknown;
                request.onsuccess = () => { value = request.result; };
                transaction.oncomplete = () => {
                    try {
                        if (value === undefined) return resolve(null);
                        const rec = value as Record<string, unknown> | null;
                        if (rec && typeof rec === 'object' && rec['worldId'] === worldId && rec['cityId'] === cityId && typeof rec['gridDigest'] === 'string' && rec['gridDigest'] !== gridDigest) {
                            return resolve(null);
                        }
                        resolve(validate(value, { worldId, cityId, gridDigest }));
                    }
                    catch (error: unknown) {
                        reject(error);
                    }
                };
                transaction.onabort = () => reject(transaction.error || new Error('城市布局读取失败'));
                transaction.onerror = () => reject(transaction.error || new Error('城市布局读取失败'));
            });
        }
        async function write(record: any, { expectedRevision = null, signal, isCurrent = () => true }: any = {}): Promise<any> {
            validate(record, { worldId, gridDigest });
            if (desktop) {
                const id: string = record.cityId;
                return navigator.locks.request('planet-city-' + key(id), async () => {
                    if (signal?.aborted || !isCurrent()) throw aborted();
                    const prev = await readDesktop(id);
                    if (signal?.aborted || !isCurrent()) throw aborted();
                    if ((prev?.revision ?? null) !== expectedRevision) throw new Error('城市布局已被另一操作更新，请重新打开后再保存');
                    const saved = { ...record, revision: (prev?.revision ?? 0) + 1 };
                    const res = await fetch(endpoint(id), { headers, method: 'PUT', body: JSON.stringify(saved), signal });
                    if (!res.ok) throw new Error('无法保存城市布局，请检查数据盘');
                    return saved;
                });
            }
            const db = await database();
            if (signal?.aborted || !isCurrent())
                throw aborted();
            return new Promise((resolve, reject) => {
                const transaction = db.transaction('layouts', 'readwrite'), store = transaction.objectStore('layouts');
                let failure: unknown = null, saved: any = null;
                const stop = () => { failure = aborted(); try {
                    transaction.abort();
                }
                catch { } };
                signal?.addEventListener('abort', stop, { once: true });
                const request = store.get(key(record.cityId));
                request.onsuccess = () => {
                    try {
                        if (signal?.aborted || !isCurrent())
                            throw aborted();
                        const previous = request.result;
                        const staleGrid = Boolean(previous && typeof previous === 'object' && previous.worldId === worldId && previous.cityId === record.cityId && typeof previous.gridDigest === 'string' && previous.gridDigest !== gridDigest);
                        if (previous !== undefined && !staleGrid)
                            validate(previous, { worldId, cityId: record.cityId, gridDigest });
                        const effectivePrevRev = staleGrid ? null : (previous?.revision ?? null);
                        if (effectivePrevRev !== expectedRevision)
                            throw new Error('城市布局已被另一操作更新，请重新打开后再保存');
                        saved = { ...record, revision: (effectivePrevRev ?? 0) + 1 };
                        store.put(saved, key(record.cityId));
                    }
                    catch (error: unknown) {
                        failure = error;
                        transaction.abort();
                    }
                };
                const finish = () => signal?.removeEventListener('abort', stop);
                transaction.oncomplete = () => { finish(); resolve(saved); };
                transaction.onabort = () => { finish(); reject(failure || transaction.error || new Error('城市布局保存失败')); };
                transaction.onerror = () => { failure ||= transaction.error; };
            });
        }
        async function remove(cityId: string): Promise<boolean> {
            if (desktop) return navigator.locks.request('planet-city-' + key(cityId), async () => {
                const res = await fetch(endpoint(cityId), { headers, method: 'DELETE' });
                if (!res.ok) throw new Error('城市布局删除失败');
                return true;
            });
            const db = await database();
            return new Promise((resolve, reject) => {
                const transaction = db.transaction('layouts', 'readwrite');
                transaction.objectStore('layouts').delete(key(cityId));
                transaction.oncomplete = () => resolve(true);
                transaction.onerror = () => reject(transaction.error || new Error('城市布局删除失败'));
                transaction.onabort = () => reject(transaction.error || new Error('城市布局删除中断'));
            });
        }
        return { read, write, remove, validate: (record: any): any => validate(record, { worldId, gridDigest }) };
    }
    window.WorldAtlasCityLayouts = Object.freeze({ create, validate, schema });
})();
