'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

global.self = global.window = global;
const ROOT = path.join(__dirname, '..');
const R = path.join(ROOT, 'site/engine/');
require(R + 'app/config.js');
for (const n of [
    'noise-core',
    'noise',
    'military',
    'terrain-coast',
    'planet',
    'terrain-evolve',
    'climate-normals',
    'climate'
]) {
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
                vegProtect[i] = x < 24 ? 0.85 : 0.3;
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
        { steps: 5, duration: 0.5, finalGlacialPass: true }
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
    state.res = 360;
    const cfg = Config.toCfg(state);
    const P = Planet.build(cfg, () => {});
    const K1 = Climate.simulate(P, cfg, () => {}, true);
    assert.equal(K1.cW, 180);
    assert.equal(P.cW, 360);
    const Cl1 = Climate.derive(P, K1, cfg, () => {}, true);

    TerrainEvolve.evolve(P, Cl1, cfg, { steps: 5, duration: 0.5, finalGlacialPass: false, accumulateOutputs: false });
    const K2 = Climate.simulate(P, cfg, () => {}, true);
    const Cl2 = Climate.derive(P, K2, cfg, () => {}, true);
    TerrainEvolve.evolve(P, Cl2, cfg, { steps: 5, duration: 0.5, finalGlacialPass: true, accumulateOutputs: true });

    const finalClimate = Climate.simulate(P, cfg, () => {});
    assert.equal(finalClimate.cW, P.cW);
    assert.ok(Climate.derive(P, finalClimate, cfg, () => {}).cropRain.some((v) => v > 0));
    const N = P.W * P.H;
    assert.ok(P.aeolian.some((v) => v > 0));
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

function runGrid(g, options) {
    return TerrainEvolve.runGlobalErode(
        g.W,
        g.H,
        g.elev,
        g.uplift,
        g.erodibility,
        g.runoff,
        g.vegProtect,
        g.paleoGlacial,
        g.evap,
        {
            steps: 1,
            diffBase: 0,
            glacialK: 0,
            flexuralR: 0,
            ...options
        }
    );
}

function basin() {
    const g = makeSyntheticGrid(16, 8);
    g.elev.fill(500);
    g.elev[64] = -10;
    g.elev[72] = 100;
    g.evap.fill(0);
    return g;
}

for (const wasm of [false, true]) {
    test('M2.1: 洼地反坡、泥沙收支与两段时间一致性 ' + (wasm ? 'WASM' : 'JS'), async () => {
        if (wasm) TerrainEvolve.bindGlobalErode(await loadWasmInstance());
        else TerrainEvolve.bindGlobalErodeFallback();
        const g = basin();
        const dry = runGrid(g, { gDep: 0 });
        assert.equal(dry.outElev[72], 100);
        assert.ok(dry.outSediment.every((v) => v === 0));
        assert.equal(dry.budget[1], 0);

        g.uplift.fill(100);
        const one = runGrid(g, { steps: 10, kBase: 0 });
        const half = runGrid(g, { steps: 5, duration: 0.5, kBase: 0 });
        const two = runGrid({ ...g, elev: half.outElev }, { steps: 5, duration: 0.5, kBase: 0 });
        assert.deepEqual(one.outElev, two.outElev);
        assert.ok(Math.abs(two.outElev[72] - 122) < 1e-4);

        const mountain = makeSyntheticGrid();
        mountain.uplift.fill(0);
        const flux = runGrid(mountain, {});
        const [cut, deposited, ocean, trapped] = flux.budget;
        assert.ok(cut > 0 && deposited > 0 && ocean > 0);
        assert.ok(Math.abs(cut - deposited - ocean - trapped) < cut * 1e-10);
        let net = 0;
        for (let i = 0; i < mountain.elev.length; i++) {
            const lat = ((Math.floor(i / mountain.W) + 0.5) / mountain.H - 0.5) * Math.PI;
            net += (mountain.elev[i] - flux.outElev[i]) * 900 * Math.max(0.08, Math.cos(lat));
        }
        assert.ok(Math.abs(net - ocean - trapped) < cut * 1e-5);
        const full = runGrid(mountain, { steps: 10 });
        const first = runGrid(mountain, { steps: 5, duration: 0.5 });
        const second = runGrid({ ...mountain, elev: first.outElev }, { steps: 5, duration: 0.5 });
        assert.deepEqual(full.outElev, second.outElev);
        assert.deepEqual(full.outErosionRate, second.outErosionRate);
        assert.ok(runGrid(g, { steps: 0 }).budget.every((v) => v === 0));
        assert.equal(TerrainEvolve.isWasmBound(), wasm);
    });
}

test('M2.1: 旧 WASM 缺少新增槽位时不写地址零，解绑后重试', () => {
    const memory = new WebAssembly.Memory({ initial: 1 });
    const bytes = new Uint8Array(memory.buffer);
    bytes.fill(23);
    TerrainEvolve.bindGlobalErode({
        exports: {
            memory,
            global_erode_prepare: () => 1,
            global_erode_buffer: (slot) => (slot < 11 ? 16 : 0),
            global_erode_run: () => {
                bytes[0] = 0;
            }
        }
    });
    assert.equal(runGrid(basin(), { gDep: 0 }).outElev[72], 100);
    assert.equal(TerrainEvolve.isWasmBound(), false);
    assert.ok(bytes.every((v) => v === 23));
});

test('M2.1: 冷季降水控制冰川，干季风速控制沙源', () => {
    const P = { W: 2, H: 1, elev: [1000, 1000] };
    const fields = TerrainEvolve.buildDrivingFields(P, {
        Pann: [300, 300],
        snowLine: [1200, 1200],
        dryStress: [255, 255],
        veg: [0, 0],
        Ps: [
            [300, 0],
            [0, 300]
        ],
        Ts: [
            [0, 0],
            [30, 30]
        ],
        weather: {
            cW: 2,
            cH: 1,
            U: [
                [0, 0],
                [12, 12]
            ],
            V: [
                [0, 0],
                [0, 0]
            ]
        }
    });
    assert.ok(fields.paleoGlacial[0] > fields.paleoGlacial[1]);
    assert.ok(fields.aeolian[0] > fields.aeolian[1]);
});

test('M2.1: 相同物理曲率的扩散与相同坡降的源头侵蚀跨分辨率一致', () => {
    function measure(km) {
        const W = 480 / km,
            H = W / 2 + 1;
        const g = makeSyntheticGrid(W, H);
        const i = Math.floor(H / 2) * W + W / 2;
        g.elev.fill(500);
        g.uplift.fill(0);
        g.evap.fill(0);
        g.runoff.fill(1);
        g.erodibility.fill(1);
        g.vegProtect.fill(0.5);
        for (let j = 0; j < W * H; j++) g.elev[j] = 500 + 0.01 * (((j % W) - W / 2) * km) ** 2;
        const diff = runGrid(g, { cellKm: km, steps: 10, kBase: 0, diffBase: 0.25 }).outElev[i] - 500;
        g.elev.fill(0);
        g.elev[i] = km * 2;
        g.elev[i - 1] = -10; // 两个网格均选正西出口，避免对角线投影差异。
        const cut = runGrid(g, { cellKm: km, mExp: 0.5, gDep: 0, kBase: 0.001 }).outErosionRate[i];
        return { diff, cut };
    }
    const a = measure(30),
        b = measure(15);
    assert.ok(a.diff > 0 && Math.abs(a.diff - b.diff) < 0.001);
    // 单格源头汇水面积随格距平方变化，m=0.5 时剥蚀强度随格距线性变化。
    assert.ok(a.cut > 0 && Math.abs(a.cut - 2 * b.cut) < 0.0001);
});

test('M2.1: 冰川下切槽底并削低两侧谷壁，关闭冰蚀不写冰蚀量', async () => {
    TerrainEvolve.bindGlobalErode(await loadWasmInstance());
    const g = basin();
    g.elev.fill(0);
    g.paleoGlacial.fill(1);
    for (let y = 0; y < 7; y++)
        for (let x = 0; x < 16; x++) {
            g.elev[y * 16 + x] = (7 - y) * 80 + Math.min(4, Math.abs(x - 8)) * 300;
        }
    const bare = runGrid(g, { kBase: 0, steps: 10 });
    const ice = runGrid(g, { kBase: 0, glacialK: 1, steps: 10 });
    const i = 3 * g.W + 8;
    assert.ok(bare.outGlacialErosion.every((v) => v === 0));
    assert.ok(ice.outElev[i] < bare.outElev[i]);
    for (const j of [i - 1, i + 1]) {
        assert.ok(ice.outElev[j] - ice.outElev[i] < bare.outElev[j] - bare.outElev[i]);
    }
});

test('M2.1: 全陆地内流出口接收泥沙，填高限幅的余量独立记账', () => {
    const g = basin();
    g.elev[64] = 500;
    g.evap[72] = 1;
    g.runoff[72] = 0.1;
    const res = runGrid(g, { kBase: 3 });
    const [cut, dep, ocean, trapped] = res.budget;
    assert.equal(ocean, 0);
    assert.ok(res.outSediment[72] > 0 && trapped > 0);
    assert.ok(Math.abs(cut - dep - trapped) < cut * 1e-10);
});
