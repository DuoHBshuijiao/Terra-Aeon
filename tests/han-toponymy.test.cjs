'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function engine() {
    const g = vm.createContext({});
    g.self = g;
    const load = (name) =>
        vm.runInContext(fs.readFileSync(path.resolve(__dirname, '../site/engine/core/' + name + '.js'), 'utf8'), g, {
            filename: name
        });
    load('libraries');
    const original = g.CULTURE_LIBRARIES.map((l) => l.id);
    load('toponymy');
    load('han-toponymy');
    for (const file of ['culture-ext', 'naming', 'human-rules']) load(file);
    return { g, original };
}
const { g, original } = engine();
const han = g.HanToponymy;

test('双字专名跨声调避同音，同韵同调和连续上声只降权', () => {
    for (const word of ['永涌', '承成', '栗里', '嶷邑', '澄成', '沂邑', '鸢原', '鹤和', '临麟', '金鹤河']) {
        assert.equal(han.soundCost(word), Infinity, word);
        assert.equal(han.allowed(word), false);
    }
    for (const word of ['苍桑', '柳里']) {
        assert.ok(han.soundCost(word) > 0);
        assert.ok(han.allowed(word));
    }
    assert.equal(han.soundCost('棠阳'), 0);
    assert.equal(han.soundCost('𠮷里'), 0);
});

test('山水专名分组构词，换通名不复用同一专名，大地图仍有足够双字城名', () => {
    for (const level of ['light', 'medium', 'deep']) {
        const { cities, rivers, mountains } = han.variant(level).n;
        assert.ok(cities.length >= 4000);
        assert.ok(cities.every((w) => w.length <= 2 && !/[鹤鸥鹄麟雁][圃田]/.test(w)));
        assert.ok(cities.some((w) => /^[怀尚秉][德贤文]$/.test(w)));
        assert.ok(cities.filter((w) => /^[安绥宁定永嘉长丰]/.test(w)).length < cities.length / 10);
        assert.equal(new Set(rivers.map((w) => w.slice(0, -1))).size, 520);
        assert.equal(mountains.length, 400);
        assert.ok(rivers.some((w) => /[蒲苇荻菱荷莲柳][洲汀渚潭津浦湾]/.test(w)));
        assert.ok(mountains.some((w) => /[松柏梧桐竹][岩崖台门屏峰岫谷]/.test(w)));
        assert.ok(!rivers.some((w) => /^(潢宽|棣汾|鄢琅|邹澶|叠涿)/.test(w)));
    }
});

test('架空古典默认启用，旧版保留原写实库顺序', () => {
    assert.deepEqual(
        g.NameGen.libraries({ histV: 9 }).map((l) => l.id),
        original
    );
    assert.deepEqual([...g.NameGen.builtinIds()], [han.id]);
    const [real] = g.NameGen.libraries({ cultureSelection: ['realistic-00'] });
    assert.equal(g.NameGen.drawer(new Set(), () => 0)(real, 'cities'), '洛阳');
    const [lib] = g.NameGen.libraries({ cultureSelection: [han.id] });
    assert.equal(lib.label, '汉语架空古典');
    const sizes = new Set();
    for (const level of ['light', 'medium', 'deep']) {
        const frozen = JSON.parse(
            JSON.stringify({ ...g.CULTURE_LIBRARIES.find((l) => l.id === han.id), ...han.variant(level) })
        );
        g.HumanRules.validateLibrary(frozen, 'culture');
        const [restored] = g.NameGen.libraries({ cultureSelection: [], customLibraries: [frozen] });
        sizes.add(restored.c.roots.length);
        for (const list of Object.values(restored.n)) {
            assert.equal(new Set(list).size, list.length);
            assert.ok(list.every(han.allowed), level + ': ' + list.filter((n) => !han.allowed(n)).join(','));
        }
    }
    assert.equal(sizes.size, 3);
    for (const name of ['洛阳郡', '杭州', '长安城', '黄河', '青青']) assert.equal(han.allowed(name), false);
});

function context({ x = 48, y = 24, ax = 43, bx = 53, ay = 25, by = 25, mountain = false } = {}) {
    return {
        seed: 137,
        width: 100,
        cellKm: 40,
        library: () => han.id,
        owns: () => true,
        sites: [{ cell: 0, type: 'market', name: '舒邑', fx: x, fy: y }],
        cities: [{ x, y, name: '舒邑' }],
        provinces: [{ name: '故郡', seat: 0 }],
        coast: [0],
        shore: [0],
        slope: [0.05],
        elevation: [700],
        biome: [0],
        lakes: new Map(),
        used: new Set(['舒邑', '故郡', '弦山', '棠水']),
        labels: mountain ? [{ type: 'range', ridge: [ax, ay, bx, by], name: '弦山脉' }] : [],
        names: mountain ? [] : [{ name: '棠水', stem: 0, tier: 2, km: 210 }],
        rivers: {
            stems: [{ mouth: 'sink', r: [0] }],
            offs: [0, 2],
            pts: [ax, ay, 0, 0, 0, 0, 0, bx, by, 0, 0, 0, 0, 0]
        }
    };
}

test('河流北岸、南岸和山脊南北的阴阳相反，治所名同步写回', () => {
    for (const [mountain, y, want] of [
        [false, 24, '棠阳'],
        [false, 26, '棠阴'],
        [true, 24, '弦阴'],
        [true, 26, '弦阳']
    ]) {
        const c = context({ mountain, y });
        const rows = han.derive(c);
        assert.equal(rows[0].name, want);
        assert.equal(c.sites[0].name, want);
        assert.equal(c.cities[0].name, want);
        assert.equal(c.provinces[0].name, want + '郡');
        assert(c.used.has(want));
        assert.deepEqual(han.derive(context({ mountain, y })), rows);
    }
});

test('经度接缝、南北向河道、落在水面和投影超出端点', () => {
    assert.equal(han.derive(context({ ax: 98, bx: 2, x: 0 }))[0].name, '棠阳');
    for (const opts of [{ ax: 47, bx: 47, ay: 20, by: 30 }, { y: 25 }, { x: 42 }]) {
        const c = context(opts);
        han.derive(c);
        assert.doesNotMatch(c.cities[0].name, /[阴阳]$/);
    }
});

test('只在真实河口、湖岸和相应文化上派生，保留手工地名', () => {
    const mouth = context({ x: 52.8 });
    mouth.rivers.stems[0].mouth = 'conf';
    assert.equal(han.derive(mouth)[0].name, '棠口');
    const lake = context({ x: 70 });
    lake.lakes.set(0, '曲汀湖');
    lake.shore[0] = 1;
    assert.equal(han.derive(lake)[0].name, '临曲汀');
    for (const change of [
        (c) => (c.library = () => 'realistic-00'),
        (c) => (c.owns = () => false),
        (c) => (c.sites[0].creation = 0),
        (c) => (c.sites[0].editX = 0)
    ]) {
        const c = context();
        change(c);
        han.derive(c);
        assert.equal(c.cities[0].name, '舒邑');
    }
    const c = context();
    c.used.add('棠阳');
    han.derive(c);
    assert.notEqual(c.cities[0].name, '棠阳');
});

test('历史新城直接调用 make 时尊重冻结词表、已用名和字数限制', () => {
    const lib = { id: han.id, ...han.variant('medium'), n: { cities: ['栗里', '棠亭', '秉文', '弦'] } };
    const used = new Set(['棠亭']);
    assert.equal(
        g.NameGen.make(lib, 'city', used, () => 0),
        '秉文'
    );
    assert.ok(used.has('秉文'));
    assert.equal(
        g.NameGen.make(lib, 'city', used, () => 0, { maxLen: 1 }),
        '弦'
    );
});

function regionalWorld(seed = 137) {
    const c = context();
    c.seed = seed;
    const n = 96;
    c.width = 32;
    c.land = new Uint8Array(n).fill(1);
    c.elevation = new Float32Array(n).fill(700);
    c.slope = new Float32Array(n).fill(0.05);
    c.names = [];
    c.provinces = [];
    c.sites = Array.from({ length: n }, (_, cell) => ({ cell, name: '原名' + cell, type: 'market' }));
    c.cities = c.sites.map((s) => ({ x: (s.cell % 16) * 2 + 1, y: Math.floor(s.cell / 16) * 2 + 1, name: s.name }));
    c.used = new Set(c.sites.map((s) => s.name));
    const lib = han.variant('medium');
    c.roots = lib.c.roots;
    c.tradition = {
        land: c.land,
        language: Uint8Array.from(c.sites, (s) => (s.cell % 16 < 8 ? 1 : 2)),
        basin: new Int32Array(n).fill(-1),
        cities: lib.n.cities
    };
    c.records = [];
    c.onRegional = (r) => c.records.push(r);
    return c;
}

test('同语低地被连续高山分开，山口重新连通，借词不越海或穿过高山', () => {
    const c = regionalWorld();
    const t = c.tradition;
    t.language.fill(1);
    for (let i = 0; i < t.land.length; i += 16) {
        t.land[i] = 0;
        c.elevation[i + 8] = 3000;
    }
    let grid = han.districts(c, t);
    assert.notEqual(grid.zone[7], grid.zone[9]);
    assert.equal(grid.contacts(7).length, 0);
    assert.equal(grid.contacts(1).length, 0);
    c.elevation[8] = 750;
    grid = han.districts(c, t);
    assert.equal(grid.zone[7], grid.zone[9]);
    t.language[8] = 2;
    grid = han.districts(c, t);
    assert.notEqual(grid.zone[7], grid.zone[9]);
    assert.ok(grid.contacts(7).includes(grid.zone[8]));
    assert.ok(!grid.contacts(5).includes(grid.zone[8]));
    t.land[0] = 1;
    assert.equal(han.districts(c, t).zone[7], han.districts(c, t).zone[9]);
});
test('流域共享词根有上限，本区通名随分区，边界借词有实际来源且不可转借', () => {
    function run() {
        const c = regionalWorld();
        c.tradition.basin.fill(0, 0, 24);
        c.sites[1].creation = 0;
        c.sites[2].editX = 0;
        c.library = (i) => (i === 3 ? 'realistic-00' : han.id);
        han.derive(c);
        return c;
    }
    const c = run();
    assert.deepEqual(c.records, run().records);
    const basin = c.records.filter((r) => r.rule === '流域');
    assert(basin.length > 1);
    assert(basin.every((r) => r.basin === 0));
    const loans = c.records.filter((r) => r.rule === '借词');
    assert(loans.length > 0);
    const grid = han.districts(c, c.tradition);
    for (const r of loans) {
        const donor = c.records.find((d) => d.index === r.donor);
        assert.notEqual(donor.rule, '借词');
        assert.equal(r.name[0], donor.name[0]);
        assert.ok(grid.contacts(r.index).includes(donor.region));
    }
    assert.equal(new Set(c.cities.map((s) => s.name)).size, c.cities.length);
    for (const i of [1, 2, 3]) assert.equal(c.cities[i].name, '原名' + i);
    for (const r of c.records) {
        assert.ok(r.endings.includes(r.name[1]));
        assert.equal(c.sites[r.index].name, r.name);
        assert.equal(c.cities[r.index].name, r.name);
        assert.ok(c.tradition.cities.includes(r.name));
        assert.ok(c.records.filter((q) => q.region === r.region && q.name[0] === r.name[0]).length <= 3);
    }
    const sizes = basin.map((r) => basin.filter((q) => q.name[0] === r.name[0]).length);
    assert.ok(Math.max(...sizes) <= 4 && Math.max(...sizes) >= 2);
});
test('无流域编号不共用虚构流域，空表保留原名', () => {
    const c = regionalWorld();
    han.derive(c);
    assert.ok(c.records.every((r) => r.rule !== '流域'));
    const empty = regionalWorld();
    empty.tradition.cities = [];
    han.derive(empty);
    assert.equal(empty.records.length, 0);
    assert.ok(empty.cities.every((s, i) => s.name === '原名' + i));
});

test('废城复建沿用旧称、迁建冠新，遵守 300 年窗口、单次认领与经度环绕', () => {
    const oldRebuild = {
        name: '棠邑',
        idx: 0,
        x: 2,
        y: 10,
        r: 1,
        founded: 0,
        ruined: 100,
        origin: ['流域', '棠']
    };
    const oldMove = {
        name: '舒亭',
        idx: 1,
        x: 99,
        y: 10,
        r: 2,
        founded: 0,
        ruined: 100,
        origin: ['本地', '舒']
    };
    const oldTooLate = {
        name: '祁里',
        idx: 2,
        x: 30,
        y: 10,
        r: 3,
        founded: 0,
        ruined: 100,
        origin: ['本地', '祁']
    };
    const oldPrefixed = {
        name: '新松',
        idx: 3,
        x: 50,
        y: 10,
        r: 4,
        founded: 0,
        ruined: 100,
        origin: ['迁建', '松']
    };
    const inherit = han.ruins([oldRebuild, oldMove, oldTooLate, oldPrefixed], 100, 40);
    const used = new Set(['棠邑', '舒亭', '祁里', '新松']);

    const siteRebuild = { name: '', idx: 10, x: 2.5, y: 10.2, r: 1, founded: 200, ruined: null };
    assert.equal(inherit(siteRebuild, 200, used), '棠邑');
    assert.deepEqual([...siteRebuild.origin], ['复建', '棠邑', 100]);
    assert.equal(oldRebuild.continued, true);
    // 同一遗址不可再次认领
    assert.equal(inherit({ name: '', idx: 11, x: 2.5, y: 10.2, r: 1, founded: 210, ruined: null }, 210, used), undefined);

    // 经度环绕（99 -> 1 距离 2 <= max(2, 160/40)=4）
    const siteMove = { name: '', idx: 12, x: 1, y: 10, r: 2, founded: 250, ruined: null };
    assert.equal(inherit(siteMove, 250, used), '新舒亭');
    assert.deepEqual([...siteMove.origin], ['迁建', '舒亭', 100]);
    assert.ok(used.has('新舒亭'));

    // 超过 300 年窗口不再延续
    assert.equal(inherit({ name: '', idx: 13, x: 30, y: 10, r: 3, founded: 401, ruined: null }, 401, used), undefined);
    // 已有“新”前缀不叠加“新新”
    assert.equal(inherit({ name: '', idx: 14, x: 52, y: 10, r: 4, founded: 150, ruined: null }, 150, used), undefined);
});

test('历史演化遵守手工锁定、60 年冷却、旧称保留计数、更名与回归复名', () => {
    const advance = han.evolution(137, [], 100, 40);
    const makeState = (idx) => ({
        object: { name: '', idx, x: 10, y: 10, r: 1, founded: 0, ruined: null },
        names: [],
        key: null
    });

    // 手工名称在任何易主/异文化下都不改写
    const locked = makeState(0);
    const used = new Set(['自定城']);
    advance(locked, 0, 1, 'han', true, false, '自定城', ['手工', ''], true, used, () => '误改');
    assert.equal(locked.object.name, '自定城');
    assert.deepEqual([...locked.object.origin], ['手工', '']);
    for (let y = 100; y <= 500; y += 100) {
        advance(locked, y, y / 100 + 1, 'alien', false, false, '自定城', undefined, true, used, () => '误改');
    }
    assert.equal(locked.object.name, '自定城');
    assert.equal(locked.names.length, 1);

    // 冷却期内易主不改名，但累计 legacy
    const cooldown = makeState(1);
    const pool = new Set(['棠阳']);
    let drawn = 0;
    const draw = () => '异名' + ++drawn;
    advance(cooldown, 0, 1, 'han', true, false, '棠阳', ['河岸', '棠水'], false, pool, draw);
    advance(cooldown, 20, 2, 'alien', false, false, '棠阳', undefined, false, pool, draw);
    advance(cooldown, 40, 3, 'alien2', false, false, '棠阳', undefined, false, pool, draw);
    assert.equal(cooldown.object.name, '棠阳');
    assert.deepEqual([...cooldown.object.legacy], [20, 2, 2]);
    assert.equal(drawn, 0);

    // 寻找确定性触发异文化更名的年份，再验证回归本土复名
    let alienYear = -1;
    for (let y = 100; y < 400; y += 1) {
        const probe = makeState(2);
        const pUsed = new Set(['棠阳']);
        advance(probe, 0, 1, 'han', true, false, '棠阳', ['河岸', '棠水'], false, pUsed, () => '外名');
        advance(probe, y, 2, 'alien', false, false, '棠阳', undefined, false, pUsed, () => '外名');
        if (probe.names.length === 2 && probe.names[1][2] === 'alien') {
            alienYear = y;
            break;
        }
    }
    assert.ok(alienYear >= 100, '应存在可触发异文化更名的年份');

    let restoreYear = -1;
    for (let y = alienYear + 60; y < alienYear + 400; y += 1) {
        const probe = makeState(2);
        const pUsed = new Set(['棠阳']);
        advance(probe, 0, 1, 'han', true, false, '棠阳', ['河岸', '棠水'], false, pUsed, () => '外名');
        advance(probe, alienYear, 2, 'alien', false, false, '棠阳', undefined, false, pUsed, () => '外名');
        advance(probe, y, 3, 'han', true, false, '棠阳', undefined, false, pUsed, () => '新名');
        if (probe.names.length === 3 && probe.names[2][2] === 'restore') {
            restoreYear = y;
            assert.equal(probe.object.name, '棠阳');
            break;
        }
    }
    assert.ok(restoreYear >= alienYear + 60, '本土文化回归应可恢复初名');
});

test('Toponymy 注册表正确收口 han-classical 的 optIn 与 allowed', () => {
    assert.ok(g.Toponymy, 'Toponymy 注册表应已挂载');
    const provider = g.Toponymy.get('han-classical');
    assert.ok(provider, 'han-classical 应已注册');
    assert.equal(provider.mode, 'logographic');
    assert.equal(g.Toponymy.isOptIn('han-classical'), false);
    assert.equal(g.Toponymy.isOptIn('realistic-00'), true);
    assert.equal(g.Toponymy.allowed('han-classical', '洛阳'), false);
    assert.equal(g.Toponymy.allowed('han-classical', '棠阳'), true);
    assert.equal(g.Toponymy.allowed('realistic-00', '洛阳'), true);
});
