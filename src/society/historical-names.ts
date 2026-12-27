// 建城与家族取名共用独立种子，绝不推进历史或人生的随机流。
interface HistoricalNameRule {
    origin: number;
    dedicate: number;
    ruler: number;
    houseEndings: string[];
    townEndings: string[];
    prefix?: boolean;
    townPrefixes?: string[];
    surnames?: string;
}
declare const HISTORICAL_NAME_RULES: Record<string, HistoricalNameRule>;
interface ClanSpread {
    singleKeep: number; modifierKeep: number; reach: number;
    river: number; road: number; sea: number; rugged: number; dry: number; border: number;
    arrival: number; repeat: number;
}
declare const HAN_REGIONAL_CLANS: {
    spread: ClanSpread;
    districts: { roots: string; families: string }[];
    civilizations: string[];
};
interface NameClanRules {
    regional: { districtCount: number; cultureCount: number; districtShare: number; cultureShare: number };
    houses: { settlementYears: number; seatYears: number; legacyYears: number; share: Record<string, number> };
    migration: { minimumPeople: number; waveYears: number; memoryYears: number; fullSharePeople: number; maxShare: number; relayShare: number; maxHops: number };
}
declare const HAN_CLAN_RULES: NameClanRules & { generationYears: number };
interface RegionalClanBook extends NameClanRules {
    spread: ClanSpread;
    id: string;
    familyTerm: string;
    houseTerm: string;
    houses: NameClanRules['houses'] & { townWeight: number; seatWeight: number };
    districts: { roots: string[]; families: string[] }[];
    civilizations: string[][];
}
declare const PHONO_REGIONAL_CLANS: RegionalClanBook[];
interface ClanMigration {
    year: number;
    from: number;
    to: number;
    culture: number;
    population: number;
    reason?: string;
}
interface ClanLedger {
    record(year: number, from: number, to: number, culture: number, moved: number): void;
    pack(): Float64Array;
}
interface ClanLandscape {
    edges: { a: number; b: number; rough: number; river: number; sea: number; km: number }[];
    arid?: ArrayLike<number>;
}
interface ClanGeography {
    edges: Float32Array;
    rivers: Record<number, string>;
}
interface ClanLog { off: ArrayLike<number>; year: ArrayLike<number>; val: ArrayLike<number> }
interface ClanHistory {
    cultLog?: ClanLog;
    provLog?: ClanLog;
    provinces?: { names: [number, string, ...unknown[]][]; created?: number; abolished?: number | null }[];
    roads?: { sa: number; sb: number; year: number }[];
    lanes?: { sa?: number; sb?: number; sas?: number[]; year: number }[];
    cities?: { idx?: number; r: number; founded: number; ruined?: number | null; names: [number, string, ...unknown[]][] }[];
    polities?: {
        died: number | null;
        caps?: [number, number, number][];
        houses?: [number, string, number, number, string, boolean][];
    }[];
    human?: { peoples?: { clanGeography?: ClanGeography; hanSettlements?: ArrayLike<number>; phonoSettlements?: ArrayLike<number> }; migration?: ClanMigration[] };
}
interface ClanOrigin {
    kind: '地方' | '文明' | '望族' | '迁入';
    surname: string;
    region: number;
    source: string;
    since: number;
    route: { year: number; from: number; to: number; population: number; via?: string }[];
}
interface ClanChoice {
    origin: ClanOrigin;
    lineage: string;
    generation: number;
}
interface ClanRequest {
    world: number;
    culture: number;
    region: number;
    time: number;
    seed: string;
    background: string;
}
type HistoricalCityRow = [number, string, string, number];
interface NameHistoryCity {
    idx: number;
    r: number;
    name: string;
    founded: number;
    ruined?: number | null;
    names: HistoricalCityRow[];
    origin?: [string, string, number?];
    type?: string;
    treeCity?: boolean;
    lost?: boolean;
    colonial?: number;
    dedication?: { kind: string; polity: number; branch: number; ruler: number; source: string; culture: string };
}
interface HouseOrigin {
    year: number;
    source: string;
    kind: '河流' | '都城' | '封地';
    city: number;
    region: number;
    polity: number;
}
type HistoricHouse = [number, string, string, number, number | undefined, number, boolean];
interface NamingRealm {
    id: number;
    born: number;
    died: number | null;
    republic?: boolean;
    parents: { kind: string; id: number }[];
    caps: { year: number; city: number; r: number }[];
    vas: number[];
    houses: HistoricHouse[];
    houseOrigins?: Record<number, HouseOrigin>;
    houseName: string;
    rulers: [number, string, string, number, number, string, string][];
}
interface HistoricalNameContext {
    seed: number;
    histV: number;
    cities: NameHistoryCity[];
    realms: NamingRealm[];
    used: Set<string>;
    library: (civ: number) => CultureLibraryInput;
    owner: (region: number, year: number) => number;
    placeLib: (city: NameHistoryCity, year: number) => string | undefined;
    riverByRegion: Map<number, string>;
    locked: (city: NameHistoryCity) => boolean;
    vassal: (realm: NamingRealm, year: number) => boolean;
}
interface HistoricalNamesApi {
    geography(land: ClanLandscape, rivers: ReadonlyMap<number, string>): ClanGeography;
    link(context: HistoricalNameContext): void;
    domain(lib: CultureLibraryInput | null, histV: number, seed: string, place: string): string | undefined;
    hanLedger(cultures: readonly number[]): ClanLedger | undefined;
    phonoLedger(cultures: ReadonlyMap<number, string>): ClanLedger | undefined;
    clan(lib: CultureLibraryInput | null, histV: number, history: ClanHistory, request: ClanRequest): ClanChoice | undefined;
    clanTerms(id: string): { familyTerm: string; houseTerm: string } | undefined;
    hanClan(lib: CultureLibraryInput | null, histV: number, history: ClanHistory, request: ClanRequest): ClanChoice | undefined;
}

(function (
    G: typeof globalThis & {
        HistoricalNames?: HistoricalNamesApi;
        Anthroponymy?: PersonNameEngine;
        Toponymy?: ToponymyRegistry;
        PhonoEngine?: { providers: Record<string, PersonPhonology> };
    }
) {
    'use strict';
    const rules = HISTORICAL_NAME_RULES;
    function hash(key: string): number {
        let h = 2166136261;
        for (const c of key) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
        return (h ^ (h >>> 16)) >>> 0;
    }
    function valid(id: string, text: string): boolean {
        return text.length <= 7 && !/(.)\1/u.test(text) && (G.Toponymy?.allowed(id, text) ?? true);
    }
    function eligible(lib: CultureLibraryInput | null, histV: number): lib is CultureLibraryInput {
        return !!lib && histV >= 12 && !!rules[lib.id] && !!G.Anthroponymy?.accepts(lib, histV);
    }
    // 地名只来自当时能读到的称呼。去掉行政后缀，排除占位符、编号和外部标记。
    function stem(place: string): string {
        if (!place || /未命名|未详|无名/.test(place) || !/^\p{Script=Han}{1,10}$/u.test(place)) return '';
        return place.replace(/(?:都护府|总督区|公爵领|伯爵领|男爵领|乡间|[省郡州府县城镇堡港河湖江])$/u, '') || place;
    }
    // 同一地名有一个常见家名和若干支系。同一家庭的选择只取决于家系种子。
    const cityFamilies = new Map<string, Map<string, string[]>>();
    function familyOptions(id: string, base: string, sounds: PersonPhonology): string[] {
        const rule = rules[id],
            style = sounds.familyStyle;
        const local = hash(id + '/' + base);
        const hybrid = !!style.inheritedEndings;
        const stem = sounds.placeStem(base);
        const primary = hybrid ? base[0] : base;
        const candidates = new Map<string, number>();
        if (
            base.length === 2 &&
            style.inheritedEndings?.includes(base[1]) &&
            sounds.naturalSurname(base) &&
            valid(id, base)
        ) {
            // 有明确双字姓形的外来地名无法追溯原音，按原有规则整词沿用。
            if (!sounds.isPlace(base) && !stem) return [base];
            candidates.set(base, -1);
        }
        function collect(core: string, endings: readonly string[], branch: boolean, raw?: string): void {
            for (let i = 0; i < endings.length; i++) {
                const end = endings[(local + i) % endings.length];
                const name = sounds.linkWord(core, end, !branch && !!rule.prefix, true, raw);
                if (!name || name === base || candidates.has(name) || sounds.isPlace(name) || !valid(id, name))
                    continue;
                if (!sounds.naturalSurname(name)) continue;
                // 扩充的族尾优先搭配短词根；常规地名姓在同等条件下优先。
                candidates.set(name, Math.max(0, name.length - style.preferredLength) * 2 + Number(branch));
            }
        }
        collect(primary, rule.houseEndings, false);
        if (hybrid) collect(primary, style.branches, true);
        else if (sounds.isPlace(base) || stem) {
            if (stem && stem.text !== base) collect(stem.text, style.branches, true, stem.raw);
            if (!stem || candidates.size < 3 || base.length < style.preferredLength)
                collect(base, style.branches, true);
        }
        return [...candidates].sort((a, b) => a[1] - b[1]).map(([name]) => name);
    }

    function placeFamilies(id: string, base: string, sounds: PersonPhonology): string[] {
        let index = cityFamilies.get(id);
        if (!index) {
            index = new Map();
            const used = new Set<string>();
            // 仅在固定的内置城市表内分散常见姓。短地名优先，结果和实际城市生成顺序无关。
            for (const city of [...sounds.cities].sort((a, b) => a.length - b.length)) {
                const options = familyOptions(id, city, sounds);
                const first = options.findIndex((name) => !used.has(name));
                if (first > 0) options.unshift(...options.splice(first, 1));
                if (options.length) used.add(options[0]);
                index.set(city, options);
            }
            cityFamilies.set(id, index);
        }
        return index.get(base) ?? familyOptions(id, base, sounds);
    }
    // 先查完整原名。只有去掉修饰字后可以核实原音，才允许借用短词根。
    function placeEvidence(sounds: PersonPhonology, place: string) {
        const base = stem(place);
        const full = sounds.placeStem(place) ?? sounds.placeStem(base);
        if (full || sounds.isPlace(place) || sounds.isPlace(base))
            return { base: sounds.placeStem(place) ? place : base, root: full?.raw, modified: false };
        const modified = /^[新旧故东西南北上下大小]/u.test(base) && base.length > 2;
        const short = modified ? base.slice(1) : '';
        const native = short ? sounds.placeStem(short) : undefined;
        return { base: native ? short : base, root: native?.raw, modified };
    }
    function family(id: string, place: string, lineage?: string): string | undefined {
        const rule = rules[id],
            base = stem(place);
        if (!base) return;
        if (rule.surnames) {
            // 「家堡」的堡属于家族后缀，不能当成行政后缀截掉。
            const town = rule.townEndings.some((end) => place.endsWith(end)) ? place : base;
            return G.Anthroponymy?.hanPlaceSurname(town, rule.surnames, rule.townEndings);
        }
        const sounds = G.PhonoEngine?.providers[id];
        if (!sounds) return;
        const options = placeFamilies(id, placeEvidence(sounds, place).base, sounds);
        if (options.length <= 1 || lineage === undefined) return options[0];
        const roll = hash(lineage + '/branch');
        if (roll % 100 < sounds.familyStyle.homeShare) return options[0];
        return options[1 + (Math.floor(roll / 100) % (options.length - 1))];
    }
    function domain(lib: CultureLibraryInput | null, histV: number, seed: string, place: string): string | undefined {
        if (!eligible(lib, histV) || !stem(place)) return;
        const roll = hash(seed + '/home/' + place);
        if (roll % 100 >= rules[lib.id].origin) return;
        const sounds = G.PhonoEngine?.providers[lib.id], spread = profiles.get(lib.id)?.spread;
        if (spread && sounds) {
            const info = placeEvidence(sounds, place);
            const options = placeFamilies(lib.id, info.base, sounds);
            const keep = info.modified && !info.root ? spread.modifierKeep : options.length === 1 ? spread.singleKeep : 100;
            if (hash(seed + '/retain/' + lib.id) % 100 >= keep) return;
        }
        const surname = family(lib.id, place, seed);
        return surname && G.Anthroponymy?.acceptsFamily(lib.id, surname) ? surname : undefined;
    }
    function at<T extends [number, ...unknown[]]>(rows: readonly T[], year: number): T | undefined {
        let last: T | undefined;
        for (const row of rows) {
            if (row[0] > year) break;
            last = row;
        }
        return last;
    }

    // 洪水、战争等会使都城失效。只有真实存续、在本国辖内的旧城能成为家名来源。
    function houseSource(c: HistoricalNameContext, q: NamingRealm, year: number, id: string): HouseOrigin | undefined {
        let cap: NamingRealm['caps'][number] | undefined;
        for (const seat of q.caps) {
            if (seat.year > year) break;
            cap = seat;
        }
        if (!cap || cap.r <= 0 || c.owner(cap.r, year) !== q.id) return;
        const river = c.riverByRegion.get(cap.r);
        if (river && ['phono-steppe', 'phono-savanna', 'phono-cordillera'].includes(id))
            return { year, source: river, kind: '河流', city: -1, region: cap.r, polity: q.id };
        const city = c.cities[cap.city];
        if (!city || city.r !== cap.r || city.founded >= year || (city.ruined != null && city.ruined <= year)) return;
        const row = at(city.names, year);
        if (!row || row[0] >= year || c.placeLib(city, year) !== id) return;
        return {
            year,
            source: row[1],
            kind: c.vassal(q, year) ? '封地' : '都城',
            city: cap.city,
            region: cap.r,
            polity: q.id
        };
    }
    function renameHouse(c: HistoricalNameContext, q: NamingRealm, k: number, year: number): void {
        const house = q.houses[k],
            old = house[1],
            lib = c.library(house[5]);
        if (q.republic || !old || old === '未详' || !house[2] || !eligible(lib, c.histV)) return;
        let source: HouseOrigin | undefined;
        let surname: string | undefined;
        if (house[6]) {
            // 复国继承原支，不因迁都重新取姓。
            const parent = q.parents.find((p) => p.kind === 'restore');
            const former = parent && c.realms[parent.id];
            if (!former) return;
            let j = former.houses.length - 1;
            while (j >= 0 && (former.houses[j][4] ?? former.houses[j][0]) > year) j--;
            source = former.houseOrigins?.[j];
            surname = former.houses[j]?.[1];
        } else {
            const roll = hash(c.seed + '/estate/' + q.id + '/' + k);
            if (roll % 100 >= rules[lib.id].origin) return;
            source = houseSource(c, q, year, lib.id);
            if (source) surname = family(lib.id, source.source, c.seed + '/estate/' + q.id + '/' + k);
        }
        if (!source || !surname || surname === old) return;
        if (!house[6]) {
            if (q.houses.some((h) => h[1] === surname)) return;
            let prior = q.parents.find((p) => p.kind === 'dynasty');
            for (let i = 0; prior && i < 8; i++) {
                const ancestor = c.realms[prior.id];
                if (!ancestor || ancestor.houses.some((h) => h[1] === surname)) return;
                prior = ancestor.parents.find((p) => p.kind === 'dynasty');
            }
        }
        // 只更新本支明确沿用旧姓的君主，保留个人名、庙号、父名和序号。
        const changes: [NamingRealm['rulers'][number], string][] = [];
        for (const row of q.rulers) {
            if (row[3] !== k || row[4] === -1 || ['elect', 'rebel', 'rebel2'].includes(row[6])) continue;
            const style = c.library(row[4]).id;
            const display = row[1],
                given = row[5];
            let next = display;
            if (style === 'han-classical' || style === 'east-hybrid') {
                if (display.endsWith(old + given)) {
                    // 整支改姓前逐位复核，不能让后置改姓绕过生成时的避讳和近音检查。
                    if (style === 'han-classical') {
                        const seed = c.seed + '/estate/' + q.id + '/' + k + '/' + row[0];
                        if (!G.Anthroponymy?.allowsHanJoin(surname, given, 'person', seed)) return;
                    } else if (G.Anthroponymy?.joinCost(style, surname, given)) return;
                    next = display.slice(0, -(old + given).length) + surname + given;
                }
            } else if (style === 'phono-roman' && display.startsWith(given + '·' + old + '·')) {
                const branch = display.slice(given.length + old.length + 2);
                if (
                    given === surname ||
                    branch === surname ||
                    G.Anthroponymy?.joinCost(style, given, surname) ||
                    G.Anthroponymy?.joinCost(style, surname, branch)
                )
                    return;
                next = given + '·' + surname + '·' + branch;
            } else if (display.endsWith('·' + old)) {
                // 有父名时，真正与新姓相接的是父名而非君主的个人名。
                const previous = display.split('·').at(-2) ?? given;
                if (given === surname || G.Anthroponymy?.joinCost(style, previous, surname)) return;
                next = display.slice(0, -old.length) + surname;
            }
            if (next.length > 24 && next !== display) return;
            if (next !== display) changes.push([row, next]);
        }
        if (!house[2].includes(old)) return;
        house[1] = surname;
        house[2] = house[2].replace(old, surname);
        (q.houseOrigins ??= {})[k] = source;
        if (k === q.houses.length - 1) q.houseName = house[2];
        for (const [row, name] of changes) row[1] = name;
    }

    function dedicate(c: HistoricalNameContext, i: number): void {
        const city = c.cities[i],
            first = city.names[0],
            year = city.founded;
        if (!first || first[2] !== 'found' || first[0] !== year || city.lost || city.treeCity || c.locked(city)) return;
        if (city.origin && !['词库', '本地', '新设'].includes(city.origin[0])) return;
        const q = c.realms[first[3]];
        if (!q || year < q.born || (q.died != null && year >= q.died) || c.owner(city.r, year) !== q.id) return;
        const king = at(q.rulers, year);
        if (!king || king[4] === -1 || !king[5] || king[5] === '姓名未详') return;
        const lib = c.library(king[4]);
        if (!eligible(lib, c.histV) || c.placeLib(city, year) !== lib.id) return;
        const rule = rules[lib.id],
            roll = hash(c.seed + '/dedicate/' + i + '/' + q.id);
        const colony = city.colonial != null && city.colonial >= 0;
        if (roll % 100 >= (colony ? rule.dedicate * 2 : rule.dedicate)) return;
        const k = king[3],
            house = q.houses[k];
        let kind = '家族',
            source = '',
            base = '';
        if (colony && (roll >>> 8) % 2 === 0) {
            // 殖民建城事件有据可查，具体领队是推定人物，不写入君主世系。
            const person = G.Anthroponymy?.draw(lib, { histV: c.histV, seed: c.seed + '/settler/' + i });
            if (!person) return;
            kind = '开拓者';
            source = person.full;
            base = lib.id === 'han-classical' || lib.id === 'east-hybrid' ? person.surname : person.given;
        } else if (q.republic || (roll >>> 8) % 100 < rule.ruler) {
            if (lib.id === 'han-classical' || lib.id === 'east-hybrid') return;
            kind = q.republic ? '执政者' : '君主';
            source = king[1];
            base = king[5];
        } else {
            if (
                !house ||
                !house[2] ||
                house[1] === '未详' ||
                (house[4] ?? house[0]) > year ||
                house[5] === -1 ||
                c.library(house[5]).id !== lib.id ||
                ['elect', 'rebel', 'rebel2'].includes(king[6])
            )
                return;
            source = house[2];
            base = house[1];
        }
        if (!/^\p{Script=Han}{1,7}$/u.test(base)) return;
        for (let j = 0; j < rule.townEndings.length; j++) {
            const ending = rule.townEndings[((roll >>> 16) + j) % rule.townEndings.length];
            if (['港', '湾', '津'].includes(ending) && city.type !== 'port' && city.type !== 'island-port') continue;
            let root = base;
            if (kind === '家族' && rule.prefix) {
                const mark = rule.houseEndings.find((prefix) => base.startsWith(prefix));
                if (mark) root = base.slice(mark.length);
            }
            if (lib.id === 'phono-roman' && ending.endsWith('亚')) root = base.replace(/(?:乌斯|斯)$/u, '');
            if (!root) continue;
            let name: string | undefined;
            if (lib.id === 'han-classical') {
                if (!G.Anthroponymy?.allowsHanJoin(root, ending, 'town')) continue;
                name = root + ending;
            } else {
                const sounds = G.PhonoEngine?.providers[lib.id];
                let raw = G.Anthroponymy?.personSound(lib.id, base);
                if (root !== base) raw = lib.id === 'phono-roman' ? raw?.replace(/u?s$/, '') : undefined;
                name = sounds?.linkWord(root, ending, !!rule.townPrefixes?.includes(ending), false, raw);
            }
            if (!name || c.used.has(name) || !valid(lib.id, name)) continue;
            c.used.add(name);
            const original = first[1];
            first[1] = name;
            for (const row of city.names) if (row[2] === 'restore' && row[1] === original) row[1] = name;
            city.name = city.names[city.names.length - 1][1];
            city.origin = [kind, source];
            city.dedication = {
                kind,
                polity: q.id,
                branch: k,
                ruler: kind === '开拓者' ? -1 : q.rulers.indexOf(king),
                source,
                culture: lib.id
            };
            return;
        }
    }

    function link(c: HistoricalNameContext): void {
        if (!(c.histV >= 12)) return;
        const timeline: { year: number; realm?: NamingRealm; index: number }[] = [];
        // 复建、迁建沿用的旧城名，以及手工、地形和古迹来源，都优先于冠名。
        const protectedNames = new Set<string>();
        for (const city of c.cities) {
            if (city.origin && ['复建', '迁建'].includes(city.origin[0])) protectedNames.add(city.origin[1]);
            for (const row of city.names) c.used.add(row[1]);
        }
        for (const realm of c.realms)
            for (const [index, h] of realm.houses.entries()) timeline.push({ year: h[4] ?? h[0], realm, index });
        for (const [index, city] of c.cities.entries())
            if (!protectedNames.has(city.names[0]?.[1])) timeline.push({ year: city.founded, index });
        timeline.sort(
            (a, b) =>
                a.year - b.year ||
                Number(!a.realm) - Number(!b.realm) ||
                (a.realm?.id ?? 0) - (b.realm?.id ?? 0) ||
                a.index - b.index
        );
        for (const { year, realm, index } of timeline) {
            if (realm) renameHouse(c, realm, index, year);
            else dedicate(c, index);
        }
    }
    // 只旁听已过账的实际迁民。同一文明、接收地区每一代至多采一波，首个达标年份内取最大一笔。
    // 不用未来更大的迁移覆盖早先的记录。每波依次存年、来源区、接收区、文明、迁入人数。
    const profiles = new Map(PHONO_REGIONAL_CLANS.map((book) => [book.id, book]));
    function hanLedger(cultures: readonly number[]): ClanLedger | undefined {
        return migrationLedger(new Map(cultures.map((c) => [c, HAN_CLAN_RULES.migration])));
    }
    function phonoLedger(cultures: ReadonlyMap<number, string>): ClanLedger | undefined {
        const settings = new Map<number, NameClanRules['migration']>();
        for (const [culture, id] of cultures) {
            const profile = profiles.get(id);
            if (profile) settings.set(culture, profile.migration);
        }
        return migrationLedger(settings);
    }
    function migrationLedger(settings: ReadonlyMap<number, NameClanRules['migration']>): ClanLedger | undefined {
        if (!settings.size) return;
        const latest = new Map(Array.from(settings.keys(), (c) => [c, new Map<number, number>()]));
        const rows: number[] = [];
        return {
            record(year, from, to, culture, moved) {
                const migration = settings.get(culture);
                if (!migration || moved < migration.minimumPeople || from === to || from <= 0 || to <= 0) return;
                const destinations = latest.get(culture);
                if (!destinations) return;
                const i = destinations.get(to);
                if (i !== undefined && year < rows[i] + migration.waveYears) {
                    if (year === rows[i] && (moved > rows[i + 4] || (moved === rows[i + 4] && from < rows[i + 1]))) {
                        rows[i + 1] = from;
                        rows[i + 4] = moved;
                    }
                    return;
                }
                destinations.set(to, rows.length);
                rows.push(year, from, to, culture, moved);
            },
            pack: () => Float64Array.from(rows)
        };
    }

    // 地形只存一次，每条无向边七列。道路与航线沿用年表，避免把后建商路带回过去。
    function geography(land: ClanLandscape, rivers: ReadonlyMap<number, string>): ClanGeography {
        const edges = new Float32Array(land.edges.length * 7);
        let i = 0;
        for (const e of land.edges) {
            edges[i++] = e.a;
            edges[i++] = e.b;
            edges[i++] = e.rough || 0;
            edges[i++] = e.river || 0;
            edges[i++] = e.sea || 0;
            edges[i++] = e.km || 0;
            edges[i++] = Math.max(land.arid?.[e.a] ?? 0, land.arid?.[e.b] ?? 0);
        }
        return { edges, rivers: Object.fromEntries(rivers) };
    }
    type Contact = {
        to: number; land: boolean; sea: boolean; river: boolean; km: number; rugged: number; dry: number;
        routes: { start: number; end: number }[];
    };
    function logValue(log: ClanLog | undefined, region: number, time: number): number {
        if (!log || region + 1 >= log.off.length) return -1;
        let lo = log.off[region], hi = log.off[region + 1];
        const start = lo;
        while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (log.year[mid] <= time) lo = mid + 1;
            else hi = mid;
        }
        return lo > start ? log.val[lo - 1] : -1;
    }
    function activeTown(city: Town, time: number): boolean {
        return city.founded <= time && !(city.ruined != null && city.ruined > 0 && city.ruined <= time);
    }
    function contacts(h: ClanHistory): Map<number, Contact[]> {
        const graph = new Map<number, Contact[]>();
        const land = h.human?.peoples?.clanGeography;
        const edge = (a: number, b: number) => {
            let e = graph.get(a)?.find((x) => x.to === b);
            if (!e) {
                e = { to: b, land: false, sea: false, river: false, km: 0, rugged: 0, dry: 0, routes: [] };
                append(graph, a, e);
            }
            return e;
        };
        const v = land?.edges;
        if (v && land) for (let i = 0; i + 6 < v.length; i += 7) {
            const a = v[i], b = v[i + 1];
            const river = v[i + 3] > 0 || !!(land.rivers[a] && land.rivers[a] === land.rivers[b]);
            for (const link of [edge(a, b), edge(b, a)]) {
                link.land = true;
                link.rugged = v[i + 2];
                link.river = river;
                link.sea = !!v[i + 4];
                link.km = v[i + 5];
                link.dry = v[i + 6];
            }
        }
        const towns = new Map<number, Town>();
        for (const city of h.cities ?? []) if (city.idx != null && city.idx >= 0) towns.set(city.idx, city);
        const connect = (a: number, b: number, year: number) => {
            const x = towns.get(a), y = towns.get(b);
            if (!x || !y || x.r === y.r || x.r <= 0 || y.r <= 0) return;
            const start = Math.max(year, x.founded, y.founded);
            const end = Math.min(x.ruined || Infinity, y.ruined || Infinity);
            if (!(start < end)) return;
            for (const e of [edge(x.r, y.r), edge(y.r, x.r)]) e.routes.push({ start, end });
        };
        for (const road of h.roads ?? []) connect(road.sa, road.sb, road.year);
        for (const lane of h.lanes ?? []) {
            if (lane.sa != null && lane.sb != null) connect(lane.sa, lane.sb, lane.year);
            const ports = lane.sas ?? [];
            for (let i = 1; i < ports.length; i++) connect(ports[i - 1], ports[i], lane.year);
        }
        return graph;
    }
    function contactWeight(index: ClanIndex, edge: Contact, spread: ClanSpread, culture: number, time: number): number {
        const trading = edge.routes.some((r) => r.start <= time && time < r.end);
        if (!edge.land && !trading) return 0;
        const neighbor = logValue(index.history.cultLog, edge.to, time);
        // 文化边界只削弱传播，不从对方文明的词库借姓。
        if (neighbor === -1 && index.history.cultLog) return 0;
        const border = neighbor === culture ? 1 : neighbor === -1 ? 0.5 : spread.border;
        const barrier = 1 + spread.rugged * edge.rugged * 0.45 + spread.dry * edge.dry * 1.7;
        const terrain = edge.sea ? spread.sea : (edge.river ? spread.river : 1) / barrier;
        const access = trading ? spread.road * (edge.land ? 1 : 0.6) : 1;
        return border * terrain * access / (1 + edge.km / 1300);
    }
    type Seat = { start: number; end: number; surname: string; culture: number };
    type Town = NonNullable<ClanHistory['cities']>[number];
    interface ClanIndex {
        history: ClanHistory;
        contacts: Map<number, Contact[]>;
        towns: Map<number, Town[]>;
        seats: Map<number, Seat[]>;
        arrivals: Map<number, ClanMigration[]>;
        legacy: Map<number, ClanMigration[]>;
    }
    const clanIndexes = new WeakMap<ClanHistory, ClanIndex>();
    function append<T>(map: Map<number, T[]>, region: number, item: T): void {
        const list = map.get(region);
        if (list) list.push(item);
        else map.set(region, [item]);
    }
    function clanIndex(h: ClanHistory): ClanIndex {
        const cached = clanIndexes.get(h);
        if (cached) return cached;
        const index: ClanIndex = { history: h, contacts: contacts(h), towns: new Map(), seats: new Map(), arrivals: new Map(), legacy: new Map() };
        for (const city of h.cities ?? []) append(index.towns, city.r, city);
        for (const cities of index.towns.values()) cities.sort((a, b) => a.founded - b.founded);
        // 时间线的都城与王朝元组各自有起始年。只在两段存续时间相交时，记录此地曾有的家族。
        for (const q of h.polities ?? []) {
            const caps = q.caps ?? [], houses = q.houses ?? [];
            let i = 0, j = 0;
            while (i < caps.length && j < houses.length) {
                const [capYear, , region] = caps[i], [year, title, , culture, surname] = houses[j];
                const capEnd = caps[i + 1]?.[0] ?? Infinity, houseEnd = houses[j + 1]?.[0] ?? Infinity;
                const start = Math.max(capYear, year), end = Math.min(capEnd, houseEnd, q.died ?? Infinity);
                if (region > 0 && title && surname && surname !== '未详' && end > start)
                    append(index.seats, region, { start, end, surname, culture });
                if (capEnd <= houseEnd) i++;
                if (houseEnd <= capEnd) j++;
            }
        }
        const peoples = h.human?.peoples;
        for (const packed of [peoples?.hanSettlements, peoples?.phonoSettlements]) {
            if (!packed) continue;
            for (let i = 0; i + 4 < packed.length; i += 5) {
                const to = packed[i + 2];
                append(index.arrivals, to, {
                    year: packed[i], from: packed[i + 1], to, culture: packed[i + 3], population: packed[i + 4]
                });
            }
        }
        if (!peoples?.hanSettlements || !peoples?.phonoSettlements) {
            // 未采集宗族记录的旧时间线只借用已存的主要迁徙，不从人口差额猜测路线。
            for (const move of h.human?.migration ?? [])
                if (move.reason !== '冰缘越冬' && move.from > 0 && move.to > 0 && move.from !== move.to)
                    append(index.legacy, move.to, move);
        }
        for (const list of [index.arrivals, index.legacy])
            for (const arrivals of list.values()) arrivals.sort((a, b) => b.year - a.year || b.population - a.population);
        clanIndexes.set(h, index);
        return index;
    }

    const hanBook: RegionalClanBook = {
        ...HAN_CLAN_RULES,
        spread: HAN_REGIONAL_CLANS.spread,
        id: 'han-classical',
        familyTerm: '氏',
        houseTerm: '望族',
        houses: { ...HAN_CLAN_RULES.houses, townWeight: 2, seatWeight: 4 },
        districts: HAN_REGIONAL_CLANS.districts.map(({ roots, families }) => ({
            roots: [...roots], families: families.split(/\s+/)
        })),
        civilizations: HAN_REGIONAL_CLANS.civilizations.map((row) => row.split(/\s+/))
    };
    // 只引用已编译的传承姓，不用女性显示形、父名或支系名替换基本形。
    const compiled = new Map<string, RegionalClanBook>();
    function regionalBook(lib: CultureLibraryInput, histV: number): RegionalClanBook | undefined {
        if (lib.id === hanBook.id) return hanBook;
        const ready = compiled.get(lib.id);
        if (ready) return ready;
        const book = profiles.get(lib.id);
        if (!book) return;
        const active = new Set(G.Anthroponymy?.surnamePool(lib, histV));
        const names = (list: string[]) => [...new Set(list.filter((name) => active.has(name)))];
        const districts = book.districts.map((d) => ({ roots: d.roots, families: names(d.families) }))
            .filter((d) => d.families.length);
        const civilizations = book.civilizations.map(names).filter((list) => list.length);
        if (!districts.length || !civilizations.length) return;
        const result = { ...book, districts, civilizations };
        compiled.set(lib.id, result);
        return result;
    }
    function pickLocal(names: string[], count: number, key: string, roll: number): string {
        const start = hash(key) % names.length;
        return names[(start + roll % Math.min(count, names.length)) % names.length];
    }
    type District = RegionalClanBook['districts'][number];
    const districtRoots = new WeakMap<RegionalClanBook, Map<string, District>>();
    function districtFor(book: RegionalClanBook, index: ClanIndex, region: number, time: number, localKey: string) {
        let roots = districtRoots.get(book);
        if (!roots) {
            roots = new Map();
            for (const district of book.districts) for (const root of district.roots) roots.set(root, district);
            districtRoots.set(book, roots);
        }
        const sounds = G.PhonoEngine?.providers[book.id];
        for (const city of index.towns.get(region) ?? []) {
            if (!activeTown(city, time)) continue;
            const first = city.names[0];
            if (!first || first[0] > time) continue;
            const name = first[1];
            // 汉语地域字只用来分组，不把非姓氏的地名用字直接传给人物。
            const base = stem(name);
            const hanRoot = !sounds && (family(book.id, name) ?? (/^[新旧故东西南北上下大小]/u.test(base) && roots.has(base[1]) ? base[1] : base[0]));
            const root = sounds ? placeEvidence(sounds, name).root : hanRoot;
            const district = root && roots.get(root);
            if (district) return district;
        }
        return book.districts[hash(localKey) % book.districts.length];
    }
    function sharedFamily(book: RegionalClanBook, index: ClanIndex, key: string, culture: number, region: number,
        time: number, localKey: string, names: string[]): string | undefined {
        const links = index.contacts.get(region);
        if (!links?.length) return;
        let best = 0, neighbor = 0;
        for (const edge of links) {
            const weight = contactWeight(index, edge, book.spread, culture, time);
            if (!weight) continue;
            // 同一对地区共用稳定随机数。只借邻地的本源姓，避免沿图递归传播。
            const pair = Math.min(region, edge.to) + '/' + Math.max(region, edge.to);
            const score = weight * (0.75 + 0.5 * hash(key + '/pair/' + pair) / 0x100000000);
            if (score > best) { best = score; neighbor = edge.to; }
        }
        if (!neighbor || hash(localKey + '/share') % 100 >= book.spread.reach * Math.min(1.3, best)) return;
        const nextKey = key + '/district/' + neighbor;
        const other = districtFor(book, index, neighbor, time, nextKey);
        const count = book.regional.districtCount;
        for (let i = 0; i < Math.min(count - 1, other.families.length); i++) {
            const surname = pickLocal(other.families, count, nextKey + '/names', i);
            if (!names.includes(surname)) return surname;
        }
        return;
    }
    function originLabel(index: ClanIndex, region: number, time: number): string {
        const h = index.history, province = h.provinces?.[logValue(h.provLog, region, time)];
        if (province && (province.created ?? 0) <= time && (province.abolished == null || time < province.abolished)) {
            const name = at(province.names, time)?.[1];
            if (name && !/未命名|未详|无名/.test(name)) return name;
        }
        const river = h.human?.peoples?.clanGeography?.rivers[region];
        return river ? river + '沿岸' : '第' + region + '地区';
    }
    function localFamily(book: RegionalClanBook, index: ClanIndex, key: string, culture: number, region: number, time: number,
        kind: '地方' | '文明' | '望族', roll: number): ClanOrigin | undefined {
        const { civilizations, regional: regionRules, houses } = book;
        const city = index.towns.get(region)?.find((c) => activeTown(c, time));
        const town = city && at(city.names, time)?.[1];
        const source = town && !/未命名|未详|无名/.test(town) ? town : originLabel(index, region, time);
        const first = city?.names[0];
        const foundingName = first && first[0] <= time ? first[1] : '';
        const sounds = G.PhonoEngine?.providers[book.id];
        const localKey = key + '/district/' + region;
        const district = districtFor(book, index, region, time, localKey);
        const civil = civilizations[hash(key + '/civil') % civilizations.length];
        const local = (n: number) => pickLocal(district.families, regionRules.districtCount, localKey + '/names', n);
        let surname: string, since = 0;
        if (kind === '文明') surname = pickLocal(civil, regionRules.cultureCount, key + '/names', roll);
        else if (kind === '地方') {
            const count = Math.min(regionRules.districtCount, district.families.length);
            surname = local(roll);
            // 保留本地主要家族，只让最后一个位置接受邻区或通商城市影响。
            if (count > 1 && roll % count === count - 1 && index.contacts.has(region)) {
                const names = Array.from({ length: count - 1 }, (_, i) => local(i));
                surname = sharedFamily(book, index, key, culture, region, time, localKey, names) ?? surname;
            }
        } else {
            const candidates: { surname: string; since: number; weight: number }[] = [];
            if (city && town && time >= city.founded + houses.settlementYears) {
                const derived = (!sounds || placeEvidence(sounds, foundingName).root) && family(book.id, foundingName);
                const main = derived && G.Anthroponymy?.acceptsFamily(book.id, derived) ? derived : local(0);
                candidates.push({ surname: main, since: city.founded, weight: houses.townWeight });
                candidates.push({ surname: local(1), since: city.founded, weight: 1 });
            }
            for (const seat of index.seats.get(region) ?? []) {
                const startMonth = Math.round(seat.start * 12), endMonth = Math.round(seat.end * 12);
                const month = Math.floor(time * 12 + 1e-8);
                if (seat.culture !== culture || Math.min(month, endMonth) - startMonth < houses.seatYears * 12) continue;
                if (sounds && (!sounds.naturalSurname(seat.surname) ||
                    !G.Anthroponymy?.acceptsFamily(book.id, seat.surname))) continue;
                const weight = houses.seatWeight * (1 - Math.max(0, month - endMonth) / (12 * houses.legacyYears));
                if (weight > 0) candidates.push({ surname: seat.surname, since: seat.start, weight });
            }
            let remaining = (roll / 0x100000000) * candidates.reduce((sum, c) => sum + c.weight, 0);
            const selected = candidates.find((c) => (remaining -= c.weight) < 0);
            if (!selected) return;
            ({ surname, since } = selected);
        }
        return { kind, surname, region, source, since, route: [] };
    }

    function migrantFamily(book: RegionalClanBook, index: ClanIndex, key: string, req: ClanRequest, archived: boolean): ClanOrigin | undefined {
        const { migration } = book;
        const route: ClanOrigin['route'] = [];
        let region = req.region, time = req.time;
        const visited = new Set([region]);
        // 沿同一文明的来路回查。每次只使用迁出当年以前的记录，二次迁徙可携带原支。
        while (route.length < migration.maxHops) {
            const arrivals = (archived ? index.arrivals : index.legacy).get(region);
            if (!arrivals) break;
            let total = 0;
            const eligible: { move: ClanMigration; weight: number }[] = [];
            for (const move of arrivals) {
                const age = time - move.year;
                if (age >= migration.memoryYears) break;
                if (age < 0 || (route.length && !age) || move.culture !== req.culture || visited.has(move.from) ||
                    move.population < migration.minimumPeople) continue;
                // 同源多波移民更容易形成聚居。各波仍按迁出年的原乡与历史记录单独追溯。
                const density = Math.min(1, move.population / migration.fullSharePeople);
                const weight = Math.min(1, density * book.spread.arrival) * (1 - age / migration.memoryYears);
                total += weight;
                eligible.push({ move, weight });
            }
            if (!eligible.length) break;
            if (eligible.length > 1) {
                const origins = new Map<number, number>();
                for (const { move } of eligible) origins.set(move.from, (origins.get(move.from) ?? 0) + 1);
                for (const entry of eligible) if ((origins.get(entry.move.from) ?? 0) > 1) {
                    total += entry.weight * (book.spread.repeat - 1);
                    entry.weight *= book.spread.repeat;
                }
            }
            const seed = route.length ? key + '/relay/' + region + '/' + time : req.seed;
            const chance = (route.length ? migration.relayShare : migration.maxShare) / 100;
            if (hash(seed + '/arrive') / 0x100000000 >= chance * Math.min(1, total)) break;
            let draw = (hash(seed + '/wave') / 0x100000000) * total;
            const wave = eligible.find((entry) => (draw -= entry.weight) < 0)?.move;
            if (!wave) break;
            const { year, from, to, population } = wave;
            if (route.length) {
                const town = index.towns.get(to)?.find((c) => activeTown(c, year));
                const name = town && at(town.names, year)?.[1];
                const via = name && !/未命名|未详|无名/.test(name) ? name : originLabel(index, to, year);
                route.unshift({ year, from, to, population, via });
            } else route.unshift({ year, from, to, population });
            region = from;
            visited.add(region);
            time = year;
        }
        if (!route.length) return;
        const roll = hash(key + '/origin/' + region + '/' + time);
        const family = localFamily(book, index, key, req.culture, region, time, '望族', roll) ??
            localFamily(book, index, key, req.culture, region, time, '地方', roll);
        return family && { ...family, kind: '迁入', route };
    }

    function clan(lib: CultureLibraryInput | null, histV: number, h: ClanHistory, req: ClanRequest): ClanChoice | undefined {
        if (!eligible(lib, histV) || req.culture === -1 || !(req.region > 0) || !Number.isFinite(req.time)) return;
        const book = regionalBook(lib, histV);
        if (!book) return;
        const { regional: regionRules, houses } = book;
        const index = clanIndex(h);
        const key = req.world + '/' + (book === hanBook ? 'han' : lib.id) + '/' + req.culture;
        const roll = hash(req.seed + '/local') % 100;
        const pick = (kind: '地方' | '文明' | '望族') =>
            localFamily(book, index, key, req.culture, req.region, req.time, kind, hash(req.seed + '/family-name'));
        const archive = h.human?.peoples;
        let origin = migrantFamily(book, index, key, req, !!(book === hanBook ? archive?.hanSettlements : archive?.phonoSettlements));
        if (!origin) {
            if (roll < regionRules.districtShare) origin = pick('地方');
            else if (roll < regionRules.districtShare + regionRules.cultureShare) origin = pick('文明');
            else if (roll < regionRules.districtShare + regionRules.cultureShare + (houses.share[req.background] ?? houses.share['default']))
                origin = pick('望族');
        }
        if (!origin) return;
        const branch = origin.kind === '望族' || origin.kind === '迁入';
        return {
            origin,
            lineage: branch ? key + '/clan/' + origin.region + '/' + origin.surname + '/' + origin.since : req.seed,
            generation: branch && book === hanBook ? Math.floor((req.time - origin.since) / HAN_CLAN_RULES.generationYears) : 0
        };
    }
    G.HistoricalNames = {
        link, domain, geography, hanLedger, phonoLedger, clan,
        hanClan: (lib, histV, h, req) => lib?.id === hanBook.id ? clan(lib, histV, h, req) : undefined,
        clanTerms: (id) => profiles.get(id)
    };
})(globalThis);
