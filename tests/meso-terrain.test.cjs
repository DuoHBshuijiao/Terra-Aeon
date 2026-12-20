"use strict";
// L2 中尺度 FastScape 侵蚀内核（meso_erode.rs + meso-terrain.ts）黄金对照、
// 脏缓冲卫生、缺导出/trap 降级、分块边界与经度环绕连续性及 384×384 性能测试。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { performance } = require("node:perf_hooks");
const esbuild = require("esbuild");

const root = path.join(__dirname, "..");
const wasmPath = path.join(root, "site/engine/app/terrain-analysis.wasm");
const tsPath = path.join(root, "src/sim/meso-terrain.ts");

let cachedJsCode = null;
function getMesoJsCode() {
    if (!cachedJsCode) {
        const src = fs.readFileSync(tsPath, "utf8");
        cachedJsCode = esbuild.transformSync(src, { loader: "ts", target: "es2022" }).code;
    }
    return cachedJsCode;
}

function loadMesoTerrain(withWasm) {
    const G = { console, WebAssembly };
    G.self = G;
    G.window = G;
    G.globalThis = G;
    const loader = new Function("self", "window", getMesoJsCode());
    loader(G, G);
    if (withWasm) {
        const bytes = fs.readFileSync(wasmPath);
        const inst = new WebAssembly.Instance(new WebAssembly.Module(bytes), {});
        const ok = G.MesoTerrain.bindMesoErode(inst);
        assert.equal(ok, true, "真实 terrain-analysis.wasm 应成功绑定 meso_* 导出");
    } else {
        G.MesoTerrain.bindMesoErodeFallback();
    }
    return G.MesoTerrain;
}

function makeSyntheticGrid(w, h) {
    const n = w * h;
    const elev = new Float32Array(n);
    const runoff = new Float32Array(n);
    const sinkMask = new Uint8Array(n);

    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = y * w + x;
            const nx = x / w;
            const ny = y / h;
            // Two mountain ridges + central valley + a closed depression pit
            const ridge =
                1400 * Math.exp(-((nx - 0.32) ** 2 + (ny - 0.45) ** 2) * 14) +
                1100 * Math.exp(-((nx - 0.72) ** 2 + (ny - 0.58) ** 2) * 16);
            const slope = 250 * (1 - Math.abs(nx - 0.5) * 1.4) + 120 * Math.sin(x * 0.17) * Math.cos(y * 0.13);
            const pit = -180 * Math.exp(-((nx - 0.5) ** 2 + (ny - 0.5) ** 2) * 80);
            elev[i] = Math.max(0, 80 + ridge + slope + pit);
            runoff[i] = 0.6 + 0.8 * (0.5 + 0.5 * Math.sin(x * 0.09 + y * 0.11));

            // Diagonal L1 river channel sink cutting across the lower-right
            if (Math.abs(x - y) <= 1 && x > w * 0.45 && x < w * 0.85) {
                sinkMask[i] = 1;
                elev[i] = 40;
                runoff[i] = 0;
            }
        }
    }
    return { elev, runoff, sinkMask };
}

test("meso_erode: Golden Rust WASM vs JS fallback equivalence (n=1.0 & n=1.25)", () => {
    const W = 96;
    const H = 96;
    const { elev, runoff, sinkMask } = makeSyntheticGrid(W, H);
    const mesoJs = loadMesoTerrain(false);
    const mesoWasm = loadMesoTerrain(true);

    for (const nExp of [1.0, 1.25]) {
        const opts = {
            iterations: 4,
            kIncision: 0.07,
            mExp: 0.45,
            nExp,
            diffCoeff: 0.15,
            maxDrop: 300
        };
        const rJs = mesoJs.runMesoErode(elev, runoff, sinkMask, W, H, opts);
        const rWasm = mesoWasm.runMesoErode(elev, runoff, sinkMask, W, H, opts);

        let maxElevDiff = 0;
        let maxOrderDiff = 0;
        let incisedCount = 0;
        for (let i = 0; i < W * H; i++) {
            const de = Math.abs(rWasm.outElev[i] - rJs.outElev[i]);
            if (de > maxElevDiff) maxElevDiff = de;
            const doDiff = Math.abs(rWasm.outOrder[i] - rJs.outOrder[i]);
            if (doDiff > maxOrderDiff) maxOrderDiff = doDiff;

            // Sinks & border must keep exact original elevation
            const x = i % W;
            const y = (i / W) | 0;
            if (sinkMask[i] || x === 0 || x === W - 1 || y === 0 || y === H - 1) {
                assert.equal(rWasm.outElev[i], elev[i], `sink/border cell ${i} must stay fixed`);
                assert.equal(rJs.outElev[i], elev[i], `JS sink/border cell ${i} must stay fixed`);
            } else if (rWasm.outElev[i] < elev[i] - 1.0) {
                incisedCount++;
            }
        }

        assert.ok(maxElevDiff < 0.05, `n=${nExp}: max elevation diff ${maxElevDiff} >= 0.05 m`);
        assert.equal(maxOrderDiff, 0, `n=${nExp}: outOrder should match exactly (got maxDiff=${maxOrderDiff})`);
        assert.ok(incisedCount > 1000, `n=${nExp}: expected meaningful channel incision (got ${incisedCount} cells)`);
    }
});

test("meso_erode: Multi-call dirty-buffer hygiene & prepare bounds check", () => {
    const bytes = fs.readFileSync(wasmPath);
    const inst = new WebAssembly.Instance(new WebAssembly.Module(bytes), {});

    // Invalid prepare dimensions must return 0 without panicking
    assert.equal(inst.exports.meso_prepare(0, 64), 0);
    assert.equal(inst.exports.meso_prepare(64, 0), 0);
    assert.equal(inst.exports.meso_prepare(0x7fffffff, 0x7fffffff), 0);

    const mesoWasm = loadMesoTerrain(true);
    const mesoJs = loadMesoTerrain(false);

    // Call 1: large high-elevation grid with high runoff
    const g1 = makeSyntheticGrid(128, 128);
    for (let i = 0; i < g1.elev.length; i++) {
        g1.elev[i] += 4000;
        g1.runoff[i] *= 8;
    }
    mesoWasm.runMesoErode(g1.elev, g1.runoff, g1.sinkMask, 128, 128, { iterations: 4 });

    // Call 2: smaller low-elevation flat grid with zero runoff
    const w2 = 48;
    const h2 = 48;
    const e2 = new Float32Array(w2 * h2).fill(15);
    const r2 = new Float32Array(w2 * h2).fill(0);
    const s2 = new Uint8Array(w2 * h2);
    const wasmOut2 = mesoWasm.runMesoErode(e2, r2, s2, w2, h2, { iterations: 3 });
    const jsOut2 = mesoJs.runMesoErode(e2, r2, s2, w2, h2, { iterations: 3 });

    for (let i = 0; i < w2 * h2; i++) {
        assert.equal(wasmOut2.outElev[i], 15, `dirty elev leaked at cell ${i}`);
        assert.equal(wasmOut2.outOrder[i], 0, `dirty order leaked at cell ${i}`);
        assert.equal(wasmOut2.outElev[i], jsOut2.outElev[i]);
        assert.equal(wasmOut2.outOrder[i], jsOut2.outOrder[i]);
    }

    // Call 3: back to 128×128 fresh synthetic grid must match fresh JS run
    const g3 = makeSyntheticGrid(128, 128);
    const wasmOut3 = mesoWasm.runMesoErode(g3.elev, g3.runoff, g3.sinkMask, 128, 128, { iterations: 3 });
    const jsOut3 = mesoJs.runMesoErode(g3.elev, g3.runoff, g3.sinkMask, 128, 128, { iterations: 3 });
    let maxDiff3 = 0;
    for (let i = 0; i < g3.elev.length; i++) {
        const d = Math.abs(wasmOut3.outElev[i] - jsOut3.outElev[i]);
        if (d > maxDiff3) maxDiff3 = d;
        assert.equal(wasmOut3.outOrder[i], jsOut3.outOrder[i]);
    }
    assert.ok(maxDiff3 < 0.05, `post-dirty maxDiff=${maxDiff3}`);
});

test("meso_erode: Missing-export and runtime trap degrade cleanly to JS fallback", () => {
    const W = 32;
    const H = 32;
    const { elev, runoff, sinkMask } = makeSyntheticGrid(W, H);
    const meso = loadMesoTerrain(false);
    const expected = meso.runMesoErode(elev, runoff, sinkMask, W, H, { iterations: 3 });

    // 1. Stale WASM instance missing meso_* exports
    const staleInstance = { exports: { memory: new WebAssembly.Memory({ initial: 1 }) } };
    assert.equal(meso.bindMesoErode(staleInstance), false);
    assert.equal(meso.isWasmBound(), false);
    const afterStale = meso.runMesoErode(elev, runoff, sinkMask, W, H, { iterations: 3 });
    assert.deepEqual(Array.from(afterStale.outElev), Array.from(expected.outElev));
    assert.deepEqual(Array.from(afterStale.outOrder), Array.from(expected.outOrder));

    // 2. WASM instance that traps during meso_run (simulating panic="abort")
    const mem = new WebAssembly.Memory({ initial: 4 });
    let trapCalls = 0;
    const trappingInstance = {
        exports: {
            memory: mem,
            meso_prepare: () => 1,
            meso_buffer: (slot) => (slot+1) * W * H * 4,
            meso_run: () => {
                trapCalls++;
                throw new WebAssembly.RuntimeError("unreachable");
            }
        }
    };
    // Old five-slot kernels cannot provide the downstream raster.
    const old = { exports: { ...trappingInstance.exports, meso_buffer: slot => slot<5 ? (slot+1)*W*H*4 : 0 } };
    assert.equal(meso.bindMesoErode(old), true);
    assert.deepEqual(meso.runMesoErode(elev,runoff,sinkMask,W,H,{iterations:3}).receiver,expected.receiver);
    assert.equal(meso.isWasmBound(), false);
    assert.equal(trapCalls, 0);
    assert.equal(meso.bindMesoErode(trappingInstance), true);
    assert.equal(meso.isWasmBound(), true);

    const afterTrap = meso.runMesoErode(elev, runoff, sinkMask, W, H, { iterations: 3 });
    assert.equal(trapCalls, 1, "trapping WASM should be attempted once");
    assert.equal(meso.isWasmBound(), false, "trapped WASM must be unbound immediately");
    assert.deepEqual(Array.from(afterTrap.outElev), Array.from(expected.outElev));
    assert.deepEqual(Array.from(afterTrap.outOrder), Array.from(expected.outOrder));

    // Subsequent call must stay on JS fallback without touching trappingInstance
    meso.runMesoErode(elev, runoff, sinkMask, W, H, { iterations: 3 });
    assert.equal(trapCalls, 1);
});

test("MesoTerrain cache: Chunk boundary continuity, longitude wrap, LRU cap, and 384×384 WASM timing", () => {
    const meso = loadMesoTerrain(true);
    const W = 64;
    const H = 32;
    const N = W * H;
    const elev = new Float32Array(N);
    const strike = new Float32Array(N);
    const tectonicActivity = new Float32Array(N);
    const localRunoff = new Float32Array(N);
    const orographicWet = new Float32Array(N);
    const aggradation = new Float32Array(N);
    const fans = new Float32Array(N);

    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const i = y * W + x;
            const lon = (x / W) * Math.PI * 2;
            const lat = ((y + 0.5) / H - 0.5) * Math.PI;
            // Periodic in X so longitude seam at x=0/W is smooth land mountain
            const h = 950 + 550 * Math.cos(lon) * Math.cos(lat) + 320 * Math.sin(lon * 2 + lat * 2);
            // Put ocean band in the far south-east corner (x in 36..52, y in 22..31)
            const isOcean = x >= 36 && x <= 52 && y >= 22;
            elev[i] = isOcean ? -200 : h;
            strike[i] = 0.6;
            tectonicActivity[i] = 0.7;
            localRunoff[i] = 1.1;
            orographicWet[i] = 0.4;
            aggradation[i] = 0.1;
            fans[i] = 0.05;
        }
    }

    const valleyKit = {
        near: (gx, gy) => Math.abs(gy - 14.5) < 1.5 && gx >= 8 && gx <= 26,
        apply: (gx, gy, e) => {
            const d = Math.abs(gy - 14.5);
            if (d < 0.6 && gx >= 8 && gx <= 26) {
                return Math.max(10, e - (1 - d / 0.6) * 45);
            }
            return e;
        }
    };

    const cache = meso.createCache(
        { W, H, elev, seed: 42 },
        { strike, tectonicActivity, localRunoff, orographicWet, aggradation, fans },
        valleyKit,
        { maxChunks: 4 }
    );

    // 1. Continuity across internal chunk boundary gx = 16
    const eps = 1 / 64;
    let maxSeamJumpX = 0;
    for (let gy = 4; gy <= 20; gy += 0.5) {
        const left = meso.sampleMeso(cache, 16 - eps, gy);
        const right = meso.sampleMeso(cache, 16 + eps, gy);
        const jump = Math.abs(right.deltaH - left.deltaH);
        if (jump > maxSeamJumpX) maxSeamJumpX = jump;
        assert.ok(Number.isFinite(left.gradX) && Number.isFinite(left.gradY));
    }
    assert.ok(maxSeamJumpX < 12, `internal X chunk seam jump too large: ${maxSeamJumpX.toFixed(2)} m`);

    // 2. Continuity across longitude wrap seam gx = 0 / W
    let maxWrapJump = 0;
    for (let gy = 4; gy <= 20; gy += 0.5) {
        const a = meso.sampleMeso(cache, 0, gy);
        const b = meso.sampleMeso(cache, W, gy);
        assert.equal(a.deltaH, b.deltaH, "gx=0 and gx=W must be identical");
        assert.equal(a.order, b.order, "gx=0 and gx=W order must be identical");

        const left = meso.sampleMeso(cache, W - eps, gy);
        const right = meso.sampleMeso(cache, eps, gy);
        const jump = Math.abs(right.deltaH - left.deltaH);
        if (jump > maxWrapJump) maxWrapJump = jump;
    }
    assert.ok(maxWrapJump < 12, `longitude wrap seam jump too large: ${maxWrapJump.toFixed(2)} m`);

    // 3. Ocean interior should have zero deltaH
    const oceanSample = meso.sampleMeso(cache, 44.5, 27.5);
    assert.equal(oceanSample.deltaH, 0, "ocean subcells must have deltaH = 0");

    // 4. LRU eviction cap (maxChunks = 4)
    for (const [gx, gy] of [
        [8, 8],
        [24, 8],
        [40, 8],
        [56, 8],
        [8, 24],
        [24, 24]
    ]) {
        meso.sampleMeso(cache, gx, gy);
    }
    assert.equal(cache.chunks.size, 4, "LRU cache must enforce maxChunks cap");

    // 5. Benchmark 384×384 Rust WASM run
    const benchGrid = makeSyntheticGrid(384, 384);
    // Warmup
    meso.runMesoErode(benchGrid.elev, benchGrid.runoff, benchGrid.sinkMask, 384, 384, { iterations: 4 });
    const runs = 5;
    const t0 = performance.now();
    for (let r = 0; r < runs; r++) {
        meso.runMesoErode(benchGrid.elev, benchGrid.runoff, benchGrid.sinkMask, 384, 384, { iterations: 4 });
    }
    const avgWasmMs = (performance.now() - t0) / runs;

    const mesoJs = loadMesoTerrain(false);
    const t1 = performance.now();
    mesoJs.runMesoErode(benchGrid.elev, benchGrid.runoff, benchGrid.sinkMask, 384, 384, { iterations: 4 });
    const jsMs = performance.now() - t1;

    console.log(
        `[MesoTerrain benchmark 384x384, 4 iters] Rust WASM avg=${avgWasmMs.toFixed(2)} ms | JS fallback=${jsMs.toFixed(2)} ms | seamJumpX=${maxSeamJumpX.toFixed(2)} m | wrapJump=${maxWrapJump.toFixed(2)} m`
    );
    assert.ok(avgWasmMs < 500, `384x384 WASM run unexpectedly slow: ${avgWasmMs.toFixed(2)} ms`);
});

test("M3: latitude changes D8 direction, WASM and JS agree and row scales reset", () => {
    const W = 7, H = 7, c = 24;
    const z = new Float32Array(W*H).fill(110);
    z[c]=100;
    for (let k=1;k<=3;k++) { z[c+k]=100-4*k; z[c+k*W]=100-6*k; }
    const flow = new Float32Array(W*H).fill(1), fixed = new Uint8Array(W*H);
    const wasm = loadMesoTerrain(true), js = loadMesoTerrain(false);
    for(const rowCos of [new Float32Array(H).fill(0.4), undefined]) {
        const a = wasm.runMesoErode(z,flow,fixed,W,H,{rowCos});
        const b = js.runMesoErode(z,flow,fixed,W,H,{rowCos});
        assert.equal(a.receiver[c],rowCos?c+1:c+W);
        assert.deepEqual(a.receiver,b.receiver);
        assert.deepEqual(a.outOrder,b.outOrder);
        assert.ok(a.outElev.every((v,i)=>Math.abs(v-b.outElev[i])<0.01));
        assert.ok(wasm.isWasmBound());
    }
});

test("M3: Hydro crossing survives separate chunks, wrap, tile split and LOD; lakes stay fixed", () => {
    const W = 64, H = 32, n=W*H, mt=loadMesoTerrain(true);
    for (const edge of [16,0]) {
        const elev=new Float32Array(n), down=new Int32Array(n).fill(-1), q=new Float32Array(n);
        const lake=new Uint8Array(n), lakeLv=new Float32Array(n);
        for(let i=0;i<n;i++) elev[i]=30000-800*((i-edge+W+32)%W)+300*Math.abs(Math.floor(i/W)-12);
        const start = 12*W+(edge+W-1)%W;
        q[start]=120;
        down[start]=12*W+edge;
        lake[10*W+edge+2]=1;
        lakeLv[10*W+edge+2]=123;
        const cache=mt.createCache({W,H,elev,lake,lakeLv,down,q,cellKm:32},
            { localRunoff:new Uint8Array(n),tectonicActivity:new Uint8Array(n),aggradation:new Uint8Array(n).fill(255) });
        assert.equal(mt.sampleMeso(cache,edge+2.5,10.5).deltaH,0);
        mt.sampleMeso(cache,edge,12.5);
        const a=cache.chunks.get(Math.floor(((edge+W-1)%W)/16)), b=cache.chunks.get(edge/16);
        const p=a.order.findIndex((v,i)=>i%256===255 && v>150);
        assert.ok(p>=0);
        const dy=Math.round(a.step[p]/mt.PAD_SIZE);
        assert.equal(a.step[p]-dy*mt.PAD_SIZE,1);
        assert.equal(b.order[p-255+dy*256],a.order[p]);
        const s=0.005;
        const mask=mt.streamMask(cache,edge-0.5,12,s,200,200);
        assert.ok(mask.some(v=>v>100));
        for(const side of [0,1]){
            const part=mt.streamMask(cache,edge-0.5+side*100*s,12,s,100,200);
            assert.ok(part.every((v,i)=>v===mask[Math.floor(i/100)*200+side*100+i%100]));
        }
        assert.ok(!mt.streamMask(cache,edge-0.5,12,0.03,50,50).some(Boolean));
    }
});

test("M3.1: planar flow stays invisible, incised parallel valleys survive", () => {
    const mt=loadMesoTerrain(true), w=256, n=w*w;
    const sink=new Uint8Array(n), rain=new Float32Array(n).fill(1);
    for(let y=0;y<w;y++) sink[y*w+200]=1;
    for(const incised of [false,true]){
        const z=Float32Array.from({length:n},(_,i)=>180-0.5*(i%w)+(incised?2*Math.abs((Math.floor(i/w)%32)-16):0));
        const result=mt.runMesoErode(z,rain,sink,w,w);
        const final=mt.runMesoErode(result.outElev,rain,sink,w,w,{iterations:0});
        assert.deepEqual(result.receiver,final.receiver);
        const net=mt.extractChannels(result.outElev,result.receiver,w,1.15,new Float32Array(w).fill(1),new Float32Array(n).fill(.01),new Float32Array(n));
        const rows=[];
        for(let y=32;y<224;y++) if(net.channel[y*w+150]) rows.push(y);
        assert.deepEqual(rows,incised?[48,80,112,144,176,208]:[]);
        if(incised) for(const y of rows) for(let x=150;x<200;x++) assert.ok(net.channel[y*w+x]);
    }
});

test("M3.1: physical catchment and discharge respect latitude, tributaries raise Strahler rank", () => {
    const mt=loadMesoTerrain(false), w=11, n=w*w;
    const r=new Int32Array(n).fill(-1), z=new Float32Array(n).fill(100);
    const q=new Float32Array(n), ports=new Float32Array(n);
    for(const i of [48,50]) {r[i]=60; z[i]=80; ports[i]=2;}
    r[60]=71; z[60]=70; z[71]=60;
    q[60]=0.5;
    const net=mt.extractChannels(z,r,w,2,new Float32Array(w).fill(.5),q,ports);
    assert.equal(net.area[60],6);
    assert.equal(net.discharge[60],4.5);
    assert.equal(net.strahler[60],2);
});

test("M3.2: stored cross-section follows the drawn bend and never stacks at a confluence", () => {
    const mt = loadMesoTerrain(true);
    const W = 16, H = 16, elev = new Float32Array(W * H).fill(500);
    const owner = {}, world = { owner, W, H, elev, cellKm: 16 };
    const cache = mt.createCache(world);
    const id = 128 * 256 + 128;
    const line = (from, y) => [from, id + 1, 180, 800, 100,
        128 * 256 + 128, y * 256 + 128, 128 * 256 + 192, y * 256 + 155,
        129 * 256, 128 * 256 + 192, 129 * 256 + 64, 128 * 256 + 155, 129 * 256 + 128, 128 * 256 + 128];
    const ground = [];
    for (let y = 124; y < 133; y++)
        for (let x = 124; x < 133; x++) ground.push(y * 256 + x, 12, 0);
    owner.meso.blocks[0] = {
        lines: Int32Array.from([...line(id, 128), ...line(id - 256, 127)]),
        ground: Int32Array.from(ground)
    };
    const sample = dy => mt.sampleMeso(cache, 129 / 16, (128.75 + dy) / 16).deltaH;
    assert.equal(sample(0), -2);
    assert.ok(sample(0.2) > -2 && sample(0.2) < 6);
    assert.equal(sample(0.8), 6);
    const mask = mt.streamMask(cache, 129 / 16 - 0.0105, 128.75 / 16 - 0.0105, 0.001, 21, 21);
    assert.equal(mask[10 * 21 + 10], 255);
    assert.equal(sample(0), -2);
    assert.ok(elev.every(value => value === 500));
});
