/* Annual food accounting, recalculated once per historical tick.
 * Units: person-food-years, labour-hours/person-food-year, route days.
 * No currency, stockpiling or external supply. Sea deliveries require an eligible ancient port.
 * Production, transport capacity and loss coefficients are model assumptions.
 */
(function (root: unknown) {
    'use strict';
    const G = root as {
        HumanAnchors: {
            travelDays(edge: EconomyEdge, species: null, culture: null): number;
            production(input: { laborHours: number; transportHours: number; trainingHours: number;
                trainingOutput: number; materialHours: number; yieldRate: number }): { hoursPerUnit: number };
        };
        HumanRules: { multiplier(value: number): number };
        HistoryCities: { cityExists(city: HarborCity, year: number): boolean };
        HumanEconomy: { allocate: typeof allocate; harborRoutes: typeof harborRoutes };
    };
    interface EconomyEdge {
        a: number;
        b: number;
        sea?: boolean;
        tollLaborHours?: number;
        km?: number;
        rough?: number;
        river?: number;
    }
    interface SeaRoute {
        a: number;
        b: number;
        start: HarborCity;
        end: HarborCity;
        year: number;
        days: number;
        oneWay?: boolean | undefined;
        sea?: boolean | undefined;
        tollLaborHours?: number | undefined;
    }
    interface HarborCity {
        r: number;
        idx: number;
    }
    interface HarborLane {
        id: string;
        kind: string;
        km: number;
        sa: number;
        sb: number;
        year: number;
    }
    interface HarborSettlement {
        ancientPort?: boolean;
    }
    interface HarborSeaLane {
        oneWay?: boolean;
    }
    interface HarborHistoryInput {
        settlements: readonly HarborSettlement[];
        seaLanes?: readonly (HarborSeaLane | undefined)[];
    }
    interface HarborCitiesInput {
        lanes: readonly HarborLane[];
        cities: readonly (HarborCity | undefined)[];
    }
    interface PopulationGroup {
        species: number;
        culture: number;
        religion: number;
        population: number;
    }
    interface HumanPopulationLike {
        total(r: number): number;
        view(r: number): Iterable<PopulationGroup>;
        groupList?(r: number): readonly PopulationGroup[];
    }
    interface SpeciesLike {
        foodNeed: number;
    }
    interface EconomyEffects {
        foodOutput: number;
        dryFoodOutput: number;
        riverFoodOutput: number;
        mountainFoodOutput: number;
        foodNeed: number;
        dryFoodNeed: number;
        laborCost: number;
        tradeCapacity: number;
        tradeLoss: number;
    }
    interface EconomyRegions {
        nR: number;
        weight: ArrayLike<number>;
        Pr?: ArrayLike<number>;
        river?: ArrayLike<number>;
        eN?: ArrayLike<number>;
        edges: readonly EconomyEdge[];
    }
    interface AllocateOptions {
        R: EconomyRegions;
        human: HumanPopulationLike;
        species: readonly SpeciesLike[];
        popTotal: number;
        stage: ArrayLike<number>;
        potentialAt?: (r: number) => number;
        effectsAt: (r: number, g: PopulationGroup) => EconomyEffects;
        // Only supplied by the historical loop. It owns the fixed geography and
        // clears a region when its local traits change independently of membership.
        rateCache?: ({ groups: readonly PopulationGroup[]; values: number[] } | undefined)[];
        routesAtSea?: readonly SeaRoute[];
        year: number;
    }
    interface FoodRoute {
        from: number;
        to: number;
        retention: number;
        sentLimit: number;
        price: number;
        urgency: number;
        used?: boolean;
        offer?: number;
    }
    interface AllocateScratch {
        len: number;
        surplus: Float64Array;
        population: Float64Array;
        cost: Float64Array;
        tradeCapacity: Float64Array;
        tradeLoss: Float64Array;
        missing: Float64Array;
        requested: Float64Array;
        offered: Float64Array;
    }
    // Region edges never change after they are built, so the neutral (no species,
    // no culture) route duration is computed once per edge list, not every tick.
    const neutralDays = new WeakMap<readonly EconomyEdge[], Float64Array>();
    function edgeDays(edges: readonly EconomyEdge[]): Float64Array {
        let d = neutralDays.get(edges);
        if (!d || d.length !== edges.length) {
            d = new Float64Array(edges.length);
            for (let k = 0; k < edges.length; k++) {
                const e = edges[k];
                d[k] = e.sea ? NaN : G.HumanAnchors.travelDays(e, null, null);
            }
            neutralDays.set(edges, d);
        }
        return d;
    }
    let cachedProdFn: unknown = null;
    let cachedLaborByStage: Float64Array | null = null;
    function getLaborByStage(): Float64Array {
        const prodFn = G.HumanAnchors.production;
        if (cachedLaborByStage && cachedProdFn === prodFn)
            return cachedLaborByStage;
        const arr = new Float64Array(9);
        for (let s = 0; s < 9; s++) {
            arr[s] = prodFn({ laborHours: 180 / (1 + .1 * s), transportHours: 0, trainingHours: 0, trainingOutput: 1, materialHours: 0, yieldRate: 1 }).hoursPerUnit;
        }
        cachedProdFn = prodFn;
        cachedLaborByStage = arr;
        return arr;
    }
    let scratch: AllocateScratch | null = null;
    function getScratch(len: number): AllocateScratch {
        if (!scratch || scratch.len !== len) {
            scratch = {
                len,
                surplus: new Float64Array(len),
                population: new Float64Array(len),
                cost: new Float64Array(len),
                tradeCapacity: new Float64Array(len),
                tradeLoss: new Float64Array(len),
                missing: new Float64Array(len),
                requested: new Float64Array(len),
                offered: new Float64Array(len)
            };
        }
        return scratch;
    }
    const cheapest = new Map<number, FoodRoute>();
    // 仅使用历史上开通、且一端确是远古港镇的航线。邻海区块间没有航线时不能凭空运粮。
    function harborRoutes(h: HarborHistoryInput, C: HarborCitiesInput, seaSpeed: number): SeaRoute[] {
        if (!h.settlements.some(s => s.ancientPort)) return [];
        const routes: SeaRoute[] = [];
        for (const lane of C.lanes) {
            if (lane.kind !== 'sea' || !(lane.km > 0)) continue;
            const start = C.cities[lane.sa], end = C.cities[lane.sb];
            if (!start?.r || !end?.r || start.r === end.r) continue;
            if (!h.settlements[start.idx]?.ancientPort && !h.settlements[end.idx]?.ancientPort) continue;
            const source = h.seaLanes?.[Number(lane.id.slice(3))];
            if (!source) continue;
            routes.push({ a: start.r, b: end.r, start, end, year: lane.year, days: 2 + lane.km / seaSpeed, oneWay: source.oneWay });
        }
        return routes;
    }
    function allocate({ R, human, species, popTotal, stage, potentialAt, effectsAt, routesAtSea, year, rateCache }: AllocateOptions) {
        if (typeof effectsAt !== 'function')
            throw Error('缺少人口组的文化与宗教效果');
        const n = R.nR, len = n + 1;
        const demand = new Float64Array(len), production = new Float64Array(len);
        const available = new Float64Array(len), capacity = new Float64Array(len);
        const buf = getScratch(len);
        const { surplus, population, cost, tradeCapacity, tradeLoss, missing, requested, offered } = buf;
        surplus[0] = 0;
        population[0] = 0;
        cost[0] = 0;
        tradeCapacity[0] = 0;
        tradeLoss[0] = 0;
        missing[0] = 0;
        requested.fill(0);
        offered.fill(0);
        const laborByStage = getLaborByStage();
        const mult = G.HumanRules.multiplier;
        // Species requirements are fixed for this allocation only. Validate a
        // missing or invalid entry when its first population group is visited.
        const needs = Float64Array.from(species, (s) => Number.isFinite(s?.foodNeed) ? s.foodNeed : NaN);
        const weightArr = R.weight, prArr = R.Pr, riverArr = R.river, eNArr = R.eN;
        for (let r = 1; r <= n; r++) {
            const p = human.total(r), st = Math.max(0, Math.min(8, stage[r] || 0));
            const wr = weightArr[r];
            if (!Number.isFinite(p) || p < 0 || !Number.isFinite(wr) || wr < 0 || !Number.isFinite(popTotal) || popTotal < 0)
                throw Error('粮食人口或区域产能无效');
            population[r] = p;
            const dry = prArr !== undefined && Number.isFinite(prArr[r]) && prArr[r] < 400;
            const river = riverArr !== undefined && riverArr[r] > 0;
            const mountain = eNArr !== undefined && eNArr[r] >= .4;
            let labor = 0, weightedCost = 0, weightedTrade = 0, weightedLoss = 0, regDemand = 0;
            const groups = human.groupList ? human.groupList(r) : Array.from(human.view(r));
            const previous = rateCache?.[r], reuse = previous?.groups === groups;
            const rates = previous?.values || (rateCache ? [] : null);
            for (let k = 0; k < groups.length; k++) {
                const g = groups[k], count = g.population, need = needs[g.species];
                if (!(need > 0) || !Number.isFinite(count) || count < 0)
                    throw Error('粮食需求无效');
                // Cache only multipliers. Re-evaluate every population product
                // and accumulate in exactly the ledger's insertion order.
                const offset = k * 5;
                let factor: number, food: number, costFactor: number, trade: number, lossFactor: number;
                if (reuse && rates) {
                    factor = rates[offset];
                    food = rates[offset + 1];
                    costFactor = rates[offset + 2];
                    trade = rates[offset + 3];
                    lossFactor = rates[offset + 4];
                } else {
                    const fx = effectsAt(r, g);
                    factor = mult(fx.foodOutput + (dry ? fx.dryFoodOutput : 0) + (river ? fx.riverFoodOutput : 0) + (mountain ? fx.mountainFoodOutput : 0));
                    food = mult(fx.foodNeed + (dry ? fx.dryFoodNeed : 0));
                    costFactor = mult(fx.laborCost);
                    trade = mult(fx.tradeCapacity);
                    lossFactor = mult(fx.tradeLoss);
                    if (rates) {
                        rates[offset] = factor;
                        rates[offset + 1] = food;
                        rates[offset + 2] = costFactor;
                        rates[offset + 3] = trade;
                        rates[offset + 4] = lossFactor;
                    }
                }
                const work = count * factor;
                regDemand += count * need * food;
                labor += work;
                // More output per worker lowers productive labour per food unit;
                // an explicit labourCost effect modifies the input hours separately.
                weightedCost += count * costFactor;
                weightedTrade += work * trade;
                weightedLoss += work * lossFactor;
            }
            if (rateCache && rates && !reuse) rateCache[r] = { groups, values: rates };
            demand[r] = regDemand;
            // Labour limits how much of the region's agricultural potential can be used.
            const potential = potentialAt ? potentialAt(r) : wr * popTotal * (.15 + .85 * st / 8); // 时代与治理下的承载之限（与人口账本同一套）
            const prod = Math.min(labor * (1.2 + .2 * st), potential);
            production[r] = prod;
            available[r] = prod;
            surplus[r] = Math.max(0, prod - regDemand);
            missing[r] = Math.max(0, regDemand - prod);
            cost[r] = laborByStage[Math.floor(st)] * (labor > 0 ? weightedCost / labor : 1);
            tradeCapacity[r] = labor > 0 ? weightedTrade / labor : 1;
            tradeLoss[r] = labor > 0 ? weightedLoss / labor : 1;
        }
        // 同一供需对只保留到岸成本最低的路线，进口不得转售。
        cheapest.clear();
        const routes: FoodRoute[] = [];
        const neutral = edgeDays(R.edges);
        const landCount = R.edges.length, edgeCount = landCount + (routesAtSea?.length || 0);
        for (let ek = 0; ek < edgeCount; ek++) {
            const sea = ek >= landCount;
            const e: EconomyEdge | SeaRoute = sea ? routesAtSea![ek - landCount] : R.edges[ek];
            if (sea) {
                const se = e as SeaRoute;
                if (year < se.year || !G.HistoryCities.cityExists(se.start, year) || !G.HistoryCities.cityExists(se.end, year)) continue;
            }
            if (e.sea || !Number.isInteger(e.a) || !Number.isInteger(e.b) || e.a < 1 || e.b < 1 || e.a > n || e.b > n)
                continue;
            const days = sea ? (e as SeaRoute).days : neutral[ek];
            if (!Number.isFinite(days) || days < 0) continue;
            const toll = e.tollLaborHours === undefined ? 0 : e.tollLaborHours;
            if (!Number.isFinite(toll) || toll < 0)
                throw Error('粮食通行费劳动时数无效');
            const from = surplus[e.a] > 0 ? e.a : e.b, to = from === e.a ? e.b : e.a;
            if (surplus[from] <= 0 || !missing[to] || (sea && (e as SeaRoute).oneWay && from !== e.a)) continue;
            const sentLimit = production[from] * .10 * 30 / (30 + days) * tradeCapacity[from];
            const retention = 1 - Math.min(.3, days * .001 * tradeLoss[from]);
            const price = (cost[from] + days * .08 + toll) / retention;
            if (sentLimit <= 0 || !Number.isFinite(price)) continue;
            const key = from * len + to, old = cheapest.get(key);
            if (!old) {
                const route: FoodRoute = { from, to, retention, sentLimit, price, urgency: missing[to] / demand[to] };
                cheapest.set(key, route);
                routes.push(route);
            } else if (price < old.price || (price === old.price && sentLimit > old.sentLimit)) {
                old.retention = retention;
                old.sentLimit = sentLimit;
                old.price = price;
            }
        }
        cheapest.clear();
        let totalExport = 0, totalImport = 0, loss = 0, exchanges = 0, unmet = 0;
        const importedLaborCost = new Float64Array(len), imported = new Float64Array(len), exported = new Float64Array(len), exportLoss = new Float64Array(len);
        // 同一批余粮先给本地缺口率高的地区，缺口率相同则先走低成本路线。
        routes.sort((a, b) => b.urgency - a.urgency || a.price - b.price);
        function deliver(p: FoodRoute, wanted: number): number {
            const { from, to, retention } = p;
            const quantity = Math.min(missing[to], wanted, Math.min(surplus[from], p.sentLimit) * retention);
            if (!(quantity > 0)) return 0;
            if (!p.used) { p.used = true; exchanges++; }
            const sent = quantity / retention;
            p.sentLimit = Math.max(0, p.sentLimit - sent);
            surplus[from] = Math.max(0, surplus[from] - sent);
            missing[to] -= quantity;
            available[from] -= sent;
            available[to] += quantity;
            imported[to] += quantity;
            exported[from] += sent;
            exportLoss[from] += sent - quantity;
            totalExport += sent;
            totalImport += quantity;
            loss += sent - quantity;
            importedLaborCost[to] += quantity * p.price;
            return quantity;
        }
        for (let i = 0, j; i < routes.length; i = j) {
            const first = routes[i];
            j = i + 1;
            while (j < routes.length && routes[j].urgency === first.urgency && routes[j].price === first.price) j++;
            if (j === i + 1) {
                deliver(first, missing[first.to]);
                continue;
            }
            // 同档同时报价。供方按缺口比例分粮，受方按报价比例收粮。遇到运力上限时再分剩余份额。
            let active = routes.slice(i, j);
            const maxRounds = active.length * 4 + 32;
            for (let round = 0; active.length && round < maxRounds; round++) {
                for (const p of active) {
                    requested[p.from] += missing[p.to] / p.retention;
                    offered[p.to] = 0;
                }
                for (const p of active) {
                    const ratio = requested[p.from] ? Math.min(1, surplus[p.from] / requested[p.from]) : 0;
                    p.offer = Math.min(p.sentLimit * p.retention, missing[p.to] * ratio);
                    offered[p.to] += p.offer;
                }
                for (const p of active) {
                    requested[p.from] = 0;
                    if (offered[p.to] > missing[p.to]) p.offer = (p.offer || 0) * (missing[p.to] / offered[p.to]);
                }
                let deliveredTotal = 0;
                for (const p of active) deliveredTotal += deliver(p, p.offer || 0);
                if (deliveredTotal <= 1e-12) break;
                active = active.filter(p => p.sentLimit > 1e-9 && missing[p.to] > 1e-9 && surplus[p.from] > 1e-9);
            }
        }
        // Unit cost includes local labour on retained output and the full production,
        // transport and toll labour of imports, divided by food actually available.
        // No supply is represented by NaN, not a free good or invented market price.
        const unitCost = new Float64Array(len).fill(NaN);
        for (let r = 1; r <= n; r++) {
            unmet += Math.max(0, demand[r] - available[r]);
            capacity[r] = population[r] > 0 && demand[r] > 0 ? available[r] * population[r] / demand[r] : 0;
            if (available[r] > 0)
                unitCost[r] = ((available[r] - imported[r]) * cost[r] + importedLaborCost[r]) / available[r];
        }
        return { foodDemand: demand, foodProduction: production, foodAvailable: available, effectiveCapacity: capacity,
            foodImport: imported, foodExport: exported, foodExportLoss: exportLoss, importedLaborCost, unitCost,
            summary: { exchanges, totalExport, totalImport, loss, unmet } };
    }
    G.HumanEconomy = { allocate, harborRoutes };
})(typeof self !== 'undefined' ? self : globalThis);
