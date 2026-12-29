'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { buildSync } = require('esbuild');
const mod = {};
const bundle = buildSync({
    stdin: {
        contents: `export {alpineGLSL} from '../src/globe/globe-alpine.js';
            export {biomeGLSL} from '../src/globe/globe-biome-material.js';
            export {createTerrainMaterial} from '../src/globe/globe-terrain-material.js';
            export {Vector3} from 'three';`,
        resolveDir: __dirname
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false
});
new Function('module', bundle.outputFiles[0].text)(mod);
const { alpineGLSL, biomeGLSL, createTerrainMaterial, Vector3 } = mod.exports;

function scalarShader(name, source = alpineGLSL) {
    const [, params, body] = source.match(new RegExp('float ' + name + '\\(([^)]+)\\)\\s*\\{([^}]+)\\}'));
    const smoothstep = (low, high, value) => {
        const t = Math.max(0, Math.min(1, (value - low) / (high - low)));
        return t * t * (3 - 2 * t);
    };
    return new Function(
        'smoothstep',
        'fract',
        'abs',
        params.replaceAll('float ', ''),
        body.replaceAll('float ', 'let ')
    ).bind(null, smoothstep, (x) => x - Math.floor(x), Math.abs);
}

test('雪岩 · 雪边随像素覆盖放宽，但远景干坡和无雪季仍露岩', () => {
    const width = scalarShader('atlasSnowWidth');
    const snow = scalarShader('atlasAlpineSnow');
    let priorWidth = 0;
    let priorContrast = 1;
    for (let i = 0; i < 80; i++) {
        const blur = width(i * 0.4);
        assert.ok(blur >= priorWidth && blur <= 0.26);
        assert.equal(snow(0, 0, 1, 1, 1, 0.6, blur), 0);
        assert.equal(snow(0.88, 1, 0, 0, 0.5, 0, blur), 0);
        const edge = (mass) => snow(mass, 0, 0, 0, 0.5, 0, blur);
        const contrast = edge(0.45) - edge(0.41);
        assert.ok(contrast <= priorContrast + 1e-8);
        priorContrast = contrast;
        priorWidth = blur;
    }
    assert.ok(priorContrast < 0.15 && width(0) < width(20));
});

test('风积纹理 · 沙脊和冰沟在 4096 米分块边界同相，裂隙低于分辨率后淡出', () => {
    const frame = biomeGLSL.match(/atlasDriftFrame=mat3\(([^)]+)\)/)[1].split(',').map(Number);
    assert.equal(frame.length, 9);
    assert.ok(frame.every((coefficient) => Number.isInteger(coefficient * 8)));
    const wind = new Vector3(frame[0], frame[3], frame[6]).normalize();
    assert.ok(wind.dot(new Vector3(0.71, 0.43, 0.56).normalize()) > 0.999);
    const crack = scalarShader('atlasIceCrack', biomeGLSL);
    for (const width of [0.013, 0.007]) {
        assert.equal(crack(0, width, 0), 1);
        assert.equal(crack(width, width, 0), 0);
        assert.equal(crack(0, width, 0.2), 0);
        let previous = 1;
        for (let i = 0; i <= 50; i++) {
            const span = 0.004 * i;
            const current = crack(0, width, span);
            assert.ok(current >= 0 && current <= previous);
            assert.ok(Math.abs(crack(-16.003, width, span) - crack(8.003, width, span)) < 1e-9);
            previous = current;
        }
    }
});

test('岩壁 · 层间裂缝低于凸檐，远处投影不足两像素时两者同时消隐', () => {
    const lip = scalarShader('atlasBedLip');
    for (const z of [-42, 0, 185]) {
        assert.ok(lip(z, 0.01) < -0.95);
        assert.ok(lip(z + 0.12, 0.01) > 0.62);
        assert.equal(lip(z + 0.5, 0.01), 0);
        for (const dx of [0, 0.05, 0.12, 0.4]) {
            assert.equal(Math.abs(lip(z + dx, 0.5)), 0);
            assert.ok(Math.abs(lip(z + dx, 0.01) - lip(dx, 0.01)) < 1e-10);
        }
        assert.ok(Math.abs(lip(z - 1e-7, 0.01) - lip(z + 1e-7, 0.01)) < 1e-5);
        let previous = 1;
        for (let width = 0; width <= 0.5; width += 0.01) {
            const contrast = Math.abs(lip(z, width));
            assert.ok(contrast <= previous);
            previous = contrast;
        }
    }
});

test('雪山 · 同一雪量下缓坡、阴坡、高处和沟壑更易留雪，干季不凭噪声造雪', () => {
    // Execute the scalar transfer curve from the shader, including its
    // smooth shoulder. No second copy of the material's thresholds.
    const snow = scalarShader('atlasAlpineSnow');
    for (const blur of [0.047, 0.2]) {
        assert.equal(snow(0, 0, 1, 1, 1, 0.7, blur), 0);
        assert.ok(snow(0.9, 0, 0, 0, 1, 0, blur) > 0.95);
        assert.ok(snow(0.9, 1, 0, 0, 1, 0, blur) < 0.05);
        assert.ok(snow(0.9, 1, 1, 0, 1, 0, blur) > 0.95);
        assert.ok(snow(0.43, 0, 0, 1, 0.5, 0, blur) > snow(0.43, 0, 0, -1, 0.5, 0, blur));
        assert.ok(snow(0.43, 0, 0, 0, 1, 0, blur) > snow(0.43, 0, 0, 0, 0, 0, blur));
        let previous = 0;
        for (let t = 0; t <= 100; t++) {
            const cover = snow(t / 100, 0.6, 0.7, -0.3, 0.4, 0.1, blur);
            assert.ok(cover >= previous && cover <= 1);
            previous = cover;
        }
    }
});

test('雪山 · 跨分块与垂直夸张后 4096 米岩层坐标同相，返回太空关闭局部采样', () => {
    const terrain = createTerrainMaterial(
        { overlay: { uniforms: { dpr: { value: 1 } }, overlay: { visible: false } } },
        {},
        { getPixelRatio: () => 1 },
        { material: {} },
        { userData: {} }
    );
    const { uniforms, fragmentShader } = terrain.material;
    assert.ok(fragmentShader.includes(alpineGLSL));
    assert.doesNotMatch(alpineGLSL, /uniform\s+\w*sampler|atlasCloudFlow|atlasStarPosition/);
    const radius = 6371000;
    const regions = { current: {}, previous: {}, fraction: 1 };
    const radial = new Vector3(-1, 0.52, -0.22).normalize();
    const h = 3264.25;
    for (const exaggeration of [1, 4, 8]) {
        terrain.frame(2500 / radius, null, regions, radius, 1, exaggeration);
        assert.equal(uniforms.atlasExaggeration.value, exaggeration);
        const point = radial.clone().multiplyScalar(1 + (exaggeration * h) / radius);
        for (const offset of [-1200, 1650]) {
            const origin = point.clone().addScaledVector(new Vector3(1, 0.45, -0.66), offset / radius);
            terrain.bind({ mesh: { position: origin }, weight: 0 });
            const local = uniforms.localGround.value;
            const pos = point.clone().sub(origin);
            const delta = origin.clone().multiplyScalar(2).add(pos).dot(pos);
            const height =
                uniforms.originHeight.value +
                (delta * local.w * 512) / ((origin.length() + point.length()) * exaggeration);
            assert.ok(Math.abs(height - h) < 1e-6);
            const soil = pos.multiplyScalar(local.w).add(local);
            const surface = soil.addScaledVector(radial, (-height * (exaggeration - 1)) / 512);
            const cycles = surface.addScaledVector(radial, -(radius + h) / 512).multiplyScalar(0.125);
            for (const c of cycles.toArray()) assert.ok(Math.abs(c - Math.round(c)) < 1e-8);
        }
    }
    // During the ascent, forest cover on the horizon still needs the
    // geocentric material coordinates after the local rock band ends.
    for (const km of [36, 65, 110]) {
        terrain.frame((km * 1000) / radius, null, regions, radius);
        assert.equal(uniforms.localGround.value.w, radius / 512);
    }
    terrain.frame(0.3, null, regions, radius);
    assert.equal(uniforms.localGround.value.w, 0);
    terrain.material.dispose();
});
