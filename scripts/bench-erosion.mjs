// Diagnostic build only. Never install a clock import in the packaged WASM.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

function replaceOnce(source, anchor, value) {
    if (source.split(anchor).length !== 2) throw Error('Missing or ambiguous erosion marker: ' + anchor);
    return source.replace(anchor, () => value);
}

export function buildErosionProbe() {
    const root = path.resolve(import.meta.dirname, '../src/terrain-analysis');
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'terra-erosion-'));
    try {
        fs.cpSync(path.join(root, 'src'), path.join(temp, 'src'), { recursive: true });
        for (const file of ['Cargo.toml', 'Cargo.lock']) fs.copyFileSync(path.join(root, file), path.join(temp, file));
        const file = path.join(temp, 'src/meso_erode.rs');
        let source = fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
        // Each call charges elapsed time to the preceding section. The final
        // routing pass has no incision and all-sink inputs can return early.
        const boundaries = [
            ['// Explicitly zero all output buffers', 0],
            ['            return;\n        }\n\n        // Priority-Flood', 9],
            ['// Priority-Flood (Barnes', 1],
            ['let mut current = 0;', 2],
            ['// Keep the original D8 tie order', 3],
            ['// Step 2: Accumulate', 4],
            ['// Step 3: FastScape', 5],
            ['// Light 1-pass 3x3', 6],
            ['self.out_elev.copy_from_slice(&self.tmp_elev);', 7],
            ['if !emit_order { return; }', 8]
        ];
        for (const [anchor, id] of boundaries) {
            const mark = 'unsafe { meso_mark(' + id + '); }';
            source = replaceOnce(source, anchor, id === 7 ? anchor + '\n' + mark : mark + '\n' + anchor);
        }
        source = replaceOnce(
            source,
            '\n    }\n}\n\n#[inline]\nfn flow_order',
            '\n        unsafe { meso_mark(10); }\n    }\n}\n\n#[inline]\nfn flow_order'
        );
        fs.writeFileSync(
            file,
            source + '\n#[link(wasm_import_module = "env")]\nextern "C" { fn meso_mark(id: u32); }\n'
        );
        execFileSync(
            'cargo',
            ['build', '--release', '--locked', '--target', 'wasm32-unknown-unknown', '--target-dir', 'target'],
            { cwd: temp, stdio: ['ignore', 'ignore', 'inherit'] }
        );
        return fs.readFileSync(path.join(temp, 'target/wasm32-unknown-unknown/release/terrain_analysis.wasm'));
    } finally {
        fs.rmSync(temp, { recursive: true, force: true });
    }
}

function initClock() {
    const totals = {};
    const names = [
        'start',
        'setup',
        'frontier',
        'flood',
        'd8',
        'area',
        'incision',
        'diffusion',
        'finish',
        'allSink',
        'order'
    ];
    let last;
    self.__erosionStages = totals;
    self.__erosionImports = {
        env: {
            meso_mark(id) {
                const now = performance.now();
                if (!id) totals.passes = (totals.passes || 0) + 1;
                else totals[names[id]] = (totals[names[id]] || 0) + now - last;
                last = now;
            }
        }
    };
}

// Helpers overlap. These sums describe work inside the kernel, not time to
// complete the viewport or process CPU time.
export function summarizeErosion(builds) {
    if (!builds?.length || builds.some((b) => !b.erosion?.passes)) throw Error('Missing helper erosion timings');
    const stageMs = {};
    let passes = 0;
    for (const { erosion } of builds) {
        passes += erosion.passes;
        for (const [stage, ms] of Object.entries(erosion)) {
            if (stage !== 'passes') stageMs[stage] = (stageMs[stage] ?? 0) + ms;
        }
    }
    return { blocks: builds.length, passes, totalMs: Object.values(stageMs).reduce((a, b) => a + b, 0), stageMs };
}

export function instrumentWorker(source) {
    source = replaceOnce(
        source,
        'const res = await fetch(wasmUrl);',
        "wasmUrl.searchParams.set('erosionProbe', '1'); const res = await fetch(wasmUrl);"
    );
    source = replaceOnce(source, 'res.clone() : res);', 'res.clone() : res, self.__erosionImports);');
    source = replaceOnce(
        source,
        'instantiate(await res.arrayBuffer())',
        'instantiate(await res.arrayBuffer(), self.__erosionImports)'
    );
    return '(' + initClock.toString() + ')();\n' + source;
}

export function instrumentHelper(source) {
    source = replaceOnce(
        source,
        'WebAssembly.instantiate(data.module)',
        'WebAssembly.instantiate(data.module, self.__erosionImports)'
    );
    source = replaceOnce(
        source,
        'const began = performance.timeOrigin',
        'for (const k of Object.keys(self.__erosionStages)) self.__erosionStages[k] = 0; const began = performance.timeOrigin'
    );
    source = replaceOnce(source, '...step.value, began,', '...step.value, erosion: self.__erosionStages, began,');
    return replaceOnce(source, 'began: data.began,', 'erosion: data.erosion, began: data.began,');
}
