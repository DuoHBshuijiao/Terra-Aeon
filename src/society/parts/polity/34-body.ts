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
            const ownSeq: any[] = Array.from({ length: nR + 1 }, () => []);
            for (let i = 0; i < log.length; i += 3)
                ownSeq[(log as any)[i]].push((log as any)[i + 1], (log as any)[i + 2]);
            const cSeq: any[] = Array.from({ length: nR + 1 }, () => []);
            for (let i = 0; i < cLog.length; i += 3)
                cSeq[cLog[i]].push(cLog[i + 1], cLog[i + 2]);
            const seqAt = (L: number[], y: number, d: number) => { let v = d; for (let k = 0; k < L.length; k += 2) {
                if (L[k] > y)
                    break;
                v = L[k + 1];
            } return v; };
            const work: any[] = [], placeEvents: any[] = [];
            function prepare(object: any, kind: any, start: any, end: any, ownerSeq: any, seats: any, firstKind: any) {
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
            for (const c of CPol.cities) {
                const r = c.r || 0;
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
            }
            for (const state of work) {
                const x = state.object;
                x.names = state.names;
                if (x.names.length)
                    x.name = x.names[x.names.length - 1][1];
            }
            for (const q of PPol)
                if (q.rebelName) {
                    const event = { text: q.rebelName, year: q.rebelSince };
                    G.HistoryCities.resolveEvent(event, CPol.cities);
                    q.rebelName = event.text;
                }
            // 编年史里的省名按当年的叫法（改隶、割据按易主之前的旧名）
            const pvName = (v: any, y: any) => { const L = PV[v].names; let n = L[0][1]; for (const x of L) {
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
