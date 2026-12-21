// 表音地名通用引擎与首批样板档案：
// phono-maritime（海岭表音语）、phono-steppe（草原黏着语）、phono-desert（沙海辅音根）、phono-island（南洋开音节）。
(function (
    G: typeof globalThis & {
        CULTURE_LIBRARIES?: CultureLibraryInput[];
        Toponymy?: ToponymyRegistry;
        PhonoToponymy?: object;
        PhonoEngine?: object;
    }
) {
    'use strict';

    type PhonoCat = 'water' | 'hill' | 'coast' | 'wood' | 'stone' | 'plain' | 'clan';
    interface PhonoRoot {
        readonly raw: string;
        readonly cat: PhonoCat;
    }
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
    interface PhonoProfile {
        readonly id: string;
        readonly label: string;
        readonly category: 'maritime' | 'pastoral' | 'agrarian' | 'highland' | 'tribal' | 'new-world';
        readonly consonants: string;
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

    const baseVowelMap: Record<string, string> = { a: '阿', e: '埃', i: '伊', o: '奥', u: '乌' };
    const voiced: Record<string, string> = { p: 'b', t: 'd', k: 'g' };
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
                if (i > 0 && i < s.length - 1 && isVowel(s[i - 1]) && isVowel(s[i + 1]) && voiced[ch]) {
                    voicedStr += voiced[ch];
                } else {
                    voicedStr += ch;
                }
            }
            s = voicedStr.replace(/nr/g, 'r').replace(/mk/g, 'nk').replace(/np/g, 'mp').replace(/([a-z])\1+/g, '$1');
            if (s.length >= 5 && (s.endsWith('e') || s.endsWith('o')) && legalCoda.has(s[s.length - 2])) {
                s = s.slice(0, -1);
            }
            return s;
        }

        function transliterate(raw: string, maxLen = maxNameLen): string {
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
                    i += 2;
                    continue;
                }
                if (isVowel(ch)) {
                    chars.push(vowelMap[ch]);
                    i += 1;
                    continue;
                }
                const coda = codaMap[ch];
                if (coda) chars.push(coda);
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
            return a + hSuf;
        }

        function compose(root: string, suffix: string, era: 'archaic' | 'modern' = 'modern', maxLen = maxNameLen): PhonoForm {
            const combined = joinRaw(root, suffix);
            const evolved = evolvePhonology(combined, era);
            const text = transliterate(evolved, maxLen);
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
                out.push(form.text);
            }
            if (out.length < limit) {
                for (const r of pool) {
                    for (const suf of suffixList) {
                        if (out.length >= limit) break;
                        const form = compose(r.raw, suf, era, maxLen);
                        if (!allowed(form.text) || seen.has(form.text)) continue;
                        seen.add(form.text);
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
                    states: buildList(['clan', 'hill', 'coast', 'plain'], suffixes['state'], 80, 'archaic', maxNameLen, baseSalt + 194),
                    cities: buildList(allCats, suffixes['city'], 260, 'modern', maxNameLen, baseSalt + 84),
                    provinces: buildList(allCats, suffixes['province'], 120, 'modern', maxNameLen, baseSalt + 290),
                    mountains: buildList(['hill', 'stone'], suffixes['mountain'], 60, 'archaic', maxNameLen, baseSalt + 486),
                    rivers: buildList(['water', 'coast'], suffixes['river'], 60, 'archaic', maxNameLen, baseSalt + 384),
                    lakes: buildList(['water', 'plain'], suffixes['lake'], 40, 'archaic', maxNameLen, baseSalt + 590),
                    seas: buildList(['coast', 'water'], suffixes['sea'], 20, 'archaic', maxNameLen, baseSalt + 692),
                    regions: buildList(allCats, suffixes['province'], 60, 'archaic', maxNameLen, baseSalt + 792)
                },
                c: {
                    roots: roots.map((r) => transliterate(evolvePhonology(r.raw, 'modern'), 2)).filter((w) => w.length >= 1),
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
                const sufText = transliterate(suf, 2);
                const core = stripped.slice(0, Math.max(1, 4 - sufText.length));
                const name = core + sufText;
                if (name.length >= 2 && name.length <= 4 && allowed(name)) {
                    return {
                        name,
                        strategy: 'hybrid',
                        raw: source.raw ? projectToPhono(source.raw) + suf : suf,
                        source: source.name
                    };
                }
            }
            if (source.raw) {
                const projected = projectToPhono(source.raw);
                if (projected.length >= 2) {
                    const evolved = evolvePhonology(projected, 'modern');
                    const text = transliterate(evolved, 4);
                    if (allowed(text)) {
                        return { name: text, strategy: 'transliterate', raw: evolved, source: source.name };
                    }
                }
            }
            return undefined;
        }

        const data = variant();
        const libs = G.CULTURE_LIBRARIES;
        if (libs && !libs.some((l) => l.id === id)) {
            const model = libs.find((l) => l['category'] === category) ?? libs[0];
            if (model) {
                libs.push({ ...model, id, label, category, n: data.n, c: data.c });
            }
        }

        const api = {
            id,
            mode: 'phonographic' as const,
            optIn: true,
            roots,
            suffixes,
            isValidRaw,
            evolvePhonology,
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
            optIn: true,
            allowed,
            soundCost,
            adapt,
            derive,
            variant
        });
        return api;
    }

    const maritimeCvn: Record<string, string> = {
        pan: '潘', tan: '坦', kan: '坎', ban: '班', dan: '丹', gan: '甘',
        man: '曼', nan: '南', ran: '然', lan: '兰', san: '桑', van: '凡',
        pen: '彭', ten: '滕', ken: '肯', ben: '本', den: '登', gen: '根',
        men: '门', nen: '涅', ren: '伦', len: '伦', sen: '森', ven: '文',
        pin: '平', tin: '廷', kin: '金', bin: '宾', din: '丁', gin: '吉',
        min: '明', nin: '宁', rin: '林', lin: '林', sin: '辛', vin: '温',
        pon: '蓬', ton: '通', kon: '孔', bon: '邦', don: '东', gon: '贡',
        mon: '蒙', non: '农', ron: '隆', lon: '龙', son: '松', von: '翁',
        pun: '蓬', tun: '敦', kun: '昆', bun: '本', dun: '敦', gun: '贡',
        mun: '蒙', nun: '农', run: '润', lun: '伦', sun: '孙', vun: '文'
    };

    const maritimeProfile: PhonoProfile = {
        id: 'phono-maritime',
        label: '海岭表音语',
        category: 'maritime',
        consonants: 'ptkbdgmnrlsv',
        codas: ['n', 'r', 'l', 's', 't', 'k', 'm'],
        roots: [
            { raw: 'tel', cat: 'water' }, { raw: 'mar', cat: 'water' }, { raw: 'sel', cat: 'water' }, { raw: 'nori', cat: 'water' },
            { raw: 'palo', cat: 'water' }, { raw: 'kemi', cat: 'water' }, { raw: 'nira', cat: 'water' }, { raw: 'tava', cat: 'water' },
            { raw: 'rena', cat: 'water' }, { raw: 'luma', cat: 'water' }, { raw: 'saru', cat: 'water' }, { raw: 'vena', cat: 'water' },
            { raw: 'sali', cat: 'coast' }, { raw: 'pata', cat: 'coast' }, { raw: 'kora', cat: 'coast' }, { raw: 'navi', cat: 'coast' },
            { raw: 'bela', cat: 'coast' }, { raw: 'turi', cat: 'coast' }, { raw: 'molo', cat: 'coast' }, { raw: 'soka', cat: 'coast' },
            { raw: 'vani', cat: 'coast' }, { raw: 'kapa', cat: 'coast' },
            { raw: 'kar', cat: 'hill' }, { raw: 'mun', cat: 'hill' }, { raw: 'taka', cat: 'hill' }, { raw: 'goro', cat: 'hill' },
            { raw: 'piku', cat: 'hill' }, { raw: 'kolo', cat: 'hill' }, { raw: 'sapa', cat: 'hill' }, { raw: 'buka', cat: 'hill' },
            { raw: 'daru', cat: 'hill' }, { raw: 'kera', cat: 'hill' },
            { raw: 'peto', cat: 'stone' }, { raw: 'kalu', cat: 'stone' }, { raw: 'marm', cat: 'stone' }, { raw: 'tolo', cat: 'stone' },
            { raw: 'bata', cat: 'stone' }, { raw: 'rako', cat: 'stone' }, { raw: 'sila', cat: 'stone' }, { raw: 'daka', cat: 'stone' },
            { raw: 'ber', cat: 'wood' }, { raw: 'salo', cat: 'wood' }, { raw: 'pina', cat: 'wood' }, { raw: 'keta', cat: 'wood' },
            { raw: 'loko', cat: 'wood' }, { raw: 'mela', cat: 'wood' }, { raw: 'nuka', cat: 'wood' }, { raw: 'tama', cat: 'wood' },
            { raw: 'pela', cat: 'plain' }, { raw: 'kamo', cat: 'plain' }, { raw: 'dona', cat: 'plain' }, { raw: 'sima', cat: 'plain' },
            { raw: 'tara', cat: 'plain' }, { raw: 'vaka', cat: 'plain' }, { raw: 'nero', cat: 'plain' }, { raw: 'balu', cat: 'plain' },
            { raw: 'kura', cat: 'clan' }, { raw: 'telo', cat: 'clan' }, { raw: 'nema', cat: 'clan' }, { raw: 'suko', cat: 'clan' },
            { raw: 'bira', cat: 'clan' }, { raw: 'pomo', cat: 'clan' }, { raw: 'lata', cat: 'clan' }, { raw: 'gama', cat: 'clan' },
            { raw: 'mira', cat: 'clan' }, { raw: 'keda', cat: 'clan' }, { raw: 'tupa', cat: 'clan' }, { raw: 'sora', cat: 'clan' },
            { raw: 'veta', cat: 'clan' }, { raw: 'duma', cat: 'clan' }, { raw: 'puro', cat: 'clan' }, { raw: 'nala', cat: 'clan' }
        ],
        suffixes: {
            city: ['dun', 'tor', 'va', 'en', 'kal'],
            water: ['mel', 'tor', 'na'],
            coast: ['var', 'na', 'tor'],
            hill: ['kar', 'dun', 'ra'],
            plain: ['en', 'va', 'ba'],
            wood: ['ber', 'en', 'la'],
            state: ['ia', 'an', 'or', 'is'],
            province: ['en', 'al', 'os', 'um'],
            river: ['ar', 'el', 'is', 'on'],
            mountain: ['kar', 'gor', 'dun', 'ta'],
            lake: ['na', 'va', 'la', 'ma'],
            sea: ['mar', 'sal', 'nor']
        },
        hybridSuffixes: ['dun', 'tor', 'kal', 'va'],
        cvMap: {
            pa: '帕', pe: '佩', pi: '皮', po: '波', pu: '普',
            ta: '塔', te: '特', ti: '提', to: '托', tu: '图',
            ka: '卡', ke: '克', ki: '基', ko: '科', ku: '库',
            ba: '巴', be: '贝', bi: '比', bo: '博', bu: '布',
            da: '达', de: '德', di: '迪', do: '多', du: '杜',
            ga: '加', ge: '格', gi: '吉', go: '戈', gu: '古',
            ma: '马', me: '梅', mi: '米', mo: '莫', mu: '穆',
            na: '纳', ne: '内', ni: '尼', no: '诺', nu: '努',
            ra: '拉', re: '雷', ri: '瑞', ro: '罗', ru: '鲁',
            la: '兰', le: '列', li: '利', lo: '洛', lu: '卢',
            sa: '萨', se: '塞', si: '西', so: '索', su: '苏',
            va: '瓦', ve: '韦', vi: '维', vo: '沃', vu: '乌'
        },
        cvnMap: maritimeCvn,
        codaMap: { n: '恩', r: '尔', l: '勒', s: '斯', t: '特', k: '克', m: '姆' },
        deny: ['巴黎', '罗马', '雅典', '伦敦', '柏林', '马德里', '东京', '北京', '上海', '帕马', '巴库', '苏丹', '卡塔', '萨拉'],
        salt: 17
    };

    const steppeCvn: Record<string, string> = {
        ...maritimeCvn,
        ran: '兰', lan: '兰', kan: '坎', han: '汗', qan: '罕',
        lon: '伦', ron: '伦', ton: '顿', don: '顿', kun: '昆',
        gun: '滚', sun: '孙', mun: '蒙', tun: '图恩'
    };

    const steppeProfile: PhonoProfile = {
        id: 'phono-steppe',
        label: '草原黏着语',
        category: 'pastoral',
        consonants: 'btkgdmnrlshq',
        codas: ['n', 'r', 'l', 't', 'k', 'g'],
        vowelHarmony: true,
        roots: [
            { raw: 'nura', cat: 'water' }, { raw: 'tola', cat: 'water' }, { raw: 'sula', cat: 'water' }, { raw: 'mura', cat: 'water' },
            { raw: 'bula', cat: 'water' }, { raw: 'kema', cat: 'water' }, { raw: 'suta', cat: 'water' }, { raw: 'rula', cat: 'water' },
            { raw: 'soko', cat: 'coast' }, { raw: 'bela', cat: 'coast' }, { raw: 'dura', cat: 'coast' }, { raw: 'kosa', cat: 'coast' },
            { raw: 'nula', cat: 'coast' }, { raw: 'tusa', cat: 'coast' }, { raw: 'gola', cat: 'coast' }, { raw: 'mara', cat: 'coast' },
            { raw: 'altan', cat: 'hill' }, { raw: 'bora', cat: 'hill' }, { raw: 'turu', cat: 'hill' }, { raw: 'hura', cat: 'hill' },
            { raw: 'dola', cat: 'hill' }, { raw: 'gala', cat: 'hill' }, { raw: 'toga', cat: 'hill' }, { raw: 'sira', cat: 'hill' },
            { raw: 'temu', cat: 'stone' }, { raw: 'kora', cat: 'stone' }, { raw: 'kermen', cat: 'stone' }, { raw: 'kuru', cat: 'stone' },
            { raw: 'hata', cat: 'stone' }, { raw: 'bara', cat: 'stone' }, { raw: 'qara', cat: 'stone' }, { raw: 'dasa', cat: 'stone' },
            { raw: 'berke', cat: 'wood' }, { raw: 'mora', cat: 'wood' }, { raw: 'seng', cat: 'wood' }, { raw: 'lura', cat: 'wood' },
            { raw: 'mela', cat: 'wood' }, { raw: 'kela', cat: 'wood' }, { raw: 'tuga', cat: 'wood' }, { raw: 'nara', cat: 'wood' },
            { raw: 'teng', cat: 'plain' }, { raw: 'kula', cat: 'plain' }, { raw: 'sar', cat: 'plain' }, { raw: 'balan', cat: 'plain' },
            { raw: 'dalan', cat: 'plain' }, { raw: 'tala', cat: 'plain' }, { raw: 'guma', cat: 'plain' }, { raw: 'dena', cat: 'plain' },
            { raw: 'batur', cat: 'clan' }, { raw: 'orgo', cat: 'clan' }, { raw: 'kagan', cat: 'clan' }, { raw: 'tuka', cat: 'clan' },
            { raw: 'toma', cat: 'clan' }, { raw: 'nema', cat: 'clan' }, { raw: 'kuta', cat: 'clan' }, { raw: 'qulan', cat: 'clan' }
        ],
        suffixes: {
            city: ['ul', 'tai', 'or', 'ba', 'ur', 'an', 'tag'],
            water: ['su', 'or', 'la', 'bul'],
            coast: ['ba', 'or', 'ta', 'gol'],
            hill: ['tag', 'ul', 'or', 'tai'],
            plain: ['an', 'ba', 'ul', 'lar'],
            wood: ['ra', 'ta', 'en', 'tai'],
            state: ['ul', 'an', 'or', 'ta', 'tai'],
            province: ['al', 'an', 'or', 'ba'],
            river: ['su', 'ar', 'ul', 'or', 'gol'],
            mountain: ['tag', 'or', 'ul', 'tai'],
            lake: ['or', 'su', 'la', 'an', 'gol'],
            sea: ['or', 'su', 'an']
        },
        hybridSuffixes: ['ul', 'ta', 'or', 'ba'],
        cvMap: {
            ba: '巴', be: '伯', bi: '毕', bo: '博', bu: '布',
            ta: '塔', te: '特', ti: '提', to: '托', tu: '图',
            ka: '卡', ke: '克', ki: '奇', ko: '阔', ku: '库',
            ga: '噶', ge: '格', gi: '吉', go: '戈', gu: '古',
            da: '达', de: '德', di: '迪', do: '多', du: '都',
            ma: '马', me: '梅', mi: '米', mo: '莫', mu: '穆',
            na: '那', ne: '内', ni: '尼', no: '诺', nu: '努',
            ra: '拉', re: '列', ri: '里', ro: '罗', ru: '鲁',
            la: '兰', le: '勒', li: '利', lo: '洛', lu: '卢',
            sa: '萨', se: '色', si: '锡', so: '索', su: '苏',
            ha: '哈', he: '赫', hi: '希', ho: '霍', hu: '呼',
            qa: '喀', qe: '克', qi: '齐', qo: '库', qu: '曲'
        },
        cvnMap: steppeCvn,
        codaMap: { n: '恩', r: '尔', l: '勒', t: '特', k: '克', g: '格' },
        deny: ['乌兰', '巴图', '呼伦', '贝加', '蒙古', '哈萨', '喀什', '吐鲁', '阿尔', '布哈', '阿尔泰'],
        salt: 131
    };

    const desertCvn: Record<string, string> = {
        ...maritimeCvn,
        ran: '兰', lan: '兰', han: '汉', zan: '赞', qan: '坎',
        gan: '甘', fan: '凡', dan: '丹', tan: '坦', san: '桑',
        min: '明', din: '丁', rin: '林', lin: '林', sin: '辛',
        mon: '蒙', don: '顿', ron: '伦', lon: '伦', son: '松'
    };

    const desertProfile: PhonoProfile = {
        id: 'phono-desert',
        label: '沙海辅音根',
        category: 'pastoral',
        consonants: 'btkdmnsrlzhqgf',
        codas: ['r', 'l', 'n', 'd', 's', 'm', 't', 'k', 'q', 'b', 'f', 'z', 'h', 'g'],
        roots: [
            { raw: 'nahr', cat: 'water' }, { raw: 'ruhm', cat: 'water' }, { raw: 'nifr', cat: 'water' }, { raw: 'libn', cat: 'water' },
            { raw: 'sarf', cat: 'water' }, { raw: 'nubd', cat: 'water' }, { raw: 'fura', cat: 'water' }, { raw: 'tirm', cat: 'water' },
            { raw: 'bahr', cat: 'coast' }, { raw: 'silt', cat: 'coast' }, { raw: 'zult', cat: 'coast' }, { raw: 'hels', cat: 'coast' },
            { raw: 'guls', cat: 'coast' }, { raw: 'mirz', cat: 'coast' }, { raw: 'zabd', cat: 'coast' }, { raw: 'mulh', cat: 'coast' },
            { raw: 'mord', cat: 'hill' }, { raw: 'tubr', cat: 'hill' }, { raw: 'hidr', cat: 'hill' }, { raw: 'tarq', cat: 'hill' },
            { raw: 'teld', cat: 'hill' }, { raw: 'dumr', cat: 'hill' }, { raw: 'nosr', cat: 'hill' }, { raw: 'gebl', cat: 'hill' },
            { raw: 'karm', cat: 'stone' }, { raw: 'durm', cat: 'stone' }, { raw: 'qasr', cat: 'stone' }, { raw: 'gidr', cat: 'stone' },
            { raw: 'redm', cat: 'stone' }, { raw: 'sobr', cat: 'stone' }, { raw: 'bidr', cat: 'stone' }, { raw: 'tefr', cat: 'stone' },
            { raw: 'muld', cat: 'wood' }, { raw: 'zimr', cat: 'wood' }, { raw: 'zorm', cat: 'wood' }, { raw: 'hurn', cat: 'wood' },
            { raw: 'feld', cat: 'wood' }, { raw: 'nahl', cat: 'wood' }, { raw: 'gorm', cat: 'wood' }, { raw: 'rimt', cat: 'wood' },
            { raw: 'berak', cat: 'plain' }, { raw: 'zehr', cat: 'plain' }, { raw: 'raml', cat: 'plain' }, { raw: 'nism', cat: 'plain' },
            { raw: 'suhl', cat: 'plain' }, { raw: 'qoml', cat: 'plain' }, { raw: 'fith', cat: 'plain' }, { raw: 'dohl', cat: 'plain' },
            { raw: 'qudm', cat: 'clan' }, { raw: 'bunu', cat: 'clan' }, { raw: 'rish', cat: 'clan' }, { raw: 'fars', cat: 'clan' },
            { raw: 'roqm', cat: 'clan' }, { raw: 'tiha', cat: 'clan' }, { raw: 'goza', cat: 'clan' }, { raw: 'sidr', cat: 'clan' }
        ],
        suffixes: {
            city: ['ad', 'ar', 'is', 'an', 'ir', 'al', 'et'],
            water: ['ar', 'in', 'ad', 'ir'],
            coast: ['is', 'ar', 'an', 'et'],
            hill: ['ar', 'al', 'ad', 'ir'],
            plain: ['ad', 'al', 'an', 'et'],
            wood: ['ir', 'al', 'ad', 'an'],
            state: ['an', 'ar', 'is', 'ad', 'ia'],
            province: ['al', 'ar', 'an', 'ad'],
            river: ['ar', 'ir', 'in', 'ad'],
            mountain: ['ar', 'al', 'ad', 'ir'],
            lake: ['in', 'ar', 'al', 'is'],
            sea: ['ar', 'is', 'in']
        },
        hybridSuffixes: ['ad', 'ar', 'is', 'al'],
        cvMap: {
            ba: '巴', be: '贝', bi: '比', bo: '博', bu: '布',
            ta: '塔', te: '特', ti: '提', to: '托', tu: '图',
            ka: '凯', ke: '克', ki: '基', ko: '科', ku: '库',
            da: '达', de: '德', di: '迪', do: '多', du: '杜',
            ma: '玛', me: '迈', mi: '米', mo: '莫', mu: '穆',
            na: '纳', ne: '内', ni: '尼', no: '诺', nu: '努',
            sa: '萨', se: '塞', si: '西', so: '索', su: '苏',
            ra: '拉', re: '雷', ri: '里', ro: '罗', ru: '鲁',
            la: '拉', le: '莱', li: '利', lo: '洛', lu: '卢',
            za: '扎', ze: '泽', zi: '齐', zo: '佐', zu: '祖',
            ha: '哈', he: '赫', hi: '希', ho: '霍', hu: '胡',
            qa: '卡', qe: '克', qi: '奇', qo: '库', qu: '曲',
            ga: '加', ge: '格', gi: '吉', go: '戈', gu: '古',
            fa: '法', fe: '费', fi: '菲', fo: '福', fu: '富'
        },
        cvnMap: desertCvn,
        codaMap: { r: '尔', l: '勒', n: '恩', d: '德', s: '斯', m: '姆', t: '特', k: '克', q: '克', b: '布', f: '夫', z: '兹', h: '赫', g: '格' },
        deny: ['开罗', '巴格', '大马', '麦加', '麦地', '卡塔', '巴林', '阿曼', '苏丹', '亚历', '加沙', '法塔'],
        salt: 257
    };

    const islandProfile: PhonoProfile = {
        id: 'phono-island',
        label: '南洋开音节',
        category: 'maritime',
        consonants: 'mnlktprsv',
        codas: [],
        roots: [
            { raw: 'varu', cat: 'water' }, { raw: 'mara', cat: 'water' }, { raw: 'lona', cat: 'water' }, { raw: 'salo', cat: 'water' },
            { raw: 'puna', cat: 'water' }, { raw: 'nela', cat: 'water' }, { raw: 'lila', cat: 'water' }, { raw: 'rava', cat: 'water' },
            { raw: 'tali', cat: 'coast' }, { raw: 'kora', cat: 'coast' }, { raw: 'lova', cat: 'coast' }, { raw: 'tava', cat: 'coast' },
            { raw: 'nalo', cat: 'coast' }, { raw: 'pora', cat: 'coast' }, { raw: 'vaka', cat: 'coast' }, { raw: 'pilo', cat: 'coast' },
            { raw: 'kepa', cat: 'hill' }, { raw: 'kila', cat: 'hill' }, { raw: 'tupa', cat: 'hill' }, { raw: 'mota', cat: 'hill' },
            { raw: 'sora', cat: 'hill' }, { raw: 'tara', cat: 'hill' }, { raw: 'rupi', cat: 'hill' }, { raw: 'naki', cat: 'hill' },
            { raw: 'nupi', cat: 'stone' }, { raw: 'raka', cat: 'stone' }, { raw: 'kolo', cat: 'stone' }, { raw: 'tumi', cat: 'stone' },
            { raw: 'kuna', cat: 'stone' }, { raw: 'loka', cat: 'stone' }, { raw: 'pato', cat: 'stone' }, { raw: 'siku', cat: 'stone' },
            { raw: 'pami', cat: 'wood' }, { raw: 'mela', cat: 'wood' }, { raw: 'veta', cat: 'wood' }, { raw: 'tola', cat: 'wood' },
            { raw: 'lati', cat: 'wood' }, { raw: 'mori', cat: 'wood' }, { raw: 'kero', cat: 'wood' }, { raw: 'suni', cat: 'wood' },
            { raw: 'seka', cat: 'plain' }, { raw: 'luka', cat: 'plain' }, { raw: 'nara', cat: 'plain' }, { raw: 'pala', cat: 'plain' },
            { raw: 'kava', cat: 'plain' }, { raw: 'nona', cat: 'plain' }, { raw: 'sapa', cat: 'plain' }, { raw: 'milo', cat: 'plain' },
            { raw: 'manu', cat: 'clan' }, { raw: 'siva', cat: 'clan' }, { raw: 'rima', cat: 'clan' }, { raw: 'mako', cat: 'clan' },
            { raw: 'peko', cat: 'clan' }, { raw: 'neva', cat: 'clan' }, { raw: 'turo', cat: 'clan' }, { raw: 'vona', cat: 'clan' }
        ],
        suffixes: {
            city: ['ma', 'lo', 'na', 'ra', 'va', 'ta', 'ko', 'ni'],
            water: ['na', 'ma', 'lo', 'ra'],
            coast: ['va', 'ra', 'ko', 'na'],
            hill: ['ta', 'ma', 'ko', 'ro'],
            plain: ['na', 'la', 'va', 'ma'],
            wood: ['lo', 'ma', 'ni', 'ra'],
            state: ['na', 'va', 'ra', 'lo'],
            province: ['ma', 'la', 'ko', 'ni'],
            river: ['na', 'va', 'la', 'ma'],
            mountain: ['ta', 'ka', 'ro', 'ma'],
            lake: ['lo', 'na', 'va', 'ma'],
            sea: ['va', 'mo', 'ra']
        },
        hybridSuffixes: ['va', 'na', 'lo', 'ta'],
        cvMap: {
            ma: '马', me: '梅', mi: '米', mo: '莫', mu: '穆',
            na: '纳', ne: '内', ni: '尼', no: '诺', nu: '努',
            la: '拉', le: '莱', li: '利', lo: '洛', lu: '卢',
            ka: '卡', ke: '凯', ki: '基', ko: '科', ku: '库',
            ta: '塔', te: '特', ti: '蒂', to: '托', tu: '图',
            pa: '帕', pe: '佩', pi: '皮', po: '波', pu: '普',
            ra: '朗', re: '雷', ri: '瑞', ro: '罗', ru: '鲁',
            sa: '萨', se: '塞', si: '西', so: '索', su: '苏',
            va: '瓦', ve: '韦', vi: '维', vo: '沃', vu: '乌'
        },
        codaMap: {},
        deny: ['马尼', '雅加', '曼谷', '巴厘', '夏威', '萨摩', '汤加', '斐济', '爪哇', '马来'],
        salt: 389
    };

    const romanCvn: Record<string, string> = {
        pan: '潘', tan: '坦', kan: '坎', ban: '班', dan: '丹', gan: '甘',
        man: '曼', nan: '南', ran: '拉', lan: '拉', san: '桑', van: '凡', fan: '凡',
        pen: '彭', ten: '滕', ken: '肯', ben: '本', den: '登', gen: '根',
        men: '门', nen: '内', ren: '伦', len: '伦', sen: '森', ven: '文', fen: '芬',
        pin: '平', tin: '廷', kin: '金', bin: '宾', din: '丁', gin: '吉',
        min: '明', nin: '宁', rin: '林', lin: '林', sin: '辛', vin: '温', fin: '芬',
        pon: '蓬', ton: '通', kon: '孔', bon: '邦', don: '顿', gon: '贡',
        mon: '蒙', non: '农', ron: '罗', lon: '洛', son: '松', von: '翁', fon: '丰',
        pun: '蓬', tun: '通', kun: '昆', bun: '本', dun: '顿', gun: '贡',
        mun: '蒙', nun: '农', run: '伦', lun: '伦', sun: '松', vun: '文', fun: '丰'
    };

    const romanProfile: PhonoProfile = {
        id: 'phono-roman',
        label: '帝国宽元音',
        category: 'agrarian',
        consonants: 'ptkbdgmnrlsvf',
        codas: ['n', 'r', 'l', 's'],
        roots: [
            { raw: 'luma', cat: 'water' }, { raw: 'ripa', cat: 'water' }, { raw: 'nava', cat: 'water' }, { raw: 'fona', cat: 'water' },
            { raw: 'rivo', cat: 'water' }, { raw: 'sorga', cat: 'water' }, { raw: 'mola', cat: 'water' }, { raw: 'bada', cat: 'water' },
            { raw: 'mare', cat: 'coast' }, { raw: 'tava', cat: 'coast' }, { raw: 'faro', cat: 'coast' }, { raw: 'pora', cat: 'coast' },
            { raw: 'sali', cat: 'coast' }, { raw: 'gava', cat: 'coast' }, { raw: 'dora', cat: 'coast' }, { raw: 'mura', cat: 'coast' },
            { raw: 'sola', cat: 'hill' }, { raw: 'nora', cat: 'hill' }, { raw: 'tola', cat: 'hill' }, { raw: 'koli', cat: 'hill' },
            { raw: 'mota', cat: 'hill' }, { raw: 'poga', cat: 'hill' }, { raw: 'sera', cat: 'hill' }, { raw: 'alto', cat: 'hill' },
            { raw: 'kalo', cat: 'stone' }, { raw: 'dura', cat: 'stone' }, { raw: 'peta', cat: 'stone' }, { raw: 'roka', cat: 'stone' },
            { raw: 'saso', cat: 'stone' }, { raw: 'marma', cat: 'stone' }, { raw: 'tufa', cat: 'stone' }, { raw: 'gabo', cat: 'stone' },
            { raw: 'sila', cat: 'wood' }, { raw: 'pina', cat: 'wood' }, { raw: 'ulmo', cat: 'wood' }, { raw: 'fago', cat: 'wood' },
            { raw: 'tili', cat: 'wood' }, { raw: 'orno', cat: 'wood' }, { raw: 'kera', cat: 'wood' }, { raw: 'ruba', cat: 'wood' },
            { raw: 'palo', cat: 'plain' }, { raw: 'bela', cat: 'plain' }, { raw: 'veta', cat: 'plain' }, { raw: 'kama', cat: 'plain' },
            { raw: 'prado', cat: 'plain' }, { raw: 'pana', cat: 'plain' }, { raw: 'feno', cat: 'plain' }, { raw: 'sena', cat: 'plain' },
            { raw: 'kato', cat: 'clan' }, { raw: 'mira', cat: 'clan' }, { raw: 'gala', cat: 'clan' }, { raw: 'dona', cat: 'clan' },
            { raw: 'fabi', cat: 'clan' }, { raw: 'vina', cat: 'clan' }, { raw: 'tuli', cat: 'clan' }, { raw: 'nilo', cat: 'clan' }
        ],
        suffixes: {
            city: ['na', 'no', 'ra', 'lo', 'ar', 'on', 'is', 'to'],
            water: ['na', 'ra', 'ar', 'is'],
            coast: ['ma', 'ra', 'no', 'es'],
            hill: ['ta', 'no', 'ra', 'or'],
            plain: ['na', 'la', 'no', 'ar'],
            wood: ['to', 'na', 'la', 'ro'],
            state: ['ia', 'na', 'ra', 'is', 'no'],
            province: ['na', 'no', 'ar', 'al', 'es'],
            river: ['ar', 'is', 'na', 'no', 'ra'],
            mountain: ['ta', 'ra', 'no', 'or', 'lo'],
            lake: ['na', 'ma', 'la', 'no'],
            sea: ['ma', 'ra', 'na', 'is']
        },
        hybridSuffixes: ['na', 'no', 'ra', 'on'],
        cvMap: {
            ...maritimeProfile.cvMap,
            la: '拉', le: '莱', li: '利', lo: '洛', lu: '卢',
            ri: '里',
            fa: '法', fe: '费', fi: '菲', fo: '福', fu: '富'
        },
        cvnMap: romanCvn,
        codaMap: { n: '恩', r: '尔', l: '拉', s: '斯' },
        deny: [
            '罗马', '米兰', '巴黎', '那不', '维也', '巴伦', '都灵', '热那', '博洛', '索菲',
            '里斯', '马德', '佛罗', '威尼', '法拉', '巴马', '纳瓦', '科摩', '佩拉', '萨拉',
            '贝拉', '帕马', '拉戈', '马里'
        ],
        salt: 419
    };

    const germanicCvn: Record<string, string> = {
        ...maritimeCvn,
        han: '汉', hen: '亨', hin: '欣', hon: '洪', hun: '亨',
        fan: '范', fen: '芬', fin: '芬', fon: '丰', fun: '芬',
        ton: '顿', tun: '顿', don: '顿', run: '伦'
    };

    const germanicProfile: PhonoProfile = {
        id: 'phono-germanic',
        label: '北港硬塞音',
        category: 'agrarian',
        consonants: 'ptkbdgmnrlsvfh',
        codas: ['n', 'r', 'l', 't', 'k', 'd', 'm', 's', 'g'],
        roots: [
            { raw: 'brin', cat: 'water' }, { raw: 'kald', cat: 'water' }, { raw: 'tarn', cat: 'water' }, { raw: 'bade', cat: 'water' },
            { raw: 'keld', cat: 'water' }, { raw: 'mose', cat: 'water' }, { raw: 'mer', cat: 'water' }, { raw: 'fod', cat: 'water' },
            { raw: 'nord', cat: 'coast' }, { raw: 'sund', cat: 'coast' }, { raw: 'morn', cat: 'coast' }, { raw: 'nes', cat: 'coast' },
            { raw: 'skag', cat: 'coast' }, { raw: 'brim', cat: 'coast' }, { raw: 'holm', cat: 'coast' }, { raw: 'vik', cat: 'coast' },
            { raw: 'berg', cat: 'hill' }, { raw: 'harn', cat: 'hill' }, { raw: 'bren', cat: 'hill' }, { raw: 'kran', cat: 'hill' },
            { raw: 'hoge', cat: 'hill' }, { raw: 'rige', cat: 'hill' }, { raw: 'kale', cat: 'hill' }, { raw: 'tors', cat: 'hill' },
            { raw: 'sten', cat: 'stone' }, { raw: 'skar', cat: 'stone' }, { raw: 'bork', cat: 'stone' }, { raw: 'grit', cat: 'stone' },
            { raw: 'flin', cat: 'stone' }, { raw: 'malm', cat: 'stone' }, { raw: 'kalt', cat: 'stone' }, { raw: 'klint', cat: 'stone' },
            { raw: 'holt', cat: 'wood' }, { raw: 'lind', cat: 'wood' }, { raw: 'lund', cat: 'wood' }, { raw: 'eske', cat: 'wood' },
            { raw: 'birk', cat: 'wood' }, { raw: 'alme', cat: 'wood' }, { raw: 'fren', cat: 'wood' }, { raw: 'rude', cat: 'wood' },
            { raw: 'fald', cat: 'plain' }, { raw: 'mark', cat: 'plain' }, { raw: 'grun', cat: 'plain' }, { raw: 'pold', cat: 'plain' },
            { raw: 'feld', cat: 'plain' }, { raw: 'land', cat: 'plain' }, { raw: 'mede', cat: 'plain' }, { raw: 'hage', cat: 'plain' },
            { raw: 'falk', cat: 'clan' }, { raw: 'vorn', cat: 'clan' }, { raw: 'hald', cat: 'clan' }, { raw: 'grim', cat: 'clan' },
            { raw: 'ulfe', cat: 'clan' }, { raw: 'gard', cat: 'clan' }, { raw: 'ragn', cat: 'clan' }, { raw: 'dahl', cat: 'clan' }
        ],
        suffixes: {
            city: ['vik', 'ton', 'ham', 'burg', 'nes', 'bek', 'bi', 'mar'],
            water: ['vik', 'bek', 'mer', 'run'],
            coast: ['vik', 'ham', 'nes', 'nor'],
            hill: ['berg', 'tor', 'kar', 'dal'],
            plain: ['ton', 'fel', 'bi', 'mar'],
            wood: ['holt', 'lin', 'lund', 'ham'],
            state: ['land', 'rik', 'mar', 'ia'],
            province: ['mar', 'ton', 'vik', 'burg'],
            river: ['el', 'ar', 'bek', 'en'],
            mountain: ['berg', 'kar', 'tin', 'tor'],
            lake: ['se', 'mer', 'vik', 'na'],
            sea: ['nor', 'mar', 'vik']
        },
        hybridSuffixes: ['vik', 'ton', 'ham', 'burg'],
        cvMap: {
            ...maritimeProfile.cvMap,
            ha: '哈', he: '赫', hi: '希', ho: '霍', hu: '胡',
            fa: '法', fe: '费', fi: '菲', fo: '福', fu: '弗',
            ri: '里', la: '拉'
        },
        cvnMap: germanicCvn,
        codaMap: { n: '恩', r: '尔', l: '勒', t: '特', k: '克', d: '德', m: '姆', s: '斯', b: '布', g: '格', f: '夫', p: '普' },
        deny: [
            '柏林', '汉堡', '伦敦', '慕尼', '法拉', '斯德', '奥斯', '哥本', '雷克', '卑尔',
            '马尔', '不来', '科隆', '莱比', '法兰', '纽伦', '苏黎', '伯尔', '海德', '波恩',
            '德累', '斯图', '诺德'
        ],
        salt: 523
    };

    const slavicProfile: PhonoProfile = {
        id: 'phono-slavic',
        label: '林原长辅音',
        category: 'agrarian',
        consonants: 'ptkbdgmnrlsvz',
        codas: ['v', 'k', 'n', 'r', 'l', 's', 'm'],
        roots: [
            { raw: 'voda', cat: 'water' }, { raw: 'reka', cat: 'water' }, { raw: 'bisa', cat: 'water' }, { raw: 'nema', cat: 'water' },
            { raw: 'luga', cat: 'water' }, { raw: 'moka', cat: 'water' }, { raw: 'rula', cat: 'water' }, { raw: 'plav', cat: 'water' },
            { raw: 'mora', cat: 'coast' }, { raw: 'bura', cat: 'coast' }, { raw: 'zali', cat: 'coast' }, { raw: 'kosa', cat: 'coast' },
            { raw: 'bere', cat: 'coast' }, { raw: 'osta', cat: 'coast' }, { raw: 'sola', cat: 'coast' }, { raw: 'pril', cat: 'coast' },
            { raw: 'goro', cat: 'hill' }, { raw: 'kras', cat: 'hill' }, { raw: 'zora', cat: 'hill' }, { raw: 'zima', cat: 'hill' },
            { raw: 'visk', cat: 'hill' }, { raw: 'kopa', cat: 'hill' }, { raw: 'brdo', cat: 'hill' }, { raw: 'stola', cat: 'hill' },
            { raw: 'kam', cat: 'stone' }, { raw: 'tver', cat: 'stone' }, { raw: 'kula', cat: 'stone' }, { raw: 'ruda', cat: 'stone' },
            { raw: 'pesk', cat: 'stone' }, { raw: 'skal', cat: 'stone' }, { raw: 'glin', cat: 'stone' }, { raw: 'mura', cat: 'stone' },
            { raw: 'lesa', cat: 'wood' }, { raw: 'volo', cat: 'wood' }, { raw: 'palo', cat: 'wood' }, { raw: 'dubr', cat: 'wood' },
            { raw: 'bor', cat: 'wood' }, { raw: 'beza', cat: 'wood' }, { raw: 'sosa', cat: 'wood' }, { raw: 'lipa', cat: 'wood' },
            { raw: 'belo', cat: 'plain' }, { raw: 'selo', cat: 'plain' }, { raw: 'pol', cat: 'plain' }, { raw: 'niva', cat: 'plain' },
            { raw: 'dol', cat: 'plain' }, { raw: 'rav', cat: 'plain' }, { raw: 'luka', cat: 'plain' }, { raw: 'sade', cat: 'plain' },
            { raw: 'novo', cat: 'clan' }, { raw: 'soko', cat: 'clan' }, { raw: 'vuk', cat: 'clan' }, { raw: 'mir', cat: 'clan' },
            { raw: 'rada', cat: 'clan' }, { raw: 'slav', cat: 'clan' }, { raw: 'zara', cat: 'clan' }, { raw: 'turo', cat: 'clan' }
        ],
        suffixes: {
            city: ['ov', 'ka', 'sk', 'no', 'in', 'grad', 'an'],
            water: ['ka', 'ov', 'na', 'in'],
            coast: ['sk', 'ov', 'va', 'in'],
            hill: ['gor', 'ov', 'ka', 'in'],
            plain: ['ov', 'no', 'sk', 'in'],
            wood: ['les', 'ka', 'ov', 'no'],
            state: ['ia', 'ov', 'sk', 'an'],
            province: ['ov', 'sk', 'ka', 'no'],
            river: ['ka', 'na', 'ra', 'ov', 'in'],
            mountain: ['gor', 'ka', 'ta', 'ov', 'sk'],
            lake: ['ov', 'no', 'ka', 'na'],
            sea: ['mor', 'ov', 'sk']
        },
        hybridSuffixes: ['ov', 'ka', 'sk', 'grad'],
        cvMap: {
            ...maritimeProfile.cvMap,
            la: '拉', le: '莱', li: '利', lo: '洛', lu: '卢',
            ri: '里',
            za: '扎', ze: '泽', zi: '齐', zo: '佐', zu: '祖'
        },
        cvnMap: romanCvn,
        codaMap: { v: '夫', k: '克', n: '恩', r: '尔', l: '勒', s: '斯', m: '姆', b: '布', g: '格', p: '普', d: '德', t: '特' },
        deny: [
            '莫斯', '基辅', '华沙', '布拉', '贝尔', '波兰', '俄罗', '乌克', '捷克', '斯洛',
            '保加', '塞维', '克罗', '波黑', '马其', '白俄', '明斯', '索菲', '萨格', '克拉',
            '诺夫', '顿涅', '伏尔', '多瑙', '米尔'
        ],
        salt: 617
    };

    const celticProfile: PhonoProfile = {
        id: 'phono-celtic',
        label: '雾岭古音系',
        category: 'highland',
        consonants: 'ptkbdgmnrlsvh',
        codas: ['n', 'r', 'l', 's', 'g', 'd', 't', 'k', 'm'],
        roots: [
            { raw: 'glen', cat: 'water' }, { raw: 'tarn', cat: 'water' }, { raw: 'lin', cat: 'water' }, { raw: 'avon', cat: 'water' },
            { raw: 'dubr', cat: 'water' }, { raw: 'sela', cat: 'water' }, { raw: 'inber', cat: 'water' }, { raw: 'naut', cat: 'water' },
            { raw: 'aber', cat: 'coast' }, { raw: 'mora', cat: 'coast' }, { raw: 'ros', cat: 'coast' }, { raw: 'kove', cat: 'coast' },
            { raw: 'pors', cat: 'coast' }, { raw: 'sair', cat: 'coast' }, { raw: 'trai', cat: 'coast' }, { raw: 'hava', cat: 'coast' },
            { raw: 'dun', cat: 'hill' }, { raw: 'bren', cat: 'hill' }, { raw: 'pen', cat: 'hill' }, { raw: 'ard', cat: 'hill' },
            { raw: 'brig', cat: 'hill' }, { raw: 'tor', cat: 'hill' }, { raw: 'muli', cat: 'hill' }, { raw: 'kraig', cat: 'hill' },
            { raw: 'karn', cat: 'stone' }, { raw: 'kreg', cat: 'stone' }, { raw: 'tar', cat: 'stone' }, { raw: 'maen', cat: 'stone' },
            { raw: 'slig', cat: 'stone' }, { raw: 'galt', cat: 'stone' }, { raw: 'benk', cat: 'stone' }, { raw: 'dras', cat: 'stone' },
            { raw: 'kila', cat: 'wood' }, { raw: 'der', cat: 'wood' }, { raw: 'nema', cat: 'wood' }, { raw: 'vera', cat: 'wood' },
            { raw: 'koil', cat: 'wood' }, { raw: 'beir', cat: 'wood' }, { raw: 'huld', cat: 'wood' }, { raw: 'salg', cat: 'wood' },
            { raw: 'bal', cat: 'plain' }, { raw: 'loma', cat: 'plain' }, { raw: 'pira', cat: 'plain' }, { raw: 'mag', cat: 'plain' },
            { raw: 'lan', cat: 'plain' }, { raw: 'rat', cat: 'plain' }, { raw: 'tre', cat: 'plain' }, { raw: 'gven', cat: 'plain' },
            { raw: 'kora', cat: 'clan' }, { raw: 'bela', cat: 'clan' }, { raw: 'gala', cat: 'clan' }, { raw: 'eog', cat: 'clan' },
            { raw: 'rhid', cat: 'clan' }, { raw: 'mabon', cat: 'clan' }, { raw: 'talg', cat: 'clan' }, { raw: 'dara', cat: 'clan' }
        ],
        suffixes: {
            city: ['dun', 'kil', 'ber', 'en', 'or', 'kon', 'ros'],
            water: ['lin', 'ber', 'en', 'ar'],
            coast: ['mor', 'ros', 'ar', 'dun'],
            hill: ['dun', 'pen', 'kar', 'tor'],
            plain: ['bal', 'en', 'an', 'mag'],
            wood: ['kil', 'der', 'en', 'nem'],
            state: ['ia', 'an', 'or', 'is', 'kon'],
            province: ['en', 'ar', 'al', 'os', 'kon'],
            river: ['ar', 'in', 'el', 'or'],
            mountain: ['pen', 'kar', 'dun', 'tor'],
            lake: ['lin', 'na', 'ma', 'or'],
            sea: ['mor', 'ar', 'in']
        },
        hybridSuffixes: ['dun', 'kil', 'ber', 'pen'],
        cvMap: {
            ...maritimeProfile.cvMap,
            la: '拉', le: '莱', li: '利', lo: '洛', lu: '卢',
            ri: '里',
            ha: '哈', he: '赫', hi: '希', ho: '霍', hu: '胡'
        },
        cvnMap: romanCvn,
        codaMap: { n: '恩', r: '尔', l: '勒', s: '斯', g: '格', d: '德', t: '特', k: '克', m: '姆', b: '布' },
        deny: ['都柏', '爱丁', '加的', '高卢', '格拉', '贝尔', '加利'],
        salt: 733
    };

    const savannaProfile: PhonoProfile = {
        id: 'phono-savanna',
        label: '旷野元音系',
        category: 'tribal',
        consonants: 'bdkgmnlrszvp',
        codas: [],
        roots: [
            { raw: 'mala', cat: 'water' }, { raw: 'sima', cat: 'water' }, { raw: 'bela', cat: 'water' }, { raw: 'mela', cat: 'water' },
            { raw: 'ziba', cat: 'water' }, { raw: 'kemi', cat: 'water' }, { raw: 'dila', cat: 'water' }, { raw: 'lira', cat: 'water' },
            { raw: 'sana', cat: 'coast' }, { raw: 'lona', cat: 'coast' }, { raw: 'bura', cat: 'coast' }, { raw: 'vuma', cat: 'coast' },
            { raw: 'somo', cat: 'coast' }, { raw: 'pira', cat: 'coast' }, { raw: 'gira', cat: 'coast' }, { raw: 'zova', cat: 'coast' },
            { raw: 'zalu', cat: 'hill' }, { raw: 'kula', cat: 'hill' }, { raw: 'sura', cat: 'hill' }, { raw: 'goma', cat: 'hill' },
            { raw: 'nuba', cat: 'hill' }, { raw: 'dama', cat: 'hill' }, { raw: 'koma', cat: 'hill' }, { raw: 'boga', cat: 'hill' },
            { raw: 'kopa', cat: 'stone' }, { raw: 'raka', cat: 'stone' }, { raw: 'duna', cat: 'stone' }, { raw: 'paka', cat: 'stone' },
            { raw: 'rako', cat: 'stone' }, { raw: 'muna', cat: 'stone' }, { raw: 'bako', cat: 'stone' }, { raw: 'zumo', cat: 'stone' },
            { raw: 'buna', cat: 'wood' }, { raw: 'nema', cat: 'wood' }, { raw: 'mora', cat: 'wood' }, { raw: 'sula', cat: 'wood' },
            { raw: 'kasa', cat: 'wood' }, { raw: 'vema', cat: 'wood' }, { raw: 'gola', cat: 'wood' }, { raw: 'pela', cat: 'wood' },
            { raw: 'kama', cat: 'plain' }, { raw: 'dara', cat: 'plain' }, { raw: 'palo', cat: 'plain' }, { raw: 'nala', cat: 'plain' },
            { raw: 'sava', cat: 'plain' }, { raw: 'nako', cat: 'plain' }, { raw: 'gala', cat: 'plain' }, { raw: 'beda', cat: 'plain' },
            { raw: 'luba', cat: 'clan' }, { raw: 'zema', cat: 'clan' }, { raw: 'gama', cat: 'clan' }, { raw: 'keba', cat: 'clan' },
            { raw: 'bama', cat: 'clan' }, { raw: 'daga', cat: 'clan' }, { raw: 'maba', cat: 'clan' }, { raw: 'naza', cat: 'clan' }
        ],
        suffixes: {
            city: ['ma', 'ba', 'za', 'na', 'la', 'ra', 'ga'],
            water: ['na', 'ma', 'la', 'za'],
            coast: ['sa', 'va', 'na', 'ba'],
            hill: ['zu', 'ma', 'ka', 'ga'],
            plain: ['da', 'ba', 'na', 'la'],
            wood: ['bu', 'ma', 'la', 'ra'],
            state: ['za', 'na', 'ba', 'la'],
            province: ['ma', 'na', 'za', 'ka'],
            river: ['na', 'ma', 'ba', 'la'],
            mountain: ['za', 'ka', 'ru', 'ma'],
            lake: ['na', 'ma', 'la', 'va'],
            sea: ['va', 'sa', 'na']
        },
        hybridSuffixes: ['ma', 'ba', 'za', 'na'],
        cvMap: {
            ...maritimeProfile.cvMap,
            la: '拉', le: '莱', li: '利', lo: '洛', lu: '卢',
            ri: '里',
            za: '扎', ze: '泽', zi: '齐', zo: '佐', zu: '祖'
        },
        codaMap: {},
        deny: ['马里', '加纳', '肯尼', '赞比', '尼日', '卢旺', '达卡', '巴马', '库马', '戈马'],
        salt: 829
    };

    const cordilleraCvn: Record<string, string> = {
        ...maritimeCvn,
        pan: '潘', tan: '坦', kan: '坎', lan: '兰', man: '曼', nan: '南', san: '桑',
        qan: '坎', pin: '平', tin: '廷', kin: '金', qin: '钦', min: '明', sin: '辛',
        pon: '蓬', ton: '通', kon: '孔', qon: '孔', mon: '蒙', son: '松'
    };

    const cordilleraProfile: PhonoProfile = {
        id: 'phono-cordillera',
        label: '绝壁复音节',
        category: 'new-world',
        consonants: 'ptkqlmns',
        codas: ['n', 'l', 't', 'k'],
        roots: [
            { raw: 'qali', cat: 'water' }, { raw: 'nata', cat: 'water' }, { raw: 'lapa', cat: 'water' }, { raw: 'kila', cat: 'water' },
            { raw: 'mali', cat: 'water' }, { raw: 'sila', cat: 'water' }, { raw: 'pilu', cat: 'water' }, { raw: 'tuki', cat: 'water' },
            { raw: 'tapa', cat: 'coast' }, { raw: 'kupa', cat: 'coast' }, { raw: 'mola', cat: 'coast' }, { raw: 'pilo', cat: 'coast' },
            { raw: 'sena', cat: 'coast' }, { raw: 'loka', cat: 'coast' }, { raw: 'nupa', cat: 'coast' }, { raw: 'qepa', cat: 'coast' },
            { raw: 'tola', cat: 'hill' }, { raw: 'kuma', cat: 'hill' }, { raw: 'loma', cat: 'hill' }, { raw: 'poma', cat: 'hill' },
            { raw: 'tepa', cat: 'hill' }, { raw: 'mula', cat: 'hill' }, { raw: 'qima', cat: 'hill' }, { raw: 'sopa', cat: 'hill' },
            { raw: 'paka', cat: 'stone' }, { raw: 'qala', cat: 'stone' }, { raw: 'naka', cat: 'stone' }, { raw: 'saka', cat: 'stone' },
            { raw: 'kela', cat: 'stone' }, { raw: 'mika', cat: 'stone' }, { raw: 'tika', cat: 'stone' }, { raw: 'luka', cat: 'stone' },
            { raw: 'sula', cat: 'wood' }, { raw: 'tala', cat: 'wood' }, { raw: 'pina', cat: 'wood' }, { raw: 'kolo', cat: 'wood' },
            { raw: 'mila', cat: 'wood' }, { raw: 'nola', cat: 'wood' }, { raw: 'lita', cat: 'wood' }, { raw: 'quta', cat: 'wood' },
            { raw: 'maka', cat: 'plain' }, { raw: 'puna', cat: 'plain' }, { raw: 'sapa', cat: 'plain' }, { raw: 'pama', cat: 'plain' },
            { raw: 'laka', cat: 'plain' }, { raw: 'nema', cat: 'plain' }, { raw: 'tina', cat: 'plain' }, { raw: 'qena', cat: 'plain' },
            { raw: 'keta', cat: 'clan' }, { raw: 'tama', cat: 'clan' }, { raw: 'qata', cat: 'clan' }, { raw: 'molo', cat: 'clan' },
            { raw: 'pita', cat: 'clan' }, { raw: 'sita', cat: 'clan' }, { raw: 'nima', cat: 'clan' }, { raw: 'luma', cat: 'clan' }
        ],
        suffixes: {
            city: ['pan', 'tal', 'ko', 'na', 'la', 'tan'],
            water: ['na', 'la', 'ko', 'ma'],
            coast: ['pa', 'ta', 'na', 'la'],
            hill: ['ko', 'tal', 'ma', 'pa'],
            plain: ['pan', 'la', 'na', 'ma'],
            wood: ['ta', 'la', 'ko', 'na'],
            state: ['tan', 'ko', 'pa', 'na', 'la'],
            province: ['pan', 'tal', 'na', 'ko'],
            river: ['la', 'na', 'ko', 'ma'],
            mountain: ['ko', 'ma', 'tal', 'pa'],
            lake: ['na', 'la', 'ko', 'ma'],
            sea: ['pa', 'na', 'ma']
        },
        hybridSuffixes: ['pan', 'tal', 'ko', 'na'],
        cvMap: {
            ...maritimeProfile.cvMap,
            la: '拉', le: '莱', li: '利', lo: '洛', lu: '卢',
            qa: '喀', qe: '克', qi: '奇', qo: '阔', qu: '曲',
            ku: '古'
        },
        cvnMap: cordilleraCvn,
        codaMap: { n: '恩', l: '拉', t: '特', k: '克' },
        deny: ['马丘', '库斯', '利马', '墨西', '玛雅', '提蒂', '帕拉'],
        salt: 911
    };

    const eastHybridProfile: PhonoProfile = {
        id: 'east-hybrid',
        label: '东洲混用风',
        category: 'agrarian',
        maxLen: 4,
        consonants: 'kstmnhryw',
        codas: ['n'],
        roots: [
            { raw: 'tani', cat: 'water' }, { raw: 'kawa', cat: 'water' }, { raw: 'mika', cat: 'water' }, { raw: 'yuma', cat: 'water' },
            { raw: 'numa', cat: 'water' }, { raw: 'sawa', cat: 'water' }, { raw: 'seki', cat: 'water' }, { raw: 'kene', cat: 'water' },
            { raw: 'hama', cat: 'coast' }, { raw: 'tosa', cat: 'coast' }, { raw: 'suna', cat: 'coast' }, { raw: 'waka', cat: 'coast' },
            { raw: 'minu', cat: 'coast' }, { raw: 'nawa', cat: 'coast' }, { raw: 'yura', cat: 'coast' }, { raw: 'ruri', cat: 'coast' },
            { raw: 'kasa', cat: 'hill' }, { raw: 'saka', cat: 'hill' }, { raw: 'taka', cat: 'hill' }, { raw: 'mine', cat: 'hill' },
            { raw: 'hira', cat: 'hill' }, { raw: 'yomi', cat: 'hill' }, { raw: 'tera', cat: 'hill' }, { raw: 'kame', cat: 'hill' },
            { raw: 'kuro', cat: 'stone' }, { raw: 'siro', cat: 'stone' }, { raw: 'tama', cat: 'stone' }, { raw: 'kiso', cat: 'stone' },
            { raw: 'toku', cat: 'stone' }, { raw: 'reki', cat: 'stone' }, { raw: 'kaki', cat: 'stone' }, { raw: 'nima', cat: 'stone' },
            { raw: 'mori', cat: 'wood' }, { raw: 'kiri', cat: 'wood' }, { raw: 'nara', cat: 'wood' }, { raw: 'suki', cat: 'wood' },
            { raw: 'mera', cat: 'wood' }, { raw: 'hono', cat: 'wood' }, { raw: 'yuri', cat: 'wood' }, { raw: 'kono', cat: 'wood' },
            { raw: 'noma', cat: 'plain' }, { raw: 'sato', cat: 'plain' }, { raw: 'haru', cat: 'plain' }, { raw: 'somi', cat: 'plain' },
            { raw: 'mura', cat: 'plain' }, { raw: 'sena', cat: 'plain' }, { raw: 'nema', cat: 'plain' }, { raw: 'turu', cat: 'plain' },
            { raw: 'yori', cat: 'clan' }, { raw: 'naka', cat: 'clan' }, { raw: 'koma', cat: 'clan' }, { raw: 'hime', cat: 'clan' },
            { raw: 'nina', cat: 'clan' }, { raw: 'sora', cat: 'clan' }, { raw: 'yako', cat: 'clan' }, { raw: 'wamo', cat: 'clan' }
        ],
        suffixes: {
            city: ['no', 'ma', 'to', 'ka', 'ri', 'wa', 'n'],
            water: ['ka', 'no', 'ma', 'se'],
            coast: ['ma', 'sa', 'to', 'wa'],
            hill: ['ka', 'mi', 'ta', 'ne'],
            plain: ['no', 'to', 'sa', 'n'],
            wood: ['ri', 'no', 'ka', 'me'],
            state: ['ma', 'to', 'no', 'ka', 'wa'],
            province: ['no', 'ma', 'ka', 'to'],
            river: ['ka', 'mi', 'ri', 'no'],
            mountain: ['ka', 'ta', 'mi', 'ro'],
            lake: ['ma', 'no', 'mi', 'ka'],
            sea: ['ma', 'sa', 'to']
        },
        hybridSuffixes: ['城', '津', '浦', '原'],
        cvMap: {
            ka: '香', ke: '溪', ki: '桐', ko: '古', ku: '九',
            sa: '佐', se: '濑', si: '志', so: '宗', su: '须',
            ta: '高', te: '寺', ti: '千', to: '东', tu: '津',
            ma: '真', me: '梅', mi: '三', mo: '茂', mu: '武',
            na: '南', ne: '音', ni: '新', no: '野', nu: '沼',
            ha: '滨', he: '平', hi: '日', ho: '穗', hu: '富',
            ra: '良', re: '礼', ri: '里', ro: '路', ru: '留',
            ya: '山', ye: '江', yi: '伊', yo: '吉', yu: '由',
            wa: '和', wi: '井', wo: '尾'
        },
        codaMap: { n: '原' },
        deny: ['东京', '大阪', '京都', '奈良', '福冈', '仙台', '神户', '横滨', '长崎', '日高', '三原'],
        salt: 1009
    };

    const maritime = createPhonographicProvider(maritimeProfile);
    const steppe = createPhonographicProvider(steppeProfile);
    const desert = createPhonographicProvider(desertProfile);
    const island = createPhonographicProvider(islandProfile);
    const roman = createPhonographicProvider(romanProfile);
    const germanic = createPhonographicProvider(germanicProfile);
    const slavic = createPhonographicProvider(slavicProfile);
    const celtic = createPhonographicProvider(celticProfile);
    const savanna = createPhonographicProvider(savannaProfile);
    const cordillera = createPhonographicProvider(cordilleraProfile);
    const eastHybrid = createPhonographicProvider(eastHybridProfile);

    // 保留 G.PhonoToponymy 指向首个样板海岭表音语，兼容既有测试与调用方
    G.PhonoToponymy = maritime;
    G.PhonoEngine = {
        create: createPhonographicProvider,
        providers: {
            'phono-maritime': maritime,
            'phono-steppe': steppe,
            'phono-desert': desert,
            'phono-island': island,
            'phono-roman': roman,
            'phono-germanic': germanic,
            'phono-slavic': slavic,
            'phono-celtic': celtic,
            'phono-savanna': savanna,
            'phono-cordillera': cordillera,
            'east-hybrid': eastHybrid
        }
    };
})(globalThis);
