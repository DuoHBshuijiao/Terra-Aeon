        // ---------- 地名按当时的统治文化正向命名，同库易主保留原名 ----------
        {
            const rndM = mulberry32Pol((h.seed | 0) + 7373), cityUsed = new Set<string>(), provUsed = new Set<string>();
            // 已按山河定位的城名归原城所有，不能被更早建城的其他聚落抽走。
            const hanProvider = G.Toponymy?.get('han-classical');
            const hanCities = new Map<number, string>();
            if (hanProvider && h.civLib?.some((lib: NameLib | undefined) => lib?.id === hanProvider.id)) {
                for (const city of CPol.cities) {
                    const site = h.settlements[city.idx];
                    if (site && h.civLib[h.civ[site.cell] - 1]?.id === hanProvider.id && !cityUsed.has(site.name)) {
                        hanCities.set(city.idx, site.name);
                        cityUsed.add(site.name);
                    }
                }
            }
            const evolve = h.hanOrigins && hanProvider?.evolution ? hanProvider.evolution(h.seed, CPol.cities, h.FW, h.cellKm) : undefined;
            const rndHan = mulberry32Pol((h.seed | 0) ^ 0x4587d3);
            const ownSeq: number[][] = Array.from({ length: nR + 1 }, () => []);
            for (let i = 0; i < log.length; i += 3)
                ownSeq[log[i]].push(log[i + 1], log[i + 2]);
            const cSeq: number[][] = Array.from({ length: nR + 1 }, () => []);
            for (let i = 0; i < cLog.length; i += 3)
                cSeq[cLog[i]].push(cLog[i + 1], cLog[i + 2]);
            const seqAt = (L: number[], y: number, d: number) => { let v = d; for (let k = 0; k < L.length; k += 2) {
                if (L[k] > y)
                    break;
                v = L[k + 1];
            } return v; };
            const work: any[] = [], placeEvents: any[] = [];
            function prepare(object: any, kind: string, start: number, end: number, ownerSeq: any, seats: any, firstKind: any) {
                const state = { object, kind, names: [], key: null, ownerSeq, seats, firstKind, index: work.length };
                work.push(state);
                const years = new Set([start]);
                for (let i = 0; i < ownerSeq.length; i += 2) {
                    const y = ownerSeq[i], p = ownerSeq[i + 1];
                    if (y > start && y < end)
                        years.add(y);
                    if (p >= 0 && PPol[p])
                        for (const [when] of PPol[p].rulingCulture)
                            if (when > start && when < end)
                                years.add(when);
                }
                for (const [y, r] of seats) {
                    if (y > start && y < end)
                        years.add(y);
                    if (r > 0)
                        for (let i = 0; i < cSeq[r].length; i += 2) {
                            const t = cSeq[r][i];
                            if (t > start && t < end)
                                years.add(t);
                        }
                }
                for (const year of years)
                    placeEvents.push({ year, state });
            }
            for (const X of PV) {
                const os = [];
                for (let i = 0; i < X.hist.length; i += 3)
                    os.push(X.hist[i], X.hist[i + 1]);
                X._nameBeforeRuling = X.name;
                prepare(X, 'prov', X.created, X.abolished === null ? E + 1 : X.abolished, os, X.seats, X.why === 'pop' ? 'splitPop' : X.kind);
            }
            const placeLibraries = new WeakMap<HistoricalCityRow, string>();
            const lockedCity = (city: NameHistoryCity) => h.settlements[city.idx]?.creation != null || h.hanOrigins?.[city.idx]?.[0] === '手工';
            for (const c of CPol.cities) {
                const r = c.r || 0;
                if (nameLinks && lockedCity(c) && h.settlements[c.idx]?.name) cityUsed.add(h.settlements[c.idx].name);
                prepare(c, 'city', c.founded, c.ruined || E + 1, ownSeq[r], [[c.founded, r]], 'found');
            }
            placeEvents.sort((a, b) => a.year - b.year || a.state.index - b.state.index);
            for (const { year, state } of placeEvents) {
                const o = seqAt(state.ownerSeq, year, -1);
                let r = state.seats[0][1];
                for (const [y, rr] of state.seats) {
                    if (y > year)
                        break;
                    r = rr;
                }
                const known = o >= 0 && PPol[o] ? datedName(PPol[o].rulingCulture, year) : null;
                const civ = civOr(known ? known[1] : r > 0 ? seqAt(cSeq[r], year, -1) : -1, r), pool = state.kind === 'city' ? cityUsed : provUsed;
                if (nameLinks && state.kind === 'city' && lockedCity(state.object)) {
                    if (!state.names.length) {
                        const manual = h.settlements[state.object.idx]?.name ?? state.object.name;
                        state.names.push([year, manual, 'found', o]);
                        state.object.origin = ['手工', ''];
                    }
                    continue;
                }
                const beforeCount = state.names.length;
                if (evolve && state.kind === 'city') {
                    const idx = state.object.idx, initial = hanCities.get(idx);
                    const local = Boolean(hanProvider && libOf(civ).id === hanProvider.id);
                    if (initial || state.han || (!state.names.length && local)) {
                        state.han = true;
                        const dynasty = o >= 0 && state.lastOwner !== o &&
                            PPol[o]?.parents?.some((parent: { id: number; kind: string }) =>
                                parent.kind === 'dynasty' && parent.id === state.lastOwner);
                        evolve(state, year, o, libKeyOf(civ), local, dynasty, initial, h.hanOrigins[idx],
                            h.hanOrigins[idx]?.[0] === '手工', cityUsed,
                            () => drawRulingName(libOf(civ), 'city', cityUsed, rndHan));
                        if (nameLinks && state.names.length > beforeCount)
                            placeLibraries.set(state.names[beforeCount], libOf(civ).id);
                        continue;
                    }
                }
                advancePlaceName(state, year, civ, o, state.firstKind, libKeyOf, (c: number) => {
                    const lib = libOf(c);
                    if (hanProvider && lib.id === hanProvider.id && !state.names.length) {
                        if (state.kind === 'city') {
                            const name = hanCities.get(state.object.idx);
                            if (name) return name;
                        } else {
                            const pv = presentProv[state.object.present];
                            if (pv && hanCities.has(pv.seat) && !pool.has(pv.name)) {
                                pool.add(pv.name);
                                return pv.name;
                            }
                        }
                    }
                    return drawRulingName(lib, state.kind, pool, rndM);
                });
                if (nameLinks && state.kind === 'city' && state.names.length > beforeCount)
                    placeLibraries.set(state.names[beforeCount], libOf(civ).id);
            }
            // 改制、迁都或首都换省时只改建制称谓，保留省份身份、地名与旧称。
            const jurisdictions = new Map<number, number[]>();
            if (historicalProvinces) {
                for (let i = 0; i < pvLog.length; i += 3) {
                    const region = pvLog[i];
                    let dates = jurisdictions.get(region);
                    if (!dates) jurisdictions.set(region, dates = []);
                    dates.push(pvLog[i + 1], pvLog[i + 2]);
                }
            }
            type ProvinceName = [number, string, string, number];
            function titledNames(id: number, names: ProvinceName[], owners: number[]): ProvinceName[] {
                const changes = new Set(names.map(n => n[0])), X = PV[id];
                for (let i = 0; i < owners.length; i += 2) {
                    const start = owners[i], q = PPol[owners[i + 1]], until = owners[i + 2] ?? X.abolished ?? E + 1;
                    if (!q) continue;
                    const mark = (t: number) => { if (t >= start && t < until) changes.add(t); };
                    mark(start);
                    for (const row of q.gov) mark(row[0]);
                    for (const cap of q.caps) {
                        mark(cap.year);
                        const moves = jurisdictions.get(cap.r) || [];
                        for (let j = 0; j < moves.length; j += 2)
                            if (moves[j + 1] === id || moves[j - 1] === id) mark(moves[j]);
                    }
                }
                const result: ProvinceName[] = [];
                for (const year of [...changes].sort((a, b) => a - b)) {
                    const o = seqAt(owners, year, -1), q = PPol[o], original = datedName(names, year);
                    if (!q || !original) continue;
                    const gov = datedName(q.gov, year);
                    const kind = G.AdminSys?.classOf(gov?.[2], gov?.[3]) ?? provinceKind(o, year);
                    const ranks = G.RegimeProvinces.provinceRanks(kind, libOf(rulingCultureAtPol(q, year)));
                    const cap = capAtPol(q, year).r;
                    const royal = seqAt(jurisdictions.get(cap) || [], year, -1) === id;
                    const rank: string = royal ? ranks.royal : ranks.mid;
                    const base: string = original[1];
                    const stem = base.replace(/(?:都护府|总督区|伯爵领|公爵领|男爵领|边伯领|[郡州府省县道路领盟畿区])$/, '') || base;
                    const name = stem + rank;
                    X.rank = rank;
                    if (result.at(-1)?.[1] !== name)
                        result.push([year, name, year === original[0] ? original[2] : 'reform', o]);
                }
                return result.length ? result : names;
            }
            for (const state of work) {
                const x = state.object;
                x.names = historicalProvinces && state.kind === 'prov'
                    ? titledNames(x.id, state.names, state.ownerSeq) : state.names;
                if (x.names.length)
                    x.name = x.names[x.names.length - 1][1];
            }
            if (nameLinks) {
                const riverByRegion = new Map<number, string>();
                // 河名的标注点往往在河口。沿实际干流登记途经的区块，交汇处优先采用主河名。
                const network = opt.fullTerrain?.Hy?.rivers;
                const markRiver = (x: number, y: number, name: string) => {
                    const r = RPol.regionOf[Math.floor(y / 2) * h.W + Math.floor(x / 2)];
                    if (r > 0 && !riverByRegion.has(r)) riverByRegion.set(r, name);
                };
                for (const river of opt.rivers ?? []) {
                    if (!river.name) continue;
                    const stem = network?.stems?.[river.stem];
                    if (!stem) markRiver(river.x, river.y, river.name);
                    else for (const line of stem.r) {
                        for (let j = network.offs[line]; j < network.offs[line + 1]; j++)
                            markRiver(network.pts[j * 7], network.pts[j * 7 + 1], river.name);
                    }
                }
                if (hanLedgerPol || phonoLedgerPol)
                    peoples.archive.clanGeography = nameLinks.geography(RPol, riverByRegion);
                nameLinks.link({
                    histV: h.histV, seed: h.seed, cities: CPol.cities, realms: PPol, used: cityUsed, library: libOf,
                    owner: (r, y) => seqAt(ownSeq[r] ?? [], y, -1), vassal: vasAt, locked: lockedCity, riverByRegion,
                    placeLib: (city, y) => placeLibraries.get(datedName(city.names, y))
                });
                // 沿用编年史中的原始家族引用，不替换文本里碰巧同名的地名或国号。
                for (const t of texts) if (t.kind === 'house' || t.kind === 'overthrow')
                    t.text = t.text.replace(/\u0001house:(\d+)\u0002/g, (_: string, key: string) => houseRefs[Number(key)][2]);
                texts.splice(peopleTextOffset, 0, ...peoples.written(nameAt), ...peoples.chronicles(nameAt, E));
            }
            for (const q of PPol)
                if (q.rebelName) {
                    const event = { text: q.rebelName, year: q.rebelSince };
                    G.HistoryCities.resolveEvent(event, CPol.cities);
                    q.rebelName = event.text;
                }
            // 编年史里的省名按当年的叫法（改隶、割据按易主之前的旧名）
            const pvName = (v: number, y: number) => { const L = PV[v].names; let n = L[0][1]; for (const x of L) {
                if (x[0] > y)
                    break;
                n = x[1];
            } return n; };
            for (const t of texts) {
                const ids = [t.pv, t.nv].concat(t.pvs || []).filter(v => v !== undefined && v >= 0 && PV[v]);
                if (!ids.length)
                    continue;
                const yy = t.kind === 'transfer' || t.kind === 'provSecede' ? t.year - 1 : t.year;
                for (const v of new Set(ids)) {
                    const a = PV[v]._nameBeforeRuling, b = pvName(v, yy);
                    if (a !== b)
                        t.text = t.text.split(a).join(b);
                }
            }
        }
