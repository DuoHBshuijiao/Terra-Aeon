import * as THREE from 'three';
import { finishGLSL } from './globe-finish.js';

// A compact shell pass between individual stems and the distant pasture.
// Reuse the exact stitched, morphed terrain attributes. The screen buffer
// supplies the visible root, its ecological mask and all existing lighting.
const vertex = `
    uniform vec3 tileCentre, localBase;
    uniform float radius;
    varying vec3 root, field;
    varying float fraction, facing, hanging;
    void main(){
        vec3 up=normalize(mat3(modelViewMatrix)*(tileCentre+position));
        root=(modelViewMatrix*vec4(position,1.)).xyz*radius;
        field=localBase+position*(radius/512.);
        float distanceM=length(root);
        facing=abs(dot(normalize(normalMatrix*normal),normalize(root)));
        float level=float(gl_InstanceID);
        hanging=step(5.5,level);
        fraction=hanging>.5 ? .12+.29*(level-6.) : .09+.176*level;
        // Keep a resolvable tuft on grazing silhouettes as blades become
        // subpixel. The downward shells wrap around the turf over sea cliffs.
        float reach=smoothstep(5.,23.,distanceM)*(1.-smoothstep(3200.,4900.,distanceM));
        float height=.49+.30*smoothstep(30.,100.,distanceM)+.64*smoothstep(105.,365.,distanceM)
                     +2.23*smoothstep(380.,1720.,distanceM)+2.1*smoothstep(1700.,4100.,distanceM);
        vec3 outwards=normalMatrix*normal;
        outwards-=up*dot(up,outwards);
        vec3 lift=up*height;
        if(hanging>.5) lift=outwards*.65-up*min(3.4,1.32+height);
        gl_Position=projectionMatrix*vec4((root+lift*reach*fraction)/radius,1.);
    }
`;
const fragment = `
    ${finishGLSL}
    uniform sampler2D sceneColour, sceneDepth;
    uniform highp sampler3D coverNoise;
    uniform vec2 projection, clipMetres;
    uniform float clockTime, pixelAngle;
    varying vec3 root, field;
    varying float fraction, facing, hanging;
    void main(){
        float range=length(root);
        if(range<5.||range>4900.) discard;
        vec2 st=.5-.5*projection*root.xy/root.z;
        if(any(lessThan(st,vec2(0.)))||any(greaterThan(st,vec2(1.))))discard;
        vec4 base=textureLod(sceneColour,st,0.);
        float signal=1.-base.a;
        if(signal<.008||signal>.214)discard;
        float rimMask=smoothstep(.163,.206,signal);
        if(hanging>.5&&rimMask<.03)discard;
        // A trailing root uses the reserved band above pasture. Don't
        // also paint a full upright tussock over that patch of cliff.
        float grass=min(1.,signal/.155)*(1.-rimMask);
        vec2 loc=gl_FragCoord.xy/vec2(textureSize(sceneDepth,0));
        float z=textureLod(sceneDepth,loc,0.).x;
        float visible=clipMetres.x/max(.00000001,1.-z+clipMetres.y*z);
        if(visible+.005<clipMetres.x/(1.-gl_FragCoord.z+clipMetres.y*gl_FragCoord.z)) discard;
        float soil=textureLod(sceneDepth,st,0.).x;
        float atRoot=clipMetres.x/max(.00000001,1.-soil+clipMetres.y*soil);
        if(abs(atRoot+root.z)>.12+.017*range)discard;
        // Fixed bands in body coordinates. Filtering across the narrow
        // axis preserves spikes rather than averaging an entire hillside
        // into one colour when the camera skims it.
        float footprint=range*pixelAngle;
        vec4 drift=textureLod(coverNoise,field*.5,0.);
        vec4 tuft=textureLod(coverNoise,field*2.,max(0.,log2(.24*footprint)));
        float breeze=sin(dot(field,vec3(7.,13.,-6.))*6.283185+tuft.a*3.-clockTime*1.85);
        vec3 swept=field+vec3(.00018,0.,-.00024)*fraction*(.65*breeze+.59);
        vec4 fibres=textureLod(coverNoise,swept*13.,max(0.,log2(1.22*footprint)));
        vec4 spikes=textureLod(coverNoise,swept*76.,max(0.,log2(6.1*footprint)));
        float fibre=mix(spikes.r+.44*(spikes.a-.5),fibres.g+.36*(fibres.b-.5),smoothstep(.036,.26,footprint));
        fibre=mix(fibre,tuft.r+.34*(tuft.a-.5),smoothstep(.28,1.85,footprint));
        float clump=.74*(tuft.a-.5)+.49*(drift.r-.5)+.37*(drift.a-.5);
        float rim=pow(1.-min(facing,1.),2.);
        float tips=.66+clump+1.35*(fibre-.5)+.14*rim;
        float fade=smoothstep(5.,19.,range)*(1.-smoothstep(2300.,4900.,range));
        float thick=sqrt(grass)*fade*tips;
        if(hanging>.5) thick=fade*sqrt(rimMask)*(.46+.68*clump+1.41*(fibre-.5)+.78*(fibres.a-.5));
        if(thick<fraction)discard;
        float shade=.55+.81*fraction+.78*(fibre-.5)+.88*clump;
        vec3 colour=base.rgb*clamp(shade,.37,1.77);
        colour+=base.rgb*vec3(.74,.68,.29)*rim*fraction;
        colour+=base.rgb*vec3(.11,.104,.032)*breeze*fraction;
        if(hanging>.5)colour=base.rgb*vec3(.65,.72,.45)*clamp(1.25-.62*fraction+.88*clump+.63*(fibre-.5),.34,1.48);
        gl_FragColor=vec4(finishScene(colour,loc,range),1.);
        #include <colorspace_fragment>
    }
`;

export function createSwardShell(layer, buffers, radius, noise) {
    const field = new THREE.Group();
    field.matrixAutoUpdate = false;
    field.renderOrder = 1;
    layer.add(field);
    const uniforms = {
        ...buffers,
        radius: { value: radius },
        coverNoise: noise,
        tileCentre: { value: new THREE.Vector3() },
        localBase: { value: new THREE.Vector3() }
    };
    const material = new THREE.ShaderMaterial({ uniforms, vertexShader: vertex, fragmentShader: fragment });
    const pool = [];
    let count = 0;
    const centre = new THREE.Vector3();
    function bind() {
        const v = uniforms.localBase.value.copy(this.position).multiplyScalar(radius / 512);
        v.set(v.x % 8, v.y % 8, v.z % 8);
        uniforms.tileCentre.value.copy(this.position);
        material.uniformsNeedUpdate = true;
    }
    function prepare(group, camera, enabled) {
        field.clear();
        count = 0;
        if (!enabled || !noise?.value) return;
        field.matrix.copy(group.matrixWorld);
        field.matrixWorldNeedsUpdate = true;
        for (const tile of group.children) {
            if (tile.userData.tile.z < 10) continue;
            const bounds = tile.geometry.boundingSphere;
            centre.copy(bounds.center).applyMatrix4(tile.matrixWorld);
            const near = (centre.distanceTo(camera.position) - bounds.radius) * radius;
            if (near > 4900) continue;
            let mesh = pool[count];
            if (!mesh) {
                mesh = new THREE.InstancedMesh(tile.geometry, material, 10);
                mesh.frustumCulled = false;
                mesh.onBeforeRender = bind;
                pool.push(mesh);
            }
            mesh.geometry = tile.geometry;
            mesh.position.copy(tile.position);
            mesh.count = near > 2600 ? 4 : near > 1100 ? 6 : 10;
            field.add(mesh);
            count++;
        }
    }
    function reset() {
        field.clear();
        for (const mesh of pool) mesh.dispose();
        pool.length = count = 0;
    }
    return {
        prepare,
        reset,
        stats: () => ({ tiles: count, bytes: pool.length * 10 * 16 * 4 }),
        dispose() {
            reset();
            field.removeFromParent();
            material.dispose();
        }
    };
}
