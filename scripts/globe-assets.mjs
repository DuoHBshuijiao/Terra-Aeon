import * as T from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { makeFacets } from './globe-asset-facets.cjs';
import { makeBlocks, assetVolume } from './globe-asset-kit.cjs';
import { recipes, validName, limits, loadRecipe } from './globe-asset-input.mjs';

const ui = (id) => document.getElementById(id);
const canvases = [...document.querySelectorAll('canvas')];
const captions = document.querySelectorAll('article .sub');
const seasons = Array.from(document.querySelectorAll('nav button'));
for (const recipe of recipes) ui('recipe').add(new Option(recipe.name));
for (const [key, [min, max, step]] of Object.entries(limits)) Object.assign(ui(key), { min, max, step });
const params = ['height', 'width', 'trunk', 'foliage', 'wood', 'deciduous'];
let model,
    seed = 111,
    season = 0,
    angle = 0.54,
    meshes = [],
    pending = 0;
const scene = new T.Scene();
const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.01, 300);
const render = new T.WebGLRenderer({ antialias: true });
render.shadowMap.enabled = true;
render.shadowMap.type = T.PCFShadowMap;
const sun = new T.DirectionalLight(0xfff2d5, 2.55);
sun.position.set(32, 53, 23);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
const floor = new T.Mesh(new T.PlaneGeometry(200, 200), new T.MeshStandardMaterial({ roughness: 1 }));
floor.rotation.x = -Math.PI / 2;
floor.position.y = -0.002;
floor.receiveShadow = true;
scene.add(floor, sun, new T.HemisphereLight(0xe5f4ff, 0xc7c4a5, 1.86));
const material = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.97 });

function draw() {
    pending = 0;
    for (const [index, canvas] of canvases.entries()) {
        const rect = canvas.getBoundingClientRect();
        if (!rect.width || !rect.height) continue;
        const ratio = Math.min(devicePixelRatio, 1.75);
        const width = Math.round(rect.width * ratio),
            height = Math.round(rect.height * ratio);
        if (width !== canvas.width || height !== canvas.height) {
            canvas.width = width;
            canvas.height = height;
        }
        const aspect = width / height,
            range = Math.max(
                model.height * 1.08,
                (model.width * 1.42) / aspect,
                model.width * 0.68 + model.height * 0.9
            );
        camera.top = range * 0.53;
        camera.bottom = -camera.top;
        camera.right = camera.top * aspect;
        camera.left = -camera.right;
        const pivot = model.height * 0.48;
        camera.position.set(65 * Math.sin(angle), pivot + 20, 65 * Math.cos(angle));
        camera.lookAt(0, pivot, 0);
        camera.updateProjectionMatrix();
        const shadow = Math.max(1, model.height, model.width) * 1.12;
        Object.assign(sun.shadow.camera, {
            top: shadow,
            bottom: -shadow,
            left: -shadow,
            right: shadow,
            near: 1,
            far: 140
        });
        sun.shadow.camera.updateProjectionMatrix();
        sun.shadow.normalBias = shadow * 0.0014;
        sun.shadow.bias = -0.000015;
        render.setSize(width, height, false);
        scene.add(meshes[index]);
        render.render(scene, camera);
        canvas.getContext('2d').drawImage(render.domElement, 0, 0);
        scene.remove(meshes[index]);
    }
}
function schedule() {
    if (!pending) pending = requestAnimationFrame(draw);
}
function rebuild() {
    ui('h').textContent = model.height.toFixed(2) + ' 米';
    ui('w').textContent = model.width.toFixed(1) + ' 米';
    ui('t').textContent = Math.round(model.trunk * 100) + '%';
    ui('seed').value = seed;
    seasons.forEach((btn, i) => btn.setAttribute('aria-pressed', String(i === season)));
    for (const mesh of meshes) mesh.geometry.dispose();
    const volume = assetVolume(T, model, seed, season);
    meshes = [makeBlocks(T, volume), makeFacets(T, volume)].map((geometry, index) => {
        const mesh = new T.Mesh(geometry, material);
        mesh.castShadow = mesh.receiveShadow = true;
        mesh.name = [model.form, model.name, seed].join('-');
        const faces = (geometry.index?.count ?? geometry.attributes.position.count) / 3;
        captions[index].textContent = faces.toLocaleString('zh-CN') + ' 个三角面　·　顶点色　·　Y 轴向上';
        return mesh;
    });
    floor.material.color.set(season === 2 ? 0xd1dae4 : season === 1 ? 0xebe2cd : 0xd2dfcf);
    ui('status').textContent =
        model.name + '　 /　' + volume.nx + ' × ' + volume.ny + ' × ' + volume.nz + ' 格　 /　同一配方，两种输出';
    schedule();
}
function select(value = recipes[ui('recipe').selectedIndex], nextSeed = 111, nextSeason = 0) {
    model = { ...value };
    ui('name').value = model.name;
    seed = nextSeed;
    season = nextSeason;
    const rock = model.form === 'rock';
    ui('leaf').textContent = rock ? '岩色' : '叶色';
    ui('bark').parentElement.hidden = rock;
    ui('bark').parentElement.style.display = rock ? 'none' : '';
    for (const k of params) {
        const node = ui(k);
        node.disabled = rock && ['trunk', 'wood', 'deciduous'].includes(k);
        if (k === 'deciduous') node.checked = model[k];
        else node.value = model[k];
    }
    rebuild();
}
for (const k of params)
    ui(k).oninput = () => {
        const node = ui(k);
        model[k] = node.type === 'checkbox' ? node.checked : node.type === 'range' ? node.valueAsNumber : node.value;
        rebuild();
    };
ui('name').onchange = () => {
    const name = ui('name').value.trim();
    if (!validName(name)) {
        ui('name').value = model.name;
        ui('status').textContent = '名称可用汉字、字母、数字、空格、连字符和下划线。';
        return;
    }
    model.name = ui('name').value = name;
    rebuild();
};
ui('recipe').onchange = () => select(undefined, seed, season);
ui('reset').onclick = () => {
    angle = 0.54;
    select();
};
ui('seed').onchange = () => {
    if (ui('seed').checkValidity() && ui('seed').value) seed = ui('seed').valueAsNumber;
    rebuild();
};
ui('next').onclick = () => {
    seed = (seed % 999999) + 1;
    rebuild();
};
seasons.forEach(
    (btn, i) =>
        (btn.onclick = () => {
            season = i;
            rebuild();
        })
);
for (const canvas of canvases) {
    let anchor;
    canvas.onpointerdown = (e) => {
        canvas.setPointerCapture(e.pointerId);
        anchor = e.clientX;
    };
    canvas.onpointermove = (e) => {
        if (canvas.hasPointerCapture(e.pointerId)) {
            angle -= (e.clientX - anchor) * 0.012;
            anchor = e.clientX;
            schedule();
        }
    };
    canvas.ondblclick = () => {
        angle = 0.54;
        schedule();
    };
}
function download(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 15000);
}
ui('save').onclick = () =>
    download(
        new Blob(
            [JSON.stringify({ recipe: model, seed, season, base: recipes[ui('recipe').selectedIndex].name }, null, 2)],
            { type: 'application/json' }
        ),
        meshes[0].name + '.json'
    );
ui('load').onclick = () => ui('file').click();
ui('file').onchange = async () => {
    const file = ui('file').files[0];
    ui('file').value = '';
    if (!file) return;
    try {
        const { recipe, at, seed, season } = await loadRecipe(file);
        ui('recipe').selectedIndex = at;
        select(recipe, seed, season);
    } catch {
        ui('status').textContent = '配方无效，请载入本工具保存的 JSON 文件。';
    }
};
for (const [index, key] of ['block', 'facets'].entries())
    ui(key).onclick = async () => {
        const object = meshes[index].clone();
        const file = object.name + '-' + key + '-' + season + '.glb';
        const button = ui(key);
        button.disabled = true;
        try {
            const buffer = await new GLTFExporter().parseAsync(object, { binary: true });
            download(new Blob([buffer], { type: 'model/gltf-binary' }), file);
        } catch {
            ui('status').textContent = '导出失败，请检查浏览器下载设置。';
        } finally {
            button.disabled = false;
        }
    };
window.addEventListener('resize', schedule);
select();
