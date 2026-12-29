import * as THREE from 'three';
import { createSwardShell } from './globe-sward.js';
import { contactGLSL, createLightSpread, finishGLSL, finishLighting } from './globe-finish.js';
import { precipitationExtinction } from './globe-visibility.js';

// Depth is in camera metres throughout this pass. The colour target holds
// the opaque scene (including the river bed), with room in A for an optical
// column. Dry objects, including bridges and emergent rocks, write A = 1.
// The interface is intersected per ray, so waves are independent of the
// tessellation and LOD switches of the river bed.
const vertex = `
    varying vec2 screen;
    void main(){
        screen=position.xy*.5+.5;
        gl_Position=vec4(position.xy,0.,1.);
    }
`;

const fragment = `
    varying vec2 screen;
    uniform sampler2D sceneColour, sceneDepth;
    uniform highp sampler3D turbulence;
    uniform vec2 projection, clipMetres;
    uniform mat3 localToEye;
    uniform vec3 origin, swellOrigin, vertical, sunlight;
    uniform float clockTime, pixelAngle, brightness;
    uniform bool waterActive;
    ${finishGLSL}
    ${contactGLSL}

    float depthMetres(float z){
        return clipMetres.x/max(1.-z+z*clipMetres.y,1.e-10);
    }
    float forwardDepth(vec2 st){
        return depthMetres(textureLod(sceneDepth,st,0.).r);
    }
    vec2 projectRay(vec3 p){ return .5-.5*projection*p.xy/p.z; }
    float inside(vec2 p){return min(min(p.x,p.y),min(1.-p.x,1.-p.y));}
    // Integer wave vectors wrap exactly at the floating origin. Pack a
    // displacement and its analytic derivatives together. Frequencies with
    // less than two pixels per wavelength contribute no surface normal.
    vec4 waves(vec3 p, float pixel, float stream){
        vec3 k=p*.09817477042;
        vec4 a=vec4(dot(k,vec3(4.,-3.,2.)),dot(k,vec3(-1.,6.,5.)),
                    dot(k,vec3(9.,4.,-11.)),dot(k,vec3(18.,-21.,7.)));
        vec4 bend=sin(vec4(dot(k,vec3(-3.,2.,-6.)),dot(k,vec3(7.,-4.,1.)),
                       dot(k,vec3(3.,-9.,6.)),dot(k,vec3(9.,8.,-4.)))+clockTime*.87);
        a+=vec4(-1.85,2.42,-3.35,-4.96)*clockTime+.83*bend;
        vec4 m=vec4(.134,.074,.035,.012)*(1.-smoothstep(.38,1.8,pixel*vec4(.53,.78,1.44,2.80)));
        m*=mix(1.,.092,stream);
        float h=dot(sin(a),m);
        vec4 g=cos(a)*m;
        vec3 slope=vec3(dot(g,vec4(4.,-1.,9.,18.)),dot(g,vec4(-3.,6.,4.,-21.)),dot(g,vec4(2.,5.,-11.,7.)));
        // Cross-wind capillary ripples with long-wave phase modulation.
        vec4 b=vec4(dot(k,vec3(38.,23.,-18.)),dot(k,vec3(-57.,31.,53.)),
                    dot(k,vec3(96.,-87.,75.)),dot(k,vec3(-81.,-152.,-67.)));
        b+=vec4(-6.6,-8.65,10.81,-12.43)*clockTime+sin(a.yzwx)*1.36;
        m=vec4(.009,.006,.0026,.0017)*(1.-smoothstep(.24,1.65,pixel*vec4(4.7,8.2,14.7,18.1)));
        m*=mix(1.,.78,stream);
        h+=dot(sin(b),m);
        g=cos(b)*m;
        slope+=vec3(dot(g,vec4(38.,-57.,96.,-81.)),dot(g,vec4(23.,31.,-87.,-152.)),dot(g,vec4(-18.,53.,75.,-67.)));
        return vec4(localToEye*(.09817477042*slope),h);
    }
    // Project refracted sunlight onto the bed. Compression of adjacent
    // light rays raises irradiance at folds. Derivatives are evaluated on
    // the wave field, never across the screen-space edge of an island.
    float lens(vec3 p, float depth, float footprint){
        vec3 q=p*.09817477042;
        vec4 a=vec4(dot(q,vec3(63.,-21.,29.)),dot(q,vec3(-43.,72.,35.)),
                    dot(q,vec3(86.,58.,-82.)),dot(q,vec3(-110.,-52.,-64.)));
        a+=vec4(-3.3,4.1,-5.3,4.85)*clockTime;
        vec4 c=sin(a+2.14*sin(vec4(dot(q,vec3(14.,-6.,3.)),dot(q,vec3(-12.,8.,6.)),
                           dot(q,vec3(13.,17.,-8.)),dot(q,vec3(-6.,18.,16.)))+clockTime));
        vec2 stretch=1.+min(1.24,depth*2.5)*vec2(.85*c.x+.42*c.w,.87*c.y+.36*c.z);
        float det=abs(stretch.x*stretch.y-.11*c.w*c.w);
        float width=.043+min(.5,3.*footprint);
        return (1.-smoothstep(width*.22,width,det))*(1.-smoothstep(.026,.16,footprint));
    }
    // March the reflected ray against this frame's actual depth buffer.
    // Bisect its first hit. Reject the water itself, rear silhouettes and
    // screen exits instead of stretching foreground stones across a bay.
    vec4 trace(vec3 p, vec3 dir, float pixel){
        float stepSize=max(.034,2.6*pixel);
        float t=stepSize, prior=0.;
        for(int i=0;i<24;i++){
            vec3 x=p+dir*t;
            if(x.z>=-clipMetres.x) break;
            vec2 st=projectRay(x);
            if(inside(st)<.001) break;
            float gap=-x.z-forwardDepth(st);
            if(gap>0.){
                float lo=prior,hi=t;
                for(int j=0;j<5;j++){
                    float middle=.5*(lo+hi);
                    vec3 s=p+dir*middle;
                    if(-s.z>forwardDepth(projectRay(s)))hi=middle;
                    else lo=middle;
                }
                x=p+dir*hi;
                st=projectRay(x);
                float excess=-x.z-forwardDepth(st);
                vec4 hit=textureLod(sceneColour,st,0.);
                float thick=.26+.12*hi+pixel*6.;
                float confidence=smoothstep(.001,.039,inside(st))*(1.-smoothstep(thick*.32,thick,excess));
                confidence*=smoothstep(.80,.99,hit.a);
                if(confidence>.01) return vec4(hit.rgb,confidence);
                if(gap>thick)break;
            }
            prior=t;
            stepSize*=1.245;
            t+=stepSize;
        }
        return vec4(0.);
    }
    vec4 shadeWater(vec4 original){
        float signal=1.-original.a;
        if(!waterActive || signal<.22)return vec4(original.rgb,1.);
        float z=forwardDepth(screen);
        if(z>4200.)return vec4(original.rgb,1.);
        vec3 path=vec3((screen*2.-1.)/projection,-1.);
        vec3 flatPoint=path*z;
        float range=length(flatPoint);
        vec3 ray=flatPoint/range;
        float gaze=-dot(ray,vertical);
        float fade=(1.-smoothstep(1350.,4100.,range))*smoothstep(.22,.29,signal);
        if(fade<=0.||gaze<-.04)return vec4(original.rgb,1.);
        float stream=smoothstep(.61,.68,signal);
        float clarity=mix((signal-.29)/.31,(signal-.69)/.29,stream);
        clarity=clamp(clarity,0.,1.);
        float depth=mix(mix(6.6,.46,pow(clarity,.59)),mix(2.45,.24,clarity),stream);
        mat3 inv=transpose(localToEye);
        float pixel=range*pixelAngle;
        vec3 local=origin+inv*flatPoint;
        // A smooth velocity field stretches wave trains into broken
        // packets. Each scale closes on the same 64 m origin as the waves.
        float lod=clamp(log2(max(.1,pixel*2.)),0.,5.);
        vec3 eddy=textureLod(turbulence,local/64.+clockTime*vec3(.001,.003,-.002),lod).rga-.5;
        vec3 swell=textureLod(turbulence,local/64.+.36*eddy+vec3(.29,.16,.37),lod).gar-.5;
        // Anchor the swell envelope to a larger body-fixed patch. Without
        // it, every 64 m an identical train of specular crests ran all the
        // way up a bay. The short ripples keep their fine local phase.
        vec3 packet = (swellOrigin + inv*flatPoint)/2048.;
        vec3 sea = textureLod(turbulence,packet+clockTime*vec3(.0006,.00017,-.00038),0.).agr-.5;
        float openWater = 1.-stream;
        vec3 drift=eddy*.68+swell*.17 + sea*(9.2*openWater);
        local+=drift;
        vec4 wave=waves(local,pixel,stream);
        // Intersect the displaced interface in the tangent plane, damping
        // the parallax at grazing incidence and at a subpixel shoreline.
        float incidence=max(.16,gaze+dot(ray,wave.xyz-vertical*dot(wave.xyz,vertical)));
        float offset=clamp(wave.w/incidence,-.54,.54)*smoothstep(.01,.27,gaze);
        vec3 point=flatPoint-ray*offset;
        local=origin+inv*point+drift;
        wave=waves(local,pixel,stream);
        vec3 grad=wave.xyz-vertical*dot(vertical,wave.xyz);
        grad *= 1.+openWater*clamp(sea.x*1.26-sea.z*.78,-.55,.58);
        vec3 rough=localToEye*swell;
        grad+=(rough-vertical*dot(vertical,rough))*(.068+.062*eddy.y)*(1.-smoothstep(.12,1.1,pixel));
        vec3 n=normalize(vertical-grad*mix(.37,1.,smoothstep(.022,.26,gaze)));
        float mu=clamp(-dot(ray,n),0.,1.);
        float grazing=pow(1.-mu,5.);
        float fresnel=.0204+.9796*grazing;
        // Trace from air into water (n = 1.333). Keep an occluding rock or
        // tree from being pulled into the bed where no underwater data exists.
        vec3 through=refract(ray,n,.75019);
        float column=max(.035,depth+wave.w);
        float travel=column/max(.25,-dot(through,vertical));
        vec3 bed=point+through*travel;
        vec2 uv=projectRay(bed+vertical*depth);
        vec2 bend=uv-screen;
        bend*=min(1.,.072/max(length(bend),.00001));
        vec2 sampleAt=screen+bend;
        vec4 refracted=textureLod(sceneColour,sampleAt,0.);
        float error=abs(forwardDepth(sampleAt)+bed.z+depth*vertical.z);
        float keep=(1.-smoothstep(.72,.965,refracted.a))*smoothstep(0.,.014,inside(sampleAt));
        keep*=1.-smoothstep(depth*.8+.13,depth*2.+.5,error);
        vec3 floorColour=mix(original.rgb,refracted.rgb,keep);
        vec3 tint=mix(vec3(.009,.080,.139),vec3(.014,.094,.089),stream);
        vec3 trans=exp(-travel*mix(vec3(.55,.23,.132),vec3(.43,.22,.265),stream));
        float day=smoothstep(-.07,.36,dot(sunlight,vertical))*brightness;
        float foam=smoothstep(.35,.75,max(original.r,original.g-.22));
        vec3 water=mix(tint*brightness,floorColour,mix(trans,vec3(1.),.39));
        if(pixel<.16 && clarity>.08 && day>.01){
            vec3 sunRay=refract(-sunlight,vertical,.75019);
            vec3 litPoint=bed-sunRay*(column/max(.33,-dot(sunRay,vertical)));
            float focus=lens(origin+inv*litPoint+drift*.27,depth,pixel);
            water*=1.+(.85*focus-.055)*day*clarity*(1.-foam);
        }
        vec3 bounce=reflect(ray,n);
        float zenith=clamp(dot(bounce,vertical),0.,1.);
        vec3 sky=mix(vec3(.56,.744,.96),vec3(.066,.24,.54),sqrt(zenith))*brightness;
        float sunHeight=dot(sunlight,vertical);
        float amber=(1.-smoothstep(.09,.55,sunHeight))*smoothstep(-.09,.09,sunHeight);
        float reflectedSun=clamp(dot(sunlight,bounce),0.,1.);
        sky=mix(sky,vec3(.93,.61,.32)*brightness,amber*pow(reflectedSun,6.));
        vec4 hit=vec4(0.);
        if(range<950. && zenith>.005){
            vec3 start=point+vertical*(.035+max(0.,-wave.w)+pixel*.84);
            hit=trace(start,bounce,pixel);
            hit.a*=1.-smoothstep(500.,950.,range);
        }
        vec3 mirror=mix(sky,hit.rgb,hit.a);
        // A broad reflected lobe picks up nearby silhouettes. The coherent
        // grazing component still follows the air/water Fresnel curve.
        float sheen=clamp(fresnel+(1.-fresnel)*(.08+.12*hit.a)*(1.-.64*mu),0.,.95);
        water=mix(water,mirror,sheen);
        float shine=max(.0,dot(sunlight,bounce));
        water+=vec3(1.,.92,.78)*day*(.53*pow(shine,330.)+1.22*pow(shine,2600.));
        water=mix(water,original.rgb,foam*.89);
        return vec4(mix(original.rgb,water,fade),1.);
    }
    void main(){
        vec4 original = texture2D(sceneColour,screen);
        vec3 rgb = shadeWater(original).rgb;
        if(finishLight.x>0.){
            float depth = textureLod(sceneDepth,screen,0.).r;
            float z = depthMetres(depth);
            if(original.a>.78)rgb = groundDetail(rgb,screen,z);
            float elevation = 0.;
            if(showerProfile.y>0.){
                // Match grass-shell range at wide FOV. Use the local plumb
                // line for the open sky, independent of camera pitch/roll.
                vec3 path=vec3((screen*2.-1.)/projection,-1.);
                float scale=length(path);
                z*=scale;
                if(depth>=1.) elevation=dot(path,vertical)/scale;
            }
            rgb = finishScene(rgb,screen,z,elevation);
        }
        gl_FragColor = vec4(rgb,1.);
        #include <colorspace_fragment>
    }
`;

const maxPixels = 4096 * 2160;
export function waterBuffers(width, height, samples) {
    const pixels = width * height;
    if (!width || !height || pixels > maxPixels) return null;
    // RGBA8 + D24, plus the multisample attachments at desktop resolution.
    const count = pixels <= 2304000 && samples >= 4 ? 4 : 0;
    return { samples: count, bytes: pixels * 8 * (1 + count) };
}

export function createWaterOptics(renderer, camera, radius, celestial, group) {
    const size = new THREE.Vector2(),
        rotation = new THREE.Quaternion(),
        matrix = new THREE.Matrix4();
    const uniforms = {
        turbulence: celestial.terrainUniforms.atlasCloudCover,
        sceneColour: { value: null },
        sceneDepth: { value: null },
        projection: { value: new THREE.Vector2() },
        clipMetres: { value: new THREE.Vector2() },
        localToEye: { value: new THREE.Matrix3() },
        origin: { value: new THREE.Vector3() },
        swellOrigin: { value: new THREE.Vector3() },
        vertical: { value: new THREE.Vector3() },
        sunlight: { value: new THREE.Vector3() },
        waterActive: { value: false },
        lightSpread: { value: null },
        finishLight: { value: new THREE.Vector4(0, 0, 0, 0) },
        localPrecipitation: { value: new THREE.Vector2() },
        showerProfile: { value: new THREE.Vector2() },
        brightness: { value: 1 },
        clockTime: { value: 0 },
        pixelAngle: { value: 0 }
    };
    const quad = new THREE.BufferGeometry();
    quad.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    const material = new THREE.ShaderMaterial({
        vertexShader: vertex,
        fragmentShader: fragment,
        uniforms,
        depthWrite: false,
        depthTest: false,
        blending: THREE.NoBlending
    });
    const layer = new THREE.Scene(),
        triangle = new THREE.Mesh(quad, material);
    triangle.frustumCulled = false;
    layer.add(triangle);
    const grass = createSwardShell(layer, uniforms, radius, celestial.terrainUniforms.atlasCloudCover);
    const spread = createLightSpread(quad, vertex, uniforms);
    let finish = false,
        height = 0;
    let sward = false;
    let active = false,
        failed = false,
        target,
        gpuBytes = 0,
        frames = 0,
        lastWater = -Infinity;
    function release() {
        spread.release();
        finish = false;
        uniforms.finishLight.value.setScalar(0);
        uniforms.localPrecipitation.value.setScalar(0);
        uniforms.showerProfile.value.setScalar(0);
        target?.dispose();
        target = null;
        uniforms.sceneColour.value = uniforms.sceneDepth.value = null;
        gpuBytes = 0;
        lastWater = -Infinity;
        active = false;
        sward = false;
        grass.reset();
    }
    function update(enabled, altitude, regions, waterEnabled, finishing = false) {
        height = altitude;
        finish = enabled && !failed && finishing && altitude < 14000;
        if (!finish) {
            uniforms.finishLight.value.setScalar(0);
            uniforms.localPrecipitation.value.setScalar(0);
            uniforms.showerProfile.value.setScalar(0);
            if (spread.bytes()) spread.release();
        }
        if (failed || !enabled || (!finish && altitude > 4400)) {
            if (target) release();
            return false;
        }
        const wet = (surface) => surface?.riverSamples || surface?.wetSamples || surface?.littoral?.pixels;
        const now = performance.now();
        if (wet(regions.current) || wet(regions.previous) || wet(regions.staged)) lastWater = now;
        active = waterEnabled && altitude <= 4400 && now - lastWater < 1100;
        sward = altitude < 2300;
        if (!active && !sward && !finish && target && now - lastWater > 6000) release();
        return (active || sward) && altitude < 1400;
    }
    function render(scene, capture, precipitation, particles) {
        if ((!active && !sward && !finish) || failed || renderer.getRenderTarget()) return false;
        renderer.getDrawingBufferSize(size);
        const plan = waterBuffers(size.x, size.y, renderer.capabilities.maxSamples);
        if (!plan) {
            if (target) release();
            return false;
        }
        try {
            if (!target || target.samples !== plan.samples) {
                target?.dispose();
                const depth = new THREE.DepthTexture(size.x, size.y, THREE.UnsignedIntType);
                target = new THREE.WebGLRenderTarget(size.x, size.y, {
                    samples: plan.samples,
                    depthTexture: depth,
                    colorSpace: THREE.SRGBColorSpace,
                    generateMipmaps: false
                });
            } else target.setSize(size.x, size.y);
            gpuBytes = plan.bytes;
            const u = uniforms,
                projection = camera.projectionMatrix.elements;
            u.projection.value.set(projection[0], projection[5]);
            u.clipMetres.value.set(camera.near * radius, camera.near / camera.far);
            u.pixelAngle.value = 2 / (size.y * projection[5]);
            u.sceneColour.value = target.texture;
            u.sceneDepth.value = target.depthTexture;
            celestial.spin.getWorldQuaternion(rotation);
            u.origin.value.copy(camera.position).applyQuaternion(rotation.invert()).multiplyScalar(radius);
            for (const axis of ['x', 'y', 'z']) {
                u.swellOrigin.value[axis] = u.origin.value[axis] % 2048;
                u.origin.value[axis] %= 64;
            }
            matrix.makeRotationFromQuaternion(rotation.invert()).premultiply(camera.matrixWorldInverse);
            u.localToEye.value.setFromMatrix4(matrix);
            u.vertical.value.copy(camera.position).transformDirection(camera.matrixWorldInverse);
            const light = u.sunlight.value.copy(celestial.terrainUniforms.atlasStarPosition.value);
            light.transformDirection(camera.matrixWorldInverse);
            u.brightness.value = 0.026 + 0.974 * THREE.MathUtils.smoothstep(light.dot(u.vertical.value), -0.09, 0.29);
            u.waterActive.value = active;
            finishLighting(u.finishLight.value, height, light.dot(u.vertical.value), finish);
            const daylight = u.finishLight.value.w > 0;
            const intensity = precipitation?.intensity || 0;
            const snow = precipitation?.snow || 0;
            const resolved = finish && intensity > 0 && precipitation.visibilityKm > 0;
            if (daylight || resolved) u.localPrecipitation.value.set(intensity, snow);
            else u.localPrecipitation.value.setScalar(0);
            if (resolved) {
                const { smoothstep } = THREE.MathUtils;
                // The eye samples one weather cell. Light showers are patchy;
                // continuous heavy snow can obscure a whole valley. Fade the
                // extinction with altitude only once, independent of sunlight.
                const extent =
                    175 -
                    65 * snow +
                    (255 - 30 * snow) * smoothstep(intensity, 0, 0.6) +
                    (155 + 50 * snow) * smoothstep(intensity, 0.6, 0.95);
                const extinction = precipitationExtinction(precipitation.visibilityKm);
                u.showerProfile.value.set(extinction * (precipitation.altitudeWeight ?? 1), extent);
                u.finishLight.value.z *= 1 - 0.97 * smoothstep(intensity, 0.1, 0.92);
                particles?.beginComposite(layer, target.depthTexture);
            } else u.showerProfile.value.setScalar(0);
            u.clockTime.value = performance.now() / 1000;
            renderer.setRenderTarget(target);
            capture.value = active ? 2 : sward ? 1 : 0;
            renderer.render(scene, camera);
            capture.value = 0;
            if (daylight) spread.render(renderer, camera, size);
            else if (spread.bytes()) spread.release();
            renderer.setRenderTarget(null);
            grass.prepare(group, camera, sward);
            renderer.render(layer, camera);
            frames++;
            return true;
        } catch (error) {
            capture.value = 0;
            renderer.setRenderTarget(null);
            release();
            failed = true;
            console.warn('近景合成不可用，已恢复基础地表', error);
            return false;
        } finally {
            particles?.endComposite();
        }
    }
    return {
        update,
        render,
        release,
        warmup: () => Promise.all([renderer.compileAsync?.(layer, camera), spread.warmup(renderer, camera)]),
        diagnostics: () => {
            const shells = grass.stats();
            return {
                active,
                failed,
                frames,
                gpuBytes: gpuBytes + shells.bytes + spread.bytes(),
                finish: {
                    enabled: finish,
                    strength: uniforms.finishLight.value.x,
                    daylight: uniforms.finishLight.value.w,
                    night: uniforms.finishLight.value.x * (1 - uniforms.finishLight.value.w),
                    bytes: spread.bytes()
                },
                samples: target?.samples || 0,
                sward: shells
            };
        },
        dispose() {
            release();
            grass.dispose();
            spread.dispose();
            quad.dispose();
            material.dispose();
        }
    };
}
