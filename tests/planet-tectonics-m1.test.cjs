'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');

global.self = global.window = global;
const R = path.join(__dirname, '..', 'site/engine/');
require(R + 'app/config.js');
for (const n of ['noise-core', 'noise', 'military', 'terrain-coast', 'planet', 'geomorph-fields']) {
    require(R + 'core/' + n + '.js');
}

function buildSamplePlanet(seed = 602423356, res = 360) {
    const state = Config.defaults();
    state.seed = seed;
    state.res = res;
    const cfg = Config.toCfg(state);
    return { cfg, P: Planet.build(cfg, () => {}) };
}

test('M1: Planet.build 输出完整的构造底图、4 类基岩、可蚀性、年代与连续走向场', () => {
    const { P } = buildSamplePlanet();
    const N = P.W * P.H;

    assert.ok(
        P.upliftRate instanceof Float32Array && P.upliftRate.length === N,
        'upliftRate 应为全分辨率 Float32Array'
    );
    assert.ok(P.lithology instanceof Uint8Array && P.lithology.length === N, 'lithology 应为全分辨率 Uint8Array');
    assert.ok(
        P.erodibility instanceof Float32Array && P.erodibility.length === N,
        'erodibility 应为全分辨率 Float32Array'
    );
    assert.ok(
        P.tectonicType instanceof Uint8Array && P.tectonicType.length === N,
        'tectonicType 应为全分辨率 Uint8Array'
    );
    assert.ok(P.orogenAge instanceof Float32Array && P.orogenAge.length === N, 'orogenAge 应为全分辨率 Float32Array');
    assert.ok(
        P.tectonicStrikeCos2 instanceof Int8Array && P.tectonicStrikeCos2.length === N,
        'tectonicStrikeCos2 应为全分辨率 Int8Array'
    );
    assert.ok(
        P.tectonicStrikeSin2 instanceof Int8Array && P.tectonicStrikeSin2.length === N,
        'tectonicStrikeSin2 应为全分辨率 Int8Array'
    );

    const lithCount = [0, 0, 0, 0];
    const lithK = [0, 0, 0, 0];
    let activeCount = 0;
    let activeAgeSum = 0;
    let cratonOrAncientCount = 0;
    let cratonOrAncientAgeSum = 0;
    let obliqueStrikeCount = 0;

    for (let i = 0; i < N; i++) {
        const l = P.lithology[i];
        assert.ok(l >= 0 && l <= 3, `基岩类型应落在 0..3，实际为 ${l}`);
        const k = P.erodibility[i];
        assert.ok(Number.isFinite(k) && k >= 0.25 - 1e-5 && k <= 1.85 + 1e-5, `可蚀性越界: ${k}`);
        const age = P.orogenAge[i];
        assert.ok(Number.isFinite(age) && age >= 0 && age <= 1, `造山年代越界: ${age}`);
        const tt = P.tectonicType[i];
        assert.ok(tt >= 0 && tt <= 4, `构造类型越界: ${tt}`);

        if (tt === 0 || age >= 0.72) assert.equal(Math.abs(P.upliftRate[i]), 0);
        if (P.elev[i] > 0) {
            lithCount[l]++;
            lithK[l] += k;
            if ((tt === 1 || tt === 2) && Math.abs(P.upliftRate[i]) > 200) {
                activeCount++;
                activeAgeSum += age;
            }
            if (tt === 0 && Math.abs(P.upliftRate[i]) < 1e-3) {
                cratonOrAncientCount++;
                cratonOrAncientAgeSum += age;
            }
        }
        if (Math.abs(P.tectonicStrikeSin2[i]) > 32) {
            obliqueStrikeCount++;
        }
    }

    for (let l = 0; l < 4; l++) {
        assert.ok(lithCount[l] > 20, `陆地基岩类别 ${l} 应有合理分布，实际格数 ${lithCount[l]}`);
    }
    const meanK = lithK.map((sum, idx) => sum / lithCount[idx]);
    assert.ok(meanK[0] < meanK[1], `酸性结晶岩应比基性玄武岩更抗蚀: ${meanK[0]} vs ${meanK[1]}`);
    assert.ok(meanK[1] < meanK[2], `基性玄武岩应比碳酸盐岩更抗蚀: ${meanK[1]} vs ${meanK[2]}`);
    assert.ok(meanK[2] < meanK[3], `碳酸盐岩应比碎屑沉积岩更抗蚀: ${meanK[2]} vs ${meanK[3]}`);

    assert.ok(activeCount > 50, '应存在活跃碰撞/俯冲造山带');
    assert.ok(cratonOrAncientCount > 500, '应存在稳定克拉通或古老零抬升区');
    assert.ok(
        activeAgeSum / activeCount < 0.4,
        `活跃造山带平均年代应偏年轻，实际为 ${(activeAgeSum / activeCount).toFixed(3)}`
    );
    assert.ok(
        cratonOrAncientAgeSum / cratonOrAncientCount > 0.75,
        `克拉通/古老造山带平均年代应偏老，实际为 ${(cratonOrAncientAgeSum / cratonOrAncientCount).toFixed(3)}`
    );
    assert.ok(
        obliqueStrikeCount > 200,
        `连续构造走向应包含大量斜向分量（非纯横竖阶梯），实际格数 ${obliqueStrikeCount}`
    );
});

test('M1: GeomorphFields.build 正确消费连续构造走向场与活跃抬升率', () => {
    const { cfg, P } = buildSamplePlanet(602423356, 360);
    const pack = GeomorphFields.build({ P, cfg });
    const N = P.W * P.H;

    assert.equal(pack.strikeCos2.length, N);
    assert.equal(pack.strikeSin2.length, N);
    assert.equal(pack.tectonicActivity.length, N);

    let oblique = 0;
    let highAct = 0;
    for (let i = 0; i < N; i++) {
        if (Math.abs(pack.strikeSin2[i]) > 25) oblique++;
        if (pack.tectonicActivity[i] > 140) highAct++;
    }
    assert.ok(oblique > 200, `L1 控制场走向应继承连续斜向分量，实际 ${oblique}`);
    assert.ok(highAct > 100, `L1 构造活跃度应识别活跃造山带，实际 ${highAct}`);
});

test('M1: Planet.build 在相同种子下保持严格确定性', () => {
    const a = buildSamplePlanet(1234567, 240).P;
    const b = buildSamplePlanet(1234567, 240).P;
    assert.deepEqual(a.elev, b.elev);
    assert.deepEqual(a.upliftRate, b.upliftRate);
    assert.deepEqual(a.lithology, b.lithology);
    assert.deepEqual(a.erodibility, b.erodibility);
    assert.deepEqual(a.orogenAge, b.orogenAge);
    assert.deepEqual(a.tectonicStrikeCos2, b.tectonicStrikeCos2);
    assert.deepEqual(a.tectonicStrikeSin2, b.tectonicStrikeSin2);
});
