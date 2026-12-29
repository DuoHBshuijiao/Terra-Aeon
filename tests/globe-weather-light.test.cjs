'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const esbuild = require('esbuild');

const output = esbuild.buildSync({
    stdin: {
        contents: `export { createGlobeEnvironment, cloudShadowGLSL } from '../src/globe/globe-environment.js';
            export { createSeasonalClimate } from '../src/globe/globe-seasons.js';
            export { Scene, Group, PerspectiveCamera, Vector3 } from 'three';`,
        resolveDir: __dirname
    },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node'
});
const mod = {};
new Function('module', 'window', output.outputFiles[0].text)(mod, { devicePixelRatio: 1 });
const { createGlobeEnvironment, createSeasonalClimate, cloudShadowGLSL, Scene, Group, PerspectiveCamera, Vector3 } =
    mod.exports;

test('薄云 · 云影消光随云量和不透明度单调，满云与晴空两端维持原值', () => {
    const [, body] = cloudShadowGLSL.match(/float atlasCloudExtinction\([^)]+\)\s*\{([^}]+)\}/);
    const extinct = new Function('coverage', 'opacity', body);
    for (let i = 0; i <= 100; i++) {
        const density = i / 100;
        assert.equal(extinct(density, 0), 0);
        assert.equal(extinct(density, 1), density);
        let previous = 0;
        for (let j = 0; j <= 100; j++) {
            const opacity = j / 100;
            const amount = extinct(density, opacity);
            assert.ok(amount >= previous && amount <= density);
            if (i > 0) assert.ok(amount >= extinct((i - 1) / 100, opacity));
            previous = amount;
        }
    }
    assert.ok(extinct(0.1, 0.32) < 0.04);
    assert.ok(extinct(0.98, 0.32) > 0.6);
});

test('近地天空 · 同一地点的积雪和海冰分别冷却天色，切薄云时复用原有体积积分', async (t) => {
    const spin = new Group();
    const camera = new PerspectiveCamera();
    camera.position.set(1 + 0.2 / 5200, 0, 0);
    const surface = new Uint8Array(16);
    surface[4] = 255;
    surface[9] = 255;
    const climate = createSeasonalClimate({ width: 1, height: 1, surface, air: new Uint8Array(16) });
    const env = createGlobeEnvironment({
        scene: new Scene(),
        axis: new Group(),
        spin,
        camera,
        mount: { clientHeight: 540 },
        identity: 'weather',
        climate,
        config: { seed: 111, radiusKm: 5200 },
        solar: { atlasStarPosition: { value: new Vector3(8, 1, 2) } },
        dayNight: { value: 1 },
        maxTextureSize: 8,
        draw() {}
    });
    t.after(() => {
        env.dispose();
        climate.dispose();
    });
    await env.ready;
    const volume = spin.getObjectByName('main-world-volume').material;
    const sky = spin.getObjectByName('main-world-sky').material;
    assert.equal(sky.uniforms.atlasSkyCold, volume.uniforms.atlasSkyCold);
    assert.equal(sky.uniforms.atlasAerosol, volume.uniforms.atlasAerosol);
    assert.equal(sky.uniforms.atlasCloudOpacity, volume.uniforms.atlasCloudOpacity);
    const dry = env.diagnostics().aerosol;
    for (const [phase, expected] of [
        [0, 0],
        [0.25, 1],
        [0.5, 1],
        [0.75, 0]
    ]) {
        climate.update(phase);
        env.refresh();
        assert.equal(env.diagnostics().skyCold, expected);
        assert.equal(env.diagnostics().aerosol, dry);
    }
    climate.update(0.25);
    camera.position.setLength(1 + 30 / 5200);
    env.refresh();
    assert.equal(env.diagnostics().skyCold, 0);
    camera.position.setLength(1 + 0.2 / 5200);
    env.refresh();
    const renderer = {
        getDrawingBufferSize: (v) => v.set(960, 540),
        setRenderTarget() {},
        getRenderTarget: () => null,
        render() {}
    };
    env.drawClouds(renderer);
    assert.equal(env.diagnostics().volume.renders, 1);
    env.cloudUniforms.atlasCloudOpacity.value = 0.32;
    env.drawClouds(renderer);
    assert.equal(env.diagnostics().volume.renders, 1);
    assert.equal(volume.uniforms.atlasCloudOpacity.value, 0.32);
    assert.equal(volume.uniforms.volumeAlpha.value, 1);
});
