        // ---------- 重新划省：人口繁盛的省析置新省；接收来的省，新主人（尤其异族）过些年按自己的意思重划，旧省撤销 ----------
        const rndD = mulberry32Pol((h.seed | 0) + 5353); // 独立随机流
        let PCAP = 0;
        if (!historicalProvinces) {
            let s = 0;
            for (const c of CPol.cities)
                if (!c.lost && !c.fort)
                    s += c.final || 0;
            PCAP = 1.6 * s / Math.max(1, nPP);
        } // 一省城市人口的上限：今天一个省平均水平的 1.6 倍
        function regroup(list: { id: number; n: number; abolished: number | null; abolishWhy?: string }[], p: number, y: number, mergeOnly = false): boolean {
            const old = new Set(list.map(X => X.id)), regs: number[] = [];
            for (let r = 1; r <= nR; r++)
                if (old.has(prov[r]) && owner[r] === p)
                    regs.push(r);
            if (regs.length < 2)
                return false;
            const plans = historicalProvinces ? provinceGroups(regs, p, y) : null;
            if (mergeOnly && plans?.length !== 1) return false;
            // 重划不能无故丢掉已设治的辖区，交通中断由可达性校验处理。
            if (plans && plans.reduce((total, g) => total + g.regions.length, 0) !== regs.length) return false;
            const groups = plans ? plans.map(g => g.regions) : legacyGroups(regs, p, y);
            if (groups.length === list.length && groups.every(g => { const v = prov[g[0]]; return g.every(r => prov[r] === v) && PV[v].n === g.length; }))
                return false; // 与原来的划分一样
            const news: number[] = [];
            for (const [index, g] of groups.entries()) {
                const pa = [...new Set(g.map(r => prov[r]))].filter(v => v >= 0);
                const seat = plans ? plans[index].seat : seatRegion(g, y);
                if (seat < 0) {
                    for (const r of g)
                        setProv(r, -1, y);
                    continue;
                }
                const v = newProv(y, p, seat, 'redraw', pa);
                for (const r of g)
                    setProv(r, v, y);
                news.push(v);
            }
            const olds = [];
            for (const X of list)
                if (X.n === 0 && X.abolished === null) {
                    X.abolished = y;
                    X.abolishWhy = 'redraw';
                    olds.push(X.id);
                }
            ev(y, 'provRedraw', { p, olds, news, r: PPol[p].cap });
            return true;
        }
        function legacyGroups(regs: number[], p: number, y: number): number[][] {
            const { byU, uOf } = connectedUnits(regs), inSet = new Set(regs);
            const st = Math.max(4, Math.min(8, stageAtPol(PPol[p].cap, y))), ts = Math.max(2, Math.round(TS[st] * (0.8 + 0.7 * rndD())));
            const units = [...byU.keys()].sort((a: number, b: number) => regionPop(bigRegion(byU.get(b), y), y) - regionPop(bigRegion(byU.get(a), y), y) || a - b);
            const done = new Set(), groups = [];
            for (const u0 of units) {
                if (done.has(u0))
                    continue;
                const grp = [u0];
                done.add(u0);
                let size = byU.get(u0).length;
                for (let i = 0; i < grp.length && size < ts; i++)
                    for (const r of byU.get(grp[i]))
                        for (let k = RPol.off[r]; k < RPol.off[r + 1] && size < ts; k++) {
                            const b = RPol.nbr[k];
                            if (!inSet.has(b) || eSea[k])
                                continue;
                            const ub = uOf(b);
                            if (done.has(ub))
                                continue;
                            done.add(ub);
                            grp.push(ub);
                            size += byU.get(ub).length;
                        }
                groups.push(grp.flatMap(u => byU.get(u)));
            }
            return groups;
        }
        let maxPP = 0;
        function redivide(y: number) {
            const pp = new Float64Array(PV.length), pn = new Int32Array(PV.length);
            for (let r = 1; r <= nR; r++) {
                const v = prov[r];
                if (v < 0)
                    continue;
                pn[v]++;
                pp[v] += historicalProvinces ? districtWeight(r, y) : regionPop(r, y);
            }
            for (let v = 0; v < PV.length; v++)
                if (pn[v] >= 2 && pp[v] > maxPP)
                    maxPP = pp[v];
            const nPV = PV.length;
            for (let v = 0; v < nPV; v++) {
                const X = PV[v];
                if (X.abolished !== null || pn[v] < 2 || (!historicalProvinces && pp[v] < PCAP) || y - Math.max(X.created, X.lastSplit === undefined ? -1e9 : X.lastSplit) < 60)
                    continue;
                const o = X.owner;
                if (o < 0 || !PPol[o].org || PPol[o].rebel || PPol[o].died !== null)
                    continue;
                if (historicalProvinces && pp[v] < provincePolicy(o, y).target * 1.6) continue;
                splitProv(v, y, 2, 'pop');
            }
            // 两个相邻省份长期人口稀少时才考虑合并。新旧负担阈值分开，避免拆并往复。
            if (historicalProvinces) {
                const stable = (v: number) => v >= 0 && v < nPV && PV[v].abolished === null && PV[v].n > 0 &&
                    y - Math.max(PV[v].created, PV[v].gotAt ?? 0, PV[v].lastSplit ?? 0) >= 100;
                const checked = new Set<number>();
                for (let r = 1; r <= nR; r++) {
                    const a = prov[r], p = owner[r];
                    if (!stable(a) || p < 0 || PPol[p].rebel || !PPol[p].org) continue;
                    const policy = provincePolicy(p, y);
                    if (pp[a] > policy.target * 0.4) continue;
                    for (let k = RPol.off[r]; k < RPol.off[r + 1]; k++) {
                        const b = prov[RPol.nbr[k]];
                        if (a === b || !stable(b) || PV[b].owner !== p || eSea[k]) continue;
                        const key = Math.min(a, b) * nPV + Math.max(a, b);
                        if (checked.has(key) || pp[a] + pp[b] > policy.target * 0.8) continue;
                        checked.add(key);
                        if (regroup([PV[a], PV[b]], p, y, true)) break;
                    }
                }
            }
            const cand = new Map();
            for (const X of PV) {
                if (X.abolished !== null || X.n === 0 || X.gotAt === undefined || X.rdDone || y - X.gotAt < 30)
                    continue;
                X.rdDone = true;
                const o = X.owner;
                if (o < 0 || !PPol[o].org || PPol[o].rebel || PPol[o].died !== null)
                    continue;
                if (!cand.has(o))
                    cand.set(o, []);
                cand.get(o).push(X);
            }
            for (const [o, list] of cand) {
                if (list.length < 2)
                    continue;
                const alien = list.some((X: { gotCiv: number }) => X.gotCiv !== PPol[o].civ);
                if (rndD() < (alien ? 0.5 : 0.12))
                    regroup(list, o, y);
            }
        }
        function admin(y: number) {
            const order = Array.from({ length: nR }, (_: any, i: any) => i + 1).sort((a: any, b: any) => Number(prevProv[b] >= 0 && PV[prevProv[b]].seat === b) - Number(prevProv[a] >= 0 && PV[prevProv[a]].seat === a));
            for (const r of order) {
                const p = owner[r];
                if (p < 0 || !PPol[p].org || prov[r] >= 0 || y - occSince[r] < 20)
                    continue;
                const X = prevProv[r];
                const joinsOld = X >= 0 && (PV[X].n === 0 ? PV[X].seat === r && seatCity(r, y) >= 0 : Array.from({ length: RPol.off[r + 1] - RPol.off[r] }, (_: any, i: any) => RPol.off[r] + i).some((k: any) => !eSea[k] && prov[RPol.nbr[k]] === X));
                if (X >= 0 && PV[X].abolished === null && joinsOld && (PV[X].n === 0 || PV[X].owner === p)) {
                    const q0 = PV[X].owner;
                    if (q0 !== p) {
                        provOwner(X, p, y, 'conquer');
                        if (PV[X].n === 0)
                            ev(y, 'transfer', { pv: X, p, q: q0, r });
                    }
                    if (PV[X].n === 0) {
                        PV[X].seats.push([y, r]);
                        PV[X].seatCities.push([y, seatCity(r, y)]);
                    }
                    setProv(r, X, y);
                    continue;
                }
                const q = prevOwner[r];
                if (q >= 0 && PPol[q].died !== null && !PPol[q].org && PPol[q].peakN >= 2 && !fromStateMade.has(q)) { // 以国为省
                    const regs = [r], seen = new Set(regs);
                    for (let i = 0; i < regs.length; i++)
                        for (let k = RPol.off[regs[i]]; k < RPol.off[regs[i] + 1]; k++) {
                            const b = RPol.nbr[k];
                            if (!eSea[k] && !seen.has(b) && owner[b] === p && prov[b] < 0 && prevOwner[b] === q && y - occSince[b] >= 20) {
                                seen.add(b);
                                regs.push(b);
                            }
                        }
                    const seat = seatRegion(regs, y, PPol[q].cap);
                    if (seat >= 0) {
                        const v = newProv(y, p, seat, 'from-state', [], { fromState: q });
                        for (const k of regs)
                            setProv(k, v, y);
                        fromStateMade.add(q);
                        ev(y, 'fromState', { p, q, pv: v, r: seat });
                        continue;
                    }
                }
                let best = -1, bn = 1e9;
                for (let k = RPol.off[r]; k < RPol.off[r + 1]; k++) {
                    const b = RPol.nbr[k];
                    const adjacent = prov[b];
                    if (eSea[k] || owner[b] !== p || adjacent < 0 || PV[adjacent].owner !== p) continue;
                    const province = PV[adjacent];
                    let cost = province.n;
                    if (historicalProvinces) {
                        const rule = provincePolicy(p, y);
                        const distances = administration.reachable({ seat: province.seat, id: adjacent, annex: r,
                            owner, prov, year: y, limit: rule.limit });
                        const days = distances.get(r);
                        if (days === undefined) continue;
                        cost = days * (1 + province.n / rule.target);
                    }
                    if (cost < bn) {
                        bn = cost;
                        best = adjacent;
                    }
                }
                if (best >= 0) {
                    setProv(r, best, y);
                    const limit = historicalProvinces ? Math.max(3, provincePolicy(p, y).target * 2)
                        : MAXN[Math.max(4, Math.min(8, stageAtPol(PPol[p].cap, y)))];
                    if (PV[best].n > limit)
                        splitProv(best, y);
                    continue;
                }
                const regs = [r], seen = new Set([r]);
                for (let i = 0; i < regs.length; i++)
                    for (let k = RPol.off[regs[i]]; k < RPol.off[regs[i] + 1]; k++) {
                        const b = RPol.nbr[k];
                        if (!eSea[k] && !seen.has(b) && owner[b] === p && prov[b] < 0 && y - occSince[b] >= 20) {
                            seen.add(b);
                            regs.push(b);
                        }
                    }
                if (historicalProvinces) {
                    for (const group of provinceGroups(regs, p, y)) {
                        const v = newProv(y, p, group.seat, 'establish');
                        for (const k of group.regions) setProv(k, v, y);
                    }
                    continue;
                }
                const seat = seatRegion(regs, y);
                if (seat >= 0) {
                    const v = newProv(y, p, seat, 'establish');
                    for (const k of regs)
                        setProv(k, v, y);
                }
            }
            for (const X of PV)
                if (X.abolished === null && X.n === 0 && y - X.zeroSince >= 80) {
                    X.abolished = y;
                    X.abolishWhy = 'empty';
                } // 空了八十年无人收复：撤省
            if (y < E && (y / TICK) % 5 === 0)
                redivide(y);
        }
        // 战争可能切断一个省。治所所在连片保留原省，其余连片各自建省。
        function separateFragments(y: any) {
            const seen = new Uint8Array(nR + 1), fragments = new Map();
            for (let start = 1; start <= nR; start++) {
                const v = prov[start];
                if (v < 0 || seen[start])
                    continue;
                const regs = [start];
                seen[start] = 1;
                for (let i = 0; i < regs.length; i++)
                    for (let k = RPol.off[regs[i]]; k < RPol.off[regs[i] + 1]; k++) {
                        const b = RPol.nbr[k];
                        if (!eSea[k] && !seen[b] && prov[b] === v) {
                            seen[b] = 1;
                            regs.push(b);
                        }
                    }
                if (!fragments.has(v))
                    fragments.set(v, []);
                fragments.get(v).push(regs);
            }
            for (const [v, groups] of fragments) {
                if (groups.length < 2)
                    continue;
                const X = PV[v];
                for (const regs of groups) {
                    if (regs.includes(X.seat))
                        continue;
                    const seat = seatRegion(regs, y);
                    if (seat < 0) {
                        for (const r of regs)
                            setProv(r, -1, y);
                        continue;
                    }
                    const nv = newProv(y, X.owner, seat, 'split', [v]);
                    for (const r of regs)
                        setProv(r, nv, y);
                }
            }
        }
        function enforceProvinces(y: number, daysOut?: Float64Array | null, changedSea?: Set<number>) {
            const groups = new Map();
            for (let r = 1; r <= nR; r++) {
                const v = prov[r];
                if (v < 0)
                    continue;
                if (!groups.has(v))
                    groups.set(v, []);
                groups.get(v).push(r);
            }
            for (const [v, regs] of groups) {
                const X = PV[v], seat = seatRegion(regs, y, X.seat);
                if (seat < 0) {
                    for (const r of regs)
                        setProv(r, -1, y);
                    continue;
                }
                if (seat !== X.seat) {
                    X.seat = seat;
                    X.seats.push([y, seat]);
                    X.seatCities.push([y, seatCity(seat, y)]);
                    X._rev = (X._rev || 0) + 1;
                }
                else {
                    const city = seatCity(seat, y);
                    if (X.seatCities[X.seatCities.length - 1]?.[1] !== city)
                        X.seatCities.push([y, city]);
                }
                const limit = historicalProvinces ? provincePolicy(X.owner, y).limit : administration.budget;
                if (!daysOut && X._checked === X._rev && (!historicalProvinces || X._limit === limit) && !(changedSea && regs.some((r: number) => changedSea.has(r))))
                    continue;
                if (historicalProvinces) X._limit = limit;
                const distances = administration.reachable({ seat, id: v, owner, prov, year: y, limit });
                for (const r of regs) {
                    const d = distances.get(r);
                    if (d === undefined)
                        setProv(r, -1, y);
                    else if (daysOut)
                        daysOut[r] = d;
                }
                X._checked = X._rev;
            }
        }
        function secedeProvince(p: any, y: any, reachP: any) {
            const q = PPol[p];
            let best = -1, bs = 0;
            for (const X of PV) {
                if (X.abolished !== null || X.owner !== p || X.n === 0 || prov[q.cap] === X.id)
                    continue;
                const sc = kmBetween(X.seat, q.cap) / reachP + (cult[X.seat] !== q.civ ? 0.6 : 0);
                if (sc > bs) {
                    bs = sc;
                    best = X.id;
                }
            }
            if (best < 0 || bs < 1)
                return;
            const X = PV[best], civ = creole(X.seat, q, y);
            if (!civilized(civ)) {
                releaseTribes(p, Array.from({ length: nR }, (_, i) => i + 1).filter((r: any) => prov[r] === best && owner[r] === p), y);
                q.coh = Math.max(0, q.coh - 0.04);
                return;
            }
            if (!splitSlots())
                return;
            const c = newPolity(y, X.seat, [{ id: p, kind: 'secede' }], civ);
            PPol[c].org = y;
            PPol[c].claimLin = q.lin;
            PPol[c].claimUntil = y + 300;
            PPol[c].coh = 0.8;
            inheritRegions(Array.from({ length: nR }, (_, i) => i + 1).filter((r: any) => prov[r] === best && owner[r] === p).map((r: any) => [r, c]), y);
            q.coh = Math.max(0, q.coh - 0.04);
            ev(y, 'provSecede', { p: c, q: p, pv: best, r: X.seat });
        }
