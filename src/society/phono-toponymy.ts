type PhonoCat = 'water' | 'hill' | 'coast' | 'wood' | 'stone' | 'plain' | 'clan';
interface PhonoRoot {
    readonly raw: string;
    readonly cat: PhonoCat;
}
interface PhonoSociety {
    readonly model: string;
    readonly family: string;
    readonly given: readonly string[];
    readonly houses: readonly string[];
}
interface PhonoFamilyStyle {
    readonly homeShare: number;
    readonly preferredLength: number;
    readonly branches: readonly string[];
    readonly inheritedEndings?: string;
    readonly sharedEndings?: readonly string[];
    readonly avoid?: readonly string[];
}
interface PhonoProfile {
    readonly society?: PhonoSociety;
    readonly id: string;
    readonly label: string;
    readonly category: 'maritime' | 'pastoral' | 'agrarian' | 'highland' | 'tribal' | 'new-world';
    readonly consonants: string;
    readonly voicing: Record<string, string>;
    readonly links: { sounds: Record<string, string | null>; near: readonly string[]; family: PhonoFamilyStyle };
    readonly codas: readonly string[];
    readonly roots: readonly PhonoRoot[];
    readonly suffixes: Record<string, readonly string[]>;
    readonly hybridSuffixes: readonly string[];
    readonly cvMap: Record<string, string>;
    readonly cvnMap?: Record<string, string>;
    readonly vowelMap?: Record<string, string>;
    readonly codaMap: Record<string, string>;
    readonly deny: readonly string[];
    readonly prefixes?: readonly string[];
    readonly vowelHarmony?: boolean;
    readonly salt?: number;
    readonly maxLen?: number;
}

declare const PHONO_PROFILES: readonly PhonoProfile[];

(function (
    G: typeof globalThis & {
        CULTURE_LIBRARIES?: CultureLibraryInput[];
        Toponymy?: ToponymyRegistry;
        PhonoToponymy?: object;
        PhonoEngine?: object;
    }
) {
    'use strict';

    interface PhonoForm {
        readonly raw: string;
        readonly root: string;
        readonly era: 'archaic' | 'modern';
        readonly suffix: string;
        readonly text: string;
    }
    interface PhonoGeoSite {
        cell: number;
        name: string;
        type?: string;
        fx?: number;
        fy?: number;
        editX?: number;
        creation?: number;
    }
    interface PhonoGeoContext {
        seed?: number;
        sites: PhonoGeoSite[];
        cities?: { name: string }[];
        coast?: ArrayLike<number>;
        shore?: ArrayLike<number>;
        slope?: ArrayLike<number>;
        elevation?: ArrayLike<number>;
        biome?: ArrayLike<number>;
        used: Set<string>;
        library: (cell: number) => string;
        owns?: (name: string, kind: string) => boolean;
    }
    const baseVowelMap: Record<string, string> = { a: '阿', e: '埃', i: '伊', o: '奥', u: '乌' };
    const isVowel = (ch: string): boolean => ch === 'a' || ch === 'e' || ch === 'i' || ch === 'o' || ch === 'u';
    const isBackVowel = (ch: string): boolean => ch === 'a' || ch === 'o' || ch === 'u';

    function mix(n: number): number {
        n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
        n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
        return (n ^ (n >>> 16)) >>> 0;
    }

    function createPhonographicProvider(profile: PhonoProfile) {
        const { id, label, category, roots, suffixes, hybridSuffixes, cvMap, cvnMap, codaMap } = profile;
        const vowelMap = profile.vowelMap ?? baseVowelMap;
        const legalCoda = new Set(profile.codas);
        const voiced = profile.voicing ?? {};
        // 只为内置词表建立稳定索引，推演期间不写入临时姓名或跨世界缓存。
        const spellings = new Map<string, string>();
        const stems = new Map<string, { text: string; raw: string }>();
        const stemSounds = new Map<string, string>();
        const linkSounds = Object.entries(profile.links.sounds);
        const deny = new Set(profile.deny);
        const allowedRegex = new RegExp(`^[${profile.consonants}aeiou]+$`);
        const baseSalt = profile.salt ?? 17;
        const maxNameLen = profile.maxLen ?? 7;

        function isValidRaw(raw: string): boolean {
            if (!raw || !allowedRegex.test(raw)) return false;
            if (/([a-z])\1/.test(raw)) return false;
            const last = raw[raw.length - 1];
            return isVowel(last) || legalCoda.has(last);
        }

        // 有序历时音变：1) 词中元音间清塞音浊化；2) 鼻/边辅音簇简化；3) 多音节词尾 e/o 弱化脱落。
        function evolvePhonology(raw: string, era: 'archaic' | 'modern'): string {
            let s = raw.toLowerCase();
            if (era === 'archaic') return s;
            let voicedStr = '';
            for (let i = 0; i < s.length; i++) {
                const ch = s[i];
                if (
                    i > 0 &&
                    i < s.length - 1 &&
                    isVowel(s[i - 1]) &&
                    isVowel(s[i + 1]) &&
                    voiced[ch] &&
                    profile.consonants.includes(voiced[ch])
                ) {
                    voicedStr += voiced[ch];
                } else {
                    voicedStr += ch;
                }
            }
            s = voicedStr
                .replace(/nr/g, 'r')
                .replace(/mk/g, 'nk')
                .replace(/np/g, 'mp')
                .replace(/([a-z])\1+/g, '$1');
            if (s.length >= 5 && (s.endsWith('e') || s.endsWith('o')) && legalCoda.has(s[s.length - 2])) {
                s = s.slice(0, -1);
            }
            return s;
        }

        function transliterate(raw: string, maxLen = maxNameLen, personCodas?: Record<string, string>): string {
            const s = raw.toLowerCase();
            const chars: string[] = [];
            let i = 0;
            while (i < s.length && chars.length < maxLen) {
                const ch = s[i];
                const next = s[i + 1];
                const after = s[i + 2];
                if (
                    cvnMap &&
                    next &&
                    after === 'n' &&
                    !isVowel(ch) &&
                    isVowel(next) &&
                    (!s[i + 3] || !isVowel(s[i + 3]))
                ) {
                    const nasal = cvnMap[ch + next + after];
                    if (nasal) {
                        chars.push(nasal);
                        i += 3;
                        continue;
                    }
                }
                if (next && !isVowel(ch) && isVowel(next)) {
                    const mapped = cvMap[ch + next];
                    if (mapped) chars.push(mapped);
                    else return '';
                    i += 2;
                    continue;
                }
                if (isVowel(ch)) {
                    chars.push(vowelMap[ch]);
                    i += 1;
                    continue;
                }
                const coda = personCodas?.[ch] ?? codaMap[ch];
                if (coda) chars.push(coda);
                else return ''; // 无法完整转写时换候选，不吞掉辅音。
                i += 1;
            }
            const compact: string[] = [];
            for (const c of chars) {
                if (compact[compact.length - 1] !== c) compact.push(c);
            }
            return compact.slice(0, maxLen).join('');
        }

        function harmonizeSuffix(root: string, suffix: string): string {
            if (!profile.vowelHarmony) return suffix;
            const rootVowels = [...root].filter(isVowel);
            if (!rootVowels.length) return suffix;
            const back = isBackVowel(rootVowels[rootVowels.length - 1]);
            return [...suffix]
                .map((ch) => {
                    if (back) return ch === 'e' ? 'a' : ch === 'i' ? 'u' : ch;
                    return ch === 'a' ? 'e' : ch === 'o' ? 'e' : ch === 'u' ? 'i' : ch;
                })
                .join('');
        }

        function joinRaw(root: string, suffix: string): string {
            let a = root;
            const hSuf = harmonizeSuffix(root, suffix);
            if (
                a.length > 2 &&
                hSuf.length > 0 &&
                (a[a.length - 1] === hSuf[0] || (isVowel(a[a.length - 1]) && isVowel(hSuf[0])))
            ) {
                a = a.slice(0, -1);
            }
            // 复元音末尾脱落后仍可能同音相撞，如 trai + ar。
            if (hSuf && a.endsWith(hSuf[0])) a = a.slice(0, -1);
            return a + hSuf;
        }

        function compose(
            root: string,
            suffix: string,
            era: 'archaic' | 'modern' = 'modern',
            maxLen = maxNameLen
        ): PhonoForm {
            const combined = joinRaw(root, suffix);
            const evolved = evolvePhonology(combined, era);
            const text = isValidRaw(evolved) ? transliterate(evolved, maxLen) : '';
            return { raw: evolved, root, era, suffix, text };
        }

        function soundCost(name: string): number {
            if (!name || name.length < 2 || name.length > maxNameLen) return Infinity;
            if (/(.)\1/.test(name)) return Infinity;
            return 0;
        }

        function allowed(name: string): boolean {
            return !deny.has(name) && Number.isFinite(soundCost(name));
        }

        function naturalSurname(name: string): boolean {
            if (/(.{2,3})\1/u.test(name) || profile.links.family.avoid?.some((part) => name.includes(part)))
                return false;
            for (let i = 1; i < name.length; i++) {
                if (profile.links.near.some((group) => group.includes(name[i - 1]) && group.includes(name[i])))
                    return false;
            }
            return true;
        }

        function rawFor(text: string): string | undefined {
            const known = spellings.get(text);
            if (known) return known;
            // 姓氏可能再用于建城。只从能完整匹配的地名和已登记词缀取音，不猜手工姓名。
            for (const [ending, raw] of linkSounds) {
                if (!raw || !text.endsWith(ending)) continue;
                const core = text.slice(0, -ending.length);
                const stem = spellings.get(core) ?? stemSounds.get(core);
                if (stem && isValidRaw(stem + raw)) return stem + raw;
            }
            return undefined;
        }

        // 分隔符两侧的近音只作候选排序；同一词内拼接则应换词缀。
        function junction(left: string, right: string, a?: string, b?: string): number {
            if (!left || !right) return 0;
            const last = left.slice(-1),
                first = right[0];
            if (last === first || profile.links.near.some((group) => group.includes(last) && group.includes(first)))
                return 2;
            // 只检查跨界新增的重复，不误伤南洋词库中主动构造的叠名。
            const word = left + right;
            for (let size = 2; size * 2 <= word.length; size++) {
                const start = Math.max(0, left.length - 2 * size + 1);
                const end = Math.min(left.length - 1, word.length - 2 * size);
                for (let i = start; i <= end; i++) {
                    if (word.slice(i, i + size) === word.slice(i + size, i + 2 * size)) return 3;
                }
            }
            if (a && b) {
                const tail = a.match(/(?:[^aeiou]?[aeiou])[^aeiou]*$/)?.[0];
                const head = b.match(/^[^aeiou]?[aeiou]/)?.[0];
                if (tail && tail === head) return 1;
            }
            return 0;
        }

        // 词表约定的译名保留原写法；null 表示港、堡等本地通名，没有可拼接的外语原音。
        function linkWord(
            base: string,
            ending: string,
            before: boolean,
            family: boolean,
            original?: string
        ): string | undefined {
            const root = original ?? rawFor(base);
            const sound = profile.links.sounds[ending];
            if (sound === undefined) return;
            let suffix = sound;
            if (suffix && family && root && profile.vowelHarmony) {
                suffix = harmonizeSuffix(root, suffix);
                ending = transliterate(suffix);
            }
            if (!ending || !base || (suffix && !isValidRaw(suffix))) return;
            const left = before ? ending : base,
                right = before ? base : ending;
            const a = before ? suffix : root,
                b = before ? root : suffix;
            if (a && b && !isValidRaw(a + b)) return;
            if (junction(left, right, a ?? undefined, b ?? undefined)) return;
            const name = left + right;
            return allowed(name) ? name : undefined;
        }

        let indexing = true;
        function remember(form: PhonoForm): void {
            if (!indexing || spellings.has(form.text) || transliterate(form.raw, 32) !== form.text) return;
            spellings.set(form.text, form.raw);
            // 从原始词根恢复完整音节，避免从中文译文的中间截断。
            const raw = evolvePhonology(form.root, form.era);
            const text = transliterate(raw, 32);
            if (text.length >= 2 && text[0] === form.text[0] && isValidRaw(raw)) {
                stems.set(form.text, { text, raw });
                if (!stemSounds.has(text)) stemSounds.set(text, raw);
            }
        }

        function buildList(
            cats: readonly PhonoCat[],
            suffixList: readonly string[],
            limit: number,
            era: 'archaic' | 'modern',
            maxLen = maxNameLen,
            salt = baseSalt
        ): string[] {
            const pool = roots.filter((r) => cats.includes(r.cat));
            const seen = new Set<string>();
            const out: string[] = [];
            const total = pool.length * suffixList.length;
            for (let k = 0; k < total && out.length < limit; k++) {
                const h = mix(k * 2654435761 + salt);
                const r = pool[h % pool.length];
                const suf = suffixList[(h >>> 8) % suffixList.length];
                const form = compose(r.raw, suf, era, maxLen);
                if (!allowed(form.text) || seen.has(form.text)) continue;
                seen.add(form.text);
                remember(form);
                out.push(form.text);
            }
            if (out.length < limit) {
                for (const r of pool) {
                    for (const suf of suffixList) {
                        if (out.length >= limit) break;
                        const form = compose(r.raw, suf, era, maxLen);
                        if (!allowed(form.text) || seen.has(form.text)) continue;
                        seen.add(form.text);
                        remember(form);
                        out.push(form.text);
                    }
                }
            }
            return out;
        }

        function variant(): {
            n: Record<string, string[]>;
            c: { roots: string[]; prefixes: string[]; suffixes: string[] };
        } {
            const allCats: PhonoCat[] = ['water', 'hill', 'coast', 'wood', 'stone', 'plain', 'clan'];
            return {
                n: {
                    states: buildList(
                        ['clan', 'hill', 'coast', 'plain'],
                        suffixes['state'],
                        80,
                        'archaic',
                        maxNameLen,
                        baseSalt + 194
                    ),
                    cities: buildList(allCats, suffixes['city'], 260, 'modern', maxNameLen, baseSalt + 84),
                    provinces: buildList(allCats, suffixes['province'], 120, 'modern', maxNameLen, baseSalt + 290),
                    mountains: buildList(
                        ['hill', 'stone'],
                        suffixes['mountain'],
                        60,
                        'archaic',
                        maxNameLen,
                        baseSalt + 486
                    ),
                    rivers: buildList(['water', 'coast'], suffixes['river'], 60, 'archaic', maxNameLen, baseSalt + 384),
                    lakes: buildList(['water', 'plain'], suffixes['lake'], 40, 'archaic', maxNameLen, baseSalt + 590),
                    seas: buildList(['coast', 'water'], suffixes['sea'], 20, 'archaic', maxNameLen, baseSalt + 692),
                    regions: buildList(allCats, suffixes['province'], 60, 'archaic', maxNameLen, baseSalt + 792)
                },
                c: {
                    roots: roots
                        .map((r) => transliterate(evolvePhonology(r.raw, 'modern'), 2))
                        .filter((w) => w.length >= 1),
                    prefixes: [...(profile.prefixes ?? ['新', '古', '北', '南'])],
                    suffixes: suffixes['city'].map((s) => transliterate(s, 2))
                }
            };
        }

        function derive(ctx: unknown): { index: number; name: string; raw: string; root: string; cat: string }[] {
            const c = ctx as PhonoGeoContext;
            if (!c || !Array.isArray(c.sites)) return [];
            const rows: { index: number; name: string; raw: string; root: string; cat: string }[] = [];
            for (let i = 0; i < c.sites.length; i++) {
                const site = c.sites[i];
                if (site.editX != null || site.creation != null) continue;
                if (c.library(site.cell) !== id) continue;
                if (c.owns && !c.owns(site.name, 'cities')) continue;
                const cell = site.cell;
                let cat: PhonoCat = 'plain';
                let sufPool: readonly string[] = suffixes['plain'];
                if (c.coast && c.coast[cell]) {
                    cat = 'coast';
                    sufPool = suffixes['coast'];
                } else if (c.shore && c.shore[cell]) {
                    cat = 'water';
                    sufPool = suffixes['water'];
                } else if (c.slope && c.elevation && c.slope[cell] > 0.065 && c.elevation[cell] > 200) {
                    cat = 'hill';
                    sufPool = suffixes['hill'];
                } else if (c.biome && [2, 4, 5, 10, 11, 13].includes(c.biome[cell])) {
                    cat = 'wood';
                    sufPool = suffixes['wood'];
                }
                const pool = roots.filter((r) => r.cat === cat);
                const h = mix((c.seed ?? 137) ^ Math.imul(cell + 1, 2654435761) ^ Math.imul(i + 1, 7919));
                let picked: PhonoForm | undefined;
                for (let t = 0; t < pool.length * sufPool.length; t++) {
                    const r = pool[(h + t) % pool.length];
                    const suf = sufPool[(Math.floor(h / 7) + t) % sufPool.length];
                    const form = compose(r.raw, suf, 'modern', maxNameLen);
                    if (allowed(form.text) && !c.used.has(form.text)) {
                        picked = form;
                        break;
                    }
                }
                if (!picked) continue;
                c.used.delete(site.name);
                site.name = picked.text;
                if (c.cities?.[i]) c.cities[i].name = picked.text;
                c.used.add(picked.text);
                rows.push({ index: i, name: picked.text, raw: picked.raw, root: picked.root, cat });
            }
            return rows;
        }

        function sample(count = 24): PhonoForm[] {
            const list: PhonoForm[] = [];
            const seen = new Set<string>();
            const allSufs = suffixes['city'];
            for (let i = 0; i < roots.length * allSufs.length && list.length < count; i++) {
                const h = mix(i * 40503 + baseSalt + 80);
                const r = roots[h % roots.length];
                const suf = allSufs[(h >>> 7) % allSufs.length];
                const form = compose(r.raw, suf, 'modern', maxNameLen);
                if (!allowed(form.text) || seen.has(form.text)) continue;
                seen.add(form.text);
                list.push(form);
            }
            return list;
        }

        function projectToPhono(raw: string): string {
            const sub: Record<string, string> = {
                c: 'k',
                f: 'p',
                h: 'k',
                j: 'd',
                q: 'k',
                w: 'v',
                x: 's',
                y: 'i',
                z: 's'
            };
            const s = raw
                .toLowerCase()
                .replace(/zh|ch|sh/g, (m) => (m === 'zh' ? 'd' : m === 'ch' ? 't' : 's'))
                .replace(/ng/g, 'n');
            let out = '';
            for (const ch of s) {
                const mapped = sub[ch] ?? ch;
                if (allowedRegex.test(mapped) && out[out.length - 1] !== mapped) out += mapped;
            }
            return out;
        }

        function adapt(source: ToponymyContactSource, roll: number): ToponymyContactResult | undefined {
            const bucket = Math.abs(roll) % 10;
            if (bucket < 2) {
                return {
                    name: source.name,
                    strategy: 'retain',
                    ...(source.raw !== undefined ? { raw: source.raw } : {}),
                    source: source.name
                };
            }
            if (bucket < 6) {
                const stripped = source.name.replace(/[邑城镇亭里聚墟郭舍门社]$/, '') || source.name;
                const suf = hybridSuffixes[Math.abs(roll >>> 3) % hybridSuffixes.length];
                const sufText = /^[a-z]+$/.test(suf) ? transliterate(suf, 2) : suf;
                const core = stripped.slice(0, Math.max(1, 4 - sufText.length));
                const name = core + sufText;
                if (sufText && name.length >= 2 && name.length <= 4 && allowed(name)) {
                    const raw = source.raw ? joinRaw(projectToPhono(source.raw), suf) : '';
                    return {
                        name,
                        strategy: 'hybrid',
                        ...(isValidRaw(raw) ? { raw } : {}),
                        source: source.name
                    };
                }
            }
            if (source.raw) {
                const projected = projectToPhono(source.raw);
                if (projected.length >= 2) {
                    const evolved = evolvePhonology(projected, 'modern');
                    const text = transliterate(evolved, 4);
                    if (isValidRaw(evolved) && allowed(text)) {
                        return { name: text, strategy: 'transliterate', raw: evolved, source: source.name };
                    }
                }
            }
            return undefined;
        }

        const data = variant();
        const places = new Set(Object.values(data.n).flat());
        // 地形派生城市可能不在成品表中。预先登记这些组合，避免查音依赖世界生成顺序。
        for (const root of roots) {
            for (const end of suffixes[root.cat] ?? []) {
                const form = compose(root.raw, end);
                if (allowed(form.text)) remember(form);
            }
        }
        // 成品国名用尽后继续用同一套古音和国名词尾。自定义或旧版本的词表仍走存档里的组合规则。
        const stateRoots = roots.filter((r) => ['clan', 'hill', 'coast', 'plain'].includes(r.cat));
        function compoundStates(lib: NameLib, used: Set<string>, random: NameRng, count: number): string[] {
            const same = (a: string[] | undefined, b: string[]): boolean =>
                !!a && a.length === b.length && a.every((v, i) => v === b[i]);
            if (
                !same(lib.n['states'], data.n['states']) ||
                !same(lib.c?.roots, data.c.roots) ||
                !same(lib.c?.prefixes, data.c.prefixes) ||
                !same(lib.c?.suffixes, data.c.suffixes)
            )
                return [];
            const seed = Math.floor(random() * 0x100000000);
            const endings = suffixes['state'],
                candidates = new Set<string>();
            for (let t = 0; t < 128 && candidates.size < count; t++) {
                const h = mix(seed + Math.imul(t, 2654435761) + baseSalt);
                const a = roots[h % roots.length].raw,
                    b = stateRoots[(h >>> 8) % stateRoots.length].raw;
                if (a === b) continue;
                const stem = joinRaw(a, b);
                const ending = h & 0x10000 ? endings[(h >>> 17) % endings.length] : '';
                // 超长时换候选，避免截去区分两个国名的词尾。
                const name = compose(stem, ending, 'archaic', maxNameLen + 1).text;
                if (allowed(name) && !used.has(name)) candidates.add(name);
            }
            return [...candidates];
        }
        const libs = G.CULTURE_LIBRARIES;
        if (libs && !libs.some((l) => l.id === id)) {
            const model = libs.find((l) => l.cat === category) ?? libs[0];
            if (model) {
                const lib: CultureLibraryInput = { ...model, id, label, cat: category, n: data.n, c: data.c };
                const society = profile.society;
                if (society) {
                    // 生计决定词条，制度模板独立选取。同是农耕，也可以有不同的官职和国号。
                    const template = libs.find((l) => l.id === society.model) ?? model;
                    lib.t = { ...template.t };
                    lib['style'] = template['style'];
                    // 姓保留氏族旧音，名用当代读音。独立词尾和固定排序不消耗推演的随机数。
                    const used = new Set(Object.values(data.n).flat());
                    const people = (endings: readonly string[], house: boolean): string[] => {
                        const pool = buildList(
                            house ? ['clan'] : ['clan', 'wood', 'stone', 'hill', 'water', 'plain', 'coast'],
                            endings,
                            roots.length * endings.length,
                            house ? 'archaic' : 'modern',
                            Math.min(maxNameLen, 5),
                            baseSalt + (house ? 1103 : 1201)
                        );
                        const names = pool.filter((name) => !used.has(name)).slice(0, house ? 24 : 64);
                        for (const name of names) used.add(name);
                        return names;
                    };
                    lib['x'] = {
                        family: society.family,
                        people: { surnames: people(society.houses, true), given: people(society.given, false) }
                    };
                }
                libs.push(lib);
            }
        }

        indexing = false;
        const api = {
            id,
            rawFor,
            naturalSurname,
            familyStyle: profile.links.family,
            cities: data.n['cities'],
            placeStem: (place: string) => stems.get(place),
            isPlace: (text: string) => places.has(text),
            junction,
            linkWord,
            mode: 'phonographic' as const,
            roots,
            suffixes,
            isValidRaw,
            evolvePhonology,
            harmonizeSuffix,
            transliterate,
            compose,
            allowed,
            soundCost,
            derive,
            variant,
            sample,
            adapt
        };

        G.Toponymy?.register({
            id,
            mode: 'phonographic',
            compoundStates,
            allowed,
            soundCost,
            adapt,
            derive,
            variant
        });
        return api;
    }

    const providers = Object.fromEntries(
        PHONO_PROFILES.map((profile) => [profile.id, createPhonographicProvider(profile)])
    );
    G.PhonoToponymy = providers['phono-maritime'];
    G.PhonoEngine = { create: createPhonographicProvider, providers };
})(globalThis);
