'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const THREE = require('three');
const esbuild = require('esbuild');
const source = esbuild.buildSync({
    entryPoints: [require.resolve('../src/globe/globe-city-shadow.js')],
    platform: 'node',
    bundle: true,
    write: false,
    format: 'cjs',
    external: ['three']
});
const mod = {};
new Function('require', 'module', source.outputFiles[0].text)(require, mod);
const { createCityShadow, cityEyeMatrix } = mod.exports;
const radius = 5200000;
function fixture() {
    const camera = new THREE.PerspectiveCamera();
    const root = new THREE.Group();
    root.rotation.set(0.32, -2.6, 0.24);
    root.position.set(-1, 0.2, 0.5);
    root.scale.setScalar(1 / radius);
    root.updateMatrixWorld();
    const pos = new THREE.Vector3(200, 60, 18);
    camera.position.copy(pos).applyMatrix4(root.matrixWorld);
    camera.quaternion.copy(root.quaternion);
    camera.updateMatrixWorld();
    const sun = new THREE.Vector3(0.5, 0.84, 0.28).transformDirection(root.matrixWorld);
    const celestial = { terrainUniforms: { atlasStarPosition: { value: sun } } };
    const prior = {};
    const renderer = {
        capabilities: { maxTextureSize: 4096 },
        current: prior,
        setRenderTarget(x) {
            this.current = x;
        },
        getRenderTarget() {
            return this.current;
        },
        clear() {},
        render(scene) {
            assert.equal(scene.children.length, 1);
        }
    };
    const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(),
        new THREE.ShaderMaterial({ uniforms: { phase: { value: 1 }, levels: { value: null } } })
    );
    const batch = { object: mesh, lastKey: 1, levels: { version: 1 } };
    const urban = { root, batches: [batch] };
    const city = {};
    const regions = { current: { key: 'town1' } };
    const shadows = createCityShadow({ renderer, camera, celestial, terrain: { radiusKm: radius / 1000 } });
    const update = (tier = 2) => shadows.update(urban, city, 60, true, tier, regions);
    return { shadows, sun, camera, root, renderer, prior, update, pos, regions, mesh, urban };
}
test('城市投影 · 星球尺度下的相机相对矩阵保留街道间厘米差', () => {
    const { root, camera, pos } = fixture();
    const m = cityEyeMatrix(new THREE.Matrix4(), root, camera, radius);
    const p = new THREE.Vector3(0.03, -60, -25);
    assert.ok(p.clone().applyMatrix4(m).distanceTo(pos.add(p)) < 1e-7);
});
test('城市投影 · 复用同一光源深度图，移动光源与切换地形刷新，释放时保留城镇几何', () => {
    const { shadows, sun, renderer, prior, update, regions, mesh } = fixture();
    let released = false;
    mesh.geometry.addEventListener('dispose', () => {
        released = true;
    });
    update();
    assert.equal(renderer.current, prior);
    assert.equal(shadows.diagnostics().active, true);
    assert.equal(shadows.diagnostics().size, 2816);
    update();
    assert.equal(shadows.diagnostics().passes, 1);
    regions.current.key = 'town2';
    update();
    assert.equal(shadows.diagnostics().passes, 2);
    sun.x += 0.05;
    update();
    assert.equal(shadows.diagnostics().passes, 3);
    update(1);
    assert.equal(shadows.diagnostics().size, 1536);
    update(0);
    assert.equal(shadows.diagnostics().gpuBytes, 0);
    assert.equal(shadows.uniforms.atlasTownDepth.value, null);
    shadows.dispose();
    assert.equal(released, false);
});
test('城市投影 · 深度通道失败恢复渲染目标并降级', (t) => {
    t.mock.method(console, 'warn', () => {});
    const { shadows, renderer, prior, update } = fixture();
    renderer.render = () => {
        throw Error('mock GPU failure');
    };
    update();
    assert.equal(renderer.current, prior);
    assert.equal(shadows.diagnostics().failed, true);
    assert.equal(shadows.diagnostics().active, false);
    assert.equal(shadows.diagnostics().gpuBytes, 0);
});

test('同城道路净空更新后淘汰旧投影批次，重建阴影时不沿用失效网格', () => {
    const { shadows, update, renderer, urban } = fixture();
    let discarded = 0;
    const first = urban.batches[0];
    renderer.render = (scene) => {
        assert.equal(scene.children.length, 1);
        const proxy = scene.children[0];
        assert.equal(proxy.geometry, urban.batches[0].object.geometry);
        if (proxy.geometry === first.object.geometry) proxy.material.addEventListener('dispose', () => discarded++);
    };
    update();
    urban.batches[0] = { ...first, object: new THREE.Mesh(new THREE.BoxGeometry(), first.object.material) };
    update();
    assert.equal(discarded, 1);
    assert.equal(shadows.diagnostics().passes, 2);
    assert.equal(shadows.diagnostics().casters, 1);
    assert.equal(shadows.diagnostics().failed, false);
    shadows.dispose();
});
