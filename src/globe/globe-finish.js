import * as THREE from 'three';

// The scene colour is sampled in linear light. Alpha belongs to the water
// column and grass masks, so store the sky visibility in a separate target.
export function lightBufferPlan(width, height) {
    const w = Math.ceil(width / 4);
    const h = Math.ceil(height / 4);
    return { width: w, height: h, bytes: w * h * 4 * 2 };
}

const extract = `
    varying vec2 screen;
    uniform sampler2D sceneColour, sceneDepth;
    vec4 brightSky(vec2 uv) {
        vec3 c = textureLod(sceneColour, uv, 0.).rgb;
        float y = dot(c, vec3(.2126,.7152,.0722));
        float sky = step(1., textureLod(sceneDepth, uv, 0.).r);
        // Light can spill from water and snow. Only open, illuminated sky
        // contributes to light shafts. Clouds modulate them by radiance.
        return vec4(c * smoothstep(.42,.94,y), sky * smoothstep(.19,.82,y));
    }
    void main() {
        vec2 d = 1. / vec2(textureSize(sceneColour, 0));
        gl_FragColor = .25 * (brightSky(screen+d) + brightSky(screen-d)
            + brightSky(screen+vec2(d.x,-d.y)) + brightSky(screen+vec2(-d.x,d.y)));
    }
`;

const spread = `
    varying vec2 screen;
    uniform sampler2D source;
    uniform vec3 sunScreen;
    void main() {
        vec2 texel = 1. / vec2(textureSize(source, 0));
        #ifdef VERTICAL
            vec2 axis = vec2(0.,texel.y);
        #else
            vec2 axis = vec2(texel.x,0.);
        #endif
        vec4 glow = .16 * textureLod(source,screen,0.);
        // Bilinear pairs integrate neighbouring source texels together.
        for(int i=0;i<3;i++) {
            vec2 offset = axis * (1.44 + 1.95*float(i));
            float weight = i==0 ? .26 : (i==1 ? .125 : .035);
            glow += weight * (textureLod(source,screen-offset,0.) + textureLod(source,screen+offset,0.));
        }
        #ifdef VERTICAL
            // March towards the actual projected star. Stop at the screen
            // edge and fade before it leaves the view, including at zenith.
            vec2 delta = sunScreen.xy-screen;
            float radius = length(delta * vec2(texel.y/texel.x,1.));
            float beam = sunScreen.z * exp(-4.2*radius);
            float light = 0.;
            if (beam>.001) {
                for(int j=0;j<24;j++) {
                    float t = (float(j)+.5)/24.;
                    vec2 uv = screen + delta*t;
                    if (any(lessThan(uv,vec2(0.))) || any(greaterThan(uv,vec2(1.)))) break;
                    light += (1.5-t)*textureLod(source,uv,0.).a;
                }
            }
            glow.a = beam*light/24.;
        #endif
        gl_FragColor = glow;
    }
`;

// Two quarter-size targets, independent of the multisampled scene. Keep
// the shaders warm across camera moves, but relinquish both attachments
// when leaving natural ground, disabling the effect or under pressure.
export function createLightSpread(geometry, vertexShader, buffers) {
    const source = { value: null };
    const sunScreen = { value: new THREE.Vector3() };
    const uniforms = { sceneColour: buffers.sceneColour, sceneDepth: buffers.sceneDepth, source, sunScreen };
    const passes = [extract, spread, spread].map((fragmentShader, index) => {
        const material = new THREE.ShaderMaterial({
            vertexShader,
            fragmentShader,
            defines: index === 2 ? { VERTICAL: 1 } : {},
            uniforms,
            depthTest: false,
            depthWrite: false,
            blending: THREE.NoBlending
        });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.frustumCulled = false;
        return mesh;
    });
    const scene = new THREE.Scene();
    let first,
        second,
        bytes = 0;
    function release() {
        first?.dispose();
        second?.dispose();
        first = second = source.value = buffers.lightSpread.value = null;
        bytes = 0;
    }
    function render(renderer, camera, size) {
        const plan = lightBufferPlan(size.x, size.y);
        if (!first) {
            const options = { depthBuffer: false, generateMipmaps: false };
            first = new THREE.WebGLRenderTarget(plan.width, plan.height, options);
            second = new THREE.WebGLRenderTarget(plan.width, plan.height, options);
        } else {
            first.setSize(plan.width, plan.height);
            second.setSize(plan.width, plan.height);
        }
        bytes = plan.bytes;
        const sun = buffers.sunlight.value;
        const proj = buffers.projection.value;
        const z = Math.max(0.001, -sun.z);
        const x = 0.5 + (0.5 * proj.x * sun.x) / z;
        const y = 0.5 + (0.5 * proj.y * sun.y) / z;
        const edge = Math.min(x, 1 - x, y, 1 - y);
        const visible = sun.z < 0 ? THREE.MathUtils.smoothstep(edge, -0.16, 0.06) : 0;
        sunScreen.value.set(x, y, visible * buffers.finishLight.value.z);
        for (let i = 0; i < passes.length; i++) {
            source.value = i === 0 ? null : i === 1 ? first.texture : second.texture;
            scene.add(passes[i]);
            renderer.setRenderTarget(i === 1 ? second : first);
            renderer.render(scene, camera);
            scene.clear();
        }
        buffers.lightSpread.value = first.texture;
    }
    return {
        render,
        release,
        bytes: () => bytes,
        warmup(renderer, camera) {
            const pending = new THREE.Scene();
            for (const pass of passes) pending.add(new THREE.Mesh(geometry, pass.material));
            return renderer.compileAsync?.(pending, camera);
        },
        dispose() {
            release();
            for (const pass of passes) pass.material.dispose();
        }
    };
}

// The atmosphere already includes the planet's weather. This grade uses
// continuous solar elevation instead of frame averages, so turning from a
// dark forest to bright snow cannot cause automatic-exposure pumping.
export function finishLighting(out, altitude, elevation, enabled) {
    const smooth = THREE.MathUtils.smoothstep;
    if (!enabled || altitude >= 14000) return out.setScalar(0);
    const day = smooth(elevation, -0.115, 0.18);
    const strength = 1 - smooth(altitude, 7000, 14000);
    const warm = (1 - smooth(elevation, 0.08, 0.61)) * smooth(elevation, -0.09, 0.09);
    return out.set(strength, warm, smooth(elevation, -0.025, 0.07) * (0.24 + 0.76 * warm), day);
}

// Shared by the water composite and the grass shells rendered on top of it.
// Apply the display transfer function once, in the caller's colorspace chunk.
export const finishGLSL = `
    uniform sampler2D lightSpread;
    uniform vec4 finishLight; // altitude fade, warmth, shafts, daylight
    uniform vec2 localPrecipitation;
    uniform vec2 showerProfile; // extinction per metre, local extent in metres
    const vec3 eyeWeights = vec3(.2126,.7152,.0722);
    // Expand the first few linear-light codes while preserving true black.
    // The response saturates before it reaches stars and artificial lights.
    float nightGain(float y) {
        return 17. / (1. + 405.*y) * (1.-smoothstep(.018,.22,y));
    }
    vec3 adaptedNight(vec3 colour, float y) {
        vec3 rods=mix(colour,vec3(y),.77)*vec3(.71,.98,1.42);
        return colour + rods*nightGain(y);
    }
    // Fallback for a seasonal payload with no resolved weather sample.
    float showerLoss(float metres, float snow, float cloud) {
        float reach=mix(430.,335.,snow);
        float column=reach*(1.-exp(-metres/reach));
        return 1.-exp(-column*cloud*mix(.00165,.00245,snow));
    }
    // The first few metres are represented by individual drops. Further
    // out the path follows true range and smoothly approaches the finite
    // width of the local shower, without a constant-depth contour.
    float weatherLoss(float metres, float extinction, float reach) {
        float t = metres/reach;
        float column = metres*smoothstep(0.,15.8,metres)/sqrt(sqrt(1.+t*t*t*t));
        return 1.-exp(-column*extinction);
    }
    // Ground mist is shallow. A ray to the cloud base leaves the dense
    // surface layer sooner than a horizontal ray. Keep the horizon and
    // all opaque terrain on the full local visibility curve.
    float weatherReach(float extent, float skyElevation, float snow) {
        // Suspended flakes still fill the column above snowy ridgelines.
        float slope = 8.5*(1.-snow)*max(0.,skyElevation-.035);
        return extent/sqrt(1.+slope*slope);
    }
    vec3 weatherAir(vec3 c, float metres, float luma, float skyElevation) {
        float snow = localPrecipitation.y;
        float loss = weatherLoss(metres,showerProfile.x,weatherReach(showerProfile.y,skyElevation,snow));
        // In a dense shower both distant land and sky converge on the
        // same scattered light. Do not copy the skyline into the fog.
        vec3 air = mix(vec3(.205,.263,.309),vec3(.42,.497,.578),snow);
        float broken = 1.-smoothstep(.40,.87,localPrecipitation.x);
        air *= 1.-.22*broken*(1.-smoothstep(.025,.55,luma));
        air = mix(vec3(.0011,.0018,.0029),air,finishLight.w*finishLight.w);
        return mix(c,air,loss);
    }
    vec3 finishScene(vec3 c, vec2 uv, float metres, float skyElevation) {
        if(finishLight.x<=0.) return c;
        float luma = dot(c,eyeWeights);
        bool resolved = showerProfile.y>0.;
        vec3 night = adaptedNight(c,luma);
        if(finishLight.w<=0.) {
            if(resolved) night = weatherAir(night,metres,luma,skyElevation);
            return mix(c,night,finishLight.x);
        }
        vec4 light = textureLod(lightSpread,uv,0.);
        float warm = finishLight.y;
        float shade = 1.-smoothstep(.015,.26,luma);
        // Open the toe without raising black. Reflected skylight is cooler
        // than direct sun, especially at low solar elevations.
        vec3 rgb = mix(vec3(luma),c,.965-.14*shade);
        float bounce = warm*(.43+.25*smoothstep(.008,.063,luma));
        rgb *= 1. + shade*(.14+bounce) + .085*smoothstep(.08,.29,luma);
        rgb *= 1.+shade*vec3(-.092,.048,.185);
        rgb *= 1.+smoothstep(.06,.55,luma)*vec3(.075,.012,-.083)*(.36+warm);
        // Retain structure in the bright interior of clouds and ice.
        // The softer spill belongs mainly on their darker neighbours.
        float headroom = 1.-smoothstep(.32,.93,luma);
        rgb += light.rgb * (.084+.07*warm)*headroom;
        float air = .11 + .89*(1.-exp(-.003*metres));
        rgb += light.a * air * vec3(.50,.327,.133)*(.22+.78*headroom);
        if(!resolved && localPrecipitation.x>0.){
            float snow = localPrecipitation.y;
            float cloud = localPrecipitation.x*localPrecipitation.x;
            float loss = showerLoss(metres,snow,cloud);
            vec3 scatter = mix(vec3(.205,.263,.309),vec3(.42,.497,.578),snow);
            scatter*=.75+.25*smoothstep(.025,.55,luma);
            rgb = mix(rgb,scatter,loss);
        }
        // Monotone, hue-preserving shoulder. In particular, a bright gold
        // edge must not clip red before green and turn into a yellow strip.
        float peak = max(rgb.r,max(rgb.g,rgb.b));
        if(peak>.69) rgb *= (.69+.31*(1.-exp(-3.22580645*(peak-.69))))/peak;
        rgb = mix(night,rgb,finishLight.w);
        if(resolved) rgb = weatherAir(rgb,metres,luma,skyElevation);
        return mix(c,rgb,finishLight.x);
    }
    vec3 finishScene(vec3 c, vec2 uv, float metres) {
        return finishScene(c,uv,metres,0.);
    }
`;

export const contactGLSL = `
    // Opposing samples on a screen-space plane have equal and opposite
    // inverse-depth slopes. Reject silhouettes rather than outlining them.
    float cavityPair(vec2 uv, vec2 axis, float z, float span) {
        float a = textureLod(sceneDepth,uv-axis,0.).x;
        float b = textureLod(sceneDepth,uv+axis,0.).x;
        vec2 slope = (z-vec2(a,b)) / span;
        float nearField = 1.-smoothstep(4.,15.,max(abs(slope.x),abs(slope.y)));
        return nearField*smoothstep(.15,2.8,slope.x+slope.y);
    }
    vec3 groundDetail(vec3 c, vec2 uv, float metres) {
        if(finishLight.x<=0. || metres>=1650.)return c;
        vec2 d = 1./vec2(textureSize(sceneDepth,0));
        float z = textureLod(sceneDepth,uv,0.).x;
        float span = max(1.2e-7,(1.-z+z*clipMetres.y)*pixelAngle);
        float ao = cavityPair(uv,d*vec2(3.,0.),z,3.*span)
                 + cavityPair(uv,d*vec2(0.,3.),z,3.*span)
                 + cavityPair(uv,d*vec2(6.,6.),z,8.49*span)
                 + cavityPair(uv,d*vec2(6.,-6.),z,8.49*span);
        // Limit detail enhancement to low-contrast neighbourhoods. This
        // preserves MSAA coverage on thin vegetation and roof silhouettes.
        vec3 avg = .25*(textureLod(sceneColour,uv+vec2(d.x,0.),0.).rgb
                     + textureLod(sceneColour,uv-vec2(d.x,0.),0.).rgb
                     + textureLod(sceneColour,uv+vec2(0.,d.y),0.).rgb
                     + textureLod(sceneColour,uv-vec2(0.,d.y),0.).rgb);
        float y = dot(c,eyeWeights);
        float edge = (y-dot(avg,eyeWeights))/(.025+y);
        float clarity = .32*edge*(1.-smoothstep(.08,.44,abs(edge)));
        float weight = finishLight.x*(1.-smoothstep(320.,1650.,metres));
        // In deep shade each individual sRGB code spans several adapted
        // display levels. Smooth quantisation within a dark patch only.
        float smoothDark = (1.-finishLight.w)*(1.-smoothstep(.0004,.0018,abs(y-dot(avg,eyeWeights))));
        c = mix(c,avg,.50*weight*smoothDark*smoothstep(0.,.00013,y));
        return c*(1.+weight*(clarity-.115*ao));
    }
`;
