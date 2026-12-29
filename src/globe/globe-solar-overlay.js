import * as THREE from 'three';

export const solarOverlayGLSL = `
uniform vec3 sun, gold, blue, white, mint;
uniform float polarY, dpr;
uniform bool guides;
const vec3 ink = vec3(.005, .014, .028);
vec4 solarLayer(vec3 radial, vec2 sunPx, vec2 sitePx) {
    vec4 layer = vec4(0.);
    if (guides) {
        vec3 n = normalize(radial);
        float edge = abs(n.y) - polarY;
        float px = max(1e-7, fwidth(n.y) * dpr);
        float cap = smoothstep(-.5, .5, edge / px);
        float rim = 1. - smoothstep(.3, 1., abs(edge) / px);
        // The polar caps shrink to nothing at the equinoxes.
        float coverage = min(1., (1. - polarY) / px);
        layer = vec4(n.y * sun.y > 0. ? gold : blue, (.12 * cap + .72 * rim) * coverage);
        float incidence = dot(n, sun);
        float line = abs(incidence) / max(1e-7, fwidth(incidence) * dpr);
        if (line < 1.65) layer = vec4(mix(white, ink, smoothstep(.4, 1., line)),
            .94 * (1. - smoothstep(1., 1.65, line)));
        float r = distance(gl_FragCoord.xy, sunPx) / dpr;
        if (r < 7.) layer = vec4(mix(gold, ink, smoothstep(4.5, 5.5, r)), 1. - smoothstep(6., 7., r));
    }
    float r = distance(gl_FragCoord.xy, sitePx) / dpr;
    float mark = min(r, abs(r - 10.) + .9);
    if (mark < 3.5) layer = vec4(mix(mint, ink, smoothstep(1.5, 2.5, mark)), 1. - smoothstep(2.5, 3.5, mark));
    return layer;
}`;

// Use the world's own front faces so map annotations clip to the limb and
// never shine through the back of the sphere. All directions are body-fixed.
export function createSolarOverlay(spin) {
    const uniforms = {
        sun: { value: new THREE.Vector3() },
        site: { value: new THREE.Vector3() },
        guides: { value: false },
        polarY: { value: 1 },
        size: { value: new THREE.Vector2() },
        dpr: { value: 1 },
        gold: { value: new THREE.Color('#ffd064') },
        blue: { value: new THREE.Color('#99acff') },
        white: { value: new THREE.Color('#fff9ec') },
        mint: { value: new THREE.Color('#5bffe4') }
    };
    const material = new THREE.ShaderMaterial({
        uniforms,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
        vertexShader: `
            uniform vec3 sun, site;
            uniform vec2 size;
            varying vec3 radial;
            varying vec2 sunPx, sitePx;
            vec2 projectPoint(vec3 point) {
                vec4 p = modelViewMatrix * vec4(point, 1.);
                // A zero vector denotes no selected site.
                if (dot(p.xyz, mat3(modelViewMatrix) * point) >= 0.) return vec2(-100.);
                vec4 clip = projectionMatrix * p;
                return (clip.xy / clip.w + 1.) * size * .5;
            }
            void main() {
                radial = position;
                sunPx = projectPoint(sun);
                sitePx = projectPoint(site);
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
            }`,
        fragmentShader: `
            ${solarOverlayGLSL}
            varying vec3 radial;
            varying vec2 sunPx, sitePx;
            void main() {
                vec4 layer = solarLayer(radial, sunPx, sitePx);
                if (layer.a < .001) discard;
                gl_FragColor = layer;
                #include <colorspace_fragment>
            }`
    });
    const overlay = new THREE.Mesh(spin.getObjectByName('main-world').geometry, material);
    overlay.name = 'solar-guides';
    overlay.visible = false;
    overlay.renderOrder = 5;
    overlay.onBeforeRender = (renderer) => {
        renderer.getDrawingBufferSize(uniforms.size.value);
        uniforms.dpr.value = renderer.getPixelRatio();
    };
    spin.add(overlay);
    return {
        uniforms,
        overlay,
        update({ localSun, declination }, site, showGuides, showWorld) {
            overlay.visible = showWorld && (showGuides || Boolean(site));
            if (!overlay.visible) return;
            uniforms.guides.value = showGuides;
            uniforms.sun.value.fromArray(localSun);
            uniforms.polarY.value = Math.cos(THREE.MathUtils.degToRad(declination));
            if (site) {
                const a = THREE.MathUtils.degToRad(site.lat);
                const b = THREE.MathUtils.degToRad(site.lon);
                uniforms.site.value.set(Math.cos(a) * Math.cos(b), Math.sin(a), -Math.cos(a) * Math.sin(b));
            } else uniforms.site.value.set(0, 0, 0);
        },
        dispose() {
            overlay.removeFromParent();
            material.dispose();
        }
    };
}
