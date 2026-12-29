import * as THREE from 'three';
import { tuft, flowers, scrub, heath, rosette, bladeIndices, spikes, spiralIndices } from './globe-meadow.js';
import { cloudShadowGLSL } from './globe-clouds.js';
import { setAtlasSkylight } from './globe-sky.js';
import { bareShore, dryChannels } from './globe-root-mask.js';
import { sampleLittoral } from './globe-littoral.js';

const tau = 2 * Math.PI;
const { smoothstep, clamp } = THREE.MathUtils;
// Keep the three metre refill apron outside the longest blade fade.
const nearReach = 29;
const reach = 159;

function anchorWind(phase, origin, radius) {
    phase.set(
        ((origin.x * 0.66 + origin.y * 0.28 - origin.z * 0.81) * radius) % tau,
        ((origin.x * 1.65 + origin.y * 0.85 - origin.z * 0.49) * radius) % tau,
        ((origin.x * 3.1 + origin.y - origin.z * 2.8) * radius) % tau
    );
}

// All blades in a tussock share one root. Bend the tips outwards and
// vary blade orientation independently of the rotation of the tussock.
function prototype(rock, outcrop, kind) {
    const parts = [],
        fronds = [],
        reeds = [],
        plume = [];
    const p = [],
        indices = [];
    if (kind === 'sward') rosette(p, indices, parts);
    else if (kind === 'shrubs') scrub(p, indices);
    else if (kind === 'flowers') flowers(p, indices, parts);
    else if (kind === 'spikes') spikes(p, indices, parts, plume);
    else if (outcrop) {
        // Buried shoulder, fractured rim and a sloping cap. Deform the
        // shared silhouette per instance, keeping all triangles closed.
        p.push(0, -1.24, 0, 0.14, 0.89, -0.08);
        for (let i = 0; i < 7; i++) {
            const a = (i * tau) / 7;
            const x = Math.cos(a),
                z = Math.sin(a);
            p.push(x, -0.22 + 0.17 * Math.sin(2.4 * i), z * 0.83);
            p.push(0.69 * x + 0.1, 0.51 + 0.24 * x + 0.09 * Math.cos(4 * i), 0.58 * z);
            const l = 2 + 2 * i,
                r = 2 + 2 * ((i + 1) % 7);
            indices.push(0, l, r, l, l + 1, r, r, l + 1, r + 1, 1, r + 1, l + 1);
        }
    } else if (rock) {
        p.push(0.16, 0.85, -0.2, -0.18, -0.66, 0.14);
        for (let i = 0; i < 6; ++i) {
            const a = (i * tau) / 6;
            p.push(Math.cos(a), 0.15 * Math.sin(3.7 * i), Math.sin(a) * 0.78);
            indices.push(0, 2 + i, 2 + ((i + 1) % 6), 1, 2 + ((i + 1) % 6), 2 + i);
        }
    } else tuft(p, indices, fronds, reeds);
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    if (reeds.length) geo.setAttribute('rush', new THREE.Float32BufferAttribute(reeds, 4));
    if (fronds.length) geo.setAttribute('frond', new THREE.Float32BufferAttribute(fronds, 3));
    if (fronds.length) geo.setAttribute('heath', new THREE.Float32BufferAttribute(heath(), 4));
    if (plume.length) geo.setAttribute('plume', new THREE.Float32BufferAttribute(plume, 3));
    if (kind === 'sward') geo.setAttribute('leafPart', new THREE.Float32BufferAttribute(parts, 3));
    else if (parts.length) geo.setAttribute('bloomPart', new THREE.Float32BufferAttribute(parts, 2));
    geo.setIndex(indices);
    return geo;
}

// All distances below are in metres until projection. The camera and the
// root share a local origin. Each layer has its own body-fixed anchor.
const vertexShader = `
    ${cloudShadowGLSL}
    uniform float atlasDayNight;
    uniform vec3 patchAnchor;
    uniform vec3 up, east, north, season, coverSun, sunColor, skyFill;
    uniform float metre, coverFade, rangeFactor, atlasBreeze;
    uniform vec3 breezePhase;
    #if defined(SWARD) && !defined(CONTACT)
        attribute vec3 leafPart;
        varying vec3 tuftEdge;
    #elif defined(SPIKE) && !defined(CONTACT)
        attribute vec3 plume;
    #elif !defined(STONE) && !defined(BLOSSOM) && !defined(CONTACT)
        attribute vec3 frond;
        attribute vec4 rush;
        attribute vec4 heath;
    #endif
    #if (defined(BLOSSOM) || defined(SPIKE)) && !defined(CONTACT)
        attribute vec2 bloomPart;
    #endif
    // Small local offsets retain precision on an Earth-sized globe. The
    // body-fixed anchor phase is reduced modulo 2pi on the CPU at rebase.
    vec2 breeze(vec3 metres, float seed) {
        vec3 phase = breezePhase + vec3(dot(metres,vec3(.66,.28,-.81)),
            dot(metres,vec3(1.65,.85,-.49)),dot(metres,vec3(3.1,1.,-2.8)));
        vec3 wave = sin(phase - atlasBreeze * vec3(1.633690,2.813320,4.781419) + seed*vec3(.07,.24,.93));
        return vec2(.085+.11*wave.x+.041*wave.y+.023*wave.z,.045+.052*wave.x-.04*wave.y);
    }
    attribute vec3 rootOffset;
    attribute float reachMetres;
    attribute vec4 tintSize, slopeRotation;
    #ifdef OUTCROP
        uniform float priorWeight;
        attribute float priorHeight;
        #ifndef CONTACT
            varying vec4 mineral;
        #endif
    #endif
    #ifdef CONTACT
        varying vec2 footprint;
        varying float opacity;
    #else
        varying vec3 tint;
        #if defined(STONE) || defined(BLOSSOM)
            varying vec3 eyePoint, sunEye;
        #endif
        #ifdef BLOSSOM
            varying vec3 bloomDirect;
        #endif
    #endif
    void main() {
        vec3 root = rootOffset;
        #ifdef OUTCROP
            root += up * (priorHeight * priorWeight);
        #endif
        vec3 eye = (modelViewMatrix * vec4(root,1.)).xyz / metre;
        float distance2 = dot(eye,eye);
        #ifdef STONE
            float extent = rangeFactor * abs(reachMetres);
        #else
            // All plant forms share one instance stream and shadow pass.
            // Reserve a 32 m interval per form; the remainder is its fade distance.
            bool drift = reachMetres < 0.;
            float form = drift ? 5. : floor(reachMetres / 32.);
            bool litter = form == 1.;
            bool fern = form == 2.;
            bool reed = form == 3.;
            bool tall = form == 4.;
            // Moss and heather each reserve two slots for their 60 m mats.
            bool tundra = form >= 6.;
            bool heather = form >= 8.;
            float base = tundra ? (heather ? 256. : 192.) : 32.*form;
            float limit = drift ? -reachMetres : reachMetres - base;
            float extent = rangeFactor * limit;
        #endif
        #ifdef CONTACT
            extent *= .72;
        #endif
        if (eye.z > 8. || distance2 >= extent*extent) {
            gl_Position = vec4(2.,2.,2.,1.);
            return;
        }
        float fade = coverFade * (1.-smoothstep(.43,1.,distance2/(extent*extent)));
        #ifdef OUTCROP
            bool scrub = reachMetres < 0.;
            float size = .30 + 6.8*tintSize.w;
            vec2 gradient = 1.5 * slopeRotation.xy;
            if (scrub) fade *= 1.-smoothstep(.35,.95,season.x);
            // Do not engulf the eye when a walk passes through a boulder.
            fade *= smoothstep(.48,1.45,sqrt(distance2)/size);
        #elif defined(STONE)
            float size = .019 + .072*tintSize.w;
        #else
            float size = .30 + .45*tintSize.w;
            if (drift) {
                size = .45 + .53*tintSize.w;
                fade *= smoothstep(12.,75.,distance2);
                #ifdef SWARD
                    size = .71 + .55*tintSize.w;
                    fade = coverFade*smoothstep(24.,138.,distance2)*
                        (1.-smoothstep(.56,1.,distance2/(extent*extent)));
                #endif
            }
            if (tall) size = .50 + .61*tintSize.w;
            #ifdef SWARD
                if (!drift && !tall) size = .23 + .46*tintSize.w;
            #endif
            #ifdef BLOSSOM
                size = .51 + .47*tintSize.w;
                fade *= 1.-smoothstep(.21,.82,-season.y);
            #endif
            #ifdef SPIKE
                size = tall ? .84 + .61*tintSize.w : .66 + .54*tintSize.w;
                if (!tall) fade *= 1.-smoothstep(.16,.67,-season.y);
            #endif
            if (reed) size = .73 + .93*tintSize.w;
            if (fern) size = .55 + .68*tintSize.w;
            if (litter) size = .13 + .21*tintSize.w;
            if (tundra) size = (.35 + .54*tintSize.w)*(1.+.48*smoothstep(18.,30.,limit));
            fade *= 1.-smoothstep(.05,.82,season.x);
            fade *= 1.-.25*smoothstep(.12,.8,-season.z);
        #endif
        #ifndef OUTCROP
            // A narrow walk camera sees a small sector of the disk. Cull
            // whole roots before evaluating the volumetric cloud probes.
            vec2 ndcScale = abs(vec2(projectionMatrix[0][0],projectionMatrix[1][1]));
            float bound = 2.1*size;
            #ifdef SWARD
                if(drift) bound *= 2.4;
            #endif
            if (any(greaterThan((abs(eye.xy)-bound)*ndcScale,vec2(bound-eye.z)))) {
                gl_Position = vec4(2.,2.,2.,1.);
                return;
            }
            vec2 gradient = .5 * slopeRotation.xy;
        #endif
        vec3 groundNormal = normalize(vec3(-gradient,1.));
        float incidence = dot(groundNormal,coverSun);
        float cloud = 1.;
        if (atlasDayNight>.5 && sunColor.r>.001 && rangeFactor>.6){
            cloud = atlasCanopyLight(patchAnchor+root,east*coverSun.x+north*coverSun.y+up*coverSun.z);
        }
        vec3 offset;
        #ifdef CONTACT
            // Ellipse from the root to the projected tip. At a grazing
            // angle shorten the penumbra before the tangent plane diverges.
            vec2 along = -coverSun.xy;
            float run = length(along);
            along = run < .001 ? vec2(1.,0.) : along / run;
            float direct = smoothstep(.0,.24,incidence) * sunColor.r * cloud;
            #ifdef STONE
                float width = size * 1.14;
                float height = size * .68;
            #else
                float width = size * .41;
                float height = size * (litter ? .04 : fern ? .27 : .53);
                if (reed) width *= .46;
                if (tundra) {
                    width = size*.82;
                    height = size*(heather ? .32 : .11);
                }
            #endif
            float shift = min(1.6*size, .5*height*run/max(.16,incidence)) * direct;
            vec2 q = along*(shift+(width+shift)*position.x)
                   + vec2(-along.y,along.x)*(width*position.y);
            q *= fade;
            offset = east*q.x + north*q.y + up*(dot(gradient,q)+.003+.026*size);
            footprint = position.xy;
            opacity = fade * (.16+.21*direct) * (1.-.88*season.x);
            #ifdef SWARD
                opacity *= .42;
            #endif
            #ifdef OUTCROP
                opacity = fade * (.36+.38*direct);
            #endif
        #else
            vec2 cs = slopeRotation.zw;
            vec2 p = mat2(cs.x,cs.y,-cs.y,cs.x)*position.xz;
            vec3 albedo = tintSize.rgb;
            #ifdef STONE
                #ifdef OUTCROP
                    if (scrub) {
                        albedo = mix(albedo,vec3(.25,.15,.037),max(0.,-season.y)*.82);
                        albedo *= 1.+.31*season.y+.16*season.z;
                    }
                    float crag = sin(dot(position,vec3(4.7,2.6,3.2))+cs.x*11.);
                    p *= 1.+(scrub?.30:.16)*crag;
                    p.y *= .82+.26*cs.y;
                    float h = position.y*(.95+.31*cs.x) + dot(gradient,p)*.62;
                    if (scrub) {
                        p = mat2(cs.x,cs.y,-cs.y,cs.x)*position.xz;
                        p.y *= .90+.16*cs.y;
                        h = position.y*(.91+.28*cs.x) + .33*dot(gradient,p);
                        p += .21*breeze(root/metre,cs.x)*smoothstep(.0,1.,h);
                    }
                    mineral = vec4(p,h, scrub ? -1. : 1.+cs.y);
                    tint = mix(albedo,vec3(.78,.83,.92),season.x*smoothstep(-.24,.68,position.y));
                    tint *= .54+.52*smoothstep(-.16,.65,position.y);
                    if (scrub) tint *= mix(vec3(.38,.54,.41),vec3(1.61,1.47,.78),smoothstep(.02,1.1,position.y));
                #else
                    tint = mix(albedo,vec3(.77,.81,.85),season.x);
                    tint *= .74+.26*smoothstep(-.18,.48,position.y);
                    float h = position.y - .09;
                #endif
                sunEye = mat3(modelViewMatrix)*(east*coverSun.x+north*coverSun.y+up*coverSun.z)*cloud;
            #else
                #ifdef SPIKE
                // A plume uses the host tuft's tall-grass tag. The same
                // height gives a floret's base and the stalk identical wind.
                mat2 rotate = mat2(cs.x,cs.y,-cs.y,cs.x);
                vec3 spike = tall ? plume : position;
                float h = spike.y;
                float flex = max(h,0.);
                vec2 wind = breeze(root/metre,cs.x);
                p = rotate*spike.xz*(.96+.22*cs.x) + wind*flex*flex*(tall ? .85 : .56);
                h -= .38*dot(wind,wind)*flex;
                float ridge = length(bloomPart);
                float crown = smoothstep(.02,.56,ridge);
                vec3 stalk = mix(vec3(.109,.228,.024),vec3(.38,.21,.044),max(0.,-season.y));
                vec3 edge = tall ? vec3(.96,.76,.37) : vec3(.89,.83,.93);
                if (tall) albedo = mix(albedo,vec3(.55,.29,.059),.65*max(0.,-season.y));
                albedo = mix(stalk,mix(albedo,edge,.64*smoothstep(.81,1.12,ridge)),crown);
                vec3 face = normalize(vec3(rotate*bloomPart,.42));
                vec3 lightDir = mat3(modelViewMatrix)*(east*coverSun.x+north*coverSun.y+up*coverSun.z);
                float rim = smoothstep(.54,.99,dot(eye,lightDir)/max(.01,sqrt(distance2)));
                float direct = .18+.36*max(0.,incidence)+.52*max(0.,dot(face,coverSun))
                             + rim*ridge*(tall ? .66 : .35);
                tint = albedo*(skyFill+sunColor*cloud*direct)*(.43+.55*flex+.18*ridge);
                #elif defined(BLOSSOM)
                float bloom = bloomPart.y;
                float h = position.y + dot(gradient,p)*(1.-smoothstep(0.,.5,bloom));
                vec3 petal = bloomPart.x < .5 ? vec3(.12,.29,.028)
                           : bloomPart.x < 1.5 ? vec3(.98,.40,.024) : albedo;
                petal *= .52+.64*bloom;
                sunEye = mat3(modelViewMatrix)*(east*coverSun.x+north*coverSun.y+up*coverSun.z);
                bloomDirect = petal*sunColor*cloud;
                tint = petal*skyFill + bloomDirect*(.19+.34*max(0.,incidence));
                p += breeze(root/metre,cs.x)*bloom*bloom;
                #elif defined(SWARD)
                // Each station shares a centre. Fold the sides down from the
                // vein and twist the planes independently along the petiole.
                float t=leafPart.x, side=leafPart.y, edge=abs(side);
                float lengthXZ=length(p);
                vec2 axis=p/max(.001,lengthXZ), tangent=vec2(-axis.y,axis.x);
                float curl=(leafPart.z-.77)*.53+cs.y*.13;
                float bladeWidth=leafPart.z*(fern ? .116 : drift ? .082 : .025);
                float width=bladeWidth*(1.-t)*(.29+t*(fern ? 3.98 : 2.49));
                float span = fern ? 1.24 : drift ? 2.25 : tall ? .79 : 1.;
                vec2 baseOffset=p*(fern ? .12 : .25);
                p = baseOffset+p*span*t*(.34+t*.72) + tangent*side*width;
                float h = fern ? position.y*t*(1.98-t*1.65) : position.y*t*(1.21-.21*t);
                h += dot(gradient,baseOffset)-.09*(1.-t)+width*(side*curl*t-.28*edge);
                tuftEdge=vec3(0.);
                if (drift) {
                    // One distant root supports seven overlapping, curved
                    // sheaves. Spread the bases on the slope rather than
                    // scaling a single spike as it recedes.
                    float range=sqrt(distance2);
                    float spread=.32+.38*smoothstep(6.,28.,range)
                        +.57*smoothstep(24.,72.,range)+.75*smoothstep(60.,146.,range);
                    float breadth=spread*(.68+.23*leafPart.z);
                    float fan=(.21+1.87*lengthXZ)*spread;
                    p=axis*(fan+.26*t*t-.23*edge*breadth)+
                        tangent*(side*breadth*(1.-.12*t)+.24*t*t*curl);
                    h=dot(gradient,p)-.19+t*(.51+.73*position.y)-.15*t*edge;
                    tuftEdge=vec3(side*(7.+spread*13.)+cs.x*39.,t,1.);
                }
                vec2 wind=breeze(root/metre,cs.x);
                p += wind*t*t*(fern ? .39 : .96);
                h -= .36*dot(wind,wind)*t;
                vec3 normal=normalize(vec3(axis*(fern ? t*2.8-1.6 : -.84+.4*t)+
                    tangent*(.31*side-curl*t),fern ? .74 : lengthXZ*(.25+t)));
                float face=dot(coverSun,normal);
                float direct=.38*max(0.,incidence)+.69*max(0.,face)+.45*max(0.,-face);
                albedo=mix(albedo,vec3(.39,.222,.061),.84*max(0.,-season.y));
                albedo=mix(albedo,vec3(.094,.303,.029),.48*max(0.,season.y));
                tint=albedo*(skyFill+.96*sunColor*cloud*direct)*(.37+.99*t);
                tint *= mix(vec3(1.17,1.15,1.),vec3(.88,.91,.83),edge);
                tint *= mix(vec3(1.),tall ? vec3(1.59,1.27,.87) : vec3(1.17,1.07,.94),t*t);
                if(drift) tint=albedo*(skyFill+sunColor*cloud*(.18+.69*max(0.,incidence)+.21*abs(face)))*
                    mix(vec3(.43,.48,.38),vec3(1.42,1.32,1.04),t);
                #else
                float h;
                if (tundra) {
                    p = mat2(cs.x,cs.y,-cs.y,cs.x)*heath.xz;
                    float crown = smoothstep(-.04,.42,heath.y);
                    if (heather) {
                        p += .24*breeze(root/metre,cs.x)*crown;
                        albedo = mix(albedo,vec3(.70,.19,.36),smoothstep(.38,.85,heath.w)
                            *(1.-smoothstep(.1,.63,-season.y)));
                    } else {
                        albedo = mix(albedo,vec3(.57,.56,.31),.48*heath.w);
                    }
                    h = dot(gradient,p) + heath.y*(heather ? .95 : .36);
                    float light = max(.0, dot(coverSun,normalize(groundNormal+vec3(p*.86,0.))));
                    tint = albedo*(skyFill+.94*sunColor*light*cloud)*(.49+.84*crown);
                    tint *= 1.+.14*season.y-.13*season.z;
                } else {
                    if (!litter) {
                        albedo = mix(albedo,vec3(.38,.23,.058),max(0.,-season.y)*.87);
                        albedo = mix(albedo,vec3(.11,.33,.035),max(0.,season.y)*.67);
                    } else {
                        albedo *= .87 - .27*season.z;
                    }
                    float tip = smoothstep(-.03,.89,position.y);
                    if (fern) {
                        p = mat2(cs.x,cs.y,-cs.y,cs.x)*frond.xz;
                        tip = smoothstep(.04,.68,length(p));
                    }
                    if (reed) {
                        p = mat2(cs.x,cs.y,-cs.y,cs.x)*rush.xz;
                        tip = smoothstep(-.03,.89,rush.y);
                    }
                    // Face and back lighting vary across blades. Keep roots
                    // shaded under neutral light as well as at midday.
                    vec3 blade = normalize(vec3(-p,.04+.33*tip));
                    float face = dot(coverSun,blade);
                    float direct = .46*max(0.,incidence)+.64*max(0.,face)+.36*max(0.,-face);
                    tint = albedo*(skyFill + .94*sunColor*direct*cloud)*(.51+1.01*tip);
                    tint *= mix(vec3(1.),vec3(1.12,1.02,.92),tip);
                    h = position.y + dot(gradient,p)*(1.-tip);
                    if (litter) {
                        p *= vec2(.90,1.23);
                        h = dot(gradient,p) + .026 + .047*tip;
                    } else if (fern) {
                        h = frond.y + dot(gradient,p)*.81;
                        tint *= .8+.2*tip;
                    } else if (reed) {
                        h = rush.y + dot(gradient,p)*(1.-tip);
                        if (rush.w>.5) {
                            tint = mix(vec3(.22,.085,.023),vec3(.57,.34,.083),smoothstep(.84,1.04,rush.y))
                                   *(skyFill+.85*sunColor*direct*cloud);
                        } else tint *= mix(vec3(1.),vec3(1.29,1.10,.94),tip);
                    } else if (tall) {
                        p *= .64;
                        tint = mix(tint,tint*vec3(1.86,1.34,.99),smoothstep(.62,.84,position.y));
                    }
                    if (drift) {
                        p *= 1.72;
                        h = .79*position.y + dot(gradient,p);
                        tint *= mix(vec3(1.),vec3(.96,.82,.92),smoothstep(8.,35.,sqrt(distance2)));
                    }
                    if (!litter) {
                        vec2 wind = breeze(root/metre,cs.x);
                        float flex = fern ? tip : max(0.,reed ? rush.y : position.y);
                        p += wind*flex*flex*(fern ? .44 : 1.);
                        h -= .38*dot(wind,wind)*flex;
                        tint *= .96 + .43*wind.x*tip;
                    }
                }
                #endif
            #endif
            offset = (up*h + east*p.x + north*p.y)*(size*fade) - up*.004;
        #endif
        eye += mat3(modelViewMatrix)*offset;
        #if (defined(STONE) || defined(BLOSSOM)) && !defined(CONTACT)
            eyePoint = eye;
        #endif
        gl_Position = projectionMatrix*vec4(eye*metre,1.);
    }`;

const fragmentShader = `
    #if defined(SWARD) && !defined(CONTACT)
        varying vec3 tuftEdge;
    #endif
    #ifdef CONTACT
        varying vec2 footprint;
        varying float opacity;
    #else
        varying vec3 tint;
        #ifdef BLOSSOM
            varying vec3 eyePoint, sunEye, bloomDirect;
        #endif
        #ifdef STONE
            uniform vec3 sunColor, skyFill;
            varying vec3 eyePoint, sunEye;
            #ifdef OUTCROP
                varying vec4 mineral;
            #endif
        #endif
    #endif
    void main() {
        #ifdef CONTACT
            float f = max(0.,1.-dot(footprint,footprint));
            gl_FragColor = vec4(vec3(0.),opacity*f*f);
        #else
            vec3 color = tint;
            #ifdef BLOSSOM
                vec3 n = normalize(cross(dFdx(eyePoint),dFdy(eyePoint)));
                color += bloomDirect * (.58*abs(dot(n,sunEye)));
            #endif
            #ifdef SWARD
                // Ground-locked blade tips on the outer sheaves, including
                // thin breaks between individual neighbouring stems.
                float tooth=tuftEdge.x+tuftEdge.y*tuftEdge.y*1.37;
                float resolved=1.-smoothstep(.28,1.75,fwidth(tooth));
                if (tuftEdge.z>.5) {
                    float phase=fract(floor(tooth)*.61803399);
                    float point=1.-abs(fract(tooth)-.5)*2.;
                    float crest=.46+.23*phase+.31*point;
                    if(tuftEdge.y>mix(.77,crest,resolved)) discard;
                    color*=1.+resolved*(.28*(phase-.5)+.31*(point-.5));
                }
            #endif
            #ifdef STONE
                vec3 n = normalize(cross(dFdx(eyePoint),dFdy(eyePoint)));
                color *= skyFill + .94*sunColor*max(0.,dot(n,sunEye));
                #ifdef OUTCROP
                    // Body-local striations thin out before a layer spans
                    // less than two pixels. Never seed detail in screen space.
                    float seam = dot(mineral.xyz,vec3(3.,-6.,23.)) + mineral.w*5.;
                    float grain = sin(dot(mineral.xyz,vec3(41.,21.,-6.)));
                    float layer = sin(seam+.84*grain);
                    float resolved = 1.-smoothstep(.7,2.8,fwidth(seam));
                    if (mineral.w<0.) {
                        vec3 leaf = floor(mineral.xyz*21.);
                        float fleck = fract(sin(dot(leaf,vec3(3.57,71.24,27.2)))*831.71);
                        color *= 1.+resolved*(.13*grain+.52*(fleck-.5));
                    } else color *= 1.+resolved*(.085*layer-.19*smoothstep(.77,.98,layer));
                    float haze = smoothstep(32.,1150.,length(eyePoint));
                    color = mix(color,(skyFill+.6*sunColor)*vec3(.17,.33,.64),.10*haze);
                #endif
            #endif
            gl_FragColor = vec4(color,1.);
            #include <colorspace_fragment>
        #endif
    }`;

function patch(spin, uniforms, rock, capacity, outcrop = false, kind = '') {
    const geometry = prototype(rock, outcrop, kind);
    // Reuse all instance attributes for the contact pass. The only extra
    // geometry is one indexed quad per type. 24 bytes per root, down from 28.
    const buffer = new THREE.InstancedInterleavedBuffer(new Float32Array(capacity * 4), 4);
    const tint = new THREE.InstancedBufferAttribute(new Uint8Array(capacity * 4), 4, true);
    const basis = new THREE.InstancedBufferAttribute(new Int8Array(capacity * 4), 4, true);
    const attributes = [buffer, tint, basis];
    const prior = outcrop && new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1);
    if (prior) attributes.push(prior);
    for (const a of attributes) a.setUsage(THREE.DynamicDrawUsage);
    const quad = new THREE.InstancedBufferGeometry();
    quad.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    quad.setIndex([0, 1, 2, 0, 2, 3]);
    const offsets = new THREE.InterleavedBufferAttribute(buffer, 3, 0);
    const ranges = new THREE.InterleavedBufferAttribute(buffer, 1, 3);
    function draw(g, contact) {
        // The first fertile cells can arrive while a barren patch is still
        // displayed. Keep the new draw empty until its staged roots commit.
        g.instanceCount = 0;
        g.setAttribute('rootOffset', offsets);
        g.setAttribute('reachMetres', ranges);
        g.setAttribute('tintSize', tint);
        g.setAttribute('slopeRotation', basis);
        const defines = rock ? { STONE: 1 } : {};
        if (kind === 'sward') defines.SWARD = 1;
        if (kind === 'flowers') defines.BLOSSOM = 1;
        if (kind === 'spikes') defines.SPIKE = 1;
        if (outcrop) {
            g.setAttribute('priorHeight', prior);
            defines.OUTCROP = 1;
        }
        if (contact) defines.CONTACT = 1;
        const material = new THREE.ShaderMaterial({
            uniforms,
            defines,
            vertexShader,
            fragmentShader,
            side: contact ? THREE.FrontSide : THREE.DoubleSide,
            transparent: contact,
            depthWrite: !contact
        });
        const mesh = new THREE.Mesh(g, material);
        mesh.frustumCulled = mesh.visible = false;
        mesh.name =
            (kind ? 'surface-' + kind : outcrop ? 'surface-talus' : rock ? 'surface-gravel' : 'surface-grass') +
            (contact ? '-contact' : '');
        spin.add(mesh);
        return mesh;
    }
    const mesh = draw(geometry, false),
        contact = draw(quad, true);
    const bytes =
        (geometry.attributes.leafPart?.array.byteLength || 0) +
        (geometry.attributes.rush?.array.byteLength || 0) +
        (geometry.attributes.bloomPart?.array.byteLength || 0) +
        (geometry.attributes.plume?.array.byteLength || 0) +
        (geometry.attributes.frond?.array.byteLength || 0) +
        (geometry.attributes.heath?.array.byteLength || 0) +
        attributes.reduce((sum, a) => sum + a.array.byteLength, 0) +
        [geometry, quad].reduce((sum, g) => sum + g.index.array.byteLength + g.attributes.position.array.byteLength, 0);
    // The camera can keep drawing the committed arrays while an incoming
    // patch is filled across several frames. Staging never reaches WebGL.
    let positions = buffer.array,
        colors = tint.array,
        directions = basis.array;
    function begin(staged) {
        count = 0;
        if (staged && positions === buffer.array) {
            positions = new Float32Array(capacity * 4);
            colors = new Uint8Array(capacity * 4);
            directions = new Int8Array(capacity * 4);
        }
    }
    function stagingBytes() {
        return positions === buffer.array ? 0 : positions.byteLength + colors.byteLength + directions.byteLength;
    }
    let count = 0;
    function add(point, color, t, cutoff, gradientX, gradientY, heightDelta = 0, rotation = t * 91) {
        if (count >= capacity) return false;
        const i = count++;
        const k = 4 * i;
        point.toArray(positions, k);
        positions[k + 3] = cutoff;
        colors[k] = Math.round(255 * clamp(color.r, 0, 1));
        colors[k + 1] = Math.round(255 * clamp(color.g, 0, 1));
        colors[k + 2] = Math.round(255 * clamp(color.b, 0, 1));
        colors[k + 3] = Math.round(255 * t);
        if (prior) prior.setX(i, heightDelta);
        const factor = outcrop ? 1 / 1.5 : 2;
        directions[k] = Math.round(127 * clamp(factor * gradientX, -1, 1));
        directions[k + 1] = Math.round(127 * clamp(factor * gradientY, -1, 1));
        directions[k + 2] = Math.round(127 * Math.cos(rotation));
        directions[k + 3] = Math.round(127 * Math.sin(rotation));
        return true;
    }
    function upload(origin) {
        if (positions !== buffer.array && count) {
            buffer.array.set(positions.subarray(0, 4 * count));
            tint.array.set(colors.subarray(0, 4 * count));
            basis.array.set(directions.subarray(0, 4 * count));
        }
        uniforms.patchAnchor.value.copy(origin);
        for (const part of [mesh, contact]) {
            part.position.copy(origin);
            part.geometry.instanceCount = count;
        }
        if (count)
            for (const a of attributes) {
                a.clearUpdateRanges();
                a.addUpdateRange(0, (a === prior ? 1 : 4) * count);
                a.needsUpdate = true;
            }
        count = 0;
    }
    function show(visible, quality) {
        mesh.visible = visible && geometry.instanceCount > 0;
        contact.visible = mesh.visible && quality > 0;
        if (kind === 'spikes') {
            contact.visible = false;
            geometry.setDrawRange(0, geometry.index.count - (2 - quality) * spiralIndices);
        } else if (kind === 'flowers') {
            contact.visible = false;
            geometry.setDrawRange(0, ((1 + quality) * geometry.index.count) / 3);
        } else if (kind === 'sward') geometry.setDrawRange(0, (3 + quality * 2) * bladeIndices);
        else if (!rock) geometry.setDrawRange(0, (8 + quality * 5) * 9);
        if (kind === 'shrubs') geometry.setDrawRange(0, [11, 26, 38][quality] * 36);
    }
    function dispose() {
        for (const part of [mesh, contact]) {
            part.removeFromParent();
            part.geometry.dispose();
            part.material.dispose();
        }
        positions = buffer.array;
        colors = tint.array;
        directions = basis.array;
    }
    return { mesh, contact, bytes, begin, stagingBytes, add, upload, show, dispose };
}

// Reject the complete bilinear water footprint, including the finer river
// raster. Never read the packed outer valley in the second half of map.
function dry(surface, x, y) {
    const { width, rows } = surface.spec;
    const data = surface.pixels || surface.map.image.data;
    const a = 4 * (y * width + x);
    for (let j = 0; j < 4; ++j) {
        const i = a + (j & 1) * 4 + (j >> 1) * 4 * width;
        if (data[i] || data[i + 1] || data[i + 3] !== 255) return false;
    }
    const links = surface.channels?.image;
    return !links || dryChannels(links, width, rows, x, y, 1, 1);
}

// Geographic seed points, independent of the moving regional grids and the
// cube faces. One cluster is a large exposure followed by downhill debris,
// or low shrubs on gentler vegetated ground. Sign of range encodes shrubs.
function createTalus(spin, shared, terrain, habitat, radius, cleared) {
    const center = new THREE.Vector3(),
        anchor = new THREE.Vector3(),
        root = new THREE.Vector3();
    const uniforms = {
        ...shared,
        breezePhase: { value: new THREE.Vector3() },
        patchAnchor: { value: anchor },
        coverFade: { value: 1 },
        priorWeight: { value: 0 }
    };
    const batch = patch(spin, uniforms, true, 3328, true);
    const bushes = patch(spin, uniforms, true, 512, true, 'shrubs');
    const color = new THREE.Color(),
        biome = {},
        shore = {};
    const spacing = 37;
    const lines = Math.round((Math.PI * radius) / spacing);
    let last = '',
        scale = 0,
        builds = 0,
        shrubs = 0;
    let gx, gy;
    function site(surface, x, y) {
        for (let s = surface; s?.relief; s = s.surround) {
            const { stepX, step, width, rows, x0, y0 } = s.spec;
            const u = (x - x0 - terrain.width * Math.round((x - x0) / terrain.width)) / stepX;
            const v = (y - y0) / step;
            if (u < 1 || u >= width - 2 || v < 1 || v >= rows - 2) continue;
            const i = Math.floor(u),
                j = Math.floor(v),
                k = i + width * j;
            if (!dry(s, i, j)) return false;
            if (s.littoral && sampleLittoral(s, u, v, shore) && shore.distance < bareShore(shore)) return false;
            const { elevation: z, dxMeters, dyMeters } = s.relief;
            const a = z[k],
                b = z[k + 1],
                c = z[k + width],
                d = z[k + width + 1];
            if (Math.min(a, b, c, d) <= 0) return false;
            gx = ((b - a) * (1 - (v - j)) + (d - c) * (v - j)) / dxMeters;
            gy = ((a - c) * (1 - (u - i)) + (b - d) * (u - i)) / dyMeters;
            return true;
        }
        return false;
    }
    function build(nadir, surface, previous) {
        builds++;
        shrubs = 0;
        last = surface.key;
        center.copy(nadir);
        anchor.copy(nadir).multiplyScalar(1 + scale * surface.height(...nadir));
        const cy = (0.5 - Math.asin(nadir.y) / Math.PI) * lines;
        const lon = 0.5 + Math.atan2(-nadir.z, nadir.x) / tau;
        const range = 1110;
        const span = Math.ceil(range / spacing) + 1;
        for (let j = Math.floor(cy) - span; j <= Math.floor(cy) + span; j++) {
            const cols = Math.round(2 * lines * Math.sin((Math.PI * (j + 0.5)) / lines));
            if (cols < 1) continue;
            const cx = lon * cols;
            for (let i = Math.floor(cx) - span; i <= Math.floor(cx) + span; i++) {
                let seed = Math.imul(((i % cols) + cols) % cols, 73856093) ^ Math.imul(j, 19349663) ^ terrain.seed;
                seed = Math.imul(seed ^ (seed >>> 16), 0x7feb352d);
                seed = Math.imul(seed ^ (seed >>> 15), 0x846ca68b);
                seed = (seed ^ (seed >>> 16)) >>> 0;
                const px = i + 0.06 + (0.88 * (seed & 255)) / 255,
                    py = j + 0.06 + (0.88 * ((seed >>> 8) & 255)) / 255;
                const dist2 = ((px - cx) ** 2 + (py - cy) ** 2) * spacing * spacing;
                if (dist2 > range * range) continue;
                const x = ((px / cols + 1) % 1) * terrain.width,
                    y = (py / lines) * terrain.height;
                if (!site(surface, x, y)) continue;
                const slope = Math.sqrt(gx * gx + gy * gy);
                if (slope > 1.55) continue;
                habitat.sample(0, 0, 0, biome, x, y);
                // The broad ice-cap category also covers exposed mountain
                // walls. Leave the glacier floor clear but retain steep rock.
                if (biome.id === 255 || (biome.id === 0 && slope < 0.34)) continue;
                const bare = biome.id === 12 ? 0.55 : biome.arid * 0.35;
                const rubble = smoothstep(slope, 0.1, 0.58);
                const shrub = (seed >>> 24) / 255 > 0.06 + bare + 0.72 * rubble;
                if (
                    shrub &&
                    (biome.id === 0 ||
                        dist2 > 435 ** 2 ||
                        ((seed >>> 16) & 255) / 255 > biome.vegetation * (1 - 0.58 * biome.forest) * (1 - rubble))
                )
                    continue;
                const size = shrub
                    ? 0.65 + (1.6 * ((seed >>> 8) & 127)) / 127
                    : 1.35 + (1.7 + 3.8 * rubble) * (((seed >>> 16) & 255) / 255) ** 1.6;
                const downhill = Math.atan2(-gy, -gx);
                const pieces = 2 + ((seed >>> 13) & 3) + (shrub ? 1 : 0);
                for (let k = 0; k < pieces; k++) {
                    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
                    const angle = downhill + ((seed & 255) / 255 - 0.5) * (shrub ? tau : 2.25);
                    const offset = k ? size * (1.15 + 0.84 * k) : 0;
                    const sx =
                        (x + terrain.width + ((Math.cos(angle) * offset) / spacing / cols) * terrain.width) %
                        terrain.width;
                    const sy = y - ((Math.sin(angle) * offset) / spacing / lines) * terrain.height;
                    const r = k ? (size * (0.21 + (0.47 * ((seed >>> 16) & 255)) / 255)) / Math.sqrt(k) : size;
                    const cutoff = shrub ? Math.min(325, 170 * r) : Math.min(980, 205 * r);
                    if (dist2 > (cutoff + 115) ** 2 || (k && !site(surface, sx, sy))) continue;
                    // A fan can cross the entire road even when its centre is well clear.
                    if (cleared?.(sx, sy, Math.min(7, r * 1.15))) continue;
                    const lambda = tau * (sx / terrain.width - 0.5),
                        phi = Math.PI * (0.5 - sy / terrain.height);
                    const c = Math.cos(phi);
                    root.set(c * Math.cos(lambda), Math.sin(phi), -c * Math.sin(lambda));
                    const height = surface.height(root.x, root.y, root.z, sx, sy);
                    if (!(height > 0)) continue;
                    const prior = previous ? (previous.height(root.x, root.y, root.z, sx, sy) - height) * scale : 0;
                    if (shrub) color.setRGB(0.074 + 0.062 * biome.arid, 0.172, 0.026);
                    else color.setRGB(0.255 + 0.055 * biome.arid, 0.245 + 0.025 * biome.arid, 0.24 + 0.034 * bare);
                    color.multiplyScalar(0.51 + (0.77 * (seed >>> 24)) / 255);
                    root.multiplyScalar(1 + height * scale).sub(anchor);
                    const accepted = (shrub ? bushes : batch).add(
                        root,
                        color,
                        Math.max(0, (r - 0.3) / 6.8),
                        shrub ? -cutoff : cutoff,
                        clamp(gx * scale * radius, -1.5, 1.5),
                        clamp(gy * scale * radius, -1.5, 1.5),
                        prior,
                        angle + ((seed >>> 8) & 255) * 0.031
                    );
                    if (shrub && accepted) shrubs++;
                }
            }
        }
        anchorWind(uniforms.breezePhase.value, anchor, radius);
        batch.upload(anchor);
        bushes.upload(anchor);
    }
    function reset() {
        last = '';
        batch.show(false, 0);
        bushes.show(false, 0);
    }
    function update(nadir, metres, regions, vertical, quality) {
        const s = regions.current;
        if (metres >= 850 || !s.relief || Math.abs(nadir.y) > 0.9998 || (regions.previous && !regions.previous.height))
            return reset();
        const moved =
            last !== s.key || scale !== vertical || center.distanceToSquared(nadir) * radius * radius > 86 ** 2;
        if (moved) {
            scale = vertical;
            build(nadir, s, regions.previous);
        }
        uniforms.priorWeight.value = regions.previous ? 1 - regions.fraction : 0;
        uniforms.coverFade.value = 1 - smoothstep(metres, 535, 850);
        batch.show(true, quality);
        bushes.show(true, quality);
        return moved;
    }
    return {
        ...batch,
        update,
        reset,
        bytes: batch.bytes + bushes.bytes,
        dispose() {
            batch.dispose();
            bushes.dispose();
        },
        stats: () => ({ builds, shrubs: bushes.mesh.visible ? shrubs : 0, shadow: bushes.contact.visible })
    };
}

export function createGroundCover({ celestial, terrain, field, camera, habitat, cleared }) {
    const radius = terrain.radiusKm * 1000;
    const up = new THREE.Vector3(),
        east = new THREE.Vector3(),
        north = new THREE.Vector3();
    const time = celestial.terrainUniforms;
    const season = new THREE.Vector3(),
        fade = { value: 1 };
    const inverse = new THREE.Quaternion(),
        direction = new THREE.Vector3(),
        neutral = new THREE.Vector3();
    const uniforms = {
        ...time,
        atlasBreeze: { value: 0 },
        breezePhase: { value: new THREE.Vector3() },
        patchAnchor: { value: new THREE.Vector3() },
        coverSun: { value: new THREE.Vector3() },
        skyFill: { value: new THREE.Vector3() },
        sunColor: { value: new THREE.Vector3() },
        rangeFactor: { value: 1 },
        up: { value: up },
        east: { value: east },
        north: { value: north },
        metre: { value: 1 / radius },
        season: { value: season },
        coverFade: fade
    };
    const grass = patch(celestial.spin, uniforms, false, habitat?.available ? 14592 : 6400);
    // The denser stratum is optional. Barren, glaciated and tundra scenes
    // keep the original allocation. All three passes use the same anchor.
    let sward;
    function prepareSward() {
        sward = patch(celestial.spin, uniforms, false, 65536, false, 'sward');
        sward.begin(!!camera);
    }
    const blooms = patch(celestial.spin, uniforms, false, 1024, false, 'flowers');
    let spires;
    function prepareSpires() {
        spires = patch(celestial.spin, uniforms, false, 1536, false, 'spikes');
        spires.begin(!!camera);
    }
    const stones = patch(celestial.spin, uniforms, true, 1024);
    const talus = habitat?.available ? createTalus(celestial.spin, uniforms, terrain, habitat, radius, cleared) : null;
    const origin = new THREE.Vector3(),
        point = new THREE.Vector3(),
        color = new THREE.Color();
    const rgba = new Uint8Array(4),
        sample = {},
        blade = new THREE.Color(),
        shore = {};
    let key = '',
        lastScale = 0,
        sampledAt = NaN,
        builds = 0,
        disposed = false;
    let state = 0;
    let pending = null;
    let forms = new Uint32Array(10);
    let undergrowth = new Uint32Array(8);
    const ground = new THREE.Color();
    function orient(nadir) {
        up.copy(nadir);
        east.set(up.z, 0, -up.x).normalize();
        north.crossVectors(up, east);
    }
    function random() {
        state = (Math.imul(1664525, state) + 1013904223) | 0;
        return (state >>> 0) / 4294967296;
    }
    function build(nadir, surface, scale, dx, dy) {
        grass.begin(!!camera);
        sward?.begin(!!camera);
        blooms.begin(!!camera);
        spires?.begin(!!camera);
        stones.begin(!!camera);
        const counts = new Uint32Array(10);
        const extra = new Uint32Array(8);
        const center = nadir.clone();
        origin.copy(center).multiplyScalar(1 + scale * surface.height(center.x, center.y, center.z));
        const { x0, y0, width, rows, step, stepX } = surface.spec;
        const [u, v] = surface.uv(center.x, center.y, center.z);
        const cx = u * width - 0.5,
            cy = v * rows - 0.5;
        const startX = Math.max(1, Math.floor(cx - reach / dx)),
            stopX = Math.min(width - 2, cx + reach / dx);
        const startY = Math.max(1, Math.floor(cy - reach / dy)),
            stopY = Math.min(rows - 2, cy + reach / dy);
        function direction(x, y) {
            const lon = tau * ((x0 + x * stepX) / terrain.width - 0.5);
            const lat = Math.PI * (0.5 - (y0 + y * step) / terrain.height);
            const c = Math.cos(lat);
            return point.set(c * Math.cos(lon), Math.sin(lat), -c * Math.sin(lon));
        }
        // The neighbourhood repeats each corner up to four times. Sample
        // each once using the known grid coordinates, including the apron.
        const stride = Math.max(0, Math.ceil(stopX) - startX + 1);
        const corners = new Float64Array(stride * Math.max(0, Math.ceil(stopY) - startY + 1)).fill(NaN);
        function height(x, y) {
            const k = (y - startY) * stride + x - startX;
            if (!Number.isNaN(corners[k])) return corners[k];
            direction(x, y);
            return (corners[k] = surface.height(point.x, point.y, point.z, x0 + x * stepX, y0 + y * step));
        }
        // Only the cursor and corner cache survive between slices. The
        // seed stream restarts for every cell, independent of frame timing.
        let x = startX,
            y = startY;
        function advance(deadline) {
            let cells = 0;
            while (y < stopY) {
                // The number of seeds depends on the cell's area, never on the
                // latitude of the observer inside it.
                const lat = Math.PI * (0.5 - (y0 + (y + 0.5) * step) / terrain.height);
                const cellWidth = (stepX * tau * radius * Math.cos(lat)) / terrain.width;
                for (; x < stopX; x++) {
                    if (deadline !== Infinity && (++cells & 3) === 0 && (cells > 1800 || performance.now() >= deadline))
                        return false;
                    const radial = Math.hypot((x + 0.5 - cx) * dx, (y + 0.5 - cy) * dy) - 0.5 * (dx + dy);
                    if (radial > reach || (radial > nearReach && !habitat?.available)) continue;
                    if (!dry(surface, x, y)) continue;
                    const bare =
                        surface.littoral &&
                        sampleLittoral(surface, x + 0.5, y + 0.5, shore) &&
                        shore.distance < bareShore(shore);
                    const a = height(x, y),
                        b = height(x + 1, y),
                        c = height(x, y + 1),
                        d = height(x + 1, y + 1);
                    const slope =
                        radius *
                        scale *
                        Math.hypot(
                            Math.max(Math.abs(a - b), Math.abs(c - d)) / cellWidth,
                            Math.max(Math.abs(a - c), Math.abs(b - d)) / dy
                        );
                    if (slope > 0.84 || Math.min(a, b, c, d) <= 0) continue;
                    direction(x + 0.5, y + 0.5);
                    field.paint(point.x, point.y, point.z, rgba, 0, 0.25);
                    if (rgba[3] !== 255 || rgba[2] > 184) continue;
                    let green = clamp((rgba[1] - 0.6 * rgba[0] - 0.4 * rgba[2] + 6) / 22, 0, 1);
                    const biome = habitat?.available ? habitat.sample(point.x, point.y, point.z, sample) : null;
                    if (biome) {
                        green *= (1 - biome.arid) * (1 - biome.forest * 0.57) * (1 - biome.tundra * 0.6);
                        if (biome.id === 0 || biome.id === 255) green = 0;
                    }
                    // Seed the simulation cell, never its index in a moving window.
                    const ix = (Math.round(x0 / stepX) + x) % (terrain.width / stepX);
                    const iy = Math.round(y0 / step) + y;
                    state = Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ terrain.seed;
                    state = Math.imul(state ^ (state >>> 16), 0x7feb352d);
                    // Earth-fixed pockets of shade break up uniform per-cell scatter.
                    const patch =
                        Math.sin((point.x * 0.71 + point.z * 0.43) * radius + terrain.seed) *
                        Math.cos((point.y * 0.83 - point.z * 0.67) * radius);
                    const canopy = biome?.forest || 0;
                    const damp =
                        (green > 0.12 || biome?.vegetation > 0.25) &&
                        slope < 0.24 &&
                        x > 2 &&
                        y > 2 &&
                        x + 3 < width &&
                        y + 3 < rows &&
                        (!dry(surface, x - 2, y) ||
                            !dry(surface, x + 2, y) ||
                            !dry(surface, x, y - 2) ||
                            !dry(surface, x, y + 2));
                    // Annual vegetation also seeds grass through the yellow and
                    // dry parts of a meadow. Seasonal colour stays in the shader.
                    const jungle = biome?.jungle || 0;
                    const amber = biome?.savanna || 0;
                    const meadow = biome?.id === 3 || biome?.id === 14 || biome?.id === 12;
                    const lush =
                        !!biome && biome.id !== 255 && biome.id !== 0 && (meadow || amber > 0.18 || canopy > 0.16);
                    const openGrass = lush && (meadow || amber > 0.18) && !damp && canopy < 0.55;
                    const tundra = biome?.id === 1;
                    const annual = tundra ? 0.55 + 0.25 * biome.vegetation : lush ? 0.47 + 0.53 * biome.vegetation : 0;
                    const density = clamp(
                        (Math.max(green, annual) + canopy * 0.36 + (damp ? 0.24 : 0)) *
                            (1 - smoothstep(slope, 0.29, 0.82)) *
                            (0.91 + 0.21 * random() + 0.24 * patch),
                        0,
                        1
                    );
                    const attempts = Math.floor((tundra ? 11 : lush ? 24 : 7) * cellWidth * dy + random());
                    const drift = Math.sin((point.x * 0.37 - point.y * 0.49 + point.z * 0.53) * radius + terrain.seed);
                    blade.setRGB(
                        0.136 + 0.032 * patch - 0.061 * jungle + 0.31 * amber,
                        0.235 + 0.046 * patch + 0.075 * amber,
                        0.047 + 0.04 * amber
                    );
                    // A sparse layer of wider tufts bridges individual blades and
                    // ground shading. Consume independent deterministic seeds.
                    const distant =
                        tundra || lush ? Math.floor(cellWidth * dy * (tundra ? 0.66 : 0.34) + (state & 255) / 256) : 0;
                    const near = radial <= nearReach ? attempts : 0;
                    // A second, independent sequence adds 64 roots per square
                    // metre to the original 24. Use a much sparser meadow at
                    // distance, with individual fades out to 156 metres.
                    const fertile = lush && !tundra && !bare;
                    const seeds =
                        fertile && radial <= nearReach ? Math.floor(cellWidth * dy * 64 + (state & 255) / 256) : 0;
                    // Generate longest-lived tufts first, stratifying the random
                    // range inside a cell. For a moving eye only the hidden
                    // suffix can be skipped. The overlap stays byte-identical.
                    const fill = radial <= 9 ? seeds : seeds - Math.floor(seeds * Math.pow((radial - 9) / 20, 0.25));
                    const swath = fertile
                        ? Math.floor(cellWidth * dy * (1.29 - 0.66 * jungle) + ((state >>> 16) & 255) / 256)
                        : 0;
                    ground.setRGB(rgba[0] / 255, rgba[1] / 255, rgba[2] / 255, THREE.SRGBColorSpace);
                    const cellSeed = state;
                    state ^= 0x632be59b;
                    for (let i = -distant; i < near + fill + swath; i++) {
                        if (i === 0) state = cellSeed;
                        if (i === near) state = cellSeed ^ 0x29fd5ec1;
                        if (i === near + fill) state = cellSeed ^ 0x417b8fa3;
                        const baseLayer = i >= near;
                        const broad = i < 0 || i >= near + fill;
                        const tx = 0.03 + 0.94 * random(),
                            ty = 0.03 + 0.94 * random(),
                            chance = random(),
                            size = random(),
                            shade = random();
                        const stone =
                            !baseLayer &&
                            !broad &&
                            chance < (0.025 + 0.105 * (1 - green) + 0.13 * slope) * (0.68 - 0.2 * canopy);
                        if (!stone && (bare || chance > density)) continue;
                        // Assign each root a persistent falloff. Leave three metres
                        // of overlap beyond the farthest possible contribution.
                        const jitter = ((state >>> 8) & 255) / 255;
                        const band = baseLayer && !broad ? 1 - (i - near + jitter) / seeds : jitter;
                        const cutoff = baseLayer
                            ? broad
                                ? 31 + (damp ? 16 : 125) * band ** 4
                                : 6 + 20 * band ** 4
                            : broad
                              ? 23 + 37 * band
                              : stone
                                ? 4 + band * 7
                                : lush && !tundra
                                  ? 4 + 22 * band ** 4
                                  : 6 + band * 12;
                        const limit = cutoff + 3;
                        if (radial > limit) continue;
                        // Reject outside candidates before the road graph lookup.
                        if (((x + tx - cx) * dx) ** 2 + ((y + ty - cy) * dy) ** 2 > (limit + 0.1) ** 2) continue;
                        direction(x + tx, y + ty);
                        if (point.distanceToSquared(center) * radius * radius > limit * limit) continue;
                        const pad = stone ? 0.12 : broad ? (baseLayer ? 1.27 + 0.019 * cutoff : 1.23) : 0.81;
                        if (cleared?.(x0 + (x + tx) * stepX, y0 + (y + ty) * step, pad)) continue;
                        const h = surface.height(
                            point.x,
                            point.y,
                            point.z,
                            x0 + (x + tx) * stepX,
                            y0 + (y + ty) * step
                        );
                        if (!(h > 0)) continue;
                        point.multiplyScalar(1 + scale * h).sub(origin);
                        if (stone) color.setRGB(0.24, 0.218, 0.195).multiplyScalar(0.46 + 0.95 * shade);
                        else
                            color
                                .copy(ground)
                                .lerp(blade, lush ? 0.71 + 0.19 * shade : 0.35 + 0.22 * shade)
                                .multiplyScalar(0.56 + 0.84 * shade);
                        const gx = (radius * scale * ((b - a) * (1 - ty) + (d - c) * ty)) / cellWidth;
                        const gy = (radius * scale * ((a - c) * (1 - tx) + (b - d) * tx)) / dy;
                        if (stone) {
                            stones.add(point, color, size, cutoff, gx, gy);
                            continue;
                        }
                        const group = (Math.imul(state, 0x7feb352d) >>> 0) / 4294967296;
                        if (baseLayer) {
                            if (!sward) prepareSward();
                            let form = 0;
                            if (broad) form = 5;
                            else if (group < canopy * (0.43 + 0.31 * jungle - 0.09 * patch)) {
                                form = 2;
                                color.setRGB(0.063, 0.189, 0.039).multiplyScalar(0.68 + 0.71 * shade);
                            } else if (group > 0.84 - 0.12 * amber - 0.09 * patch - (damp ? 0.19 : 0)) {
                                form = 4;
                            }
                            if (sward.add(point, color, size, broad ? -cutoff : cutoff + 32 * form, gx, gy))
                                extra[form]++;
                            continue;
                        }
                        if (tundra) {
                            // Earth-fixed colour drifts group nearby crowns, with
                            // scattered outliers feathering the edges of a patch.
                            const heather = group < 0.19 + 0.23 * patch + 0.13 * drift;
                            const tone = drift + 0.48 * patch + 0.36 * (group - 0.5);
                            if (heather) color.setRGB(0.215, 0.064, 0.035);
                            else if (tone < -0.59) color.setRGB(0.37, 0.405, 0.24);
                            else if (tone > 0.68) color.setRGB(0.32, 0.166, 0.044);
                            else if (patch > 0.14) color.setRGB(0.187, 0.224, 0.038);
                            else color.setRGB(0.078, 0.144, 0.049);
                            color.multiplyScalar(0.65 + 0.67 * shade);
                            if (grass.add(point, color, size, cutoff + (heather ? 256 : 192), gx, gy))
                                counts[heather ? 7 : 6]++;
                            continue;
                        }
                        if (broad) {
                            if (grass.add(point, color, size, -cutoff, gx, gy)) counts[5]++;
                            continue;
                        }
                        let form = 0;
                        if (damp && group < 0.63 + 0.3 * patch) {
                            form = 3;
                            color.setRGB(0.19, 0.265, 0.047).multiplyScalar(0.68 + 0.54 * shade);
                        } else if (group < canopy * (0.18 - 0.08 * patch - 0.11 * jungle)) {
                            form = 1;
                            color.setRGB(0.31, 0.138, 0.035).multiplyScalar(0.45 + 0.77 * shade);
                        } else if (group < canopy * (0.55 + 0.13 * patch + 0.23 * jungle)) {
                            form = 2;
                            color.setRGB(0.059, 0.183, 0.046).multiplyScalar(0.67 + 0.74 * shade);
                        } else if (lush && group > 0.83 - 0.09 * patch - 0.13 * amber) {
                            form = 4;
                        }
                        if (!grass.add(point, color, size, cutoff + 32 * form, gx, gy)) continue;
                        counts[form]++;
                        // Keep a flower group on its validated host root. Colour
                        // drifts cover several metres and follow the same season.
                        const pollen = (state & 255) / 255;
                        if (
                            lush &&
                            form !== 1 &&
                            form !== 3 &&
                            pollen < (0.042 + 0.081 * Math.max(0, drift)) * (1 - 0.64 * amber)
                        ) {
                            if (patch > 0.46) color.setRGB(0.39, 0.25, 0.99);
                            else if (patch < -0.25 || amber > 0.45) color.setRGB(1, 0.62, 0.037);
                            else if (drift < -0.72) color.setRGB(0.95, 0.16, 0.21);
                            else color.setRGB(0.97, 0.96, 0.89);
                            blooms.add(point, color, size, cutoff, gx, gy);
                        } else if (openGrass && (form === 0 || form === 4)) {
                            // Reuse a validated root and its fade. Sample a
                            // different byte without consuming any new seeds.
                            const plume = form === 4;
                            const probability = plume
                                ? 0.09 + 0.13 * amber + 0.16 * Math.max(0, patch)
                                : meadow
                                  ? (0.011 + 0.049 * Math.max(0, -drift)) * (1 - canopy)
                                  : 0;
                            if (((state >>> 16) & 255) / 256 >= probability) continue;
                            if (!spires) prepareSpires();
                            if (plume) color.setRGB(0.51 + 0.21 * amber, 0.38 + 0.11 * amber, 0.107);
                            else if (patch > 0.21) color.setRGB(0.53, 0.087, 0.23);
                            else if (patch < -0.33) color.setRGB(0.103, 0.194, 0.61);
                            else color.setRGB(0.264, 0.11, 0.58);
                            color.multiplyScalar(0.72 + 0.57 * shade);
                            if (spires.add(point, color, size, cutoff + 32 * form, gx, gy)) counts[plume ? 8 : 9]++;
                        }
                    }
                }
                y++;
                x = startX;
            }
            // Publish one coherent generation, including the light basis, wind
            // anchor and diagnostics, only after every layer has finished.
            forms = counts;
            undergrowth = extra;
            ++builds;
            sampledAt = NaN;
            key = surface.key;
            lastScale = scale;
            orient(center);
            anchorWind(uniforms.breezePhase.value, origin, radius);
            blooms.upload(origin);
            spires?.upload(origin);
            grass.upload(origin);
            sward?.upload(origin);
            stones.upload(origin);
            return true;
        }
        return { advance, surface, center, scale };
    }
    function clearGrass() {
        pending = null;
        grass.show(false, 0);
        sward?.show(false, 0);
        blooms.show(false, 0);
        spires?.show(false, 0);
        stones.show(false, 0);
        key = '';
    }
    function reset() {
        clearGrass();
        talus?.reset();
    }
    function lighting(sunVisibility) {
        celestial.spin.getWorldQuaternion(inverse).invert();
        const sun = uniforms.coverSun.value;
        const direct = uniforms.sunColor.value;
        const sky = uniforms.skyFill.value;
        const dayNight = time.atlasDayNight?.value > 0.5;
        const light = dayNight ? time.atlasStarPosition.value : neutral.set(-0.65, 0.75, 0.1);
        if (!dayNight && camera) light.applyQuaternion(camera.quaternion);
        direction.copy(light).normalize().applyQuaternion(inverse);
        sun.set(direction.dot(east), direction.dot(north), direction.dot(up));
        if (!dayNight) {
            sun.z = Math.max(0.62, sun.z);
            sun.normalize();
            direct.setScalar(0.92);
            sky.setScalar(0.32);
            return;
        }
        const noon = smoothstep(sun.z, 0.0, 0.28);
        direct.set(1, 0.43 + 0.545 * noon, 0.2 + 0.74 * noon);
        direct.multiplyScalar(smoothstep(sun.z, -0.005, 0.014) * clamp(sunVisibility, 0, 1));
        setAtlasSkylight(sky, sun.z);
    }
    function update(nadir, metres, regions, scale, enabled, sunVisibility = 1, quality = 1) {
        const s = regions.current,
            prev = regions.previous;
        const spec = s?.spec;
        if (disposed || !enabled || metres >= (talus ? 850 : 20) || !spec || !s.map || time.atlasSeasonView?.value >= 2)
            return reset();
        const dy = (spec.step * tau * radius) / terrain.width;
        const dx = (spec.stepX * tau * radius * Math.hypot(nadir.x, nadir.z)) / terrain.width;
        if (dx < 0.15 || dy < 0.15) return reset();
        const transition = prev && (prev.spec?.step !== spec.step || prev.spec?.stepX !== spec.stepX);
        fade.value =
            (1 - smoothstep(metres, talus ? 29 : 12, talus ? 83 : 20)) *
            (transition ? smoothstep(regions.fraction, 0.7, 1) : 1);
        // Prepare the grass buffers during the last approach. Do not
        // combine the first scatter with the first visible contact pass.
        const prepare = talus && metres < 94 && (!transition || regions.fraction > 0.38);
        if ((!fade.value && !prepare) || dy > 3) {
            clearGrass();
            orient(nadir);
        } else {
            // A camera drives another frame on every near-ground tick.
            // Headless, one-shot sampling has no render loop to resume it.
            const deadline = camera ? performance.now() + (talus ? 2.75 : 1.8) : Infinity;
            if (
                pending &&
                (pending.surface !== s ||
                    pending.scale !== scale ||
                    pending.center.distanceToSquared(nadir) * radius * radius > 32 ** 2)
            )
                pending = null;
            const travel2 = up.distanceToSquared(nadir) * radius * radius;
            if (key && (lastScale !== scale || travel2 > 24 ** 2 || (key !== s.key && transition))) clearGrass();
            if (!key) orient(nadir);
            if (!pending && (key !== s.key || travel2 > (camera ? 1.8 ** 2 : 9)))
                pending = build(nadir, s, scale, dx, dy);
            if (pending?.advance(deadline)) pending = null;
        }
        if (talus?.update(nadir, metres, regions, scale, quality)) sampledAt = NaN;
        const weights = time.atlasSeason?.value;
        const phase = time.atlasSeasonView?.value === 1 ? -1 : weights ? weights.x + weights.z : NaN;
        if (phase !== sampledAt) {
            sampledAt = phase;
            const climate = celestial.climateStats?.(
                (Math.atan2(-up.z, up.x) * 360) / tau,
                (Math.atan2(up.y, Math.hypot(up.x, up.z)) * 360) / tau
            );
            const sample = phase === -1 ? climate?.annualSurface : climate?.sample;
            season.set(sample?.snow || 0, sample?.vegetation || 0, sample?.wetness || 0);
        }
        lighting(sunVisibility);
        uniforms.atlasBreeze.value = (performance.now() / 1000) % 4096;
        uniforms.rangeFactor.value = quality === 0 ? 0.72 : quality === 1 ? 0.94 : 1;
        grass.show(!!key && fade.value > 0 && season.x < 0.82, quality);
        sward?.show(!!key && fade.value > 0 && season.x < 0.82, quality);
        blooms.show(grass.mesh.visible, quality);
        spires?.show(grass.mesh.visible, quality);
        stones.show(!!key && fade.value > 0, quality);
    }
    function dispose() {
        if (disposed) return;
        disposed = true;
        reset();
        grass.dispose();
        sward?.dispose();
        blooms.dispose();
        spires?.dispose();
        stones.dispose();
        talus?.dispose();
    }
    function diagnostics() {
        const bytes = disposed
            ? 0
            : grass.bytes +
              (sward?.bytes || 0) +
              blooms.bytes +
              (spires?.bytes || 0) +
              stones.bytes +
              (talus?.bytes || 0);
        const extra = sward?.mesh.visible ? sward.mesh.geometry.instanceCount : 0;
        const count = (index) => (grass.mesh.visible ? forms[index] : 0) + (extra ? undergrowth[index] : 0);
        const clusters = talus?.stats();
        return {
            visible:
                grass.mesh.visible || !!extra || stones.mesh.visible || !!talus?.mesh.visible || !!clusters?.shrubs,
            boulders: talus?.mesh.visible ? talus.mesh.geometry.instanceCount : 0,
            shrubs: clusters?.shrubs || 0,
            talusBuilds: clusters?.builds || 0,
            grass: (grass.mesh.visible ? grass.mesh.geometry.instanceCount : 0) + extra,
            sward: extra,
            flowers: blooms.mesh.visible ? blooms.mesh.geometry.instanceCount : 0,
            panicles: spires?.mesh.visible ? forms[8] : 0,
            racemes: spires?.mesh.visible ? forms[9] : 0,
            drifts: count(5),
            tallGrass: count(4),
            litter: grass.mesh.visible ? forms[1] : 0,
            ferns: count(2),
            reeds: grass.mesh.visible ? forms[3] : 0,
            cushions: grass.mesh.visible ? forms[6] : 0,
            heather: grass.mesh.visible ? forms[7] : 0,
            stones: stones.mesh.visible ? stones.mesh.geometry.instanceCount : 0,
            builds,
            contactDraws:
                Number(grass.contact.visible) +
                Number(!!sward?.contact.visible) +
                Number(stones.contact.visible) +
                Number(!!talus?.contact.visible) +
                Number(!!clusters?.shadow),
            scattering: !!pending,
            cpuBytes:
                bytes +
                grass.stagingBytes() +
                (sward?.stagingBytes() || 0) +
                blooms.stagingBytes() +
                (spires?.stagingBytes() || 0) +
                stones.stagingBytes(),
            gpuBytes: bytes
        };
    }
    return { update, reset, dispose, diagnostics };
}
