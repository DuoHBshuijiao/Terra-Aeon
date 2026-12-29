import * as THREE from 'three';
import { weatherVisibilityKm } from './globe-visibility.js';
import { readCloudVolume as readVolume } from './globe-weather.js';

const { smoothstep, clamp } = THREE.MathUtils;
const tau = 2 * Math.PI;
const span = 32;

// Vertical version of atlasCloudWeather + atlasCanopyLight. No solar
// displacement: a mountain in shadow is not an indication of rainfall.
function columnSampler(u) {
    const a = new THREE.Vector3(),
        b = new THREE.Vector3(),
        offset = new THREE.Vector3();
    const cell = new THREE.Vector4(),
        other = new THREE.Vector4();
    const shift = new THREE.Vector3(0.23, 0.68, 0.49);
    return (up, velocity, weather, height) => {
        const image = u.atlasCloudCover?.value?.image;
        const deck = u.atlasCloudDeck?.value;
        const flow = u.atlasCloudFlow?.value,
            local = u.atlasLocalFlow?.value;
        if (!image?.data || !flow || !local || !deck || height >= deck.x + deck.y) return 0;
        a.copy(up).addScaledVector(velocity, -flow.x).multiplyScalar(1.63);
        b.copy(up).addScaledVector(velocity, -flow.y).multiplyScalar(1.63).add(shift);
        readVolume(image, a, cell).lerp(readVolume(image, b, other), flow.z);
        const front = 0.7 * cell.x + 0.3 * cell.y,
            cirrus = 0.55 * cell.z;
        offset.set(cell.y - 0.5, cell.x - 0.5, cell.w - 0.5).multiplyScalar(0.28);
        a.multiplyScalar(5.31).add(offset);
        b.multiplyScalar(5.31).add(offset);
        readVolume(image, a, cell).lerp(readVolume(image, b, other), flow.z);
        const ring = smoothstep(Math.hypot(up.x, up.z), 0, 0.045);
        const humidity = 0.43 + (weather.humidity - 0.43) * ring;
        const lift = 0.48 * humidity + 0.52 * (0.17 + (weather.condensation - 0.17) * ring);
        const growth = smoothstep(front * 0.63 + cell.y * 0.25 + cell.w * 0.12 + lift * 0.57, 0.72, 0.98);
        const high = smoothstep(cirrus + 0.45 * cell.z, 0.49, 0.87) * (0.12 + 0.28 * humidity);
        const bank = Math.min(0.97, high + growth * (0.6 + 0.34 * cell.x));
        // Thin cirrus alone cannot produce a shower.
        if (growth <= 0.015) return 0;
        const base = Math.max(height, deck.x),
            depth = deck.x + deck.y - base;
        const moisture = 0.183 * (bank - 0.85) - 0.026;
        let density = 0;
        for (let i = 0; i < 8; i++) {
            const h = base + (depth * (i + 0.5)) / 8;
            const t = (h - deck.x) / deck.y;
            const scale = (1.63 * (deck.w + (h - deck.z) * (1 - 0.59))) / 23;
            a.copy(up)
                .multiplyScalar(scale)
                .addScaledVector(velocity, (-local.x * 1.63 * deck.w) / 23);
            b.copy(up)
                .multiplyScalar(scale)
                .addScaledVector(velocity, (-local.y * 1.63 * deck.w) / 23)
                .addScaledVector(shift, deck.w / 23);
            readVolume(image, a, cell).lerp(readVolume(image, b, other), local.z);
            const water = 0.61 * cell.x + 0.47 * cell.y + 0.044 * cell.w - 0.062 + moisture;
            const edge = 0.508 + 0.275 * (1 - smoothstep(t, 0, 0.258)) + 0.086 * t * t + 0.112 * smoothstep(t, 0.67, 1);
            density += smoothstep(t, 0, 0.145) * (1 - smoothstep(t, 0.85, 1)) * smoothstep(water, edge, edge + 0.064);
        }
        const optical = (density * depth * smoothstep(bank, 0.031, 0.213) * 2.53) / 8;
        return (1 - Math.exp(-optical)) * smoothstep(growth, 0.015, 0.36);
    };
}

// The seasonal payload contains condensation potential (quarterly rain
// and orographic lift), moisture and frozen cover. It does not contain
// instantaneous precipitation rates or air temperature.
export function precipitationPotential(weather) {
    if (!weather) return { strength: 0, snow: 0 };
    const { snow, ice, east, north, humidity, condensation } = weather;
    if (![snow, ice, east, north, humidity, condensation].every(Number.isFinite)) return { strength: 0, snow: 0 };
    const cold = smoothstep(Math.max(snow, ice), 0.12, 0.7);
    const moist = smoothstep(humidity, 0.12 - 0.08 * cold, 0.55 - 0.29 * cold);
    const lift = smoothstep(condensation, 0.25 - 0.14 * cold, 0.75 - 0.31 * cold);
    return { strength: moist * lift, snow: cold };
}

// Body-fixed XYZ, not longitude or screen coordinates. Camera motion is
// subtracted in metres on the CPU before wrapping the particle lattice.
// Every face of the periodic box lies outside the visible sphere.
const vertexShader = `
    uniform vec3 rainOrigin, mistOrigin, snowOrigin, dropVelocity;
    uniform vec4 rainWind; // horizontal m/s and availability of local weather
    uniform vec4 particleShape; // eddy radius, flake scale, streak length and width scales
    uniform float radius, seconds, intensity, snow, light;
    uniform uint worldSeed;
    varying vec2 coord;
    varying vec3 particle;
    highp uvec4 scatter(highp uvec4 n) {
        n = (n ^ (n >> 16u)) * 0x7feb352du;
        n = (n ^ (n >> 15u)) * 0x846ca68bu;
        return n ^ (n >> 16u);
    }
    void main() {
        uint id = uint(gl_InstanceID);
        vec4 seed = vec4(scatter(4u * id + uvec4(0u,1u,2u,3u) + worldSeed)) / 4294967296.;
        // A slot above the maximum flake density can carry a finer, more
        // distant streak. Fade out before crossing into the snow population.
        bool odd = (id & 1u) == 1u;
        bool fine = odd && rainWind.w>0. && seed.w>1.14*snow;
        bool flake = odd && !fine;
        float density = intensity * (flake ? snow : 1. - snow);
        float threshold = fine ? fract(seed.w*47.13+seed.y*31.17) : seed.w;
        float alpha = smoothstep(0.,.14,1.14*density-threshold);
        if(fine) alpha *= smoothstep(0.,.14,seed.w-1.14*snow);
        float box = fine ? ${2 * span}. : ${span}.;
        vec3 p = seed.xyz * box + (fine ? mistOrigin : (flake ? snowOrigin : rainOrigin));
        float phase = seed.x*6.283185;
        float size = fract(17.13*seed.w+seed.z*9.7);
        vec3 velocity = dropVelocity;
        // Independent eddies prevent an entire curtain moving in lockstep.
        // Integer phase frequencies keep the offsets continuous across wrap.
        if (flake) p += particleShape.x * sin(vec3(phase,phase*2.,phase*4.) + seconds * vec3(3.,5.,4.));
        else {
            p += .043 * dropVelocity * sin(phase*2. + seconds*(5. + floor(seed.y*6.)));
            // Small droplets follow eddies more closely. The projected
            // streak uses the derivative of the same lateral displacement.
            float rate = 4.+floor(seed.z*4.);
            float gust = phase + seconds*rate;
            vec3 sway = rainWind.xyz*(.065+.084*(1.-size));
            p += sway*sin(gust);
            velocity += sway*(.41*rate*cos(gust));
        }
        p = mod(p + .5*box,box) - .5*box;
        mat3 toEye = mat3(modelViewMatrix);
        vec3 eye = toEye * p;
        float d = length(p);
        alpha *= fine ? .77*smoothstep(4.,9.,d)*(1.-smoothstep(22.,31.6,d)) :
            smoothstep(.52,1.7,d)*(1.-smoothstep(9.,15.8,d));
        if (alpha < .008 || eye.z >= -.24) {
            gl_Position = vec4(2.,2.,2.,1.);
            return;
        }
        coord = position.xy;
        if (flake) {
            float turn = phase + seconds * (1.+floor(5.*size));
            vec2 cs = vec2(cos(turn),sin(turn));
            float width = (.009+.015*size+.0012*d)*particleShape.y;
            eye.xy += mat2(cs.x,cs.y,-cs.y,cs.x)*coord*width;
            alpha *= (.52+.42*size) * (.86+.14*cos(2.*turn));
        } else {
            vec3 trail = toEye*velocity;
            vec3 across = cross(trail,eye);
            vec2 scale = particleShape.zw*(fine ? vec2(.71,.68) : vec2(1.));
            eye += trail*coord.y*(.006+.009*size)*scale.x +
                across/max(.001,length(across))*coord.x*(.0026+.0021*size+.00105*d)*scale.y;
            alpha *= (.31+.28*size)*(1.-.38*smoothstep(2.,13.,d));
        }
        particle = vec3(flake ? 1. : 0., alpha, light);
        gl_Position = projectionMatrix * vec4(eye/radius,1.);
    }`;

const fragmentShader = `
    uniform sampler2D sceneDepth;
    uniform bool composite;
    varying vec2 coord;
    varying vec3 particle;
    void main() {
        if (composite) {
            float depth = texelFetch(sceneDepth,ivec2(gl_FragCoord.xy),0).r;
            if (gl_FragCoord.z > depth) discard;
        }
        float alpha = particle.y;
        vec3 color;
        if (particle.x>.5) {
            float r = length(coord);
            float arms = .5+.5*cos(6.*atan(coord.y,coord.x+.00001));
            float edge = .62+.32*arms;
            alpha *= 1.-smoothstep(.16,edge,r);
            color = vec3(.79,.85,.96);
        } else {
            float tip = abs(coord.y);
            alpha *= (1.-smoothstep(.04,.99,abs(coord.x))) * (1.-tip*tip);
            color = vec3(.63,.76,.89);
        }
        gl_FragColor = vec4(color*particle.z,alpha);
        #include <colorspace_fragment>
    }`;

export function createPrecipitation({ celestial, terrain, camera }) {
    const u = celestial.terrainUniforms;
    const column = columnSampler(u);
    const radius = terrain.radiusKm * 1000;
    const east = new THREE.Vector3(),
        north = new THREE.Vector3(),
        wind = new THREE.Vector3();
    const rainTravel = new THREE.Vector3(),
        snowTravel = new THREE.Vector3(),
        eye = new THREE.Vector3(),
        sun = new THREE.Vector3();
    const uniforms = {
        rainOrigin: { value: new THREE.Vector3() },
        mistOrigin: { value: new THREE.Vector3() },
        rainWind: { value: new THREE.Vector4(0, 0, 0, 0) },
        snowOrigin: { value: new THREE.Vector3() },
        dropVelocity: { value: new THREE.Vector3() },
        particleShape: { value: new THREE.Vector4(0.34, 1, 1, 1) },
        radius: { value: radius },
        worldSeed: { value: terrain.seed >>> 0 },
        seconds: { value: 0 },
        sceneDepth: { value: null },
        composite: { value: false },
        intensity: { value: 0 },
        snow: { value: 0 },
        light: { value: 0 }
    };
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    geometry.instanceCount = 0;
    const material = new THREE.ShaderMaterial({
        vertexShader,
        fragmentShader,
        uniforms,
        side: THREE.DoubleSide,
        forceSinglePass: true,
        transparent: true,
        // The optical scene stores the water column in alpha. Preserve
        // that data even when a bright snowflake crosses a dark lake.
        blending: THREE.CustomBlending,
        blendSrc: THREE.SrcAlphaFactor,
        blendDst: THREE.OneMinusSrcAlphaFactor,
        blendSrcAlpha: THREE.ZeroFactor,
        blendDstAlpha: THREE.OneFactor,
        depthTest: true,
        depthWrite: false
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'surface-precipitation';
    mesh.visible = mesh.frustumCulled = false;
    mesh.renderOrder = 7;
    celestial.spin.add(mesh);
    // Draw each drop exactly once. In the optical path, postponing the draw
    // keeps a flake 2 m away from taking on the fog of a mountain behind it.
    // The body-fixed mesh always belongs to spin, including on renderer errors.
    const overlay = new THREE.Mesh(geometry, material);
    overlay.frustumCulled = overlay.matrixAutoUpdate = false;
    overlay.renderOrder = mesh.renderOrder;
    function endComposite() {
        if (!uniforms.composite.value) return;
        overlay.removeFromParent();
        uniforms.sceneDepth.value = null;
        uniforms.composite.value = false;
        mesh.visible = true;
    }
    function beginComposite(layer, depth) {
        if (!mesh.visible || !depth || disposed) return;
        mesh.visible = false;
        uniforms.composite.value = true;
        uniforms.sceneDepth.value = depth;
        overlay.matrix.copy(celestial.spin.matrixWorld);
        layer.add(overlay);
    }
    let previous = NaN,
        cloud = 0,
        mode = null,
        visibilityKm = 0,
        weight = 0,
        disposed = false;
    function reset() {
        endComposite();
        previous = NaN;
        mode = null;
        visibilityKm = weight = 0;
        cloud = uniforms.intensity.value = uniforms.snow.value = geometry.instanceCount = 0;
        mesh.visible = false;
        return false;
    }
    function origin(travel, target, outer) {
        for (const k of ['x', 'y', 'z']) {
            travel[k] %= outer ? 2 * span : span;
            target[k] = (travel[k] - eye[k]) % span;
            if (outer) outer[k] = (travel[k] - eye[k]) % (2 * span);
        }
    }
    function update(up, metres, enabled, sunshine = 1, quality = 1, now = performance.now(), weather = null) {
        if (
            disposed ||
            !enabled ||
            !(metres >= 0 && metres < 240) ||
            u.atlasSeasonView?.value !== 0 ||
            !u.atlasTerrain?.value ||
            (!weather && (!u.atlasClimateReady?.value || !u.atlasCloudReady?.value || !u.atlasCloudOpacity?.value))
        )
            return reset();
        const c = Math.hypot(up.x, up.z);
        // A resolved weather sample already includes local cloud formation,
        // wind and precipitation phase. Only old worlds need the column test.
        const sample =
            weather ??
            celestial.climateStats?.((Math.atan2(-up.z, up.x) * 360) / tau, (Math.atan2(up.y, c) * 360) / tau)?.sample;
        if (!sample || !Number.isFinite(sample.east) || !Number.isFinite(sample.north)) return reset();
        const potential = weather ? null : precipitationPotential(sample);
        const strength = weather ? sample.intensity : potential.strength;
        const snow = weather ? sample.snow : potential.snow;
        if (
            !Number.isFinite(strength) ||
            !Number.isFinite(snow) ||
            strength <= 0 ||
            strength > 1 ||
            snow < 0 ||
            snow > 1
        )
            return reset();
        east.set(up.z, 0, -up.x).normalize();
        north.crossVectors(up, east);
        wind.copy(east)
            .multiplyScalar(sample.east)
            .addScaledVector(north, sample.north)
            .multiplyScalar(smoothstep(c, 0, 0.07));
        const distance = camera.position.length();
        weight = 1 - smoothstep(metres, 82, 240);
        let amount = strength * weight;
        if (weather) {
            mode = weather.mode;
            cloud = weather.cloud ?? 0;
            visibilityKm =
                Number.isFinite(weather.visibilityKm) && weather.visibilityKm > 0
                    ? weather.visibilityKm
                    : weatherVisibilityKm(strength, snow);
            uniforms.particleShape.value.set(
                0.21 + 0.17 * amount,
                0.77 + 0.35 * amount,
                0.5 + 0.61 * amount,
                0.76 + 0.28 * amount
            );
        } else {
            mode = null;
            visibilityKm = 0;
            cloud = column(up, wind, sample, (distance - 1) * terrain.radiusKm);
            amount *= smoothstep(cloud, 0.24, 0.92) * Math.sqrt(u.atlasCloudOpacity.value);
            if (!(amount > 0.025)) return reset();
            uniforms.particleShape.value.set(0.34, 1, 1, 1);
        }
        const dt = Number.isFinite(previous) ? clamp((now - previous) / 1000, 0, 0.1) : 0;
        previous = now;
        eye.copy(up).multiplyScalar(distance * radius);
        if (weather) uniforms.rainWind.value.set(wind.x, wind.y, wind.z, 1);
        else uniforms.rainWind.value.setScalar(0);
        uniforms.dropVelocity.value
            .copy(wind)
            .multiplyScalar(weather ? 0.7 : 0.45)
            .addScaledVector(up, -7.4);
        rainTravel.addScaledVector(uniforms.dropVelocity.value, dt);
        snowTravel.addScaledVector(wind, 0.64 * dt).addScaledVector(up, -1.17 * dt);
        origin(rainTravel, uniforms.rainOrigin.value, uniforms.mistOrigin.value);
        origin(snowTravel, uniforms.snowOrigin.value);
        uniforms.seconds.value = (uniforms.seconds.value + dt * 0.41) % tau;
        const altitude =
            u.atlasDayNight?.value && u.atlasStarPosition
                ? sun.copy(u.atlasStarPosition.value).normalize().dot(camera.position) / distance
                : 0.8;
        const day = smoothstep(altitude, -0.1, 0.27);
        uniforms.light.value = 0.006 + day * (0.5 + 0.42 * clamp(sunshine, 0, 1));
        uniforms.intensity.value = weather ? amount : amount * (0.46 + 0.54 * day);
        uniforms.snow.value = snow;
        geometry.instanceCount = quality < 1 ? 8192 : quality < 2 ? 32768 : 49152;
        mesh.visible = true;
        return true;
    }
    function diagnostics() {
        const bytes = disposed ? 0 : geometry.index.array.byteLength + geometry.attributes.position.array.byteLength;
        return {
            visible: mesh.visible,
            instances: geometry.instanceCount,
            intensity: uniforms.intensity.value,
            snow: uniforms.snow.value,
            cloud,
            mode,
            visibilityKm,
            altitudeWeight: weight,
            cpuBytes: bytes,
            gpuBytes: bytes
        };
    }
    function dispose() {
        if (disposed) return;
        disposed = true;
        reset();
        mesh.removeFromParent();
        geometry.dispose();
        material.dispose();
    }
    return { update, reset, diagnostics, beginComposite, endComposite, dispose };
}
