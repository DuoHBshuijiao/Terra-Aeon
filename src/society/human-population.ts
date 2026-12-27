/* 联合人口账本：文明从属于种族，信仰可以独立改变。 */
(function (G: typeof globalThis) {
    'use strict';
    interface Group {
        species: number;
        culture: number;
        religion: number;
        population: number;
    }
    type Identity = 'species' | 'culture' | 'religion';
    function create(nRegions: number, speciesOf: (culture: number) => number) {
        const regions = Array.from({ length: nRegions + 1 }, () => new Map<number | string, Group>());
        // Food accounting reads the groups in insertion order without editing the
        // ledger. Retain references, not population copies, until membership changes.
        const lists: (readonly Group[] | undefined)[] = new Array(nRegions + 1);
        function groupList(r: number): readonly Group[] {
            return lists[r] ??= Array.from(regions[r].values());
        }
        function removeGroup(r: number, k: number | string): void {
            regions[r].delete(k);
            lists[r] = undefined;
        }
        const totals = new Float64Array(nRegions + 1);
        // Internal map keys only. Pack common IDs into 30 bits (7 + 13 + 10)
        // without truncating custom IDs or changing the order of groups.
        function key(s: number, c: number, f: number): number | string {
            if (Number.isInteger(s) && s >= 0 && s < 128 && Number.isInteger(c) && c >= -4096 && c < 4096 &&
                Number.isInteger(f) && f >= -1 && f < 1023)
                return (s * 8192 + c + 4096) * 1024 + f + 1;
            return `${s},${c},${f}`;
        }
        function add(r: number, species: number, culture: number, religion: number, population: number) {
            if (!regions[r] || !Number.isSafeInteger(population) || population < 0)
                throw new Error('非法人口或区块');
            if (!population)
                return;
            if (culture !== -1 && speciesOf(culture) !== species)
                throw Error('人口所属的文明和种族不一致');
            const k = key(species, culture, religion), map = regions[r], old = map.get(k);
            if (old)
                old.population += population;
            else {
                map.set(k, { species, culture, religion, population });
                lists[r] = undefined;
            }
            totals[r] += population;
        }
        function move(from: number, to: number, species: number, culture: number, religion: number, population: number) {
            if (!regions[from] || !regions[to] || !Number.isSafeInteger(population) || population < 0)
                throw new Error('非法迁移');
            const map = regions[from], k = key(species, culture, religion), g = map.get(k);
            const n = Math.min(population, g ? g.population : 0);
            if (!g || !n || from === to)
                return 0;
            g.population -= n;
            totals[from] -= n;
            if (!g.population)
                removeGroup(from, k);
            add(to, species, culture, religion, n);
            return n;
        }
        function adjust(r: number, species: number, culture: number, religion: number, delta: number) {
            if (!Number.isSafeInteger(delta))
                throw new Error('非法人口变化');
            if (delta >= 0) {
                add(r, species, culture, religion, delta);
                return delta;
            }
            const map = regions[r], k = key(species, culture, religion), old = map.get(k);
            const n = Math.min(-delta, old ? old.population : 0);
            if (old && n) {
                old.population -= n;
                totals[r] -= n;
                if (!old.population)
                    removeGroup(r, k);
            }
            return -n;
        }
        function convert(r: number, field: 'culture' | 'religion', target: number, fraction: number, source?: number) {
            if (field !== 'culture' && field !== 'religion')
                throw new Error('非法认同维度');
            if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1)
                throw new Error('非法转化比例');
            const owner = field === 'culture' && target !== -1 ? speciesOf(target) : null;
            let changed = 0;
            // All additions have the target identity. They can never become a source in this pass.
            for (const [k, g] of regions[r]) {
                if ((owner !== null && owner !== g.species) || g[field] === target || (source !== undefined && g[field] !== source))
                    continue;
                const n = Math.min(g.population, Math.floor(g.population * fraction));
                if (!n)
                    continue;
                g.population -= n;
                totals[r] -= n;
                if (!g.population)
                    removeGroup(r, k);
                add(r, g.species, field === 'culture' ? target : g.culture, field === 'religion' ? target : g.religion, n);
                changed += n;
            }
            return changed;
        }
        function groups(r: number) { return Array.from(regions[r].values(), g => ({ ...g })); }
        // 只读遍历给推演热路径使用；调用方不能增删人口组。
        function view(r: number) { return regions[r].values(); }
        function groupCount(r: number) { return regions[r].size; }
        function total(r: number) { return totals[r]; }
        // Most regions have few groups. Only slots below used belong to this
        // query. Positive populations allow the winner to be updated in one pass.
        const ids = new Float64Array(8), sums = new Float64Array(8);
        function dominant(r: number, field: Identity): number {
            const region = regions[r];
            if (region.size === 1)
                return region.values().next().value![field];
            let best = -1, max = 0;
            if (region.size <= ids.length) {
                let used = 0;
                for (const g of region.values()) {
                    const id = g[field];
                    let slot = 0;
                    while (slot < used && ids[slot] !== id) slot++;
                    if (slot === used) {
                        ids[used] = id;
                        sums[used++] = 0;
                    }
                    const count = sums[slot] += g.population;
                    if (count > max || (count === max && id < best)) {
                        best = id;
                        max = count;
                    }
                }
                return best;
            }
            const counts = new Map<number, number>();
            for (const g of region.values())
                counts.set(g[field], (counts.get(g[field]) || 0) + g.population);
            for (const [v, n] of counts)
                if (n > max || (n === max && v < best)) {
                    best = v;
                    max = n;
                }
            return best;
        }
        function share(r: number, field: Identity, value: number) {
            if (!totals[r])
                return 0;
            let n = 0;
            for (const g of regions[r].values())
                if (g[field] === value)
                    n += g.population;
            return n / totals[r];
        }
        // 只存存在的联合组；压缩区块偏移不删减少数群体。
        function snapshot(year: number) {
            const offsets = new Uint32Array(regions.length + 1);
            for (let r = 0; r < regions.length; r++)
                offsets[r + 1] = offsets[r] + regions[r].size;
            const n = offsets[regions.length], species = new Int32Array(n), culture = new Int32Array(n), religion = new Int32Array(n), population = new Float64Array(n);
            let i = 0;
            for (const region of regions)
                for (const g of region.values()) {
                    species[i] = g.species;
                    culture[i] = g.culture;
                    religion[i] = g.religion;
                    population[i] = g.population;
                    i++;
                }
            return { year, offsets, species, culture, religion, population };
        }
        return { add, move, adjust, convert, groups, view, groupList, groupCount, total, dominant, share, snapshot };
    }
    (G as typeof G & { HumanPopulation: { create: typeof create } }).HumanPopulation = { create };
})(typeof self !== 'undefined' ? self : globalThis);
