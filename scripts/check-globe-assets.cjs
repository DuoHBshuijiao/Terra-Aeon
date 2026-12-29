'use strict';

// Offline mesh acceptance. Run from the repository root with node scripts/check-globe-assets.cjs.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const recipes = require('./globe-asset-recipes.json');
const { makeAsset, assetVolume } = require('./globe-asset-kit.cjs');
const { makeFacets } = require('./globe-asset-facets.cjs');

const seeds = [111, 112, 113];
const seasons = ['夏', '秋', '冬'];

function digest(attributes) {
    const hash = createHash('sha256');
    for (const { array } of attributes) {
        hash.update(array.constructor.name + '/' + array.length + '/');
        hash.update(array);
    }
    return hash.digest('hex');
}

function inspect(THREE, geometry) {
    assert.ok(geometry?.isBufferGeometry, '未返回 BufferGeometry');
    const { position, color, normal } = geometry.attributes;
    const index = geometry.index;
    assert.ok(position?.count > 0, '顶点为空');
    for (const [name, attribute] of Object.entries({ position, color, normal })) {
        assert.ok(attribute?.itemSize === 3 && attribute.count === position.count, name + ' 顶点布局不匹配');
        const message = name + ' 含非有限数';
        for (const n of attribute.array) assert.ok(Number.isFinite(n), message);
    }
    const count = index ? index.count : position.count;
    assert.ok(count > 0 && count % 3 === 0, '三角面为空或不完整');
    if (index) {
        for (const i of index.array) assert.ok(Number.isInteger(i) && i >= 0 && i < position.count, '索引越界');
    }
    for (const c of color.array) assert.ok(c >= 0 && c <= 1, '颜色超出 [0,1]');
    for (let i = 0; i < normal.array.length; i += 3) {
        const n = Math.hypot(normal.array[i], normal.array[i + 1], normal.array[i + 2]);
        assert.ok(Math.abs(n - 1) <= 1e-4, '法线不是单位向量');
    }
    geometry.computeBoundingBox();
    const { min, max } = geometry.boundingBox;
    assert.ok(Math.abs(min.y) <= 1e-5 && max.y > 0, '底部未贴合 Y=0 或无高度');
    // A protruding twig can touch y=0 even when the trunk is floating.
    // Require a ground face below the actual local origin in both layouts.
    const triangle = new THREE.Triangle();
    const root = new THREE.Vector3();
    const vertex = (i) => (index ? index.getX(i) : i);
    let supported = false;
    for (let i = 0; i < count; i += 3) {
        triangle.setFromAttributeAndIndices(position, vertex(i), vertex(i + 1), vertex(i + 2));
        assert.ok(triangle.getArea() > 0, '退化三角面');
        if (!supported && Math.max(triangle.a.y, triangle.b.y, triangle.c.y) <= 1e-5) {
            supported = triangle.containsPoint(root);
        }
    }
    assert.ok(supported, '根点下方无接地面');
    const mesh = index ? [position, index] : [position];
    return { shape: digest(mesh), rendered: digest([...mesh, color, normal]), triangles: count / 3 };
}

function checkRoute(THREE, label, make) {
    const entries = [];
    for (const recipe of recipes) {
        for (const seed of seeds) {
            for (const season of seasons.keys()) entries.push({ recipe, seed, season });
        }
    }

    function generate({ recipe, seed, season }) {
        let geometry;
        try {
            geometry = make(recipe, seed, season);
            return inspect(THREE, geometry);
        } catch (error) {
            throw new Error([label, recipe.name, seed, seasons[season], error.message].join(' / '), { cause: error });
        } finally {
            geometry?.dispose?.();
        }
    }

    const results = entries.map(generate);
    // Revisit in reverse order, so an implementation retaining state between
    // different recipes or seasons cannot pass by just caching its last call.
    for (let i = entries.length - 1; i >= 0; i--) {
        const { recipe, seed, season } = entries[i];
        assert.deepEqual(
            generate(entries[i]),
            results[i],
            [label, recipe.name, seed, seasons[season], '复现失败'].join(' / ')
        );
    }

    const shapes = new Set();
    const owners = new Map();
    const duplicates = [];
    let unchanged = 0;
    for (const [i, { recipe, seed, season }] of entries.entries()) {
        const { shape, rendered } = results[i];
        const id = recipe.name + '/' + seed;
        shapes.add(shape);
        if (owners.has(rendered) && owners.get(rendered) !== id) {
            duplicates.push(owners.get(rendered) + ' = ' + id + '/' + seasons[season]);
        } else owners.set(rendered, id);
        const summer = results[i - season];
        if (season === 1 && rendered === summer.rendered) {
            if (recipe.deciduous && recipe.form !== 'rock') duplicates.push(id + ' 落叶植被夏秋同色同形');
            else unchanged++;
        }
        if (season === 2 && rendered === summer.rendered) duplicates.push(id + ' 夏冬同色同形');
    }
    const counts = results.map((r) => r.triangles);
    console.log(
        `${label} ${results.length} 组正反序复现通过，位置与索引组合 ${shapes.size} 种，含颜色法线 ${owners.size} 种，` +
            `三角面 ${Math.min(...counts)}～${Math.max(...counts)}，预期夏秋相同 ${unchanged} 组，异常重复 ${duplicates.length} 组`
    );
    if (duplicates.length) {
        console.error(duplicates.join('\n'));
        process.exitCode = 1;
    }
}

async function main() {
    const THREE = await import('three');
    assert.ok(recipes.length >= 12, '需覆盖至少 12 个配方');
    assert.equal(new Set(recipes.map((r) => r.name)).size, recipes.length, '配方重名');
    checkRoute(THREE, '体素', (...args) => makeAsset(THREE, ...args));
    checkRoute(THREE, '折面', (...args) => makeFacets(THREE, assetVolume(THREE, ...args)));
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
