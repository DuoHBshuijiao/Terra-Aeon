import * as THREE from 'three';
import { sampleLittoral } from './globe-littoral.js';
import { setAtlasSkylight } from './globe-sky.js';

const { smoothstep, clamp } = THREE.MathUtils;
const tau = 2 * Math.PI;
const capacity = 3584;

// The broken shoulder, bevel and cap share vertices. Small stream cobbles
// interpolate their normals across the same rings, unlike fractured reefs.
function stoneGeometry(contact) {
    const g = new THREE.InstancedBufferGeometry();
    if (contact) {
        g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
        g.setIndex([0, 1, 2, 0, 2, 3]);
        return g;
    }
    const p = [0, -1.1, 0, 0.09, 0.98, -0.08],
        indices = [];
    // A low apron, fractured shoulder, bevel and inset cap share one
    // connected mesh. The horizontal offset produces an asymmetric crown
    // even on the rounded, low-gradient river stones.
    const sides = 11;
    for (let i = 0; i < sides; i++) {
        const a = (tau * i) / sides;
        const x = Math.cos(a),
            z = Math.sin(a);
        p.push(x, -0.15, z, 0.956 * x, 0.27, 0.956 * z);
        p.push(0.78 * x + 0.025, 0.62, 0.78 * z - 0.025, 0.46 * x + 0.07, 0.88, 0.46 * z - 0.07);
        const l = 2 + 4 * i,
            r = 2 + 4 * ((i + 1) % sides);
        indices.push(0, l, r);
        for (let k = 0; k < 3; k++) {
            const j = l + k,
                h = r + k;
            indices.push(j, j + 1, h, h, j + 1, h + 1);
        }
        indices.push(1, r + 3, l + 3);
    }
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    g.setIndex(indices);
    return g;
}

const vertexShader = `
    uniform float metre, rangeFactor, priorWeight, visibility;
    uniform vec3 up, east, north, sun;
    attribute vec4 basePrior, form, bank;
    varying vec4 surfaceInfo;
    varying vec3 localPoint;
    #ifndef CONTACT
        varying vec3 eyePoint, smoothNormal;
        varying float stoneRadius;
    #endif
    void main(){
        vec3 root = basePrior.xyz + up * basePrior.w * priorWeight;
        vec3 eye = (modelViewMatrix * vec4(root,1.)).xyz / metre;
        float radius = form.x;
        float extent = min(254.,5.+radius*126.) * rangeFactor;
        float distance2 = dot(eye,eye);
        if(eye.z>radius*2. || distance2>=extent*extent){
            gl_Position=vec4(2.,2.,2.,1.);
            return;
        }
        float fade = visibility * (1.-smoothstep(.41,1.,distance2/(extent*extent)));
        fade *= smoothstep(.38,1.26,sqrt(distance2)/radius);
        float phase = form.w * 17.;
        float angular = form.y;
        float ratio = .64+.19*cos(phase);
        float height = .46+.23*sin(phase*2.3)+.32*angular;
        bool brook = bank.w < 0.;
        if(brook) height = .63+.17*sin(phase*2.3);
        vec2 cs = vec2(cos(form.z),sin(form.z));
        mat2 turn = mat2(cs.x,cs.y,-cs.y,cs.x);
        mat3 basis = mat3(modelViewMatrix)*mat3(east,north,up);
        vec2 p;
        float h;
        #ifdef CONTACT
            localPoint = vec3(position.xy,0.);
            p = turn*(position.xy * vec2(1.,ratio))*2.05;
            vec3 localSun = sun*mat3(modelMatrix);
            vec2 light = vec2(dot(localSun,east),dot(localSun,north));
            if(!brook) p -= light * (.28*height);
            h = (brook ? .042 : .026) + dot(bank.xy,p);
        #else
            float chip = sin(dot(position,vec3(4.4,3.8,5.1))+phase);
            float split = cos(dot(position,vec3(-2.6,1.33,3.7))+phase*.6);
            p = position.xz * (1.+(.047+.145*angular)*chip);
            p.x += angular * position.y * .24 * sin(phase);
            p = turn*(p*vec2(1.,ratio));
            h = (position.y-.095 + angular*(.12*split+.23*position.x))*height;
            if(brook) h -= .10+.08*sin(phase);
            localPoint = vec3(p,h);
            h += dot(bank.xy,p)*.8;
            vec2 side = turn*(position.xz / vec2(1.,ratio));
            float top = position.y/height;
            smoothNormal = basis * vec3(side-bank.xy*top,top);
            stoneRadius = radius;
        #endif
        surfaceInfo = vec4(bank.zw,form.w,angular);
        eye += basis*vec3(p,h)*(radius*fade);
        #ifndef CONTACT
            eyePoint = eye;
        #endif
        gl_Position = projectionMatrix*vec4(eye*metre,1.);
    }`;

const fragmentShader = `
    uniform vec3 sun, skyFill, sunColor;
    uniform vec4 atlasLocalFlow;
    varying vec4 surfaceInfo;
    varying vec3 localPoint;
    #ifndef CONTACT
        varying vec3 eyePoint, smoothNormal;
        varying float stoneRadius;
        uniform sampler3D atlasCloudCover;
        uniform float atlasCloudReady;
        uniform mat4 modelMatrix;
        uniform vec3 east, north, up;
    #endif
    void main(){
        float wet = surfaceInfo.x, wash = surfaceInfo.y;
        float seed = surfaceInfo.z, angular = surfaceInfo.w;
        float pulse = atlasLocalFlow.w * 6.2831853 * 53. + seed*14.;
        #ifdef CONTACT
            float r = length(localPoint.xy);
            float ao = .72*(1.-smoothstep(.19,.85,r));
            // Moving foam catches only exposed rock in the marine swash.
            float angle = dot(localPoint.xy,vec2(13.,-9.));
            float curl = r-.53-.062*sin(angle+pulse)-.039*sin(angle*2.+seed*17.);
            float crest = 1.-smoothstep(.02,.13+fwidth(r),abs(curl));
            float foam = wash * crest * (.33+.22*sin(angle-pulse));
            // Negative wash encodes a stream. The local X axis points
            // downstream. The bow breaks into two short, ragged wakes.
            if(wash < 0.){
                float x = localPoint.x, y = localPoint.y;
                float ripple = sin(x*19.-pulse+y*8.)+.46*sin(y*37.+pulse);
                float wake = length(vec2(min(x,0.),abs(y)-.19*max(x,0.)));
                float line = abs(wake-.46-.041*ripple);
                float froth = 1.-smoothstep(.01,.13+fwidth(r),line);
                foam = -wash*froth*(.51+.21*ripple)*(1.-smoothstep(.32,.95,x));
                ao *= .58;
            }
            vec3 white = vec3(.65,.81,.77)*(skyFill+.64*sunColor);
            gl_FragColor = vec4(white*foam/max(.001,ao+foam),min(.86,ao+foam));
        #else
            vec3 n = normalize(cross(dFdx(eyePoint),dFdy(eyePoint)));
            n = normalize(mix(n,normalize(smoothNormal),.77-.58*angular));
            vec3 light = mat3(viewMatrix)*sun;
            vec3 view = normalize(-eyePoint);
            vec3 q = localPoint;
            // Sample a static slice of the existing periodic volume in
            // metres, before lighting. Neither the camera nor the sea
            // clock moves the cracks and mineral deposits on a stone.
            vec3 rock = q*stoneRadius;
            vec3 dx=dFdx(rock),dy=dFdy(rock);
            float footprint=max(length(dx),length(dy));
            float resolved=atlasCloudReady*(1.-smoothstep(.11,.54,footprint));
            float mottling=1., layers=0.,vein=0.;
            if(resolved>.001){
                vec3 origin=vec3(5.,17.,29.)*seed;
                vec3 block=textureGrad(atlasCloudCover,origin+rock*.14,dx*.14,dy*.14).rga-.5;
                vec3 grit=textureGrad(atlasCloudCover,origin.yzx+rock*.86+.048*block,dx*.86,dy*.86).gar-.5;
                float flake=0.;
                if(footprint<.08){
                    flake=(textureGrad(atlasCloudCover,origin.zxy+rock*3.4,dx*3.4,dy*3.4).a-.5)
                         *(1.-smoothstep(.012,.08,footprint));
                }
                float strike=dot(rock,vec3(.16,-.19,.82))+.17*block.x+.042*grit.x;
                vec3 bedding=origin+rock*.043+vec3(0.,strike*.8,0.);
                layers=textureGrad(atlasCloudCover,bedding,dx*.9,dy*.9).g-.5;
                float groove=abs(block.r+.27*block.g+.085*grit.x);
                float crack=1.-smoothstep(.004,.031+footprint*.12,groove);
                vein=(1.-smoothstep(.006,.032,abs(layers+.21*block.g)))*smoothstep(-.22,.16,block.b);
                mottling+=resolved*clamp(.47*block.y+.39*grit.y+.31*flake+.46*layers-.43*crack,-.60,.67);
                vec3 grain=mat3(viewMatrix)*mat3(modelMatrix)*mat3(east,north,up)*
                      (.29*block+.34*grit+.13*flake*vec3(1.,-.8,.35));
                n=normalize(n+resolved*(grain-n*dot(grain,n)));
            }
            float tide = .02+.36*wet+wash*.115*sin(pulse)+.085*layers*resolved;
            if(wash < 0.) tide = .17+.035*sin(pulse)+.085*layers*resolved;
            float film = wet*(1.-smoothstep(tide-.17,tide+.1,q.z));
            vec3 stone = mix(vec3(.114,.123,.137),vec3(.32,.267,.192),seed);
            stone=mix(stone,vec3(.52,.471,.40),.35*vein*resolved*angular);
            stone *= (.76+.29*cos(seed*26.)) * mottling * (.72+.28*smoothstep(-.03,.31,q.z));
            stone *= 1.-.55*film;
            float diffuse = max(0.,dot(n,light));
            float shine = pow(max(0.,dot(n,normalize(view+light))),48.);
            float edge = pow(1.-clamp(dot(n,view),0.,1.),4.);
            vec3 color = stone*(skyFill+.93*sunColor*diffuse);
            color += film*(.19*sunColor*shine*diffuse+skyFill*vec3(.038,.085,.11)*edge);
            gl_FragColor = vec4(color,1.);
        #endif
        #include <colorspace_fragment>
    }`;

// Sample the same texel centres as the terrain. Only the red channel of
// the optional high-resolution port survey is running water.
function sample(data, stride, width, x, y, lane) {
    const i = Math.floor(x),
        j = Math.floor(y);
    const k = stride * (i + j * width) + lane,
        l = k + stride * width;
    const u = x - i,
        v = y - j;
    return (
        ((data[k] * (1 - u) + data[k + stride] * u) * (1 - v) + (data[l] * (1 - u) + data[l + stride] * u) * v) / 255
    );
}

// If the coarse layer alone is wet everywhere, no transect can find a bank.
// riverSamples includes subcell links, so its count alone is insufficient.
function openChannel(s) {
    const n = s.spec.width * s.spec.rows;
    if (s.riverSamples < n || s.littoral) return false;
    const data = s.map.image.data;
    for (let i = 1; i < 4 * n; i += 4) if (data[i] < 159) return false;
    return true;
}

function bankSampler(s) {
    const { width, rows } = s.spec;
    const { dxMeters: dx, dyMeters: dy } = s.relief;
    const data = s.map.image.data,
        links = s.channels?.image;
    const stride = links && links.data.length / (links.width * links.height);
    const sx = links && links.width / width,
        sy = links && links.height / rows;
    const shore = {};
    function subcell(x, y, lane) {
        return sample(links.data, stride, links.width, (x + 0.5) * sx - 0.5, (y + 0.5) * sy - 0.5, lane);
    }
    function river(x, y) {
        const flow = sample(data, 4, width, x, y, 1);
        // The highest river test is 0.62. A fully wet coarse sample cannot
        // be made drier by the much larger subcell texture.
        return links && flow <= 0.62 ? Math.max(flow, subcell(x, y, 0)) : flow;
    }
    // Find a short bank-to-bank cross section in metres. A single dry
    // neighbour could also be the edge of a broad river. A failed probe
    // outside the regional grid is never evidence of a bank.
    const axes = [0, Math.PI / 4, Math.PI / 2, -Math.PI / 4].map((a) => [
        (1.5 * Math.cos(a)) / dx,
        (1.5 * Math.sin(a)) / dy,
        Math.PI / 2 - a
    ]);
    function bankSteps(x, y, u, v, limit) {
        for (let i = 1; i < limit; i++) {
            x += u;
            y += v;
            if (x < 1 || y < 1 || x >= width - 2 || y >= rows - 2) break;
            if (river(x, y) < 0.28) return sample(data, 4, width, x, y, 0) < 0.1 ? i : limit;
        }
        return limit;
    }
    function transect(x, y) {
        let span = 10;
        for (const [u, v, angle] of axes) {
            const a = bankSteps(x, y, u, v, span - 1);
            if (a >= span - 1) continue;
            const b = bankSteps(x, y, -u, -v, span - a);
            if (a + b >= span) continue;
            span = a + b;
            shore.direction = angle;
            shore.inside = Math.min(a, b);
        }
        return span > 2 && span < 10;
    }
    return function classify(x, y, reef) {
        if (x < 2 || y < 2 || x >= width - 3 || y >= rows - 3) return null;
        if (sample(data, 4, width, x, y, 3) < 0.99) return null;
        const running = s.riverSamples && river(x, y);
        shore.stream = false;
        shore.inside = 0;
        if (stride === 4 && Math.abs(subcell(x, y, 1) - subcell(x, y, 2) * sample(data, 4, width, x, y, 0)) > 0.16)
            return null;
        if (running < 0.18 && sampleLittoral(s, x, y, shore) && Math.abs(shore.distance) < 33) {
            const { rock, marine, distance: d, mud } = shore;
            const band = reef ? (marine ? 18 : 7) + 12 * rock : 6 + 5 * rock;
            if (d < -band || d > (reef ? 5 + 6 * rock : band)) return null;
            shore.chance =
                (reef ? 0.19 + 0.71 * rock : 0.37 + 0.52 * rock) * (1 - mud * 0.97) * (1 - 0.84 * shore.mangrove);
            shore.wet = 1 - smoothstep(d, 0.3, marine ? 6 : 2.8);
            shore.wash = marine * (1 - mud) * (1 - smoothstep(d, -1, 0.1));
            shore.angular = 0.26 + 0.44 * rock + 0.25 * marine;
            return shore;
        }
        if (reef || !s.riverSamples || sample(data, 4, width, x, y, 0) > 0.1) return null;
        // The blue proximity band by itself is insufficient. Require an
        // actual wet neighbour, including channels narrower than a grid cell.
        if (running < 0.035) {
            if (!running && sample(data, 4, width, x, y, 2) < 0.78) return null;
            const u = Math.min(1.8, 1.5 / dx),
                v = Math.min(1.8, 1.5 / dy);
            if (
                river(x - u, y) < 0.035 &&
                river(x + u, y) < 0.035 &&
                river(x, y - v) < 0.035 &&
                river(x, y + v) < 0.035
            )
                return null;
        }
        if (running > 0.62 && !transect(x, y)) return null;
        shore.stream = true;
        shore.angular = 0.03;
        shore.wash = 0;
        shore.wet = 0.53 + 0.47 * smoothstep(running, 0, 0.31);
        shore.chance = shore.inside > 1 ? 0.22 : 0.79;
        return shore;
    };
}

export function createShoreRocks({ celestial, terrain, camera, cleared }) {
    const radius = terrain.radiusKm * 1000;
    const { spin, terrainUniforms: time } = celestial;
    const up = new THREE.Vector3(),
        east = new THREE.Vector3(),
        north = new THREE.Vector3();
    const anchor = new THREE.Vector3(),
        point = new THREE.Vector3(),
        inverse = new THREE.Quaternion();
    const sun = new THREE.Vector3(),
        skyFill = new THREE.Vector3(),
        sunColor = new THREE.Vector3();
    const uniforms = {
        atlasLocalFlow: time.atlasLocalFlow || { value: new THREE.Vector4() },
        atlasCloudCover: time.atlasCloudCover || { value: null },
        atlasCloudReady: time.atlasCloudReady || { value: 0 },
        up: { value: up },
        east: { value: east },
        north: { value: north },
        sun: { value: sun },
        skyFill: { value: skyFill },
        sunColor: { value: sunColor },
        metre: { value: 1 / radius },
        visibility: { value: 1 },
        priorWeight: { value: 0 },
        rangeFactor: { value: 1 }
    };
    const buffer = new THREE.InstancedInterleavedBuffer(new Float32Array(capacity * 12), 12);
    buffer.setUsage(THREE.DynamicDrawUsage);
    let bytes = buffer.array.byteLength;
    function batch(contact) {
        const geometry = stoneGeometry(contact);
        bytes += geometry.index.array.byteLength + geometry.attributes.position.array.byteLength;
        for (const [i, name] of ['basePrior', 'form', 'bank'].entries())
            geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(buffer, 4, 4 * i));
        const material = new THREE.ShaderMaterial({
            uniforms,
            vertexShader,
            fragmentShader,
            defines: contact ? { CONTACT: 1 } : {},
            side: THREE.DoubleSide,
            depthWrite: !contact,
            transparent: contact,
            forceSinglePass: true
        });
        // Keep the water column in destination alpha under whitewater
        // and contact shade. The rock itself still occludes the interface.
        if (contact) {
            material.blending = THREE.CustomBlending;
            material.blendSrc = THREE.SrcAlphaFactor;
            material.blendDst = THREE.OneMinusSrcAlphaFactor;
            material.blendSrcAlpha = THREE.ZeroFactor;
            material.blendDstAlpha = THREE.OneFactor;
        }
        const mesh = new THREE.Mesh(geometry, material);
        mesh.name = contact ? 'shore-rocks-contact' : 'shore-rocks';
        mesh.frustumCulled = mesh.visible = false;
        spin.add(mesh);
        return mesh;
    }
    const rocks = batch(false),
        contact = batch(true);
    const counts = [0, 0, 0];
    let builds = 0,
        last = null,
        lastScale = 0,
        disposed = false,
        channelOnly = false;
    function build(s, previous, scale, nadir) {
        builds++;
        last = s;
        lastScale = scale;
        counts.fill(0);
        up.copy(nadir);
        east.set(up.z, 0, -up.x).normalize();
        north.crossVectors(up, east);
        anchor.copy(up).multiplyScalar(1 + scale * s.height(...up));
        const { x0, y0, stepX, step, width, rows } = s.spec;
        const { elevation: z, dxMeters: dx, dyMeters: dy } = s.relief;
        const classify = bankSampler(s);
        const lon = 0.5 + Math.atan2(-up.z, up.x) / tau;
        const colat = 0.5 - Math.asin(up.y) / Math.PI;
        let seed,
            count = 0;
        function random() {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            return seed / 4294967296;
        }
        // Geographic cells persist through changes in grid scale, recentering
        // and dateline wrap. Recheck the bank and road for each satellite.
        function scatter(level, spacing, reach) {
            const reef = level === 0;
            const lines = Math.round((Math.PI * radius) / spacing),
                cy = colat * lines;
            const span = Math.ceil(reach / spacing) + 1;
            for (let j = Math.floor(cy) - span; j <= Math.floor(cy) + span; j++) {
                // Reject entire rows outside classify()'s valid window,
                // particularly the 269 m reef pass on a metre-scale grid.
                if (
                    ((j + 1) * terrain.height) / lines < y0 + 2 * step ||
                    (j * terrain.height) / lines > y0 + (rows - 3) * step
                )
                    continue;
                const cols = Math.round(2 * lines * Math.sin((Math.PI * (j + 0.5)) / lines));
                const cx = lon * cols;
                const nearest = Math.max(0, j - cy, cy - j - 1);
                const extent = (reach / spacing) ** 2 - nearest ** 2;
                if (extent < 0) continue;
                const half = Math.sqrt(extent);
                for (let i = Math.floor(cx - half); i <= Math.floor(cx + half); i++) {
                    if (count >= capacity) return;
                    seed = Math.imul(((i % cols) + cols) % cols, 73856093) ^ Math.imul(j, 19349663) ^ terrain.seed;
                    seed = Math.imul(seed ^ (seed >>> 16), 0x7feb352d);
                    seed = Math.imul(seed ^ (seed >>> 15), 0x846ca68b);
                    const px = i + 0.06 + 0.88 * random(),
                        py = j + 0.06 + 0.88 * random();
                    if ((px - cx) ** 2 + (py - cy) ** 2 > (reach / spacing) ** 2) continue;
                    const gx = (px * terrain.width) / cols,
                        gy = (py * terrain.height) / lines;
                    const x = (gx - x0 - terrain.width * Math.round((gx - x0) / terrain.width)) / stepX;
                    const y = (gy - y0) / step;
                    const site = classify(x, y, reef);
                    if (!site) continue;
                    // Broad patches of gravel alternate with open reaches.
                    // Integer longitude frequencies meet at the date line.
                    let gravel = 0;
                    if (site.stream) {
                        const a = (tau * gx) / terrain.width,
                            b = (Math.PI * gy * radius) / terrain.height;
                        gravel = clamp(
                            0.54 +
                                0.34 * Math.sin(a * Math.round(radius * 0.46) + b * 0.38) +
                                0.27 * Math.cos(a * Math.round(radius * 0.28) - b * 0.73),
                            0,
                            1
                        );
                    }
                    const chance = site.stream ? site.chance * (0.46 + gravel) : site.chance;
                    if (random() > chance || (level === 2 && site.inside > 1)) continue;
                    let size = reef
                        ? 0.79 + 3.65 * random() ** 1.7
                        : level === 1
                          ? 0.11 + 0.31 * random() ** 2
                          : 0.035 + 0.076 * random();
                    if (site.stream) {
                        if (level === 1 && site.inside) size = 0.29 + (0.39 + 0.44 * gravel) * random() ** 1.5;
                        else size *= 1.14 + 0.54 * gravel;
                    }
                    const rotation = random() * tau,
                        pieces = 2 + Math.floor(random() * (reef ? 4 : 3)) + Math.floor(gravel * 5);
                    for (let k = 0; k < pieces && count < capacity; k++) {
                        const angle = rotation + 2.4 * k + random() * 0.72;
                        const offset = k ? size * (0.82 + k * 0.64) : 0;
                        const r = k ? (size * (0.26 + 0.56 * random())) / Math.sqrt(k) : size;
                        const u = x + (Math.cos(angle) * offset) / dx,
                            v = y + (Math.sin(angle) * offset) / dy;
                        const hue = random();
                        let turn = rotation + random() * 2.4;
                        // Reserve the same five metre movement margin as update().
                        // Distant chips must not exhaust the pool before the
                        // near bank is visited on the opposite side of the eye.
                        const eastM = (px - cx) * spacing + (u - x) * dx;
                        const southM = (py - cy) * spacing + (v - y) * dy;
                        if (eastM * eastM + southM * southM > (10.1 + r * 126) ** 2) continue;
                        const bank = k === 0 ? site : classify(u, v, reef);
                        if (!bank) continue;
                        if (bank.inside > 1 && r < 0.14) continue;
                        const ax = (x0 + u * stepX + terrain.width) % terrain.width,
                            ay = y0 + v * step;
                        if (cleared?.(ax, ay, 1.28 * r)) continue;
                        const a = Math.floor(u),
                            b = Math.floor(v),
                            q = a + b * width;
                        const gradX =
                            (((z[q + 1] - z[q]) * (1 - v + b) + (z[q + width + 1] - z[q + width]) * (v - b)) *
                                scale *
                                radius) /
                            dx;
                        const gradY =
                            (((z[q] - z[q + width]) * (1 - u + a) + (z[q + 1] - z[q + width + 1]) * (u - a)) *
                                scale *
                                radius) /
                            dy;
                        if (gradX * gradX + gradY * gradY > (reef ? 2.25 : 0.62)) continue;
                        if (bank.inside && r > 0.13) {
                            turn = bank.direction + 0.32 * Math.sin(turn);
                            const slope = gradX * Math.cos(turn) + gradY * Math.sin(turn);
                            if (slope > 0) turn += Math.PI;
                            bank.wash =
                                -smoothstep(r, 0.12, 0.41) * (0.56 + 0.44 * smoothstep(Math.abs(slope), 0, 0.08));
                        }
                        const lambda = tau * (ax / terrain.width - 0.5),
                            phi = Math.PI * (0.5 - ay / terrain.height);
                        point.set(Math.cos(phi) * Math.cos(lambda), Math.sin(phi), -Math.cos(phi) * Math.sin(lambda));
                        const h = s.height(point.x, point.y, point.z, ax, ay);
                        const prior = previous ? scale * (previous.height(point.x, point.y, point.z, ax, ay) - h) : 0;
                        point.multiplyScalar(1 + scale * h).sub(anchor);
                        const start = count++ * 12;
                        point.toArray(buffer.array, start);
                        const data = buffer.array;
                        data[start + 3] = prior;
                        data[start + 4] = r;
                        data[start + 5] = bank.angular;
                        data[start + 6] = turn;
                        data[start + 7] = hue;
                        data[start + 8] = gradX;
                        data[start + 9] = gradY;
                        data[start + 10] = bank.wet;
                        data[start + 11] = bank.wash;
                        counts[level]++;
                    }
                }
            }
        }
        if (s.littoral) scatter(0, 9, 269);
        if (dx < 6 && dy < 6) {
            scatter(1, 2.55, 65);
            scatter(2, 0.93, 25);
        }
        for (const mesh of [rocks, contact]) {
            mesh.position.copy(anchor);
            mesh.geometry.instanceCount = count;
        }
        if (count) {
            buffer.clearUpdateRanges();
            buffer.addUpdateRange(0, count * 12);
            buffer.needsUpdate = true;
        }
    }
    function reset() {
        last = null;
        rocks.visible = contact.visible = false;
    }
    function update(nadir, metres, regions, scale, enabled, sunVisibility = 1, quality = 1) {
        const s = regions.current,
            prior = regions.previous;
        if (
            disposed ||
            !enabled ||
            metres >= 240 ||
            !s?.relief ||
            !s.map ||
            (!s.littoral && (!s.riverSamples || s.relief.dxMeters >= 6 || s.relief.dyMeters >= 6)) ||
            time.atlasSeasonView?.value >= 2 ||
            Math.abs(nadir.y) > 0.9998 ||
            (prior && !prior.height)
        )
            return reset();
        if (last !== s) channelOnly = openChannel(s);
        if (channelOnly) {
            last = s;
            rocks.visible = contact.visible = false;
            return;
        }
        if (last !== s || lastScale !== scale || up.distanceToSquared(nadir) * radius * radius > 25)
            build(s, prior, scale, nadir);
        rocks.visible = rocks.geometry.instanceCount > 0;
        contact.visible = rocks.visible && quality > 0;
        if (!rocks.visible) return;
        uniforms.priorWeight.value = prior ? 1 - regions.fraction : 0;
        uniforms.visibility.value = 1 - smoothstep(metres, 164, 240);
        uniforms.rangeFactor.value = quality === 0 ? 0.58 : quality === 1 ? 0.88 : 1;
        spin.getWorldQuaternion(inverse).invert();
        if (time.atlasDayNight?.value > 0.5) {
            sun.copy(time.atlasStarPosition.value).normalize();
            const altitude = point.copy(sun).applyQuaternion(inverse).dot(up);
            const noon = smoothstep(altitude, 0, 0.28);
            sunColor
                .set(1, 0.43 + 0.545 * noon, 0.2 + 0.74 * noon)
                .multiplyScalar(smoothstep(altitude, -0.005, 0.014) * clamp(sunVisibility, 0, 1));
            setAtlasSkylight(skyFill, altitude);
        } else {
            sun.set(-0.65, 0.75, 0.1);
            if (camera) sun.applyQuaternion(camera.quaternion);
            const normal = point.copy(up).applyQuaternion(spin.quaternion);
            sun.addScaledVector(normal, Math.max(0, 0.62 - sun.dot(normal))).normalize();
            sunColor.setScalar(0.92);
            skyFill.setScalar(0.32);
        }
    }
    function diagnostics() {
        const visible = rocks.visible;
        return {
            visible,
            reefs: visible ? counts[0] : 0,
            cobbles: visible ? counts[1] : 0,
            pebbles: visible ? counts[2] : 0,
            builds,
            contactDraws: Number(contact.visible),
            cpuBytes: disposed ? 0 : bytes,
            gpuBytes: disposed ? 0 : bytes
        };
    }
    function dispose() {
        if (disposed) return;
        disposed = true;
        reset();
        for (const mesh of [rocks, contact]) {
            mesh.removeFromParent();
            mesh.geometry.dispose();
            mesh.material.dispose();
        }
    }
    return { update, reset, diagnostics, dispose };
}
