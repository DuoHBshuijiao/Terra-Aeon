'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function fixture() {
    const scope = vm.createContext({ performance, DOMException, setTimeout });
    for (const file of ['core/history/date', 'app/country-history']) {
        vm.runInContext(fs.readFileSync(path.join(__dirname, '../site/engine', file + '.js'), 'utf8'), scope);
    }
    const { CountryHistory: api, HistoryDate: date } = scope;
    const polity = {
        born: 2,
        lin: 0,
        houses: [[2, '初朝']],
        rulers: [
            [2, '同名君', '王', 0, null, null, 'heir', 23, 'old'],
            [7, '后君', '王', 0]
        ],
        names: [
            [2, '旧国'],
            [6, '新名']
        ]
    };
    const data = { E: 240, polities: [polity, { born: 1, lin: 1 }], events: [], military: { campaigns: [] } };
    let calls = 0;
    const ctx = {
        data,
        country: 0,
        year: 5 + 11 / 12,
        world: '测试世界',
        seed: 21473,
        version: '测试版',
        date,
        name: (p, t) => (p === 0 && t >= 6 ? '新名' : '旧国'),
        province: () => '桂省',
        city: () => '柳城',
        concerns: (e, p) => e.allianceId === 4 && p === 0,
        campaignName: (c) => '测试战役' + c.id,
        life(view, p, i) {
            calls++;
            return {
                summary: '补写的评语',
                events: [{ year: view.polities[p].rulers[i][0], month: 1, text: '个人生平' + (i + 1) }]
            };
        },
        accession: { heir: '继承' },
        fates: { old: '病卒' }
    };
    const run = (options = {}, job = {}) =>
        api.compile(ctx, { ...api.defaults, ...options }, { cancelled: () => false, progress: () => {}, ...job });
    return { api, ctx, run, data, polity, calls: () => calls };
}

test('长王朝逐位输出，同名不合并，按需生成且不改历史', async () => {
    const { data, polity, run, calls } = fixture();
    polity.rulers = Array.from({ length: 125 }, (_, i) => [i + 2, '同名君', '王', 0]);
    const before = JSON.stringify(data);
    assert.equal(calls(), 0);
    const archive = await run();
    assert.equal(calls(), 125);
    assert.match(archive.stats, /125 位君主 · 125 篇生平 · 0 处缺项/);
    assert.match(archive.text, /第 121 位　同名君/);
    assert.match(archive.text, /个人生平125/);
    assert.match(archive.text, /模拟记录[\s\S]+生成叙事/);
    assert.equal((await run()).text, archive.text);
    const raw = await run({ stories: false, markdown: true });
    assert.match(raw.file, /\.md$/);
    assert.match(raw.text, /^# 新名/);
    assert.doesNotMatch(raw.text, /补写的评语/);
    assert.equal(calls(), 250);
    assert.equal(JSON.stringify(data), before);
});

test('同月同文不同事件保留，关联复国链只计一次，同名邻国排除，援军单列', async () => {
    const { api, ctx, data, run } = fixture();
    data.polities.push({ born: 5, lin: 0 }, { born: 6, lin: 3, restoreOf: 2 }, { born: 8, lin: 4, restoreOf: 3 });
    const event = { kind: 'truce', time: 5, text: '同月和约', p: 0, q: 2 };
    data.events = [
        event,
        event,
        { ...event },
        { eventId: 1, kind: 'join', time: 4, text: '入盟', allianceId: 4 },
        { eventId: 1, kind: 'join', time: 4, text: '重复别名', p: 2 },
        { kind: 'name', time: 2, text: '无关事件', p: 1 },
        { kind: 'split', time: 8, text: '分治', kids: [4] },
        { kind: 'road', time: 5, text: '经过', paths: [{ country: 0 }] }
    ];
    const battle = {
        id: 10,
        attacker: 1,
        defender: 2,
        startTime: 4,
        endTime: 5,
        resultTime: 5,
        battle: {},
        status: 'won',
        allies: { attacker: [{ p: 0, deaths: 3 }] }
    };
    data.military.campaigns = [battle, { ...battle }, { ...battle, id: 11 }];
    const options = { lineage: true };
    assert.deepEqual([...api.members(ctx, options)], [0, 2, 3, 4]);
    assert.deepEqual([...api.members(ctx, { ...options, throughMonth: true })], [0, 2]);
    const full = await run(options);
    assert.match(full.stats, /4 个政权 · 5 条事件 · 2 场战役/);
    assert.equal(full.text.match(/同月和约/g).length, 2);
    assert.match(full.text, /攻方援军 · 本国损失 3 人/);
    assert.doesNotMatch(full.text, /重复别名|无关事件/);
    assert.ok(full.text.indexOf('入盟') < full.text.indexOf('同月和约'));
    assert.doesNotMatch((await run()).text, /分治/);
});

test('十二月的材料不透露次年改名、终局、战果、在位结局或生成传记', async () => {
    const { ctx, data, polity, run, calls } = fixture();
    polity.died = 8;
    data.events = [
        { kind: 'birth', time: ctx.year, text: '当月原文', p: 0 },
        { kind: 'campaign', time: 5, text: '未来胜果', p: 0 },
        { kind: 'death', time: 6, text: '来年事件', p: 0 }
    ];
    data.military.campaigns.push({
        id: 11,
        attacker: 0,
        defender: 1,
        startTime: 5,
        resultTime: 6,
        endTime: 7,
        battle: {},
        status: 'lost'
    });
    const result = await run({ throughMonth: true });
    assert.match(result.text, /截至5 年 12 月/);
    assert.match(result.text, /当月原文/);
    assert.match(result.text, /本期未见结局/);
    assert.doesNotMatch(result.text, /未来胜果|新名|病卒|终结|后君|来年事件|补写的评语|测试战役|守方胜/);
    assert.equal(calls(), 0);
    ctx.year = 6;
    assert.match((await run({ throughMonth: true })).text, /来年事件/);
    ctx.year = 1;
    await assert.rejects(run({ throughMonth: true }), /早于本国建国/);
});

test('空君统、单篇缺档、军史未载入均显式报告并保留可用资料', async () => {
    const { ctx, data, polity, run } = fixture();
    delete data.military;
    ctx.life = () => {
        throw Error('缺失');
    };
    const a = await run();
    assert.match(a.stats, /2 位君主 · 0 篇生平 · 3 处缺项/);
    assert.match(a.text, /缺档/);
    assert.match(a.text, /同名君/);
    assert.match(a.text, /军史未载入/);
    delete polity.rulers;
    assert.match((await run()).text, /无已载入的君主记录/);
});

test('长文任务可以在导出前取消，生平函数只收到本国事件', async () => {
    const { ctx, data, polity, run } = fixture();
    data.events = [0, 1].map((p) => ({ p, kind: 'change', time: 3, text: '变更' }));
    polity.rulers = Array.from({ length: 125 }, (_, i) => [i + 2, '国君', '王', 0]);
    const local = [];
    const life = ctx.life;
    ctx.life = (h, p, i) => {
        local.push(h.events);
        return life(h, p, i);
    };
    let stop = false;
    await assert.rejects(
        run(
            {},
            {
                cancelled: () => stop,
                progress(done) {
                    if (done >= 5) stop = true;
                }
            }
        ),
        { name: 'AbortError' }
    );
    assert.equal(local.length, 5);
    assert.ok(local.every((records) => records.length === 1 && records[0].p === 0 && records === local[0]));
});
