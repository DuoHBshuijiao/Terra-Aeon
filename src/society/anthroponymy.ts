// HAN_PERSON_NAMES 由 build-ts 将 han-person-names.json 内联到这一份脚本。
declare const HAN_PERSON_NAMES: {
    surnames: string[];
    houseReadings: string;
    domainReadings: string;
    groups: Record<string, string>;
    prefixes: Record<string, string>;
    verses: string[];
    avoid: string[];
};

declare const HAN_SURNAME_RULES: {
    weights: { common: number; regular: number; local: number; rare: number; compound: number };
    common: string;
    local: string;
    rare: string;
    houseRoots: string;
    modifiers: string;
    modifiedRoots: string;
};
declare const HAN_LINEAGE_STYLES: Record<string, { single: number; double: number; verse: number }>;
declare const HAN_NAME_CONSTRAINTS: {
    backgroundScale: Record<string, number>;
    groups: { id: string; retain: number; words: string[]; sounds: string[] }[];
};

declare const STEPPE_PERSON_NAMES: {
    groups: Record<string, string[]>;
    givenSuffixes: { neutral: string[]; male: string[]; female: string[] };
    clanRoots: string[];
    clanSuffixes: string[];
    fatherSuffix: string;
};

declare const PHONO_PERSON_NAMES: {
    id: string;
    givenRoots: string[];
    givenEndings: { neutral: string[]; male: string[]; female: string[] };
    clanRoots: string[];
    clanEndings: string[];
    father?: { neutral: string; male: string; female: string; position: 'before' | 'after' };
    branches?: string[];
    echoRoots?: string[];
    codas?: Record<string, string>;
    feminineClans?: Record<string, string>;
    derivedFeminine?: Record<string, string>;
}[];

interface PersonPhonology {
    readonly familyStyle: PhonoFamilyStyle;
    naturalSurname(name: string): boolean;
    readonly cities: readonly string[];
    placeStem(place: string): { text: string; raw: string } | undefined;
    rawFor(text: string): string | undefined;
    isPlace(text: string): boolean;
    junction(left: string, right: string, a?: string, b?: string): number;
    linkWord(base: string, ending: string, before: boolean, family: boolean, original?: string): string | undefined;
    isValidRaw(raw: string): boolean;
    compose(root: string, ending: string, era: 'archaic' | 'modern', max: number): { raw: string; text: string };
    harmonizeSuffix(root: string, ending: string): string;
    transliterate(raw: string, maxLen?: number, personCodas?: Record<string, string>): string;
    allowed(text: string): boolean;
}

interface PersonNameRequest {
    branchName?: string | undefined;
    fatherGiven?: string | undefined;
    histV: number;
    seed: string;
    surname?: string;
    sex?: string;
    background?: string;
    lineage?: string;
    generation?: number;
    anchor?: string;
    ancestors?: readonly string[];
    used?: ReadonlySet<string>;
}

interface GeneratedPersonName {
    surname: string;
    given: string;
    full: string;
    source: string;
}

interface PersonNameEngine {
    surnamePool(lib: CultureLibraryInput | null, histV: number): readonly string[] | undefined;
    personSound(id: string, word: string): string | undefined;
    joinCost(id: string, left: string, right: string): number;
    acceptsFamily(id: string, surname: string): boolean;
    allowsHanJoin(surname: string, tail: string, kind: 'person' | 'town', estateSeed?: string): boolean;
    hanPlaceSurname(base: string, domains: string, endings: readonly string[]): string | undefined;
    isHanCompound(surname: string): boolean;
    accepts(lib: CultureLibraryInput | null, histV: number): boolean;
    tradition(
        lib: CultureLibraryInput | null,
        histV: number
    ): { family: string; numbered: boolean; usesFather: boolean } | undefined;
    usesFather(lib: CultureLibraryInput | null, histV: number): boolean;
    steppe(lib: CultureLibraryInput | null, histV: number): boolean;
    draw(lib: CultureLibraryInput | null, request: PersonNameRequest): GeneratedPersonName | undefined;
    rulers(
        polity: {
            id: number;
            houses: [number, string][];
            rulers: [number, string, string, number, number, string, string][];
        },
        libAt: (year: number) => CultureLibraryInput,
        histV: number,
        seed: number,
        grandsons?: ReadonlySet<number>,
        nephews?: ReadonlySet<number>,
        numberedRows?: ReadonlyMap<number, string>
    ): void;
}

(function (
    G: typeof globalThis & {
        Anthroponymy?: PersonNameEngine;
        HanToponymy?: { reading?(glyph: string): string | undefined };
        CULTURE_LIBRARIES?: CultureLibraryInput[];
        PhonoEngine?: { providers: Record<string, PersonPhonology> };
    }
) {
    'use strict';
    const data = HAN_PERSON_NAMES;
    const readings = new Map<string, string>();
    function decode(row: string): string[] {
        return row.split(/\s+/).map((token) => {
            let word = '';
            for (const [, glyph, sound] of token.matchAll(/(\p{Script=Han})([a-z]+[1-5])/gu)) {
                readings.set(glyph, sound);
                word += glyph;
            }
            return word;
        });
    }
    // 派生姓氏只补读音，不参与随机抽姓。
    decode(data.domainReadings);
    decode(data.houseReadings);
    const surnames = data.surnames.flatMap(decode);
    const verses = data.verses.map(decode);
    const marks = new Set(verses.flat());
    const hanPlaces = new Set(Object.values(G.CULTURE_LIBRARIES?.find((l) => l.id === 'han-classical')?.n ?? {}).flat());
    const rules = HAN_SURNAME_RULES;
    const hanRoots = new Set([...surnames, ...rules.houseRoots]);
    const tiers: Record<keyof typeof rules.weights, string[]> = {
        common: [], regular: [], local: [], rare: [], compound: []
    };
    for (const surname of surnames) {
        const tier = surname.length > 1 ? 'compound' :
            rules.common.includes(surname) ? 'common' :
            rules.local.includes(surname) ? 'local' :
            rules.rare.includes(surname) ? 'rare' : 'regular';
        tiers[tier].push(surname);
    }
    const weightedTiers = (Object.keys(tiers) as (keyof typeof tiers)[])
        .filter((key) => tiers[key].length && rules.weights[key] > 0);
    const totalWeight = weightedTiers.reduce((sum, key) => sum + rules.weights[key], 0);
    function pickSurname(next: () => number): string {
        let roll = next() % totalWeight;
        for (const key of weightedTiers) {
            roll -= rules.weights[key];
            if (roll < 0) return tiers[key][next() % tiers[key].length];
        }
        return surnames[next() % surnames.length];
    }

    function hanPlaceSurname(base: string, domains: string, endings: readonly string[]): string | undefined {
        const known = (s: string): boolean => hanRoots.has(s) || (s.length === 1 && domains.includes(s));
        // 明确的家族地名只认完整姓，不将欧阳拆成欧，也不把未知家族截成单姓。
        const ending = endings.find((end) => base.endsWith(end));
        if (ending) {
            const family = base.slice(0, -ending.length);
            return known(family) ? family : undefined;
        }
        if (base.length === 2 && rules.modifiers.includes(base[0]) && rules.modifiedRoots.includes(base[1]))
            return known(base[1]) ? base[1] : undefined;
        return known(base[0]) ? base[0] : undefined;
    }
    const pools = Object.entries(data.groups).map(([id, row]) => ({
        id,
        ends: decode(row),
        starts: decode(data.prefixes[id])
    }));
    const courtPools = pools.filter((pool) => pool.id !== 'farm');
    const avoid = new Set(data.avoid);
    const preferences = new Map<string, string[]>([
        ['labor', ['farm', 'wish', 'plain']],
        ['craft', ['jade', 'plain', 'virtue']],
        ['trade', ['wish', 'virtue', 'land']],
        ['learned', ['letters', 'virtue', 'jade']],
        ['court', ['virtue', 'letters', 'valor', 'jade']],
        ['女', ['grace', 'jade', 'land']],
        ['男', ['valor', 'plain', 'letters']]
    ]);

    function hash(text: string): number {
        let h = 2166136261;
        for (const ch of text) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
        return (h ^ (h >>> 16)) >>> 0;
    }

    function familyStyle(req: PersonNameRequest, surname: string): 'single' | 'double' | 'verse' {
        if (req.anchor && marks.has(req.anchor)) return 'verse';
        const weights = HAN_LINEAGE_STYLES[req.background ?? ''] ?? HAN_LINEAGE_STYLES['default'];
        const roll = hash((req.lineage ?? req.seed) + '/style/' + surname) %
            (weights.single + weights.double + weights.verse);
        return roll < weights.single ? 'single' : roll < weights.single + weights.double ? 'double' : 'verse';
    }

    const hanWords = new Map<string, number>();
    const hanSounds = new Map<string, number>();
    for (const group of HAN_NAME_CONSTRAINTS.groups) {
        for (const word of group.words) hanWords.set(word, group.retain);
        for (const sound of group.sounds) hanSounds.set(sound, group.retain);
    }
    const soundHeads = new Set([...hanSounds.keys()].map((sound) => sound.split(' ')[0]));
    // 同一候选多次出现只判一次。按名、全名、姓末与名首三种边界检查，避免重试冲淡抑制率。
    function retainCandidate(surname: string, given: string, seed: string, background?: string): boolean {
        const full = surname + given;
        let rate = 100;
        for (const word of [given, full, surname.slice(-1) + given[0]]) {
            if (word.length < 2) continue;
            rate = Math.min(rate, hanWords.get(word) ?? 100);
            // 谐音表只收完整音节。首音不在表中时，无需取全词读音。
            let sound = '';
            for (const ch of word) {
                const syllable = reading(ch);
                if (!syllable || (!sound && !soundHeads.has(syllable))) {
                    sound = '';
                    break;
                }
                sound = sound ? sound + ' ' + syllable : syllable;
            }
            if (sound) rate = Math.min(rate, hanSounds.get(sound) ?? 100);
        }
        if (rate === 100) return true;
        const scale = HAN_NAME_CONSTRAINTS.backgroundScale[background ?? ''] ?? 1;
        return hash(seed + '/retain/' + full) % 10000 < rate * scale * 100;
    }

    // 只缓存本库有读音的单字姓和内置复姓。手填姓可能借用地名库读音，须随查询重算。
    // 缓存大小由内置词表限定，不随政权、支系或世界数增长。
    const verseOrders = verses.map(() => new Map<string, readonly string[]>());
    function verseOrder(surname: string, first: number): readonly string[] {
        const cache = verseOrders[first];
        const prior = cache.get(surname);
        if (prior) return prior;
        const last = surname.slice(-1);
        const order: string[] = [];
        for (let i = 0; i < verses.length; i++) {
            for (const ch of verses[(first + i) % verses.length]) {
                if (!surname.includes(ch) && Number.isFinite(pairCost(last, ch))) order.push(ch);
            }
        }
        if (readings.has(last) && (surname.length === 1 || hanRoots.has(surname))) cache.set(surname, order);
        return order;
    }

    // 同一支系固定谱序。先轮换谱句，再逐字取辈，复姓以末字与名衔接。
    function generationMark(
        lineage: string,
        surname: string,
        generation: number,
        taboo: ReadonlySet<string>,
        anchor?: string
    ): string {
        const shift = hash(lineage + '/' + surname);
        const first = shift % verses.length;
        const order = verseOrder(surname, first);
        const known = anchor ? order.indexOf(anchor) : -1;
        const offset = known >= 0 ? known : (shift >>> 8) % verses[first].length;
        // 配偶或手工姓名可能占用谱字。同胞同方向跳过，父辈反向查找。
        const direction = generation < 0 ? -1 : 1;
        for (let k = 0; k < order.length; k++) {
            const i = generation + offset + k * direction;
            const mark = order[((i % order.length) + order.length) % order.length];
            if (!taboo.has(mark)) return mark;
        }
        return '';
    }

    // 同字的姓氏读法与地名读法可能不同。按用途取音，本库缺字时才借用另一库。
    function reading(glyph: string, town = false): string | undefined {
        if (town) return G.HanToponymy?.reading?.(glyph) ?? readings.get(glyph);
        return readings.get(glyph) ?? G.HanToponymy?.reading?.(glyph);
    }

    function rhyme(sound: string): string {
        return sound.replace(/^(?:[zcs]h|[bpmfdtnlgkhjqxrzcs])/, '');
    }

    function pairCost(a: string, b: string, town = false): number {
        if (a === b) return Infinity;
        const x = reading(a),
            y = reading(b, town);
        if (!x || !y) return 0;
        if (x.slice(0, -1) === y.slice(0, -1)) return Infinity;
        if (x.at(-1) !== y.at(-1)) return 0;
        // 同韵同调、连续上声只降权，不排除自然搭配。
        return (x.endsWith('3') ? 2 : 1) + (rhyme(x) === rhyme(y) ? 2 : 0);
    }

    function cost(surname: string, given: string): number {
        const full = surname + given;
        if (avoid.has(given) || avoid.has(full) || [...given].some((c) => surname.includes(c))) return Infinity;
        let penalty = 0;
        for (let i = surname.length; i < full.length; i++) {
            penalty += pairCost(full[i - 1], full[i]);
        }
        return penalty;
    }

    function allowsHanJoin(surname: string, tail: string, kind: 'person' | 'town', estateSeed?: string): boolean {
        if (!surname || !tail) return false;
        if (kind === 'town') return Number.isFinite(pairCost(surname.slice(-1), tail[0], true));
        return Number.isFinite(cost(surname, tail)) &&
            (estateSeed === undefined || retainCandidate(surname, tail, estateSeed, 'court'));
    }

    function enabled(lib: CultureLibraryInput | null, histV: number): lib is CultureLibraryInput {
        if (!(histV >= 9) || lib?.id !== 'han-classical') return false;
        const x = lib['x'];
        return (
            !x ||
            (typeof x === 'object' &&
                !('people' in x) &&
                (!('family' in x) || x.family === 'sinitic') &&
                (!('regnal' in x) || x.regnal === 'temple'))
        );
    }

    const steppeId = 'phono-steppe';
    const words = STEPPE_PERSON_NAMES;
    const phonology = G.PhonoEngine?.providers[steppeId];
    const builtin = G.CULTURE_LIBRARIES?.find((l) => l.id === steppeId);
    const defaults = builtin?.['x'];
    // 存档和导入可能重排对象键，词表本身的顺序和用户增设的字段才有意义。
    function peopleKey(people: unknown): string {
        if (!people || typeof people !== 'object') return '';
        return JSON.stringify(Object.entries(people).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    }
    const originalPeople =
        defaults && typeof defaults === 'object' && 'people' in defaults ? peopleKey(defaults.people) : '';

    function steppe(lib: CultureLibraryInput | null, histV: number): boolean {
        if (!(histV >= 10) || lib?.id !== steppeId || !phonology) return false;
        const x = lib['x'];
        return (
            !x ||
            (typeof x === 'object' &&
                (!('family' in x) || x.family === 'steppe') &&
                (!('regnal' in x) || x.regnal === 'plain') &&
                (!('people' in x) || peopleKey(x.people) === originalPeople))
        );
    }

    // 同一套音系，独立的人名词根。先排除同名地物，再按译写去重，保留原音供父名词尾和谐。
    const taken = new Set(Object.values(builtin?.n ?? {}).flat());
    const rawNames = new Map<string, string>();
    function forms(roots: string[], endings: string[], era: 'archaic' | 'modern'): string[] {
        const names: string[] = [];
        if (!phonology) return names;
        for (const root of roots)
            for (const ending of endings) {
                if (!phonology.isValidRaw(root) || !phonology.isValidRaw(ending)) continue;
                const { raw, text } = phonology.compose(root, ending, era, 32);
                if (text.length > 5 || !phonology.allowed(text) || taken.has(text)) continue;
                taken.add(text);
                rawNames.set(text, raw);
                names.push(text);
            }
        return names;
    }
    const clans = forms(words.clanRoots, words.clanSuffixes, 'archaic');
    const activeClans = phonology ? clans.filter(phonology.naturalSurname) : [];
    const roots = Object.values(words.groups).flat();
    const neutral = forms(roots, words.givenSuffixes.neutral, 'modern');
    const male = forms(roots, words.givenSuffixes.male, 'modern');
    const female = forms(roots, words.givenSuffixes.female, 'modern');
    const all = [...neutral, ...male, ...female];

    function steppeName(req: PersonNameRequest): GeneratedPersonName | undefined {
        if (!phonology || !all.length) return undefined;
        const poolOfClans = req.histV >= 12 && activeClans.length ? activeClans : clans;
        const surname = req.surname || poolOfClans[hash(req.seed + '/clan') % poolOfClans.length];
        if (!surname) return undefined;
        const father = req.fatherGiven;
        const suffix = phonology.harmonizeSuffix(rawNames.get(father ?? '') ?? '', words.fatherSuffix);
        const middle = father ? father + phonology.transliterate(suffix) : '';
        const preferred = req.sex === '男' ? male : req.sex === '女' ? female : all;
        const pool = hash(req.seed + '/style') % 3 ? preferred : neutral;
        let fallback: GeneratedPersonName | undefined;
        for (const candidates of [pool, all]) {
            const offset = hash(req.seed + '/given') % candidates.length;
            for (let i = 0; i < candidates.length; i++) {
                const given = candidates[(offset + i) % candidates.length];
                if (given === surname || given === father || req.ancestors?.includes(given)) continue;
                const full = [given, middle, surname].filter(Boolean).join('·');
                if (full.length > 24 || req.used?.has(full)) continue;
                const candidate = { surname, given, full, source: steppeId };
                if (req.histV < 12) return candidate;
                // 推定父亲的名字会另接和谐词尾，避开“卢·卢”等折返。
                const marker = phonology.transliterate(
                    phonology.harmonizeSuffix(rawNames.get(given) ?? '', words.fatherSuffix)
                );
                const conflict =
                    req.sex === '男' && (joinCost(steppeId, given, marker) || joinCost(steppeId, marker, surname));
                if (
                    !conflict &&
                    !joinCost(steppeId, given, middle || surname) &&
                    !echoesSurname(phonology, given, surname)
                )
                    return candidate;
                fallback ??= candidate;
            }
        }
        return fallback;
    }

    type PhonoBook = (typeof PHONO_PERSON_NAMES)[number];
    const numberedFamilies = new Set(['romance', 'germanic', 'slavic', 'celtic']);

    // 保存词根的音形。可选的“原音=译写”只用于人名，地名的转写表保持独立。
    function compileBook(book: PhonoBook, sounds: PersonPhonology, lib: CultureLibraryInput) {
        const taken = new Set(Object.values(lib.n ?? {}).flat());
        const x = lib['x'];
        if (!x || typeof x !== 'object' || !('family' in x) || typeof x.family !== 'string' || !('people' in x)) return;
        const family = x.family;
        const people = peopleKey(x.people);
        const numbered = numberedFamilies.has(family);
        const codas = book.codas ?? {};
        const feminineClans = new Map<string, string>();
        const originals = new Map<string, string>();
        function add(result: string[] | null, raw: string, writing?: string): string | undefined {
            if (!sounds.isValidRaw(raw)) return;
            const text = writing ?? sounds.transliterate(raw, 32, codas);
            if (!sounds.allowed(text) || text.length > 6 || taken.has(text)) return;
            taken.add(text);
            originals.set(text, raw);
            result?.push(text);
            return text;
        }
        function combine(stems: string[], ends: string[], given: boolean): string[] {
            const result: string[] = [];
            for (const stem of stems)
                for (const end of ends) {
                    if (given && family === 'arabic') {
                        // 三辅音根套入元音模板，数字只代表辅音位置。
                        add(
                            result,
                            end.replace(/[123]/g, (digit) => stem[Number(digit) - 1])
                        );
                        continue;
                    }
                    const [first, last] = given && family === 'savanna' ? [end, stem] : [stem, end];
                    const [a, left] = first.split('=');
                    const [b, right] = last.split('=');
                    if (a === b || (left && left === right)) continue;
                    const raw = a + b;
                    const text = add(result, raw, left && right ? left + right : undefined);
                    const variant = !given && book.feminineClans?.[b];
                    if (text && variant) {
                        const feminine = add(null, a + variant);
                        if (feminine) feminineClans.set(text, feminine);
                    }
                }
            return result;
        }
        const houses = combine(book.clanRoots, book.clanEndings, false);
        const branches: string[] = [];
        for (const raw of book.branches ?? []) add(branches, raw);
        const shared = combine(book.givenRoots, book.givenEndings.neutral, true);
        for (const raw of book.echoRoots ?? []) add(shared, raw + raw);
        const masculine = combine(book.givenRoots, book.givenEndings.male, true);
        const feminine = combine(book.givenRoots, book.givenEndings.female, true);
        const pool = [...shared, ...masculine, ...feminine];
        if (!houses.length || !pool.length) return;
        const father = book.father;
        const natural = houses.filter(
            (name) =>
                sounds.naturalSurname(name) &&
                (father?.position !== 'after' ||
                    [father.male, father.female, father.neutral].every((mark) => !sounds.junction(mark, name)))
        );
        const activeHouses = natural.length ? natural : houses;
        const variants = Object.entries(book.derivedFeminine ?? {}).sort(([a], [b]) => b.length - a.length);
        function pickName(req: PersonNameRequest): GeneratedPersonName | undefined {
            const poolOfHouses = req.histV >= 12 ? activeHouses : houses;
            const surname = req.surname || poolOfHouses[hash(req.seed + '/house') % poolOfHouses.length];
            const sex = req.sex === '女' ? 'female' : req.sex === '男' ? 'male' : 'neutral';
            // 姓氏字段保留传承用的基本形，性别变体只在全名中出现。
            const variant = req.histV >= 12 && variants.find(([end]) => surname.endsWith(end));
            const localFeminine = variant ? surname.slice(0, -variant[0].length) + variant[1] : surname;
            const displayHouse = sex === 'female' ? (feminineClans.get(surname) ?? localFeminine) : surname;
            const preferred = sex === 'female' ? feminine : sex === 'male' ? masculine : pool;
            const initial = hash(req.seed + '/style') % 3 ? preferred : shared;
            const offset = hash(req.seed + '/personal');
            const middle =
                father && req.fatherGiven
                    ? father.position === 'before'
                        ? father[sex] + req.fatherGiven
                        : req.fatherGiven + father[sex]
                    : '';
            // 帝国同支共用支系名。个人名、氏族与支系各自抽取，父名绝不再传给下一代。
            let branch = req.branchName ?? '';
            if (!branch && branches.length) {
                const start = hash((req.lineage ?? req.seed) + '/' + surname) % branches.length;
                branch = branches[start];
                if (req.histV >= 12) {
                    for (let i = 0; i < branches.length; i++) {
                        const option = branches[(start + i) % branches.length];
                        if (option !== surname && !joinCost(book.id, surname, option)) {
                            branch = option;
                            break;
                        }
                    }
                }
            }
            // 固定父名和传承姓不重写，优先替换仍可选择的个人名。
            let fallback: GeneratedPersonName | undefined;
            for (const candidates of [initial, pool])
                for (let i = 0; i < candidates.length; i++) {
                    const given = candidates[(offset + i) % candidates.length];
                    if (
                        given === surname ||
                        given === branch ||
                        (family === 'japanese' && surname.endsWith(given[0])) ||
                        given === req.fatherGiven ||
                        req.ancestors?.includes(given)
                    )
                        continue;
                    const full =
                        family === 'japanese'
                            ? surname + given
                            : [given, middle, displayHouse, branch].filter(Boolean).join('·');
                    if (full.length > 24 || req.used?.has(full)) continue;
                    const candidate = { given, surname, full, source: book.id };
                    if (req.histV < 12) return candidate;
                    const penalty =
                        family === 'japanese'
                            ? joinCost(book.id, surname, given)
                            : joinCost(book.id, given, middle || displayHouse);
                    if (!penalty && !echoesSurname(sounds, given, displayHouse)) return candidate;
                    fallback ??= candidate;
                }
            return fallback;
        }
        const readings = new Map<string, string>();
        if (family === 'japanese') {
            for (const item of book.clanEndings) {
                const [raw, text] = item.split('=');
                if (text) readings.set(text, raw);
            }
        }
        return { family, numbered, people, usesFather: !!father, pickName, originals, readings, father, activeHouses };
    }
    const books = new Map<string, NonNullable<ReturnType<typeof compileBook>>>();
    for (const book of PHONO_PERSON_NAMES) {
        const sounds = G.PhonoEngine?.providers[book.id];
        const lib = G.CULTURE_LIBRARIES?.find((l) => l.id === book.id);
        if (!sounds || !lib) continue;
        const compiled = compileBook(book, sounds, lib);
        if (compiled) books.set(book.id, compiled);
    }

    function tradition(lib: CultureLibraryInput | null, histV: number) {
        if (!lib || !(histV >= 11)) return;
        const book = books.get(lib.id);
        if (!book) return;
        const x = lib['x'];
        if (
            x &&
            (typeof x !== 'object' ||
                ('family' in x && x.family !== book.family) ||
                ('regnal' in x && x.regnal !== (book.numbered ? 'number' : 'plain')) ||
                ('people' in x && peopleKey(x.people) !== book.people))
        )
            return;
        return book;
    }

    function surnamePool(lib: CultureLibraryInput | null, histV: number): readonly string[] | undefined {
        if (!(histV >= 12)) return;
        return steppe(lib, histV) ? activeClans : tradition(lib, histV)?.activeHouses;
    }

    function personSound(id: string, word: string): string | undefined {
        return id === steppeId ? rawNames.get(word) : books.get(id)?.originals.get(word);
    }

    function acceptsFamily(id: string, surname: string): boolean {
        const father = books.get(id)?.father;
        // 固定后置父名与姓首冲突时，不为这个家庭强行套用地名姓。
        return (
            father?.position !== 'after' ||
            [father.male, father.female, father.neutral].every((marker) => !joinCost(id, marker, surname))
        );
    }

    // 同根连用仅作降权。保留文化惯用的共同词尾，以及词库有意设计的重叠个人名。
    function echoesSurname(sounds: PersonPhonology, given: string, surname: string): boolean {
        if (given.length < 2 || surname.length < 2) return false;
        if (given.includes(surname) || surname.includes(given) || given.slice(0, 2) === surname.slice(0, 2))
            return true;
        const end = given.slice(-2);
        return surname.endsWith(end) && !sounds.familyStyle.sharedEndings?.includes(end);
    }

    function joinCost(id: string, left: string, right: string): number {
        const sounds = G.PhonoEngine?.providers[id];
        if (!sounds) return 0;
        const a = personSound(id, left) ?? books.get(id)?.readings.get(left.slice(-1)) ?? sounds.rawFor(left);
        const b = personSound(id, right) ?? sounds.rawFor(right);
        return sounds.junction(left, right, a, b);
    }

    function usesFather(lib: CultureLibraryInput | null, histV: number): boolean {
        return steppe(lib, histV) || !!tradition(lib, histV)?.usesFather;
    }

    function draw(lib: CultureLibraryInput | null, req: PersonNameRequest): GeneratedPersonName | undefined {
        if (steppe(lib, req.histV)) return steppeName(req);
        if (!enabled(lib, req.histV)) return tradition(lib, req.histV)?.pickName(req);
        let state = hash(req.seed);
        function next(): number {
            state = (state + 0x9e3779b9) >>> 0;
            let h = Math.imul(state ^ (state >>> 16), 0x21f0aaad);
            h = Math.imul(h ^ (h >>> 15), 0x735a2d97);
            return (h ^ (h >>> 15)) >>> 0;
        }
        const pick = <T>(arr: readonly T[]): T => arr[next() % arr.length];
        const modern = req.histV >= 12;
        const surname = req.surname || (modern ? pickSurname(next) : pick(surnames));
        const taboo = new Set((req.ancestors ?? []).join(''));
        const traditionStyle = modern ? familyStyle(req, surname) : undefined;
        const lineage = modern ? (req.lineage ?? req.seed) : req.lineage;
        const prefix = lineage && (!modern || traditionStyle === 'verse')
            ? generationMark(lineage, surname, req.generation ?? 0, taboo, req.anchor) : '';
        const double = modern ? traditionStyle !== 'single' : !!prefix || next() % 10 < 6;
        const category = next() % 10;
        const favored = preferences.get(category < 4 ? (req.background ?? '') : category < 7 ? (req.sex ?? '') : '');
        // 部分家庭让同辈兼用一类字（例如玉部），不把这种偏好强加给所有支系。
        const style = hash(lineage + '/' + (req.generation ?? 0));
        const base = req.background === 'court' ? courtPools : pools;
        const shared = prefix && style % 4 === 0 ? base[(style >>> 8) % base.length] : undefined;
        const choices = shared ? [shared] : favored ? base.filter((pool) => favored.includes(pool.id)) : base;
        let best = '',
            score = Infinity;
        function consider(given: string): void {
            if (req.used?.has(surname + given) || [...given].some((ch) => taboo.has(ch))) return;
            const penalty = cost(surname, given) + (modern && hanPlaces.has(surname + given) ? 8 : 0);
            if (penalty < score && (!modern || retainCandidate(surname, given, req.seed, req.background))) {
                best = given;
                score = penalty;
            }
        }
        for (let i = 0; i < 16 && score > 0; i++) {
            const pool = pick(i < 8 ? choices : base);
            consider((prefix || (double ? pick(pool.starts) : '')) + pick(pool.ends));
        }
        // 重试时仍沿用家系的名长与辈字，单名只作为双字名耗尽时的兜底。
        if (!best && modern && double && !prefix)
            for (const pool of base) {
                for (const start of pool.starts) for (const end of pool.ends) consider(start + end);
                if (best) break;
            }
        if (!best)
            for (const start of new Set([prefix, ''])) {
                for (const pool of base) for (const end of pool.ends) consider(start + end);
                if (best) break;
            }
        if (!best) return undefined;
        return { surname, given: best, full: surname + best, source: lib.id };
    }

    // 在生平与继承关系推断完成后写回，既有庙号、末帝前缀与在位年代保持不变。
    const rulers: PersonNameEngine['rulers'] = (q, libAt, histV, seed, grandsons, nephews, numberedRows) => {
        if (!(histV >= 9)) return;
        let house = -1,
            generation = 0;
        let previous: { given: string; fatherGiven?: string | undefined; branch: number; civ: number } | undefined;
        const ancestors: string[] = [];
        const used = new Set<string>();
        for (const [i, row] of q.rulers.entries()) {
            const [year, display, , branch, civ, , relation] = row;
            if (branch !== house) {
                house = branch;
                generation = 0;
                ancestors.length = 0;
            } else if (relation === 'grandson' || grandsons?.has(i)) generation += 2;
            else if (['son', 'son2', 'regency', 'nephew', 'abdicated'].includes(relation)) generation++;
            const prior = previous;
            previous = undefined;
            if (civ === -1) continue;
            const lib = libAt(year);
            const isSteppe = steppe(lib, histV);
            const numbered = numberedRows?.has(i);
            const book = tradition(lib, histV);
            if (!isSteppe && !book && !enabled(lib, histV)) continue;
            let fatherGiven: string | undefined;
            if (
                (isSteppe || book?.usesFather) &&
                prior &&
                prior.branch === branch &&
                prior.civ === civ &&
                !grandsons?.has(i) &&
                !nephews?.has(i)
            ) {
                if (['son', 'son2', 'regency', 'abdicated'].includes(relation)) fatherGiven = prior.given;
                else if (relation === 'brother') fatherGiven = prior.fatherGiven;
            }
            // 再次使用同一个王名时由政权模块标注序号，不执行普通亲属的重名回避。
            const successor = q.rulers[i + 1];
            const maleKin =
                ['son', 'son2', 'brother', 'grandson', 'nephew', 'regency', 'abdicated'].includes(relation) ||
                (successor?.[3] === branch && ['son', 'son2', 'brother', 'abdicated'].includes(successor[6]));
            if (numbered && book) {
                const name = book.pickName({
                    histV,
                    seed: seed + '/ruler/' + q.id + '/' + i,
                    sex: maleKin ? '男' : ''
                });
                if (name) row[5] = name.given;
                continue;
            }
            const hereditary = !['elect', 'rebel', 'rebel2'].includes(relation);
            const surname = q.houses[branch]?.[1];
            const request: PersonNameRequest = {
                histV,
                seed: seed + '/ruler/' + q.id + '/' + i,
                background: 'court',
                ...(book && maleKin ? { sex: '男' } : {}),
                fatherGiven,
                used,
                ...(hereditary && surname && surname !== '未详'
                    ? {
                          surname,
                          lineage: seed + '/house/' + q.id + '/' + branch,
                          generation,
                          ancestors
                      }
                    : {})
            };
            const name = isSteppe ? steppeName(request) : book ? book.pickName(request) : draw(lib, request);
            if (!name) continue;
            row[1] = display.slice(0, display.lastIndexOf(' ') + 1) + name.full;
            row[5] = name.given;
            used.add(name.full);
            if (isSteppe || book?.usesFather) previous = { given: name.given, fatherGiven, branch, civ };
            if (hereditary) ancestors.push(isSteppe || book ? name.given : name.given.slice(-1));
        }
    };
    function accepts(lib: CultureLibraryInput | null, histV: number): boolean {
        return enabled(lib, histV) || steppe(lib, histV) || !!tradition(lib, histV);
    }
    G.Anthroponymy = {
        draw,
        rulers,
        steppe,
        tradition,
        usesFather,
        accepts,
        allowsHanJoin,
        hanPlaceSurname,
        isHanCompound: (surname) => surname.length === 2 && hanRoots.has(surname),
        personSound,
        joinCost,
        acceptsFamily,
        surnamePool
    };
})(globalThis);
