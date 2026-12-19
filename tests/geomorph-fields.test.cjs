'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..');
const srcPath = path.join(root, 'src', 'sim', 'geomorph-fields.ts');

function loadGeomorphFields() {
    const tsSource = fs.readFileSync(srcPath, 'utf8');
    const { code } = esbuild.transformSync(tsSource, {
        loader: 'ts',
        target: 'es2022',
        sourcefile: 'src/sim/geomorph-fields.ts'
    });
    const sandbox = {
        Math,
        Number,
        Int8Array,
        Uint8Array,
        Int32Array,
        Float32Array,
        Float64Array,
        Boolean,
        Array
    };
    sandbox.self = sandbox;
    sandbox.window = sandbox;
    vm.runInNewContext(code, sandbox, { filename: 'src/sim/geomorph-fields.ts' });
    assert.ok(sandbox.GeomorphFields, 'GeomorphFields should be exported on global scope');
    return sandbox.GeomorphFields;
}

const GeomorphFields = loadGeomorphFields();

/**
 * 构造“川西季风山地”合成世界：
 * - 中部 x = 32 有一条南北走向高大山脉（海拔最高 4600 m），东侧为迎风坡（偏东/东南季风吹向山脉），西侧为背风雨影坡；
 * - 汇聚板块边界沿山脉走向分布；
 * - 山脊高于雪线（3600 m）并有常年积雪。
 */
function buildWesternSichuanWorld() {
    const W = 64;
    const H = 32;
    const cW = 16;
    const cH = 8;
    const N = W * H;
    const cN = cW * cH;

    const elev = new Float32Array(N);
    const Tann = new Float32Array(N);
    const Pann = new Float32Array(N);
    const snow = new Uint8Array(N);
    const snowLine = new Float32Array(N);
    const veg = new Uint8Array(N);
    const dryStress = new Uint8Array(N);
    const Ts = [0, 1, 2, 3].map(() => new Float32Array(N));
    const Ps = [0, 1, 2, 3].map(() => new Float32Array(N));
    const U = [0, 1, 2, 3].map(() => new Float32Array(cN));
    const V = [0, 1, 2, 3].map(() => new Float32Array(cN));

    const q = new Float32Array(N);
    const filled = new Float32Array(N);
    const lake = new Uint8Array(N);
    const deltaSoft = new Float32Array(N);

    const ridgeX = 32;
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const i = y * W + x;
            const dx = x - ridgeX;
            // 南北向高斯山脉，宽 ~5 格，高 4600 m，基底 400 m
            const h = 400 + 4200 * Math.exp(-(dx * dx) / 22);
            elev[i] = h;
            filled[i] = h;
            snowLine[i] = 3600;
            const tSea = 22;
            const ta = tSea - 0.0065 * h;
            Tann[i] = ta;
            // 东侧迎风湿润（1800 mm），西侧背风偏干（550 mm）
            const pa = dx >= 0 ? 1800 : 550;
            Pann[i] = pa;
            dryStress[i] = dx >= 0 ? 15 : 110;
            veg[i] = h > 3800 ? 10 : dx >= 0 ? 210 : 120;
            snow[i] = h > 3700 ? 2 : h > 2800 ? 1 : 0;

            const seasonTempOffset = [0, 8, 0, -8];
            const seasonPrecipShare = [0.2, 0.55, 0.18, 0.07];
            for (let s = 0; s < 4; s++) {
                Ts[s][i] = tSea + seasonTempOffset[s];
                Ps[s][i] = pa * seasonPrecipShare[s];
            }
            if (y === 16 && x >= 32 && x <= 44) {
                q[i] = 120 + (x - 32) * 35;
            }
        }
    }

    // 偏西吹的东南季风：U < 0（向西吹，命中山脉东坡），V > 0（向北吹，网格 -y）
    for (let s = 0; s < 4; s++) {
        const uVal = s === 1 ? -8.0 : -4.0;
        const vVal = s === 1 ? 3.0 : 1.0;
        U[s].fill(uVal);
        V[s].fill(vVal);
    }

    // 沿 x = 32 的汇聚板块边界（南北向）
    const convSegs = [];
    for (let y = 4; y < H - 4; y += 2) {
        convSegs.push(ridgeX, y, ridgeX, y + 2);
    }

    return {
        P: { W, H, cW, cH, elev, bSegs: [Float32Array.from(convSegs), new Float32Array(0), new Float32Array(0)] },
        Cl: { Tann, Pann, snow, snowLine, veg, dryStress, Ts, Ps, weather: { cW, cH, U, V } },
        Hy: { q, qth: 25, filled, lake, deltaSoft },
        cfg: { radius: 1200, seed: 42 }
    };
}

/**
 * 构造“和田干旱山前盆地”合成世界：
 * - 南侧 y >= 20 为高耸昆仑山脉（最高 4400 m），北侧 y <= 15 为平坦封闭塔里木式干旱盆地（海拔 1000 m，filled = 1150 m）；
 * - 极干旱（Pann = 55 mm, dryStress = 238, veg = 4），常年稳定偏西风；
 * - 一条高通量高山冰雪融水河从山口冲出进入山前盆地（另加一条跨日界线河流验证经度循环）。
 */
function buildHotanWorld(options = {}) {
    const { useRivers = true, wrapSeamFan = false } = options;
    const W = 64;
    const H = 32;
    const cW = 16;
    const cH = 8;
    const N = W * H;
    const cN = cW * cH;

    const elev = new Float32Array(N);
    const Tann = new Float32Array(N);
    const Pann = new Float32Array(N);
    const snow = new Uint8Array(N);
    const snowLine = new Float32Array(N);
    const veg = new Uint8Array(N);
    const dryStress = new Uint8Array(N);
    const Ts = [0, 1, 2, 3].map(() => new Float32Array(N));
    const Ps = [0, 1, 2, 3].map(() => new Float32Array(N));
    const U = [0, 1, 2, 3].map(() => new Float32Array(cN));
    const V = [0, 1, 2, 3].map(() => new Float32Array(cN));

    const q = new Float32Array(N);
    const down = new Int32Array(N).fill(-1);
    const filled = new Float32Array(N);
    const lake = new Uint8Array(N);
    const deltaSoft = new Float32Array(N);

    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const i = y * W + x;
            // y <= 15: 平坦盆地 1000 m；16..20: 陡峭山前斜坡；y >= 21: 高原山地 4200 m
            let h = 1000;
            if (y >= 16) {
                const t = Math.min(1, (y - 15) / 5);
                h = 1000 + 3200 * t * t * (3 - 2 * t);
            }
            elev[i] = h;
            // 盆地内部存在 150 m 封闭洼地填平深度
            filled[i] = y <= 14 ? 1150 : h;
            snowLine[i] = 4000;
            const ta = 18 - 0.0065 * h;
            Tann[i] = ta;
            const pa = y >= 20 ? 320 : 55;
            Pann[i] = pa;
            dryStress[i] = y >= 20 ? 120 : 238;
            veg[i] = y >= 20 ? 30 : 4;
            snow[i] = h > 4050 ? 2 : 0;

            for (let s = 0; s < 4; s++) {
                Ts[s][i] = 18 + (s === 1 ? 10 : s === 3 ? -10 : 0);
                Ps[s][i] = pa * 0.25;
            }
        }
    }

    // 稳定东北风（干季风向高度一致）：U = -5, V = -2（网格：-x, +y）
    for (let s = 0; s < 4; s++) {
        U[s].fill(-5.0);
        V[s].fill(-2.0);
    }

    // 构造山前河道：沿 x = 32 从山地 y = 22 流向盆地 y = 10
    const fanX = wrapSeamFan ? 0.2 : 32.5;
    const riverPts = [];
    const riverOffs = [0];
    const qVal = 180;
    for (let y = 22; y >= 10; y--) {
        const rx = wrapSeamFan ? ((fanX + (22 - y) * -0.05) % W + W) % W : fanX;
        riverPts.push(rx, y + 0.5, qVal, 0, 0, 0, 0);
        const ix = Math.floor(rx);
        const cell = y * W + ix;
        q[cell] = qVal;
        if (y > 10) down[cell] = (y - 1) * W + ix;
    }
    riverOffs.push(riverPts.length / 7);

    const Hy = {
        q,
        qth: 20,
        down,
        filled,
        lake,
        deltaSoft
    };
    if (useRivers) {
        Hy.rivers = {
            pts: Float32Array.from(riverPts),
            offs: Int32Array.from(riverOffs)
        };
    }

    return {
        P: { W, H, cW, cH, elev },
        Cl: { Tann, Pann, snow, snowLine, veg, dryStress, Ts, Ps, weather: { cW, cH, U, V } },
        Hy,
        cfg: { radius: 900, seed: 108 }
    };
}

function assertAllFinitePack(pack) {
    const arrays = [
        pack.strikeCos2,
        pack.strikeSin2,
        pack.tectonicActivity,
        pack.wetWindX,
        pack.wetWindY,
        pack.orographicWet,
        pack.localRunoff,
        pack.throughflow,
        pack.glacialIndex,
        pack.aggradation,
        pack.aeolianX,
        pack.aeolianY,
        pack.sandSupply,
        pack.fans.records
    ];
    for (const arr of arrays) {
        for (let i = 0; i < arr.length; i++) {
            assert.ok(Number.isFinite(arr[i]), `Non-finite value at index ${i}`);
        }
    }
}

test('Western Sichuan monsoon mountain: windward vs leeward orographicWet, runoff, glacial, strike', () => {
    const world = buildWesternSichuanWorld();
    const pack = GeomorphFields.build(world);
    assertAllFinitePack(pack);

    // 偏东风（U < 0 -> wetWindX < 0）命中南北向山脉：
    // 东坡（x = 35）高程向西升高（gx < 0），故 gx * wetWindX > 0 => 迎风坡正值
    // 西坡（x = 29）高程向西降低（gx > 0），故 gx * wetWindX < 0 => 背风坡负值
    const windward = GeomorphFields.sampleFields(pack, 35.5, 16.5);
    const leeward = GeomorphFields.sampleFields(pack, 29.5, 16.5);
    const crest = GeomorphFields.sampleFields(pack, 32.5, 16.5);

    assert.ok(windward.wetWindX < -0.5, `Expected westward wet wind, got ${windward.wetWindX}`);
    assert.ok(windward.orographicWet > 0.35, `Windward slope should be positive, got ${windward.orographicWet}`);
    assert.ok(leeward.orographicWet < -0.35, `Leeward slope should be negative, got ${leeward.orographicWet}`);

    // 湿润东坡径流显著高于偏干背风坡
    assert.ok(windward.localRunoff > 0.65, `Wet mountain runoff should be high, got ${windward.localRunoff}`);
    assert.ok(windward.localRunoff > leeward.localRunoff + 0.2, 'Windward runoff should exceed leeward runoff');

    // 河道处过境通量显著高于非河道处
    const onRiver = GeomorphFields.sampleFields(pack, 36.5, 16.5);
    const offRiver = GeomorphFields.sampleFields(pack, 36.5, 8.5);
    assert.ok(onRiver.throughflow > 0.45, `River cell should have high throughflow, got ${onRiver.throughflow}`);
    assert.equal(offRiver.throughflow, 0, 'Non-river cell should have 0 throughflow');

    // 山脊高于雪线，冰川指数高；低地暖坡为 0
    const warmLowland = GeomorphFields.sampleFields(pack, 55.5, 16.5);
    assert.ok(crest.glacialIndex > 0.6, `High snowy crest should have high glacialIndex, got ${crest.glacialIndex}`);
    assert.equal(warmLowland.glacialIndex, 0, 'Warm lowland should have 0 glacialIndex');

    // 南北走向（θ = 90°）：cos(2θ) ≈ -1, sin(2θ) ≈ 0
    assert.ok(crest.strikeCos2 < -0.7, `N-S ridge should have strikeCos2 near -1, got ${crest.strikeCos2}`);
    assert.ok(Math.abs(crest.strikeSin2) < 0.3, `N-S ridge should have strikeSin2 near 0, got ${crest.strikeSin2}`);

    // 汇聚山脉构造活动度远高于远场平原
    assert.ok(crest.tectonicActivity > 0.7, `Convergent ridge tectonicActivity should be high, got ${crest.tectonicActivity}`);
    assert.ok(warmLowland.tectonicActivity < 0.2, `Far plain tectonicActivity should be low, got ${warmLowland.tectonicActivity}`);
});

test('Hotan arid piedmont basin: low localRunoff, high aggradation & sandSupply, zero aggradation on steep ridge', () => {
    const world = buildHotanWorld({ useRivers: true });
    const pack = GeomorphFields.build(world);
    assertAllFinitePack(pack);

    const basin = GeomorphFields.sampleFields(pack, 20.5, 8.5);
    const steepFront = GeomorphFields.sampleFields(pack, 20.5, 18.0);

    // 干旱盆地局部径流趋近于 0
    assert.ok(basin.localRunoff < 0.03, `Hyper-arid basin localRunoff should be ~0, got ${basin.localRunoff}`);

    // 盆地堆积夷平掩膜高，陡峭基岩山坡为 0
    assert.ok(basin.aggradation > 0.7, `Flat filled basin aggradation should be high, got ${basin.aggradation}`);
    assert.equal(steepFront.aggradation, 0, `Steep bedrock front aggradation should be 0, got ${steepFront.aggradation}`);

    // 干旱、低植被、平坦盆地沙源充足，陡山坡为 0
    assert.ok(basin.sandSupply > 0.55, `Arid bare basin sandSupply should be high, got ${basin.sandSupply}`);
    assert.equal(steepFront.sandSupply, 0, 'Steep mountain front should have 0 sandSupply');

    // 稳定风向的 aeolian 矢量模长接近 1
    const aeolianMag = Math.hypot(basin.aeolianX, basin.aeolianY);
    assert.ok(aeolianMag > 0.85, `Steady wind should give high aeolian steadiness, got ${aeolianMag}`);
});

test('Alluvial fan detection at mountain-to-basin mouth, smooth cone profile, and radial rills', () => {
    const world = buildHotanWorld({ useRivers: true });
    const pack = GeomorphFields.build(world);

    assert.ok(pack.fans.count >= 1, `Expected at least 1 alluvial fan, got ${pack.fans.count}`);

    const rec = pack.fans.records;
    const apexX = rec[0];
    const apexY = rec[1];
    const dirX = rec[2];
    const dirY = rec[3];
    const radius = rec[4];
    const halfAngle = rec[5];

    // 扇顶和扇缘平滑归零
    const atApex = GeomorphFields.sampleFanDelta(pack, apexX, apexY);
    assert.equal(atApex.lift, 0, 'Fan lift must be 0 at exact apex');
    assert.equal(atApex.channelCut, 0, 'Fan channelCut must be 0 at exact apex');
    assert.equal(atApex.fanMask, 0, 'Fan mask must be 0 at exact apex');

    const atOuter = GeomorphFields.sampleFanDelta(pack, apexX + dirX * (radius + 0.05), apexY + dirY * (radius + 0.05));
    assert.equal(atOuter.lift, 0, 'Fan lift must be 0 outside perimeter');
    assert.equal(atOuter.fanMask, 0, 'Fan mask must be 0 outside perimeter');

    // 扇体中段（0.35 R）有显著圆锥抬升，且由内向外衰减
    const upperMid = GeomorphFields.sampleFanDelta(pack, apexX + dirX * radius * 0.28, apexY + dirY * radius * 0.28);
    const lowerMid = GeomorphFields.sampleFanDelta(pack, apexX + dirX * radius * 0.72, apexY + dirY * radius * 0.72);
    assert.ok(upperMid.lift > 5, `Upper-mid fan should have conical lift > 5m, got ${upperMid.lift}`);
    assert.ok(upperMid.fanMask > lowerMid.fanMask && lowerMid.fanMask > 0, 'Fan mask should decay monotonically outward');

    // 放射状分流细沟调制：在中扇沿角度扫描应出现正的 channelCut 与接近 0 的扇间脊
    let maxCut = 0;
    let minCut = Infinity;
    const rProbe = radius * 0.45;
    for (let k = -10; k <= 10; k++) {
        const ang = (k / 12) * halfAngle;
        const c = Math.cos(ang);
        const s = Math.sin(ang);
        const px = apexX + (dirX * c - dirY * s) * rProbe;
        const py = apexY + (dirX * s + dirY * c) * rProbe;
        const sample = GeomorphFields.sampleFanDelta(pack, px, py);
        if (sample.channelCut > maxCut) maxCut = sample.channelCut;
        if (sample.channelCut < minCut) minCut = sample.channelCut;
    }
    assert.ok(maxCut > 0.5, `Mid-fan radial rills should produce positive channelCut, got max=${maxCut}`);
    assert.ok(minCut < maxCut * 0.25, `Interfluves should have much smaller cut than rills: min=${minCut}, max=${maxCut}`);

    // 验证无 Hy.rivers 时通过 Hy.down / Hy.q 兜底也能检测到山口冲积扇
    const fallbackWorld = buildHotanWorld({ useRivers: false });
    const fallbackPack = GeomorphFields.build(fallbackWorld);
    assertAllFinitePack(fallbackPack);
    assert.ok(fallbackPack.fans.count >= 1, 'Fallback Hy.down/Hy.q path should also detect mountain-front fan');
});

test('Longitude wrap continuity for sampleFields and sampleFanDelta across x = 0 / W seam', () => {
    const world = buildHotanWorld({ useRivers: true, wrapSeamFan: true });
    const pack = GeomorphFields.build(world);
    assertAllFinitePack(pack);
    assert.ok(pack.fans.count >= 1, 'Expected alluvial fan near longitude seam');

    const W = pack.W;
    const rec = pack.fans.records;
    const apexY = rec[1];
    const dirY = rec[3];
    const probeY = apexY + dirY * rec[4] * 0.35;

    // 跨越 x = 0 / W 接缝时，sampleFanDelta 必须连续一致
    const leftOfSeam = GeomorphFields.sampleFanDelta(pack, W - 0.002, probeY);
    const rightOfSeam = GeomorphFields.sampleFanDelta(pack, 0.002, probeY);
    assert.ok(leftOfSeam.lift > 1 && rightOfSeam.lift > 1, 'Fan should span across x = 0 / W seam');
    assert.ok(
        Math.abs(leftOfSeam.lift - rightOfSeam.lift) < 1.5,
        `Fan lift should be continuous across seam: left=${leftOfSeam.lift}, right=${rightOfSeam.lift}`
    );

    // 跨越 x = 0 / W 接缝时，sampleFields 双线性插值必须连续且零 NaN
    const fLeft = GeomorphFields.sampleFields(pack, W - 0.001, 14.3);
    const fRight = GeomorphFields.sampleFields(pack, 0.001, 14.3);
    for (const key of Object.keys(fLeft)) {
        assert.ok(Number.isFinite(fLeft[key]), `sampleFields.${key} finite`);
        assert.ok(
            Math.abs(fLeft[key] - fRight[key]) < 0.02,
            `sampleFields.${key} continuous across seam: ${fLeft[key]} vs ${fRight[key]}`
        );
    }
});

test('Zero-allocation out object reuse and non-finite/pole input safety', () => {
    const world = buildWesternSichuanWorld();
    const pack = GeomorphFields.build(world);

    const fieldOut = {
        strikeCos2: 0,
        strikeSin2: 0,
        tectonicActivity: 0,
        wetWindX: 0,
        wetWindY: 0,
        orographicWet: 0,
        localRunoff: 0,
        throughflow: 0,
        glacialIndex: 0,
        aggradation: 0,
        aeolianX: 0,
        aeolianY: 0,
        sandSupply: 0
    };
    const retField = GeomorphFields.sampleFields(pack, -12.3, 999, fieldOut);
    assert.strictEqual(retField, fieldOut, 'sampleFields should reuse provided out object');
    for (const key of Object.keys(fieldOut)) {
        assert.ok(Number.isFinite(fieldOut[key]), `Pole/wrapped sampleFields.${key} must be finite`);
    }

    const nanField = GeomorphFields.sampleFields(pack, Number.NaN, Number.POSITIVE_INFINITY, fieldOut);
    for (const key of Object.keys(nanField)) {
        assert.ok(Number.isFinite(nanField[key]), `NaN-input sampleFields.${key} must be finite`);
    }

    const fanOut = { lift: 0, channelCut: 0, fanMask: 0 };
    const retFan = GeomorphFields.sampleFanDelta(pack, Number.NaN, -5, fanOut);
    assert.strictEqual(retFan, fanOut, 'sampleFanDelta should reuse provided out object');
    assert.ok(Number.isFinite(fanOut.lift) && Number.isFinite(fanOut.channelCut) && Number.isFinite(fanOut.fanMask));
});

test('Flat terrain without tectonic boundary keeps strike confidence near zero', () => {
    const W = 32;
    const H = 16;
    const N = W * H;
    const elev = new Float32Array(N).fill(400);
    // Tiny numerical jitter (0.1 m) should not be amplified into unit-length strike vectors
    for (let i = 0; i < N; i++) {
        elev[i] += ((i * 37) % 11) * 0.01;
    }
    const pack = GeomorphFields.build({
        P: { W, H, elev },
        cfg: { radius: 6371, seed: 7 }
    });
    const s = GeomorphFields.sampleFields(pack, 16.5, 8.5);
    const mag = Math.hypot(s.strikeCos2, s.strikeSin2);
    assert.ok(mag < 0.05, `Flat terrain should decay strike confidence near zero, got ${mag}`);
});
