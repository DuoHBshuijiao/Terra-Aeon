'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

global.self = global.window = global;
const ROOT = path.join(__dirname, '..');
const R = path.join(ROOT, 'site/engine/');
require(R + 'app/config.js');
for (const n of ['noise-core', 'noise', 'military', 'terrain-coast', 'planet', 'terrain-evolve', 'climate-normals', 'climate']) {
    require(R + 'core/' + n + '.js');
}

const wasmBytes = fs.readFileSync(path.join(ROOT, 'site/engine/app/terrain-analysis.wasm'));

async function loadWasmInstance() {
    const { instance } = await WebAssembly.instantiate(wasmBytes);
    return instance;
}

function makeSyntheticGrid(W = 48, H = 24) {
    const N = W * H;
    const elev = new Float32Array(N);
    const uplift = new Float32Array(N);
    const erodibility = new Float32Array(N).fill(1.0);
    const runoff = new Float32Array(N).fill(1.0);
    const vegProtect = new Float32Array(N).fill(0.5);
    const paleoGlacial = new Float32Array(N).fill(0.0);
    const evap = new Float32Array(N).fill(0.1);

    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const i = y * W + x;
            // 东西向大陆：中间山脊 x=24，西坡湿润迎风，东坡干旱背风
            const dx = Math.abs(x - 24);
            const dy = Math.abs(y - 12);
            if (dx < 16 && dy < 9) {
                const ridge = Math.exp(-((x - 24) * (x - 24)) / 18) * 3200;
                const base = 260 * (1 - dx / 18) * (1 - dy / 10);
                elev[i] = Math.max(20, base + ridge);
                if (dx < 4 && dy < 7) uplift[i] = 1800;
                erodibility[i] = dx < 3 ? 0.48 : 1.25;
                runoff[i] = x < 24 ? 2.2 : 0.22;
                vegProtect[i] = x < 24 ? 0.85 : 0.30;
                paleoGlacial[i] = y < 6 || elev[i] > 2400 ? 0.75 : 0.0;
                evap[i] = x > 28 ? 0.95 : 0.05;
            } else {
                elev[i] = -1500;
            }
        }
    }
    return { W, H, elev, uplift, erodibility, runoff, vegProtect, paleoGlacial, evap };
}

test('M2: global_erode Rust WASM 与 JS 兜底逐格精度一致', async () => {
    const instance = await loadWasmInstance();
    const g = makeSyntheticGrid(48, 24);
    const opts = {
        steps: 6,
        cellKm: 32,
        kBase: 0.38,
        mExp: 0.48,
        nExp: 1.0,
        gDep: 0.85,
        diffBase: 0.42,
        maxSlopeTan: 0.55,
        glacialK: 0.65,
        flexuralR: 3,
        finalGlacialPass: true
    };

    TerrainEvolve.bindGlobalErodeFallback();
    assert.equal(TerrainEvolve.isWasmBound(), false);
    const jsRes = TerrainEvolve.runGlobalErode(
        g.W,
        g.H,
        g.elev,
        g.uplift,
        g.erodibility,
        g.runoff,
        g.vegProtect,
        g.paleoGlacial,
        g.evap,
        opts
    );

    assert.equal(TerrainEvolve.bindGlobalErode(instance), true);
    assert.equal(TerrainEvolve.isWasmBound(), true);
    const wasmRes = TerrainEvolve.runGlobalErode(
        g.W,
        g.H,
        g.elev,
        g.uplift,
        g.erodibility,
        g.runoff,
        g.vegProtect,
        g.paleoGlacial,
        g.evap,
        opts
    );

    let maxElevDiff = 0;
    let maxSedDiff = 0;
    let maxErDiff = 0;
    let maxGlDiff = 0;
    for (let i = 0; i < g.W * g.H; i++) {
        assert.ok(Number.isFinite(wasmRes.outElev[i]), `WASM outElev[${i}] 应有限`);
        maxElevDiff = Math.max(maxElevDiff, Math.abs(wasmRes.outElev[i] - jsRes.outElev[i]));
        maxSedDiff = Math.max(maxSedDiff, Math.abs(wasmRes.outSediment[i] - jsRes.outSediment[i]));
        maxErDiff = Math.max(maxErDiff, Math.abs(wasmRes.outErosionRate[i] - jsRes.outErosionRate[i]));
        maxGlDiff = Math.max(maxGlDiff, Math.abs(wasmRes.outGlacialErosion[i] - jsRes.outGlacialErosion[i]));
    }
    assert.ok(maxElevDiff < 1e-2, `outElev Rust vs JS 偏差过大: ${maxElevDiff}`);
    assert.ok(maxSedDiff < 1e-2, `outSediment Rust vs JS 偏差过大: ${maxSedDiff}`);
    assert.ok(maxErDiff < 1e-2, `outErosionRate Rust vs JS 偏差过大: ${maxErDiff}`);
    assert.ok(maxGlDiff < 1e-2, `outGlacialErosion Rust vs JS 偏差过大: ${maxGlDiff}`);
});

test('M2: 连续多次调用不残留脏数据（steps=0 清零输出缓冲）', async () => {
    const instance = await loadWasmInstance();
    TerrainEvolve.bindGlobalErode(instance);
    const g = makeSyntheticGrid(32, 16);
    const r1 = TerrainEvolve.runGlobalErode(
        g.W,
        g.H,
        g.elev,
        g.uplift,
        g.erodibility,
        g.runoff,
        g.vegProtect,
        g.paleoGlacial,
        g.evap,
        { steps: 5, finalGlacialPass: true }
    );
    let anySed = 0;
    for (let i = 0; i < r1.outSediment.length; i++) anySed += r1.outSediment[i];
    assert.ok(anySed > 0, '首轮应产生沉积输出');

    const r0 = TerrainEvolve.runGlobalErode(
        g.W,
        g.H,
        g.elev,
        g.uplift,
        g.erodibility,
        g.runoff,
        g.vegProtect,
        g.paleoGlacial,
        g.evap,
        { steps: 0, finalGlacialPass: false }
    );
    for (let i = 0; i < g.W * g.H; i++) {
        assert.equal(r0.outSediment[i], 0, 'steps=0 时 outSediment 必须全 0');
        assert.equal(r0.outErosionRate[i], 0, 'steps=0 时 outErosionRate 必须全 0');
        assert.equal(r0.outGlacialErosion[i], 0, 'steps=0 时 outGlacialErosion 必须全 0');
    }
});

test('M2: 缺失导出与运行时 trap 自动解绑并降级到 JS 兜底', () => {
    assert.equal(TerrainEvolve.bindGlobalErode({ exports: {} }), false);
    assert.equal(TerrainEvolve.isWasmBound(), false);

    const fakeMem = new WebAssembly.Memory({ initial: 1 });
    const trappingInstance = {
        exports: {
            memory: fakeMem,
            global_erode_prepare() {
                return 1;
            },
            global_erode_buffer() {
                return 16;
            },
            global_erode_run() {
                throw new WebAssembly.RuntimeError('unreachable');
            }
        }
    };
    assert.equal(TerrainEvolve.bindGlobalErode(trappingInstance), true);
    const g = makeSyntheticGrid(8, 6);
    const res = TerrainEvolve.runGlobalErode(
        g.W,
        g.H,
        g.elev,
        g.uplift,
        g.erodibility,
        g.runoff,
        g.vegProtect,
        g.paleoGlacial,
        g.evap,
        { steps: 2 }
    );
    assert.equal(TerrainEvolve.isWasmBound(), false, 'trap 后必须自动解绑');
    assert.equal(res.outElev.length, g.W * g.H);
});

test('M2: 完整星球气候-植被回流演化产出沉积/剥蚀/冰蚀场且保持数值稳定', async () => {
    const instance = await loadWasmInstance();
    TerrainEvolve.bindGlobalErode(instance);

    const state = Config.defaults();
    state.seed = 602423356;
    state.res = 240;
    const cfg = Config.toCfg(state);
    const P = Planet.build(cfg, () => {});
    const K1 = Climate.simulate(P, cfg, () => {});
    const Cl1 = Climate.derive(P, K1, cfg, () => {});

    TerrainEvolve.evolve(P, Cl1, cfg, { steps: 5, finalGlacialPass: false, accumulateOutputs: false });
    const K2 = Climate.simulate(P, cfg, () => {});
    const Cl2 = Climate.derive(P, K2, cfg, () => {});
    TerrainEvolve.evolve(P, Cl2, cfg, { steps: 5, finalGlacialPass: true, accumulateOutputs: true });

    const N = P.W * P.H;
    assert.ok(P.sedimentDepth instanceof Float32Array && P.sedimentDepth.length === N);
    assert.ok(P.erosionRate instanceof Float32Array && P.erosionRate.length === N);
    assert.ok(P.glacialErosion instanceof Float32Array && P.glacialErosion.length === N);

    let sedCells = 0;
    let erCells = 0;
    let glCells = 0;
    for (let i = 0; i < N; i++) {
        assert.ok(Number.isFinite(P.elev[i]), `演化后高程应有限: i=${i}`);
        assert.ok(P.elev[i] > -12000 && P.elev[i] < 12000, `演化后高程越界: ${P.elev[i]}`);
        if (P.sedimentDepth[i] > 0.1) sedCells++;
        if (P.erosionRate[i] > 0.1) erCells++;
        if (P.glacialErosion[i] > 0.1) glCells++;
    }
    assert.ok(sedCells > 50, `应有合理数量的沉积格，实际 ${sedCells}`);
    assert.ok(erCells > 200, `应有合理数量的剥蚀格，实际 ${erCells}`);
    assert.ok(glCells > 20, `应有合理数量的冰蚀格，实际 ${glCells}`);
});
