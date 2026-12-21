'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const ctx = vm.createContext({});
ctx.self = ctx;
for (const file of ['libraries', 'toponymy', 'han-toponymy']) {
    vm.runInContext(fs.readFileSync(path.resolve(__dirname, '../site/engine/core', file + '.js'), 'utf8'), ctx);
}
const [before, after, output] = process.argv.slice(2);
assert(before && after && output, 'node scripts/compare-han.cjs BEFORE AFTER OUTPUT.csv');
const position = (c) => [c.x, c.y].join(',');
const csv = [
    [
        '种子',
        '宽度',
        'X',
        'Y',
        '同一具名地物',
        '前来源',
        '前规则',
        '前城名',
        '前治所辖区',
        '前相邻同音',
        '后来源',
        '后规则',
        '后城名',
        '后治所辖区',
        '后相邻同音'
    ]
];
const echo = (word) => ctx.HanToponymy.soundCost(word) === Infinity;
function read(folder, file) {
    const d = JSON.parse(fs.readFileSync(path.join(folder, file), 'utf8'));
    const indexes = new Map(d.cities.map((c, i) => [position(c), i]));
    assert.equal(indexes.size, d.cities.length, 'ambiguous city coordinates');
    const rows = new Map(d.rows.map((r) => [r.index, r]));
    const admin = new Map(d.provinces.map((p) => [p.seat, p.name]));
    const keys = new Map(d.rivers.map((r) => [r.name, 'river/' + r.stem]));
    for (const label of d.labels) keys.set(label.name, label.type + '/' + position(label));
    const ordinary = d.cities.filter((_, i) => !rows.has(i));
    const dual = d.cities.filter((c) => c.name.length === 2);
    return {
        ...d,
        indexes,
        key: (i) => keys.get(rows.get(i)?.source),
        fields: (i) => [
            rows.get(i)?.source,
            rows.get(i)?.rule,
            d.cities[i].name,
            admin.get(i),
            echo(d.cities[i].name) ? '是' : ''
        ],
        stats: {
            cities: d.cities.length,
            ordinary: ordinary.length,
            prefix: ordinary.filter((c) => /^[安绥宁定永嘉长丰]/.test(c.name)).length,
            dual: dual.length,
            echo: dual.filter((c) => echo(c.name)).length,
            flagged: dual.filter((c) => ctx.HanToponymy.soundCost(c.name) > 0).length
        }
    };
}
for (const file of fs.readdirSync(before).filter((f) => /^\d+-\d+\.json$/.test(f))) {
    const a = read(before, file),
        b = read(after, file);
    assert.equal(a.seed, b.seed);
    assert.equal(a.width, b.width);
    let matched = 0,
        same = 0;
    for (const [pos, i] of a.indexes) {
        const j = b.indexes.get(pos);
        if (j === undefined) continue;
        const identical = a.key(i) !== undefined && a.key(i) === b.key(j);
        if (identical) same++;
        matched++;
        csv.push([
            a.seed,
            a.width,
            a.cities[i].x,
            a.cities[i].y,
            identical ? '是' : '',
            ...a.fields(i),
            ...b.fields(j)
        ]);
    }
    console.log(JSON.stringify({ file, matched, same, before: a.stats, after: b.stats }));
}
assert(csv.length > 1, 'no matching city coordinates');
const quote = (v) => '"' + String(v ?? '').replaceAll('"', '""') + '"';
fs.writeFileSync(output, '\uFEFF' + csv.map((row) => row.map(quote).join(',')).join('\r\n'));
