'use strict';
// 真实 Worker 同步生成，计时探针只注入进程内副本，不写构建产物。
const fs = require('node:fs'),
    vm = require('node:vm'),
    path = require('node:path'),
    assert = require('node:assert/strict');
const { performance: timer } = require('node:perf_hooks');
const { serialize } = require('node:v8');
const { zipSync } = require('fflate');
global.window = global.self = global;
const base = process.env.HAN_ENGINE || path.resolve(__dirname, '../site/engine');
const core = path.join(base, 'core');
const worker = fs.readFileSync(path.join(core, 'worker.js'), 'utf8');
global.hanTimer = timer;
function load(file) {
    let code = fs.readFileSync(path.resolve(core, file), 'utf8');
    if (file.endsWith('polity.js')) {
        code = code
            .replace('const rndM = mulberry32Pol', 'globalThis.hanStart=hanTimer.now();const rndM = mulberry32Pol')
            .replace(
                'const pvName = (v, y) => {',
                'globalThis.hanCost=hanTimer.now()-hanStart;globalThis.hanEvents=placeEvents.length;const pvName = (v, y) => {'
            );
    }
    vm.runInThisContext(code, { filename: file });
}
for (const file of JSON.parse(worker.match(/importScripts\(\.\.\.(\[.+?\])\.map/)[1])) load(file);
load('../app/config.js');
load('worker.js');
const library = CULTURE_LIBRARIES.find((l) => l.id === 'han-classical');
const seed = Number(process.argv[2] || 137),
    width = Number(process.argv[3] || 512);
const cfg = Config.toCfg({
    ...Config.defaults(),
    seed,
    res: width,
    libs: { ids: [], custom: [structuredClone(library)] }
});
let ready = false,
    geo = 0;
const derive = HanToponymy.derive;
HanToponymy.derive = (c) => {
    const t = timer.now();
    const rows = derive(c);
    geo += timer.now() - t;
    return rows;
};
const t = timer.now();
TerrainWorkerShim.handle({ type: 'generate', cfg }, (m) => {
    if (m.type === 'error') throw Error(m.stack || m.message);
    if (m.type === 'ready') ready = true;
});
const elapsed = timer.now() - t;
assert(ready && Number.isFinite(global.hanCost));
const { Cv, Hc } = TerrainWorkerShim._world();
const cities = Hc.C.cities,
    provinces = Hc.Pol.provinces;
const summary = (o) => ({
    name: o.name,
    names: o.names,
    idx: o.idx,
    x: o.x,
    y: o.y,
    origin: o.origin,
    legacy: o.legacy
});
const data = {
    hanOrigins: Cv.hist?.hanOrigins,
    cities: cities.map(summary),
    provinces: provinces.map(summary),
    current: Cv.cities.map((o) => [o.x, o.y, o.name]),
    admin: Cv.provinces.map((o) => [o.seat, o.name])
};
const json = JSON.stringify(data);
const stats = {
    seed,
    width,
    elapsed,
    geo,
    history: global.hanCost,
    events: global.hanEvents,
    cities: cities.length,
    provinces: provinces.length,
    changes: cities.filter((c) => c.names?.length > 1).length,
    origins: cities.filter((c) => c.origin).length,
    retained: cities.filter((c) => c.legacy).length,
    bytes: serialize(JSON.parse(json)).length,
    zip: zipSync({ 'names.json': Buffer.from(json) }, { level: 1 }).length
};
console.log(JSON.stringify(stats));
if (process.env.HAN_OUT) {
    fs.mkdirSync(process.env.HAN_OUT, { recursive: true });
    fs.writeFileSync(path.join(process.env.HAN_OUT, seed + '-' + width + '.json'), JSON.stringify({ ...data, stats }));
}
