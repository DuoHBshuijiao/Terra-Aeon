import * as THREE from 'three';
import { finishWork, shareWork } from './globe-work.js';
import { townTrees, townTreeGLSL } from './globe-town-tree.js';
import { cityShadowGLSL } from './globe-city-shadow.js';
import { aerialGLSL, setAtlasSkylight } from './globe-sky.js';
import { civicProfile, emitCivic, gateProfile } from './globe-landmarks.js';
import {
    doorHost,
    marketCanopy,
    regionalStyle,
    terraceProfile,
    terraceHeight,
    terracePalette
} from './globe-architecture.js';

// TownView owns the layout, including the adjusted origin of a port. Borrow
// an open renderer when possible. Its worker and cached arrays remain its own.
const tau = 2 * Math.PI;
const { clamp, smoothstep } = THREE.MathUtils;
const cancelled = () => new DOMException('已离开这座城市', 'AbortError');

async function townLayout(parent, input, id, world, signal) {
    const { app, TownView } = parent;
    const detail = app.map?.detail;
    const layer = [detail, ...(detail?.neighbours || [])].find(
        (t) => t?.site?.kind === 'city' && t.site.id === id && t.renderer?.sk
    );
    const existing = layer?.renderer;
    // The flat view requests only visible blocks. A partial cache otherwise
    // turns unvisited houses into one-storey hip roofs and loses the market.
    const borrowed = existing?.sk;
    const missing = borrowed?.blocks.some((b) => !existing.blocks?.get(b.id)?.d && !b.landmarkDetail);
    const supplement = missing && borrowed.key && TownView?.prepareLayout && TownView?.createWorker;
    const options =
        !existing || supplement
            ? await TownView.prepareLayout(input, app.names?.['town:c:' + id], world.cities[id])
            : null;
    if (signal?.aborted || world !== app.data) throw cancelled();
    // Borrowing a layout must never interfere with the editor's worker queue.
    const worker = options ? TownView.createWorker() : null;
    let skeleton = borrowed;
    const blocks = new Map();
    return new Promise((resolve, reject) => {
        function finish(error) {
            signal?.removeEventListener('abort', abort);
            worker?.removeEventListener('message', receive);
            worker?.removeEventListener('messageerror', fail);
            worker?.removeEventListener('error', fail);
            worker?.terminate();
            if (error) reject(error);
            else resolve({ skeleton, details: [...blocks.values()] });
        }
        const abort = () => finish(cancelled());
        const fail = (event) => finish(new Error(event.message || '城市布局载入失败'));
        function requestParts(compatible = true) {
            const missing = [];
            for (const b of skeleton.blocks) {
                const d = existing?.blocks?.get(b.id)?.d || b.landmarkDetail;
                if (d) blocks.set(b.id, d);
                else missing.push(b.id);
            }
            if (worker && compatible && missing.length) worker.postMessage({ type: 'detail', job: 1, ids: missing });
            else finish();
        }
        function receive({ data }) {
            if (signal?.aborted || world !== app.data) return abort();
            if (data.job != null && data.job !== 1) return;
            if (data.type === 'error') return fail(data);
            if (data.type === 'skeleton') {
                // A saved variant may have changed while the old editor
                // layout remains open. Do not splice layouts across versions.
                skeleton ??= data.skeleton;
                requestParts(
                    !borrowed ||
                        (borrowed.key === data.skeleton.key && borrowed.blocks.length === data.skeleton.blocks.length)
                );
            } else if (data.type === 'details') {
                for (const d of data.details) blocks.set(d.id, d);
                if (!data.pending) finish();
            }
        }
        signal?.addEventListener('abort', abort, { once: true });
        worker?.addEventListener('message', receive);
        worker?.addEventListener('error', fail);
        worker?.addEventListener('messageerror', fail);
        if (!worker) requestParts();
        else worker.postMessage({ type: 'skeleton', job: 1, input, axes: options.axes, variant: options.variant });
    });
}

// Scan a convex or concave footprint at pixel centres. The clearance mask
// lives in the town's metre frame, independently of globe LOD and camera.
function polygon(target, size, pixels, points, value, first = 0, end = points.length) {
    if (end - first < 6) return;
    const half = size / 2;
    let lo = size,
        hi = -1;
    for (let k = first + 1; k < end; k += 2) {
        const y = points[k] * pixels + half - 0.5;
        lo = Math.min(lo, Math.ceil(y));
        hi = Math.max(hi, Math.floor(y));
    }
    const intersections = [];
    for (let row = Math.max(0, lo); row <= Math.min(size - 1, hi); ++row) {
        const y = (row + 0.5 - half) / pixels;
        intersections.length = 0;
        for (let i = first, j = end - 2; i < end; j = i, i += 2) {
            const a = points[i + 1],
                b = points[j + 1];
            if (a > y === b > y) continue;
            const x = points[i] + ((points[j] - points[i]) * (y - a)) / (b - a);
            intersections.push(clamp(Math.ceil(x * pixels + half - 0.5), 0, size));
        }
        if (intersections.length > 2) intersections.sort((a, b) => a - b);
        else if (intersections[0] > intersections[1]) intersections.reverse();
        for (let i = 0; i + 1 < intersections.length; i += 2) {
            const start = row * size + intersections[i],
                stop = row * size + intersections[i + 1];
            if (value === 255) target.fill(value, start, stop);
            else if (typeof value === 'function') {
                for (let p = start; p < stop; p++)
                    target[p] = Math.max(target[p], value((p - row * size + 0.5 - half) / pixels, y));
            } else for (let p = start; p < stop; p++) target[p] = Math.max(target[p], value);
        }
    }
}

function strip(ax, ay, bx, by, width) {
    const length = Math.hypot(bx - ax, by - ay) || 1;
    const dx = ((by - ay) * width) / (2 * length),
        dy = ((ax - bx) * width) / (2 * length);
    return [ax + dx, ay + dy, bx + dx, by + dy, bx - dx, by - dy, ax - dx, ay - dy];
}

function footprintDetail(block, d) {
    if (d) return d;
    if (block.landmarkDetail) return block.landmarkDetail;
    const overview = block.housingRoofs;
    return overview ? { id: block.id, parts: overview.parts, partTone: overview.tone } : null;
}

// One byte of building height (0.5 m units) for skylight/shadows. The
// second field is also consumed by the forest scatterer and road renderer.
export function urbanFootprint(city) {
    return finishWork(footprintSteps(city));
}

// No partial mask reaches vegetation, roads or the surveyed coastline.
function* footprintSteps(city) {
    const { frame, skeleton, details } = city;
    const style = regionalStyle(skeleton);
    const half = frame.half;
    const size = clamp(2 ** Math.ceil(Math.log2(half)), 512, 2048);
    const pixels = size / (2 * half),
        data = new Uint8Array(size * size),
        roofs = new Uint8Array(size * size);
    const byId = new Map(details.map((d) => [d.id, d]));
    let count = 0;
    for (const block of skeleton.blocks) {
        if ((++count & 7) === 0) yield;
        const d = footprintDetail(block, byId.get(block.id));
        if (block.poly) polygon(data, size, pixels, block.poly, 255);
        if (!d) continue;
        for (let i = 0; i < d.parts.length; i += 8) {
            polygon(data, size, pixels, d.parts, 255, i, i + 8);
            const civic = block.role ? civicProfile(block, d, i / 8, style.culture) : null;
            polygon(roofs, size, pixels, d.parts, civic?.mask ?? roofMask(d, i, style, block), i, i + 8);
        }
        for (let i = 0; i + 7 < (d.stalls?.length || 0); i += 8) {
            const stall = marketCanopy(d.stalls, i);
            if (!stall) continue;
            polygon(data, size, pixels, d.stalls, 255, i, i + 8);
            polygon(roofs, size, pixels, d.stalls, stall.mask, i, i + 8);
        }
    }
    if (skeleton.fort)
        visitFort(
            skeleton.fort,
            skeleton.roads,
            (corners) => polygon(roofs, size, pixels, corners.flat(), 28),
            (q, h) => polygon(roofs, size, pixels, q, Math.round(h * 2)),
            style.culture,
            (gate) => polygon(roofs, size, pixels, gate.footprint, gate.mask)
        );
    const fields = skeleton.fields;
    if (fields && !skeleton.deep)
        for (let i = 0; i < fields.tone.length; i++) {
            if ((i & 31) === 0) yield;
            polygon(data, size, pixels, fields.pts, 255, 2 * fields.off[i], 2 * fields.off[i + 1] || fields.pts.length);
        }
    for (const road of skeleton.roads || []) {
        if ((++count & 63) === 0) yield;
        const p = road.pts;
        for (let i = 2; i < p.length; i += 2)
            polygon(data, size, pixels, strip(p[i - 2], p[i - 1], p[i], p[i + 1], (road.w || 4) + 7), 255);
    }
    return { half, size, data, roofs };
}

export async function loadCity(parent, id, signal) {
    const app = parent.app,
        world = app.data;
    if (signal?.aborted) throw cancelled();
    if (!world?.cities[id]) throw new RangeError('找不到目标城市');
    const { data: input } = await app.call('cityInput', { idx: id, worldKey: app.worldKey() });
    if (signal?.aborted || world !== app.data) throw cancelled();
    if (!input?.frame) throw new Error('未取得城市坐标');
    const result = await townLayout(parent, input, id, world, signal);
    if (signal?.aborted || world !== app.data) throw cancelled();
    const city = {
        id,
        frame: input.frame,
        skeleton: result.skeleton,
        details: result.details,
        W: world.W,
        H: world.H,
        input
    };
    city.mask = await shareWork(footprintSteps(city), () => signal?.aborted || app.data !== world);
    if (signal?.aborted || world !== app.data) throw cancelled();
    return city;
}

// One coordinate transform for every city feature. The root stays at the
// unit-sphere origin of the town. Vertices are in its east/up/south metre
// frame, retaining local precision when the camera skims the eaves.
function coordinateSystem(city, radius) {
    const { frame, W, H } = city;
    function direction(x, y) {
        const lon = tau * ((frame.originX + x / frame.metresX) / W - 0.5);
        const lat = Math.PI * (0.5 - (frame.originY + y / frame.metresY) / H);
        return new THREE.Vector3(Math.cos(lat) * Math.cos(lon), Math.sin(lat), -Math.cos(lat) * Math.sin(lon));
    }
    const up = direction(0, 0);
    const east = new THREE.Vector3(up.z, 0, -up.x).normalize();
    const south = new THREE.Vector3().crossVectors(east, up);
    function local(x, y) {
        const v = direction(x, y);
        return [v.dot(east) * radius, (v.dot(up) - 1) * radius, v.dot(south) * radius];
    }
    return { up, east, south, local, direction, radius };
}

const vertexShader = `
    attribute vec4 panel;
    uniform sampler2D levels;
    uniform float phase, radius;
    varying vec3 tint, location, detail, cityEye;
    varying float distanceM, heightM;
    void main() {
        int id=int(panel.w);
        vec2 h=texelFetch(levels,ivec2(id%256,id/256),0).rg;
        location=position;
        heightM=position.y+dot(position.xz,position.xz)/ (2.*radius);
        location.y+=mix(h.x,h.y,phase);
        tint=color;
        detail=panel.xyz;
        // Tree leaves carry a unit normal in unused panel UVs. Separate U
        // ranges encode each hemisphere. Decode before interpolation.
        if(panel.z==4. && panel.x < -2.){
            float hemisphere=panel.x < -6. ? -1. : 1.;
            detail.x+=hemisphere<0. ? 4. : 0.;
            vec2 xz=detail.xy+vec2(4.,0.);
            detail.z+=hemisphere*sqrt(max(0.,1.-dot(xz,xz)))/3.;
        }
        vec4 p=modelViewMatrix*vec4(location,1.);
        cityEye=p.xyz*radius;
        distanceM=length(cityEye);
        gl_Position=projectionMatrix*p;
    }`;
const fragmentShader = `
    ${cityShadowGLSL}
    ${townTreeGLSL}
    ${aerialGLSL}
    uniform float radius, atlasDayNight;
    uniform vec3 atlasStarPosition;
    uniform vec3 sun, sky, beam;
    uniform float inverseExtent, darkness, fidelity;
    uniform sampler2D skyline;
    varying vec3 tint, location, detail, cityEye;
    varying float distanceM, heightM;
    float randomCell(vec2 p) {
        vec3 h=fract(vec3(p.xyx)*vec3(.1031,.1030,.0973));
        h+=dot(h,h.yzx+33.33);
        return fract((h.x+h.y)*h.z);
    }
    float shade(vec3 norm) {
        if(distanceM>2600. || sun.y<.01 || fidelity<.5)return 1.;
        vec2 base=.5+(location.xz+norm.xz*.95)*inverseExtent;
        float blocked=0.;
        for(int i=0;i<5;i++) {
            float t=1.8*exp2(float(i)*.91);
            float obstacle=textureLod(skyline,base+sun.xz*inverseExtent*t,0.).r*127.5;
            blocked=max(blocked,smoothstep(.15,2.7,obstacle-heightM-sun.y*t));
        }
        return 1.-.8*blocked;
    }
    void main(){
        vec3 norm=normalize(cross(dFdx(location),dFdy(location)));
        vec3 albedo=tint;
        float light=0.;
        vec2 grainCell=location.xz*3.1+location.y*2.1;
        vec2 footprint=fwidth(grainCell);
        float grain=(randomCell(floor(grainCell))-.5)*(1.-smoothstep(.4,1.2,max(footprint.x,footprint.y)));
        float kind=detail.z;
        vec2 uv=detail.xy;
        vec2 size=fwidth(uv);
        float closeUp=1.-smoothstep(580.,1550.,distanceM);
        float ambient=.68+.32*max(0.,norm.y);
        bool leaves=kind>3.5 && kind<4.5 && uv.x < -2.;
        if(kind<.5){
            if(kind>.1){
                // Staggered stone paving follows the plaza's edge. Merge
                // the joints as soon as a course is narrower than a pixel.
                vec2 slab=uv*vec2(1.55,2.35);
                slab.x+=.5*mod(floor(slab.y),2.);
                vec2 st=fract(slab);
                vec2 edge=min(st,1.-st);
                vec2 aa=max(vec2(.002),size*vec2(.82,1.22));
                vec2 stone=smoothstep(vec2(.022)-aa,vec2(.022)+aa,edge);
                float visible=1.-smoothstep(.07,.34,max(size.x,size.y));
                float stain=randomCell(floor(slab))-.5;
                albedo*=.88+visible*(.14*stain-.22*(1.-stone.x*stone.y)+.055*grain);
            }else albedo*=.88+.18*grain*closeUp;
        } else if(kind<1.5){
            // The fractional material code captures the facade family. The
            // vertical UV starts at the eave, independent of buried footings.
            float family=(kind-1.)*2.5;
            vec2 paneID=floor(uv)+floor(tint.rg*133.);
            float variation=randomCell(paneID);
            vec2 p=fract(uv)-.5;
            vec2 aa=max(size*.56,vec2(.002));
            vec2 aperture=vec2(.13+.071*fract(family*4.2),.17+.105*family);
            vec2 edge=abs(p)-aperture;
            // The arch modifies only the head of the opening. Warping
            // the whole cell bends the floor beams, sill and glazing bars.
            if(family>.66)edge.y=max(edge.y,p.y-aperture.y+max(.0,abs(p.x)-.024)*.78);
            vec2 pane=1.-smoothstep(-aa,aa,edge);
            vec2 surround=1.-smoothstep(.046-aa,.046+aa,edge);
            float glazing=pane.x*pane.y*closeUp;
            float trim=surround.x*surround.y*closeUp;
            float frame=smoothstep(.46-aa.x,.46+aa.x,abs(p.x))*step(family,.38)
                  +smoothstep(.458-aa.y,.458+aa.y,abs(p.y));
            albedo*=1.-(.18+.22*(1.-family))*frame*closeUp;
            albedo=mix(albedo,tint*.48,trim);
            float sill=surround.x*(1.-smoothstep(.021-aa.y,.021+aa.y,abs(p.y+aperture.y+.051)));
            albedo=mix(albedo,tint*1.11,sill*closeUp);
            vec3 glass=mix(vec3(.025,.036,.045),vec3(.1,.145,.18),variation);
            glass*=.89+.79*p.y;
            glass=mix(glass,tint*.42,step(.83,variation));
            float bars=min(smoothstep(.012-aa.x,.012+aa.x,abs(p.x)),smoothstep(.013-aa.y,.013+aa.y,abs(p.y-.045)));
            glass=mix(glass,tint*.65,(1.-bars)*(.7-.7*smoothstep(.03,.1,aa.x)));
            albedo=mix(albedo,glass,glazing);
            light=glazing*darkness*step(.56,variation)*mix(.15,1.,bars);
            albedo*=.48+.52*smoothstep(.0,.78,heightM);
            ambient*=.74+.26*smoothstep(.0,2.,heightM);
            albedo*=1.-.53*smoothstep(-.20,-.048,uv.y)*closeUp;
        } else if(kind<2.5) {
            if(kind<2.04){
                vec2 border=min(uv,1.-uv);
                float rim=smoothstep(.0,.058,min(border.x,border.y));
                albedo*=mix(1.,.53+.47*rim+.08*grain,closeUp);
            }else if(kind>2.2){
                // Dyed canvas with narrow cream stripes and a stitched hem.
                float stripes=1.-smoothstep(.032,.086+size.x,abs(fract(uv.x*6.)-.5));
                float hem=1.-smoothstep(.039,.07+size.y,uv.y);
                float trim=(.64*stripes+.82*hem)*(1.-smoothstep(.028,.15,max(size.x,size.y)));
                albedo=mix(tint,vec3(.84,.69,.43),clamp(trim,0.,1.));
                albedo*=.85+.22*uv.y;
            }else{
                // Course spacing follows the roof, even when the street
                // rotates. Fade both axes before the tiles start to alias.
                vec2 tiling=uv*vec2(3.6,2.85);
                tiling.x+=.5*mod(floor(tiling.y),2.);
                float seam=smoothstep(.35,.49,abs(fract(tiling.y)-.5));
                float tile=randomCell(floor(tiling))-.5;
                float rib=cos(tiling.x*6.283185);
                float amount=1.-smoothstep(.05,.22,max(size.x,size.y));
                albedo*=.96+(.24*tile-.30*seam+.07*rib+.04)*amount;
            }
        } else if(kind>3.1 && kind<3.3){
            float border=min(uv.x,1.-uv.x);
            float frame=1.-smoothstep(.044,.063+size.x,border);
            float plank=smoothstep(.39,.49,abs(fract(uv.x*8.)-.5));
            float strap=1.-smoothstep(.013,.027+size.y,abs(abs(uv.y-.48)-.30));
            float resolved=1.-smoothstep(.04,.16,max(size.x,size.y));
            albedo*=1.+resolved*(.58*frame-.31*plank-.52*strap);
        } else {
            albedo*=.96+.23*grain*closeUp;
            if(leaves){
                // Trees and field hedges share the canopy normal encoding.
                norm=normalize(vec3(uv.x+4.,(kind-4.)*3.,uv.y));
                albedo*=leafDapple(location,distanceM);
                ambient=.77+.31*norm.y;
            }else if(kind>4.5){
                // Furrows follow the parcel, but soil moisture and patches
                // of lodged crop continue through adjacent field boundaries.
                vec2 field=location.xz;
                float swath=sin(dot(field,vec2(.043,.026))+1.6*sin(field.y*.029));
                float moisture=sin(dot(field,vec2(-.019,.065))+.97*swath);
                float tuft=sin(uv.x*.41+sin(uv.y*.34))*sin(uv.y*.17+.65*swath);
                float rows=sin(uv.x*3.15+.42*tuft+.21*swath);
                float blades=1.-smoothstep(.18,1.12,size.x);
                float mottling=1.-smoothstep(420.,2050.,distanceM);
                albedo*=1.+mottling*(.082*swath+.094*moisture+.074*tuft*closeUp)+.12*rows*blades;
                albedo*=mix(vec3(1.),vec3(.81,1.,.84),mottling*smoothstep(.13,.94,moisture));
            }else if(kind>3.5){
                albedo*=.99+.26*grain*closeUp;
                ambient=.68+.40*max(0.,norm.y);
            }
        }
        float incidence=leaves ? leafBeam(norm,sun) : max(0.,dot(norm,sun));
        float shadow=incidence>0. && kind<1.5 ? shade(norm) : 1.;
        float visibility=atlasCityShadow(cityEye);
        shadow=min(shadow,.14+.86*visibility);
        ambient*=.84+.16*shadow;
        vec3 c=albedo*(sky*ambient+beam*incidence*shadow);
        c+=light*vec3(1.,.46,.14);
        if(atlasSkyParams.x>0. && distanceM>140.) {
            vec3 ray=normalize(cityEye)*mat3(viewMatrix);
            c=atlasVista(c,ray,length(cityEye)/radius,normalize(atlasStarPosition),atlasDayNight,0.);
        }
        gl_FragColor=vec4(c,1.);
        #include <colorspace_fragment>
    }`;

const fallbackTones = {
    west: ['#b4573e', '#a64b36', '#bf664b', '#9a4b3b', '#b96d4f', '#8e4b3d'],
    east: ['#6f757a', '#60676d', '#7c8287', '#666c71', '#565d63', '#858b90'],
    mideast: ['#e2d5b6', '#dacaa6', '#e7dbc0', '#d2c19d', '#eee3ca', '#cbb994']
};
const special = [
    '#8a7a64',
    '#c9a46a',
    '#d1a13a',
    '#4f7d62',
    '#7c858e',
    '#6ea596',
    '#ece3cc',
    '#a8483a',
    '#4b82a8',
    '#6c655d'
];
const wallTones = [
    '#e4d9b5',
    '#caad87',
    '#c89574',
    '#ebe5cd',
    '#b7ab93',
    '#ceae82',
    '#ba8264',
    '#bcbda9',
    '#d7c6a8',
    '#c4ae8b'
];
const woodTones = ['#ab8155', '#907154', '#bc9467', '#90745d', '#8b6951', '#a07b56'];
const parcelTones = ['#b3a48a', '#bdac8d', '#81965a', '#ac9c87', '#b6ab9b', '#c5b592'];
const pigment = (t) => new THREE.Color(t).toArray().map((v) => Math.round(v * 255));
function palette(sk) {
    const region = regionalStyle(sk);
    const style = sk.params?.axes || sk.axes || {};
    const wood = region.timber;
    const roofs =
        sk.params?.palette?.length >= 6
            ? sk.params.palette.slice(0, 6)
            : wood && style.culture === 'west'
              ? ['#9b7c56', '#8b6b49', '#a98b60', '#7e6348', '#b6745a', '#a2593f']
              : fallbackTones[style.culture] || fallbackTones.west;
    return {
        region,
        culture: region.culture,
        ...terracePalette(region, pigment),
        roofs: roofs.concat(special).map(pigment),
        clay: ['#7d6047', '#c39570', '#6c716b', '#a6573e', '#af9c7b', '#d8c896'].map(pigment),
        yards: ['#819348', '#9aab68', '#a29276', '#c8b894'].map(pigment),
        walls: (region.walls || (wood ? woodTones : wallTones)).map(pigment),
        parcels: parcelTones.map(pigment),
        lane: pigment('#cbbb9c'),
        stone: pigment('#aa9c86'),
        timber: pigment('#604b39'),
        leaves: ['#61743e', '#718c4b', '#50683d', '#859745', '#556e34'].map(pigment),
        canvas: ['#a64b34', '#425f71', '#c2964b', '#5b7961'].map(pigment),
        fields: (style.culture === 'east'
            ? ['#9aa965', '#819e52', '#b5b66b', '#93ac5b', '#b9ac65', '#90a95e', '#758944']
            : style.culture === 'mideast'
              ? ['#b5a866', '#aba957', '#ad9b68', '#8d934d', '#bead6d', '#9d9e55', '#7e8b46']
              : ['#b9a552', '#8f9e46', '#aab764', '#ae965c', '#829946', '#96a850', '#748744']
        ).map(pigment)
    };
}

// Roof IDs match src/town/contract.ts. Floor counts, orientation, and the
// footprint of every wing come from a detail block, including civic buildings.
const GABLE = 0,
    HIP = 1,
    FLAT = 2,
    DOME = 3,
    TOWER = 4,
    SHED = 5,
    STALL = 6,
    GER = 7,
    HUT = 8;
const interpolate = (a, b, t) => [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
const length = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);

function visitFort(fort, roads = [], tower, segment, culture, gatehouse) {
    // A gate can be on a bend or at the join of two wall paths. Cut a
    // shared disc out of both segments, including road shoulders.
    const gates = (fort.gates || []).map((g) => ({ x: g.x, y: g.y, r: 12 }));
    const segments = [];
    for (const road of roads) {
        if (road.cls > 1 || road.w < 6) continue;
        const p = road.pts;
        for (let i = 2; i < p.length; i += 2) {
            const x = p[i - 2],
                y = p[i - 1],
                dx = p[i] - x,
                dy = p[i + 1] - y;
            segments.push({ x, y, dx, dy, r: (road.w || 10) * 0.5 + 3 });
        }
    }
    for (const w of fort.walls || []) {
        const p = w.pts;
        for (let i = 2; i < p.length + (w.closed ? 2 : 0); i += 2) {
            const j = i % p.length,
                x = p[i - 2],
                y = p[i - 1],
                dx = p[j] - x,
                dy = p[j + 1] - y;
            for (const s of segments) {
                const det = dx * s.dy - dy * s.dx;
                if (Math.abs(det) < 1e-5) continue;
                const u = s.x - x,
                    v = s.y - y;
                const t = (u * s.dy - v * s.dx) / det,
                    k = (u * dy - v * dx) / det;
                if (t < 0 || t > 1 || k < 0 || k > 1) continue;
                const sec = Math.min(1.65, (Math.hypot(dx, dy) * Math.hypot(s.dx, s.dy)) / Math.abs(det));
                gates.push({ x: x + t * dx, y: y + t * dy, r: sec * s.r + 1 });
            }
        }
    }
    const towers = fort.towers || [];
    for (let i = 0; i < towers.length; i += 5) {
        const x = towers[i],
            y = towers[i + 1],
            r = towers[i + 2] * 0.5,
            theta = towers[i + 4];
        if (gates.some((g) => Math.hypot(g.x - x, g.y - y) < g.r + r)) continue;
        const a = r * Math.cos(theta),
            b = r * Math.sin(theta);
        tower(
            [
                [x - a + b, y - a - b],
                [x + a + b, y - a + b],
                [x + a - b, y + a + b],
                [x - a - b, y + a - b]
            ],
            4,
            TOWER,
            0,
            0,
            true
        );
    }
    for (const w of fort.walls || []) {
        const p = w.pts;
        const h = clamp((w.w || 4) * 1.45, 3.5, 9);
        for (let i = 2; i < p.length + (w.closed ? 2 : 0); i += 2) {
            const j = i % p.length;
            const x = p[i - 2],
                y = p[i - 1],
                dx = p[j] - x,
                dy = p[j + 1] - y;
            const len = Math.hypot(dx, dy);
            if (len < 0.01) continue;
            const gaps = [];
            for (const gate of gates) {
                const u = gate.x - x,
                    v = gate.y - y;
                const along = (u * dx + v * dy) / len,
                    side = (u * dy - v * dx) / len;
                if (Math.abs(side) >= gate.r) continue;
                const span = Math.sqrt(gate.r * gate.r - side * side);
                if (along + span > 0 && along - span < len)
                    gaps.push([Math.max(0, along - span), Math.min(len, along + span)]);
            }
            gaps.sort((a, b) => a[0] - b[0]);
            let start = 0;
            for (const [stop, end] of [...gaps, [len, len]]) {
                const lo = start;
                start = Math.max(end, start);
                if (stop - lo < 0.1) continue;
                const q = strip(
                    x + (dx * lo) / len,
                    y + (dy * lo) / len,
                    x + (dx * stop) / len,
                    y + (dy * stop) / len,
                    w.w || 4
                );
                segment(q, h);
                // Only cut ends flank a road. Ordinary wall joins stay clear.
                for (const end of [false, true]) {
                    if (end ? stop >= len : lo <= 0) continue;
                    const gate = gateProfile(q, end, culture);
                    if (gate) gatehouse(gate);
                }
            }
        }
    }
}

function elevation(type, floors, x, y, span, style, fort = false) {
    const h = type === GER || type === HUT ? 1.85 : type === STALL ? 2.4 : Math.max(1, floors) * 3;
    const n = Math.sin(x * 42.73 + y * 35.21) * 41751.13;
    const seed = n - Math.floor(n);
    const pitch = type === HIP || type === GABLE ? style.pitch : 1;
    const rise = clamp(span * pitch * (0.19 + seed * 0.2 + (type === TOWER ? 0.22 : 0)), 0.7, fort ? 9 : 5.5);
    return { h, rise, seed };
}

// The skyline texture is shared by road, terrain and building shaders.
// Use the same roof profile as the mesh, respecting the long-axis flag.
function roofMask(d, i, style, block) {
    const k = i / 8,
        type = d.partRoof?.[k] ?? HIP,
        p = d.parts;
    const ax = p[i],
        ay = p[i + 1],
        bx = p[i + 2] - ax,
        by = p[i + 3] - ay,
        cx = p[i + 6] - ax,
        cy = p[i + 7] - ay;
    const det = bx * cy - by * cx,
        w = Math.hypot(bx, by),
        depth = Math.hypot(cx, cy);
    const { h, rise } = elevation(
        type,
        d.partH?.[k] || 1,
        (ax + p[i + 4]) * 0.5,
        (ay + p[i + 5]) * 0.5,
        Math.min(w, depth),
        style
    );
    const encode = (value) => clamp(Math.round(2 * value), 1, 254);
    if (type === STALL || Math.abs(det) < 0.001) return encode(h);
    const loft = type === FLAT && terraceProfile(style, block, d, k);
    if (type === FLAT && !loft) return encode(h + 0.35);
    const rotated = !!d.partAxis?.[k];
    const stretch = rotated ? depth / w : w / depth;
    return (x, y) => {
        const u = ((x - ax) * cy - (y - ay) * cx) / det,
            v = ((y - ay) * bx - (x - ax) * by) / det;
        if (loft) return encode(h + terraceHeight(loft, u, v));
        const across = rotated ? 1 - u : v,
            along = rotated ? v : u;
        const slope = 1 - Math.abs(2 * across - 1);
        const end = 1 - Math.abs(2 * along - 1);
        const t =
            type === SHED
                ? across * 0.58
                : type === HIP
                  ? Math.min(slope, end * Math.max(1.11, stretch))
                  : type === GABLE
                    ? slope
                    : type === TOWER
                      ? Math.min(slope, end)
                      : 1 - Math.hypot(1 - slope, 1 - end);
        return encode(h + rise * clamp(t, 0, 1));
    };
}

function builder(frame, ink) {
    const positions = [],
        panels = [],
        colors = [],
        probes = [],
        unique = new Map();
    // Near detail can be culled with one draw range change, keeping distant
    // roofs and silhouettes identical as their street comes into view.
    const roof = [],
        walls = [],
        ground = [],
        fine = [];
    function probe(x, y) {
        const key = (Math.round(x * 2) + 32768) * 65536 + Math.round(y * 2);
        let id = unique.get(key);
        if (id === undefined) {
            id = probes.length / 3;
            unique.set(key, id);
            const p = frame.direction(x, y);
            probes.push(p.x, p.y, p.z);
        }
        return id;
    }
    function vertex(p, h, c, mode, site, u = p[0], v = p[1]) {
        const [x, y, z] = frame.local(p[0], p[1]);
        positions.push(x, y + h, z);
        panels.push(u, v, mode, site);
        colors.push(c[0], c[1], c[2]);
        return positions.length / 3 - 1;
    }
    function face(target, a, b, c, d) {
        target.push(a, b, c);
        if (d !== undefined) target.push(a, c, d);
    }
    function wall(a, b, ha, hb, base, c, site, mode = 1, list = walls) {
        const design = mode >= 1 && mode < 1.5;
        const n = Math.max(1, Math.round(length(a, b) / (design ? 2.5 + 3.8 * (mode - 1) : 2.8)));
        const sa = site ?? probe(...a),
            sb = site ?? probe(...b);
        face(
            list,
            vertex(a, base, c, mode, sa, 0, (base - (design ? ha : 0)) / 3),
            vertex(b, base, c, mode, sb, n, (base - (design ? hb : 0)) / 3),
            vertex(b, hb, c, mode, sb, n, design ? 0 : hb / 3),
            vertex(a, ha, c, mode, sa, 0, design ? 0 : ha / 3)
        );
    }
    // Accessories are part of the fine index range, and always share the
    // host foundation probe. No independent placements or draw calls.
    function fixture(q, bottom, top, wall, cap, site) {
        const lo = q.map((p) => vertex(p, bottom, wall, 3, site));
        const hi = q.map((p) => vertex(p, top, wall, 3, site));
        for (let i = 0; i < 4; i++) {
            const j = (i + 1) % 4;
            face(fine, lo[i], lo[j], hi[j], hi[i]);
        }
        face(fine, ...q.map((p) => vertex(p, top, cap, 3, site)));
    }
    // Each course is parallel to its eave. The end triangles of a hipped
    // roof have their own UVs so tiles turn with the roof at the hip.
    function pitchedRoof(q, corners, { height, rise, color, coat, site, inset, w, depth }) {
        const run = Math.hypot(depth * 0.5, rise);
        const peak = height + rise;
        const left = interpolate(q[0], q[3], 0.5),
            right = interpolate(q[1], q[2], 0.5);
        const a = interpolate(left, right, inset),
            b = interpolate(right, left, inset);
        const r0 = vertex(a, peak, color, 2.1, site, w * inset, run);
        const r1 = vertex(b, peak, color, 2.1, site, w * (1 - inset), run);
        face(roof, corners[0], corners[1], r1, r0);
        face(roof, corners[2], corners[3], r0, r1);
        if (inset) {
            const end = Math.hypot(w * inset, rise);
            for (const i of [1, 3]) {
                face(
                    roof,
                    vertex(q[i], height, color, 2.1, site, 0, 0),
                    vertex(q[(i + 1) % 4], height, color, 2.1, site, depth, 0),
                    vertex(i === 1 ? b : a, peak, color, 2.1, site, depth * 0.5, end)
                );
            }
        } else {
            for (const i of [0, 1]) {
                face(
                    walls,
                    vertex(q[i], height, coat, 3, site),
                    vertex(q[3 - i], height, coat, 3, site),
                    vertex(i ? b : a, peak, coat, 3, site)
                );
            }
        }
    }
    function roofCorners(q, heights, color, site, w, run) {
        return q.map((p, i) => vertex(p, heights[i], color, 2.1, site, i === 1 || i === 2 ? w : 0, i < 2 ? 0 : run));
    }
    // Keep every setback within the inherited flat deck. The loft is in
    // long-axis coordinates, independent of the original parapet orientation.
    function upperRoof(poly, t, base, plaster, deck, site) {
        const at = (a, b) => {
            const x = t.u + a * t.span,
                y = t.v + b * t.depth;
            const u = t.swap ? y : x,
                v = t.swap ? x : y;
            return interpolate(interpolate(poly[0], poly[1], u), interpolate(poly[3], poly[2], u), v);
        };
        const q = [at(0, 0), at(1, 0), at(1, 1), at(0, 1)];
        const eave = base + t.height;
        const pitched = t.roof === 'hip' || t.roof === 'gable';
        const coat = t.slate ? ink.stone : plaster;
        const color = t.roof === 'deck' ? deck : (t.slate ? ink.slate : ink.canopy)[t.tint];
        const rise = (i) => eave + (i > 1 && t.roof === 'shed' ? t.rise : 0);
        const mode = t.tall ? 1.12 : 3;
        const w = length(q[0], q[1]),
            depth = length(q[0], q[3]);
        const run = Math.hypot(depth, pitched ? 2 * t.rise : t.rise);
        const corners = roofCorners(q, [rise(0), rise(1), rise(2), rise(3)], color, site, w, run);
        for (let i = 0; i < 4; i++) {
            const j = (i + 1) % 4;
            wall(q[i], q[j], rise(i), rise(j), base, coat, site, mode);
        }
        if (pitched) {
            pitchedRoof(q, corners, { height: eave, rise: t.rise, color, coat, site, inset: t.inset, w, depth });
        } else face(roof, ...corners);
        // Only reveal small fascia boards near the observer. The roof and
        // upper wall stay in their normal geometry ranges through every LOD.
        for (const i of [0, 2]) {
            const a = interpolate(q[i], q[(i + 3) % 4], -0.008);
            const b = interpolate(q[i + 1], q[(i + 2) % 4], -0.008);
            wall(a, b, rise(i), rise(i), rise(i) - 0.19, ink.timber, site, 3, fine);
        }
    }
    // Lay out complete ground-floor window bays on the free spans of a
    // frontage. Keep upstairs windows continuous across door lintels.
    function frontage(a, b, h, base, plaster, site, mode, doors) {
        const width = length(a, b);
        const ux = (b[0] - a[0]) / width, uy = (b[1] - a[1]) / width;
        const gaps = [];
        for (let i = 0; i + 3 < doors.length; i += 4) {
            const x = doors[i] - a[0], y = doors[i + 1] - a[1];
            if (Math.abs(ux * y - uy * x) > 0.045) continue;
            const centre = ux * x + uy * y;
            if (centre < 0 || centre > width || Math.abs(Math.sin(doors[i + 2]) * ux - Math.cos(doors[i + 2]) * uy) > 0.02)
                continue;
            const margin = doors[i + 3] * 0.62 + 0.16;
            gaps.push([Math.max(0, centre - margin), Math.min(width, centre + margin)]);
        }
        if (!gaps.length) return wall(a, b, h, h, base, plaster, site, mode);
        const lintel = h > 4.5 ? 3 : h;
        if (lintel < h) wall(a, b, h, h, lintel, plaster, site, mode);
        const span = (left, right, glazed) => {
            if (right - left < 0.001) return;
            const p = interpolate(a, b, left / width), q = interpolate(a, b, right / width);
            wall(p, q, lintel, lintel, base, plaster, site, glazed && right - left >= 1.45 ? mode : 3);
        };
        let end = 0;
        for (const [left, right] of gaps.sort((p, q) => p[0] - q[0])) {
            span(end, left, true);
            span(Math.max(end, left), right, false);
            end = Math.max(end, right);
        }
        span(end, width, true);
    }
    function house(poly, floors, type, axis, tone, fort = false, loft = null, doors = null) {
        const q = axis ? [poly[1], poly[2], poly[3], poly[0]] : poly;
        const center = interpolate(q[0], q[2], 0.5);
        const site = probe(...center);
        const w = length(q[0], q[1]),
            depth = length(q[0], q[3]);
        const {
            h: high,
            rise,
            seed
        } = elevation(type, floors, center[0], center[1], Math.min(w, depth), ink.region, fort);
        const plaster = fort ? ink.stone : ink.walls[(Math.floor(seed * 19) + district) % ink.walls.length];
        const glaze = 0.68 + 0.67 * seed;
        const color = ink.roofs[tone] || ink.roofs[0];
        const tint = ink.clay[district % ink.clay.length];
        const wear = tone < 6 ? 0.08 + 0.26 * (1 - seed) : 0;
        const tile = color.map((v, k) => Math.min(255, v * glaze * (1 - wear) + tint[k] * wear));
        const base = -Math.max(2.2, Math.min(12, Math.max(w, depth) * 0.33));
        if (type === DOME || type === GER || type === HUT) {
            const radius = Math.min(w, depth) * 0.5;
            const ring = [],
                cap = [],
                upper = [];
            const top = vertex(center, high + rise, tile, 2.1, site);
            const n = type === DOME ? 12 : 8;
            for (let j = 0; j < n; j++) {
                const a = (tau * j) / n;
                const p = [center[0] + radius * Math.cos(a), center[1] + radius * Math.sin(a)];
                ring.push(p);
                cap.push(vertex(p, high, tile, 2.1, site));
                upper.push(
                    vertex(interpolate(p, center, type === DOME ? 0.32 : 0.76), high + rise * 0.81, tile, 2.1, site)
                );
            }
            for (let j = 0; j < n; j++) {
                const k = (j + 1) % n;
                wall(ring[j], ring[k], high, high, base, plaster, site, 3);
                face(roof, cap[j], cap[k], upper[k], upper[j]);
                face(roof, upper[j], upper[k], top);
            }
            return;
        }
        const pitched = type === GABLE || type === HIP;
        const at = (u, v) => interpolate(interpolate(q[0], q[1], u), interpolate(q[3], q[2], u), v);
        const area = (u, v, du, dv) => [at(u - du, v - dv), at(u + du, v - dv), at(u + du, v + dv), at(u - du, v + dv)];
        if (loft) {
            upperRoof(poly, loft, high, plaster, tile, site);
        } else if (w > 4 && depth > 4) {
            if (type === FLAT) {
                // Roof-access hatches, laundry awnings and flues keep the
                // original flat silhouette rather than adding another storey.
                if (seed < 0.39 && Math.min(w, depth) > 5.6) {
                    const u = seed < 0.18 ? 0.23 : 0.77,
                        v = seed < 0.11 || seed > 0.29 ? 0.26 : 0.74;
                    fixture(area(u, v, 1.1 / w, 1.23 / depth), high, high + 1.15 + seed * 1.8, plaster, tile, site);
                } else if (seed > 0.76) {
                    const canopy = area(0.5, 0.61, Math.min(0.32, 2.2 / w), Math.min(0.24, 1.5 / depth));
                    const c = ink.canvas[(district + Math.floor(seed * 31)) % 4];
                    face(fine, ...canopy.map((p, i) => vertex(p, high + (i < 2 ? 1.66 : 1.21), c, 3, site)));
                    for (let i = 0; i < 4; i++) {
                        const p = canopy[i],
                            height = high + (i < 2 ? 1.66 : 1.21);
                        wall(p, [p[0] + 0.085, p[1] + 0.065], height, height, high, ink.timber, site, 3, fine);
                    }
                }
            }
            if ((pitched && seed < 0.52) || (type === FLAT && seed > 0.53 && seed < 0.7)) {
                const u = 0.28 + 0.47 * seed,
                    v = seed < 0.25 ? 0.42 : 0.58;
                const h = high + (pitched ? rise : 0) + 0.84 + seed;
                fixture(area(u, v, 0.35 / w, 0.38 / depth), high - 0.02, h, ink.stone, ink.timber, site);
            }
        }
        const shed = type === SHED;
        const heights = q.map((_, i) => high + (shed && i >= 2 ? rise * 0.58 : 0));
        const run = pitched ? Math.hypot(depth, 2 * rise) : shed ? Math.hypot(depth, rise * 0.58) : depth;
        const eaves =
            type === FLAT
                ? q.map((p, i) => vertex(p, heights[i], tile, 2, site, i === 0 || i === 3 ? 0 : 1, i < 2 ? 0 : 1))
                : roofCorners(q, heights, tile, site, w, run);
        for (let j = 0; j < 4; j++) {
            const k = (j + 1) % 4;
            const mode = fort || shed ? 3 : 1 + seed * 0.4;
            if (doors?.length && mode < 1.5) frontage(q[j], q[k], heights[j], base, plaster, site, mode, doors);
            else wall(q[j], q[k], heights[j], heights[k], base, plaster, site, mode);
        }
        if (type === FLAT || shed || type === STALL) {
            face(roof, ...eaves);
            if (type === FLAT && w > 3 && depth > 3)
                for (let i = 0; i < 4; i++)
                    wall(q[i], q[(i + 1) % 4], high + 0.36, high + 0.36, high, plaster, site, 3, fine);
        } else if (type === TOWER) {
            const top = vertex(center, high + rise, tile, 2.1, site, w * 0.5, depth * 0.5);
            for (let i = 0; i < 4; i++) face(roof, eaves[i], eaves[(i + 1) % 4], top);
        } else {
            const inset = type === HIP ? Math.min(0.45, (depth * 0.5) / Math.max(w, 0.01)) : 0;
            if (w > 4 && depth > 4) {
                const thick = 0.16 / depth;
                face(
                    fine,
                    ...area(0.5, 0.5, 0.5 - inset, thick).map((p) =>
                        vertex(p, high + rise + 0.075, ink.timber, 3, site)
                    )
                );
                if (ink.region.east) {
                    // Three connected sections along each edge lift the
                    // corners of the tile skirt. Adjacent edges share a
                    // mitre at the hip. Gables keep both end walls exposed.
                    const over = ink.region.eave;
                    const out = area(0.5, 0.5, 0.5 + (type === HIP ? over / w : 0), 0.5 + over / depth);
                    const lift = (ink.culture === 'japanese' ? 0.22 : 0.51) * over;
                    const skirt = (p, height) => {
                        const x = p[0] - q[0][0],
                            y = p[1] - q[0][1];
                        const u = (x * (q[1][0] - q[0][0]) + y * (q[1][1] - q[0][1])) / w;
                        const v = (x * (q[3][0] - q[0][0]) + y * (q[3][1] - q[0][1])) / (depth * depth);
                        return vertex(p, height, tile, 2.1, site, u, v * run);
                    };
                    const outer = out.map((p) => skirt(p, high + lift));
                    for (const i of type === HIP ? [0, 1, 2, 3] : [0, 2]) {
                        const j = (i + 1) % 4;
                        const split = Math.min(0.26, 1.5 / length(out[i], out[j]));
                        const l = skirt(interpolate(out[i], out[j], split), high - 0.22);
                        const r = skirt(interpolate(out[j], out[i], split), high - 0.22);
                        face(fine, eaves[i], outer[i], l);
                        face(fine, eaves[i], l, r, eaves[j]);
                        face(fine, eaves[j], r, outer[j]);
                    }
                } else
                    for (const i of [0, 2]) {
                        const l = interpolate(q[i], q[(i + 3) % 4], -0.21 / depth);
                        const r = interpolate(q[i + 1], q[(i + 2) % 4], -0.21 / depth);
                        wall(l, r, high + 0.015, high + 0.015, high - 0.24, ink.timber, site, 3, fine);
                        face(
                            fine,
                            vertex(l, high, ink.timber, 3, site),
                            vertex(r, high, ink.timber, 3, site),
                            vertex(q[i + 1], high, ink.timber, 3, site),
                            vertex(q[i], high, ink.timber, 3, site)
                        );
                    }
            }
            pitchedRoof(q, eaves, { height: high, rise, color: tile, coat: plaster, site, inset, w, depth });
            if (type === GABLE && ink.region.cold && depth > 4 && w > 4) {
                for (const l of [0, 1]) {
                    const u = l === 0 ? -0.045 / w : 1 + 0.045 / w;
                    const edge = (t) => at(u, t);
                    // King post and inclined bargeboards sit just
                    // outside the plaster, with no coplanar overlap.
                    const crown = high + rise,
                        thickPost = 0.12 / depth;
                    wall(edge(0.5 - thickPost), edge(0.5 + thickPost), crown, crown, high, ink.timber, site, 3, fine);
                    for (const v of [0, 1]) {
                        face(
                            fine,
                            vertex(edge(v), high - 0.22, ink.timber, 3, site),
                            vertex(edge(0.5), crown - 0.22, ink.timber, 3, site),
                            vertex(edge(0.5), crown + 0.06, ink.timber, 3, site),
                            vertex(edge(v), high + 0.06, ink.timber, 3, site)
                        );
                    }
                }
            }
        }
    }

    function paving(points, color, lift = 0.06, list = ground, plaza = false) {
        if (points.length < 6) return;
        const pts = [];
        for (let i = 0; i < points.length; i += 2) pts.push(new THREE.Vector2(points[i], points[i + 1]));
        const tris = THREE.ShapeUtils.triangulateShape(pts, []);
        const start = positions.length / 3;
        if (plaza) {
            const axis = pts[1].clone().sub(pts[0]).normalize();
            for (const p of pts) {
                const x = p.x - pts[0].x,
                    y = p.y - pts[0].y;
                vertex([p.x, p.y], lift, color, 0.2, probe(p.x, p.y), x * axis.x + y * axis.y, y * axis.x - x * axis.y);
            }
        } else for (const p of pts) vertex([p.x, p.y], lift, color, 0, probe(p.x, p.y));
        for (const [a, b, c] of tris) face(list, start + a, start + b, start + c);
    }
    // A shallow flared footing. Darken the root or post contact and let
    // its outer rim catch the sky. Reuse the support's terrain probe.
    function footing(x, y, r, height, site, sides, angle, rim) {
        const hub = vertex([x, y], height, ink.timber, 3, site);
        const ring = [];
        for (let i = 0; i < sides; i++) {
            const a = angle + i * tau / sides;
            const dx = r * Math.cos(a), dy = r * Math.sin(a);
            const outer = vertex([x + dx, y + dy], -0.32, ink.timber, 3, site);
            const top = vertex([x + dx * 0.86, y + dy * 0.86], height * 0.88, rim, 3, site);
            ring.push([outer, top]);
        }
        for (let i = 0; i < sides; i++) {
            const [a, b] = ring[i], [c, d] = ring[(i + 1) % sides];
            face(fine, a, c, d, b);
            face(fine, hub, b, d);
        }
    }
    function tree(x, y, r, planted = false) {
        if (!(r > 0) || frame.roadAt?.(x, y, Math.min(7, r * 1.15))) return;
        const orientation = x * 21.1 + y * 52.1;
        const variety = Math.abs(Math.floor(orientation * 1.79)) % 9;
        const form = variety < 2 ? 1 : variety < 6 ? 0 : 2;
        const { vertices, indices, core } = townTrees[form];
        const c = ink.leaves[Math.abs(orientation | 0) % ink.leaves.length];
        const u = Math.cos(orientation),
            v = Math.sin(orientation);
        const height = r * ((form === 1 ? 3.68 : form === 2 ? 2.42 : 2.81) + 0.37 * u);
        // One conversion and one drape per root. Rotate the shape and its
        // normals together, keeping the trunk seated on a shared foundation.
        const start = positions.length / 3,
            site = probe(x, y),
            [east, base, south] = frame.local(x, y);
        for (const p of vertices) {
            positions.push(east + (u * p.x - v * p.z) * r, base + p.y * height, south + (v * p.x + u * p.z) * r);
            if (p.nx || p.ny || p.nz) {
                const shade = 0.56 + 0.64 * p.y;
                colors.push(c[0] * shade, c[1] * shade, c[2] * shade);
                panels.push(u * p.nx - v * p.nz - (p.ny < 0 ? 8 : 4), v * p.nx + u * p.nz, 4, site);
            } else {
                colors.push(...ink.timber);
                panels.push(0, 0, 3, site);
            }
        }
        for (let i = 0; i < indices.length; i++) (i < core ? ground : fine).push(start + indices[i]);
        if (planted) footing(x, y, Math.min(0.85, r * 0.29), 0.175, site, 8, orientation, ink.clay[0]);
    }
    function doorway(parts, x, y, a, w, shop) {
        const s = Math.sin(a),
            c = Math.cos(a);
        const { cx, cy, side } = doorHost(parts, x, y, c, s);
        const site = probe(cx, cy);
        const at = (u, v) => [x + c * u - side * s * v, y + s * u + side * c * v];
        const left = at(-w * 0.5, 0.065),
            right = at(w * 0.5, 0.065);
        face(
            fine,
            vertex(left, -0.4, ink.timber, 3.2, site, 0, -0.17),
            vertex(right, -0.4, ink.timber, 3.2, site, 1, -0.17),
            vertex(right, 2.3, ink.timber, 3.2, site, 1, 1),
            vertex(left, 2.3, ink.timber, 3.2, site, 0, 1)
        );
        if (shop) {
            const color = ink.canvas[Math.abs(Math.round(x + y)) % 4];
            const span = w * 0.61;
            face(
                fine,
                vertex(at(-span, 0), 2.85, color, 2.3, site, 0, 1),
                vertex(at(span, 0), 2.85, color, 2.3, site, 1, 1),
                vertex(at(span, 1.85), 2.25, color, 2.3, site, 1, 0),
                vertex(at(-span, 1.85), 2.25, color, 2.3, site, 0, 0)
            );
            wall(at(-span, 1.85), at(span, 1.85), 2.25, 2.25, 2.08, color, site, 3, fine);
        }
    }
    function marketStall({ x, y, at, eave, rise }) {
        const site = probe(x, y);
        const color = ink.canvas[Math.abs(Math.round(x + y)) % ink.canvas.length];
        const key = Math.imul(Math.round(x * 16), 73856093) ^ Math.imul(Math.round(y * 16), 19349663);
        const seed = Math.imul(key ^ (key >>> 16), 0x7feb352d) >>> 0;
        const top = vertex([x, y], eave + rise, color, 2.3, site, 0.5, 1);
        const corners = [at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)];
        // Keep the open awning and supports with the courtyard. The counter
        // and hanging fabric only appear in the near index range.
        for (let i = 0; i < 4; i++) {
            const a = corners[i],
                b = corners[(i + 1) % 4];
            face(ground, vertex(a, eave, color, 2.3, site, 0, 0), vertex(b, eave, color, 2.3, site, 1, 0), top);
            wall(a, b, eave, eave, eave - 0.16, color, site, 3, fine);
            const p = interpolate(a, [x, y], 0.12);
            const axis = Math.atan2(b[1] - a[1], b[0] - a[0]);
            const radius = Math.min(0.21, length(a, b) * 0.067, length(a, corners[(i + 3) % 4]) * 0.067);
            footing(p[0], p[1], radius, 0.26, site, 4, axis + Math.PI / 4, ink.stone);
            for (const [dx, dy] of [
                [0.058, 0],
                [0, 0.058]
            ]) {
                wall(
                    [p[0] - dx, p[1] - dy],
                    [p[0] + dx, p[1] + dy],
                    eave + rise * 0.12,
                    eave + rise * 0.12,
                    -0.5,
                    ink.timber,
                    site,
                    3,
                    ground
                );
            }
        }
        fixture(
            [at(-0.75, -0.78), at(0.75, -0.78), at(0.75, -0.32), at(-0.75, -0.32)],
            -0.22,
            0.84,
            ink.timber,
            ink.clay[district % ink.clay.length],
            site
        );
        // Keep all stock on the existing counter. Reuse its foundation and
        // near draw range so the square and its passages remain unchanged.
        const box = (u, w, d, v = -0.55) => [
            at(u - w, v - d), at(u + w, v - d), at(u + w, v + d), at(u - w, v + d)
        ];
        const stock = [pigment('#d55132'), pigment('#e5aa36'), pigment('#96ad52'), pigment('#9b5678')];
        const wood = ink.clay[1];
        for (let i = 0; i < 3; i++) {
            const u = (i - 1) * 0.48;
            const variant = (seed >>> (i * 5)) & 31;
            const goods = stock[variant % stock.length];
            if (variant < 8) {
                // Folded cloth, slightly offset from one layer to the next.
                for (let k = 0; k < 3; k++) {
                    const h = 0.84 + k * 0.098;
                    const tint = k === 1 ? ink.lane : k ? goods : color;
                    fixture(box(u + (k - 1) * 0.018, 0.18, 0.16), h, h + 0.098, tint, tint, site);
                }
            } else {
                const rim = 0.96 + 0.045 * (variant % 3);
                fixture(box(u, 0.214, 0.193), 0.84, rim, variant & 1 ? wood : ink.clay[0], ink.yards[3], site);
                // Four low, faceted heaps sit inside the pale crate lip.
                for (const du of [-0.094, 0.094]) {
                    for (const dv of [-0.08, 0.08]) {
                        const t = variant & 2 && du > 0 ? stock[(variant + 1) % stock.length] : goods;
                        const base = box(u + du, 0.094, 0.08, -0.55 + dv).map((p) => vertex(p, rim, t, 3, site));
                        const peak = vertex(at(u + du, -0.55 + dv), rim + 0.17 + du * dv * 4, t, 3, site);
                        for (let j = 0; j < 4; j++) face(fine, base[j], base[(j + 1) % 4], peak);
                    }
                }
            }
        }
        // A short windbreak on the stock side hangs between the poles.
        // Folded lower corners vary by position, independent of build order.
        const side = seed & 1 ? -1 : 1;
        const drop = 0.56 + 0.1 * ((seed >>> 16) & 3);
        const hem = (u, v, h, s, t) => vertex(at(side * u, v), h, color, 2.3, site, s, t);
        const a = hem(0.88, -0.88, eave, 0, 1);
        const b = hem(0.88, -0.46, eave, 0.5, 1);
        const c = hem(0.88, -0.04, eave, 1, 1);
        const fold = hem(0.94, -0.46, eave - drop, 0.5, 0);
        face(fine, a, b, fold, hem(0.88, -0.88, eave - drop + 0.09, 0, 0));
        face(fine, b, c, hem(0.86, -0.04, eave - drop + 0.23, 1, 0), fold);
        stalls++;
    }
    let district = 0;
    let parts = 0,
        stalls = 0,
        buildings = 0;
    function block(b, d) {
        if (!d) return;
        district = (Math.imul(b.id + 1, 2654435761) >>> 8) % 97;
        const names = new Set();
        for (let j = 0, k = 0; j < d.parts.length; j += 8, k++) {
            const corners = [];
            for (let n = j; n < j + 8; n += 2) corners.push([d.parts[n], d.parts[n + 1]]);
            const civic = b.role ? civicProfile(b, d, k, ink.culture) : null;
            if (civic) emitCivic(civic, { vertex, face, wall, probe, roof, fine, ink });
            else {
                const type = d.partRoof?.[k] ?? HIP;
                const loft = type === FLAT ? terraceProfile(ink.region, b, d, k) : null;
                house(corners, d.partH?.[k] || 1, type, d.partAxis?.[k] || 0, d.partTone?.[k] || 0, false, loft, d.doors);
            }
            names.add(d.partBld?.[k] ?? k);
            parts++;
        }
        buildings += names.size;
        for (let i = 0; i < (d.lotOff?.length || 0); i++) {
            const first = 2 * d.lotOff[i],
                end = i + 1 < d.lotOff.length ? 2 * d.lotOff[i + 1] : d.lots.length;
            const kind = d.lotKind[i];
            paving(
                d.lots.slice(first, end),
                ink.parcels[kind] || ink.parcels[0],
                0.06,
                ground,
                kind === 4 || kind === 5
            );
        }
        for (let i = 0; i < (d.yardKind?.length || 0); i++) {
            paving(d.yards.slice(i * 8, i * 8 + 8), ink.yards[d.yardKind[i]] || ink.yards[1], 0.085, ground);
        }
        const lanes = d.lanes || [],
            boundary = d.walls || [];
        for (let i = 0; i < lanes.length; i += 5) {
            paving(strip(lanes[i], lanes[i + 1], lanes[i + 2], lanes[i + 3], lanes[i + 4]), ink.lane, 0.1);
        }
        for (let i = 0; i < boundary.length; i += 4) {
            wall(
                [boundary[i], boundary[i + 1]],
                [boundary[i + 2], boundary[i + 3]],
                1.25,
                1.25,
                -0.9,
                ink.stone,
                null,
                3,
                fine
            );
        }
        const trees = d.trees || [];
        for (let i = 0; i < trees.length; i += 3) tree(trees[i], trees[i + 1], trees[i + 2], true);
        const doors = d.doors || [];
        for (let i = 0, j = 0; i < doors.length; i += 4) {
            const shop = d.shopDoors?.[j] === i;
            if (shop) j++;
            doorway(d.parts, doors[i], doors[i + 1], doors[i + 2], doors[i + 3], shop);
        }
        for (let i = 0; i + 7 < (d.stalls?.length || 0); i += 8) {
            const stall = marketCanopy(d.stalls, i);
            if (stall) marketStall(stall);
        }
    }
    function rural(sk, cell) {
        const f = sk.fields,
            t = sk.trees,
            bank = sk.siteGeo?.fieldDistrict;
        // Trace actual parcel boundaries. Split long edges to let draping
        // follow the regional terrain instead of bridging entire valleys.
        for (const i of cell.fields) {
            const first = f.off[i] * 2,
                end = f.off[i + 1] * 2 || f.pts.length;
            if (end - first < 6) continue;
            const ring = (coords, a = 0, b = coords.length) => {
                const path = [];
                for (let j = a; j < b; j += 2) path.push(new THREE.Vector2(coords[j], coords[j + 1]));
                return path;
            };
            const path = ring(f.pts, first, end);
            const holes = bank?.terrace ? (bank.fields[i]?.holes || []).map((h) => ring(h)) : [];
            const ids = THREE.ShapeUtils.triangulateShape(path, holes);
            const points = path.concat(...holes);
            const color = ink.fields[f.tone[i]] || ink.fields[0];
            const axis = path[1].clone().sub(path[0]).normalize();
            const emitted = new Map();
            function emit(p) {
                const site = probe(p.x, p.y);
                let n = emitted.get(site);
                if (n === undefined) {
                    n = vertex([p.x, p.y], 0.115, color, 5, site, p.x * axis.y - p.y * axis.x, p.dot(axis));
                    emitted.set(site, n);
                }
                return n;
            }
            function split(a, b, c, depth) {
                const ab = a.distanceToSquared(b),
                    bc = b.distanceToSquared(c),
                    ca = c.distanceToSquared(a);
                const max = Math.max(ab, bc, ca);
                if (depth > 0 && max > 48 * 48) {
                    if (max === bc) [a, b, c] = [b, c, a];
                    else if (max === ca) [a, b, c] = [c, a, b];
                    const mid = a.clone().lerp(b, 0.5);
                    split(a, mid, c, depth - 1);
                    split(mid, b, c, depth - 1);
                } else face(ground, emit(a), emit(b), emit(c));
            }
            for (const [a, b, c] of ids) split(points[a], points[b], points[c], 5);
        }
        for (const i of cell.trees) tree(t[i], t[i + 1], t[i + 2]);
        const h = sk.hedges;
        for (const i of cell.hedges) {
            const x = h[i], y = h[i + 1];
            const dx = h[i + 2] - x, dy = h[i + 3] - y;
            const span = Math.hypot(dx, dy);
            if (!(span > 0.5)) continue;
            // Taper a low triangular hedge along the mapped windbreak.
            // Each section gets a terrain probe, shared by the two flanks.
            const steps = Math.min(48, Math.max(2, Math.ceil(span / 10)));
            const nx = -dy / span, ny = dx / span;
            let left, crown, right;
            for (let j = 0; j <= steps; j++) {
                const u = x + dx * (j / steps), v = y + dy * (j / steps);
                if (frame.roadAt?.(u, v, 1.26)) {
                    left = undefined;
                    continue;
                }
                const seed = Math.sin(u * 7.19 + v * 9.21) * 49129.1;
                const vigour = seed - Math.floor(seed);
                const taper = j === 0 || j === steps ? 0.33 : 1;
                const r = (0.74 + 0.52 * vigour) * taper;
                const site = probe(u, v);
                const leaf = ink.leaves[Math.floor(vigour * ink.leaves.length)];
                const a = vertex([u - nx * r, v - ny * r], -0.32, ink.leaves[2], 4, site, -4 - nx * 0.94, -ny * 0.94);
                const b = vertex([u, v], (0.85 + vigour) * taper, leaf, 4, site, -4, 0);
                const c = vertex([u + nx * r, v + ny * r], -0.32, ink.leaves[2], 4, site, -4 + nx * 0.94, ny * 0.94);
                // Also clip between stations so even a narrow path cuts a gap.
                if (left !== undefined && frame.roadAt) {
                    const samples = Math.ceil(span / steps / 3);
                    for (let s = 1; s < samples; s++) {
                        if (frame.roadAt(u - dx * s / (steps * samples), v - dy * s / (steps * samples), 1.26)) {
                            left = undefined;
                            break;
                        }
                    }
                }
                if (left !== undefined) {
                    face(fine, left, a, b, crown);
                    face(fine, crown, b, c, right);
                }
                left = a;
                crown = b;
                right = c;
            }
        }
    }
    function fortify(fort, roads) {
        visitFort(fort, roads, house, (q, h) => {
            const top = [];
            for (let n = 0; n < 8; n += 2) {
                const a = [q[n], q[n + 1]],
                    b = [q[(n + 2) % 8], q[(n + 3) % 8]];
                wall(a, b, h, h, -2, ink.stone, null, 3);
                top.push(vertex(a, h, ink.stone, 3, probe(...a)));
            }
            face(roof, ...top);
        }, ink.culture, (gate) => emitCivic(gate, { vertex, face, wall, probe, roof, fine, ink }));
    }
    function mesh(uniforms) {
        if (!positions.length) return null;
        const g = new THREE.BufferGeometry();
        const indices = roof.concat(walls, ground, fine);
        g.setIndex(indices);
        g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
        g.setAttribute('color', new THREE.Uint8BufferAttribute(colors, 3, true));
        g.setAttribute('panel', new THREE.Float32BufferAttribute(panels, 4));
        g.computeBoundingSphere();
        const center = g.boundingSphere.center;
        const directions = new Float64Array(probes);
        const rows = Math.ceil(directions.length / 3 / 256);
        const data = new Float32Array(rows * 512);
        const levels = new THREE.DataTexture(data, 256, rows, THREE.RGFormat, THREE.FloatType);
        const material = new THREE.ShaderMaterial({
            uniforms: { ...uniforms, levels: { value: levels }, phase: { value: 1 } },
            vertexShader,
            fragmentShader,
            vertexColors: true,
            side: THREE.DoubleSide,
            polygonOffset: true,
            polygonOffsetFactor: -1,
            polygonOffsetUnits: -1
        });
        const object = new THREE.Mesh(g, material);
        object.name = 'town-block';
        const bytes =
            g.index.array.byteLength +
            Object.values(g.attributes).reduce((v, a) => v + a.array.byteLength, 0) +
            data.byteLength;
        const batch = {
            object,
            center,
            baseRadius: g.boundingSphere.radius,
            directions,
            scratch: new Float32Array(directions.length / 3),
            levels,
            bytes,
            parts,
            stalls,
            buildings,
            counts: [
                roof.length,
                roof.length + walls.length,
                roof.length + walls.length + ground.length,
                indices.length
            ],
            dispose() {
                g.dispose();
                material.dispose();
                levels.dispose();
                object.removeFromParent();
            }
        };
        return batch;
    }
    return { block, fortify, mesh, rural };
}

// A new relief window can arrive every few dozen frames. Sample the blocks
// facing the camera first. Never upload a partial foundation or retain a
// discarded terrain surface just because its neighbourhood is off screen.
function drape(batch, surface, key, scale, deadline) {
    const { directions: d, levels, object, baseRadius, scratch } = batch;
    if (batch.pendingKey !== key) {
        batch.pendingKey = key;
        batch.cursor = 0;
    }
    let i = batch.cursor;
    for (; i < d.length; i += 3) {
        scratch[i / 3] = surface.height(d[i], d[i + 1], d[i + 2]) * scale;
        if (i % 384 === 381 && performance.now() > deadline) {
            batch.cursor = i + 3;
            return false;
        }
    }
    const data = levels.image.data;
    let min = Infinity,
        max = -Infinity;
    for (let k = 0; k < scratch.length; k++) {
        const h = scratch[k];
        const old = batch.lastKey ? data[2 * k + 1] : h;
        data[2 * k] = old;
        data[2 * k + 1] = h;
        min = Math.min(min, h, old);
        max = Math.max(max, h, old);
    }
    batch.center.y = (min + max) * 0.5;
    object.geometry.boundingSphere.radius = baseRadius + (max - min) * 0.5 + 48;
    levels.needsUpdate = true;
    batch.lastKey = key;
    return true;
}

function partition(city) {
    const cells = new Map();
    const details = new Map(city.details.map((d) => [d.id, d]));
    for (const block of city.skeleton.blocks) {
        const d = footprintDetail(block, details.get(block.id));
        if (!d) continue;
        const [x, y, X, Y] = block.bbox || [0, 0, 0, 0];
        const key = Math.floor((x + X) / 840) + ':' + Math.floor((y + Y) / 840);
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push([block, d]);
    }
    const rural = new Map();
    const sk = city.skeleton;
    if (!sk.deep) {
        const at = (x, y) => {
            const key = Math.floor(x / 600) + ':' + Math.floor(y / 600);
            if (!rural.has(key)) rural.set(key, { fields: [], trees: [], hedges: [] });
            return rural.get(key);
        };
        const f = sk.fields,
            t = sk.trees,
            h = sk.hedges;
        for (let i = 0; i < (f?.tone.length || 0); i++) {
            const j = f.off[i] * 2;
            at(f.pts[j], f.pts[j + 1]).fields.push(i);
        }
        // TownView may provide >90k tree centres; cap decoration memory and
        // keep the same subset across all view changes. Globe forest fills gaps.
        const stride = 3 * Math.max(1, Math.ceil((t?.length || 0) / 36000));
        for (let i = 0; i < (t?.length || 0); i += stride) at(t[i], t[i + 1]).trees.push(i);
        for (let i = 0; i < (h?.length || 0); i += 4) at(h[i], h[i + 1]).hedges.push(i);
    }
    return [...rural.values(), ...cells.values()];
}

export function createUrban({ celestial, terrain, camera, draw, cityShadow, clearedRoad }) {
    const radius = terrain.radiusKm * 1000,
        spin = celestial.spin,
        time = celestial.terrainUniforms;
    const root = new THREE.Group();
    root.name = 'settlement';
    root.scale.setScalar(1 / radius);
    spin.add(root);
    const sun = new THREE.Vector3(),
        sky = new THREE.Vector3(),
        beam = new THREE.Vector3();
    const inverse = new THREE.Quaternion(),
        temp = new THREE.Vector3(),
        eye = new THREE.Vector3();
    const uniforms = {
        ...cityShadow?.uniforms,
        atlasSkyParams: time.atlasSkyParams,
        atlasSkyCold: time.atlasSkyCold,
        atlasAerosol: time.atlasAerosol,
        atlasDayNight: time.atlasDayNight,
        atlasStarPosition: time.atlasStarPosition,
        sun: { value: sun },
        sky: { value: sky },
        beam: { value: beam },
        radius: { value: radius },
        darkness: { value: 0 },
        skyline: { value: null },
        inverseExtent: { value: 1 },
        fidelity: { value: 1 }
    };
    let active,
        frame,
        ink,
        disposed = false;
    const batches = [],
        candidates = [];
    const frustum = new THREE.Frustum(),
        projection = new THREE.Matrix4();
    const testSphere = new THREE.Sphere();
    let previousSurface,
        previousScale,
        revision = 0,
        postponed = 0;
    let jobs = [],
        triangles = 0,
        visible = 0,
        buildings = 0,
        stalls = 0,
        parts = 0,
        gpuBytes = 0;
    function reset() {
        root.visible = false;
        active = frame = ink = previousSurface = null;
        candidates.length = postponed = 0;
        for (const b of batches) b.dispose();
        batches.length = 0;
        uniforms.skyline.value?.dispose();
        uniforms.skyline.value = null;
        jobs = [];
        triangles = visible = buildings = stalls = parts = gpuBytes = 0;
    }
    function begin(city) {
        reset();
        active = city;
        frame = coordinateSystem(city, radius);
        if (clearedRoad) {
            const { originX, originY, metresX, metresY } = city.frame;
            frame.roadAt = (x, y, extra) => clearedRoad(
                ((originX + x / metresX) / city.W) * terrain.width,
                ((originY + y / metresY) / city.H) * terrain.height,
                extra
            );
        }
        root.position.copy(frame.up);
        root.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(frame.east, frame.up, frame.south));
        ink = palette(city.skeleton);
        const mask = city.mask || urbanFootprint(city);
        const skyline = new THREE.DataTexture(mask.roofs, mask.size, mask.size, THREE.RedFormat);
        skyline.minFilter = skyline.magFilter = THREE.LinearFilter;
        skyline.needsUpdate = true;
        uniforms.skyline.value = skyline;
        uniforms.inverseExtent.value = 0.5 / mask.half;
        gpuBytes = mask.roofs.byteLength;
        jobs = partition(city);
        if (city.skeleton.fort) jobs.push(null);
    }
    function build() {
        const deadline = performance.now() + 2.8;
        while (jobs.length) {
            const cell = jobs.pop(),
                b = builder(frame, ink);
            if (cell?.fields) b.rural(active.skeleton, cell);
            else if (cell) for (const [block, d] of cell) b.block(block, d);
            else b.fortify(active.skeleton.fort, active.skeleton.roads);
            const batch = b.mesh(uniforms);
            if (batch) {
                batch.rural = !!cell?.fields;
                root.add(batch.object);
                batches.push(batch);
                buildings += batch.buildings;
                stalls += batch.stalls;
                parts += batch.parts;
                gpuBytes += batch.bytes;
            }
            if (performance.now() >= deadline) break;
        }
        if (jobs.length) draw?.();
    }
    function update(nadir, metres, regions, scale, enabled, sunshine = 1, tier = 1, city = null) {
        if (disposed) return;
        if (!city || !enabled || metres > 26000 || time.atlasSeasonView?.value >= 2) {
            if (active) reset();
            return;
        }
        if (active !== city) begin(city);
        if (jobs.length) build();
        root.visible = true;
        const daylight = time.atlasDayNight?.value > 0.5;
        spin.getWorldQuaternion(inverse).invert();
        if (daylight) temp.copy(time.atlasStarPosition.value);
        else {
            temp.set(-0.65, 0.75, 0.1);
            if (camera) temp.applyQuaternion(camera.quaternion);
        }
        temp.normalize().applyQuaternion(inverse);
        sun.set(temp.dot(frame.east), temp.dot(frame.up), temp.dot(frame.south));
        if (daylight) {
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
        uniforms.darkness.value = daylight ? 1 - smoothstep(sun.y, -0.13, 0.05) : 0;
        uniforms.fidelity.value = tier;
        eye.set(nadir.dot(frame.east) * radius, metres, nadir.dot(frame.south) * radius);
        if (previousSurface !== regions.current || scale !== previousScale) {
            previousSurface = regions.current;
            previousScale = scale;
            revision++;
        }
        const cull = !!camera?.projectionMatrix;
        if (cull) {
            root.updateWorldMatrix(true, false);
            projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(root.matrixWorld);
            frustum.setFromProjectionMatrix(projection);
        }
        candidates.length = postponed = triangles = visible = 0;
        for (const b of batches) {
            b.object.visible = false;
            b.distance = Math.hypot(b.center.x - eye.x, b.center.z - eye.z, metres) - b.baseRadius;
            if (b.distance > (tier ? 24000 : 10000) || (b.rural && (b.distance > 3000 || metres > 4200))) continue;
            if (cull) {
                testSphere.copy(b.object.geometry.boundingSphere);
                if (!b.lastKey) {
                    const d = b.directions;
                    if (b.centerKey !== revision) {
                        b.centerKey = revision;
                        b.initialY = regions.current.height(d[0], d[1], d[2]) * scale * radius;
                    }
                    testSphere.center.y = b.initialY;
                    testSphere.radius += 150;
                }
                if (!frustum.intersectsSphere(testSphere)) continue;
            }
            candidates.push(b);
        }
        candidates.sort((a, b) => a.distance - b.distance);
        const deadline = performance.now() + (tier > 1 ? 1.75 : 1.2);
        for (const batch of candidates) {
            if (
                batch.lastKey !== revision &&
                (performance.now() > deadline || !drape(batch, regions.current, revision, scale * radius, deadline))
            ) {
                postponed++;
                if (!batch.lastKey) continue;
            }
            batch.object.material.uniforms.phase.value =
                regions.previous && batch.lastKey === revision ? regions.fraction : 1;
            batch.object.visible = true;
            const distance = batch.distance;
            const lod = metres > 4200 ? 0 : distance > 3000 ? 1 : distance > (tier > 1 ? 1350 : 820) ? 2 : 3;
            const count = batch.counts[lod];
            batch.object.geometry.setDrawRange(0, count);
            triangles += count / 3;
            visible++;
        }
        if (postponed) draw?.();
    }
    return {
        root,
        batches,
        update,
        reset,
        dispose() {
            disposed = true;
            reset();
            root.removeFromParent();
        },
        diagnostics: () => ({
            id: active?.id,
            buildings,
            stalls,
            parts,
            triangles,
            batches: batches.length,
            pending: jobs.length + postponed,
            ready: !!active && !jobs.length && !postponed,
            visible,
            gpuBytes
        })
    };
}
