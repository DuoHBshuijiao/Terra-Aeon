'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');

const mod = {};
const output = buildSync({
    stdin: {
        contents: `export { cirrusGLSL } from '../src/globe/globe-cirrus.js';
                   export { cloudShadowGLSL, cloudSkyGLSL } from '../src/globe/globe-clouds.js';`,
        resolveDir: __dirname
    },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node'
});
new Function('module', output.outputFiles[0].text)(mod);
const { cirrusGLSL, cloudShadowGLSL, cloudSkyGLSL } = mod.exports;

// The slice equations act independently on each coordinate. Run one
// component of the actual shader against a smooth, known texture signal.
function component(name) {
    const source = cloudSkyGLSL.slice(cloudSkyGLSL.indexOf(' ' + name + '('));
    const [, args, body] = source.match(/^ \w+\(([^)]+)\)\s*\{([^}]+)\}/);
    const builtins = {
        fract: (x) => x - Math.floor(x),
        inversesqrt: (x) => 1 / Math.sqrt(x),
        max: Math.max,
        mix: (a, b, t) => a + t * (b - a),
        smoothstep(a, b, x) {
            const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
            return t * t * (3 - 2 * t);
        },
        atlasCloudCover: (x) => 0.5 + 0.4 * Math.sin(2 * Math.PI * x),
        textureLod: (texture, x) => ({ rga: texture(x) })
    };
    const types = /\b(?:float|vec3) /g;
    const fn = new Function(...Object.keys(builtins), args.replace(types, ''), body.replace(types, 'let '));
    return fn.bind(null, ...Object.values(builtins));
}

test('卷云 · 切片边界两侧连续，风越强纵向变化越慢，反向风仍沿同一轴拉伸', () => {
    const slice = component('atlasCirrusSlice');
    const pull = component('atlasCirrusPull');
    const sample = (q, speed, direction) => slice(q, direction * pull(speed), q, direction, 0);
    const h = 1e-6;
    for (const edge of [-2, -1, 0, 1, 2]) {
        const centre = sample(edge, 10, 1);
        const left = centre - sample(edge - h, 10, 1);
        const right = sample(edge + h, 10, 1) - centre;
        assert.ok(Math.abs(left) < h && Math.abs(right) < h);
        assert.ok(Math.abs(left - right) < h * 1e-3);
    }
    const slope = (speed, direction) => (sample(h, speed, direction) - sample(-h, speed, direction)) / (2 * h);
    const cross = slope(12, 0);
    assert.ok(cross > 1);
    assert.equal(slope(0, 1), cross);
    assert.ok(slope(12, 1) > 0 && slope(12, 1) < slope(2, 1) && slope(2, 1) < cross);
    assert.ok(slope(12, 1) < 0.1 * cross);
    assert.equal(slope(12, -1), slope(12, 1));
});

test('卷云 · 云量增加时薄纱和细丝同步增强，稀疏区留空，单独卷云没有低云柱', () => {
    const high = component('atlasCirrusCover');
    const low = component('atlasLowerCover');
    const density = component('atlasCirrusDensity');
    assert.equal(high(0, 0), 0);
    assert.equal(high(1, 4), 0);
    let prior = 0;
    for (const cloud of [0.13, 0.16, 0.2, 0.23, 0.3]) {
        const cover = high(cloud, 1);
        assert.equal(low(cloud, 1), 0);
        assert.equal(density(0.1, 1, 1, cover), 0);
        const veil = density(0.55, 0.05, -0.35, cover);
        const hair = density(0.55, 0.05, 0.35, cover);
        assert.ok(0 < veil && veil < hair && hair <= 1);
        assert.ok(hair > prior);
        prior = hair;
    }
});

test('卷云 · 近地和轨道片段复用气候风场及双相位噪声，顶点和体积云不引入屏幕导数', () => {
    assert.ok(cloudSkyGLSL.includes(cirrusGLSL));
    assert.ok(!cloudShadowGLSL.includes(cirrusGLSL));
    assert.doesNotMatch(cirrusGLSL, /uniform|gl_FragCoord/);
    assert.match(cloudSkyGLSL, /atlasCirrus\(radial,velocity,atlasCirrusCover\(/);
    assert.match(cirrusGLSL, /cross\(p,wind\)/);
    assert.match(cirrusGLSL, /atlasCirrusBand\(p,velocity,atlasLocalFlow,/);
    assert.match(cirrusGLSL, /atlasCirrusBand\(p,velocity,atlasCloudFlow,/);
    assert.match(cirrusGLSL, /return mix\(x,y,flow\.z\)/);
});
