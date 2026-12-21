"use strict";
// 回归：完整世界数据包（encodeFull/decodeFull）——与仓库快照共用编解码核心、城图进包、
// 分块 SHA-256 校验（篡改必须报出块路径）、引用同一性保持。直接载入构建产物，
// 快照核心与数据包模块装进同一沙箱，全程不触存储（serialize/deserialize 无存储依赖）。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.join(__dirname, "..");

function loadPack() {
    const sandbox = {
        CompressionStream: globalThis.CompressionStream,
        DecompressionStream: globalThis.DecompressionStream,
        Response: globalThis.Response,
        Blob: globalThis.Blob,
        crypto: globalThis.crypto,
        Float32Array, Uint8Array, Uint8ClampedArray, Int16Array, Int32Array, Float64Array,
        ArrayBuffer, DataView, Date, Map, Set, WeakMap, JSON, Promise, Error, console, setTimeout, clearTimeout,
        btoa: globalThis.btoa, atob: globalThis.atob
    };
    sandbox.self = sandbox;
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(root, "site/engine/core/world-snapshot.js"), "utf8"), sandbox, { filename: "world-snapshot.js" });
    vm.runInContext(fs.readFileSync(path.join(root, "site/engine/app/world-package.js"), "utf8"), sandbox, { filename: "world-package.js" });
    return sandbox;
}

const plain = (v) => JSON.parse(JSON.stringify(v));

function sampleWorld() {
    const shared = { name: "shared", big: new Float32Array(20000), small: new Uint8Array([1, 2, 3]) };
    shared.big[42] = 7.5;
    return {
        K: shared,
        Hy: shared,
        Cl: { temp: [1, 2, 3], when: new Date(1700000000000), big: 9007199254740993n },
        Cv: { hist: { W: 4 } },
        Hc: { Pol: { military: { campaigns: [{ id: "c1" }], effects: [], armies: [{ id: "a1" }] } } },
        generationMs: 123
    };
}

const META = { engineVersion: "1.4.11", rulesVersion: "hv-test", signature: "sig-1" };
const CITIES = [
    { worldId: "w-a", cityId: "city1", record: { schema: "world-atlas-city-layout-v3", plan: { blocks: [1, 2] } } },
    { worldId: "w-a", cityId: "city2", record: { schema: "world-atlas-city-layout-v3", plan: { blocks: [3] } } }
];

const OVERLAYS = {
    people: [{ id: "p1", name: "沈砚" }],
    markers: [{ x: 10, y: 20, n: "起点" }],
    names: { city1: "临渊" },
    customLabels: [{ text: "雾海", pts: [[1, 2], [3, 4]] }],
    evidence: { items: [{ id: "ev1" }], pins: [{ id: "pin1", photo: "photo-9" }] },
    photos: [{ id: "photo-9", blob: new Blob(["fake-jpeg-bytes"]) }]
};

test("数据包往返：引用同一性、大数组、内嵌小数组、日期与 BigInt、军事实体日志、覆盖层全量", async () => {
    const sb = loadPack();
    const WP = sb.WorldPackage;
    assert.equal(typeof WP.encodeFull, "function");
    assert.equal(typeof WP.decodeFull, "function");
    const blob = await WP.encodeFull(sampleWorld(), META, CITIES, sb.WorldSnapshot, OVERLAYS);
    assert.ok(blob instanceof Blob && blob.size > 1000, "包应非空且有实质内容");

    const out = await WP.decodeFull(blob, sb.WorldSnapshot, { engineVersion: "1.4.11" });
    assert.equal(out.world.K, out.world.Hy, "同一引用还原后必须仍是同一对象");
    assert.ok(out.world.K.big instanceof Float32Array);
    assert.equal(out.world.K.big[42], 7.5);
    assert.deepEqual(plain(out.world.K.small), { 0: 1, 1: 2, 2: 3 });
    assert.ok(out.world.Cl.when instanceof Date);
    assert.equal(out.world.Cl.when.getTime(), 1700000000000);
    assert.equal(out.world.Cl.big, 9007199254740993n);
    assert.equal(out.world.generationMs, 123);
    assert.deepEqual(plain(out.world.Hc.Pol.military.campaigns), [], "日志导出时存空占位");
    await sb.WorldSnapshot.history(out.world.Hc.Pol.military);
    assert.deepEqual(plain(out.world.Hc.Pol.military.campaigns), [{ id: "c1" }]);
    assert.deepEqual(plain(out.cityLayouts), CITIES);
    assert.equal(out.manifest.signature, "sig-1");
    assert.deepEqual(plain(out.overlays.people), OVERLAYS.people);
    assert.deepEqual(plain(out.overlays.markers), OVERLAYS.markers);
    assert.deepEqual(plain(out.overlays.names), OVERLAYS.names);
    assert.deepEqual(plain(out.overlays.customLabels), OVERLAYS.customLabels);
    assert.deepEqual(plain(out.overlays.evidence), OVERLAYS.evidence);
    assert.equal(out.overlays.photos.length, 1);
    assert.equal(out.overlays.photos[0].id, "photo-9");
    assert.equal(await out.overlays.photos[0].blob.text(), "fake-jpeg-bytes");
});

test("照片分块被篡改时明确报出块路径；不带覆盖层的包 overlays 为 null", async () => {
    const sb = loadPack();
    const { zipSync, unzipSync } = require("fflate");
    const withPhotos = await sb.WorldPackage.encodeFull(sampleWorld(), META, [], sb.WorldSnapshot, OVERLAYS);
    const files = unzipSync(new Uint8Array(await withPhotos.arrayBuffer()));
    assert.ok(files["photos/0.bin"], "照片应独立成块");
    const tampered = Uint8Array.from(files["photos/0.bin"]);
    tampered[0] ^= 0xff;
    files["photos/0.bin"] = tampered;
    const evil = new Blob([zipSync(files)], { type: "application/zip" });
    await assert.rejects(sb.WorldPackage.decodeFull(evil, sb.WorldSnapshot), /photos\/0\.bin/);

    const bare = await sb.WorldPackage.encodeFull(sampleWorld(), META, [], sb.WorldSnapshot);
    const out = await sb.WorldPackage.decodeFull(bare, sb.WorldSnapshot);
    assert.equal(out.overlays, null);
});

test("分块被篡改时明确报出失败的块路径", async () => {
    const sb = loadPack();
    const { zipSync, unzipSync, strToU8 } = require("fflate");
    const blob = await sb.WorldPackage.encodeFull(sampleWorld(), META, CITIES, sb.WorldSnapshot);
    const files = unzipSync(new Uint8Array(await blob.arrayBuffer()));
    assert.ok(files["body.json"], "应含正文分块");
    const tampered = Uint8Array.from(files["body.json"]);
    tampered[tampered.length - 1] ^= 0xff;
    files["body.json"] = tampered;
    const evil = new Blob([zipSync(files)], { type: "application/zip" });
    await assert.rejects(
        sb.WorldPackage.decodeFull(evil, sb.WorldSnapshot),
        /body\.json/,
        "校验失败应指出块路径"
    );
});

test("引擎版本不符时拒绝装载；缺少编解码核心时明确报错", async () => {
    const sb = loadPack();
    const blob = await sb.WorldPackage.encodeFull(sampleWorld(), META, [], sb.WorldSnapshot);
    await assert.rejects(
        sb.WorldPackage.decodeFull(blob, sb.WorldSnapshot, { engineVersion: "9.9.9" }),
        /引擎版本/
    );
    await assert.rejects(
        sb.WorldPackage.encodeFull(sampleWorld(), META, [], null),
        /编解码核心未加载/
    );
});

test("完整数据包扩展：state、记录元数据、附带原图资产、photo.mime 与坏块校验", async () => {
    const sb = loadPack();
    const { zipSync, unzipSync } = require("fflate");
    const crypto = require("node:crypto");
    const assetBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
    const assetHash = crypto.createHash("sha256").update(assetBytes).digest("hex");
    const state = { seed: 424242, grid: "small", earthReference: false };
    const progressLog = [];
    const blob = await sb.WorldPackage.encodeFull(
        sampleWorld(),
        {
            ...META,
            state,
            name: "苍梧测试星",
            summary: "12 国 · 40 省",
            created: 1730000000000,
            ms: 2345,
            builtin: false,
            worldKey: "k-test",
            assets: [{ hash: assetHash, mime: "image/png", blob: new Blob([assetBytes], { type: "image/png" }) }],
            onProgress: (stage, f) => progressLog.push({ stage, f })
        },
        CITIES,
        sb.WorldSnapshot,
        {
            ...OVERLAYS,
            photos: [{ id: "photo-9", mime: "image/webp", blob: new Blob(["RIFF1234WEBPbody"], { type: "image/webp" }) }]
        }
    );
    assert.ok(progressLog.length >= 3, "打包应回调多段进度");
    assert.equal(progressLog[progressLog.length - 1].f, 1);

    const out = await sb.WorldPackage.decodeFull(blob, sb.WorldSnapshot, {
        engineVersion: META.engineVersion,
        rulesVersion: META.rulesVersion
    });
    assert.deepEqual(plain(out.state), state);
    assert.equal(out.record.name, "苍梧测试星");
    assert.equal(out.record.summary, "12 国 · 40 省");
    assert.equal(out.record.ms, 2345);
    assert.equal(out.assets.length, 1);
    assert.equal(out.assets[0].hash, assetHash);
    assert.equal(out.assets[0].mime, "image/png");
    assert.deepEqual(Array.from(new Uint8Array(await out.assets[0].blob.arrayBuffer())), Array.from(assetBytes));
    assert.equal(out.overlays.photos[0].mime, "image/webp");

    // 篡改 state.json 与附带资产必须精准报出块路径
    const files = unzipSync(new Uint8Array(await blob.arrayBuffer()));
    assert.ok(files["state.json"]);
    assert.ok(files[`assets/${assetHash}.bin`]);
    const evilStateFiles = { ...files, "state.json": Uint8Array.from(files["state.json"]) };
    evilStateFiles["state.json"][0] ^= 0x20;
    await assert.rejects(
        sb.WorldPackage.decodeFull(new Blob([zipSync(evilStateFiles)]), sb.WorldSnapshot),
        /state\.json/
    );
    const evilAssetFiles = { ...files, [`assets/${assetHash}.bin`]: Uint8Array.from(files[`assets/${assetHash}.bin`]) };
    evilAssetFiles[`assets/${assetHash}.bin`][0] ^= 0xff;
    await assert.rejects(
        sb.WorldPackage.decodeFull(new Blob([zipSync(evilAssetFiles)]), sb.WorldSnapshot),
        new RegExp(`assets/${assetHash}\\.bin`)
    );
});

test("includeTerrain 含地形对象 P 与单图重摇字段往返（函数安全剥离、大数组无损）", async () => {
    const sb = loadPack();
    const w = sampleWorld();
    const elev = new Float32Array(20000);
    elev[100] = 3210.5;
    w.P = {
        W: 200,
        H: 100,
        elev,
        maxE: 3210.5,
        minE: -4200,
        upsample: () => {},
        downsample: () => {}
    };
    w.soloSoil = { type: new Uint8Array([1, 2, 3]) };
    w.cultureTheme = { cultures: [{ name: "云梦" }] };

    const blob = await sb.WorldPackage.encodeFull(w, { ...META, includeTerrain: true }, [], sb.WorldSnapshot);
    const out = await sb.WorldPackage.decodeFull(blob, sb.WorldSnapshot, { engineVersion: META.engineVersion });
    assert.ok(out.world.P, "开启 includeTerrain 后必须保留 P");
    assert.equal(out.world.P.W, 200);
    assert.equal(out.world.P.H, 100);
    assert.ok(out.world.P.elev instanceof Float32Array);
    assert.equal(out.world.P.elev[100], 3210.5);
    assert.equal(out.world.P.upsample, undefined, "函数字段应被安全剥离，由装载侧重绑");
    assert.deepEqual(plain(out.world.cultureTheme), { cultures: [{ name: "云梦" }] });
});

test("回归：未展开懒加载军事日志的世界直接导出数据包不丢失战役与部队", async () => {
    const sb = loadPack();
    const firstPack = await sb.WorldPackage.encodeFull(sampleWorld(), META, [], sb.WorldSnapshot);
    const loaded = await sb.WorldPackage.decodeFull(firstPack, sb.WorldSnapshot);
    // 此时军事日志处于懒加载状态，mil.campaigns 仍是空占位 []
    assert.deepEqual(plain(loaded.world.Hc.Pol.military.campaigns), []);

    // 不展开历史面板，直接对 loaded.world 二次导出数据包
    const secondPack = await sb.WorldPackage.encodeFull(loaded.world, META, [], sb.WorldSnapshot);
    const reloaded = await sb.WorldPackage.decodeFull(secondPack, sb.WorldSnapshot);
    await sb.WorldSnapshot.history(reloaded.world.Hc.Pol.military);
    assert.deepEqual(plain(reloaded.world.Hc.Pol.military.campaigns), [{ id: "c1" }]);
    assert.deepEqual(plain(reloaded.world.Hc.Pol.military.armies), [{ id: "a1" }]);
});

test("peekSchema 极速分流数据包与旧配方包；规则版本不符时拒绝装载", async () => {
    const sb = loadPack();
    const { zipSync, strToU8 } = require("fflate");
    const packBlob = await sb.WorldPackage.encodeFull(sampleWorld(), META, [], sb.WorldSnapshot);
    assert.equal(await sb.WorldPackage.peekSchema(packBlob), "planet-world-pack");

    // 模拟一个大于 64 KiB 的旧配方包 ZIP，验证尾读中央目录分流准确
    const bigPayload = new Uint8Array(90000);
    bigPayload[0] = 42;
    const recipeZip = new Blob([zipSync({
        "world.json": strToU8(JSON.stringify({ schema: "planet-forge-world", format: 5 })),
        "assets/0000000000000000000000000000000000000000000000000000000000000000.bin": [bigPayload, { level: 0 }]
    })]);
    assert.equal(await sb.WorldPackage.peekSchema(recipeZip), "planet-forge-world");
    assert.equal(await sb.WorldPackage.peekSchema(new Blob(["not-a-zip"])), null);

    await assert.rejects(
        sb.WorldPackage.decodeFull(packBlob, sb.WorldSnapshot, { engineVersion: META.engineVersion, rulesVersion: "other-rules" }),
        /规则版本/
    );
});

test("回归：大条目数（3000 分块）数据包采用零递归迭代解包，不触发 Worker 调用栈溢出", async () => {
    const sb = loadPack();
    const w = sampleWorld();
    // 构造 3000 个军事日志分块（192000 条极简效果记录 / 64 或大量战役分块），超过 Web Worker 调用栈递归上限
    w.Hc.Pol.military.campaigns = Array.from({ length: 192000 }, (_, i) => i);
    const blob = await sb.WorldPackage.encodeFull(w, META, [], sb.WorldSnapshot);
    const out = await sb.WorldPackage.decodeFull(blob, sb.WorldSnapshot, { engineVersion: META.engineVersion });
    assert.ok(out.manifest.chunks.length >= 3000, `应有 >=3000 个分块，实际 ${out.manifest.chunks.length}`);
    await sb.WorldSnapshot.history(out.world.Hc.Pol.military);
    assert.equal(out.world.Hc.Pol.military.campaigns.length, 192000);
    assert.equal(out.world.Hc.Pol.military.campaigns[191999], 191999);
});

test("M3.2: independently loaded full pack preserves curved channels, confluences and bank profiles", async () => {
    const W = 32, H = 16, n = W * H;
    const elev = Float32Array.from({ length: n }, (_, i) =>
        8000 - 150 * (i % W) + 95 * Math.abs(Math.floor(i / W) - 8));
    const down = new Int32Array(n).fill(-1), q = new Float32Array(n);
    const port = 8 * W + 15;
    down[port] = port + 1;
    q[port] = 120;
    const gp = { localRunoff: new Uint8Array(n).fill(190), aggradation: new Uint8Array(n).fill(180) };
    function runtime() {
        const sb = loadPack();
        new Function("self", fs.readFileSync(path.join(root, "site/engine/core/meso-terrain.js"), "utf8"))(sb);
        return sb;
    }
    const first = runtime(), second = runtime(), world = sampleWorld();
    const encode = () => first.WorldPackage.encodeFull(world, META, CITIES, first.WorldSnapshot, OVERLAYS);
    const before = await encode();
    function explore(sb, owner, reverse, seed = 17) {
        const mt = sb.MesoTerrain;
        const cache = mt.createCache({ owner, W, H, elev, down, q, cellKm: 32, seed }, gp);
        for (const x of reverse ? [22, 9] : [9, 22]) mt.sampleMeso(cache, x, 8);
        const edges = new Map(), incoming = new Map();
        let crossing = 0, curved = 0, joined = 0;
        const profiles = [];
        for (const { lines } of Object.values(owner.meso.blocks)) {
            for (let j = 0; j < lines.length; j += 15) {
                const [a, b] = lines.subarray(j, j + 2);
                assert.ok(!edges.has(a));
                edges.set(a, lines.slice(j, j + 15));
                incoming.set(b, (incoming.get(b) || 0) + 1);
                if (lines[j + 5] + lines[j + 13] !== 2 * lines[j + 9]) curved++;
                for (const offset of [-0.65, -0.18, 0, 0.18, 0.65]) {
                    profiles.push(mt.sampleMeso(cache, lines[j + 9] / 4096, (lines[j + 10] / 256 + offset) / 16).deltaH);
                }
            }
        }
        for (const line of edges.values()) {
            const next = edges.get(line[1]);
            if (!next) continue;
            assert.equal((line[13] + W * 4096) % (W * 4096), next[5] % (W * 4096));
            assert.equal(line[14], next[6]);
            if (line[0] % 512 === 255 && line[1] % 512 === 256) {
                crossing++;
                if (incoming.get(line[1]) > 1) joined++;
            }
        }
        console.log({ crossing, joined, curved, links: edges.size, merges: [...incoming.values()].filter(v => v > 1).length });
        assert.ok(crossing && curved && joined);
        assert.ok(profiles.some(value => value !== 0));
        return { profiles, mask: mt.streamMask(cache, 15, 7, 0.005, 400, 500) };
    }
    const expected = explore(first, world.Hy, false);
    const blob = await encode();
    console.log('M3.2 package bytes', before.size, blob.size, blob.size - before.size);
    assert.ok(expected.mask.some(Boolean));
    const reversed = {};
    assert.deepEqual(explore(second, reversed, true), expected);
    for (const [id, block] of Object.entries(world.Hy.meso.blocks)) {
        assert.deepEqual(reversed.meso.blocks[id].lines, block.lines);
        assert.deepEqual(reversed.meso.blocks[id].ground, block.ground);
    }
    const imported = await second.WorldPackage.decodeFull(blob, second.WorldSnapshot);
    for (const [id, block] of Object.entries(world.Hy.meso.blocks)) {
        assert.deepEqual(imported.world.Hy.meso.blocks[id].lines, block.lines);
        assert.deepEqual(imported.world.Hy.meso.blocks[id].ground, block.ground);
    }
    assert.deepEqual(explore(second, imported.world.Hy, true, 999), expected);
    assert.deepEqual(explore(first, world.Hy, true), expected);
    assert.equal((await encode()).size, blob.size);
});

test('M5 完整包保留城图、标注和照片，重新派生土壤与农业潜力', async () => {
    const sb = loadPack();
    vm.runInContext(fs.readFileSync(path.join(root, 'site/engine/core/soil.js'), 'utf8'), sb);
    const W = 16, H = 8, N = W * H;
    const f = (v) => new Float32Array(N).fill(v);
    const b = (v) => new Uint8Array(N).fill(v);
    const world = {
        ...sampleWorld(),
        P: { W, H, elev: f(150), lithology: b(1), volcanoes: [[6, 5]] },
        Cl: {
            Tann: f(18), Pann: f(800), koppen: b(9), dryStress: b(80), wetStress: b(100), thermalStress: b(12),
            snow: b(0), frost: b(0), snowLine: f(4000), veg: b(90), biome: b(3),
            weather: { cW: W, cH: H, U: [f(5)], V: [f(0)] }
        },
        Hy: { lake: b(0), q: f(0), qth: 1, filled: f(150), down: new Int32Array(N).fill(1) },
        cfg: { soilV: 2, radius: 120 }
    };
    world.Hy.q[20] = 42;
    sb.Soil.reconcile(world);
    const early = sb.Soil.coarseFertility(world, W / 2, H / 2);
    const layouts = [{ ...CITIES[0], cityId: 'town:42' }];
    const blob = await sb.WorldPackage.encodeFull(world, { ...META, includeTerrain: true, state: { sv: 2, seed: 42 } },
        layouts, sb.WorldSnapshot, OVERLAYS);
    const out = await sb.WorldPackage.decodeFull(blob, sb.WorldSnapshot);
    assert.equal(out.state.sv, 2);
    assert.deepEqual(plain(out.cityLayouts), layouts);
    assert.deepEqual(plain(out.overlays.markers), OVERLAYS.markers);
    assert.deepEqual(plain(out.overlays.customLabels), OVERLAYS.customLabels);
    assert.equal(await out.overlays.photos[0].blob.text(), 'fake-jpeg-bytes');
    assert.equal(out.world.soil, undefined);
    const replay = { ...out.world, cfg: { radius: 120, soilV: out.state.sv } };
    sb.Soil.reconcile(replay);
    assert.deepEqual(sb.Soil.of(replay), sb.Soil.of(world));
    assert.deepEqual(sb.Soil.coarseFertility(replay, W / 2, H / 2), early);
});
