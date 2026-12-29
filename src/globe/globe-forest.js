import * as THREE from 'three';
import { assetVolume, makeBlocks } from '../../scripts/globe-asset-kit.cjs';
import recipes from '../../scripts/globe-asset-recipes.json';
import { forestPatch } from './globe-biome-material.js';
import { cloudShadowGLSL } from './globe-clouds.js';
import { setAtlasSkylight } from './globe-sky.js';
import { bareShore, dryChannels, dryStand } from './globe-root-mask.js';
import { sampleLittoral } from './globe-littoral.js';
import { mangroveGeometry, mangroveProfile } from './globe-mangrove.js';
import { branchGeometry, pineCore, pineOpening } from './globe-forest-branches.js';
import { foliageRelief } from './globe-forest-foliage.js';

const tau = Math.PI * 2;
const { clamp, smoothstep } = THREE.MathUtils;
function hash(x, y, seed) {
    let n = Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ seed;
    n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
    n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
    return (n ^ (n >>> 16)) >>> 0;
}

// The same four workshop assets drive near meshes, mid-range crowns,
// distant clusters and their contact footprints. Climate changes only uniforms.
const profiles = [
    recipes.find((r) => r.form === 'spire'),
    recipes.find((r) => r.form === 'round' && r.deciduous),
    recipes.find((r) => r.form === 'round' && !r.deciduous),
    recipes.find((r) => r.form === 'umbrella')
];
// All variants share the same four topologies. The workshop dimensions
// determine the trunk/crown split, width and height on all three LODs.
const spires = recipes.filter((r) => r.form === 'spire').sort((a, b) => a.height - b.height);
const alpinePine = spires[0];
const fir = spires.at(-1);
const birch = recipes.find((r) => r.form === 'round' && r.deciduous && r !== profiles[1]);
const monsoon = recipes.find((r) => r.form === 'umbrella' && r !== profiles[3]);
const emergent = { height: 33, width: 16, trunk: 0.63, foliage: '#559633' };
const understorey = { height: 8.8, width: 7.5, trunk: 0.39, foliage: '#368044' };
const teak = { height: 17, width: 10.8, trunk: 0.43, foliage: '#819937' };
const laurel = { height: 18, width: 10.7, trunk: 0.41, foliage: '#447634' };
const palette = new Map(recipes.map((r) => [r, new THREE.Color(r.foliage).toArray()]));
for (const profile of [mangroveProfile, emergent, understorey, teak, laurel])
    palette.set(profile, new THREE.Color(profile.foliage).toArray());
const bark = profiles.map((r) => new THREE.Color(r.wood));
const kinds = ['pine', 'crown', 'rainforest', 'umbrella'];
const mangroveBiome = { kind: 'rainforest', forest: 1 };
// The guard bands cover the widest high-quality LOD including the next
// refill. Separate rings avoid re-uploading 1 km of trees on a short step.
const blockRange = 140;
const blockRefill = 12;
const treeRange = 310;
const treeRefill = 44;
// One byte per 5 m column around the card patch, covering all near
// vertices plus two lookups towards the sun. No shadow draw pass.
const crownSize = 128;
const crownPitch = 5;
const crownHeight = 40;
const canopyRange = 3340;
const canopyRefill = 240;
const canopySpacing = 48;
const canopyCutoff = canopyRange - canopyRefill - 20;
const canopyTrees = 36;
// Keep the full circle resident. Panning across a ridge never requires
// a new scatter. Only use the surveyed area of the outer P2 vista.
const skylineRange = 13720;
const skylineSpacing = 240;
const skylineCutoff = skylineRange - canopyRefill - 180;
const skylineTrees = 16;
const groveRange = 1230;
const groveRefill = 90;
const groveCutoff = groveRange - groveRefill - 40;
// The first 1 km above the visible horizon is a scheduling buffer.
// A fast descent can populate both large rings before their fade-in.
const preloadCeiling = canopyCutoff + 1000;

// Project both parts of the instanced tree once. A shadow of the original
// voxel core alone misses the outer boughs and the underside of each fork.
// Leave empty gutters around each view for the penumbra filter.
function foliageAtlas(blocks) {
    const tile = 96,
        size = tile * 4;
    const bytes = new Uint8Array(size * tile * 2);
    for (const [id, { mesh, branches }] of blocks.entries()) {
        const scale = tile * 0.5 / (id === 0 || id === 3 ? 0.76 : 0.62);
        for (const side of [false, true]) {
            const offset = (side ? tile * size : 0) + id * tile;
            for (const part of [mesh, branches]) {
                const p = part.geometry.attributes.position;
                const indices = part.geometry.index.array;
                const width = scale * (part === branches ? 1 : id === 0 ? pineCore : id === 3 ? 0.62 : 1);
                const x = (i) => 0.5 * tile + width * p.getX(i);
                const y = (i) => {
                    if (!side) return 0.5 * tile + width * p.getY(i);
                    let z = p.getZ(i);
                    if (part === mesh && id === 0) z *= 0.91;
                    if (part === mesh && id === 3) z -= 0.46 * Math.max(0, z - profiles[id].trunk);
                    return 5 + 86 * z;
                };
                for (let k = 0; k < indices.length; k += 3) {
                    const a = indices[k], b = indices[k + 1], c = indices[k + 2];
                    const ax = x(a), ay = y(a);
                    const bx = x(b) - ax, by = y(b) - ay;
                    const cx = x(c) - ax, cy = y(c) - ay;
                    const area = bx * cy - by * cx;
                    if (Math.abs(area) < 1e-6) continue;
                    const left = Math.max(4, Math.floor(ax + Math.min(0, bx, cx)));
                    const right = Math.min(tile - 4, ax + Math.max(0, bx, cx));
                    const top = Math.max(4, Math.floor(ay + Math.min(0, by, cy)));
                    const bottom = Math.min(tile - 4, ay + Math.max(0, by, cy));
                    for (let j = top; j < bottom; j++) {
                        for (let i = left; i < right; i++) {
                            const u = ((i + 0.5 - ax) * cy - (j + 0.5 - ay) * cx) / area;
                            const v = ((j + 0.5 - ay) * bx - (i + 0.5 - ax) * by) / area;
                            if (u >= 0 && v >= 0 && u + v <= 1) bytes[offset + j * size + i] = 255;
                        }
                    }
                }
            }
        }
    }
    const t = new THREE.DataTexture(bytes, size, tile * 2, THREE.RedFormat);
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = t.needsUpdate = true;
    return t;
}

// Convert workshop X/Y(up)/Z to local east/north/up. Keep normals and tier
// colour multipliers packed in one attribute; negative material denotes wood.
function blockGeometry(volume, profile) {
    const base = Math.max(...volume.palette[4].toArray(), 1e-6);
    const swatches = volume.palette.map((c, i) => new THREE.Color(i < 2 ? 0 : Math.max(...c.toArray()) / base, 0, 0));
    const source = makeBlocks(THREE, { ...volume, palette: swatches });
    const { position, normal, color } = source.attributes;
    // Axis normals and wood flags are exact at half precision. Pack only
    // these static attributes to leave room for the coastal tree template.
    const part = new THREE.Float16BufferAttribute(position.count * 4, 4);
    const { nx, nz, cells, dx, dy, dz } = volume;
    // Estimate the visible sky at each corner, just outside its face. A
    // sheltered branch under another tier gets less light than a free tip.
    // Bake this once, using the colour channel already in the vertex buffer.
    function opening(x, y, z) {
        const i = Math.floor(x / dx + nx / 2);
        const j = Math.floor(y / dy);
        const k = Math.floor(z / dz + nz / 2);
        function covered(a, b, c) {
            return a >= 0 && a < nx && c >= 0 && c < nz && cells[a + nx * (c + nz * b)] ? 1 : 0;
        }
        const neighbours =
            covered(i - 1, j + 1, k) + covered(i + 1, j + 1, k) + covered(i, j + 1, k - 1) + covered(i, j + 1, k + 1);
        return 1.14 - 0.115 * neighbours - 0.18 * covered(i, j + 2, k);
    }
    for (let i = 0; i < position.count; i++) {
        const x = position.getX(i),
            y = position.getY(i),
            z = position.getZ(i);
        position.setXYZ(i, x / profile.width, -z / profile.width, y === 0 ? -0.065 : y / profile.height);
        let ao = opening(x + normal.getX(i) * dx * 0.5, y + normal.getY(i) * dy * 0.5, z + normal.getZ(i) * dz * 0.5);
        if (profile === profiles[0]) ao *= pineOpening(pineCore * position.getX(i), pineCore * position.getY(i), position.getZ(i));
        part.setXYZW(i, normal.getX(i), -normal.getZ(i), color.getX(i) * ao || -1, normal.getY(i));
    }
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', position);
    geometry.setAttribute('part', part);
    geometry.setIndex(source.index);
    return geometry;
}

// Sample supports of the actual workshop crown at each azimuth and
// layer. Pairs of rings keep the stepped ledges, even in silhouette.
function crownSection(volume, z, angle) {
    const { nx, ny, nz, cells } = volume;
    let base = 0;
    while (base < ny && !cells.subarray(base * nx * nz, (base + 1) * nx * nz).some((v) => v > 1)) ++base;
    const y = Math.min(ny - 1, base + Math.floor(z * (ny - base)));
    const dx = (2 * Math.cos(angle)) / nx,
        dz = (-2 * Math.sin(angle)) / nz;
    let radius = 0;
    for (let k = 0; k < nz; ++k)
        for (let i = 0; i < nx; ++i) {
            if (!cells[i + nx * (k + nz * y)]) continue;
            radius = Math.max(radius, (i - (nx - 1) / 2) * dx + (k - (nz - 1) / 2) * dz);
        }
    return radius + 0.5 * (Math.abs(dx) + Math.abs(dz));
}

// Reuse the same ring topology for each species: the two columns of radii
// hold spire and broadleaf profiles. All lobes are closed, including their
// undersides, so an uphill view never sees through a crossing of two cards.
function treeGeometry(kind, volume, sources) {
    if (kind === 'mangrove') return mangroveGeometry();
    if (volume) return blockGeometry(volume, profiles[kinds.indexOf(kind)]);
    const p = [],
        parts = [],
        indices = [];
    if (kind === 'contact') {
        for (const [u, v] of [
            [-1, -1],
            [1, -1],
            [1, 1],
            [-1, 1]
        ]) {
            p.push(0, 0, 0);
            parts.push(u, v, 1, 0);
        }
        indices.push(0, 1, 2, 0, 2, 3);
    }
    if (kind === 'card') {
        for (let i = 0; i < 4; i++) {
            const a = (tau * i) / 4,
                x = Math.cos(a),
                y = Math.sin(a);
            p.push(x * 0.019, y * 0.019, -0.065, x * 0.016, y * 0.016, 0.46);
            parts.push(x, y, -1, 0, x, y, -1, 0);
            const j = i * 2,
                k = (j + 2) % 8;
            indices.push(j, k, j + 1, k, k + 1, j + 1);
        }
    }
    if (kind !== 'contact') {
        const canopy = kind === 'canopy' || kind === 'skyline',
            group = kind === 'group';
        const sides = kind === 'skyline' ? 3 : canopy ? 4 : group ? 5 : 8;
        // Height, pine radius, broadleaf radius, vertical component of normal.
        // The bottom tier of a distant stand is buried in the hillside.
        // Place a shoulder high enough above ground to keep round crowns
        // from resolving to the same narrow triangle as a fir.
        const rings = kind === 'skyline'
            ? [
                  [0.38, 1.09, 1.07, 0.02],
                  [0.79, 0.81, 1.07, 0.51]
              ]
            : canopy
            ? [
                  [0.35, 0.91, 0.68, -0.15],
                  [0.62, 1.04, 1.15, 0.12],
                  [0.83, 0.57, 0.95, 0.61]
              ]
            : group
              ? [
                    [0.07, 0.46, 0.23, -0.25],
                    [0.34, 1.04, 0.49, -0.09],
                    [0.53, 0.53, 0.97, 0.62],
                    [0.56, 0.84, 1.03, -0.10],
                    [0.72, 0.33, 1.05, 0.58],
                    [0.75, 0.57, 0.97, 0.09],
                    [0.90, 0.23, 0.61, 0.64]
                ]
              : Array.from({ length: 16 }, (_, i) => [(i + 0.2) / 16, 0, 0, i % 2 === 0 ? -0.16 : 0.62]);
        const trees = kind === 'skyline' ? skylineTrees : canopy ? canopyTrees : group ? 6 : 1;
        for (let tree = 0; tree < trees; ++tree) {
            const bottom = p.length / 3;
            p.push(0, 0, 0);
            parts.push(0, 0, tree, -1);
            for (const [z, pine, broad, incline] of rings) {
                const start = p.length / 3;
                for (let j = 0; j < sides; ++j) {
                    const a = (tau * j) / sides + (sources ? 0 : 0.7 * z + 0.83 * tree);
                    p.push(Math.cos(a), Math.sin(a), z);
                    if (sources) {
                        const layer = (Math.floor(z * 8) + 0.5) / 8;
                        // A sample may fall entirely in the gap between
                        // whorls. Keep the branches linking the upper tiers
                        // instead of pinching the entire crown to one voxel.
                        parts.push(
                            Math.max(crownSection(sources[0], layer, a), 0.89 * (1 - layer)),
                            crownSection(sources[1], layer, a),
                            tree,
                            incline
                        );
                    } else parts.push(pine, broad, tree, incline);
                    const i = start + j,
                        k = start + ((j + 1) % sides);
                    if (start === bottom + 1) indices.push(bottom, k, i);
                    else indices.push(i - sides, k - sides, k, i - sides, k, i);
                }
            }
            const tip = p.length / 3;
            p.push(0, 0, 1);
            parts.push(0, 0, tree, 1);
            for (let j = 0; j < sides; ++j) indices.push(tip - sides + j, tip - sides + ((j + 1) % sides), tip);
        }
    }
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    geometry.setAttribute('part', new THREE.Float32BufferAttribute(parts, 4));
    if (kind === 'canopy' || kind === 'skyline') {
        // A 48 m stand has nine families of four crowns, each occupying
        // about 256 square metres. Spread the family centres on a disk
        // with the same area as the stand. Keep sibling offsets separate
        // so windward and sheltered edges can spread by different amounts.
        // These offsets belong to the shared template, never to instances.
        const offsets = [];
        const goldenAngle = Math.PI * (3 - Math.sqrt(5));
        for (let i = 2; i < parts.length; i += 4) {
            const tree = parts[i];
            const family = Math.floor(tree / 4);
            const angle = family * goldenAngle;
            const r =
                kind === 'skyline'
                    ? skylineSpacing * Math.sqrt((family + 0.46) / (4 * Math.PI))
                    : canopySpacing * Math.sqrt((family + 0.22) / (9 * Math.PI));
            const branch = 1.37 * family + (tree % 4) * 0.5 * Math.PI;
            offsets.push(r * Math.cos(angle), r * Math.sin(angle), 6 * Math.cos(branch), 6 * Math.sin(branch));
        }
        geometry.setAttribute('family', new THREE.Float32BufferAttribute(offsets, 4));
    }
    geometry.setIndex(indices);
    return geometry;
}

const vertexShader = `
    ${cloudShadowGLSL}
    attribute vec4 part, rootSize, species, terrainData;
    #ifdef CANOPY
        attribute vec4 family;
    #endif
    attribute float priorHeight, trunkHeight;
    uniform float atlasDayNight;
    uniform vec3 patchAnchor;
    uniform vec3 east,north,up,sun,season;
    uniform float metre,visibility,quality,fade,priorWeight;
    #if defined(BLOCK_TREE) || (defined(CARD) && !defined(SHADE))
        uniform sampler2D crownField;
        uniform vec3 crownOffset;
        float neighbourLight(vec3 relative, float level){
            vec2 center=vec2(dot(relative,east),dot(relative,north))/metre;
            vec2 ray=sun.xy/max(.08,length(sun.xy));
            float rise=max(0.,sun.z-dot(terrainData.zw,sun.xy))/max(.08,length(sun.xy));
            vec2 uv=.5+center/${crownPitch * crownSize}.;
            vec2 stepUV=ray/${crownPitch * crownSize}.;
            float first=textureLod(crownField,uv+stepUV*5.7,0.).r*${crownHeight}.;
            float next=textureLod(crownField,uv+stepUV*11.6,0.).r*${crownHeight}.;
            float above=max(first-5.7*rise,next-11.6*rise)-level;
            return 1.-.73*smoothstep(-2.,3.6,above);
        }
    #endif
    varying vec3 leafColor, normalLocal;
    varying vec2 cell;
    varying vec2 plane;
    varying float shelter, density, haze;
    varying float exposure;
    #ifndef SHADE
        varying vec3 leafPoint;
    #endif
    void main(){
        vec3 base=rootSize.xyz+up*(priorHeight*priorWeight);
        vec3 eye=(modelViewMatrix*vec4(base,1.)).xyz/metre;
        float distanceEye=length(eye);
        float h=rootSize.w;
        float id=floor(species.w);
        float monsoon=step(.125,fract(species.w));
        bool openTree=id>2.5 && monsoon<.5;
        float choice=terrainData.x;
        float width=h*terrainData.y;
        // Diameter and distance drive LOD. Keep both representations inside
        // the independent CPU scatter guard bands on a moving camera.
        float span=clamp(width/7.,.8,1.2);
        float nearLimit=min(108.,(48.+quality*49.)*(.92+.23*choice)*mix(1.,span,.4));
        float midLimit=min(226.,(145.+quality*86.)*(.87+.28*choice)*mix(1.,span,.65));
        float farLimit=min(${groveCutoff}.,(640.+quality*370.)*(.92+.14*choice));
        float alpha=fade;
        #ifdef SKYLINE
            float extent=${skylineCutoff}.*(.93+.07*choice);
            alpha=smoothstep(1540.+340.*choice,2540.+360.*choice,distanceEye)
                *(1.-smoothstep(extent*.68,extent,distanceEye))*fade;
        #elif defined(CANOPY)
            float extent=${canopyCutoff}.*(.95+.05*choice);
            alpha=smoothstep(460.+110.*choice,790.+105.*choice,distanceEye)
                *(1.-smoothstep(extent*.71,extent,distanceEye));
        #elif defined(GROVE)
            // Keep the crown footprint until it dissolves into the ground
            // canopy. Scaling a tree down leaves isolated black pinholes.
            float m=smoothstep(midLimit*.57,midLimit*1.01,distanceEye);
            alpha*=m*(1.-smoothstep(.55*farLimit,farLimit,distanceEye));
        #elif defined(CARD)
            alpha*=smoothstep(nearLimit*.82,nearLimit*1.02,distanceEye)*(1.-smoothstep(.78*midLimit,midLimit*1.13,distanceEye));
        #else
            alpha*=1.-smoothstep(nearLimit,nearLimit*1.16,distanceEye);
        #endif
        #if defined(SHADE)
            float reachEye=2.7*h;
        #elif defined(SKYLINE)
            float reachEye=256.;
        #elif defined(CANOPY)
            float reachEye=1.7*h+48.;
        #elif defined(GROVE)
            float reachEye=1.4*h+20.;
        #else
            float reachEye=1.7*h;
        #endif
        vec2 projected=(abs(eye.xy)-reachEye)*vec2(projectionMatrix[0][0],projectionMatrix[1][1]);
        if(eye.z>reachEye || max(projected.x,projected.y)>reachEye-eye.z || alpha<.001){
            gl_Position=vec4(2.,2.,2.,1.);
            return;
        }
        // Reject absent crowns before any weather/volume texture fetches.
        // All vertices of one closed crown take the same branch.
        #ifdef CANOPY
            vec3 random=fract(vec3(choice*213.+part.z)*vec3(.1031,.11369,.13787));
            random+=dot(random,random.yzx+19.19);
            random=fract((random.xxy+random.yzz)*random.zyx);
            // Neighbouring recruits share a chance of survival. Thin glades
            // lose whole families, dense stands close up, and an irregular
            // fringe remains in between.
            float pod=floor(part.z*.25);
            float vigour=fract(choice*(91.37+7.61*pod)+pod*.713);
            // Two uniform draws mixed by averaging would reject almost all
            // crowns on open hills. Select a shared or an individual draw
            // instead: recruitment remains proportional to local tree cover.
            float recruit=random.x<.36?1.-vigour:random.z;
            if(recruit>trunkHeight || (openTree && part.z>8.5)){
                gl_Position=vec4(2.,2.,2.,1.);
                return;
            }
        #elif defined(GROVE)
            if(openTree && part.z>.5){
                gl_Position=vec4(2.,2.,2.,1.);
                return;
            }
        #endif
        vec2 cs=vec2(cos(choice*73.),sin(choice*73.));
        mat2 turn=mat2(cs.x,cs.y,-cs.y,cs.x);
        #ifdef CANOPY
            vec2 familyAxis=turn*family.xy;
        #endif
        vec3 eu=mat3(modelViewMatrix)*up;
        vec3 ee=mat3(modelViewMatrix)*east;
        vec3 en=mat3(modelViewMatrix)*north;

        plane=sign(part.xy);
        normalLocal=vec3(turn*part.xy,part.w);
        float z=position.z;
        float tile=id;
        float stem=id<.5?.18:(id<1.5?.37:(id<2.5?.51:.64));
        float stretch=(1.-trunkHeight)/(1.-stem);
        float variety=choice;
        float occlusion=0.;
        float cloud=1.;
        if(atlasDayNight>.5 && visibility>.001 && quality>.5){
            vec3 anchor=patchAnchor+base;
            #ifdef CANOPY
                // Avoid stamping the same cloud shadow on a 48 m square.
                anchor+=metre*(east*familyAxis.x+north*familyAxis.y+up*dot(familyAxis,terrainData.zw));
            #endif
            cloud=atlasCanopyLight(anchor,east*sun.x+north*sun.y+up*sun.z);
        }
        float slopeLight=dot(normalize(vec3(-terrainData.zw,1.)),sun);
        exposure=cloud*mix(.2,1.,smoothstep(-.1,.29,slopeLight));
        #ifdef SHADE
            float run=length(sun.xy);
            vec2 gradient=terrainData.zw;
            vec2 along=run<.001?vec2(1.,0.):-sun.xy/run;
            float incidence=sun.z-dot(gradient,sun.xy);
            // Project two views of the same crown on the tangent plane.
            // The shadow's foot stays anchored as the solar azimuth turns.
            float reach=min(2.,run/max(.12,incidence))*smoothstep(.0,.21,incidence);
            float radius=width*((id<.5 || id>2.5)?.76:.62);
            float forward=.5*reach*h+plane.x*(radius+.56*reach*h);
            vec2 q=along*forward+vec2(-along.y,along.x)*plane.y*radius;
            eye+=ee*q.x+en*q.y+eu*(dot(gradient,q)+mix(.038,.15,smoothstep(20.,105.,distanceEye)));
            float center=1.-(id>2.5?.18:(id<.5?.49:.28))*stretch;
            normalLocal=vec3(plane.y,(forward-.5*reach*h)/max(.001,.56*reach*h),forward/radius);
            vec2 overhead=along*((forward-reach*h*center)/radius)+vec2(-along.y,along.x)*plane.y;
            plane=overhead*turn;
            z=smoothstep(.15,.85,reach/terrainData.y);
            density=alpha*(.18+.52*visibility*cloud*smoothstep(.0,.25,incidence))*(1.-.24*season.x);
            // Overlapping broad crowns transmit skylight even in deep forest.
            // Avoid stacking a nearly opaque shadow for each adjacent tree.
            density*=id<.5?.78:(openTree?.86:(id<1.5?.56:.39));
            #ifdef CARD
                density*=smoothstep(nearLimit,nearLimit*1.16,distanceEye);
            #endif
        #else
            // Continuous geometric transitions. Avoid the perforated canopy
            // that screen-space dithering created during altitude changes.
            float avoid=length(eye-eu*dot(eye,eu));
            alpha*=max(smoothstep(.42,1.35,avoid),smoothstep(.91,1.2,-dot(eye,eu)/h));
            #if defined(GROVE) || defined(CANOPY)
                float grow=1.;
            #else
                // Keep overlapping silhouettes full at the crossover. A
                // smooth reduction in diameter hides the outgoing crown
                // inside its replacement without a visible pulse in height.
                float grow=smoothstep(0.,.69,alpha);
            #endif
            density=alpha;
            // Rotate the leaf material frame with each tree.
            plane=cs;
            vec2 bend=turn[0]*(h*.059*(fract(choice*11.3)-.5));
            #ifdef BLOCK_TREE
                // Per-tree rotation and depth variation break repeated
                // crown outlines while preserving axial block faces.
                vec2 localPoint=position.xy;
                #ifdef PINE_CORE
                    localPoint*=${pineCore};
                    z*=.91;
                #elif defined(PINE_SPRAYS)
                    float fork=sin(dot(localPoint,vec2(3.2,-2.7))+z*13.73+choice*46.93);
                    z+=.043*fork*length(localPoint);
                    localPoint*=1.+.091*fork;
                #elif defined(UMBRELLA_CORE)
                    localPoint*=.62;
                    z-=.46*max(z-stem,0.);
                #elif defined(UMBRELLA_SPRAYS)
                    float fork=sin(dot(localPoint,vec2(4.2,-3.11))+choice*57.63);
                    z+=.119*fork*length(localPoint);
                    localPoint*=1.+.089*fork;
                #elif defined(BROAD_CORE)
                    localPoint*=.75;
                    z-=.22*max(z-stem,0.);
                #elif defined(BROAD_SPRAYS)
                    float fork=sin(dot(localPoint,vec2(5.9,3.2))+z*7.2+choice*43.21);
                    z+=.064*fork*length(localPoint);
                    localPoint*=1.+.099*fork;
                #endif
                if(z>0.)z=z<stem?z*trunkHeight/stem:1.-(1.-z)*stretch;
                vec2 p=turn*(localPoint*vec2(1.,.86+.28*fract(choice*31.)))*width*grow;
                leafPoint=vec3(localPoint*width,z*h);
                p+=bend*max(0.,z)*grow;
                eye+=ee*p.x+en*p.y+eu*h*z;
                tile=part.z;
                #ifdef TREE_BRANCHES
                    tile*=2.;
                #endif
            #else
                if(part.z<0.){
                    vec2 p=turn*position.xy*h*grow;
                    if(z>0.)z=trunkHeight+.055;
                    p+=bend*max(0.,z)*grow;
                    leafPoint=vec3(0.,0.,z*h);
                    eye+=ee*p.x+en*p.y+eu*h*z;
                    tile=-1.;
                }else{
                    float radius=(id<.5?part.x:part.y)*.54*width;
                    vec2 offset=vec2(0.);
                    float shift=0.;
                    float start=trunkHeight;
                    float variation=choice;
                    #ifdef CANOPY
                        // Sample slope and species once per stand. Individual
                        // crowns follow the local hillside, not the camera.
                        variation=fract(19.21*random.x+7.3*random.y);
                        variety=fract(random.y*53.19+random.x);
                        vec2 sibling=family.zw*(.73+.48*vigour)+(random.xy-.5)*6.2;
                        #ifdef SKYLINE
                            sibling*=5.55;
                        #endif
                        offset=familyAxis+turn*sibling;
                        // Shear each family along the contour, holding the
                        // centre steady on the same sampled tangent plane.
                        vec2 grade=terrainData.zw;
                        offset-=grade*(.35*dot(offset,grade)/(1.+dot(grade,grade)));
                        float edgeLight=dot(turn*sibling,sun.xy)/8.;
                        occlusion=smoothstep(.10,.86,trunkHeight)*clamp(.84-edgeLight,.08,1.);
                        shift=dot(offset,terrainData.zw);
                        h=mix(h,min(1.24*h,id<.5?15.:17.),.4)*(.56+.53*variation+.33*vigour);
                        if(id==2. && monsoon<.5) h*=.74+.8*smoothstep(.54,.98,variation);
                        // Sink a second, nearly full-width ring into the
                        // terrain. A pointed bottom can look suspended on
                        // coarsely tessellated slopes below the sampled root.
                        start=-.85;
                        radius=clamp(width*.72,4.1,6.9)*(id<.5?part.x:part.y)*(.76+.5*variation);
                        density=alpha*(.92-.24*smoothstep(1150.,2950.,distanceEye));
                        #ifdef SKYLINE
                            // Each low dome represents interlocking crowns.
                            // Sink the apron into the coarse terrain and let
                            // the ground shader carry gaps and fine detail.
                            h=clamp(h*1.37,4.,32.);
                            radius*=5.95;
                            start=-1.08;
                            density=.76*alpha;
                        #endif
                    #elif defined(GROVE)
                        // Six irregular crowns follow a single tangent plane.
                        // Keep umbrella trees isolated in open savanna.
                        float j=part.z;
                        variation=fract(choice*(9.1+j*4.7)+j*.73);
                        variety=fract(variation*7.43+j*.63);
                        float angle=j*2.4+variation*1.12+variety*.61;
                        offset=turn*vec2(cos(angle),sin(angle))*sqrt(j)*(3.55+variation*2.);
                        occlusion=clamp(.66-dot(offset,sun.xy)/11.,.08,1.);
                        shift=dot(offset,terrainData.zw);
                        h*=.66+.6*variation;
                        start=mix(-.23,-.055,variety);
                        radius*=1.03+.52*variety;
                        if(openTree){
                            // The lowest ring is a narrow base, the upper
                            // pair form the characteristic flat umbrella.
                            start=-.05;
                            radius*=position.z<.5?.085:.82;
                            if(position.z>.2) start=position.z<.5?.41:.49;
                        }
                        shift+=dot(turn*position.xy*radius,terrainData.zw)*(.78-.64*position.z);
                    #endif
                    z=mix(start,1.,position.z);
                    #if defined(CANOPY) || defined(GROVE)
                        // A low sun is screened by neighbouring crowns on
                        // the uphill side. Tips emerge into direct light.
                        float rise=clamp(sun.z-dot(terrainData.zw,sun.xy),0.,1.);
                        occlusion*=(1.-smoothstep(.13,.98,z+.32*rise))*step(id,2.5);
                        exposure*=1.-.67*occlusion;
                    #endif
                    float edge=fract(37.*variation+dot(position.xy,vec2(13.,53.)));
                    vec2 limb=position.xy*radius*(.79+.42*edge);
                    #ifdef CANOPY
                        // A lopsided shoulder and sunlit top are still
                        // separable at a few pixels per tree. Retain a
                        // broad buried skirt on slopes.
                        z+=(edge-.5)*.22*position.z*(1.-step(.99,position.z));
                        shift+=dot(turn*limb*grow,terrainData.zw)*(.86-.68*position.z);
                    #elif defined(GROVE)
                        // Vary each whorl, but preserve the order of the
                        // short radial steps on top of the larger boughs.
                        float spray=fract(47.13*variation+floor(position.z*4.)*.619);
                        limb*=.87+.26*spray;
                        z+=(edge-.5)*.024;
                    #elif defined(CARD)
                        float tier=floor(position.z*8.);
                        float spray=fract(31.27*variation+tier*.381+dot(position.xy,vec2(3.11,7.19)));
                        float ledge=id<.5?1.-.13*part.w:1.;
                        limb=position.xy*radius*vec2(1.,.86+.28*fract(choice*31.))*
                            (.85+.16*edge+.14*spray)*ledge;
                        z+=(spray-.5)*.035*(1.-step(.99,position.z));
                        if(id>2.5){
                            float fan=sin(dot(position.xy,vec2(5.2,-6.83))+choice*47.);
                            limb*=1.+.17*fan;
                            z+=.076*fan*smoothstep(.04,.35,position.z);
                        }
                    #endif
                    #if defined(CANOPY) || defined(GROVE)
                        // Shift the treetop, keeping each root fixed. Vary
                        // aspect independently from height and tint.
                        bend=turn[1]*((variety-.5)*width*.47);
                        limb.y*=.78+.51*fract(variety*5.71);
                        // A full-height fading stand silhouettes like a
                        // transparent duplicate against the sky. Recede
                        // under the adjacent crowns, keeping the footprint.
                        float exposed=smoothstep(.015,.49+.17*variety,alpha);
                        shift-=h*(1.-exposed)*.81;
                        density*=1.+.46*(1.-alpha);
                    #endif
                    vec2 p=offset+(turn*limb+bend*max(0.,z))*grow;
                    eye+=ee*p.x+en*p.y+eu*(h*z+shift);
                    normalLocal=vec3(turn*position.xy,part.w);
                    leafPoint=vec3(limb,z*h);
                    tile=.58+.35*position.z+.22*variation+.2*edge;
                    if(id<.5)tile*=.87+.21*part.w;
                }
            #endif
        #endif
        #if defined(BLOCK_TREE) || (defined(CARD) && !defined(SHADE))
            if(visibility>.001 && quality>.5){
                vec2 local=turn*leafPoint.xy;
                vec3 relative=base+crownOffset+(east*local.x+north*local.y)*metre;
                exposure*=neighbourLight(relative,z*h);
            }
        #endif
        gl_Position=projectionMatrix*vec4(eye*metre,1.);
        leafColor=species.rgb;
        #ifdef CANOPY
            if(id<.5) leafColor=mix(leafColor,vec3(.062,.134,.052),.52);
        #endif
        if(id<.5)leafColor=mix(leafColor,leafColor.g*vec3(.36,1.,.53),.38);
        leafColor*=mix(vec3(.75,.94,1.12),vec3(1.32,1.08,.72),variety);
        leafColor*=1.-occlusion*vec3(.29,.19,.10);
        float deciduous=step(.5,id)*(1.-step(1.5,id));
        leafColor=mix(leafColor,vec3(.38,.118,.021),deciduous*clamp(-season.y*1.5,0.,1.));
        leafColor=mix(leafColor,vec3(.13,.27,.035),max(0.,season.y)*.29);
        leafColor=mix(leafColor,vec3(.28,.156,.037),max(monsoon,step(2.5,id))*clamp(-season.z,0.,1.)*.69);
        leafColor=mix(leafColor,vec3(.44,.228,.032),monsoon*clamp(-season.y*1.9,0.,.69));
        cell=vec2(tile,id);
        shelter=z;
        haze=smoothstep(32.,1150.,distanceEye);
        #ifdef SKYLINE
            haze+=1.36*smoothstep(690.,3200.,distanceEye)+2.3*smoothstep(2500.,11800.,distanceEye);
        #elif defined(CANOPY)
            haze+=1.36*smoothstep(690.,3200.,distanceEye);
        #endif
    }
`;
const fragmentShader = `
    uniform sampler2D forestAtlas;
    uniform vec3 sky,direct,sun,season,bark[4];
    varying vec3 leafColor,normalLocal;
    varying vec2 cell;
    varying vec2 plane;
    varying float shelter,density,haze;
    varying float exposure;
    #ifndef SHADE
        uniform highp sampler2DArray crownRelief;
        varying vec3 leafPoint;
        // Stable, tree-local dapple. Reduce contrast once a cell is smaller
        // than a pixel so the fine pattern cannot shimmer along a flight.
        float foliageGrain(vec3 p){
            vec3 d=fwidth(p);
            vec3 k=fract(floor(p)*vec3(.1031,.11369,.13787));
            k+=dot(k,k.yzx+19.19);
            return (fract((k.x+k.y)*k.z)-.5)*(1.-smoothstep(.23,.78,max(max(d.x,d.y),d.z)));
        }
    #endif
    void main(){
        #ifdef SHADE
            vec2 topUV=plane;
            vec2 sideUV=normalLocal.xy;
            vec2 uv=vec2(cell.y+.5,.5);
            float penumbra=1.15+1.55*haze;
            float overhead=textureLod(forestAtlas,(uv+.5*clamp(topUV,-1.,1.))*vec2(.25,.5),penumbra).r;
            float profile=textureLod(forestAtlas,(uv+vec2(0.,1.)+.5*clamp(sideUV,-1.,1.))*vec2(.25,.5),penumbra).r;
            float root=exp(-2.45*(normalLocal.z*normalLocal.z+normalLocal.x*normalLocal.x));
            float shadow=max(root,mix(overhead,profile,shelter));
            shadow*=1.-smoothstep(.8,1.,abs(normalLocal.x));
            gl_FragColor=vec4(.032,.048,.046,shadow*density);
            #include <colorspace_fragment>
        #else
            if(density<.001)discard;
            float opacity=1.;
            float shelterExposure=shelter;
            vec3 normal=normalize(normalLocal);
            vec3 wood=bark[int(cell.y+.5)];
            vec3 albedo=wood;
            float response;
            if(cell.x>=0.){
                // Slanted projection keeps the pattern anchored on the
                // three axes of the workshop blocks and on curved whorls.
                // The merged stands resolve small crowns instead of leaves.
                #ifdef SKYLINE
                    float size=67.;
                #elif defined(CANOPY)
                    float size=22.;
                #elif defined(GROVE)
                    float size=13.;
                #else
                    float size=3.4;
                #endif
                #if defined(CANOPY) || defined(GROVE)
                    float layer=4.+step(.5,cell.y);
                #else
                    float layer=cell.y;
                #endif
                vec2 slant=vec2(.61,.78);
                vec2 uv=(leafPoint.xy+leafPoint.z*slant)/size+plane*5.79;
                vec4 leaf=texture(crownRelief,vec3(uv,layer))*2.-1.;
                #ifdef TREE_BRANCHES
                    // Smaller needle fans cut the outer shell and expose
                    // the shoots behind it. Mip averages remove the cuts
                    // naturally as the foliage approaches a pixel.
                    vec2 frond=mat2(.84,.54,-.54,.84)*uv*4.1+leafPoint.z*.33;
                    vec4 twig=texture(crownRelief,vec3(frond,layer))*2.-1.;
                    vec4 bud=texture(crownRelief,vec3(uv*12.9,layer))*2.-1.;
                    float cover=.33*leaf.b+.84*twig.b+.46*bud.b;
                    if(cover<-.44)discard;
                    leaf.rg+=.88*twig.rg+.56*bud.rg;
                    leaf.b=clamp(1.43*cover-.18,-.97,1.);
                    leaf.a=twig.a+.44*bud.a;
                #endif
                mat2 turn=mat2(plane.x,plane.y,-plane.y,plane.x);
                vec2 slope=turn*leaf.rg;
                vec3 relief=vec3(slope,dot(leaf.rg,slant));
                normal=normalize(normal+.44*(relief-normal*dot(normal,relief)));
                response=max(0.,dot(sun,normal));
                #ifdef BLOCK_TREE
                    float snow=season.x*max(0.,normal.z)*smoothstep(.17,.65,shelter);
                    float grain=foliageGrain(leafPoint*3.7);
                    vec3 needles=leafColor*cell.x*(1.+grain*vec3(.46,.36,.29)+leaf.b*.35);
                    float fresh=smoothstep(.24,.89,shelter+.18*normal.z+.28*leaf.a);
                    needles*=mix(vec3(.88,1.,1.12),vec3(1.42,1.15,.84),fresh);
                    albedo=mix(needles,vec3(.85,.88,.93),snow);
                    float rim=max(0.,dot(sun,normalize(vec3(turn*leafPoint.xy,.85))));
                    response=.83*response+.24*rim+.095*max(0.,sun.z);
                #else
                    #if defined(GROVE) || defined(CANOPY)
                        opacity=density;
                    #endif
                    #ifdef SKYLINE
                        float grain=foliageGrain(leafPoint*.12);
                    #elif defined(GROVE) || defined(CANOPY)
                        float grain=foliageGrain(leafPoint*.63);
                        grain+=.65*foliageGrain(leafPoint*1.52);
                    #else
                        float grain=foliageGrain(leafPoint*1.75);
                        grain+=.63*foliageGrain(leafPoint*4.9);
                    #endif
                    float snow=season.x*max(0.,normal.z)*smoothstep(.2,.82,shelter);
                    response=.86*response+.21*max(0.,sun.z)+.18*grain;
                    vec3 foliage=leafColor*cell.x*(1.+grain*.36+leaf.b*.41+leaf.a*vec3(.23,.11,-.08));
                    albedo=mix(foliage,vec3(.85,.88,.93),snow);
                #endif
            }else{
                response=max(0.,dot(sun,normal));
                #ifdef BLOCK_TREE
                    // Long cambium grooves interspersed with shorter plates.
                    float barkGrain=foliageGrain(leafPoint*vec3(13.,13.,1.4));
                    float plate=foliageGrain(leafPoint*vec3(4.,4.,.62));
                    albedo*=1.26+.46*barkGrain+.39*plate;
                #endif
            }
            float tips=clamp(shelterExposure,0.,1.);
            // Upper whorls intercept the direct beam. Lower foliage gets
            // mostly cool skylight, warm sun reaches the outward-facing tips.
            float opening=smoothstep(.08,.93,tips+.14*normal.z);
            float facing=clamp(dot(normal,sun),0.,1.);
            float clear=mix(.36,1.,max(opening,.68*facing));
            vec3 ambient=sky*mix(vec3(.86,.98,1.09),vec3(1.),opening);
            vec3 beam=direct*vec3(1.17,1.075,.89)*max(0.,response)*exposure*clear;
            vec3 bounce=direct*vec3(.178,.212,.102)*(1.-opening)*(.86+.14*normal.z);
            vec3 rgb=albedo*(ambient+beam+bounce)*(.84+.56*tips);
            rgb=mix(rgb,(sky+direct*.6)*vec3(.17,.33,.64),.082*haze);
            #ifdef CANOPY
                // Shift the far crowns towards the terrain's ambient radiance.
                rgb+=vec3(.015,.026,.032)*min(1.,haze)*max(.0,sun.z)*(.42+.58*tips);
                opacity*=smoothstep(-.57,.04,shelter);
            #endif
            gl_FragColor=vec4(rgb,opacity);
            #include <colorspace_fragment>
        #endif
    }
`;

function batch(spin, uniforms, kind, capacity, volume, sources) {
    const stride = 14;
    const patchAnchor = { value: new THREE.Vector3() };
    const priorWeight = { value: 0 };
    const instances = new THREE.InstancedInterleavedBuffer(new Float32Array(capacity * stride), stride);
    // The transparent outer ring is one draw. Sort its instances in
    // radial bins only on refill, keeping the ordering stable on turns.
    const order = kind === 'group' || kind === 'canopy' || kind === 'skyline' ? new Uint8Array(capacity) : null;
    const bins = kind === 'group' ? 144 : 128;
    const starts = order && new Uint16Array(bins);
    const ends = order && new Uint16Array(bins);
    const sortBytes = order ? order.byteLength + starts.byteLength + ends.byteLength : 0;
    instances.setUsage(THREE.DynamicDrawUsage);
    let bytes = instances.array.byteLength,
        count = 0;
    function make(shadow, branches = false) {
        const geometry = branches ? branchGeometry(kind) :
            treeGeometry(shadow ? 'contact' : kind, shadow ? null : volume, shadow ? null : sources);
        bytes +=
            geometry.index.array.byteLength +
            geometry.attributes.part.array.byteLength +
            geometry.attributes.position.array.byteLength +
            (geometry.attributes.family?.array.byteLength || 0);
        geometry.setAttribute('rootSize', new THREE.InterleavedBufferAttribute(instances, 4, 0));
        geometry.setAttribute('species', new THREE.InterleavedBufferAttribute(instances, 4, 4));
        geometry.setAttribute('terrainData', new THREE.InterleavedBufferAttribute(instances, 4, 8));
        geometry.setAttribute('priorHeight', new THREE.InterleavedBufferAttribute(instances, 1, 12));
        geometry.setAttribute('trunkHeight', new THREE.InterleavedBufferAttribute(instances, 1, 13));
        geometry.instanceCount = 0;
        const defines = {};
        if (kind === 'skyline') defines.CANOPY = defines.SKYLINE = 1;
        else if (kind === 'canopy') defines.CANOPY = 1;
        else if (kind === 'group') defines.GROVE = 1;
        else if (kind === 'card') defines.CARD = 1;
        if (shadow) defines.SHADE = 1;
        else if (volume || kind === 'mangrove') defines.BLOCK_TREE = 1;
        if (!shadow && kind === 'pine') defines[branches ? 'PINE_SPRAYS' : 'PINE_CORE'] = 1;
        if (!shadow && kind === 'umbrella') defines[branches ? 'UMBRELLA_SPRAYS' : 'UMBRELLA_CORE'] = 1;
        if (!shadow && (kind === 'rainforest' || kind === 'crown'))
            defines[branches ? 'BROAD_SPRAYS' : 'BROAD_CORE'] = 1;
        if (branches) defines.TREE_BRANCHES = 1;
        const material = new THREE.ShaderMaterial({
            uniforms: { ...uniforms, patchAnchor, priorWeight },
            vertexShader,
            fragmentShader,
            defines,
            side: shadow ? THREE.DoubleSide : THREE.FrontSide,
            // The outermost transition has no opaque depth cutoff. A
            // continuous alpha ramp dissolves the crowns into the terrain.
            polygonOffset: shadow,
            polygonOffsetFactor: shadow ? -1 : 0,
            polygonOffsetUnits: shadow ? -2 : 0,
            transparent: shadow || !!order,
            depthWrite: !shadow && !order,
            forceSinglePass: true
        });
        const mesh = new THREE.Mesh(geometry, material);
        if (kind === 'canopy') mesh.renderOrder = -1;
        if (kind === 'skyline') mesh.renderOrder = -2;
        mesh.name = 'forest-' + kind + (shadow ? '-contact' : branches ? '-branches' : '');
        mesh.visible = mesh.frustumCulled = false;
        spin.add(mesh);
        return mesh;
    }
    const mesh = make(false),
        branches = volume ? make(false, true) : null,
        contact = order ? null : make(true);
    function add(root, h, id, profile, brightness, choice, width, gx, gy, priorHeight, density) {
        if (count >= capacity) return;
        if (order) {
            const distance = root.length() / uniforms.metre.value;
            const bin = Math.max(
                0,
                bins - 1 - Math.floor(distance / (kind === 'skyline' ? 112 : kind === 'canopy' ? 30 : 9))
            );
            order[count] = bin;
            ends[bin]++;
        }
        let i = stride * count++;
        const color = palette.get(profile);
        const arr = instances.array;
        arr[i++] = root.x;
        arr[i++] = root.y;
        arr[i++] = root.z;
        arr[i++] = h;
        arr[i++] = color[0] * brightness * (0.62 + 0.78 * choice);
        arr[i++] = color[1] * brightness;
        arr[i++] = color[2] * brightness * (1.21 - 0.42 * choice);
        // Fractional codes distinguish monsoon phenology while the integer
        // part still indexes the original four wood and shadow projections.
        arr[i++] = id + (profile === monsoon || profile === teak ? 0.25 : 0);
        arr[i++] = choice;
        arr[i++] = width;
        arr[i++] = gx;
        arr[i++] = gy;
        arr[i++] = priorHeight;
        arr[i] = kind === 'canopy' || kind === 'skyline' ? density : profile.trunk * (0.78 + 0.42 * choice);
    }
    function sortGroves() {
        let offset = 0;
        for (let k = 0; k < ends.length; k++) {
            starts[k] = offset;
            offset += ends[k];
            ends[k] = offset;
        }
        const data = instances.array;
        for (let k = 0; k < ends.length; k++) {
            while (starts[k] < ends[k]) {
                const i = starts[k],
                    bin = order[i];
                const j = starts[bin]++;
                if (i === j) continue;
                order[i] = order[j];
                order[j] = bin;
                for (let u = 0; u < stride; u++) {
                    const a = i * stride + u,
                        b = j * stride + u,
                        value = data[a];
                    data[a] = data[b];
                    data[b] = value;
                }
            }
        }
        ends.fill(0);
    }
    function upload(origin) {
        patchAnchor.value.copy(origin);
        if (order && count) sortGroves();
        for (const item of [mesh, branches, contact])
            if (item) {
                item.geometry.instanceCount = count;
                item.position.copy(origin);
            }
        if (count) {
            instances.clearUpdateRanges();
            instances.addUpdateRange(0, stride * count);
            instances.needsUpdate = true;
        }
        count = 0;
    }
    function show(enabled, quality) {
        mesh.visible = enabled && mesh.geometry.instanceCount > 0;
        if (branches) branches.visible = mesh.visible;
        if (contact) contact.visible = mesh.visible && quality > 0;
    }
    function dispose() {
        for (const item of [mesh, branches, contact])
            if (item) {
                item.removeFromParent();
                item.geometry.dispose();
                item.material.dispose();
            }
    }
    function cancelFill() {
        count = 0;
        ends?.fill(0);
    }
    return { bytes, sortBytes, mesh, branches, contact, add, upload, show, dispose, cancelFill, priorWeight };
}

// Sample exactly the same geographic lattice as the ground, switching to
// its packed outer valley only after leaving the inner grid.
function site(surface, u, v, span, relief, bank, ridge = null, vista = null) {
    const { width, rows, step, stepX, x0, y0 } = surface.spec;
    const du = u - x0;
    const x = (du - span * Math.round(du / span)) / stepX,
        y = (v - y0) / step;
    if (x < 1 || x >= width - 2 || y < 1 || y >= rows - 2)
        return surface.surround
            ? site(surface.surround, u, v, span, relief, bank, ridge, vista)
            : ridge?.pixels
              ? site(ridge, u, v, span, relief, bank, null, vista)
              : vista?.pixels && site(vista, u, v, span, relief, bank);
    const i = Math.floor(x),
        j = Math.floor(y),
        k = i + j * width;
    const data = surface.pixels || surface.map.image.data;
    for (let row = 0; row < 2; row++) {
        const offset = 4 * (k + row * width);
        if (data[offset] || data[offset + 1] || data[offset + 4] || data[offset + 5]) return false;
    }
    const links = surface.channels?.image;
    if (links && !dryChannels(links, width, rows, x, y)) return false;
    if (data[4 * k + 3] < 255)
        return surface.surround
            ? site(surface.surround, u, v, span, relief, bank, ridge, vista)
            : ridge?.pixels
              ? site(ridge, u, v, span, relief, bank, null, vista)
              : vista?.pixels && site(vista, u, v, span, relief, bank);
    const { elevation, dxMeters, dyMeters } = surface.relief;
    const a = elevation[k],
        b = elevation[k + 1],
        c = elevation[k + width],
        d = elevation[k + width + 1],
        tx = x - i,
        ty = y - j;
    if (Math.min(a, b, c, d) <= 0) return false;
    // Skip the extra taps over inland dry grids. A harbour can contain a
    // surveyed cove even when all coarse grid vertices are dry.
    const surveyed = links && links.data.length === 4 * links.width * links.height;
    bank.surface = null;
    if (surface.wetSamples !== 0 || surface.riverSamples > 0 || surveyed) {
        bank.surface = surface;
        bank.links = surface.riverSamples || surveyed ? links : null;
        bank.x = x;
        bank.y = y;
    }
    relief.set(((b - a) * (1 - ty) + (d - c) * ty) / dxMeters, ((a - c) * (1 - tx) + (b - d) * tx) / dyMeters);
    return true;
}

export function createForest({ celestial, terrain, camera, habitat, cleared }) {
    const radius = terrain.radiusKm * 1000,
        spin = celestial.spin,
        time = celestial.terrainUniforms;
    const volumes = profiles.map((profile, i) => assetVolume(THREE, profile, 111 + i));
    const leaves = foliageRelief();
    const heights = new Uint8Array(crownSize * crownSize);
    const field = new THREE.DataTexture(heights, crownSize, crownSize, THREE.RedFormat);
    field.minFilter = field.magFilter = THREE.LinearFilter;
    const blockOffset = new THREE.Vector3();
    const up = new THREE.Vector3(),
        east = new THREE.Vector3(),
        north = new THREE.Vector3(),
        season = new THREE.Vector3();
    const sun = new THREE.Vector3(),
        sky = new THREE.Vector3(),
        direct = new THREE.Vector3();
    const uniforms = {
        ...time,
        forestAtlas: { value: null },
        crownRelief: { value: leaves },
        crownField: { value: field },
        crownOffset: { value: new THREE.Vector3() },
        bark: { value: bark },
        up: { value: up },
        east: { value: east },
        north: { value: north },
        season: { value: season },
        sun: { value: sun },
        sky: { value: sky },
        direct: { value: direct },
        metre: { value: 1 / radius },
        visibility: { value: 1 },
        quality: { value: 1 },
        fade: { value: 1 }
    };
    // Open savanna and mixed monsoon stands use a fraction of the possible
    // umbrella roots. Reuse the spare space for near branch templates.
    const blocks = kinds.map((kind, i) => batch(spin, uniforms, kind, i === 3 ? 896 : 2160, volumes[i]));
    const atlas = foliageAtlas(blocks);
    uniforms.forestAtlas.value = atlas;
    // Mangroves use evergreen lighting and contact projections, with a
    // separate prop-root mesh only inside the closest ring.
    const mangroves = batch(spin, uniforms, 'mangrove', 768);
    blocks.push(mangroves);
    const card = batch(spin, uniforms, 'card', 10500, null, volumes),
        canopy = batch(spin, uniforms, 'canopy', 15872),
        skyline = batch(spin, { ...uniforms, fade: { value: 1 } }, 'skyline', 10624),
        group = batch(spin, uniforms, 'group', 16384);
    const batches = [...blocks, card, group, canopy, skyline];
    for (const b of blocks) {
        b.mesh.material.uniforms.crownOffset = { value: blockOffset };
        if (b.branches) b.branches.material.uniforms.crownOffset = b.mesh.material.uniforms.crownOffset;
    }
    const buffers = batches.reduce((sum, b) => sum + b.bytes, heights.byteLength);
    const origin = new THREE.Vector3(),
        point = new THREE.Vector3(),
        relief = new THREE.Vector2();
    const inverse = new THREE.Quaternion(),
        groveCenter = new THREE.Vector3(),
        canopyCenter = new THREE.Vector3(),
        canopyOrigin = new THREE.Vector3(),
        treeCenter = new THREE.Vector3(),
        blockCenter = new THREE.Vector3();
    const ecology = {};
    const shore = {};
    const bank = { surface: null, links: null, x: 0, y: 0 };
    let key = null,
        canopySlice = -1,
        skylineSlice = -1,
        cardSlice = -1,
        groveSlice = -1,
        lastScale = 0,
        haveTrees = false,
        haveBlocks = false,
        sampledAt = NaN,
        builds = 0,
        disposed = false;
    // Global jittered latitude rings. Heights and footprints do not depend
    // on region keys, view heading, LOD or the order of terrain requests.
    function scatter(
        surface,
        scale,
        groups,
        previous,
        trees = false,
        distantStand = false,
        slice = 0,
        slices = 1,
        distantHill = false
    ) {
        const reach = distantHill
                ? skylineRange
                : distantStand
                  ? canopyRange
                  : groups
                    ? groveRange
                    : trees
                      ? treeRange
                      : blockRange,
            spacing = distantHill ? skylineSpacing : distantStand ? canopySpacing : groups ? 17.3 : 5.45,
            footprint = distantHill ? 186 : distantStand ? 38 : groups ? 15 : 3;
        if (trees && !slice) heights.fill(0);
        const rows = Math.round((Math.PI * radius) / spacing);
        const center = distantStand ? canopyCenter : up;
        const lon = 0.5 + Math.atan2(-center.z, center.x) / tau;
        const lat = 0.5 - Math.asin(center.y) / Math.PI;
        const cy = lat * rows,
            span = Math.ceil(reach / spacing) + 2;
        const seed = terrain.seed ^ (distantStand ? 79631 : groups ? 37027 : 539);
        const distant = distantHill ? skyline : distantStand ? canopy : groups ? group : trees ? card : null;
        const start = Math.floor(cy) - span;
        const end = start + Math.floor(((2 * span + 1) * (slice + 1)) / slices);
        for (let j = start + Math.floor(((2 * span + 1) * slice) / slices); j < end; j++) {
            const cols = Math.round((tau * radius * Math.sin((Math.PI * (j + 0.5)) / rows)) / spacing);
            if (cols <= 0) continue;
            const cx = lon * cols;
            for (let i = Math.floor(cx) - span; i <= cx + span; i++) {
                const ix = ((i % cols) + cols) % cols;
                const random = hash(ix, j, seed);
                // Preserve a gap between neighbouring stand centres but
                // avoid regular latitude bands on long exposed slopes.
                const jitter = distantStand ? 0.35 : 0.44;
                const x = i + 0.5 + jitter * ((random & 255) / 127.5 - 1),
                    y = j + 0.5 + jitter * (((random >> 8) & 255) / 127.5 - 1);
                const d2 = ((x - cx) ** 2 + (y - cy) ** 2) * spacing * spacing;
                if (d2 > reach * reach) continue;
                const gxMap = ((ix + x - i) / cols) * terrain.width,
                    gyMap = (y / rows) * terrain.height;
                if (!distantStand && random >>> 16 > 0.94 * 65536) continue;
                const suitable = site(surface, gxMap, gyMap, terrain.width, relief, bank, surface.ridge, surface.vista);
                if (!suitable) continue;
                const slope = relief.x ** 2 + relief.y ** 2;
                // Compact trees can occupy steep benches. Wide merged domes need
                // a shallower tangent plane or their outer edges can float.
                if (slope > 1.16 || (distantHill && slope > 0.53)) continue;
                const lambda = tau * (((x / cols + 1) % 1) - 0.5),
                    phi = Math.PI * (0.5 - y / rows),
                    c = Math.cos(phi);
                point.set(c * Math.cos(lambda), Math.sin(phi), -c * Math.sin(lambda));
                // The coarse habitat lattice can classify a narrow tidal
                // forest as ocean. Resolve its membership from the same
                // fine shore field as the terrain, in all individual LODs.
                let mangrove = false;
                if (bank.surface?.littoral && sampleLittoral(bank.surface, bank.x, bank.y, shore)) {
                    mangrove = !distantStand && shore.marine > 0.5 && shore.mangrove > 0.35 &&
                        shore.distance >= 2 && shore.distance <= 45 && slope < 0.0121;
                    if (!mangrove && shore.distance < bareShore(shore) + Math.min(footprint, 15)) continue;
                }
                const biome = mangrove ? mangroveBiome : habitat.sample(point.x, point.y, point.z, ecology, gxMap, gyMap);
                if (!(biome?.forest > 0)) continue;
                const { kind, forest } = biome;
                let id =
                    kind === 'conifer'
                        ? 0
                        : kind === 'broadleaf'
                          ? 1
                          : kind === 'rainforest'
                            ? 2
                            : kind === 'savanna' || kind === 'grass'
                              ? 3
                              : -1;
                if (id < 0) continue;
                // Shared, smooth glades on the sphere, including over the date line.
                // On wooded hills recruit more saplings around existing
                // stands. Keep treeless, savanna and mangrove masks intact.
                const cover = id < 3 && !mangrove ? forest * (1 + 0.72 * (1 - forest)) : forest;
                // A sheltered woodland edge recruits a fringe of saplings
                // around established families. Keep the old open glades,
                // the climate-limited dry biomes and the treeline.
                const fringe = !mangrove && id < 3 ? 0.63 * cover * (1 - cover) : 0;
                const vitality = 0.94 * (1 - smoothstep(slope, 0.32, 1.16));
                const upper = (cover + fringe) * vitality;
                if (distantStand ? upper < 0.028 : (random >>> 16) / 65536 > upper) continue;
                const patch = forestPatch(radius * point.x, radius * point.y, radius * point.z);
                const potential = (cover + fringe * smoothstep(patch, 0.23, 0.62)) * vitality;
                let density = mangrove
                    ? potential * (0.55 + 0.45 * shore.mangrove) * smoothstep(patch, 0.03, 0.25)
                    : potential * smoothstep(patch, 0.10, 0.39);
                // An isolated acacia occupies the space of several saplings.
                // The group LOD already emits one umbrella per 17 m cell.
                if (id === 3 && !groups) density *= biome.id === 6 ? 0.48 : 0.29;
                if (biome.id === 10) density *= 0.71;
                if (distantStand ? density < 0.028 : (random >>> 16) / 65536 > density) continue;
                if (bank.surface && !dryStand(bank, footprint)) continue;
                const height = surface.height(point.x, point.y, point.z, gxMap, gyMap);
                if (!(height > 0) || (mangrove && height > 6)) continue;
                // A sheltered fold retains trees above the exposed shoulders.
                // Use physical metres and the same globe-fixed patch for all
                // tiers so a camera move or relief exaggeration cannot move it.
                const aspect = -relief.y * point.y;
                const limit = 4010 - 3860 * point.y ** 2 + 450 * (patch - 0.5) - 250 * slope + 140 * aspect;
                const stress = mangrove ? 0 : smoothstep(height, limit - 830, limit + 130);
                density *= 1 - stress;
                if (distantStand ? density < 0.028 : (random >>> 16) / 65536 > density) continue;
                const variation = hash(ix, j, seed ^ 8199);
                // Preserve the full 16-bit orientation seed on the GPU.
                // Eight bits repeated the same 36 silhouettes down a slope.
                const choice = ((variation & 255) * 256 + ((random >>> 8) & 255)) / 65535,
                    size = ((variation >>> 8) & 255) / 255;
                // A shaded stand favours tall, thin firs. Short spreading
                // pines and birches occupy glade edges and exposed slopes.
                // Reuse the same spherical field for groups and single trees.
                // Shade-loving firs favour slopes facing away from the
                // equator. Retain the same cohort at all viewing distances.
                const maturity = patch + 0.29 * aspect - 0.32 * slope + 0.48 * ((random >>> 24) / 255 - 0.34)
                    - 0.76 * stress - (biome.id === 14 ? 0.23 : 0);
                let profile = mangrove ? mangroveProfile : profiles[id];
                if (id === 0) {
                    if (maturity < 0.33) profile = alpinePine;
                    else if (maturity > 0.71) profile = fir;
                } else if (id === 1) {
                    if (maturity < 0.43) profile = birch;
                    else if (biome.id === 5) profile = laurel;
                } else if (biome.id === 10) {
                    if (choice < 0.38) {
                        id = 3;
                        profile = monsoon;
                    } else profile = teak;
                } else if (biome.id === 11 && !distantStand) {
                    if (size > 0.81 && maturity > 0.45) profile = emergent;
                    else if (size < 0.37) profile = understorey;
                }
                const width = ((0.77 + (0.49 * ((variation >>> 16) & 255)) / 255) * profile.width)
                    / profile.height * (1 + 0.35 * stress);
                const h = (0.56 + 0.49 * size + 0.25 * patch) * profile.height * (1 - 0.52 * stress);
                if (cleared?.(gxMap, gyMap, Math.min(7, h * width * 0.55))) continue;
                const brightness = 0.65 + (0.54 * (variation >>> 24)) / 255 + 0.25 * size;
                // Use the same reconstructed profile and apron blend as the
                // visible terrain. Bilinear slopes only orient the shadows.
                const priorHeight = previous
                    ? (previous.height(point.x, point.y, point.z, gxMap, gyMap) - height) * scale
                    : 0;
                point.multiplyScalar(1 + height * scale).sub(distantStand ? canopyOrigin : origin);
                const gx = relief.x * scale * radius,
                    gy = relief.y * scale * radius;
                if (trees) {
                    const line = Math.floor(crownSize * 0.5 + (point.dot(north) * radius) / crownPitch);
                    const column = Math.floor(crownSize * 0.5 + (point.dot(east) * radius) / crownPitch);
                    const n = line * crownSize + column;
                    heights[n] = Math.max(heights[n], Math.min(255, Math.round((h * 255) / crownHeight)));
                }
                if (!groups && slices === 1 && d2 < blockRange ** 2)
                    (mangrove ? mangroves : blocks[id]).add(point, h, id, profile, brightness, choice, width, gx, gy, priorHeight);
                distant?.add(point, h, id, profile, brightness, choice, width, gx, gy, priorHeight, density);
            }
        }
        bank.surface = bank.links = null;
    }
    function moved(nadir, center, limit) {
        return center.distanceToSquared(nadir) * radius * radius > limit * limit;
    }
    function build(nadir, surface, scale, previous, metres) {
        const interrupted = (cardSlice >= 0 || groveSlice >= 0) && moved(nadir, up, 48);
        const changed = key !== surface.key || scale !== lastScale || interrupted;
        // Previous GPU data stays visible during a grid transition. A
        // frame may refill just one band, nearest first. CPU writes to the
        // instance buffer are published only at the end of that band.
        const transitioning =
            changed && !interrupted && previous && key !== null && lastScale === scale && !moved(nadir, up, 160);
        if (changed) {
            card.cancelFill();
            group.cancelFill();
            cardSlice = transitioning && metres < 350 ? 0 : -1;
            groveSlice = transitioning && metres < groveRange ? 0 : -1;
            haveTrees = haveBlocks = false;
            groveCenter.set(0, 0, 0);
        }
        if (!changed && cardSlice >= 0) {
            scatter(surface, scale, false, previous, true, false, cardSlice++, 4);
            if (cardSlice === 4) {
                field.needsUpdate = true;
                card.upload(origin);
                treeCenter.copy(up);
                haveTrees = true;
                blockOffset.subVectors(blocks[0].mesh.position, card.mesh.position);
                cardSlice = -1;
            }
            return;
        }
        if (!changed && groveSlice >= 0) {
            scatter(surface, scale, true, previous, false, false, groveSlice++, 5);
            if (groveSlice === 5) {
                group.upload(origin);
                groveCenter.copy(up);
                groveSlice = -1;
            }
            return;
        }
        const stands = changed || moved(nadir, canopyCenter, canopyRefill);
        if (stands) {
            // Keep the previous GPU buffer live until every row is ready.
            // A teleport cannot reuse the last view. Normal flyovers spread
            // each refill over six frames, excluding the terrain swap frame.
            const jump = key === null || lastScale !== scale || moved(nadir, canopyCenter, 480);
            const immediate = metres < canopyCutoff && jump;
            if (jump && !immediate) {
                // A reset hides but retains the previous GPU buffers. Never
                // publish another location while streaming a new horizon.
                canopy.mesh.geometry.instanceCount = skyline.mesh.geometry.instanceCount = 0;
            }
            canopy.cancelFill();
            skyline.cancelFill();
            canopyCenter.copy(nadir);
            canopyOrigin.copy(nadir).multiplyScalar(1 + scale * surface.height(nadir.x, nadir.y, nadir.z));
            canopySlice = immediate ? -1 : 0;
            skylineSlice = immediate ? -1 : 0;
            if (immediate) {
                scatter(surface, scale, true, previous, false, true);
                canopy.upload(canopyOrigin);
                scatter(surface, scale, true, previous, false, true, 0, 1, true);
                skyline.upload(canopyOrigin);
            }
        } else if (canopySlice >= 0) {
            scatter(surface, scale, true, previous, false, true, canopySlice++, 6);
            if (canopySlice === 6) {
                canopy.upload(canopyOrigin);
                canopySlice = -1;
            }
        } else if (skylineSlice >= 0) {
            scatter(surface, scale, true, previous, false, true, skylineSlice++, 4, true);
            if (skylineSlice === 4) {
                skyline.upload(canopyOrigin);
                skylineSlice = -1;
            }
        }
        // Start normal flyover updates before the old guard band is
        // exhausted. Large jumps still repopulate immediately.
        const prefetch = !changed && !previous;
        const groves =
            groveSlice < 0 && metres < groveRange && (changed || moved(nadir, groveCenter, prefetch ? 74 : groveRefill));
        const trees =
            cardSlice < 0 && metres < 350 && (!haveTrees || moved(nadir, treeCenter, prefetch ? 34 : treeRefill));
        const blocksNeeded = metres < blockRange && (!haveBlocks || moved(nadir, blockCenter, blockRefill));
        if (!stands && !groves && !trees && !blocksNeeded) return;
        builds++;
        key = surface.key;
        lastScale = scale;
        sampledAt = NaN;
        up.copy(nadir);
        east.set(up.z, 0, -up.x).normalize();
        north.crossVectors(up, east);
        origin.copy(up).multiplyScalar(1 + scale * surface.height(up.x, up.y, up.z));
        if (prefetch && trees && haveTrees && !moved(nadir, treeCenter, treeRefill)) cardSlice = 0;
        if (prefetch && groves && !moved(nadir, groveCenter, groveRefill)) groveSlice = 0;
        // Short steps touch only the voxel ring. A card refill also
        // collects nearby voxel roots in the same pass. Flights above
        // either ring skip its CPU work entirely until the next descent.
        const fullTrees = trees && cardSlice < 0;
        if (blocksNeeded || fullTrees) {
            scatter(surface, scale, false, previous, fullTrees);
            for (const b of blocks) b.upload(origin);
            blockCenter.copy(nadir);
            haveBlocks = true;
            if (fullTrees) {
                field.needsUpdate = true;
                card.upload(origin);
                treeCenter.copy(nadir);
                haveTrees = true;
            }
            blockOffset.subVectors(origin, card.mesh.position);
        }
        if (groves && groveSlice < 0) {
            groveCenter.copy(nadir);
            scatter(surface, scale, true, previous);
            group.upload(origin);
        }
    }
    function lighting(sunVisibility) {
        spin.getWorldQuaternion(inverse).invert();
        const dayNight = time.atlasDayNight?.value > 0.5;
        if (dayNight) point.copy(time.atlasStarPosition.value);
        else {
            point.set(-0.65, 0.75, 0.1);
            if (camera) point.applyQuaternion(camera.quaternion);
        }
        point.normalize().applyQuaternion(inverse);
        sun.set(point.dot(east), point.dot(north), point.dot(up));
        if (!dayNight) {
            sun.z = Math.max(0.62, sun.z);
            sun.normalize();
            sky.setScalar(0.32);
            direct.setScalar(0.92);
            uniforms.visibility.value = 1;
        } else {
            const noon = smoothstep(sun.z, 0, 0.28);
            uniforms.visibility.value = smoothstep(sun.z, -0.005, 0.014) * clamp(sunVisibility, 0, 1);
            direct.set(1, 0.43 + 0.545 * noon, 0.2 + 0.74 * noon).multiplyScalar(uniforms.visibility.value);
            setAtlasSkylight(sky, sun.z);
        }
    }
    function reset() {
        key = null;
        for (const b of batches) b.show(false, 0);
    }
    function update(nadir, metres, regions, scale, enabled, sunVisibility = 1, quality = 1) {
        const surface = regions.current;
        if (
            disposed ||
            !enabled ||
            !surface?.spec ||
            !surface.map ||
            !habitat ||
            metres >= preloadCeiling ||
            Math.hypot(nadir.x, nadir.z) < 0.02 ||
            time.atlasSeasonView?.value >= 2
        )
            return reset();
        build(nadir, surface, scale, regions.previous, metres);
        if (metres >= canopyCutoff) {
            for (const b of batches) b.show(false, 0);
            return;
        }
        const blend = regions.previous ? 1 - regions.fraction : 0;
        for (const b of blocks) b.priorWeight.value = blend;
        card.priorWeight.value = cardSlice < 0 ? blend : 0;
        group.priorWeight.value = groveSlice < 0 ? blend : 0;
        canopy.priorWeight.value = canopySlice < 0 ? blend : 0;
        skyline.priorWeight.value = skylineSlice < 0 ? blend : 0;
        skyline.mesh.material.uniforms.fade.value = 1 - smoothstep(metres, 2350, canopyCutoff);
        const weights = time.atlasSeason?.value;
        const phase = time.atlasSeasonView?.value === 1 ? -1 : weights ? weights.x + weights.z : 0;
        if (sampledAt !== phase) {
            sampledAt = phase;
            const climate = celestial.climateStats?.(
                (Math.atan2(-up.z, up.x) * 360) / tau,
                (Math.asin(up.y) * 360) / tau
            );
            const sample = phase === -1 ? climate?.annualSurface : climate?.sample;
            season.set(sample?.snow || 0, sample?.vegetation || 0, sample?.wetness || 0);
        }
        uniforms.quality.value = quality;
        uniforms.fade.value = 1 - smoothstep(metres, 970, groveCutoff);
        lighting(sunVisibility);
        for (const b of blocks) b.show(metres < blockRange, quality);
        card.show(metres < 350, quality);
        group.show(metres < groveCutoff, quality);
        canopy.show(quality > 0, quality);
        skyline.show(quality > 0, quality);
    }
    function diagnostics() {
        const count = (b) => (b.mesh.visible ? b.mesh.geometry.instanceCount : 0);
        const size = atlas.image.data.byteLength + leaves.image.data.byteLength;
        return {
            visible: batches.some((b) => b.mesh.visible),
            pine: count(blocks[0]),
            mangrove: count(mangroves),
            crown: count(blocks[1]) + count(blocks[2]) + count(blocks[3]),
            blockInstances: blocks.reduce((sum, b) => sum + count(b), 0),
            blockTriangles: blocks.reduce((sum, b) => sum + (count(b) * b.mesh.geometry.index.count) / 3, 0),
            branchTriangles: blocks.reduce((sum, b) => sum + (count(b) * (b.branches?.geometry.index.count || 0)) / 3, 0),
            trees: count(card),
            groups: count(group),
            stands: count(canopy),
            skyline: count(skyline),
            builds,
            contactDraws: batches.filter((b) => b.contact?.visible).length,
            cpuBytes: disposed ? 0 : buffers + size + group.sortBytes + canopy.sortBytes + skyline.sortBytes,
            gpuBytes: disposed ? 0 : buffers + Math.floor((size * 4) / 3 / 4) * 4
        };
    }
    function dispose() {
        if (disposed) return;
        disposed = true;
        reset();
        for (const b of batches) b.dispose();
        atlas.dispose();
        leaves.dispose();
        field.dispose();
    }
    // Precompile the hidden near tiers while the flyover loads its first
    // surface. Proxies share GPU resources but never touch the live graph,
    // visibility flags, scattering buffers or the renderer's draw target.
    let compilation;
    function warmup(renderer, view = camera) {
        if (disposed || !view || typeof renderer?.compileAsync !== 'function') return Promise.resolve(false);
        if (!compilation) {
            const scene = new THREE.Scene();
            for (const b of batches) {
                for (const mesh of [b.mesh, b.branches, b.contact]) {
                    if (mesh) scene.add(new THREE.Mesh(mesh.geometry, mesh.material));
                }
            }
            compilation = (async () => {
                try {
                    await renderer.compileAsync(scene, view);
                    return !disposed;
                } catch {
                    // Ordinary first use can still compile these materials.
                    return false;
                }
            })();
        }
        return compilation;
    }
    return { update, reset, diagnostics, dispose, warmup };
}
