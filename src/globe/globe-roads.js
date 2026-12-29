import * as THREE from 'three';
import { seasonSurfaceGLSL } from './globe-seasons.js';
import { cityShadowGLSL } from './globe-city-shadow.js';
import { setAtlasSkylight, aerialGLSL } from './globe-sky.js';
import { townTrees, townTreeGLSL } from './globe-town-tree.js';
import { coastLand } from './globe-coast.js';

const tau = 2 * Math.PI;
const { clamp, smoothstep } = THREE.MathUtils;
const grades = ['trunk', 'regional', 'local'];
const widths = [10, 6.8, 4.3];
const delta = (x, width) => x - width * Math.round(x / width);
const sq = (x) => x * x;
const indices = new WeakMap();
const coreVertices = townTrees.map((tree) => Math.max(...tree.indices.slice(0, tree.core)) + 1);

// Index references only. The authoritative arrays belong to the editor,
// including their line numbers and bridge segment offsets. Latitude buckets
// avoid a scan of the entire world at each terrain window change.
function roadIndex(network) {
    const { roads, bridges, H } = network;
    const old = indices.get(network);
    if (old && old.roads === roads && old.bridges === bridges) return old;
    const count = 256;
    const bucket = (y) => clamp(Math.floor((y / H) * count), 0, count - 1);
    const rows = Array.from({ length: count }, () => []);
    const crossings = new Map();
    for (const b of bridges || []) {
        const line = roads?.[grades[b[3]]]?.[b[6]];
        if (!line || !(b[7] >= 2 && b[7] < line.length)) continue;
        if (!crossings.has(line)) crossings.set(line, new Map());
        const byEdge = crossings.get(line);
        if (!byEdge.has(b[7])) byEdge.set(b[7], []);
        byEdge.get(b[7]).push(b);
    }
    for (let kind = 0; kind < grades.length; kind++) {
        const lines = roads?.[grades[kind]] || [];
        for (let j = 0; j < lines.length; j++) {
            const a = lines[j];
            if (!a) continue;
            for (let i = 2; i + 1 < a.length; i += 2) {
                const low = bucket(Math.min(a[i - 1], a[i + 1]));
                const high = bucket(Math.max(a[i - 1], a[i + 1]));
                for (let k = low; k <= high; k++) rows[k].push(kind, j, i);
            }
        }
    }
    const data = { roads, bridges, crossings, bucket, rows: rows.map((r) => Uint32Array.from(r)) };
    indices.set(network, data);
    return data;
}

function frameAt(network, point, radius) {
    const { W, H } = network;
    return {
        originX: point.x,
        originY: point.y,
        metresX: ((tau * radius) / W) * Math.max(0.05, Math.sin((Math.PI * point.y) / H)),
        metresY: (Math.PI * radius) / H
    };
}
function gridPoint(nadir, network) {
    return {
        x: network.W * (0.5 + Math.atan2(-nadir.z, nadir.x) / tau),
        y: network.H * (0.5 - Math.asin(clamp(nadir.y, -1, 1)) / Math.PI)
    };
}
// Parametric square clip. Never clamp endpoints independently: that moves
// intersections with the city chart boundary, particularly across ±180°.
function clip(x, y, dx, dy, r) {
    if ((!dx && Math.abs(x) > r) || (!dy && Math.abs(y) > r)) return null;
    const x0 = dx ? (-r - x) / dx : 0,
        x1 = dx ? (r - x) / dx : 1;
    const y0 = dy ? (-r - y) / dy : 0,
        y1 = dy ? (r - y) / dy : 1;
    const lo = Math.max(0, Math.min(x0, x1), Math.min(y0, y1));
    const hi = Math.min(1, Math.max(x0, x1), Math.max(y0, y1));
    return hi > lo ? [lo, hi] : null;
}
function edge(x, y, u, v, w0, w1, kind, bridge, town) {
    const dx = u - x,
        dy = v - y;
    return { x, y, dx, dy, length: Math.hypot(dx, dy), w0, w1, kind, bridge, town };
}
// The atlas width already includes the footways of wide avenues. Keep the
// extra dirt shoulder on narrow tracks and the original parapet clearance.
function outerRadius(road, width) {
    const margin = Math.min(1.32, 0.125 * width);
    return 0.5 * width + (road.town && !road.bridge ? Math.min(margin, Math.max(0, 5 - width / 2)) : margin);
}
// The source charts store different class widths. Keep each original width
// away from the survey edge and taper the *outer* shoulder in metres, so a
// two-kilometre atlas edge does not become a two-kilometre transition.
export function roadRadius(s, t) {
    const radius = outerRadius(s, s.w0 + t * (s.w1 - s.w0));
    if (s.entry0 !== undefined)
        return s.entry0 + (radius - s.entry0) * smoothstep(t * s.length, 0, Math.min(88, s.length));
    if (s.entry1 !== undefined)
        return s.entry1 + (radius - s.entry1) * smoothstep((1 - t) * s.length, 0, Math.min(88, s.length));
    return radius;
}
// Use the same two-metre gate tolerance as MapDetail.connectedRoads.
// Only the temporary atlas endpoints are adjusted. Never move a bridge,
// create a link to a farm lane or draw a connector across unknown water.
function stitchApproaches(segments, count, half) {
    const gates = [];
    const exit = (x, y) => Math.abs(Math.max(Math.abs(x), Math.abs(y)) - half) < 0.06;
    for (let i = 0; i < count; ++i) {
        const s = segments[i];
        if (s.kind !== 0 || s.bridge) continue;
        if (exit(s.x, s.y)) gates.push([s.x, s.y, outerRadius(s, s.w0)]);
        const x = s.x + s.dx,
            y = s.y + s.dy;
        if (exit(x, y)) gates.push([x, y, outerRadius(s, s.w1)]);
    }
    for (let i = count; i < segments.length; ++i) {
        const s = segments[i];
        if (s.bridge) continue;
        const u = s.x + s.dx,
            v = s.y + s.dy;
        const start = exit(s.x, s.y);
        if (!start && !exit(u, v)) continue;
        const x = start ? s.x : u,
            y = start ? s.y : v;
        let best,
            limit = Math.min(4, sq(s.length * 0.5));
        for (const gate of gates) {
            const d = sq(gate[0] - x) + sq(gate[1] - y);
            if (d < limit) {
                best = gate;
                limit = d;
            }
        }
        if (!best) continue;
        if (start) {
            s.x = best[0];
            s.y = best[1];
            s.entry0 = best[2];
        } else s.entry1 = best[2];
        s.dx = (start ? u : best[0]) - s.x;
        s.dy = (start ? v : best[1]) - s.y;
        s.length = Math.hypot(s.dx, s.dy);
    }
}
function nearest(s, x, y) {
    return clamp(((x - s.x) * s.dx + (y - s.y) * s.dy) / (s.length * s.length), 0, 1);
}
function distance2(s, x, y) {
    const t = nearest(s, x, y);
    return sq(x - s.x - t * s.dx) + sq(y - s.y - t * s.dy);
}

// Local X is east, Y is south in the exact input.frame used by the town.
// The same edges drive flyover planning, roadside clearance and rendering.
export function roadWindow(network, frame, range, city = null) {
    const { W } = network;
    const { originX, originY, metresX: mx, metresY: my, half } = frame;
    const { rows, bucket, crossings, roads } = roadIndex(network);
    const segments = [];
    const streets = city?.skeleton?.roads;
    const town = streets?.length && half > 0;
    if (town)
        for (const street of streets) {
            const a = street.pts;
            if (!a || a.length < 4) continue;
            const kind = clamp(street.cls | 0, 0, 2);
            const width = street.w || widths[kind];
            const [w0, w1] = street.widths || [width, width];
            for (let k = 2; k + 1 < a.length; k += 2) {
                const t = (k - 2) / (a.length - 2),
                    u = k / (a.length - 2);
                const s = edge(
                    a[k - 2],
                    a[k - 1],
                    a[k],
                    a[k + 1],
                    w0 + t * (w1 - w0),
                    w0 + u * (w1 - w0),
                    kind,
                    !!street.bridge,
                    true
                );
                s.market = !!street.marketStreet;
                if (s.length > 0.04) segments.push(s);
            }
        }
    const townCount = segments.length;
    const south = bucket(originY + range / my);
    const north = bucket(originY - range / my);
    for (let row = north; row <= south; row++) {
        const entries = rows[row];
        for (let j = 0; j < entries.length; j += 3) {
            const kind = entries[j],
                a = roads[grades[kind]][entries[j + 1]],
                i = entries[j + 2];
            if (row > north && row > bucket(Math.min(a[i - 1], a[i + 1]))) continue;
            const dx = mx * delta(a[i] - a[i - 2], W),
                dy = my * (a[i + 1] - a[i - 1]);
            const x = mx * delta(a[i - 2] + (0.5 * dx) / mx - originX, W) - 0.5 * dx;
            const y = my * (a[i - 1] - originY);
            const bounds = clip(x, y, dx, dy, range);
            if (!bounds) continue;
            const width = widths[kind],
                length = Math.hypot(dx, dy);
            if (!(length > 0.04)) continue;
            // A single atlas edge may cross several branches of a river.
            // Order spans in the direction of travel, without reordering the
            // map records. Suppress duplicate pavement on overlapping spans.
            const spans = crossings.get(a)?.get(i)?.map((crossing) => {
                const cx = delta(crossing[0] - originX, W) * mx,
                    cy = (crossing[1] - originY) * my;
                const center = ((cx - x) * dx + (cy - y) * dy) / (length * length);
                // The river discharge class gives a span proxy where only
                // the world crossing point (not bank geometry) is recorded.
                const extent = (12 + 6 * sq(clamp(crossing[4], 1, 4))) / length;
                return [center - extent, center + extent];
            });
            if (spans?.length > 1) spans.sort((a, b) => a[0] - b[0]);
            function emit(start, end, bridge) {
                if ((end - start) * length < 0.04) return;
                const s = edge(
                    x + dx * start,
                    y + dy * start,
                    x + dx * end,
                    y + dy * end,
                    width,
                    width,
                    kind,
                    bridge,
                    false
                );
                // Keep chainage relative to the atlas, not the camera clip.
                // Take the cosine at the segment's own latitude so that a
                // sliding, camera-centred frame does not move roadside posts.
                const lat = ((a[i - 1] + a[i + 1]) * 0.5) / network.H;
                const lengthM = Math.hypot(
                    my * delta(a[i] - a[i - 2], W) * ((2 * network.H) / W) * Math.max(0.05, Math.sin(Math.PI * lat)),
                    dy
                );
                s.station = lengthM * start;
                s.chainage = lengthM * (end - start);
                segments.push(s);
            }
            function piece(start, end) {
                if (spans) {
                    for (let k = 0; k < spans.length; k++) {
                        let [lo, hi] = spans[k];
                        if (lo >= end) break;
                        while (k + 1 < spans.length && spans[k + 1][0] <= hi) hi = Math.max(hi, spans[++k][1]);
                        if (hi <= start) continue;
                        emit(start, lo, false);
                        emit(Math.max(start, lo), Math.min(hi, end), true);
                        start = hi;
                    }
                }
                emit(start, end, false);
            }
            const cut = town && clip(x, y, dx, dy, half);
            if (cut) {
                piece(bounds[0], Math.min(bounds[1], cut[0]));
                piece(Math.max(bounds[0], cut[1]), bounds[1]);
            } else piece(...bounds);
        }
    }
    if (town) stitchApproaches(segments, townCount, half);
    return segments;
}

// Follow the connected street graph from the actual town centre, then
// continue on the incident world road. A free-standing map marker can be
// projected to the nearest segment when its town has not loaded yet.
export function nearestRoadApproach(network, city, radius, distance = 4000) {
    if (!city || !network?.W || !network.H || !(distance > 0)) return [];
    const frame = city.frame || frameAt(network, city, radius);
    const [cx, cy] = city.skeleton?.center || [0, 0];
    const segments = roadWindow(network, frame, distance + Math.max(Math.abs(cx), Math.abs(cy)) + 250, city);
    if (!segments.length) return [];
    const nodes = new Map();
    const exit = (x, y) => frame.half > 0 && Math.abs(Math.max(Math.abs(x), Math.abs(y)) - frame.half) < 0.06;
    function node(x, y) {
        const k = Math.round(x * 10) + '/' + Math.round(y * 10);
        let n = nodes.get(k);
        if (!n) {
            n = { x, y, edges: [], cost: Infinity, dist: 0, span: Math.hypot(x - cx, y - cy) };
            nodes.set(k, n);
        }
        return n;
    }
    function connect(a, b, s) {
        if (a === b) return;
        a.edges.push([b, s]);
        b.edges.push([a, s]);
    }
    let best,
        minimum = Infinity;
    for (const s of segments) {
        const d = distance2(s, cx, cy);
        if (d < minimum) {
            best = s;
            minimum = d;
        }
    }
    if (!best) return [];
    const t = nearest(best, cx, cy);
    const start = node(best.x + t * best.dx, best.y + t * best.dy);
    const gates = [];
    for (const s of segments)
        if (s.town && s.kind === 0) {
            if (exit(s.x, s.y)) gates.push(node(s.x, s.y));
            if (exit(s.x + s.dx, s.y + s.dy)) gates.push(node(s.x + s.dx, s.y + s.dy));
        }
    const endpoint = (x, y) =>
        exit(x, y) ? gates.find((n) => sq(n.x - x) + sq(n.y - y) < 4) || node(x, y) : node(x, y);
    for (const s of segments) {
        const a = endpoint(s.x, s.y),
            b = endpoint(s.x + s.dx, s.y + s.dy);
        if (s === best) {
            connect(start, a, s);
            connect(start, b, s);
        } else connect(a, b, s);
    }
    // Positive grade-weighted distances keep routes on major streets.
    const queue = [start];
    start.cost = 0;
    let goal = start,
        top = 0;
    while (queue.length) {
        let next = 0;
        for (let i = 1; i < queue.length; i++) if (queue[i].cost < queue[next].cost) next = i;
        const a = queue[next];
        queue[next] = queue.at(-1);
        queue.pop();
        if (a.dist > 0) {
            const reach = Math.min(1, a.dist / distance);
            const score = reach * (0.58 + (0.6 * a.span) / a.dist + (0.28 * a.dist) / a.cost + (a.crossing ? 0.42 : 0));
            if (score > top) {
                top = score;
                goal = a;
            }
        }
        if (a.dist >= distance) continue;
        for (const [b, s] of a.edges) {
            const metres = Math.hypot(b.x - a.x, b.y - a.y);
            const cost = a.cost + metres * (1 + s.kind * 0.33);
            if (b.cost <= cost) continue;
            if (!Number.isFinite(b.cost)) queue.push(b);
            b.cost = cost;
            b.dist = a.dist + metres;
            b.via = a;
            b.crossing = a.crossing || s.bridge;
            b.bridge = s.bridge;
        }
    }
    const route = [];
    function point(x, y, bridge) {
        const lon = ((frame.originX + x / frame.metresX) / network.W) * 360 - 180;
        return {
            lon: delta(lon, 360),
            lat: 90 - ((frame.originY + y / frame.metresY) / network.H) * 180,
            bridge: !!bridge
        };
    }
    for (let b = goal; b.via; b = b.via) {
        const a = b.via,
            t = Math.min(1, (distance - a.dist) / (b.dist - a.dist));
        route.push(point(a.x + t * (b.x - a.x), a.y + t * (b.y - a.y), b.bridge));
    }
    if (route.length) route.push(point(start.x, start.y, false));
    return route.reverse();
}

const vertexShader = `
    uniform vec3 up, east, south, pavementOrigin;
    uniform vec3 atlasSeason;
    uniform float atlasClimateReady;
    ${seasonSurfaceGLSL}
    varying vec2 roadWeather;
    uniform vec2 centre;
    varying vec2 roadLocal;
    uniform float priorWeight, radius;
    attribute vec4 pavement;
    attribute vec2 verge;
    varying vec2 vergeWeight;
    varying vec3 lineUv, eye;
    void main(){
        vec3 p=position + up*(pavement.w*priorWeight);
        vec4 pos=modelViewMatrix*vec4(p,1.);
        gl_Position=projectionMatrix*pos;
        eye=pos.xyz*radius;
        lineUv=pavement.xyz;
        vergeWeight=verge;
        roadLocal=centre+radius*vec2(dot(east,p),dot(south,p));
        roadWeather=vec2(0.);
        if (atlasClimateReady>.5 && atlasSeasonView<2. && pavement.z>=0. && pavement.z<5.5) {
            vec3 n=normalize(pavementOrigin+p);
            vec2 uv=vec2(.5+atan(-n.z,n.x)/6.28318530718,.5+asin(clamp(n.y,-1.,1.))/3.14159265359);
            vec4 state=atlasSeasonalSurface(uv);
            roadWeather=state.ra;
        }
    }
`;
const fragmentShader = `
    ${aerialGLSL}
    ${cityShadowGLSL}
    ${townTreeGLSL}
    uniform vec3 direct,skyFill,sunEye,star;
    varying vec2 roadWeather;
    uniform float radius,dayNight,invSpan;
    uniform sampler2D skyline;
    uniform vec3 sunLocal;
    varying vec2 roadLocal;
    varying vec3 lineUv,eye;
    varying vec2 vergeWeight;
    float hash(vec2 p) {
        vec3 q=fract(p.xyx*vec3(.1031,.11369,.13787));
        q+=dot(q,q.yzx+19.19);
        return fract((q.x+q.y)*q.z);
    }
    // Tangent-frame variation stays continuous through bends and crossings.
    float roadNoise(vec2 p) {
        vec2 i=floor(p),f=fract(p);
        f=f*f*(3.-2.*f);
        return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+1.),f.x),f.y);
    }
    void main(){
        float kind=lineUv.z;
        vec3 base;
        float v=lineUv.y;
        float u=abs(lineUv.x);
        float transverse=fwidth(lineUv.x);
        float px=fwidth(v);
        // Filter along both projected axes. At a grazing angle v alone can
        // remain sharp while dozens of stones fit across one screen pixel.
        vec2 metres=fwidth(roadLocal);
        float grain=(hash(floor(vec2(lineUv.x*35.,v*9.)))-.5)
                    *(1.-smoothstep(.35,1.25,max(transverse*35.,px*9.)));
        float dist=length(eye);
        float closeUp=1.-smoothstep(260.,720.,dist);
        float erosion=roadNoise(roadLocal*.33);
        float broad=roadNoise(roadLocal*.046);
        float border=smoothstep(.23,.73,vergeWeight.x);
        float spill=0.;
        if(kind<0.) {
            base=kind< -1.5 ? vec3(.19,.103,.043) : vec3(.53,.372,.184);
            if(kind< -2.5) base=vec3(.82,.574,.273);
            if(kind< -3.5) base=vec3(.28,.093,.029);
            if(kind< -4.5 && kind> -6.5) {
                float leaf=leafDapple(vec3(roadLocal,v),dist);
                base=mix(vec3(.061,.127,.035),vec3(.239,.279,.061),clamp(-kind-5.,0.,1.));
                base*=leaf*(.56+.64*lineUv.x);
            }
            if(kind< -6.5)base=vec3(.079,.048,.03);
            if(kind< -7.5){base=vec3(.93,.613,.23);spill=1.-smoothstep(.01,.32,sunLocal.y);}
            if(kind< -8.5){base=vec3(.455,.139,.043);spill=0.;}
            if(kind< -9.5)base=vec3(.67,.55,.37);
            if(kind< -10.5)base=vec3(.29,.135,.046);
            if(kind< -11.5)base=vec3(.47,.218,.097);
            if(kind< -12.5)base=vec3(.115,.248,.049);
            if(kind< -13.5){
                vec3 cloth=kind< -14.5 ? vec3(.054,.24,.247) : vec3(.68,.144,.048);
                base=mix(cloth,vec3(.92,.773,.484),mix(.35,step(.6,fract(lineUv.x*2.5)),closeUp));
            }
            base*=1.+.16*grain*closeUp;
        } else {
            bool street=kind>2.5;
            float grade=street ? kind-3. : kind;
            float shoulder=smoothstep(.73-.3*transverse,.85+.3*transverse,u)*border;
            float wear=1.-smoothstep(.04,.19+transverse,abs(u-.48));
            float dirt=clamp(grade*.5,0.,1.);
            base=mix(vec3(.74,.442,.18),vec3(.43,.211,.091),dirt);
            if(street) {
                // Continue the same stone lattice through a junction, even
                // when the two ribbons swap depth order during a turn.
                base=mix(vec3(.405,.311,.221),vec3(.38,.231,.126),dirt*border);
                vec2 block=roadLocal*vec2(1.53,2.24);
                block.x+=mod(floor(block.y),2.)*.5;
                vec2 seam=abs(fract(block)-.5);
                float joint=smoothstep(.42,.5,max(seam.x,seam.y));
                float slab=hash(floor(block))-.5;
                float resolve=1.-smoothstep(.19,.87,max(metres.x*1.53,metres.y*2.24));
                // Keep the mean mortar coverage as individual joints vanish.
                base*=mix(.934,1.+.47*slab-.43*joint,resolve);
                base=mix(base,vec3(.36,.261,.162),.38*smoothstep(.63,.91,erosion));
            }
            if(kind>5.5){
                float joint=1.-smoothstep(.018,.038+px,abs(fract(v*2.)-.5));
                base=(kind>6.5 ? vec3(.58,.294,.114):vec3(.82,.601,.332))
                    *(1.-.42*joint*(1.-smoothstep(.04,.35,px)));
            }
            float edgeU=street && grade<.5 ? .59 : .755;
            float kerb=1.-smoothstep(.023,.051+transverse,abs(u-edgeU-.024));
            float gutter=1.-smoothstep(.025,.061+transverse,abs(u-edgeU+.048));
            float rut=1.-smoothstep(.035,.088+transverse,abs(u-.42));
            float blocks=.8+.4*hash(floor(vec2(sign(lineUv.x),v*.81)));
            float resolve=1.-smoothstep(.06,.37,transverse);
            base*=.80+.27*broad+.12*erosion;
            base*=1.-border*(.12*wear+.105*rut*resolve)+.18*grain;
            if(street && kind<5.5) {
                shoulder=smoothstep(edgeU-.44*transverse,edgeU+.035+.44*transverse,u)*border;
                vec2 slab=roadLocal*vec2(.76,1.16);
                vec2 seam=abs(fract(slab)-.5);
                float bricks=1.-.3*smoothstep(.456,.5,max(seam.x,seam.y));
                vec3 path=mix(vec3(.68,.54,.391),vec3(.502,.345,.196),dirt);
                float paving=1.-smoothstep(.17,.78,max(metres.x*.76,metres.y*1.16));
                path*=mix(.974,bricks*(.85+.3*hash(floor(slab))),paving)*(.85+.2*broad);
                base=mix(base,path,shoulder);
            } else base=mix(base,vec3(.29,.161,.079)*mix(1.,blocks,resolve),shoulder*.94);
            base*=1.+resolve*border*(.53*kerb*blocks-.62*gutter);
            // Farmland and atlas trails share the same packed earth.
            // Break up the outside shoulder and leave grass between the
            // wheel tracks. Filter fine gravel away before it can shimmer.
            if(kind<5.5 && vergeWeight.y>0.){
                // Filter out sub-pixel gravel. Break the hard ruled silhouette
                // only along the unpaved verge, leaving crossings and bridges intact.
                vec2 grit=roadLocal*mat2(4.32,2.73,-2.73,4.32);
                float detail=1.-smoothstep(.045,.23,max(metres.x,metres.y));
                float gravel=(roadNoise(grit)-.5)*detail;
                float edge=u+.14*(erosion-.5)+.09*(broad-.5)+.085*gravel;
                if(vergeWeight.y>.95 && border>.93 && u>.76 && edge>.94+.065*(1.-closeUp)) discard;
                float trail=1.-smoothstep(.07,.25+transverse,abs(edge-.395));
                float tuft=max(1.-smoothstep(.015,.23,edge),smoothstep(.70,.96,edge));
                vec3 loam=mix(vec3(.34,.212,.112),vec3(.56,.405,.235),broad);
                vec3 grass=mix(vec3(.102,.112,.036),vec3(.302,.289,.098),erosion);
                float grassCover=tuft*border*smoothstep(.22,.73,.5*erosion+.5*broad);
                vec3 path=mix(loam,grass,grassCover);
                path*=.86+.22*erosion+resolve*border*trail*.19;
                path+=.065*gravel+.034*detail*(hash(floor(grit*3.7))-.5);
                base=mix(base,path,vergeWeight.y);
            }
            if(kind>5.5){
                float wearEdge=smoothstep(.68,.98,u);
                base*=1.-.5*wearEdge;
                if(kind>6.5)base*=1.+.28*(1.-smoothstep(.02,.09,px))*(roadNoise(vec2(lineUv.x*3.,v*21.))-.5);
            }
        }
        // Pack tracks after snowfall, retain snow on undisturbed verges.
        // Seasonal moisture darkens wheel ruts but creates no new water mask.
        float damp=0.;
        if(kind>=0. && kind<5.5){
            float tracks=1.-smoothstep(.04,.21+transverse,abs(u-.42));
            float shoulder=smoothstep(.61,.96,u);
            float snow=smoothstep(.06,.93,roadWeather.x+(.12*erosion-.06));
            float burial=snow*clamp(.57+.37*shoulder-.45*tracks+.10*(broad-.5),.04,1.);
            damp=smoothstep(.02,.88,roadWeather.y)*(.56+.44*tracks)*(1.-snow);
            base*=1.-.28*damp;
            base=mix(base,vec3(.72,.81,.89)*(.85+.20*erosion),burial);
        }
        vec3 normal=normalize(cross(dFdx(eye),dFdy(eye)));
        float beam=1.;
        if(invSpan>0. && kind>=0. && kind<5.5 && sunLocal.y>.025 && length(eye)<2100.){
            vec2 uv=.5+roadLocal*invSpan;
            for(int i=0;i<5;i++){
                float t=2.7*exp2(.86*float(i));
                vec2 q=uv+sunLocal.xz*invSpan*t;
                float h=textureLod(skyline,clamp(q,0.,1.),0.).r*127.5;
                beam=min(beam,1.-.82*smoothstep(.3,2.4,h-t*sunLocal.y));
            }
        }
        beam=min(beam,.12+.88*atlasCityShadow(eye));
        float diffuse=kind< -4.5 && kind> -6.5 ? leafBeam(normal,sunEye) : max(0.,dot(normal,sunEye));
        vec3 lit=base*(skyFill*vec3(1.09,1.,.96)*(.74+.26*beam)+direct*diffuse*beam);
        if(damp>.001) {
            float shine=max(0.,dot(reflect(-sunEye,normal),normalize(-eye)));
            lit+=direct*diffuse*beam*(damp*.19*pow(shine,24.));
        }
        lit+=spill*vec3(1.16,.527,.136);
        if(atlasSkyParams.x>0.)lit=atlasVista(lit,normalize(eye*mat3(viewMatrix)),length(eye)/radius,star,dayNight,1.);
        gl_FragColor=vec4(lit,1.);
        #include <colorspace_fragment>
    }
`;

// Keep coordinates local before Float32 conversion. Vertex W carries the
// old surface's radial delta, just like the vegetation's region cross-fade.
const maxVertices = 49152,
    maxIndices = maxVertices * 5;
function pavementMesh(spin, uniforms) {
    const g = new THREE.BufferGeometry();
    const positions = new THREE.BufferAttribute(new Float32Array(maxVertices * 3), 3);
    const lanes = new THREE.BufferAttribute(new Float32Array(maxVertices * 4), 4);
    const elements = new THREE.BufferAttribute(new Uint16Array(maxIndices), 1);
    const kerbs = new THREE.BufferAttribute(new Uint8Array(maxVertices * 2), 2, true);
    const attrs = [positions, lanes, kerbs, elements];
    for (const a of attrs) a.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', positions);
    g.setAttribute('pavement', lanes);
    g.setAttribute('verge', kerbs);
    g.setIndex(elements);
    const material = new THREE.ShaderMaterial({
        uniforms,
        vertexShader,
        fragmentShader,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetUnits: -2,
        polygonOffsetFactor: -2
    });
    const mesh = new THREE.Mesh(g, material);
    mesh.name = 'atlas-roads';
    mesh.frustumCulled = false;
    mesh.visible = false;
    spin.add(mesh);
    let vertices = 0,
        indices = 0;
    function vertex(x, y, z, u, v, kind, d, border, rural) {
        kerbs.array[vertices * 2] = border;
        kerbs.array[vertices * 2 + 1] = rural;
        positions.setXYZ(vertices, x, y, z);
        lanes.setXYZW(vertices, u, v, kind, d);
        return vertices++;
    }
    function quad(a, b, c, d) {
        const e = elements.array;
        e[indices++] = a;
        e[indices++] = b;
        e[indices++] = c;
        e[indices++] = b;
        e[indices++] = d;
        e[indices++] = c;
    }
    function upload() {
        g.setDrawRange(0, indices);
        mesh.visible = indices > 0;
        if (!mesh.visible) return;
        for (const a of attrs) {
            a.clearUpdateRanges();
            a.addUpdateRange(0, a === elements ? indices : vertices * a.itemSize);
            a.needsUpdate = true;
        }
    }
    return {
        mesh,
        vertex,
        quad,
        indexTree(first, src, count) {
            for (let i = 0; i < count; i++) elements.array[indices++] = first + src[i];
        },
        upload,
        bytes: attrs.reduce((n, a) => n + a.array.byteLength, 0),
        available: (v, i) => vertices + v <= maxVertices && indices + i <= maxIndices,
        clear() {
            indices = vertices = 0;
        },
        dispose() {
            mesh.removeFromParent();
            g.dispose();
            material.dispose();
        }
    };
}

// Parcel trees are tested against the nearest road in the same 24 m bin.
// Long diagonal corridors are traversed in small sections, rather than
// allocating the entire rectangle between their endpoints.
function rightOfWay(segments) {
    const cells = new Map();
    const pitch = 24;
    for (const s of segments) {
        const count = Math.max(1, Math.ceil(s.length / pitch));
        const pad = Math.max(outerRadius(s, s.w0), outerRadius(s, s.w1), s.entry0 || 0, s.entry1 || 0) + 7;
        for (let j = 0; j < count; j++) {
            const x = s.x + (s.dx * j) / count,
                y = s.y + (s.dy * j) / count;
            const u = s.x + (s.dx * (j + 1)) / count,
                v = s.y + (s.dy * (j + 1)) / count;
            const hi = Math.floor((Math.max(x, u) + pad) / pitch),
                end = Math.floor((Math.max(y, v) + pad) / pitch);
            for (let i = Math.floor((Math.min(x, u) - pad) / pitch); i <= hi; i++) {
                for (let k = Math.floor((Math.min(y, v) - pad) / pitch); k <= end; k++) {
                    const key = k * 65536 + i;
                    const list = cells.get(key);
                    if (!list) cells.set(key, [s]);
                    else if (list.at(-1) !== s) list.push(s);
                }
            }
        }
    }
    function test(x, y, extra = 0) {
        const list = cells.get(Math.floor(y / pitch) * 65536 + Math.floor(x / pitch));
        if (list)
            for (const s of list) {
                const t = nearest(s, x, y);
                const keep = Math.max((s.w0 + (s.w1 - s.w0) * t) * 0.5 + 2.6, roadRadius(s, t) + Math.min(7, extra));
                if (sq(x - s.x - s.dx * t) + sq(y - s.y - s.dy * t) < sq(keep)) return true;
            }
        return false;
    }
    test.busy = (x, y, own) => {
        // Also inspect adjacent bins. Their geometry may include a pier or
        // turning road just beyond the regular foliage clearance radius.
        const col = Math.floor(x / pitch),
            row = Math.floor(y / pitch);
        for (let i = col - 1; i <= col + 1; ++i)
            for (let j = row - 1; j <= row + 1; ++j) {
                const list = cells.get(j * 65536 + i);
                if (!list) continue;
                for (const s of list)
                    if (s !== own && distance2(s, x, y) < sq(roadRadius(s, nearest(s, x, y)) + (s.bridge ? 13 : 7)))
                        return true;
            }
        return false;
    };
    // Fade the shoulder only on the side where a street actually meets
    // another street. The continuous edge of a mitered bend stays intact.
    test.verge = (x, y, road) => {
        const list = cells.get(Math.floor(y / pitch) * 65536 + Math.floor(x / pitch));
        if (!list) return 255;
        let clearance = 1;
        for (const s of list) {
            if (s === road || s === road.prevBend || s === road.nextBend || s.bridge) continue;
            // Use the actual square end caps. A rounded distance test
            // would also fade the opposite kerb of a T-junction.
            const along = ((x - s.x) * s.dx + (y - s.y) * s.dy) / s.length;
            const cap = s.town ? 0.12 : 0.32;
            if (along < -cap * s.w0 || along > s.length + cap * s.w1) continue;
            const t = clamp(along / s.length, 0, 1);
            const dd = sq(x - s.x - s.dx * t) + sq(y - s.y - s.dy * t);
            const width = roadRadius(s, t);
            if (dd < width * width) return 0;
            if (dd < sq(width + 1)) clearance = Math.min(clearance, Math.sqrt(dd) - width);
        }
        return Math.round(255 * clearance);
    };
    return test;
}
// At a simple bend the two offset edges meet on the same angle
// bisector. Use square overlaps only at junctions, extremely short edges
// and hairpins where a long miter could invert a triangle.
function joinBends(streets) {
    const corners = new Map();
    function attach(s, start, x, y) {
        const k = Math.round(x * 100) * 16777216 + Math.round(y * 100);
        const first = corners.get(k);
        if (first === undefined) corners.set(k, { s, start });
        else if (first && !first.other) first.other = { s, start };
        else corners.set(k, null);
    }
    for (const s of streets) {
        attach(s, true, s.x, s.y);
        attach(s, false, s.x + s.dx, s.y + s.dy);
    }
    for (const corner of corners.values()) {
        if (!corner?.other) continue;
        const {
            s: a,
            start: fromA,
            other: { s: b, start: fromB }
        } = corner;
        if (a.bridge || b.bridge || (a.town === b.town && a.kind !== b.kind)) continue;
        const width = fromA ? a.w0 : a.w1;
        if (Math.abs(roadRadius(a, fromA ? 0 : 1) - roadRadius(b, fromB ? 0 : 1)) > 1e-4) continue;
        const sign = fromA === fromB ? 1 : -1;
        const divisor = a.length * b.length - sign * (a.dx * b.dx + a.dy * b.dy);
        if (divisor <= 0) continue;
        const r = (sign * (a.dx * b.dy - a.dy * b.dx)) / divisor;
        if (Math.abs(r) > 1.6 || Math.abs(r) * width > 0.58 * Math.min(a.length, b.length)) continue;
        if (fromA) a.prevBend = b;
        else a.nextBend = b;
        if (fromB) b.prevBend = a;
        else b.nextBend = a;
        if (fromA) a.startMiter = r;
        else a.endMiter = r;
        if (fromB) b.startMiter = -r;
        else b.endMiter = -r;
    }
}
export function createRoads({ celestial, terrain, camera, network, draw, field, cityShadow }) {
    const radius = terrain.radiusKm * 1000,
        spin = celestial.spin;
    const time = celestial.terrainUniforms || {};
    const up = new THREE.Vector3(),
        sun = new THREE.Vector3(),
        sky = new THREE.Vector3(),
        direct = new THREE.Vector3();
    const spinQ = new THREE.Quaternion();
    const forward = new THREE.Vector3(),
        builtForward = new THREE.Vector3();
    let lastAltitude = 0;
    const uniforms = {
        ...time,
        ...cityShadow?.uniforms,
        radius: { value: radius },
        pavementOrigin: { value: new THREE.Vector3() },
        up: { value: new THREE.Vector3() },
        east: { value: new THREE.Vector3() },
        south: { value: new THREE.Vector3() },
        centre: { value: new THREE.Vector2() },
        invSpan: { value: 0 },
        skyline: { value: null },
        sunLocal: { value: new THREE.Vector3() },
        priorWeight: { value: 0 },
        star: { value: sun },
        skyFill: { value: sky },
        direct: { value: direct },
        sunEye: { value: new THREE.Vector3() },
        dayNight: { value: 0 }
    };
    const batch = pavementMesh(spin, uniforms);
    const origin = new THREE.Vector3();
    let mask = null;
    let builder = null,
        displayedSurface = null;
    let sliceEnd = Infinity,
        snapshots = 0;
    function updateMask(next) {
        if (next === mask) return;
        mask = next;
        uniforms.skyline.value?.dispose();
        uniforms.skyline.value = null;
        uniforms.invSpan.value = 0;
        if (!mask?.roofs) return;
        const image = new THREE.DataTexture(mask.roofs, mask.size, mask.size, THREE.RedFormat);
        image.magFilter = image.minFilter = THREE.LinearFilter;
        image.needsUpdate = true;
        uniforms.skyline.value = image;
        uniforms.invSpan.value = 0.5 / mask.half;
    }
    const { vertex, quad } = batch;
    let frame = null,
        streets = [],
        testStreet,
        layout,
        current,
        vertical,
        quality,
        disposed = false;
    let paths = 0,
        bridges = 0,
        piers = 0,
        lamps = 0,
        benches = 0,
        stalls = 0,
        planters = 0,
        markers = 0,
        trees = 0,
        townRoads = 0,
        builds = 0,
        clipped = 0;
    let lastRoads, lastBridges, preparedOnly = false;
    function reset() {
        builder = displayedSurface = null;
        batch.mesh.visible = false;
        updateMask(null);
        batch.clear();
        frame = layout = current = testStreet = null;
        streets = [];
        paths = bridges = piers = townRoads = clipped = lamps = trees = 0;
        benches = stalls = planters = markers = 0;
    }
    function cleared(gx, gy, extra = 0) {
        return !preparedOnly && plannedClearance(gx, gy, extra);
    }
    // Construction can use the right-of-way before the first pavement
    // submission. Vegetation still follows only the visible roads.
    function plannedClearance(gx, gy, extra = 0) {
        if (!testStreet) return false;
        return testStreet(
            delta((gx * network.W) / terrain.width - frame.originX, network.W) * frame.metresX,
            ((gy * network.H) / terrain.height - frame.originY) * frame.metresY,
            extra
        );
    }
    function* paint(nadir, metres, regions, scale, tier, cx, cy, cityId) {
        builds++;
        current = regions.current;
        vertical = scale;
        quality = tier;
        const old = regions.previous;
        const height = current.height;
        up.copy(nadir);
        origin.copy(up).multiplyScalar(1 + height(up.x, up.y, up.z) * scale);
        batch.clear();
        paths = bridges = piers = townRoads = clipped = lamps = trees = 0;
        benches = stalls = planters = markers = 0;
        const { originX, originY, metresX, metresY } = frame;
        let nx, ny, nz, h, d;
        function sample(x, y, positionOnly = false) {
            const gx = (originX + x / metresX) / network.W;
            const gy = (originY + y / metresY) / network.H;
            const theta = (gx - 0.5) * tau,
                phi = (0.5 - gy) * Math.PI;
            const cos = Math.cos(phi);
            nx = Math.cos(theta) * cos;
            ny = Math.sin(phi);
            nz = -Math.sin(theta) * cos;
            if (positionOnly) return;
            h = height(nx, ny, nz, gx * terrain.width, gy * terrain.height) * scale;
            d = old ? old.height(nx, ny, nz, gx * terrain.width, gy * terrain.height) * scale - h : 0;
        }
        function place(elevation, prior, u, v, kind, border = 255, rural = 0) {
            const r = 1 + elevation;
            return vertex(nx * r - origin.x, ny * r - origin.y, nz * r - origin.z, u, v, kind, prior, border, rural);
        }
        function link(a, b, c, e, kind) {
            const ix = place(a, b, 0, 0, kind);
            place(c, e, 0, 0, kind);
            return ix;
        }
        // Eight vertices per tapered column. Parapet finials, trunks and
        // crowns share the road batch, including the previous terrain delta.
        function post(x, y, ux, uy, base, prior, start, end, r0, r1, kind, aspect = 1) {
            for (let k = 0; k < 4; k++) {
                const u = k < 2 ? -aspect : aspect,
                    v = k === 0 || k === 3 ? -1 : 1;
                const a = ux * u - uy * v,
                    b = uy * u + ux * v;
                sample(x + r0 * a, y + r0 * b, true);
                const i = place(base + start / radius, prior, k, start, kind);
                sample(x + r1 * a, y + r1 * b, true);
                place(base + end / radius, prior, k, end, kind);
                if (k > 0) quad(i - 2, i - 1, i, i + 1);
                if (k === 3) {
                    quad(i, i + 1, i - 6, i - 5);
                    quad(i - 5, i - 3, i + 1, i - 1);
                }
            }
        }
        function lamp(x, y, ux, uy, base, prior, z, gate = false) {
            const r = gate ? 0.46 : 0.31;
            post(x, y, ux, uy, base, prior, z - 0.4, z + 0.48, r, r * 0.82, -10);
            post(x, y, ux, uy, base, prior, z + 0.46, z + 3.42, 0.13, 0.105, -7);
            post(x, y, ux, uy, base, prior, z + 3.4, z + 4.18, 0.76 * r, r, -8);
            post(x, y, ux, uy, base, prior, z + 4.17, z + 4.56, 1.36 * r, 0.06, -9);
            lamps++;
        }
        // The furniture sits inside the reserved pedestrian strip. Local
        // axes follow the kerb, the bench faces the carriageway.
        function furnishing(x, y, ux, uy, side, lift, market, seed) {
            sample(x, y);
            const base = h + lift / radius,
                prior = d;
            function box(a, b, z, top, half, depth, material) {
                post(
                    x + a * ux - b * uy * side,
                    y + a * uy + b * ux * side,
                    ux,
                    uy,
                    base,
                    prior,
                    z,
                    top,
                    depth,
                    depth,
                    material,
                    half / depth
                );
            }
            if (market) {
                box(0, 0, -0.25, 0.91, 1.48, 0.47, -11);
                box(0, 0, 0.91, 1.01, 1.59, 0.55, -1);
                for (const a of [-1.34, 1.34]) box(a, 0, 1, 2.86, 0.074, 0.074, -7);
                const cloth = seed > 0 ? -14 : -15;
                for (let j = -1; j <= 1; ++j) {
                    for (const i of [-1, 1]) {
                        sample(x + 1.8 * ux * i - uy * 0.87 * j, y + 1.8 * uy * i + ux * 0.87 * j, true);
                        const n = place(base + (2.97 - 0.51 * Math.abs(j)) / radius, prior, i, j, cloth);
                        if (j > -1 && i > 0) quad(n - 3, n - 2, n - 1, n);
                    }
                }
                stalls++;
            } else if (seed < 0) {
                box(0, 0, -0.25, 0.61, 1.12, 0.51, -12);
                for (const a of [-0.58, 0, 0.58])
                    post(x + a * ux, y + a * uy, ux, uy, base, prior, 0.55, 1.02 + a * seed * 0.3, 0.47, 0.22, -13);
                planters++;
            } else {
                for (const a of [-0.79, 0.79]) box(a, 0, -0.25, 0.41, 0.11, 0.29, -7);
                box(0, 0, 0.4, 0.53, 1.24, 0.32, -1);
                box(0, 0.31, 0.51, 1.05, 1.2, 0.062, -11);
                benches++;
            }
        }
        // Reuse the orchard, poplar and park tree silhouettes from the
        // neighbouring plots. The branch tips disappear before the core.
        function crown(x, y, size, seed, detailed) {
            const index = seed < -0.39 ? 1 : seed < 0.51 ? 2 : 0;
            const tree = townTrees[index];
            const count = detailed ? tree.vertices.length : coreVertices[index];
            const n = detailed ? tree.indices.length : tree.core;
            if (!batch.available(count, n)) return;
            const a = Math.cos(seed * 3.1) * size * 2.35;
            const b = Math.sin(seed * 3.1) * size * 2.35;
            const colour = -5.07 - 0.63 * Math.abs(Math.sin(seed * 8.31));
            let first;
            for (let j = 0; j < count; j++) {
                const p = tree.vertices[j];
                const z = p.y * size * (index === 1 ? 9.4 : 7.45);
                sample(x + p.x * a - p.z * b, y + p.x * b + p.z * a, true);
                const i = place(h + z / radius, d, p.y, z, p.nx || p.ny || p.nz ? colour : -7);
                if (!j) first = i;
            }
            batch.indexTree(first, tree.indices, n);
            trees++;
        }
        function house(x, y) {
            if (!mask?.roofs) return false;
            const i = Math.floor((0.5 + (0.5 * x) / mask.half) * mask.size);
            const j = Math.floor((0.5 + (0.5 * y) / mask.half) * mask.size);
            return i >= 0 && i < mask.size && j >= 0 && j < mask.size && mask.roofs[j * mask.size + i] > 0;
        }
        // The grade and the road centreline can both be dry while a street
        // tree, market stall or lamp would sit across the surveyed quay.
        const onLand = coastLand(terrain, cityId);
        const inWater = (x, y) =>
            onLand && Math.max(Math.abs(x), Math.abs(y)) < frame.half && !onLand(x, y);
        // Outside the fine town, a coarse world polyline can cut across
        // a bay revealed by a higher resolution coast. Respect the same
        // packed standing-water coverage as the terrain, preserving bridges.
        const bands = [current, current.surround, current.ridge, current.vista].filter(
            (b) => b?.spec && (b.pixels || b.map?.image?.data)
        );
        const surfacePixel = new Uint8Array(4);
        function flooded(x, y) {
            const gx = ((originX + x / metresX) * terrain.width) / network.W;
            const gy = ((originY + y / metresY) * terrain.height) / network.H;
            for (const band of bands) {
                const { width, rows, step, stepX, x0, y0 } = band.spec;
                const i = Math.round(delta(gx - x0, terrain.width) / stepX);
                const j = Math.round((gy - y0) / step);
                if (i < 0 || i >= width || j < 0 || j >= rows) continue;
                const k = 4 * (j * width + i);
                const data = band.pixels || band.map.image.data;
                if (data[k + 3] < 128) continue;
                if (data[k] >= 128) return true;
                // Ridge and vista meshes only displace vertices. Their colour
                // beyond the two water grids comes from the global field.
                if (band === current || band === current.surround) return false;
            }
            return field ? field.paint(nx, ny, nz, surfacePixel, 0, 64) : terrain.elevation && h <= 0;
        }
        const tierScale = [0.62, 0.84, 1][tier] || 1;
        const range = 5700 * tierScale;
        const ruralRange = 7600 * tierScale;
        const [centreX, centreY] = layout?.center || [0, 0];
        const built = Math.sqrt((layout?.stats?.builtAreaM2 || layout?.params?.builtArea || 0) / Math.PI);
        const fringe = Math.min(frame.half * 0.22, 340);
        // Country lanes start well inside the survey rectangle. Fall back to
        // a narrow edge blend for older charts without a built-area estimate.
        function country(x, y) {
            const rim = smoothstep(Math.max(Math.abs(x), Math.abs(y)), frame.half - fringe, frame.half - 0.1 * fringe);
            if (!built || rim === 1) return rim;
            return Math.max(rim, smoothstep(Math.hypot(x - centreX, y - centreY), 0.93 * built, 1.48 * built));
        }
        // The footprint remains valid over small look changes, even when the
        // pilot pitches into a bank. Wide guard bands hide refills from view.
        const right = new THREE.Vector3(up.z, 0, -up.x).normalize();
        const south = new THREE.Vector3().crossVectors(right, up);
        const lx = forward.dot(right),
            ly = forward.dot(south);
        const oblique = lx * lx + ly * ly > 0.5 && camera?.aspect < 2.6;
        builtForward.copy(forward);
        lastAltitude = metres;
        const guard = 2 * clamp(0.2 * metres, 45, 320);
        const near = [];
        for (const road of streets) {
            if (oblique) {
                const a = (road.x - cx) * lx + (road.y - cy) * ly;
                if (a < -guard && a + road.dx * lx + road.dy * ly < -guard) continue;
            }
            const dist2 = distance2(road, cx, cy);
            const far = road.town ? range * (road.bridge ? 1 : [1, 0.82, 0.54][road.kind]) : ruralRange;
            if (
                dist2 > far * far ||
                (road.town &&
                    road.kind !== 0 &&
                    !road.bridge &&
                    metres * metres + dist2 > sq(Math.max(870, road.w0 * 820 * tierScale)))
            )
                continue;
            road.near = Math.sqrt(dist2);
            near.push(road);
        }
        near.sort((a, b) => a.near - b.near);
        let count = 0;
        for (const road of near) {
            if ((count++ & 15) === 0 && performance.now() > sliceEnd) yield;
            const { x, y, dx, dy, length, w0, w1, kind, bridge, town } = road;
            // Match CompoMap.drawBridge outside the survey. Loading the
            // nearest town cannot change the construction of a world bridge.
            const wood = town ? layout?.params?.bridgeKind === 'wood' : kind === 2;
            const ux = dx / length,
                uy = dy / length;
            const span = bridge ? null : clip(x - cx, y - cy, dx, dy, town ? range : ruralRange);
            if (!bridge && !span) continue;
            const cap = town ? 0.12 : 0.32;
            const begin = (span ? span[0] * length : 0) - (bridge || road.startMiter != null ? 0 : w0 * cap);
            const end = (span ? span[1] * length : length) + (bridge || road.endMiter != null ? 0 : w1 * cap);
            const style = bridge ? (wood ? 7 : 6) : kind + (town ? 3 : 0);
            const detailed = bridge && road.near < 2400 * tierScale;
            const boulevard = !bridge && town && kind === 0 && country(x + dx / 2, y + dy / 2) < 0.98;
            const footway = boulevard && tier > 0 && road.near < 550 * tierScale && metres < 310;
            const raised = bridge ? Math.min(4, length * 0.055) : 0;
            const spans = bridge ? Math.min(24, Math.ceil(length / (wood ? 12 : 21))) : 0;
            let h0, h1, d0, d1;
            if (bridge) {
                sample(x, y);
                h0 = h;
                d0 = d;
                sample(x + dx, y + dy);
                h1 = h;
                d1 = d;
            }
            let prev = -1;
            for (let p = begin; ;) {
                if (!batch.available(detailed ? 10 : footway ? 6 : 2, detailed ? 48 : footway ? 30 : 6)) {
                    clipped++;
                    break;
                }
                const t = clamp(p / length, 0, 1),
                    midX = x + p * ux,
                    midY = y + p * uy;
                const distance = Math.sqrt(sq(midX - cx) + sq(midY - cy) + sq(metres));
                const w = roadRadius(road, t);
                const dirt = bridge ? 0 : town ? country(midX, midY) : 1;
                const rural = Math.round(255 * dirt);
                const lift = (0.18 + Math.min(1.2, 0.0005 * distance) + (2 - kind * (1 - dirt)) * 0.016) / radius;
                const crest = bridge ? lift + h0 + (h1 - h0) * t + (raised * 4 * t * (1 - t)) / radius : 0;
                const prior = bridge ? d0 + (d1 - d0) * t : 0;
                const miter = (1 - t) * (road.startMiter || 0) + t * (road.endMiter || 0);
                let ix;
                for (let j = -1; j <= 1; j += 2) {
                    const vx = (ux * miter - uy) * w * j;
                    const vy = (uy * miter + ux) * w * j;
                    const border =
                        !bridge && distance < 790 ? testStreet.verge(midX + vx * 0.83, midY + vy * 0.83, road) : 255;
                    if (footway) {
                        // One ribbon, two kerb faces. Drop the step only
                        // on the side of the junction that admits traffic.
                        const rise = (0.16 * border * (1 - dirt)) / (255 * radius);
                        sample(midX + vx * 0.59, midY + vy * 0.59);
                        const inner = place(h + lift, d, j * 0.59, p, style, border, rural);
                        place(h + lift + rise, d, j * 0.605, p, style, border, rural);
                        sample(midX + vx, midY + vy);
                        place(h + lift + rise, d, j, p, style, border, rural);
                        if (j < 0) ix = inner;
                        if (prev >= 0) {
                            const a = prev + (j < 0 ? 0 : 3);
                            quad(a, a + 1, inner, inner + 1);
                            quad(a + 1, a + 2, inner + 1, inner + 2);
                        }
                        continue;
                    }
                    sample(midX + vx, midY + vy);
                    const id = place(bridge ? crest : h + lift, bridge ? prior : d, j, p, style, border, rural);
                    if (j < 0) ix = id;
                }
                // The search radius is horizontal. Using slant distance here
                // previously erased dry roads at altitude but left the bridges.
                if (!town && !bridge) sample(midX, midY);
                const skip =
                    !town && !bridge && (sq(midX - cx) + sq(midY - cy) > sq(ruralRange) || flooded(midX, midY));
                if (prev >= 0 && !skip) {
                    const across = footway ? 3 : 1;
                    quad(prev, prev + across, ix, ix + across);
                }
                if (detailed) {
                    for (let j = -1; j <= 1; j += 2) {
                        const a = midX - uy * w * j,
                            b = midY + ux * w * j;
                        sample(a, b);
                        // A masonry spandrel rises from each pier toward midspan.
                        const bay = t * spans - Math.round(t * spans);
                        const depth = wood ? 0.92 : 0.85 + Math.min(3.2, raised * 0.76) * sq(1 - 2 * Math.abs(bay));
                        const wall = link(crest - depth / radius, prior, crest + 1.04 / radius, prior, wood ? -2 : -1);
                        sample(a + uy * j * 0.32, b - ux * j * 0.32);
                        link(crest + 1.04 / radius, prior, crest, prior, wood ? -2 : -1);
                        if (prev >= 0)
                            for (let q = 0; q < 3; q++) quad(wall - 10 + q, wall - 9 + q, wall + q, wall + q + 1);
                    }
                    // Join the two bottom edges of the spandrels. Otherwise
                    // river-level views see the top paving through the arch.
                    if (prev >= 0) quad(prev + 2, prev + 6, ix + 2, ix + 6);
                }
                if (prev < 0 && !skip) {
                    paths++;
                    if (bridge) bridges++;
                    if (town) townRoads++;
                }
                prev = skip ? -1 : ix;
                if (p >= end) break;
                const step = bridge
                    ? detailed
                        ? length / (spans * 6)
                        : clamp(length / 8, 1.5, 10)
                    : clamp((distance * 0.022) / tierScale, 1.8, 62);
                p = Math.min(end, p + step);
            }
            if (!bridge && tier > 0 && metres < 300 && road.near < 640 && markers < 30 && kind !== 2) {
                // Sparse stone waymarkers and timber signboards on dry shoulders.
                // Never use batch order or time as a placement seed.
                const station = road.station || 0,
                    extent = road.chainage || length;
                const spacing = kind === 0 ? 146 : 202;
                const seed = town ? Math.floor(4096 * Math.abs(Math.sin(x * 0.71 + y * 0.34))) : 0;
                const phase = town ? 24 + (seed % spacing) : 53;
                const lo = station + (Math.max(18, begin) * extent) / length;
                const hi = station + (Math.min(length - 18, end) * extent) / length;
                for (let n = Math.ceil((lo - phase) / spacing); phase + n * spacing <= hi && markers < 30; ++n) {
                    const t = (phase + n * spacing - station) / extent;
                    const midX = x + dx * t,
                        midY = y + dy * t;
                    if (town && country(midX, midY) < 0.86) continue;
                    if (sq(midX - cx) + sq(midY - cy) > sq(640 * tierScale) || !batch.available(24, 90)) continue;
                    const off = (roadRadius(road, t) + 0.72) * ((n + seed) % 2 ? 1 : -1);
                    const ax = midX - uy * off,
                        ay = midY + ux * off;
                    if (testStreet.busy(ax, ay, road) || house(ax, ay) || inWater(ax, ay)) continue;
                    sample(midX, midY);
                    if (flooded(midX, midY)) continue;
                    sample(ax, ay);
                    if (flooded(ax, ay)) continue;
                    if ((n + seed + 1) % 4 === 0) {
                        post(ax, ay, ux, uy, h, d, -0.4, 2.35, 0.105, 0.082, -7);
                        post(ax, ay, ux, uy, h, d, 1.72, 2.13, 0.094, 0.094, -11, 7.6);
                        post(ax, ay, ux, uy, h, d, 2.31, 2.45, 0.126, 0.055, -10);
                    } else {
                        post(ax, ay, ux, uy, h, d, -0.45, 1.15, 0.32, 0.235, -10);
                        post(ax, ay, ux, uy, h, d, 1.15, 1.32, 0.235, 0.145, -9);
                    }
                    markers++;
                }
            }
            if (!bridge && town && kind === 0 && tier > 0 && road.near < 1250 && metres < 680 && prev >= 0) {
                for (let p = 12; p < length - 8 && batch.available(26, 114) && trees < 260; p += 26) {
                    const t = p / length;
                    const midX = x + p * ux,
                        midY = y + p * uy;
                    if (sq(midX - cx) + sq(midY - cy) > sq(1250)) continue;
                    const offset = 0.61 * (w0 + (w1 - w0) * t) + 2.63;
                    const seed = Math.sin(midX * 0.713 + midY * 3.41);
                    const side = seed > 0 ? 1 : -1;
                    const ax = midX - uy * offset * side,
                        ay = midY + ux * offset * side;
                    if (
                        testStreet(ax, ay) ||
                        inWater(ax, ay) ||
                        house(ax, ay) ||
                        house(ax - 2, ay) ||
                        house(ax + 2, ay) ||
                        house(ax, ay - 2) ||
                        house(ax, ay + 2)
                    )
                        continue;
                    sample(ax, ay);
                    const size = 0.81 + 0.39 * Math.abs(seed);
                    crown(ax, ay, size, seed, Math.hypot(ax - cx, ay - cy, metres) < 420 * tierScale);
                }
            }
            if (footway && prev >= 0 && Math.min(w0, w1) >= 8) {
                const market = road.market && Math.min(w0, w1) >= 10;
                const spacing = market ? 9 : 21;
                for (let p = market ? 12 : 15; p < length - 9 && batch.available(38, 132); p += spacing) {
                    if (benches + stalls + planters >= (tier === 2 ? 96 : 44)) break;
                    const seed = Math.sin(x * 3.73 + y * 0.47 + p);
                    // Reserve both sides of lamp stations even when only
                    // one side has clearance. The lamp LOD reaches farther.
                    if (Math.abs(p - 9 - 36 * Math.round((p - 9) / 36)) < (market ? 2.4 : 1.85)) continue;
                    const side = seed < -0.27 || seed > 0.74 ? -1 : 1;
                    const w = outerRadius(road, w0 + ((w1 - w0) * p) / length);
                    const offset = 0.797 * w * side;
                    const ax = x + p * ux - uy * offset,
                        ay = y + p * uy + ux * offset;
                    const range = Math.hypot(ax - cx, ay - cy, metres);
                    if (range > 480 * tierScale || country(ax, ay) > 0.2 || house(ax, ay)) continue;
                    const half = market ? 1.9 : 1.3;
                    const clear = (a) => {
                        const px = ax + a * ux,
                            py = ay + a * uy;
                        return testStreet.verge(px, py, road) === 255 && !house(px, py) && !inWater(px, py);
                    };
                    if (!clear(half) || !clear(-half) || !clear(0)) continue;
                    furnishing(ax, ay, ux, uy, side, 0.372 + 0.0005 * range, market, seed);
                }
            }
            if (boulevard && tier > 0 && prev >= 0 && road.near < 710 && metres < 370) {
                for (let p = 9; p < length - 7 && batch.available(32, 120) && lamps < 86; p += 36) {
                    const side = Math.sin(x - 2 * y + p) > 0.0 ? 1 : -1;
                    const offset = outerRadius(road, w0 + ((w1 - w0) * p) / length) - 0.44;
                    const ax = x + p * ux - uy * side * offset,
                        ay = y + p * uy + ux * side * offset;
                    if (
                        sq(ax - cx) + sq(ay - cy) > sq(710) ||
                        country(ax, ay) > 0.45 ||
                        house(ax, ay) ||
                        inWater(ax, ay) ||
                        testStreet.verge(ax, ay, road) < 192
                    )
                        continue;
                    sample(ax, ay);
                    lamp(
                        ax,
                        ay,
                        ux,
                        uy,
                        h,
                        d,
                        (footway ? 0.372 : 0.212) + 0.0005 * Math.hypot(ax - cx, ay - cy, metres)
                    );
                }
            }
            if (!detailed || prev < 0) continue;
            const posts = Math.min(48, Math.max(1, Math.round(length / 8)));
            for (let j = 0; j <= posts && batch.available(32, 120); j++) {
                const gate = j === 0 || j === posts;
                const t = j / posts;
                const lift = 0.18 + Math.min(1.2, 0.0005 * Math.hypot(road.near, metres));
                const top = h0 + (h1 - h0) * t + (lift + raised * 4 * t * (1 - t)) / radius;
                const prior = d0 + (d1 - d0) * t;
                const width = 0.5 * (w0 + (w1 - w0) * t);
                const w = width + Math.min(1.32, 0.25 * width) - 0.16;
                for (let side = -1; side <= 1; side += 2) {
                    const ax = x + t * dx - uy * w * side,
                        ay = y + t * dy + ux * w * side;
                    const r = gate ? 0.52 : 0.26,
                        cap = gate ? 3.2 : 1.48;
                    post(ax, ay, ux, uy, top, prior, -0.35, cap, r, r * 0.86, wood ? -2 : -1);
                    post(ax, ay, ux, uy, top, prior, cap, cap + r, r * 1.22, r * 0.55, wood ? -4 : -3);
                    if (gate && road.near < 1150 && batch.available(48, 180))
                        lamp(ax, ay, ux, uy, top, prior, cap - 1.94, true);
                }
            }
            const foot = wood ? 0.28 : 0.75;
            for (let j = 1; j < spans && batch.available(8, 24); j++) {
                const t = j / spans;
                const top = h0 + (h1 - h0) * t + (raised * 4 * t * (1 - t)) / radius;
                const prior = d0 + (d1 - d0) * t;
                const w = 0.48 * (w0 + (w1 - w0) * t);
                for (let k = 0; k < 4; k++) {
                    const u = k < 2 ? -foot : foot,
                        v = k === 0 || k === 3 ? -w : w;
                    sample(x + dx * t + ux * u - uy * v, y + dy * t + uy * u + ux * v);
                    const i = link(Math.min(top - 3 / radius, h - 1 / radius), d, top, prior, wood ? -2 : -1);
                    if (k > 0) quad(i - 2, i - 1, i, i + 1);
                    if (k === 3) quad(i, i + 1, i - 6, i - 5);
                }
                piers++;
            }
        }
        batch.mesh.position.copy(origin);
        uniforms.up.value.copy(up);
        uniforms.pavementOrigin.value.copy(origin);
        uniforms.east.value.copy(right);
        uniforms.south.value.copy(south);
        uniforms.centre.value.set(cx, cy);
        displayedSurface = current;
        snapshots++;
        batch.upload();
    }
    function update(nadir, metres, regions, scale, enabled, sunVisibility = 1, tier = 1, city = null) {
        if (disposed || !enabled || metres > (city && tier ? 9000 : 4800) || !network?.W || !network.H || Math.abs(nadir.y) > 0.99995) {
            if (frame) reset();
            return;
        }
        if (camera?.getWorldDirection)
            camera.getWorldDirection(forward).applyQuaternion(spin.getWorldQuaternion(spinQ).invert());
        const point = gridPoint(nadir, network);
        const local = city?.frame && city.skeleton ? city : null;
        const skeleton = local?.skeleton ?? null;
        const refresh =
            !frame ||
            layout !== skeleton ||
            lastRoads !== network.roads ||
            lastBridges !== network.bridges ||
            (local
                ? frame !== local.frame
                : Math.hypot(
                      delta(point.x - frame.originX, network.W) * frame.metresX,
                      (point.y - frame.originY) * frame.metresY
                  ) > 1600);
        if (refresh) {
            builder = null;
            batch.mesh.visible = false;
            updateMask(local?.mask || null);
            lastRoads = network.roads;
            lastBridges = network.bridges;
            frame = local?.frame || frameAt(network, point, radius);
            layout = skeleton;
            const reach = local ? Math.max(22000, frame.half + 8100) : 9600;
            streets = roadWindow(network, frame, reach, local);
            joinBends(streets);
            testStreet = rightOfWay(streets);
        }
        // Prepare the right-of-way bins before the first road draw. At
        // orbital distances they cannot affect the visible pavement.
        preparedOnly = metres > 4800;
        if (preparedOnly) {
            batch.mesh.visible = false;
            builder = null;
            current = null;
            return;
        }
        const cx = delta(point.x - frame.originX, network.W) * frame.metresX;
        const cy = (point.y - frame.originY) * frame.metresY;
        if (
            !builder &&
            streets.length &&
            (refresh ||
                current !== regions.current ||
                scale !== vertical ||
                tier !== quality ||
                Math.abs(lastAltitude - metres) > Math.max(24, lastAltitude * 0.35) ||
                forward.distanceToSquared(builtForward) > 0.12 ||
                up.distanceToSquared(nadir) * radius * radius > sq(clamp(0.2 * metres, 45, 320)))
        )
            builder = paint(nadir, metres, regions, scale, tier, cx, cy, local?.id);
        if (builder) {
            // Keep the prior GPU allocation intact while filling CPU arrays.
            // Only the final slice marks BufferAttributes ready to upload.
            sliceEnd = draw ? performance.now() + 1.45 : Infinity;
            if (builder.next().done) builder = null;
            else draw();
        }
        if (!batch.mesh.visible) return;
        uniforms.priorWeight.value =
            regions.previous && displayedSurface === regions.current ? 1 - regions.fraction : 0;
        const daylight = time.atlasDayNight?.value > 0.5;
        uniforms.dayNight.value = daylight ? 1 : 0;
        if (daylight) sun.copy(time.atlasStarPosition.value).normalize();
        else {
            spin.getWorldQuaternion(spinQ);
            sun.copy(up).applyQuaternion(spinQ);
            if (camera)
                sun.multiplyScalar(0.7)
                    .add(uniforms.sunEye.value.set(-0.3, 0.45, 0.28).applyQuaternion(camera.quaternion))
                    .normalize();
        }
        const solar = sun.dot(uniforms.sunEye.value.copy(up).applyQuaternion(spin.getWorldQuaternion(spinQ)));
        if (daylight) {
            const noon = smoothstep(solar, 0, 0.28);
            setAtlasSkylight(sky, solar);
            direct
                .set(1, 0.43 + 0.545 * noon, 0.2 + 0.74 * noon)
                .multiplyScalar(smoothstep(solar, -0.005, 0.014) * clamp(sunVisibility, 0, 1));
        } else {
            sky.setScalar(0.32);
            direct.setScalar(0.92);
        }
        uniforms.sunEye.value.copy(sun).applyQuaternion(spinQ.invert());
        uniforms.sunLocal.value.set(
            uniforms.sunEye.value.dot(uniforms.east.value),
            solar,
            uniforms.sunEye.value.dot(uniforms.south.value)
        );
        uniforms.sunEye.value.copy(sun);
        if (camera) uniforms.sunEye.value.applyQuaternion(spinQ.copy(camera.quaternion).invert());
    }
    function dispose() {
        if (disposed) return;
        disposed = true;
        reset();
        batch.dispose();
    }
    return {
        update,
        reset,
        dispose,
        cleared,
        plannedClearance,
        get plannedKey() {
            return testStreet;
        },
        get clearanceKey() {
            return preparedOnly ? null : testStreet;
        },
        diagnostics: () => ({
            visible: batch.mesh.visible,
            roads: paths,
            townRoads,
            bridges,
            piers,
            lamps,
            benches,
            stalls,
            planters,
            markers,
            trees,
            builds,
            snapshots,
            pending: !!builder,
            clipped,
            triangles: batch.mesh.visible ? batch.mesh.geometry.drawRange.count / 3 : 0,
            gpuBytes: disposed ? 0 : batch.bytes + (mask?.roofs?.byteLength || 0),
            cpuBytes: disposed ? 0 : batch.bytes
        })
    };
}
