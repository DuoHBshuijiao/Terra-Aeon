"use strict";
// 海岸距离场三内核（coastSD 倒角 EDT、buildCoastDT 分块 EDT、coastProx/shoreGrade）：
// 同一种子下经 coastSurface/coastElev 密集采样逐点精确一致，JS 路径为兜底。
// coastT 的 tanh 表刻意留 JS（跨语言 tanh 可能差 1 ulp）。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const CORE = path.join(__dirname, "../site/engine/core");

function loadNoise(withWasm) {
    const G = {};
    const ctx = { console };
    ctx.self = G;
    ctx.globalThis = G;
    vm.createContext(ctx);
    for (const f of ["noise-core.js", "noise.js"])
        vm.runInContext(fs.readFileSync(path.join(CORE, f), "utf8"), ctx);
    if (withWasm) {
        const bytes = fs.readFileSync(path.join(__dirname, "../site/engine/app/terrain-analysis.wasm"));
        const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), {});
        G.Noise.bindCoastSD(instance);
        G.Noise.bindCoastDt(instance);
        G.Noise.bindCoastProx(instance);
    }
    return G;
}

function makeElev(W, H, seed) {
    let a = seed;
    const rnd = () => {
        a |= 0; a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const e = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++)
        e[y * W + x] = Math.sin(x * 0.3) * 800 + Math.cos(y * 0.45) * 1000 + rnd() * 300 - 600;
    return e;
}

function sampleSurface(G, A, W, H) {
    const out = [];
    for (let y = 0.5; y < H; y += 0.61)
        for (let x = 0.3; x < W; x += 0.47)
            out.push(G.Noise.coastSurface(A, W, H, x, y, true), G.Noise.coastSurface(A, W, H, x, y, false), G.Noise.coastElev(50, 50, A, W, H, x, y));
    return out;
}

test("海岸与平地共用插值坐标后，跨经线、极区和扭曲阈值两侧的双精度结果不变", () => {
    const { Noise: N } = loadNoise(false);
    N.setCoastVersion(2);
    const W = 37, H = 19, a = makeElev(W, H, 2);
    const flat = Float32Array.from(a, (_, i) => [0, 0.0022, 0.0023, 1][i % 4]);
    N.setFlatMask(a, flat);
    const values = [];
    for (const x of [-37.01, -0.001, 0, 0.5, 1.1, 2.5, 10.875, 36.99999999999999, 37.5, 75.75]) {
        for (const y of [-0.01, 0.5, 2.875, 5.5, 10.1, 16.5, 18.999, 19.25]) {
            values.push(...N.elevPos(a, W, H, x, y), N.coastSurface(a, W, H, x, y, true));
            values.push(N.coastElev(50, 50, a, W, H, x, y), ...N.elevPos(a, W, H, x, y));
        }
    }
    // 基线取自平地遮罩与岸线各自求双线性权重的旧实现。
    const hash = require("node:crypto").createHash("sha256").update(Float64Array.from(values)).digest("hex");
    assert.equal(hash, "3a38a887801b5f9a67705582f218b25174e146d707a8cf4759405a7f407103cf");
});

for (const [W, H, seed] of [[64, 32, 1], [37, 19, 2], [128, 64, 3]]) {
    test(`coastSD+DT ${W}x${H}: Rust 与 JS 采样逐点精确一致`, () => {
        const GJ = loadNoise(false), GR = loadNoise(true);
        const sj = sampleSurface(GJ, makeElev(W, H, seed), W, H);
        const sr = sampleSurface(GR, makeElev(W, H, seed), W, H);
        assert.deepEqual(sr, sj);
        // 近岸采样点必须有足够多个，否则分块精确距离路径根本没被走过（断言等于没测）
        assert.ok(sj.filter(v => Math.abs(v) < 2).length > 10, "近岸采样覆盖不足");
    });
}
