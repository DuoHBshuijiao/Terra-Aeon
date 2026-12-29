// Standalone bulk export. Only files referenced by the manifest belong to this build.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as T from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { assetVolume, makeBlocks } from './globe-asset-kit.cjs';
import { makeFacets } from './globe-asset-facets.cjs';

const out = fileURLToPath(new URL('../build/globe-assets/library/', import.meta.url));
const recipes = JSON.parse(await fs.readFile(new URL('./globe-asset-recipes.json', import.meta.url), 'utf8'));
// Three's untextured binary exporter uses just this part of the browser API.
globalThis.FileReader ??= class {
    async readAsArrayBuffer(blob) {
        this.result = await blob.arrayBuffer();
        this.onloadend();
    }
};

const seed = 111;
const material = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.97 });
const loader = new GLTFLoader();
const manifest = { seed, unit: 'm', up: 'Y', assets: [] };
let count = 0;
await fs.mkdir(out, { recursive: true });
for (const [i, recipe] of recipes.entries()) {
    const id = String(i + 1).padStart(2, '0') + '-' + recipe.form;
    const entry = { name: recipe.name, recipe: id + '.json', models: {} };
    await fs.writeFile(path.join(out, entry.recipe), JSON.stringify({ recipe, seed, season: 0 }, null, 2));
    const seen = new Map();
    for (const [season, label] of ['summer', 'autumn', 'winter'].entries()) {
        const volume = assetVolume(T, recipe, seed, season);
        const models = (entry.models[label] = {});
        for (const [style, generate] of Object.entries({ block: makeBlocks, facets: makeFacets })) {
            const geometry = generate(T, volume);
            const mesh = new T.Mesh(geometry, material);
            mesh.name = id + '-' + style;
            const data = await new GLTFExporter().parseAsync(mesh, { binary: true });
            const bytes = Buffer.from(data);
            const prior = seen.get(style);
            if (prior && bytes.equals(prior.bytes)) {
                models[style] = prior.file;
            } else {
                // Check geometry, winding, colour and scale after a full glTF round trip.
                const decoded = (await loader.parseAsync(data, '')).scene.children[0];
                for (const name of ['position', 'normal', 'color']) {
                    assert.deepEqual(decoded.geometry.attributes[name].array, geometry.attributes[name].array);
                }
                assert.deepEqual(decoded.geometry.index?.array, geometry.index?.array);
                assert.ok(decoded.material.vertexColors);
                const file = mesh.name + '-' + label + '.glb';
                await fs.writeFile(path.join(out, file), bytes);
                models[style] = file;
                seen.set(style, { file, bytes });
                count++;
                decoded.geometry.dispose();
                decoded.material.dispose();
            }
            geometry.dispose();
        }
    }
    manifest.assets.push(entry);
}
material.dispose();
await fs.writeFile(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log(recipes.length, '条配方，', count, '个 GLB 通过回读校验。', out);
