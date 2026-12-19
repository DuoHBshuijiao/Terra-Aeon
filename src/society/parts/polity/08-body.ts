        // ---------- 人口账本的非常之死：战乱、破城、饥荒、瘟疫、民变——每一笔都记在当年当地，编年史与人口图读同一本账 ----------
        const SHOCK = ['war', 'sack', 'famine', 'plague', 'revolt', 'persecution', 'genocide', 'magic'], NS = SHOCK.length;
        const shockAcc = new Map<number, number>(), shockLog: number[] = [], cumShock = new Float64Array((nR + 1) * NS);
        const noteShock = (r: number, n: number, c: number) => { if (!(n > 0))
            return; const k = r * NS + c; shockAcc.set(k, (shockAcc.get(k) || 0) + n); cumShock[k] += n; };
        const flushShocks = (y: number) => { for (const [k, n] of shockAcc)
            shockLog.push(y, (k / NS) | 0, k % NS, n); shockAcc.clear(); };
        function shock(r: number, frac: number, cause: string, _y?: unknown): number {
            if (!(frac > 0) || !(r > 0) || !human.total(r))
                return 0;
            const f = Math.min(0.9, frac);
            let n = 0;
            for (const g of human.groups(r)) {
                const k = Math.floor(g.population * f);
                if (k > 0)
                    n -= human.adjust(r, g.species, g.culture, g.religion, -k);
            }
            if (n) {
                deaths += n;
                noteShock(r, n, SHOCK.indexOf(cause));
            }
            return n;
        }
        // 大瘟疫：年份、震中与烈度由城市推演定下，在人口账本上按距震中远近减员（乡村比城市稍轻）
        const plagueList = (CPol.plagueRaw || []).map((p: { year: number; r: number; radius: number; sev: number }) => ({ ...p, dead: 0, kids: new Map<number, number>(), done: false }));
        function applyPlagues(y: number) {
            for (const pl of plagueList) {
                if (pl.done || y < pl.year)
                    continue;
                pl.done = true;
                for (let r = 1; r <= nR; r++) {
                    const d = kmBetween(r, pl.r);
                    if (d > pl.radius)
                        continue;
                    const n = shock(r, pl.sev * (1 - 0.6 * d / pl.radius) * 0.8, 'plague', y);
                    pl.dead += n;
                    const o = owner[r];
                    if (n && o >= 0)
                        pl.kids.set(o, (pl.kids.get(o) || 0) + n);
                }
            }
        }
        const humanMs = { food: 0, population: 0, cultureReligion: 0 };
        for (let r = 1; r <= nR; r++)
            initialPopulation += human.total(r);
        if (!initialPopulation)
            throw new Error('所选种族无法在任何人文区块建立人口，请调整种族适温或世界气候');
        const recordHuman = (y: number, through = y) => {
            let population = 0;
            for (let r = 1; r <= nR; r++)
                population += human.total(r);
            if (population !== initialPopulation + births - deaths)
                throw new Error(`人文人口守恒失败：${y} 年`);
            const s = human.snapshot(y);
            s.calculatedThroughYear = through;
            s.ledger = { initial: initialPopulation, births, deaths, migrated, population };
            s.food = foodSummary;
            humanSnapshots.push(s);
            if (lastFood)
                s.localFood = { demand: Float64Array.from(lastFood.foodDemand), available: Float64Array.from(lastFood.foodAvailable), sampleYear: through };
            snapshotBytes += s.offsets.byteLength + s.species.byteLength + s.culture.byteLength + s.religion.byteLength + s.population.byteLength;
            peakGroups = Math.max(peakGroups, s.population.length);
            if (s.localFood)
                snapshotBytes += s.localFood.demand.byteLength + s.localFood.available.byteLength;
        };
        // 宗教：来自宗教库（类型、传播方式、派别与异端）；推演中可能发生教派分裂，新教派追加在列表末尾
        const RELS = (opt.religions || []).map((r: any, f: number) => Object.assign({}, r, { founded: D.relFounded[f], origin: D.relOrigin[f], parent: -1, depth: 0, kind: 'root', root: f }));
        const rndRel = mulberry32Pol((h.seed | 0) + 60617); // 独立随机流：只在写有教义的宗教上取用
        const HERESY_W = { head: 3, structure: 2, theocracy: 2, tenure: 2, appointment: 2, pluralism: 2, celibacy: 1.5, marriage: 1, function: 1 };
        const pickW = <T>(items: readonly T[], w: (x: T) => number): T => { let t = 0; for (const x of items)
            t += w(x); let d = rndRel() * t; for (const x of items) {
            d -= w(x);
            if (d <= 0)
                return x;
        } return items[items.length - 1]; };
        let nRel = RELS.length;
        const RCAP = nRel + 40, relOn = new Uint8Array(RCAP), relCnt = new Float64Array(RCAP), holyOf = new Int32Array(nR + 1).fill(-1);
        RELS.forEach((o: any, f: number) => { if (o.origin)
            holyOf[o.origin] = f; o.cult = o.origin ? RPol.civ[o.origin] : -1; o.usedBr = new Set(); o.lastSchism = -1e9; });
        interface Pol08GroupKey {
            species: number;
            culture: number;
            religion: number;
        }
        interface Pol08RegionEffects {
            combat: number;
            attack: number;
            defense: number;
            assimilation: number;
            culturalResistance: number;
            religiousSpread: number;
            religiousResistance: number;
            tolerance: number;
            governance: number;
            autonomy: number;
            constructionCost: number;
            birthRate?: number;
            deathRate?: number;
        }
        interface Pol08MigrationRoute {
            viable: boolean;
            cost: number;
            days: number;
            risk: number;
            reason: string;
        }
        interface Pol08Shelter {
            b: number;
            route: Pol08MigrationRoute;
            free: number;
            merit: number;
        }
        interface Pol08Evidence {
            year: number;
            from: number;
            to: number;
            species: number;
            culture: number;
            religion: number;
            population: number;
            costDays: number;
            travelDays: number;
            risk: number;
            reason: string;
        }
        // 相同种族、有效文化和宗教的组共享已编译效果；地方吸收产生新文化对象，自然形成新缓存键。
        const bundles = species.map(() => new Map<unknown, Map<unknown, Pol08RegionEffects>>());
        const nSpeciesPol = species.length;
        const cultOffsetPol = (D.ancient ? D.ancient.length : 0) + 2;
        const nCultSlotsPol = cultOffsetPol + (h.civLib ? h.civLib.length : 0);
        const nRelSlotsPol = RCAP + 1;
        const fastBundleTotalPol = nSpeciesPol * nCultSlotsPol * nRelSlotsPol;
        const fastBundlesPol: (Pol08RegionEffects | undefined)[] | null = fastBundleTotalPol > 0 && fastBundleTotalPol <= 200000 ? new Array(fastBundleTotalPol) : null;
        function groupEffects(r: number, g: Pol08GroupKey): Pol08RegionEffects {
            if (!localRegion[r] && fastBundlesPol !== null) {
                const ci = g.culture + cultOffsetPol;
                const ri = g.religion + 1;
                if (g.species >= 0 && g.species < nSpeciesPol && ci >= 0 && ci < nCultSlotsPol && ri >= 0 && ri < nRelSlotsPol) {
                    const idx = (g.species * nCultSlotsPol + ci) * nRelSlotsPol + ri;
                    const cached = fastBundlesPol[idx];
                    if (cached !== undefined)
                        return cached;
                    const culture = cultureDefPol(g.culture);
                    const religion = g.religion >= 0 ? RELS[g.religion] : null;
                    let byReligion = bundles[g.species].get(culture);
                    if (!byReligion)
                        bundles[g.species].set(culture, byReligion = new Map());
                    let result = byReligion.get(religion);
                    if (!result) {
                        result = G.HumanRules.combine(species[g.species], culture, religion);
                        byReligion.set(religion, result!);
                    }
                    fastBundlesPol[idx] = result;
                    return result!;
                }
            }
            const culture = effectiveCulture(r, g.culture), religion = g.religion >= 0 ? RELS[g.religion] : null;
            let byReligion = bundles[g.species].get(culture);
            if (!byReligion)
                bundles[g.species].set(culture, byReligion = new Map());
            let result = byReligion.get(religion);
            if (!result) {
                result = G.HumanRules.combine(species[g.species], culture, religion);
                byReligion.set(religion, result!);
            }
            return result!;
        }
        const ZERO_REGION_EFFECTS_POL: Pol08RegionEffects = Object.freeze({ combat: 0, attack: 0, defense: 0, assimilation: 0, culturalResistance: 0, religiousSpread: 0, religiousResistance: 0, tolerance: 0, governance: 0, autonomy: 0, constructionCost: 0 });
        function regionEffects(r: number): Pol08RegionEffects {
            const total = human.total(r);
            if (!total)
                return ZERO_REGION_EFFECTS_POL;
            if (human.groupCount(r) === 1)
                return groupEffects(r, human.view(r).next().value);
            const out: Pol08RegionEffects = { combat: 0, attack: 0, defense: 0, assimilation: 0, culturalResistance: 0, religiousSpread: 0, religiousResistance: 0, tolerance: 0, governance: 0, autonomy: 0, constructionCost: 0 };
            for (const g of human.view(r)) {
                const e = groupEffects(r, g), w = g.population / total;
                out.combat += e.combat * w;
                out.attack += e.attack * w;
                out.defense += e.defense * w;
                out.assimilation += e.assimilation * w;
                out.culturalResistance += e.culturalResistance * w;
                out.religiousSpread += e.religiousSpread * w;
                out.religiousResistance += e.religiousResistance * w;
                out.tolerance += e.tolerance * w;
                out.governance += e.governance * w;
                out.autonomy += e.autonomy * w;
                out.constructionCost += e.constructionCost * w;
            }
            return out;
        }
        const holyWars = G.HolyWar.create(), rndHoly = mulberry32Pol((h.seed | 0) + 99451);
        const military = G.Military.create({ R: RPol, terrain: h, fullTerrain: opt.fullTerrain, human, species, effectsAt: groupEffects, cultureAt: effectiveCulture,
            rules: opt.militaryRules, yearDays: opt.yearDays, random: mulberry32Pol((h.seed | 0) + 99469), onDeaths(n: number, g: { source: number }) { deaths += n; if (n) {
                sync(g.source, lastHumanTick);
                noteShock(g.source, n, 0);
            } } }); // 阵亡、病亡、饿死的兵士也记在战乱名下
        const SPREAD_N: Record<string, number> = { missionary: 1.35, ethnic: 1, syncretic: 0.85 }, SPREAD_S: Record<string, number> = { missionary: 1.15, ethnic: 1, syncretic: 0.8 };
        const relTypeOf = (f: number): string | null => f >= 0 && RELS[f] ? RELS[f].type : null;
        const relSpreadOf = (f: number): string | null => f >= 0 && RELS[f] ? RELS[f].spread : null;
        const ethnicMul = (f: number, r: number): number => relSpreadOf(f) === 'ethnic' && RELS[f].cult >= 0 && cult[r] !== RELS[f].cult ? 0.25 : 1; // 民族宗教：难以传给外族
        // 复用的单轮临时缓冲：仅在单次 stepCR / stepHuman 内部读写，绝不对外返回引用。
        const influencePol: (Pol08RegionEffects | null)[] = new Array(nR + 1);
        const influenceAtPol = (r: number): Pol08RegionEffects => influencePol[r] || (influencePol[r] = regionEffects(r));
        const contactSlotsPol = nCultSlotsPol * RCAP;
        const contactStampPol = contactSlotsPol > 0 && contactSlotsPol <= 65536 ? new Int32Array(contactSlotsPol) : null;
        const contactValPol = contactStampPol ? new Float64Array(contactSlotsPol) : null;
        let contactEpochPol = 0;
        const fallbackContactsPol = new Map<number, Map<number, number>>();
        function stepCR(y: number, gf: number) {
            const started = Date.now();
            influencePol.fill(null);
            const changeCulture = (r: number, c: number, fraction: number) => { setCult(r, c, y, fraction); influencePol[r] = null; };
            for (let f = 0; f < nRel; f++)
                if (!relOn[f] && y >= RELS[f].founded && RELS[f].origin) {
                    relOn[f] = 1;
                    setRel(RELS[f].origin, f, y, 0.6, -1);
                }
            for (let r = 1; r <= nR; r++) {
                // 文化
                const c = cult[r], fin = RPol.civ[r];
                if (c === -1) {
                    const b = cultAt(r, y);
                    if (b !== -1)
                        changeCulture(r, b, 0.3);
                    else if (sg[r] >= 1) { // 文明的前沿：邻区已成形的文化随交往、通婚、贸易向外推进，农耕越成熟越容易接受
                        let nb = 0, bc = -1, bn = 0;
                        for (let k = RPol.off[r]; k < RPol.off[r + 1]; k++) {
                            if (eSea[k])
                                continue;
                            nb++;
                            const x = cult[RPol.nbr[k]];
                            if (x === -1 || x === bc || (x <= -2 && ancientFallen.has(-2 - x)))
                                continue;
                            let n = 0;
                            for (let j = RPol.off[r]; j < RPol.off[r + 1]; j++)
                                if (!eSea[j] && cult[RPol.nbr[j]] === x)
                                    n++;
                            if (n > bn) {
                                bn = n;
                                bc = x;
                            }
                        }
                        if (bc !== -1 && rndC() < 0.1 * (0.6 + sg[r] / 4) * bn / nb)
                            changeCulture(r, bc, 0.3);
                    }
                }
                else if (c <= -2 && y >= D.ancientEnd[r])
                    changeCulture(r, cultAt(r, y), 0.3);
                // 文明国统治下的无文明居民也逐步同化；占领本身不改写居民文化。
                {
                    const p = owner[r];
                    if (p >= 0) {
                        const rc = rulingCultureAtPol(PPol[p], y);
                        if (rc !== cult[r] && civilized(rc) && !(rc <= -2 && ancientFallen.has(-2 - rc))) { // 同一种族内部可以随长期统治改变文明认同
                            let pr = isNW(r) && (!isNW(PPol[p].cap) || PPol[p].colonialFrom !== undefined) ? 0.07 : 0.009 * clampPol((y - linOwnSince[r] - 100) / 300, 0, 1) * (sg[r] >= 5 ? 1.4 : 1);
                            if (v2 && pr > 0 && !isNW(r)) {
                                // 1.6.5 文化入侵更显著：长期统治（六十年起）开始同化；统治者更开化、或身为帝国、首都文化强势时同化更快（希腊化、汉化、阿拉伯化、拉丁化式的文化圈扩张）
                                const lead = Math.max(0, sg[PPol[p].cap] - sg[r]), em = imperial.has(p) ? 1.5 : 1;
                                pr = 0.016 * clampPol((y - linOwnSince[r] - 60) / 240, 0, 1) * (sg[r] >= 5 ? 1.3 : 1) * (1 + 0.45 * lead) * em;
                            }
                            pr *= G.HumanRules.multiplier(influenceAtPol(PPol[p].cap).assimilation) / G.HumanRules.multiplier(influenceAtPol(r).culturalResistance);
                            if (rc === fin)
                                pr *= 1 + 3 * gf;
                            if (c === fin)
                                pr *= 1 - 0.85 * gf;
                            if (cult[r] === -1)
                                pr = Math.max(pr, 0.22); /* 尚无成形文化的编户之民：入籍、读书、服役，几代人就随了统治者的文化 */
                            if (pr > 0 && rndC() < pr)
                                changeCulture(r, rc, cult[r] === -1 ? 0.3 : 0.15);
                        }
                    }
                    // 本地已有主流文化：尚未归化的少数早期居民逐代融入
                    if (cult[r] !== -1 && human.share(r, 'culture', -1) > 0) {
                        human.convert(r, 'culture', cult[r], 0.2, -1);
                        sync(r, y);
                        influencePol[r] = null;
                    }
                    if (gf > 0 && cult[r] !== fin && fin >= 0) {
                        let nb = 0, nf = 0;
                        for (let k = RPol.off[r]; k < RPol.off[r + 1]; k++) {
                            nb++;
                            if (cult[RPol.nbr[k]] === fin)
                                nf++;
                        }
                        if (nf && rndC() < 0.006 * gf * nf / nb)
                            setCult(r, fin, y);
                    }
                }
                // 宗教：有文化的地方才有信仰；邻近的宗教传教扩散，国教在本国推行改宗
                if (cult[r] === -1 || sg[r] < 1)
                    continue;
                if (rel[r] >= 0 && human.share(r, 'religion', -1) > 0) {
                    human.convert(r, 'religion', rel[r], 0.15, -1);
                    sync(r, y);
                } // 主流宗教已立：仍守原始宗教的人群逐代皈依
                const cur = rel[r], rf = RPol.rel[r];
                if (cur >= 0 && holyOf[r] === cur)
                    continue;
                relCnt.fill(0);
                let nb = 0; /* 宗教发源地（圣地）不改宗 */
                for (let k = RPol.off[r]; k < RPol.off[r + 1]; k++) {
                    if (eSea[k])
                        continue;
                    const b = RPol.nbr[k], total = human.total(b);
                    nb++;
                    if (!total)
                        continue;
                    // 同一源区、方向、宗教及有效文化的接触值不依赖种族；仅此边缓存，保留全部群体。
                    const edge = RPol.edges[RPol.eid[k]];
                    const multi = human.groupCount(b) > 1;
                    if (multi) {
                        if (contactStampPol) {
                            if (++contactEpochPol === 0x7fffffff) {
                                contactStampPol.fill(0);
                                contactEpochPol = 1;
                            }
                        }
                        if (fallbackContactsPol.size)
                            fallbackContactsPol.clear();
                    }
                    for (const group of human.view(b)) {
                        const g = group.religion;
                        if (g < 0)
                            continue;
                        let contact: number | undefined;
                        if (!multi) {
                            const pilgrimage = holyOf[b] === g || holyOf[r] === g;
                            contact = G.HumanAnchors.contact(RPol, b, r, edge, effectiveCulture(b, group.culture), RELS[g], pilgrimage);
                        } else {
                            const ci = group.culture + cultOffsetPol;
                            if (contactStampPol && contactValPol && ci >= 0 && ci < nCultSlotsPol && g < RCAP) {
                                const slot = ci * RCAP + g;
                                if (contactStampPol[slot] === contactEpochPol) {
                                    contact = contactValPol[slot];
                                } else {
                                    const pilgrimage = holyOf[b] === g || holyOf[r] === g;
                                    contact = G.HumanAnchors.contact(RPol, b, r, edge, effectiveCulture(b, group.culture), RELS[g], pilgrimage);
                                    contactStampPol[slot] = contactEpochPol;
                                    contactValPol[slot] = contact!;
                                }
                            } else {
                                let byFaith = fallbackContactsPol.get(group.culture);
                                if (!byFaith)
                                    fallbackContactsPol.set(group.culture, byFaith = new Map());
                                contact = byFaith.get(g);
                                if (contact === undefined) {
                                    const pilgrimage = holyOf[b] === g || holyOf[r] === g;
                                    contact = G.HumanAnchors.contact(RPol, b, r, edge, effectiveCulture(b, group.culture), RELS[g], pilgrimage);
                                    byFaith.set(g, contact!);
                                }
                            }
                        }
                        relCnt[g] += group.population / total * contact! * G.HumanRules.multiplier(groupEffects(b, group).religiousSpread);
                    }
                }
                let best = -1, bp = 0;
                const resistance = G.HumanRules.multiplier(influenceAtPol(r).religiousResistance);
                for (let g = 0; g < nRel; g++) {
                    if (!relCnt[g])
                        continue;
                    const spN = relSpreadOf(g);
                    let pr = (1 - Math.pow(1 - (cur === -1 ? 0.32 : 0.05) * ((spN && SPREAD_N[spN]) || 1) * ethnicMul(g, r), relCnt[g])) / resistance;
                    if (g === rf)
                        pr *= 1 + 3 * gf;
                    if (cur === rf)
                        pr *= 1 - 0.85 * gf;
                    if (pr > bp) {
                        bp = pr;
                        best = g;
                    }
                }
                const p = owner[r];
                if (p >= 0) {
                    const sr = PPol[p].theoRel !== undefined ? PPol[p].theoRel : rel[PPol[p].cap];
                    if (sr >= 0) {
                        const spS = relSpreadOf(sr);
                        let pr = (PPol[p].theo !== undefined ? 1.8 : 1) * ((spS && SPREAD_S[spS]) || 1) * ethnicMul(sr, r) * (isNW(r) && (!isNW(PPol[p].cap) || PPol[p].colonialFrom !== undefined) ? 0.15 : (v2 ? (imperial.has(p) ? 0.085 : 0.065) * clampPol((y - linOwnSince[r]) / 150, 0.3, 1) : 0.04 * clampPol((y - linOwnSince[r]) / 200, 0.25, 1)) * (cur === -1 ? 2.5 : 1)); // 1.6.5 国教随征服推行得更快：宗教版图跟着帝国的疆界走
                        pr *= G.HumanRules.multiplier(influenceAtPol(PPol[p].cap).religiousSpread) / resistance;
                        if (sr === rf)
                            pr *= 1 + 3 * gf;
                        if (cur === rf)
                            pr *= 1 - 0.85 * gf;
                        if (pr > bp) {
                            bp = pr;
                            best = sr;
                        }
                    }
                }
                if (best >= 0 && rndC() < bp) {
                    setRel(r, best, y, cur === -1 ? 0.3 : 0.15);
                    influencePol[r] = null;
                }
            }
            humanMs.cultureReligion += Date.now() - started;
        }
        // 对相邻区块比较迁移阻力与生存条件；同一轮先规划再执行，避免一轮走过多条边。
        const sg = new Int8Array(nR + 1);
        const peoples = G.HistoryPeoples.create({ h, R: RPol, D, P: PPol, owner, human, species, origin: opt.origin, stage: sg,
            magic: opt.magic, speciesOf, cfg: opt.fullTerrain.cfg, carryOf, effectiveCulture, regionEffects, unrest, famine, sync, cultureNames: opt.cultureNames,
            onMove: (n: number) => { migrated += n; }, onDeath: (r: number, n: number, cause: string) => { deaths += n; noteShock(r, n, SHOCK.indexOf(cause)); } });
        let firstWinter: { city: number; year: number } | undefined;
        // stepHuman 单轮复用临时缓冲（绝不对外暴露引用）
        const shortagesPol = new Float64Array(nR + 1);
        const dirtyPol = new Set<number>();
        const moveFromPol: number[] = [], moveToPol: number[] = [], moveSpeciesPol: number[] = [], moveCulturePol: number[] = [], moveReligionPol: number[] = [], movePopPol: number[] = [];
        const moveRoutePol: Pol08MigrationRoute[] = [], moveOverwinterPol: boolean[] = [];
        const choiceDefPol: unknown[] = [], choiceSpeciesPol: number[] = [], choiceBestPol: number[] = [], choiceScorePol: number[] = [];
        const choiceRoutePol: (Pol08MigrationRoute | null)[] = [], choiceShelterPol: (Pol08Shelter | undefined)[] = [];
        const evidencePol: Pol08Evidence[] = [];
        function stepHuman(y: number) {
            lastHumanTick = y;
            applyPlagues(y);
            const tide = opt.magic && opt.magic.start(y, capK, human, bigCity, owner);
            peoples.advance(y, tide);
            const started = Date.now();
            dirtyPol.clear();
            let moveCount = 0;
            const food = G.HumanEconomy.allocate({ R: RPol, human, species, popTotal: h.popTotal, stage: sg, potentialAt: carryOf, effectsAt: groupEffects, routesAtSea, year: y });
            const afterFood = Date.now();
            humanMs.food += afterFood - started;
            foodSummary = food.summary;
            lastFood = food;
            const winter = opt.magic && opt.magic.winter(y, CPol, human, food);
            if (winter && !firstWinter) firstWinter = { city: winter.city, year: y };
            for (let r = 1; r <= nR; r++)
                shortagesPol[r] = food.foodDemand[r] > 0 ? Math.max(0, 1 - food.foodAvailable[r] / food.foodDemand[r]) : 0;
            for (let r = 1; r <= nR; r++) {
                if (!human.total(r))
                    continue;
                const shortage = shortagesPol[r], exposed = winter && winter.r === r;
                // 占用率：当地人口 / 这个时代、这种治理下能养活的人口。空余越多，孩子越容易养大（战乱、瘟疫之后的恢复）；超过上限则死亡率上升
                const occupancy = human.total(r) / carryOf(r), room = Math.max(0, 1 - occupancy);
                const u = Math.min(1, Math.max(0, unrest[r] || 0)), fam = Math.min(1, famine[r] || 0); // 民怨与灾年：少生、多死
                // 单组区块只计算一次迁移意向，多组区块用复用平面数组缓存，避免每轮分配两级 Map。
                const multiGroup = human.groupCount(r) > 1;
                let choiceCount = 0;
                for (const g of human.view(r)) {
                    const oldPopulation = g.population;
                    const s = species[g.species];
                    let best = -1, bestScore = 0, bestRoute: Pol08MigrationRoute | null = null, shelter: Pol08Shelter | undefined;
                    const here = habitat[g.species][r];
                    const effects = groupEffects(r, g);
                    const born = Math.floor(oldPopulation * (0.010 + 0.035 * room) * (1 - 0.5 * shortage) * (1 - 0.4 * u) * (1 - 0.4 * fam) * G.HumanRules.multiplier(effects.birthRate));
                    const dead = Math.min(oldPopulation + born, Math.floor(oldPopulation * (0.010 + shortage * 0.02 + Math.min(0.03, Math.max(0, occupancy - 1) * 0.03) + 0.008 * u + (1 - here) * 0.002) * G.HumanRules.multiplier(effects.deathRate)));
                    human.adjust(r, g.species, g.culture, g.religion, born - dead);
                    births += born;
                    deaths += dead;
                    if (oldPopulation < 50)
                        continue; // 本轮最多迁出 2%，不足一人自然无法迁移
                    const def = effectiveCulture(r, g.culture);
                    let byCulture = migrationRoutes.get(def);
                    if (!byCulture)
                        migrationRoutes.set(def, byCulture = new Map());
                    let foundChoice = false;
                    if (multiGroup) {
                        for (let ci = 0; ci < choiceCount; ci++) {
                            if (choiceSpeciesPol[ci] === g.species && choiceDefPol[ci] === def) {
                                best = choiceBestPol[ci];
                                bestScore = choiceScorePol[ci];
                                bestRoute = choiceRoutePol[ci];
                                shelter = choiceShelterPol[ci];
                                foundChoice = true;
                                break;
                            }
                        }
                    }
                    if (!foundChoice) {
                        const pressure = Math.min(1, Math.max(0, occupancy - 0.7)) * 0.3;
                        for (let k = RPol.off[r]; k < RPol.off[r + 1]; k++) {
                            const b = RPol.nbr[k], edge = RPol.edges[RPol.eid[k]];
                            if (edge.sea)
                                continue;
                            const border = owner[b] >= 0 && owner[r] !== owner[b];
                            const routeKey = (k * nSpeciesPol + g.species) * 2 + (border ? 1 : 0);
                            let route: Pol08MigrationRoute | undefined = byCulture.get(routeKey);
                            if (!route) {
                                route = G.HumanAnchors.migration(s, RPol, r, b, edge, def, border ? { risk: 0.03, tollDays: 1 } : null);
                                byCulture.set(routeKey, route);
                            }
                            if (!route!.viable || (peoples.plural && (!RPol.weight[b] || !peoples.allows(b, g.species, g.culture))))
                                continue;
                            // 越冬迁徙与常规迁徙共用实际可走的陆路。邻区须有空间、食物和适宜的栖居条件。
                            if (exposed && shortagesPol[b] <= shortage && RPol.weight[b] > 0 && habitat[g.species][b] > .2) {
                                const free = Math.floor(carryOf(b) - human.total(b));
                                const merit = (habitat[g.species][b] + 1 - shortagesPol[b]) / (1 + route!.cost / 30);
                                if (free > 0 && (!shelter || merit > shelter.merit)) shelter = { b, route: route!, free, merit };
                            }
                            const gain = habitat[g.species][b] - here + pressure + (shortage - shortagesPol[b]) * 0.4;
                            const score = gain / (1 + route!.cost / 30);
                            if (score > bestScore) {
                                bestScore = score;
                                best = b;
                                bestRoute = route!;
                            }
                        }
                        if (multiGroup) {
                            choiceDefPol[choiceCount] = def;
                            choiceSpeciesPol[choiceCount] = g.species;
                            choiceBestPol[choiceCount] = best;
                            choiceScorePol[choiceCount] = bestScore;
                            choiceRoutePol[choiceCount] = bestRoute;
                            choiceShelterPol[choiceCount] = shelter;
                            choiceCount++;
                        }
                    }
                    const normal = best > 0 ? Math.floor(oldPopulation * Math.min(0.02, bestScore * 0.01)) : 0;
                    if (!normal && !shelter) continue;
                    if (normal) {
                        moveFromPol[moveCount] = r;
                        moveToPol[moveCount] = best;
                        moveSpeciesPol[moveCount] = g.species;
                        moveCulturePol[moveCount] = g.culture;
                        moveReligionPol[moveCount] = g.religion;
                        movePopPol[moveCount] = normal;
                        moveRoutePol[moveCount] = bestRoute!;
                        moveOverwinterPol[moveCount] = false;
                        moveCount++;
                    }
                    if (exposed && shelter) {
                        const { b, route, free } = shelter;
                        const reserved = winter.destinations.get(b) || 0;
                        const n = Math.min(Math.floor(oldPopulation * winter.rate), Math.floor(.02 * oldPopulation) - normal,
                            free - reserved - (best === b ? normal : 0));
                        if (n > 0) {
                            winter.destinations.set(b, reserved + n);
                            moveFromPol[moveCount] = r;
                            moveToPol[moveCount] = b;
                            moveSpeciesPol[moveCount] = g.species;
                            moveCulturePol[moveCount] = g.culture;
                            moveReligionPol[moveCount] = g.religion;
                            movePopPol[moveCount] = n;
                            moveRoutePol[moveCount] = route;
                            moveOverwinterPol[moveCount] = true;
                            moveCount++;
                        }
                    }
                }
                if (human.groupCount(r) > 1)
                    sync(r, y);
            }
            evidencePol.length = 0;
            if (winter) winter.destinations.clear();
            for (let mi = 0; mi < moveCount; mi++) {
                const n = movePopPol[mi];
                if (n) {
                    const a = moveFromPol[mi], b = moveToPol[mi], sp = moveSpeciesPol[mi], cu = moveCulturePol[mi], re = moveReligionPol[mi];
                    const route = moveRoutePol[mi], overwinter = moveOverwinterPol[mi];
                    const moved = human.move(a, b, sp, cu, re, n);
                    migrated += moved;
                    if (overwinter && moved) {
                        winter.moved += moved;
                        winter.destinations.set(b, (winter.destinations.get(b) || 0) + moved);
                    }
                    if (tide) {
                        if (a === tide.r) tide.left += moved;
                        if (b === tide.r) tide.arrived += moved;
                    }
                    if (moved) {
                        dirtyPol.add(a);
                        dirtyPol.add(b);
                        const worst = evidencePol.length === 4 ? evidencePol[3] : null;
                        if (!worst || moved > worst.population || (moved === worst.population && (a < worst.from || (a === worst.from && b < worst.to)))) {
                            evidencePol.push({ year: y, from: a, to: b, species: sp, culture: cu, religion: re, population: moved, costDays: route.cost, travelDays: route.days, risk: route.risk, reason: overwinter ? '冰缘越冬' : route.reason });
                            evidencePol.sort((ea, eb) => eb.population - ea.population || ea.from - eb.from || ea.to - eb.to);
                            if (evidencePol.length > 4)
                                evidencePol.pop();
                        }
                    }
                }
            }
            for (const r of dirtyPol)
                sync(r, y);
            if (tide) opt.magic.record(tide, human, food);
            if (winter) opt.magic.recordWinter(winter);
            humanMigration.push(...evidencePol); // 记录规模最大的迁移用于解释；人口账本包含所有迁移
            // 邻地往来可带来文化特征：记录接收地、双方文化、来源及年代；不创建新文化。
            if (y % 100 === 0) {
                influencePol.fill(null);
                for (let r = 1; r <= nR; r++) {
                    const target = cult[r];
                    if (target === -1 || !human.total(r))
                        continue;
                    for (let k = RPol.off[r]; k < RPol.off[r + 1]; k++) {
                        if (eSea[k])
                            continue;
                        const b = RPol.nbr[k], source = cult[b];
                        if (source === -1 || source === target || speciesOf(source) !== speciesOf(target))
                            continue;
                        const edge = RPol.edges[RPol.eid[k]], src = effectiveCulture(b, source), dst = effectiveCulture(r, target);
                        if (!src || !dst)
                            continue;
                        let contact = 0;
                        const sourceTotal = human.total(b);
                        for (const group of human.view(b)) {
                            const faith = group.religion >= 0 ? RELS[group.religion] : null;
                            contact += group.population / sourceTotal * G.HumanAnchors.contact(RPol, b, r, edge, effectiveCulture(b, group.culture), faith, false);
                        }
                        if (contact <= 0)
                            continue;
                        const shift = Math.min(0.05, contact * 0.02 * G.HumanRules.multiplier(influenceAtPol(b).assimilation) / G.HumanRules.multiplier(influenceAtPol(r).culturalResistance));
                        const changed = human.convert(r, 'culture', source, shift, target);
                        if (!changed)
                            continue;
                        sync(r, y);
                        influencePol[r] = null;
                        for (const trait of G.HumanRules.TRAITS) {
                            if (trait.scope !== 'culture')
                                continue;
                            const id = trait.id;
                            if (trait.conflicts.some((other: string) => G.HumanRules.strength(effectiveCulture(r, target), other) > 0))
                                continue;
                            const strength = G.HumanRules.strength(src, id);
                            if (strength <= G.HumanRules.strength(dst, id))
                                continue;
                            const key = target * (nR + 1) + r, marker = `${key},${id}`;
                            if (exchanged.has(marker))
                                continue;
                            if (!localTraits.has(key))
                                localTraits.set(key, new Map());
                            localTraits.get(key).set(id, strength);
                            localEffective.delete(key);
                            localRegion[r] = 1;
                            exchanged.add(marker);
                            humanExchange.push({ year: y, region: r, sourceRegion: b, sourceCulture: source, targetCulture: target, trait: id, strength });
                        }
                    }
                }
            }
            humanMs.population += Date.now() - afterFood;
        }
        function creole(seat: number, q: any, y: number) { const civ = rulingCultureAtPol(q, y); return isNW(seat) && typeOfCult(civ) !== 'new-world' ? civ : civOfNew(seat); } // 殖民地分立出来的是移民国家：随母国的文明
        function newPolity(y: number, cap: number, parents: { id: number; kind: string }[] | null | undefined, civ: number, lin?: number) {
            if (!civilized(civ))
                throw new Error('无文明居民不能建立国家');
            const id = PPol.length;
            PPol.push({ id, born: y, died: null, cap, caps: [{ year: y, city: bigCity(cap, y), r: cap }], parents: parents || [], children: [], civ, initialCiv: civ, _initialRegion: civ !== -1 && cult[cap] === civ ? cap : -1, lin: lin === undefined ? linSeq++ : lin,
                dynStart: y, mandate: drawMandate(), heldRegions: new Set(), coh: 0.8, n: 0, peakN: 0, peakYear: y, claimLin: -1, claimUntil: 0, restored: false, heirOf: -1, ext: [], liege: -1, vas: [] });
            // 文明类型只是倾向，不是定局：草原文明在草原上建立的国家多半是游牧汗国，但也会有定居的王国、城邦，日后也能走向封建、共和；
            // 其他文明在草原腹地也偶有游牧政权。称号一律取该文明文化库里对应政体的叫法（lib.t：monarchy / empire / republic / cityRepublic / nomadic……）。
            // 游牧与否主要看土地：草原腹地几乎都是游牧部族（绿洲城邦是少数），半农半牧之地两者参半，农耕之地即便是草原文明也是定居王朝
            if (civ !== undefined) {
                const Q = PPol[id], past = typeOfCult(civ) === 'pastoral', pa = RPol.pasture[cap], u = rndN();
                if (past && pa < 0.3) {
                    Q.settled = y;
                    Q.settledCiv = settleCivOf(cap, civ);
                    if (Q.settledCiv !== civ && Q.settledCiv === cult[cap])
                        Q._settledRegion = cap;
                    Q.leftSteppe = true;
                } // 草原之外建立的国家：生来就是定居王朝（用当地文明的称号）
                else
                    Q.nomad = u < Math.min(0.94, clampPol((pa - 0.20) / 0.53, 0, 1) * (past ? 0.94 : 0.80) * economyPrior);
                if (!Q.nomad && forestCommunity(cap) > 0.40 && stageAtPol(cap, y) <= 4 && bigCity(cap, y) < 0) {
                    const chance = (forestCommunity(cap) - 0.34) * economyPrior;
                    if (u > 1 - chance) Q.loose = 'tribal';
                }
            }
            for (const pa of PPol[id].parents)
                if (PPol[pa.id])
                    PPol[pa.id].children.push({ id, kind: pa.kind });
            peoples.register(PPol[id]);
            PPol[id].creole = PPol[id].parents.some((pa: { id: number }) => PPol[pa.id] && (PPol[pa.id].creole || PPol[pa.id].colonialFrom !== undefined));
            return id;
        }
