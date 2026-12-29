import * as T from 'three';
import { recipes, loadRecipe } from './globe-asset-input.mjs';
import { makeBlocks, assetVolume } from './globe-asset-kit.cjs';
import { makeFacets } from './globe-asset-facets.cjs';
import { makeGround } from './globe-style-ground.cjs';
const data = SAMPLE_SITES;
const q = (selector) => document.querySelector(selector);
const overrides = [null, null];
const panels = ['连续地形 · 方块模型', '连续地形 · 自动折面', '方块地形 · 方块模型'].map((title, i) => {
    const element = document.createElement('article');
    element.innerHTML =
        '<canvas tabindex="0" role="button" aria-label="放大' +
        title +
        '"></canvas><div class="caption"><h2><b>' +
        String.fromCharCode(65 + i) +
        '</b>' +
        title +
        '</h2></div><div class="metrics"></div>';
    q('#views').append(element);
    const view = element.querySelector('canvas');
    view.onclick = () => {
        focus = focus === i ? -1 : i;
        render();
    };
    view.onkeydown = (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            view.click();
        }
    };
    return { element, view, caption: element.querySelector('.metrics') };
});
let place = 0,
    light = 0,
    angle = 0,
    focus = -1;
const renderer = new T.WebGLRenderer({ antialias: true });
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = T.PCFShadowMap;
const material = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 });
const format = (n) => n.toLocaleString('zh-CN');
const decode = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const count = (g) => (g.index?.count ?? g.attributes.position.count) / 3;
function study(site) {
    const n = site.n,
        step = site.step;
    const heights = new Float32Array(decode(site.height).buffer);
    const water = decode(site.water);
    const trees = site.biome === 13;
    const colors = new Float32Array(heights.length * 3);
    const roots = [[], [], []],
        residual = [];
    const hash = (x, y, s) => {
        let a = Math.imul(x + 111, 73856093) ^ Math.imul(y + 13, 19349663) ^ Math.imul(s, 83492791);
        a = Math.imul(a ^ (a >>> 16), 0x7feb352d);
        a = Math.imul(a ^ (a >>> 15), 0x846ca68b);
        return ((a ^ (a >>> 16)) >>> 0) / 4294967296;
    };
    const height = (x, z) => heights[Math.round(z / step) * n + Math.round(x / step)];
    for (let z = 0; z < n; z++)
        for (let x = 0; x < n; x++) {
            const i = z * n + x,
                h = heights[i];
            residual.push(Math.abs(h - step * Math.round(h / step)));
            const grade =
                Math.hypot(
                    heights[i + (x < n - 1 ? 1 : 0)] - heights[i - (x ? 1 : 0)],
                    heights[i + (z < n - 1 ? n : 0)] - heights[i - (z ? n : 0)]
                ) /
                (2 * step);
            const grove =
                0.5 +
                0.26 * Math.sin(0.095 * x + 0.18 * z) +
                0.18 * Math.sin(0.16 * x - 0.074 * z) +
                0.09 * Math.sin(0.27 * x + 0.05 * z);
            const density = T.MathUtils.smoothstep(grove, 0.24, 0.67);
            const mineral = grade + 0.022 * hash(x, z, 5) + 0.021 * Math.cos(z * 0.2 + x * 0.06);
            const snow = T.MathUtils.smoothstep(0.285 - mineral, -0.023, 0.066);
            const base = trees
                ? new T.Color(0xb2b761).lerp(new T.Color(0x526840), density)
                : new T.Color(0x59555b).lerp(new T.Color(0xe3edf8), snow);
            if (water[i]) base.set(0x4a8286);
            base.multiplyScalar(0.84 + 0.28 * hash(x, z, 20)).toArray(colors, 3 * i);
            const p = trees ? 0.014 + 0.135 * density * Math.min(1, site.veg / 155) : 0.12 * (1 - snow);
            if (x < 1 || x >= n - 1 || z < 1 || z >= n - 1 || water[i] || hash(x, z, 3) > p) continue;
            const index = Math.floor(3 * hash(x, z, 6));
            roots[index].push({
                x: x * step,
                z: z * step,
                h,
                scale: 0.56 + 0.59 * hash(x, z, 0),
                turn: (Math.floor(4 * hash(x, z, 1)) * Math.PI) / 2,
                tint: 0.7 + 0.48 * hash(x, z, 2)
            });
        }
    residual.sort((a, b) => a - b);
    return {
        n,
        step,
        heights,
        trees,
        colors,
        roots,
        height,
        p95: residual[Math.ceil(0.95 * residual.length) - 1],
        max: residual.at(-1)
    };
}
function build(scene, d, model) {
    const { n, step, heights, colors, roots } = d;
    const quant = model === 2;
    const ground = makeGround(T, heights, colors, n, step, quant ? step : 0);
    const surface = new T.Mesh(ground, material);
    surface.castShadow = surface.receiveShadow = true;
    scene.add(surface);
    let triangles = count(ground),
        bytes = 0;
    for (let v = 0; v < 3; v++) {
        const { volume, recipe } = d.variants[v];
        const geometry = model === 1 ? makeFacets(T, volume) : makeBlocks(T, volume);
        const mesh = new T.InstancedMesh(geometry, material, roots[v].length);
        const pose = new T.Object3D();
        mesh.castShadow = mesh.receiveShadow = true;
        roots[v].forEach(({ x, z, h, scale, turn, tint }, i) => {
            const sink = recipe.form === 'rock' ? 0.24 * recipe.height : Math.min(0.3, 0.05 * recipe.height);
            pose.position.set(x, (quant ? Math.round(h / step) * step : h) - sink * scale, z);
            pose.scale.setScalar(scale);
            pose.rotation.y = turn;
            pose.updateMatrix();
            mesh.setMatrixAt(i, pose.matrix);
            mesh.setColorAt(i, new T.Color(tint, tint, tint));
        });
        triangles += count(geometry) * mesh.count;
        bytes += mesh.instanceMatrix.array.byteLength + (mesh.instanceColor?.array.byteLength || 0);
        scene.add(mesh);
    }
    for (const { geometry: g } of scene.children) {
        bytes += g.index?.array.byteLength || 0;
        for (const a of Object.values(g.attributes)) bytes += a.array.byteLength;
    }
    return { triangles, ground: count(ground), bytes };
}
const camera = new T.PerspectiveCamera(53, 1, 0.35, 1300);
function render() {
    const site = data[place],
        d = study(site),
        y = d.height;
    const input = overrides[place];
    const season = input?.season ?? (d.trees ? 0 : 2);
    const defaults = recipes.filter((r) => r.form === (d.trees ? 'spire' : 'rock'));
    // Hold positions, light and variant seeds fixed between panels.
    d.variants = d.roots.map((_, v) => {
        const recipe = input?.recipe ?? defaults[v % defaults.length];
        const seed = (((input?.seed ?? 111) - 1 + v) % 999999) + 1;
        return { recipe, seed, volume: assetVolume(T, recipe, seed, season) };
    });
    const names = [...new Set(d.variants.map((v) => v.recipe.name))].join('、');
    q('#source').textContent =
        names +
        '　 /　' +
        ['夏季', '秋季', '冬季'][season] +
        '模型　 /　形态种子 ' +
        d.variants.map((v) => v.seed).join('、');
    const stats = [];
    const nTrees = d.roots.reduce((a, r) => a + r.length, 0);
    q('#location').textContent =
        Math.abs(site.lat).toFixed(4) +
        '°' +
        (site.lat > 0 ? 'N' : 'S') +
        '　' +
        site.lon.toFixed(4) +
        '°E　 /　格距 4 m';
    q('#count').textContent =
        format(nTrees) +
        ' 个共用' +
        (d.trees ? '植被' : '岩块') +
        '落点　 ·　方块地表高度误差 P95 ' +
        d.p95.toFixed(2) +
        ' 米';
    q('#detail').textContent =
        'A 与 B 对比模型，A 与 C 对比地形。C 将高度取整到 4 米，补齐相邻台阶的侧面，最大高度误差 ' +
        d.max.toFixed(2) +
        ' 米。';
    q('#views').classList.toggle('focus', focus >= 0);
    panels.forEach(({ element }, i) => {
        element.hidden = focus >= 0 && focus !== i;
    });
    const [x, z, eye, tx, tz, target] = [
        [364, 424, 36, 320, 330, 6],
        [328, 372, 6, 313, 328, 5],
        [352, 420, 164, 320, 320, 0]
    ][angle];
    camera.position.set(x, y(x, z) + eye, z);
    camera.lookAt(tx, y(tx, tz) + target, tz);
    for (const [i, panel] of panels.entries()) {
        if (panel.element.hidden) continue;
        const scene = new T.Scene();
        const record = build(scene, d, i);
        stats.push(record);
        const sun = new T.DirectionalLight(
            light === 0 ? 0xffeccb : 0xfffbf0,
            light === 2 ? 0 : light === 1 ? 2.12 : 2.75
        );
        sun.target.position.set(320, y(320, 320), 340);
        sun.position
            .copy(sun.target.position)
            .add(light === 1 ? new T.Vector3(-31, 390, -46) : new T.Vector3(-285, 265, -116));
        sun.castShadow = light !== 2;
        sun.shadow.mapSize.set(1536, 1536);
        Object.assign(sun.shadow.camera, { near: 5, far: 900, top: 196, left: -196, right: 196, bottom: -196 });
        sun.shadow.camera.updateProjectionMatrix();
        sun.shadow.bias = -0.00022;
        sun.shadow.normalBias = 0.18;
        scene.add(sun, sun.target, new T.HemisphereLight(0xdceeff, 0xa2a694, light === 2 ? 3.3 : 1.66));
        scene.background = new T.Color(0xb7d2e5);
        scene.fog = new T.Fog(scene.background, angle === 2 ? 148 : 42, angle === 2 ? 460 : 325);
        const { view } = panel;
        view.width = Math.round(view.clientWidth * Math.min(1.5, devicePixelRatio));
        view.height = Math.round(view.clientHeight * Math.min(1.5, devicePixelRatio));
        camera.aspect = view.width / view.height;
        camera.updateProjectionMatrix();
        renderer.setSize(view.width, view.height, false);
        renderer.render(scene, camera);
        view.getContext('2d').drawImage(renderer.domElement, 0, 0);
        panel.caption.textContent =
            '地形 ' +
            format(record.ground) +
            ' 面　 ·　总计 ' +
            format(record.triangles) +
            ' 面　 ·　' +
            (record.bytes / 1048576).toFixed(2) +
            ' MiB';
        for (const obj of scene.children) {
            if (obj.isInstancedMesh) obj.dispose();
            obj.geometry?.dispose();
        }
        sun.shadow.dispose();
    }
    window.styleResult = { place, light, angle, focus, nTrees, p95: d.p95, max: d.max, stats };
}
for (const [group, nav] of document.querySelectorAll('nav').entries()) {
    for (const [i, button] of Array.from(nav.children).entries())
        button.onclick = () => {
            for (const other of nav.children) other.setAttribute('aria-pressed', other === button ? 'true' : 'false');
            if (group === 2) angle = i;
            else if (group === 1) light = i;
            else place = i;
            render();
        };
}
q('#load').onclick = () => q('#file').click();
q('#file').onchange = async () => {
    const file = q('#file').files[0];
    q('#file').value = '';
    if (!file) return;
    let input;
    try {
        input = await loadRecipe(file);
    } catch {
        q('#source').textContent = '配方无效，请选择资产工坊保存的 JSON。';
        return;
    }
    const target = input.recipe.form === 'rock' ? 1 : 0;
    overrides[target] = input;
    document.querySelector('nav').children[target].click();
};
q('#reset').onclick = () => {
    overrides[place] = null;
    render();
};
let timer;
window.onresize = () => {
    clearTimeout(timer);
    timer = setTimeout(render, 120);
};
render();
