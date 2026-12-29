import * as THREE from 'three';

// The light pass is expressed in the town's east/up/south metre frame.
// Transform eye-relative positions on the CPU in doubles, then send the
// resulting small matrix to all receivers. No globe-scale float subtraction.
export const cityShadowGLSL = `
#ifndef ATLAS_TOWN_DEPTH
uniform sampler2D atlasTownDepth;
#define ATLAS_TOWN_DEPTH atlasTownDepth
#endif
uniform mat4 atlasTownClip;
uniform vec4 atlasTownParams;
float atlasCityShadow(vec3 eyeMetres) {
    if(atlasTownParams.x<=0.)return 1.;
    vec3 p=(atlasTownClip*vec4(eyeMetres,1.)).xyz*.5+.5;
    vec2 margin=min(p.xy,1.-p.xy);
    float weight=atlasTownParams.x*smoothstep(.002,.102,min(margin.x,margin.y));
    if(weight<.001 || p.z<=0. || p.z>=1.)return 1.;
    // Tent-filtered visibility. The subtraction is in metres along the
    // light ray, keeping the receiver bias independent of the sun's angle.
    float shade=0.;
    // The central tap below already uses texel centres (i + 0.5). Keep
    // the receiver in edge coordinates, or all shadows shift half a texel.
    vec2 pixel=p.xy*atlasTownParams.y;
    vec2 d=fract(pixel)-.5;
    for(int j=-1;j<=1;j++) for(int i=-1;i<=1;i++){
        vec2 delta=vec2(float(i),float(j));
        vec2 w=max(vec2(0.),1.5-abs(delta-d));
        vec2 q=(floor(pixel)+.5+delta)/atlasTownParams.y;
        float z=textureLod(ATLAS_TOWN_DEPTH,q,0.).r;
        shade+=w.x*w.y*smoothstep(.22,1.1,(p.z-z)*atlasTownParams.z);
    }
    vec2 norm=2.5-abs(d);
    return 1.-weight*clamp(shade/(norm.x*norm.y),0.,1.);
}`;

const vertexShader = `
    attribute vec4 panel;
    uniform sampler2D levels;
    uniform float phase;
    void main(){
        if(panel.z<.5 || panel.z>4.5){ gl_Position=vec4(2.,2.,2.,1.); return; }
        int id=int(panel.w);
        vec2 h=texelFetch(levels,ivec2(id%256,id/256),0).rg;
        vec3 p=position;
        p.y+=mix(h.r,h.g,phase);
        gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
    }`;

// Exposed for projection tests at planetary radii and near the date line.
export function cityEyeMatrix(out, root, camera, radius) {
    out.copy(root.matrixWorld).invert().multiply(camera.matrixWorld);
    return out.scale(new THREE.Vector3(1 / radius, 1 / radius, 1 / radius));
}

export function createCityShadow({ renderer, camera, celestial, terrain }) {
    const radius = terrain.radiusKm * 1000;
    const clip = new THREE.Matrix4(),
        params = new THREE.Vector4(0, 0, 0, radius);
    const uniforms = {
        atlasTownDepth: { value: null },
        atlasTownClip: { value: clip },
        atlasTownParams: { value: params }
    };
    const scene = new THREE.Scene(),
        light = new THREE.OrthographicCamera();
    const sun = new THREE.Vector3(),
        lastSun = new THREE.Vector3(),
        anchor = new THREE.Vector3();
    const centre = new THREE.Vector3(),
        eye = new THREE.Matrix4(),
        cast = new THREE.Matrix4();
    const proxies = new Map();
    let lastLevels = -1,
        blending = false,
        target = null,
        passes = 0,
        previous = null,
        firstBatch = null,
        revision = null,
        lastUpdate = -Infinity,
        failed = false;
    const now = () => performance.now();
    function reset() {
        for (const mesh of proxies.values()) mesh.material.dispose();
        proxies.clear();
        scene.clear();
        target?.dispose();
        target = null;
        uniforms.atlasTownDepth.value = null;
        previous = revision = firstBatch = null;
        params.x = 0;
    }
    function render(urban, span, size) {
        if (!target) {
            const depthTexture = new THREE.DepthTexture(size, size, THREE.UnsignedIntType);
            target = new THREE.WebGLRenderTarget(size, size, {
                format: THREE.RedFormat,
                depthTexture,
                minFilter: THREE.NearestFilter,
                magFilter: THREE.NearestFilter,
                generateMipmaps: false
            });
            uniforms.atlasTownDepth.value = depthTexture;
        }
        for (const b of urban.batches) {
            let proxy = proxies.get(b);
            if (!b.lastKey) continue;
            if (!proxy) {
                const { levels, phase } = b.object.material.uniforms;
                proxy = new THREE.Mesh(
                    b.object.geometry,
                    new THREE.ShaderMaterial({
                        uniforms: { levels, phase },
                        vertexShader,
                        fragmentShader: 'void main(){gl_FragColor=vec4(1.);}',
                        side: THREE.DoubleSide,
                        colorWrite: false,
                        polygonOffset: true,
                        polygonOffsetFactor: 1,
                        polygonOffsetUnits: 1
                    })
                );
                scene.add(proxy);
                proxies.set(b, proxy);
            }
        }
        light.matrixAutoUpdate = light.matrixWorldAutoUpdate = true;
        light.left = light.bottom = -span / 2;
        light.right = light.top = span / 2;
        light.near = 1;
        light.far = 10001;
        light.updateProjectionMatrix();
        light.up.set(0, 0, 1);
        light.position.copy(centre).addScaledVector(sun, 5001);
        light.lookAt(centre);
        light.updateMatrixWorld();
        // Lock the light's texel grid to the ground as the flight advances.
        const e = light.matrixWorldInverse.elements;
        for (const k of [12, 13]) e[k] = (Math.round((e[k] * size) / span) * span) / size;
        light.matrixWorld.copy(light.matrixWorldInverse).invert();
        light.matrixAutoUpdate = false;
        light.matrixWorldAutoUpdate = false;
        cast.multiplyMatrices(light.projectionMatrix, light.matrixWorldInverse);
        const current = renderer.getRenderTarget();
        try {
            renderer.setRenderTarget(target);
            renderer.clear(false, true, false);
            renderer.render(scene, light);
        } finally {
            renderer.setRenderTarget(current);
        }
        anchor.copy(centre);
        lastSun.copy(sun);
        params.y = size;
        params.z = light.far - light.near;
        passes++;
    }
    function update(urban, city, metres, enabled, tier, regions) {
        params.x = 0;
        if (
            !enabled ||
            failed ||
            tier < 1 ||
            !urban?.root?.visible ||
            !city ||
            metres > 3900 ||
            !renderer.getRenderTarget
        ) {
            if (target) reset();
            return;
        }
        const size = Math.min(renderer.capabilities?.maxTextureSize || 2048, tier >= 2 ? 2816 : 1536);
        // Road/terrain revisions can replace every block while retaining
        // the same city object. Never cast a stale block alongside its replacement.
        if (previous !== city || (target && size !== target.width) || (firstBatch && firstBatch !== urban.batches[0]))
            reset();
        previous = city;
        firstBatch = urban.batches[0];
        urban.root.updateWorldMatrix(true, false);
        camera.updateMatrixWorld();
        cityEyeMatrix(eye, urban.root, camera, radius);
        sun.copy(celestial.terrainUniforms.atlasStarPosition.value).transformDirection(
            urban.root.matrixWorld.clone().invert()
        );
        if (sun.y <= 0.015) return;
        // Cover the forward view as well as the feet. For vertical views the
        // focus stays beneath the camera. Quantize only the light map origin.
        const wide = metres > 700,
            span = wide ? 4200 : 1970;
        centre.set(0, 0, -Math.min(610, metres * 3.3)).applyMatrix4(eye);
        centre.y = eye.elements[13] - metres;
        const key = regions.current.key;
        const t = now();
        let levels = 0;
        for (const b of urban.batches) levels += b.levels.version;
        const pending = levels !== lastLevels || !!regions.previous;
        if (
            !target ||
            key !== revision ||
            centre.distanceToSquared(anchor) > (wide ? 300 : 95) ** 2 ||
            lastSun.distanceToSquared(sun) > 0.000006 ||
            (pending && t - lastUpdate > 115) ||
            (blending && !regions.previous) ||
            light.right !== span / 2
        ) {
            try {
                render(urban, span, size);
                revision = key;
                lastLevels = levels;
                blending = !!regions.previous;
                lastUpdate = t;
            } catch (error) {
                failed = true;
                reset();
                console.warn('城市投影已退回高度场', error);
                return;
            }
        }
        clip.multiplyMatrices(cast, eye);
        params.x = THREE.MathUtils.smoothstep(sun.y, 0.015, 0.1) * (1 - THREE.MathUtils.smoothstep(metres, 2700, 3900));
    }
    return {
        uniforms,
        update,
        reset,
        dispose: reset,
        diagnostics: () => ({
            active: params.x > 0,
            passes,
            failed,
            casters: proxies.size,
            size: target?.width || 0,
            gpuBytes: target ? target.width ** 2 * 5 : 0
        })
    };
}
