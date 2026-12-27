// 汉语架空古典。词库随世界冻结，地理关系只在本次生成中使用。
(function (G: typeof globalThis & { CULTURE_LIBRARIES?: CultureLibraryInput[]; HanToponymy?: object; Toponymy?: ToponymyRegistry }) {
    'use strict';
    const id = 'han-classical';
    const libs = G.CULTURE_LIBRARIES;
    if (!libs || libs.some((l) => l.id === id)) return;
    const model = libs.find((l) => l.id === 'realistic-00');
    if (!model) return;
    const deny = new Set([
        '北京',
        '南京',
        '东京',
        '西京',
        '上海',
        '天津',
        '重庆',
        '武汉',
        '杭州',
        '苏州',
        '扬州',
        '郑州',
        '广州',
        '深圳',
        '福州',
        '泉州',
        '西安',
        '长沙',
        '桂林',
        '成都',
        '开封',
        '南阳',
        '绥阳',
        '临沧',
        '丰都',
        '昆仑',
        '泰山',
        '华山',
        '黄山',
        '长江',
        '黄河',
        '洛水',
        '洛阳',
        '长安',
        '咸阳',
        '长安城'
    ]);
    for (const lib of libs) {
        if (lib.id === 'realistic-00' || lib.id === 'historical-chinese')
            for (const list of Object.values(lib.n ?? {})) for (const name of list) deny.add(name);
    }
    function allowed(name: string): boolean {
        const core = name.replace(/(山脉|郡|州|府|县|城|国|关)$/, '');
        return (
            !deny.has(name) &&
            !(core.length >= 2 && deny.has(core)) &&
            !/(.)\1/.test(name) &&
            Number.isFinite(soundCost(name))
        );
    }
    // 古名仅作专名使用，不据字面推定当地物产。按来源分组，限制修饰词的搭配。
    const oldNames =
        '棠弦舒洄泠枳蔚桓绥岑郁容余允阆雍旻郇邰郜鄢邶郯宛祁夷茹陶裴邵郗融虞邺皋黎庐纪文应缙雒箕宿孟宗绎宓虔冉庚俞召夙韶奚邹阮尹梁晏卓韦钟衡亘璋昙晖昭绛罗微元朱雅迢斐简淳映灵繁延扶弋霁蒙章景';
    // 字面不透明的双字古语底层专名（仿邯郸/姑苏/琅琊/会稽之音形，仅用内置读音表常字，零网文陈词）
    const substrates = [
        '溯涂', '洄蒙', '泠余', '枳皋', '蔚棠', '桓沛', '岑邹', '允梁',
        '阆晏', '雍邵', '郇蒙', '邰皋', '郜黎', '鄢卢', '邶陶', '郯穆',
        '宛祁', '夷弋', '茹韦', '郗孟', '融冉', '宿俞', '奚召', '阮尹',
        '扶章', '曲余', '乌余', '邹虞', '寒陶', '余穆', '琅涂', '棠黎'
    ];
    const nature =
        '槐梧桐榆苇蒲柘藤菱荻蕙禾桑柏枫蓼葭蓬桃栎楠荀薛蕲荃芝蓁樊芒荆蔺蘅兰茅桢榛梨梅竹荷荫棘榕栖樟芦菖栗杏茂柯芷苍茗柞梓茜棣稷苓柳苕芮蔓荇萧鹿雁鸢鹤雉雀鹭麟鸿鹄龙云鹊鸥翼凤';
    const waters =
        '汀溯涟洵泓澄澹泗沐洹涣沁湛沛澜汶潼澧漪涂浔洧汐沄涔浣洸澶溧潇沂渭浚浙涵潞泱洪芜沧滕涿滁溱清汝淇涪泸潢汾溟澈涌';
    const heights = '岚岫岐岱嵩嶷巍崇岷石磐砚砾砂琅瑾丹紫赤金碧墨乌铜银玉';
    const vows = '怀绵静温寒嘉丰和靖遥修永盛康泰穆顺广扬弘承开显化信敬尚礼启济复定宽贞厚甫乐正';
    const bases = [...new Set(oldNames + nature + waters + heights + vows)].filter((c) => !deny.has(c));
    // 仅收内置字的普通话约读。多音字按此处用义取一读，未知字不作惩罚。
    const sounds = new Map<string, string>();
    for (const entry of `
        an1:安 an4:岸 bai2:白 bai3:柏 ban3:坂 bei3:北 bei4:邶被 bi4:碧 bian1:边 bin1:滨 bing3:秉 bing4:并
        bo1:波 bu4:埠 cai4:蔡 cang1:沧苍 cao3:草 ce4:侧 cen2:岑涔 chan2:澶 chang1:菖昌 chang2:长 chao2:潮 che4:澈
        chen1:郴 chen2:沉陈辰 cheng2:成城澄承 chi1:郗 chi4:赤 chong2:重崇 chu2:滁 chu3:楚 chun1:春 chun2:淳 cui4:翠 da4:大
        dai4:岱 dan1:丹 dan4:澹 dao4:道稻 de2:德 di2:荻 di4:棣地 dian3:典 dian4:甸 die2:叠 ding4:定 dong1:东
        dou1:都 dun1:敦 fan2:繁樊 fei1:飞 fei3:斐 fen2:汾 feng1:封丰枫峰沣 feng4:凤 fu2:福扶涪伏浮 fu3:甫抚滏府 fu4:复 gan4:赣
        gang3:港 gao1:皋高 gao4:郜 gen4:亘 geng1:庚 gu1:孤 gu3:古谷 gu4:故 guang1:洸 guang3:广 gui1:归 gui4:桂
        guo1:郭 hai3:海 han2:涵寒 han4:汉 hang2:杭 he2:河禾荷和合 he4:鹤贺 heng2:衡蘅横 hong2:鸿泓洪弘 hou4:厚 hu2:鹄槲湖 hu3:虎
        hua2:华滑 hua4:化 huai2:槐怀淮 huan2:桓洹 huan4:涣浣 huang2:黄潢 hui1:晖 hui2:洄回 hui4:蕙 ji1:箕 ji2:棘吉 ji4:纪霁稷济冀
        jia1:葭嘉 jia4:架 jian3:简 jian4:建 jiang1:江 jiang4:绛 jiao1:蛟 jie1:接 jin1:津金 jin3:瑾 jin4:缙近晋 jing1:京荆
        jing3:景 jing4:静靖敬 jiu4:旧 ju4:聚 jun4:浚郡 kai1:开 kang1:康 ke1:柯 kong1:空 kou3:口 kuai4:浍 kuan1:宽
        kui2:夔 kun1:昆 lai4:濑 lan2:兰澜岚 lang2:阆琅 le4:乐 li2:黎梨 li3:澧礼里 li4:栎栗溧砾 lian2:涟莲连 liang2:梁凉 liao3:蓼
        lin2:林临麟 lin4:蔺 ling2:泠灵菱苓凌 ling3:岭 liu3:柳 long2:龙隆 lu2:庐芦泸 lu3:鲁 lu4:鹿鹭潞 luan2:鸾 lun2:仑 luo2:罗
        luo4:洛雒落 lü2:闾 ma2:麻 mai4:麦 man4:蔓 mang2:芒 mao2:茅 mao4:茂 mei2:梅 men2:门 meng2:蒙 meng4:孟
        mi4:宓密 mian2:绵 mian3:沔 min2:旻岷民 ming2:茗溟鸣明 mo2:摩 mo4:墨 mu4:沐穆 nan2:南楠 ning2:宁 ou1:鸥 pan2:磐盘
        pang2:旁 pei2:裴 pei4:沛 peng2:蓬 ping2:平屏 po1:坡 pu2:蒲 pu3:浦圃 qi1:栖 qi2:祁蕲淇岐齐 qi3:启 qian2:虔潜黔
        qian4:茜 qin2:秦 qin4:沁 qing1:清青 qing4:庆 qiong2:邛 qiu1:秋丘 qu1:曲 qu2:朐 quan2:泉荃 que4:雀鹊 ran3:冉
        rao2:饶 ren2:仁 ri4:日 rong2:容融榕戎 ru2:茹 ru3:汝 ruan3:阮 rui4:芮 sang1:桑 sha1:沙砂 shan1:山 shan4:善
        shang4:上尚 shao2:韶 shao3:少 shao4:邵绍 she4:舍社 shen1:深莘 sheng4:盛 shi1:施 shi2:石 shou3:守 shu1:舒 shu3:蜀
        shuang1:双 shui3:水 shun4:顺 si4:泗 song1:嵩松 su1:苏 su4:宿夙溯素粟 sui2:绥 tai2:邰台 tai4:泰太 tan2:郯昙潭 tang2:棠
        tao2:陶桃洮 teng2:藤滕 tian1:天 tian2:田 tiao2:迢苕 ting1:汀 ting2:亭 tong2:桐潼铜 tu2:涂 wan1:湾 wan3:宛 wang4:望
        wei1:微巍 wei2:韦 wei3:苇洧 wei4:蔚渭卫 wen1:温 wen2:文 wen4:汶 wo4:卧沃 wu1:乌 wu2:梧芜吴 wu3:武 xi1:西奚汐熙溪
        xia2:霞 xia4:下 xian2:咸弦贤 xian3:显 xiang1:乡 xiao1:萧潇霄 xin1:新 xin4:信 xing1:星兴 xing2:邢 xing4:杏荇 xiu1:修
        xiu4:岫 xu1:墟 xu2:徐 xu4:叙 xuan1:宣 xuan2:玄 xue1:薛 xun2:郇荀洵浔循 ya2:崖 ya3:雅 yan1:鄢 yan2:延岩
        yan3:兖 yan4:晏雁砚燕 yang1:泱 yang2:扬阳 yao2:遥 ye3:野 ye4:邺 yi1:漪 yi2:夷沂嶷 yi4:绎弋翼义邑益 yin1:阴 yin2:银
        yin3:尹 yin4:荫 ying1:鹰 ying2:迎 ying3:颍郢 ying4:应映 yong1:雍邕 yong3:涌永 you1:幽 yu2:余虞俞榆 yu3:语 yu4:郁玉豫
        yuan1:鸢 yuan2:元垣园原沅袁 yuan3:远 yuan4:苑 yue4:月越 yun2:云沄 yun3:允 zha4:柞 zhan4:湛 zhang1:璋章樟漳 zhang4:嶂 zhao1:昭
        zhao4:召 zhe4:柘浙 zhen1:蓁桢榛溱贞 zhen4:圳 zheng4:郑正 zhi1:芝 zhi2:植 zhi3:枳芷 zhi4:雉 zhong1:钟中 zhong4:众 zhou1:州洲
        zhu1:朱 zhu2:竹 zhu3:渚 zhuo1:涿 zhuo2:卓 zi1:资 zi3:梓紫 zong1:宗 zou1:邹
    `
        .trim()
        .split(/\s+/)) {
        const [reading, chars] = entry.split(':');
        for (const c of chars) sounds.set(c, reading);
    }
    function soundCost(name: string): number {
        let cost = 0;
        for (let i = 1; i < name.length; i++) {
            const a = sounds.get(name[i - 1]),
                b = sounds.get(name[i]);
            if (!a || !b) continue;
            if (a.slice(0, -1) === b.slice(0, -1)) return Infinity;
            // 同韵同调、连续上声仅降权，保留自然的同调词。
            if (a.replace(/^(?:[zcs]h|[bpmfdtnlgkhjqxrzcs])/, '') === b.replace(/^(?:[zcs]h|[bpmfdtnlgkhjqxrzcs])/, ''))
                cost += 8;
            else if (a.endsWith('3') && b.endsWith('3')) cost += 4;
        }
        return cost;
    }
    type Pattern = [string, string];
    const images: Pattern[] = [
        ['白青赤玄苍紫金玉丹碧素乌', '鹿雁鹤鸾麟龙凤石沙岩泉'],
        ['双孤飞归鸣栖宿', '雁鹤鸥鹭鸿鸾凤'],
        ['古长青苍白寒翠', '松柏柳槐竹榆桑梅桐藤枫桃'],
        ['盘卧伏潜', '龙蛟'],
        ['卧伏', '虎']
    ];
    const waterPairs: Pattern[] = [
        ...images,
        ['芦蒲苇荻菱荷莲柳榆桑桃竹枫兰蕙蓼葭雁鹭鸥鹤鹿龙', '洲汀渚潭津浦湾'],
        ['清寒深曲回长平澄碧白青春秋', '波澜泉潭沙浦汀濑'],
        ['落浮映涵沉', '月星霞日云']
    ];
    const hillPairs: Pattern[] = [
        ...images,
        ['松柏梧桐竹槐槲梅桃栗桑枫兰鹿鹤雁龙凤虎鹰云石玉', '岩崖台门屏峰岫谷'],
        ['叠重横连孤双高翠苍白赤紫青', '岩崖台门屏峰岫嶂'],
        ['望凌摩接', '云霄天'],
        ['望迎', '日月']
    ];
    const wishes: Pattern[] = [
        ['怀尚崇修明秉弘承昭守敦宣兴隆广', '德义仁礼信道文武贤善'],
        ['永长延景承建绍开咸熙丰嘉隆昌太', '宁安昌兴康泰和乐平福庆'],
        ['绥安怀宁靖抚', '远边民众戎夷']
    ];
    function compounds(patterns: Pattern[]): string[] {
        const result = new Set<string>();
        for (const [heads, tails] of patterns)
            for (const a of heads)
                for (const b of tails) {
                    const pair = a + b;
                    if (allowed(pair)) result.add(pair);
                }
        return [...result];
    }
    function mix(n: number): number {
        n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
        n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
        return (n ^ (n >>> 16)) >>> 0;
    }
    // 固定排列写入库。世界种子通过原有抽名器决定各列表起点。
    // 三档只改变可用专名和复合比例。最终候选表进入已有文化库快照，不要求旧档读取新设置。
    function vocabulary(level: string) {
        const roots =
            level === 'light'
                ? [...new Set([...(model?.c?.roots ?? []), ...bases.filter((c) => !waters.includes(c))])].filter(
                      allowed
                  )
                : level === 'deep'
                  ? bases.filter((c) => !(model?.c?.roots ?? []).includes(c))
                  : bases;
        const settlements: Pattern[] = [
            [roots.filter((c) => !vows.includes(c)).join(''), '邑里亭城乡聚闾台垣墟郭舍门社'],
            [nature.slice(0, nature.indexOf('鹿')) + '松槲粟麦麻稻棠桂', '园圃苑'],
            ['禾桑粟麦麻稻菱荷芦竹兰蒲梅杏桃梨', '田'],
            [nature + '松槲棠桂', '林丘'],
            ['鹿雁鸢鹤雉雀鹭麟鸿鹄龙鹊鸥凤', '苑台门'],
            ['新旧大少长高上中下', '邑里亭城乡聚闾台垣门社'],
            ['新故大', roots.filter((c) => oldNames.includes(c)).join('')],
            ...wishes,
            ...images
        ];
        function order(words: string[], salt: number) {
            const rank = (s: string) => mix((s.charCodeAt(0) * 65536 + (s.charCodeAt(1) || 0)) ^ salt);
            return words
                .map((word) => ({ word, key: rank(word) * (1 + soundCost(word) / 4) }))
                .sort((a, b) => a.key - b.key)
                .map((item) => item.word);
        }
        const substrateList = (level === 'light' ? substrates.slice(0, 12) : substrates).filter(allowed);
        const cityPool = order([...compounds(settlements), ...substrateList, ...roots.slice(0, 48)], 731).slice(0, 4400);
        function pool(tails: string[], count: number, salt: number, patterns: Pattern[], singles = 0): string[] {
            const out = new Set<string>();
            const stems = new Set<string>();
            const pairs = compounds(patterns);
            for (let i = 0; i < count * 30 && out.size < count; i++) {
                const h = mix(i + salt);
                const short = out.size < singles || h % 5 < (level === 'light' ? 3 : level === 'deep' ? 1 : 2);
                const list = short ? roots : pairs;
                const root = list[mix(h) % list.length];
                const name = root + tails[(h >>> 12) % tails.length];
                if (!stems.has(root) && allowed(name) && mix(h + 1) % 12 >= soundCost(name)) {
                    stems.add(root);
                    out.add(name);
                }
            }
            return [...out];
        }
        const n = {
            states: pool([''], 130, 77, wishes, 96),
            cities: cityPool,
            provinces: pool(['郡', '州'], 180, 17, [...wishes, ...images]),
            mountains: pool(['山'], 400, 43, hillPairs),
            rivers: pool(['水', '河', '江'], 520, 225, waterPairs),
            lakes: pool(['湖'], 120, 91, waterPairs),
            seas: pool(['海'], 96, 111, waterPairs),
            regions: pool([''], 200, 312, [...hillPairs, ...waterPairs])
        };
        return { n, c: { roots, prefixes: [...'安绥宁定永嘉长丰'], suffixes: [...'邑昌宁安成兴和里'] } };
    }
    const cache = new Map<string, ReturnType<typeof vocabulary>>();
    function variant(level: string) {
        if (!cache.has(level)) cache.set(level, vocabulary(level));
        return cache.get(level);
    }
    libs.push({ ...model, id, label: '汉语架空古典', cat: 'agrarian', mode: 'fantasy', ...variant('medium') });
    interface Site {
        cell: number;
        name: string;
        type: string;
        fx?: number;
        fy?: number;
        creation?: number;
        editX?: number;
    }
    interface River {
        name: string;
        stem?: number;
        tier?: number;
        km?: number;
    }
    interface Label {
        name: string;
        type: string;
        ridge?: number[];
    }
    interface Context {
        seed: number;
        width: number;
        cellKm: number;
        sites: Site[];
        used: Set<string>;
        library: (cell: number) => string;
        slope: ArrayLike<number>;
        elevation: ArrayLike<number>;
        coast: ArrayLike<number>;
        shore: ArrayLike<number>;
        biome: ArrayLike<number>;
        rivers: { pts: ArrayLike<number>; offs: ArrayLike<number>; stems?: { r: number[]; mouth: string }[] };
        names: River[];
        labels: Label[];
        lakes: Map<number, string>;
        cities?: { name: string; x: number; y: number }[];
        provinces?: { name: string; seat: number }[];
        roots?: string[];
        tradition?: Tradition;
        origins?: (Origin | null)[];
        onRegional?: (record: RegionalName) => void;
        owns: (name: string, kind: string) => boolean;
    }
    interface Segment {
        ax: number;
        ay: number;
        bx: number;
        by: number;
        root: string;
        name: string;
        mountain: boolean;
        mouth: boolean;
    }
    interface Candidate {
        name: string;
        score: number;
        source: string;
        rule: string;
    }
    interface Tradition {
        land: ArrayLike<number>;
        language: ArrayLike<number>;
        basin: ArrayLike<number>;
        cities: string[];
    }
    interface RegionalName {
        index: number;
        name: string;
        region: number;
        language: number;
        basin: number;
        endings: string;
        rule: '流域' | '本地' | '借词';
        donor: number | undefined;
    }

    // 语言图提供边界，连续的高山带再把同语低地分开。高原内部仍可相通。
    // 只在本次命名中分区，不改模拟所用的语言、流域与交通图。
    function districts(c: Context, t: Tradition) {
        const w = c.width / 2,
            n = t.land.length;
        const zone = new Int32Array(n).fill(-1);
        const queue = new Int32Array(n);
        const neighbours = (i: number) => {
            const x = i % w;
            return [i + (x === 0 ? w - 1 : -1), i + (x === w - 1 ? 1 - w : 1), i - w, i + w];
        };
        const high = (i: number) => c.elevation[i] >= 2400 || (c.elevation[i] >= 1200 && c.slope[i] >= 0.07);
        const pass = (i: number, j: number) => high(i) === high(j) && Math.abs(c.elevation[i] - c.elevation[j]) < 1200;
        for (let start = 0; start < n; start++) {
            if (!t.land[start] || zone[start] >= 0 || c.library(start) !== id) continue;
            let end = 1;
            queue[0] = start;
            zone[start] = start;
            for (let k = 0; k < end; k++) {
                const i = queue[k];
                for (const j of neighbours(i)) {
                    if (
                        !t.land[j] ||
                        zone[j] >= 0 ||
                        t.language[j] !== t.language[i] ||
                        !pass(i, j) ||
                        c.library(j) !== id
                    )
                        continue;
                    zone[j] = start;
                    queue[end++] = j;
                }
            }
        }
        // 借词仅沿可通行的陆地边界传播，最多向内延伸两格。
        function contacts(cell: number) {
            const result = new Set<number>(),
                visited = new Set([cell]);
            for (const i of visited) {
                for (const j of neighbours(i)) {
                    if (!t.land[j] || zone[j] < 0 || !pass(i, j)) continue;
                    if (zone[j] !== zone[cell]) result.add(zone[j]);
                    else if (i === cell) visited.add(j);
                }
            }
            return [...result];
        }
        return { zone, contacts };
    }
    const endingsByTradition = ['邑里亭聚', '城郭垣门', '乡里社闾', '亭台舍邑', '聚墟城社', '垣闾乡郭'];
    function regionalNames(c: Context, t: Tradition, geographic: Set<number>) {
        const { zone, contacts } = districts(c, t);
        // 仅重排当前世界冻结词表里已有的合格搭配，避免把自定义词根与任意通名拼接。
        const vocabulary = new Set(t.cities);
        const roots = [...new Set(c.roots ?? bases)].filter((r) => r.length === 1 && !vows.includes(r));
        if (!roots.length) return;
        const usedRoots = new Map<number, Map<string, number>>();
        const usedEndings = new Map<number, Map<string, number>>();
        const families = new Map<number, Map<string, number>>();
        const donors = new Map<number, RegionalName[]>();
        const pending: number[] = [];
        function counter<K>(map: Map<number, Map<K, number>>, key: number) {
            let result = map.get(key);
            if (!result) map.set(key, (result = new Map()));
            return result;
        }
        function remember(i: number) {
            const s = c.sites[i],
                region = zone[s.cell];
            const local = counter(usedRoots, region);
            const root = s.name.replace(/^临/, '')[0];
            local.set(root, (local.get(root) ?? 0) + 1);
        }
        for (const [i, s] of c.sites.entries()) {
            if (zone[s.cell] < 0) continue;
            if (geographic.has(i) || s.creation != null || s.editX != null || !c.owns(s.name, 'cities')) remember(i);
            else pending.push(i);
        }
        // 先落实本地名称，后处理边界借词。只借用邻区实际出现的专名，不递归转借。
        const border: number[] = [];
        function assign(i: number, borrow: boolean) {
            const s = c.sites[i],
                cell = s.cell,
                region = zone[cell],
                basin = t.basin[cell] ?? -1;
            const h = mix(c.seed ^ Math.imul(cell + 1, 3571));
            const localSeed = mix(c.seed ^ Math.imul(region + 1, 104729));
            const endings = endingsByTradition[localSeed % endingsByTradition.length];
            const adjacent = contacts(cell);
            if (!borrow && adjacent.length && h % 5 === 0) {
                border.push(i);
                return;
            }
            const local = counter(usedRoots, region),
                tails = counter(usedEndings, region);
            const watershed = counter(families, basin);
            const total = [...tails.values()].reduce((a, b) => a + b, 0);
            function tryRoot(root: string, rule: RegionalName['rule'], donor?: number) {
                if ((local.get(root) ?? 0) >= 3 || (rule === '流域' && (watershed.get(root) ?? 0) >= 4)) return false;
                for (let k = 0; k < endings.length; k++) {
                    const end = endings[((h >>> 8) + k) % endings.length],
                        name = root + end;
                    if (
                        (tails.get(end) ?? 0) >= Math.ceil((total + 2) / 2) ||
                        c.used.has(name) ||
                        !vocabulary.has(name) ||
                        !allowed(name)
                    )
                        continue;
                    s.name = name;
                    if (c.cities) c.cities[i].name = name;
                    c.used.add(name);
                    remember(i);
                    tails.set(end, (tails.get(end) ?? 0) + 1);
                    if (rule === '流域') watershed.set(root, (watershed.get(root) ?? 0) + 1);
                    const record: RegionalName = {
                        index: i,
                        name,
                        region,
                        language: t.language[cell],
                        basin,
                        endings,
                        rule,
                        donor
                    };
                    if (rule !== '借词') {
                        const list = donors.get(region) ?? [];
                        list.push(record);
                        donors.set(region, list);
                    }
                    if (c.origins)
                        c.origins[i] = [
                            rule,
                            donor === undefined ? root : c.sites[donor].name,
                            rule === '流域' ? basin : region
                        ];
                    c.onRegional?.(record);
                    return true;
                }
                return false;
            }
            if (borrow)
                for (const neighbour of adjacent) {
                    const list = donors.get(neighbour) ?? [];
                    for (let k = 0; k < Math.min(12, list.length); k++) {
                        const other = list[(h + k) % list.length];
                        if (tryRoot(other.name[0], '借词', other.index)) return;
                    }
                }
            // 流域共享一个按出口确定的核心词根和两个备用词根。优先复用已落地的核心。
            if (basin >= 0) {
                for (let k = 0; k < 3; k++) {
                    const root = roots[mix(c.seed ^ basin ^ Math.imul(k + 1, 65537)) % roots.length];
                    if (tryRoot(root, '流域')) return;
                }
            }
            // 留一部分旧称和祈愿名，避免整片地图只有四种通名。
            if (h % 3 !== 0)
                for (let k = 0; k < 12; k++) {
                    const slot = ((h >>> 12) + k) % 24;
                    if (tryRoot(roots[mix(localSeed + slot) % roots.length], '本地')) return;
                }
            remember(i);
        }
        for (const i of pending) assign(i, false);
        for (const i of border) assign(i, true);
    }
    function derive(c: Context) {
        const rows: { index: number; name: string; source: string; rule: string }[] = [];
        const W = c.width,
            sw = W / 2,
            km = c.cellKm / 2,
            wrap = (x: number) => ((x % W) + W) % W;
        const dx = (x: number) => wrap(x + W / 2) - W / 2;
        const radius = Math.max(1.6, 35 / km),
            bin = Math.max(4, Math.ceil(2 * radius));
        const nx = Math.ceil(W / bin),
            buckets = new Map<number, Segment[]>();
        function index(s: Segment) {
            const length = Math.max(Math.abs(dx(s.bx - s.ax)), Math.abs(s.by - s.ay));
            const steps = Math.max(1, Math.ceil(length / bin));
            let prev = -1;
            for (let k = 0; k <= steps; k++) {
                const key =
                    Math.floor((s.ay + ((s.by - s.ay) * k) / steps) / bin) * nx +
                    Math.floor(wrap(s.ax + (dx(s.bx - s.ax) * k) / steps) / bin);
                if (key === prev) continue;
                prev = key;
                const list = buckets.get(key) ?? [];
                list.push(s);
                buckets.set(key, list);
            }
        }
        const { pts, offs, stems } = c.rivers;
        for (const rn of c.names) {
            const st = rn.stem === undefined ? undefined : stems?.[rn.stem];
            if (!st || (!c.owns(rn.name, 'rivers') && !c.owns(rn.name.slice(0, -1), 'rivers'))) continue;
            const root = rn.name.replace(/(河|江|水|溪)$/, '');
            const ending = rn.tier === 0 ? '江' : (rn.km ?? 0) < 140 ? '溪' : rn.tier === 1 ? '河' : '水';
            const next = root + ending;
            if (allowed(next) && !c.used.has(next)) {
                rn.name = next;
                c.used.add(next);
            }
            for (const r of st.r) {
                for (let i = offs[r] + 1; i < offs[r + 1]; i++) {
                    const j = i * 7;
                    index({
                        ax: pts[j - 7],
                        ay: pts[j - 6],
                        bx: pts[j],
                        by: pts[j + 1],
                        root,
                        name: rn.name,
                        mountain: false,
                        mouth: r === st.r[0] && i === offs[r + 1] - 1 && ['ocean', 'lake', 'conf'].includes(st.mouth)
                    });
                }
            }
        }
        for (const l of c.labels) {
            if (!l.ridge || !['range', 'ridge', 'hills'].includes(l.type)) continue;
            const root = l.name.replace(/(山脉|丘陵|山|岭)$/, '');
            if (!c.owns(root + '山', 'mountains')) continue;
            const p = l.ridge;
            for (let i = 2; i < p.length; i += 2)
                index({
                    ax: p[i - 2],
                    ay: p[i - 1],
                    bx: p[i],
                    by: p[i + 1],
                    root,
                    name: l.name,
                    mountain: true,
                    mouth: false
                });
        }
        // 按实体限制派生次数，避免把“海岸”等地貌类别当成唯一地物。
        const freq = new Map<string, number>();
        const ties = new Map<string, number>();
        for (const [i, s] of c.sites.entries()) {
            const cell = s.cell;
            if (c.library(cell) !== id || s.creation != null || s.editX != null) continue;
            const h = mix(c.seed ^ Math.imul(cell + 1, 7919));
            const x = c.cities?.[i].x ?? s.fx ?? (cell % sw) * 2 + 1,
                y = c.cities?.[i].y ?? s.fy ?? Math.floor(cell / sw) * 2 + 1;
            const cos = Math.max(0.15, Math.cos((0.5 - y / (W / 2)) * Math.PI));
            const bx = Math.floor(wrap(x) / bin),
                by = Math.floor(y / bin);
            const candidates: Candidate[] = [];
            function offer(name: string, score: number, source: string, rule: string) {
                if (
                    !allowed(name) ||
                    c.used.has(name) ||
                    (!['海岸', '湖岸', '平原', '山地', '植被'].includes(rule) && (ties.get(source) ?? 0) >= 3)
                )
                    return;
                const tail = name.slice(-1);
                const penalty = Math.min(28, ((freq.get(tail) ?? 0) * 100) / Math.max(100, i));
                const jitter = mix(h ^ name.charCodeAt(0) ^ Math.imul(name.charCodeAt(name.length - 1), 83)) % 18;
                candidates.push({
                    name,
                    score: score + jitter - penalty - soundCost(name) - (name.length > 2 ? 10 : 0),
                    source,
                    rule
                });
            }
            // 地图 x 环绕，y 向南递增。只允许在近东西走向且投影落在段内时使用阴阳。
            const nearest = new Map<
                boolean,
                { s: Segment; d: number; dy: number; horizontal: boolean; mouth: boolean }
            >();
            const reach = Math.ceil((2 * radius) / (cos * bin)) + 1;
            for (let a = -reach; a <= reach; a++)
                for (let b = -2; b <= 2; b++) {
                    for (const seg of buckets.get((by + b) * nx + ((((bx + a) % nx) + nx) % nx)) ?? []) {
                        const u = dx(seg.bx - seg.ax) * cos,
                            v = seg.by - seg.ay;
                        const ax = dx(x - seg.ax) * cos,
                            ay = y - seg.ay;
                        const t = Math.max(0, Math.min(1, (ax * u + ay * v) / (u * u + v * v || 1)));
                        const dy = ay - t * v,
                            d = Math.hypot(ax - u * t, dy);
                        if (d > radius * (seg.mountain ? 2 : 1) || d >= (nearest.get(seg.mountain)?.d ?? Infinity))
                            continue;
                        nearest.set(seg.mountain, {
                            s: seg,
                            d,
                            dy,
                            horizontal:
                                Math.abs(u) > Math.abs(v) &&
                                Math.abs(dy) > 0.12 &&
                                Math.abs(dy) > 0.65 * d &&
                                t > 0 &&
                                t < 1,
                            mouth: seg.mouth && Math.hypot(ax - u, ay - v) < radius
                        });
                    }
                }
            for (const { s: seg, dy, horizontal, mouth } of nearest.values()) {
                const { root, name, mountain } = seg;
                const sunny = mountain ? dy > 0 : dy < 0;
                if (horizontal) offer(root + (sunny ? '阳' : '阴'), 94, name, mountain ? '山侧' : '河岸');
                if (mountain) {
                    if (Math.abs(dy) > 0.4) offer(root + (dy < 0 ? '北' : '南'), 79, name, '山旁');
                } else {
                    if (mouth) offer(root + '口', 108, name, '河口');
                    offer('临' + root, 76, name, '近河');
                    offer(root + '浦', 72, name, '滨水');
                    if (Math.abs(dy) > 0.45) offer(root + (dy < 0 ? '北' : '南'), 70, name, '水旁');
                }
            }
            const pool = c.roots?.length ? c.roots : bases;
            const base = pool[h % pool.length];
            const terrainRoot = nature[h % nature.length];
            const low = c.slope[cell] < 0.036 && c.elevation[cell] < 600;
            const steep = c.slope[cell] > 0.07 && c.elevation[cell] > 200;
            if (c.shore[cell]) {
                const lake = c.lakes.get(cell);
                if (lake) offer('临' + lake.slice(0, -1), 91, lake, '湖滨');
                offer(base + '浦', 64, '湖岸', '湖岸');
                offer(terrainRoot + '滨', 60, '湖岸', '湖岸');
            }
            if (c.coast[cell]) {
                offer(base + '滨', 62, '海岸', '海岸');
                offer('望' + base, 45, '海岸', '海岸');
                if (['port', 'island-port'].includes(s.type)) {
                    offer(terrainRoot + '港', 73, '海岸', '海岸');
                    offer(base + '埠', 68, '海岸', '海岸');
                }
            }
            if (low) {
                offer(base + '原', 51, '平原', '平原');
                offer(terrainRoot + '甸', 46, '平原', '平原');
                offer('平' + base, 42, '平原', '平原');
            }
            if (steep) {
                offer(base + '坂', 54, '山地', '山地');
                offer(terrainRoot + '坡', 47, '山地', '山地');
            }
            if ([2, 4, 5, 10, 11, 13].includes(c.biome[cell])) offer(base + '林', 44, '林地', '植被');
            if ([3, 9].includes(c.biome[cell])) offer(base + '野', 44, '草地', '植被');
            const best = candidates.sort((a, b) => b.score - a.score)[0];
            if (!best || best.score < 36 + (mix(h) % 46)) continue;
            s.name = best.name;
            if (c.cities) c.cities[i].name = s.name;
            c.used.add(s.name);
            ties.set(best.source, (ties.get(best.source) ?? 0) + 1);
            freq.set(s.name.slice(-1), (freq.get(s.name.slice(-1)) ?? 0) + 1);
            if (c.origins) c.origins[i] = [best.rule, best.source];
            rows.push({ index: i, name: s.name, source: best.source, rule: best.rule });
        }
        if (c.tradition) regionalNames(c, c.tradition, new Set(rows.map((row) => row.index)));
        for (const p of c.provinces ?? []) {
            const seat = c.sites[p.seat];
            if (!seat || c.library(seat.cell) !== id || !c.owns(p.name, 'provinces')) continue;
            const base = seat.name.replace(/[邑城]$/, '') || seat.name;
            for (const end of ['郡', '州']) {
                const name = base + end;
                if (!allowed(name) || c.used.has(name)) continue;
                p.name = name;
                c.used.add(name);
                break;
            }
        }
        return rows;
    }
    // 词源只保存可复核的来源。显示文本在时间线展开时生成。
    type Origin = [string, string, number?];
    interface HistoricPlace {
        name: string;
        idx: number;
        x: number;
        y: number;
        r: number;
        founded: number;
        ruined: number | null;
        origin?: Origin;
        legacy?: [number, number, number];
        continued?: boolean;
    }
    type Entry = [number, string, string, number];
    interface PlaceState {
        object: HistoricPlace;
        names: Entry[];
        key: string | null;
        lastOwner?: number;
        localKey?: string;
        locked?: boolean;
    }
    // 废城必须先消亡，再有同区聚落成立。按建城时间认领，一处遗址至多延续一次。
    function ruins(cities: HistoricPlace[], width: number, cellKm: number) {
        const lost = new Map<number, HistoricPlace[]>();
        for (const city of cities)
            if (city.ruined != null && city.r > 0 && !city.continued) {
                const list = lost.get(city.r) ?? [];
                list.push(city);
                lost.set(city.r, list);
            }
        return (city: HistoricPlace, year: number, used: Set<string>) => {
            const list = lost.get(city.r);
            if (!list || city.ruined != null) return;
            let nearest = -1,
                distance = Infinity;
            for (const [i, old] of list.entries()) {
                if (!old.origin || old.ruined == null || old.ruined > year || year - old.ruined > 300) continue;
                const dx = Math.abs(old.x - city.x);
                const d = Math.hypot(
                    Math.min(dx, width - dx) * Math.cos(Math.PI * ((city.y + old.y) / width - 0.5)),
                    old.y - city.y
                );
                if (d < distance && d <= Math.max(2, 160 / cellKm)) {
                    nearest = i;
                    distance = d;
                }
            }
            if (nearest < 0) return;
            const old = list[nearest],
                rebuild = distance <= 1;
            const name = rebuild ? old.name : '新' + old.name;
            if (!allowed(name) || (!rebuild && (used.has(name) || old.name.startsWith('新')))) return;
            list.splice(nearest, 1);
            old.continued = true;
            used.add(name);
            city.origin = [rebuild ? '复建' : '迁建', old.name, old.ruined ?? year];
            return name;
        };
    }

    // 只由已有的易主、统治文化变化事件触发。专用散列不推进历史随机流。
    function evolution(seed: number, cities: HistoricPlace[], width: number, cellKm: number) {
        const inherit = ruins(cities, width, cellKm);
        return function advance(
            state: PlaceState,
            year: number,
            owner: number,
            key: string,
            local: boolean,
            dynasty: boolean,
            initial: string | undefined,
            origin: Origin | undefined,
            manual: boolean,
            used: Set<string>,
            draw: () => string
        ) {
            const city = state.object,
                names = state.names;
            const previous = state.lastOwner ?? -1;
            state.lastOwner = owner;
            if (!names.length) {
                state.locked = manual;
                if (local) state.localKey = key;
                const inherited = local && !manual ? inherit(city, year, used) : undefined;
                const name = inherited ?? (local || manual ? initial : undefined) ?? draw();
                if (!inherited && (local || manual))
                    city.origin = manual ? ['手工', ''] : initial && origin ? origin : ['词库', ''];
                names.push([
                    year,
                    name,
                    inherited ? (city.origin?.[0] === '复建' ? 'rebuild' : 'move') : 'found',
                    owner
                ]);
                city.name = name;
                state.key = key;
                return;
            }
            if (state.locked || owner < 0) return;
            const changed = previous >= 0 && previous !== owner;
            const foreign = state.key !== key;
            if (!foreign && !changed) return;
            state.key = key;
            const last = names[names.length - 1];
            const roll = mix(
                seed ^ Math.imul(city.idx + 1, 7919) ^ Math.imul(owner + 1, 65537) ^ Math.round(year * 12)
            );
            // 本土改朝、异文化入主与普通易主的改名机会不同。短期反复争夺保留原名。
            const canRename =
                year - last[0] >= 60 && (foreign ? roll % 4 === 0 : dynasty ? roll % 6 === 0 : roll % 160 === 0);
            if (!canRename) {
                if (changed) {
                    if (!city.legacy) city.legacy = [year, owner, 1];
                    else city.legacy[2]++;
                }
                return;
            }
            let name: string, why: string;
            if (local && initial && last[1] !== initial && key === state.localKey && (foreign || dynasty)) {
                name = initial;
                why = 'restore';
            } else {
                name = draw();
                why = dynasty ? 'dynasty' : foreign ? 'alien' : 'transfer';
            }
            if (name === last[1]) return;
            names.push([year, name, why, owner]);
            city.name = name;
        };
    }
    // 供表音语系在跨语接触时读取汉名近似音形（无声调拼音拼合）。
    function romanize(name: string): string {
        const parts: string[] = [];
        for (const ch of name) {
            const p = sounds.get(ch);
            if (p) parts.push(p.slice(0, -1));
        }
        return parts.join('');
    }
    const hybridEndings = ['城', '邑', '堡', '津', '镇'];
    // 跨语接触：保留异域旧根，按确定性掷骰选择保留、半音半意（叠挂汉式通名）或短音节音译。
    function adapt(source: ToponymyContactSource, roll: number): ToponymyContactResult | undefined {
        const bucket = Math.abs(roll) % 10;
        if (bucket < 2) {
            return { name: source.name, strategy: 'retain', source: source.name };
        }
        const core = source.name.slice(0, Math.min(2, source.name.length));
        if (core.length < 2) return undefined;
        if (bucket < 7) {
            const end = hybridEndings[Math.abs(roll >>> 3) % hybridEndings.length];
            const name = core + end;
            if (allowed(name)) return { name, strategy: 'hybrid', source: source.name };
        }
        if (allowed(core)) {
            return { name: core, strategy: 'transliterate', source: source.name };
        }
        return undefined;
    }
    // 姓氏冠名的通名仅供跨库查音，不改变既有地名候选池的排序与转写。
    const dedicationSounds = new Map<string, string>([
        ['家', 'jia1'],
        ['庄', 'zhuang1'],
        ['集', 'ji2'],
        ['堡', 'bao3'],
        ['氏', 'shi4']
    ]);
    const api = {
        reading: (glyph: string) => sounds.get(glyph) ?? dedicationSounds.get(glyph),
        id,
        mode: 'logographic' as const,
        derive,
        allowed,
        variant,
        soundCost,
        districts,
        evolution,
        ruins,
        romanize,
        adapt
    };
    G.HanToponymy = api;
    G.Toponymy?.register({
        id,
        mode: 'logographic',
        allowed,
        soundCost,
        romanize,
        adapt,
        variant,
        derive: (ctx: unknown) => derive(ctx as Parameters<typeof derive>[0]),
        districts: (ctx: unknown, tradition: unknown) =>
            districts(ctx as Parameters<typeof districts>[0], tradition as Parameters<typeof districts>[1]),
        ruins: (cities, width, cellKm) => {
            const fn = ruins(cities as HistoricPlace[], width, cellKm);
            return (city, year, used) => fn(city as HistoricPlace, year, used);
        },
        evolution: (seed, cities, width, cellKm) => {
            const fn = evolution(seed, cities as HistoricPlace[], width, cellKm);
            return (state, year, owner, key, local, dynasty, initial, origin, manual, used, draw) =>
                fn(state as PlaceState, year, owner, key, local, dynasty, initial, origin, manual, used, draw);
        }
    });
})(globalThis);
