'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const data = require('../src/society/han-person-names.json');
const g = vm.createContext({});
g.self = g;
for (const file of [
    'libraries',
    'toponymy',
    'han-toponymy',
    'anthroponymy',
    'culture-ext',
    'history/date',
    'history/polity',
    'life'
]) {
    vm.runInContext(fs.readFileSync(path.resolve(__dirname, '../site/engine/core/' + file + '.js'), 'utf8'), g, {
        filename: file
    });
}
const lib = g.CULTURE_LIBRARIES.find((l) => l.id === 'han-classical');
const draw = (options) => g.Anthroponymy.draw(lib, { histV: 9, seed: 'p1', ...options });
const sound = new Map();
function words(row, compound = false) {
    return row.split(/\s+/).map((token) => {
        const matches = [...token.matchAll(/(\p{Script=Han})([a-z]+[1-5])/gu)];
        assert.ok(matches.length === 1 || (compound && matches.length === 2), token);
        assert.equal(matches.map((m) => m[0]).join(''), token);
        for (const [, ch, reading] of matches) {
            if (sound.has(ch)) assert.equal(sound.get(ch), reading, ch);
            sound.set(ch, reading);
        }
        return matches.map((m) => m[1]).join('');
    });
}
const unique = (a) => assert.equal(new Set(a).size, a.length, a.join(' '));
test('词库逐字有音，复姓边界明确，词组配对且谱字不重复', () => {
    assert.ok(!('define_HAN_PERSON_NAMES_default' in g));
    const surnames = data.surnames.flatMap((row) => words(row, true));
    unique(surnames);
    assert.ok(surnames.length >= 32);
    words(data.houseReadings);
    const domains = words(data.domainReadings);
    unique(domains);
    assert.ok(domains.every((ch) => !surnames.includes(ch)));
    assert.deepEqual(Object.keys(data.groups).sort(), Object.keys(data.prefixes).sort());
    for (const row of Object.values(data.prefixes)) unique(words(row));
    const ends = Object.values(data.groups).flatMap((row) => words(row));
    assert.ok(ends.length >= 90);
    unique(ends);
    const marks = data.verses.flatMap((row) => words(row));
    unique(marks);
    assert.ok(!marks.some((ch) => ends.includes(ch)));
    for (const surname of surnames) assert.equal(g.Life.customName(surname + '甲').surname, surname);

    const rule = require('../src/society/historical-name-rules.json')['han-classical'];
    for (const ch of rule.surnames) {
        assert.ok(sound.has(ch), '封地姓氏缺音 ' + ch);
        for (const mark of marks) {
            if (sound.get(ch).slice(0, -1) === sound.get(mark).slice(0, -1))
                assert.equal(g.Anthroponymy.allowsHanJoin(ch, mark, 'person'), false, ch + mark);
        }
        for (const end of rule.townEndings) {
            const same = sound.get(ch).slice(0, -1) === g.HanToponymy.reading(end[0]).slice(0, -1);
            assert.equal(g.Anthroponymy.allowsHanJoin(ch, end, 'town'), !same, ch + end);
        }
    }
    for (const ch of rule.townEndings.join('')) assert.ok(g.HanToponymy.reading(ch), '地名后缀缺音 ' + ch);
    const differences = {};
    for (const [ch, person] of sound) {
        const town = g.HanToponymy.reading(ch);
        if (town && town !== person) differences[ch] = [person, town];
    }
    assert.deepEqual(differences, { 郗: ['xi1', 'chi1'], 阆: ['lang4', 'lang2'], 燕: ['yan1', 'yan4'] });
});

test('跨库按用途取音，复姓比较末字，手填姓名保持原样', () => {
    const join = g.Anthroponymy.allowsHanJoin;
    assert.equal(join('洪', '弘涉', 'person'), false);
    assert.equal(join('樊', '范咏', 'person'), false);
    assert.equal(join('司马', '麻良', 'person'), false);
    assert.equal(join('河', '和', 'person'), false);
    assert.equal(join('希', '郗', 'person'), false);
    assert.equal(join('希', '郗', 'town'), true);
    assert.equal(join('史', '氏里', 'town'), false);
    assert.equal(join('贾', '家庄', 'town'), false);
    assert.equal(join('贾', '氏里', 'town'), true);
    assert.equal(g.Life.customName('洪弘涉').full, '洪弘涉');
});

test('独立种子可复现，规避叠字、跨声调同音、禁配和家中重名', () => {
    const used = new Set();
    for (let i = 0; i < 600; i++) {
        const req = { seed: String(i), used };
        const result = draw(req);
        assert.deepEqual(draw(req), result);
        const { surname, given, full } = result;
        assert.equal(full, surname + given);
        assert.ok(!used.has(full) && !data.avoid.includes(given) && !data.avoid.includes(full));
        assert.ok(![...given].some((c) => surname.includes(c)));
        for (let j = surname.length; j < full.length; j++)
            assert.notEqual(sound.get(full[j - 1]).slice(0, -1), sound.get(full[j]).slice(0, -1), full);
        used.add(full);
    }
    assert.ok([...used].some((n) => n.length === 2));
    assert.ok([...used].some((n) => n.length === 4));
});

test('性别与家庭背景只调整权重，保留跨组用字', () => {
    function count(group, options) {
        const ends = words(data.groups[group]);
        return Array.from({ length: 800 }, (_, i) => draw({ seed: 's' + i, ...options })).filter((n) =>
            ends.includes(n.given.at(-1))
        ).length;
    }
    const m = count('grace', { sex: '男' });
    const learned = count('farm', { background: 'learned' });
    assert.ok(m > 0 && count('grace', { sex: '女' }) > 1.5 * m);
    assert.ok(learned > 0 && count('farm', { background: 'labor' }) > 1.5 * learned);
});

test('旧规则、用户人名表、其他文化保持旧路径', () => {
    assert.equal(draw({ histV: 8 }), undefined);
    for (const other of [
        { ...lib, x: { people: { given: ['甲'] } } },
        { id: 'realistic-00' },
        { id: 'phono-steppe' },
        null
    ])
        assert.equal(g.Anthroponymy.draw(other, { histV: 9, seed: '123' }), undefined);
});

test('汉语五档姓氏权重覆盖全库，复姓仍能抽到，旧重放保留排辈方式', () => {
    const rules = require('../src/society/han-surname-rules.json');
    const pool = data.surnames.flatMap((row) => words(row, true));
    const listed = [...(rules.common + rules.local + rules.rare)];
    unique(listed);
    assert.ok(listed.every((s) => pool.includes(s)));
    const counts = { common: 0, regular: 0, local: 0, rare: 0, compound: 0 };
    const seen = new Set();
    const size = 12000;
    for (let i = 0; i < size; i++) {
        const seed = 'han/weights/' + i;
        const { surname } = draw({ histV: 12, seed });
        seen.add(surname);
        const tier = surname.length > 1 ? 'compound' :
            ['common', 'local', 'rare'].find((key) => rules[key].includes(surname)) ?? 'regular';
        counts[tier]++;
    }
    assert.deepEqual(seen, new Set(pool));
    for (const [tier, n] of Object.entries(counts))
        assert.ok(Math.abs((n / size) * 100 - rules.weights[tier]) < 1.5, tier + n);
    const old = { lineage: 'old', surname: '夏侯' };
    assert.deepEqual(draw({ ...old, histV: 11 }), draw({ ...old, histV: 9 }));
});

test('按家系固定单名、普通双名或字辈，手填谱字与宗室优先，同胞避重', () => {
    const styles = new Set();
    for (let i = 0; i < 120; i++) {
        const lineage = 'line/' + i;
        const used = new Set();
        const req = { histV: 12, surname: '司马', lineage, background: 'labor', generation: 1 };
        const names = Array.from({ length: 6 }, (_, j) => {
            const n = draw({ ...req, seed: lineage + '/' + j, used, ancestors: ['安宁'] });
            assert.ok(!/[安宁]/.test(n.given));
            used.add(n.full);
            return n.given;
        });
        assert.equal(used.size, names.length);
        assert.ok(names.every((s) => s.length === names[0].length));
        styles.add(names[0].length === 1 ? 'single' : names.every((s) => s[0] === names[0][0]) ? 'verse' : 'double');
        assert.equal(draw({ ...req, anchor: '承', ancestors: ['承安'] }).given[0], '守');
        const court = { ...req, background: 'court' };
        const a = draw(court);
        assert.equal(a.given.length, 2);
        assert.equal(draw({ ...court, seed: 'sibling' }).given[0], a.given[0]);
    }
    assert.equal(styles.size, 3);
});

test('语义和带调谐音按种子低概率保留，王朝改姓也检查，手填和音律硬约束不受影响', () => {
    const join = g.Anthroponymy.allowsHanJoin;
    const constraints = require('../src/society/han-name-constraints.json');
    unique(constraints.groups.flatMap((row) => row.words));
    unique(constraints.groups.flatMap((row) => row.sounds));
    for (const group of constraints.groups) {
        assert.ok(group.retain > 0 && group.retain < 100);
        for (const sound of group.sounds) assert.match(sound, /^[a-z]+[1-5]( [a-z]+[1-5])+$/);
    }
    for (const [surname, given, rate] of [
        ['江', '图书', 30], ['许', '化学', 10], ['顾', '虚荣', 5], ['顾', '性福', 1], ['顾', '性玉', 1]
    ]) {
        const size = 10000;
        let hits = 0;
        for (let i = 0; i < size; i++) {
            const seed = 'estate-' + i;
            if (join(surname, given, 'person', seed)) hits++;
        }
        const expected = size * rate * constraints.backgroundScale.court / 100;
        assert.ok(hits > 0 && Math.abs(hits - expected) < 5 * Math.sqrt(expected), given + hits);
    }
    assert.equal(join('洪', '弘涉', 'person', 'estate'), false);
    assert.equal(g.Life.customName('顾性福').full, '顾性福');
    assert.equal(join('顾', '清和', 'person', 'estate'), true);
});

test('普通取名即使反复抽到同一谐音也只判一次，各阶层都保留非零机会', () => {
    // 故意让辈字后只剩「福」可用。被抑制时退回单名，借此单独统计候选放行率。
    const blocked = Object.values(data.groups).flatMap((row) => words(row)).filter((ch) => ch !== '福');
    const request = { histV: 12, surname: '顾', lineage: 'probe', anchor: '性', ancestors: blocked };
    const totals = ['labor', 'craft', 'trade', 'learned', 'court'].map((background) => {
        let total = 0;
        for (let i = 0; i < 1000; i++) {
            const options = { ...request, background, seed: 'retain/' + i };
            const n = draw(options);
            assert.ok(n.full === '顾福' || n.full === '顾性福');
            if (n.full === '顾性福') {
                assert.equal(draw(options).full, n.full);
                total++;
            }
        }
        return total;
    });
    const [labor, craft, trade, learned, court] = totals;
    assert.ok(labor < 40 && labor > craft && craft === trade && trade >= learned && learned >= court && court > 0,
        totals.join(','));
});

test('同胞同辈，手工名占用谱字时整代跳过，复姓保留，家族分支独立', () => {
    const req = { lineage: 'branch-1', surname: '司马', generation: 1 };
    const mark = draw(req).given[0];
    const used = new Set();
    const siblings = Array.from({ length: 12 }, (_, i) => {
        const n = draw({ ...req, used, ancestors: [mark + '安', '怀礼'], seed: 'child-' + i });
        used.add(n.full);
        assert.equal(n.surname, '司马');
        assert.ok(![...n.given].some((c) => (mark + '安怀礼').includes(c)));
        return n.given[0];
    });
    assert.equal(used.size, 12);
    assert.equal(new Set(siblings).size, 1);
    assert.notEqual(draw({ ...req, generation: 0 }).given[0], mark);
    assert.ok(
        Array.from({ length: 10 }, (_, i) => draw({ ...req, lineage: 'branch-' + i })).some((n) => n.given[0] !== mark)
    );
});

test('手工辈字定位上下代，不受家庭随机起点干扰', () => {
    for (let i = 0; i < 30; i++) {
        const req = { lineage: 'manual-' + i, surname: '司马', anchor: '承', ancestors: ['承安'] };
        assert.equal(draw({ ...req, generation: -1 }).given[0], '景');
        assert.equal(draw({ ...req, generation: 1 }).given[0], '守');
        assert.equal(draw({ ...req, ancestors: ['承安', '守正'], generation: 1 }).given[0], '道');
    }
});

test('同支按亲缘进辈，幼孙跨两代，禅让按父子处理，改朝换姓，保留庙号及末帝', () => {
    const accessions = [
        'found',
        'brother',
        'cousin',
        'son',
        'nephew',
        'abdicated',
        'grandson',
        'regency',
        'regency',
        'coup'
    ];
    const q = {
        id: 7,
        houses: [
            [0, '裴'],
            [90, '陶']
        ],
        rulers: accessions.map((why, i) => [
            10 * i,
            (i === 0 ? '太祖 ' : i === 9 ? '末帝 ' : '') + '旧名',
            '王',
            i === 9 ? 1 : 0,
            0,
            '名',
            why
        ])
    };
    g.Anthroponymy.rulers(q, () => lib, 9, 137, new Set([7]));
    const generations = [0, 0, 0, 1, 2, 3, 5, 7, 8, 0];
    for (const [i, row] of q.rulers.entries()) {
        const surname = q.houses[row[3]][1];
        const mark = draw({ surname, lineage: '137/house/7/' + row[3], generation: generations[i] }).given[0];
        assert.equal(row[5][0], mark);
        assert.ok(row[1].endsWith(surname + row[5]));
    }
    unique(q.rulers.slice(0, 9).map((r) => r[5].at(-1)));
    assert.match(q.rulers[0][1], /^太祖 裴/);
    assert.match(q.rulers.at(-1)[1], /^末帝 陶/);
});

test('真实世系接入前后，任期、继位、结局和下一次历史随机数一致', () => {
    function run(histV) {
        const q = {
            id: 2,
            born: 0,
            died: 500,
            civ: 0,
            rulingCulture: [[0, 0]],
            dyn: [],
            lin: 0,
            parents: [],
            children: [],
            houses: [[0, '裴']]
        };
        const rnd = g.Life.random('court');
        g.HistoryPolity.buildDynastyRulers(q, {
            histV,
            seed: 65,
            CE: g.CultureExt,
            libAt: () => lib,
            rnd,
            end: 500,
            govKey: () => 'king',
            formAt: () => 'kingdom',
            religions: [],
            regCount: new Map(),
            firstOf: new Map()
        });
        return { rows: q.rulers, next: rnd() };
    }
    const old = run(8),
        now = run(9);
    assert.equal(now.next, old.next);
    assert.notEqual(now.rows[0][1], old.rows[0][1]);
    assert.deepEqual(now, run(9));
    const events = (rows) =>
        rows.map(([year, , title, house, culture, , ...life]) => [year, title, house, culture, ...life]);
    assert.deepEqual(events(now.rows), events(old.rows));
    assert.ok(now.rows.every((r) => r[5].length === 2 && r[1].endsWith('裴' + r[5])));
});

test('谱序复用保持换朝、同姓分支和跨版本谐音筛选的逐人结果', () => {
    // e4d2530 的原始序列。第三支与第一支同姓，现行规则还会筛选“范统”。
    const accessions = [
        'found', 'brother', 'cousin', 'son', 'grandson', 'nephew', 'regency',
        'son', 'son', 'brother', 'grandson', 'abdicated', 'son'
    ];
    function sequence(histV) {
        const q = {
            id: 17,
            houses: [
                [0, '范'],
                [55, '司马'],
                [88, '范']
            ],
            rulers: accessions.map((why, i) => [i * 11, '旧名', '王', i < 5 ? 0 : i < 8 ? 1 : 2, 0, '名', why])
        };
        g.Anthroponymy.rulers(q, () => lib, histV, 14);
        return q.rulers.map((row) => row[1]).join(' ');
    }
    const legacy = '范存靖 范存庚 范存义 范真璟 范远寅 司马履健 司马坦松 司马怀友 范望华 范望龄 范统霆 范绵忠 范祚儒';
    const current = legacy.replace('范统霆', '范统玳');
    assert.equal(sequence(9), legacy);
    assert.equal(sequence(12), current);
    assert.equal(sequence(9), legacy);
});

test('借用地名读音的手填姓随当前词库重算谱序', () => {
    const request = {
        seed: 'probe',
        surname: '龘',
        lineage: 'line',
        background: 'court',
        anchor: '景',
        histV: 12,
        generation: 0
    };
    const prior = g.HanToponymy;
    try {
        g.HanToponymy = undefined;
        assert.equal(draw(request).given, '景椿');
        g.HanToponymy = { reading: () => 'jing3' };
        assert.equal(draw(request).given, '才椿');
        g.HanToponymy.reading = () => 'cheng2';
        assert.equal(draw(request).given, '景椿');
    } finally {
        g.HanToponymy = prior;
    }
});
