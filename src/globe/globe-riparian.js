import * as THREE from 'three';
import { townTrees, townTreeGLSL } from './globe-town-tree.js';
import { coastLand, townWaterRings } from './globe-coast.js';
import { setAtlasSkylight } from './globe-sky.js';
import { cityShadowGLSL } from './globe-city-shadow.js';

const tau = Math.PI * 2;
const { smoothstep, clamp } = THREE.MathUtils;
const limits = [2200, 4800, 6000, 2600];

// Walk real survey edges, including islands and variable-width tributaries.
// Each path owns its seed. Moving the camera or interrupting work has no
// effect on the position and size of the next clump.
export function* plantBanks(terrain, city, cleared, put) {
    const { frame: f, skeleton: sk, W, H } = city;
    const land = coastLand(terrain, city.id);
    const fields = sk.fields;
    const edges = land ? townWaterRings(sk) : [];
    const count = fields?.tone?.length || 0;
    let step = 0;
    for (let i = 0; i < edges.length + count; i++) {
        const farm = i >= edges.length;
        const j = i - edges.length;
        const p = farm ? fields.pts : edges[i].pts;
        const a = farm ? 2 * fields.off[j] : 0;
        const end = farm ? 2 * fields.off[j + 1] || p.length : p.length;
        if (end - a < 6 || (!farm && edges[i].kind === 4)) continue;
        const salt = !farm && edges[i].kind === 1;
        let seed = Math.imul(1 + city.id, 45721) ^ Math.imul(1 + i, 2654435761);
        const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) | 0) >>> 0) / 4294967296;
        if (farm && rand() < 0.54) continue;
        const stride = farm ? 20 : 3.9;
        let offset = rand() * stride;
        for (let b = a, last = end - 2; b < end; last = b, b += 2) {
            const x = p[last],
                y = p[last + 1],
                dx = p[b] - x,
                dy = p[b + 1] - y;
            const d = Math.hypot(dx, dy);
            if (!d) continue;
            const nx = -dy / d,
                ny = dx / d;
            for (; offset < d; offset += stride * (0.52 + rand())) {
                if (++step % 96 === 0) yield;
                const xx = x + (dx * offset) / d,
                    yy = y + (dy * offset) / d;
                const edge = Math.max(Math.abs(xx), Math.abs(yy)) / f.half;
                if (rand() < smoothstep(edge, 0.82, 0.98)) continue;
                // Sparse pockets of exposed pebbles between denser groves.
                const clump =
                    0.51 + 0.24 * Math.sin(0.052 * xx + 0.025 * yy) + 0.18 * Math.cos(0.079 * yy - 0.018 * xx);
                if (rand() > clump + (farm ? -0.08 : 0.32)) continue;
                let sign = 1;
                if (!farm) {
                    const probe = 6;
                    const l = land(xx + nx * probe, yy + ny * probe);
                    const r = land(xx - nx * probe, yy - ny * probe);
                    if (l === r && !l) continue;
                    if (!l || (r && rand() > 0.5)) sign = -1;
                } else if (rand() > 0.5) sign = -1;
                const k = farm ? 2 : 2 + Math.floor(clump * 4);
                for (let m = 0; m < k; m++) {
                    const side = farm ? 1.4 + rand() * 4 : 1.1 + rand() ** 2 * (salt ? 26 : 32);
                    const tangent = (rand() - 0.5) * (farm ? 13 : 10);
                    const px = xx + nx * side * sign + ny * tangent,
                        py = yy + ny * side * sign - nx * tangent;
                    if (land && !land(px, py)) continue;
                    const gx = (f.originX + px / f.metresX) / W;
                    const gy = (f.originY + py / f.metresY) / H;
                    let type;
                    if (farm) type = rand() < 0.22 ? 0 : 1;
                    else if (side < 5) type = rand() < (salt ? 0.75 : 0.2) ? 3 : 2;
                    else if (side < 11 || rand() > 0.48 || clump < 0.4) type = 1;
                    else type = 0;
                    const radius = [2.4, 1.3, 0.78, 0.42][type] * (0.67 + 1.08 * rand());
                    const h = radius * ([2.75, 1.15, 1.6, 0.56][type] + rand() * 0.6);
                    // Consume the same sequence on both sides of a new crossing.
                    const turn = rand(), tone = clump * 0.6 + rand() * 0.4;
                    if (cleared?.(gx * terrain.width, gy * terrain.height, radius * 1.15)) continue;
                    put(type, gx, gy, radius, h, turn, tone);
                }
            }
            offset -= d;
        }
    }
}

// Clustered crowns, low scrub, reed fans and wave-worn boulders. Four
// indexed templates serve all banks and farm edges in the current survey.
function model(kind) {
    const positions = [],
        idx = [];
    function ring(y, r, n, phase, ox = 0, oz = 0) {
        const start = positions.length / 3;
        for (let j = 0; j < n; j++) {
            const a = (j * tau) / n + phase;
            positions.push(ox + Math.cos(a) * r, y, oz + Math.sin(a) * r);
        }
        return start;
    }
    function join(a, b, n) {
        for (let i = 0; i < n; i++) {
            const j = (i + 1) % n;
            idx.push(a + i, b + i, b + j, a + i, b + j, a + j);
        }
    }
    function cap(a, y, x, z, n) {
        const c = positions.length / 3;
        positions.push(x, y, z);
        for (let j = 0; j < n; j++) idx.push(a + j, c, a + ((j + 1) % n));
    }
    if (kind === 0) {
        for (const p of townTrees[0].vertices) positions.push(p.x, p.y, p.z);
        idx.push(...townTrees[0].indices);
    } else if (kind === 2) {
        for (let j = 0; j < 8; j++) {
            const x = Math.sin(j * 2.4),
                z = Math.cos(j * 2.4);
            const a = positions.length / 3;
            positions.push(
                x * 0.52 - z * 0.32,
                -0.18,
                z * 0.52 + x * 0.32,
                x * 0.52 + z * 0.32,
                -0.18,
                z * 0.52 - x * 0.32,
                x * 0.89,
                0.68 + 0.16 * (j % 3),
                z * 0.89
            );
            idx.push(a, a + 1, a + 2);
        }
    } else {
        const a = ring(-0.34, 0.72, 5, 0),
            b = ring(0.39, 1, 5, 0.52);
        join(a, b, 5);
        cap(b, 1, -0.18, 0.22, 5);
        if (kind === 1) cap(ring(-0.08, 0.64, 4, 0, 0.61, 0.35), 0.78, 0.6, 0.3, 4);
    }
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    if (kind === 0) {
        const leaf = townTrees[0].vertices.flatMap((p) => [p.nx, p.ny, p.nz]);
        g.setAttribute('leaf', new THREE.Float32BufferAttribute(leaf, 3));
    }
    g.setIndex(idx);
    return g;
}

const vertexShader = `
attribute vec4 seed, anchor;
#ifdef BANK_CROWN
attribute vec3 leaf;
#endif
varying vec3 leafNorm;
uniform float phase, radius, kind;
varying vec3 tint, pos, eyeMetres;
varying float distanceM;
void main(){
    float a=seed.z*6.2831853;
    vec2 dx=vec2(cos(a),sin(a));
    vec2 p=position.xz*seed.x;
    p.y*=.63+.36*fract(seed.z*6.3);
    pos=vec3(anchor.x,mix(anchor.z,anchor.w,phase),anchor.y);
    vec4 eye=modelViewMatrix*vec4(pos,1.);
    distanceM=length(eye.xyz)*radius;
    float end=kind<.5 ? 7600. : (kind<1.5 ? 4600. : 2350.);
    float lod=1.-smoothstep(end*.68,end,distanceM);
    pos+=lod*vec3(dot(p,dx),position.y*seed.y,dot(p,vec2(-dx.y,dx.x)));
    float t=seed.w;
    leafNorm=vec3(0.);
    #ifdef BANK_CROWN
        leafNorm=vec3(dot(leaf.xz,dx),leaf.y,dot(leaf.xz,vec2(-dx.y,dx.x)));
    #endif
    if(kind<.5) tint=dot(leafNorm,leafNorm)<.01 ? vec3(.091,.053,.035) : mix(vec3(.13,.188,.052),vec3(.031,.116,.058),t);
    else if(kind<1.5){
        tint=mix(vec3(.204,.212,.051),vec3(.055,.128,.029),t);
        leafNorm=vec3(dot(position.xz,dx),position.y-.09,dot(position.xz,vec2(-dx.y,dx.x)));
    }
    else if(kind<2.5)tint=mix(vec3(.36,.28,.095),vec3(.133,.19,.045),t);
    else tint=mix(vec3(.14,.115,.083),vec3(.36,.303,.215),t);
    tint*=(.63+.54*max(0.,position.y))*(.8+.38*fract(seed.z*23.71));
    vec4 q=modelViewMatrix*vec4(pos,1.);
    eyeMetres=q.xyz*radius;
    gl_Position=projectionMatrix*q;
}`;
const fragmentShader = `
${cityShadowGLSL}
${townTreeGLSL}
varying vec3 tint, pos, eyeMetres, leafNorm;
varying float distanceM;
uniform vec3 sun,sky,beam;
void main(){
    vec3 n=normalize(cross(dFdx(pos),dFdy(pos)));
    float coverageShadow=atlasCityShadow(eyeMetres);
    bool leaves=dot(leafNorm,leafNorm)>.001;
    if(leaves)n=normalize(leafNorm);
    float incidence=leaves ? leafBeam(n,sun) : .12+.91*max(0.,dot(n,sun));
    vec3 c=tint*(sky*(.8+.2*n.y)+beam*incidence*coverageShadow);
    if(leaves)c*=leafDapple(pos,distanceM);
    c=mix(c,(sky+beam*.65)*vec3(.17,.32,.57),1.-exp(-distanceM*.000073));
    gl_FragColor=vec4(c,1.);
    #include <colorspace_fragment>
}`;

// Low, feathered contact beneath clumps. Reuse the canopy's exact instance
// data so fades, elevation changes and disposal stay in lockstep.
function contact(mesh, uniforms) {
    const g = new THREE.InstancedBufferGeometry();
    g.setIndex([0, 1, 2, 0, 2, 3]);
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1], 3));
    for (const name of ['anchor', 'seed']) g.setAttribute(name, mesh.geometry.attributes[name]);
    const shadow = new THREE.Mesh(
        g,
        new THREE.ShaderMaterial({
            uniforms,
            transparent: true,
            depthWrite: false,
            side: THREE.DoubleSide,
            polygonOffset: true,
            polygonOffsetFactor: -1,
            polygonOffsetUnits: -2,
            vertexShader: `
            attribute vec4 seed, anchor;
            uniform float phase,radius,kind;
            uniform vec3 sun;
            varying vec2 uvShade;
            varying float weight;
            void main(){
                vec3 p=vec3(anchor.x,mix(anchor.z,anchor.w,phase)+.18,anchor.y);
                float d=length((modelViewMatrix*vec4(p,1.)).xyz)*radius;
                weight=(1.-smoothstep(1600.,3200.,d))*smoothstep(-.04,.12,sun.y);
                uvShade=position.xz;
                vec2 offset=position.xz*seed.x*1.65;
                offset-=sun.xz*seed.y*(kind<.5?.32:.17);
                offset+=sun.xz*dot(position.xz,sun.xz)*seed.x*.65;
                p.xz+=offset*weight;
                gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
            }`,
            fragmentShader: `
            varying vec2 uvShade;
            varying float weight;
            void main(){
                gl_FragColor=vec4(.012,.022,.025,weight*.57*(1.-smoothstep(.04,1.,dot(uvShade,uvShade))));
                #include <colorspace_fragment>
            }`
        })
    );
    shadow.material.forceSinglePass = true;
    shadow.frustumCulled = false;
    mesh.add(shadow);
    return shadow;
}

export function createRiparian({ celestial, terrain, camera, draw, cleared, cityShadow }) {
    const radius = terrain.radiusKm * 1000,
        spin = celestial.spin,
        time = celestial.terrainUniforms;
    const root = new THREE.Group();
    root.name = 'riparian';
    root.scale.setScalar(1 / radius);
    spin.add(root);
    const up = new THREE.Vector3(),
        east = up.clone(),
        south = up.clone(),
        v = up.clone();
    const inverse = new THREE.Quaternion(),
        sun = up.clone(),
        sky = up.clone(),
        beam = up.clone();
    const phase = { value: 1 };
    const groups = [];
    let active,
        surface,
        lastScale,
        job,
        disposed = false,
        gpuBytes = 0,
        cpuBytes = 0;
    function reset() {
        root.visible = false;
        for (const g of groups) {
            g.shadow?.geometry.dispose();
            g.shadow?.material.dispose();
            g.mesh.geometry.dispose();
            g.mesh.material.dispose();
        }
        root.clear();
        groups.length = 0;
        active = surface = job = null;
        gpuBytes = cpuBytes = 0;
    }
    function project(gx, gy) {
        const a = tau * (gx - 0.5),
            b = Math.PI * (0.5 - gy);
        return v.set(Math.cos(a) * Math.cos(b), Math.sin(b), -Math.sin(a) * Math.cos(b));
    }
    function put(kind, gx, gy, r, h, angle, color) {
        const g = groups[kind];
        // Deterministic reservoir sampling distributes a fixed budget over
        // the full river, even when long parcels and tributaries come last.
        const seen = ++g.seen;
        const j = seen <= limits[kind] ? g.count++ : Math.floor(angle * seen);
        if (j >= limits[kind]) return;
        g.dirty = Math.min(g.dirty, j);
        g.seed.setXYZW(j, r, h, angle, color);
        project(gx, gy);
        g.d.set([v.x, v.y, v.z, (v.dot(up) - 1) * radius], j * 4);
        g.anchor.setXYZW(j, v.dot(east) * radius, v.dot(south) * radius, 0, 0);
    }
    function begin(city) {
        reset();
        active = city;
        const f = city.frame;
        up.copy(project(f.originX / city.W, f.originY / city.H));
        east.set(up.z, 0, -up.x).normalize();
        south.crossVectors(east, up);
        root.position.copy(up);
        root.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(east, up, south));
        limits.forEach((limit, kind) => {
            const geom = model(kind);
            const anchor = new THREE.InstancedBufferAttribute(new Float32Array(limit * 4), 4);
            const seed = new THREE.InstancedBufferAttribute(new Float32Array(limit * 4), 4);
            geom.setAttribute('anchor', anchor);
            geom.setAttribute('seed', seed);
            geom.instanceCount = 0;
            const mat = new THREE.ShaderMaterial({
                vertexShader,
                fragmentShader,
                defines: kind === 0 ? { BANK_CROWN: 1 } : {},
                side: THREE.DoubleSide,
                uniforms: {
                    ...cityShadow?.uniforms,
                    sun: { value: sun },
                    beam: { value: beam },
                    sky: { value: sky },
                    phase,
                    radius: { value: radius },
                    kind: { value: kind }
                }
            });
            const mesh = new THREE.Mesh(geom, mat);
            mesh.frustumCulled = false;
            root.add(mesh);
            const d = new Float64Array(limit * 4);
            const shadow = kind < 2 ? contact(mesh, mat.uniforms) : null;
            groups.push({ mesh, anchor, seed, d, shadow, count: 0, seen: 0, dirty: 0 });
            const bytes =
                anchor.array.byteLength +
                seed.array.byteLength +
                geom.index.array.byteLength +
                geom.attributes.position.array.byteLength +
                (geom.attributes.leaf?.array.byteLength || 0) +
                (shadow ? 60 : 0);
            gpuBytes += bytes;
            cpuBytes += bytes + d.byteLength;
        });
        job = plantBanks(terrain, city, cleared, put);
    }
    function update(nadir, metres, regions, scale, enabled, sunshine = 1, tier = 1, city = null) {
        if (disposed) return;
        if (!enabled || !city || time.atlasSeasonView?.value >= 2 || metres > 7800) {
            if (active) reset();
            return;
        }
        if (active !== city) begin(city);
        root.visible = true;
        if (job) {
            const deadline = performance.now() + 1.7;
            do {
                if (job.next().done) {
                    job = null;
                    break;
                }
            } while (performance.now() < deadline);
            if (job) draw?.();
        }
        const changed = surface !== regions.current || scale !== lastScale;
        surface = regions.current;
        lastScale = scale;
        phase.value = regions.previous ? regions.fraction : 1;
        for (const g of groups) {
            const { mesh, anchor, seed, d, count } = g;
            mesh.visible = !!count && (tier > 0 || mesh.material.uniforms.kind.value < 2);
            if (mesh.geometry.attributes.leaf) {
                const tree = townTrees[0];
                mesh.geometry.setDrawRange(0, tier && metres < 1600 ? tree.indices.length : tree.core);
            }
            const prev = mesh.geometry.instanceCount;
            if (!changed && g.dirty === count) continue;
            for (let i = changed ? 0 : g.dirty; i < count; i++) {
                const k = 4 * i;
                const h = d[k + 3] + surface.height(d[k], d[k + 1], d[k + 2]) * scale * radius;
                anchor.setZ(i, i < prev && i < g.dirty ? anchor.getW(i) : h);
                anchor.setW(i, h);
            }
            anchor.needsUpdate = true;
            if (g.dirty !== count) seed.needsUpdate = true;
            g.dirty = count;
            mesh.geometry.instanceCount = count;
            if (g.shadow) g.shadow.geometry.instanceCount = count;
        }
        const day = time.atlasDayNight?.value > 0.5;
        spin.getWorldQuaternion(inverse).invert();
        if (day) v.copy(time.atlasStarPosition.value);
        else {
            v.set(-0.65, 0.75, 0.1);
            if (camera) v.applyQuaternion(camera.quaternion);
        }
        v.normalize().applyQuaternion(inverse);
        sun.set(v.dot(east), v.dot(up), v.dot(south));
        if (day) {
            const noon = smoothstep(sun.y, 0, 0.28);
            setAtlasSkylight(sky, sun.y);
            beam.set(1, 0.43 + 0.545 * noon, 0.2 + 0.74 * noon).multiplyScalar(
                smoothstep(sun.y, -0.005, 0.014) * clamp(sunshine, 0, 1)
            );
        } else {
            sun.y = Math.max(0.62, sun.y);
            sun.normalize();
            sky.setScalar(0.32);
            beam.setScalar(0.92);
        }
    }
    function diagnostics() {
        const [trees = 0, shrubs = 0, reeds = 0, rocks = 0] = groups.map((g) => g.count);
        return { cpuBytes, gpuBytes, trees, shrubs, reeds, rocks, pending: !!job };
    }
    return {
        update,
        reset,
        diagnostics,
        dispose() {
            disposed = true;
            reset();
            spin.remove(root);
        }
    };
}
