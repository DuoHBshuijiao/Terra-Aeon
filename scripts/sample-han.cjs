'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
global.self = global.window = global;
const core = path.resolve(__dirname, '../site/engine/core');
const load = (file) => vm.runInThisContext(fs.readFileSync(path.resolve(core, file), 'utf8'), { filename: file });
const worker = fs.readFileSync(path.join(core, 'worker.js'), 'utf8');
for (const file of JSON.parse(worker.match(/importScripts\(\.\.\.(\[.+?\])\.map/)[1])) load(file);
load('../app/config.js');
load('worker.js');
const library = CULTURE_LIBRARIES.find((l) => l.id === 'han-classical');
HumanRules.validateLibrary(library, 'culture');
let rows = [],
    regional = [];
const derive = HanToponymy.derive;
HanToponymy.derive = (c) => {
    regional = [];
    rows = derive({ ...c, onRegional: (record) => regional.push(record) });
    return rows;
};
function sample(seed) {
    const state = {
        ...Config.defaults(),
        seed,
        res: Number(process.env.HAN_WIDTH || 512),
        libs: { ids: [], custom: [structuredClone(library)] }
    };
    const cfg = Config.toCfg(state);
    let ready = false;
    TerrainWorkerShim.handle({ type: 'generate', cfg }, (m) => {
        if (m.type === 'error') throw Error(m.stack || m.message);
        if (m.type === 'ready') ready = true;
    });
    assert.ok(ready);
    const { Cv } = TerrainWorkerShim._world();
    const { cities, provinces, labels, riverNames } = Cv;
    const stats = {},
        examples = {},
        chain = [];
    let named = 0,
        inherited = 0;
    const seen = new Set();
    assert(rows.length > 0, 'no geographic names');
    const natural = new Set([...labels, ...riverNames].map((x) => x.name));
    const seats = provinces.filter(
        (p) => cities[p.seat] && p.name.startsWith(cities[p.seat].name.replace(/[邑城]$/, '') || cities[p.seat].name)
    ).length;
    for (const c of cities) {
        assert(!seen.has(c.name), 'duplicate ' + c.name);
        seen.add(c.name);
    }
    for (const { index, name, rule, source } of rows) {
        if (cities[index]?.name !== name) continue;
        stats[rule] = (stats[rule] || 0) + 1;
        const pv = provinces.find((p) => p.seat === index);
        const str = source + '→' + name + (pv ? '→' + pv.name : '');
        if ((examples[rule] ??= []).length < 4) examples[rule].push(str);
        if (['河岸', '山侧', '近河', '山旁', '湖滨', '河口', '滨水', '水旁'].includes(rule)) {
            assert(natural.has(source), 'missing parent ' + source);
            named++;
            if (pv?.name.startsWith(name)) {
                inherited++;
                chain.push(str);
            }
        }
    }
    assert(named > 0 && inherited > 0, 'no surviving name chains');
    const retained = regional.filter((r) => cities[r.index]?.name === r.name);
    const basins = new Map(),
        zones = new Map(),
        styles = {};
    const generated = new Map(regional.map((r) => [r.index, r]));
    for (const r of retained) {
        styles[r.rule] = (styles[r.rule] ?? 0) + 1;
        assert(r.endings.includes(r.name.at(-1)));
        if (r.rule === '借词') {
            const donor = generated.get(r.donor);
            assert(donor && donor.region !== r.region && donor.rule !== '借词' && donor.name[0] === r.name[0]);
        }
        const key = r.region + '/' + r.name[0];
        zones.set(key, (zones.get(key) ?? 0) + 1);
        assert(zones.get(key) <= 3);
        if (r.rule !== '流域') continue;
        assert(r.basin >= 0);
        const id = r.basin + '/' + r.name[0];
        const family = basins.get(id) ?? [];
        family.push(r.name);
        assert(family.length <= 4);
        basins.set(id, family);
    }
    const shared = [...basins.values()].filter((names) => names.length > 1);
    const traditions = {
        ...styles,
        regions: new Set(retained.map((r) => r.region)).size,
        shared: shared.length,
        examples: shared.slice(0, 3)
    };
    if (process.env.HAN_OUT) {
        const file = path.join(process.env.HAN_OUT, `${seed}-${cfg.W}.json`);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(
            file,
            JSON.stringify({
                seed,
                width: cfg.W,
                cities: cities.map(({ x, y, name }) => ({ x, y, name })),
                labels: labels.map(({ x, y, type, name }) => ({ x, y, type, name })),
                rivers: riverNames.map(({ x, y, stem, name }) => ({ x, y, stem, name })),
                provinces: provinces.map(({ seat, name }) => ({ seat, name })),
                regional: retained,
                rows: rows.filter((row) => cities[row.index]?.name === row.name)
            })
        );
    }
    console.log(
        JSON.stringify({
            seed,
            width: cfg.W,
            traditions,
            derived: Object.values(stats).reduce((a, b) => a + b, 0),
            named,
            inherited,
            seats,
            cities: cities.length,
            rivers: riverNames.length,
            mountains: labels.filter((l) => l.ridge).length,
            provinces: provinces.length,
            stats,
            examples,
            chain: chain.slice(0, 8),
            sample: cities.slice(0, 18).map((c) => c.name)
        })
    );
}
for (const seed of process.argv.length > 2 ? process.argv.slice(2).map(Number) : [137, 2026, 314159]) sample(seed);
