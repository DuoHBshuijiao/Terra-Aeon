import * as THREE from 'three';
import { cycles, observeSun } from './globe-motion.js';
import { weatherVisibilityKm } from './globe-visibility.js';

const { clamp, lerp, smoothstep, degToRad } = THREE.MathUtils;
const types = ['clear', 'cirrus', 'cumulus', 'stratocumulus', 'overcast', 'shower'];
const coreKm = 75;
const outerKm = 190;
const durationMs = 3000;
const visibleRate = 0.025;

// One cycle lasts roughly 18 hours on an Earth-sized world. Use an integral
// number per local year and reduce hours before conversion to shader floats.
export function cloudClock(config = {}) {
    const year = config.rotationPeriodHours * config.orbitalPeriodDays || 8766;
    const radius = config.radiusKm || 6371;
    const cycles = Math.max(1, Math.round(year / Math.min(24, radius / 350)));
    const localCycles = Math.max(1, Math.round(year * 3));
    const flow = new THREE.Vector4();
    const local = new THREE.Vector4();
    function trace(hours, count, target) {
        const distance = (3.6 * year) / (count * radius); // radians per m/s per cycle
        const elapsed = ((hours % year) / year) * count;
        const t = elapsed - Math.floor(elapsed);
        const a = t - 0.5;
        const b = t < 0.5 ? t : t - 1;
        const f = 2 * Math.abs(a);
        target.set(a * distance, b * distance, f * f * (3 - 2 * f), t);
    }
    function seek(hours) {
        trace(hours, cycles, flow);
        trace(hours, localCycles, local);
    }
    seek(0);
    return { flow, local, seek };
}

// Slowly move the synoptic pattern through the same periodic volume, so the
// short wind traces don't replay identical fronts every cycle. The harmonics
// close over one orbit. Seeking a date never integrates intervening months.
function weatherDrift(phase, days, out) {
    const angle = 2 * Math.PI * phase;
    const period = (length) => angle * Math.max(1, Math.round(days / length));
    return out.set(0.21 * Math.sin(period(13)), 0.13 * Math.cos(period(9)), 0.24 * Math.sin(period(17)), 0);
}

// Linear filtering of the existing power-of-two RGBA8 cloud volume. Use
// texel centres and repeat all three axes, including negative coordinates.
export function readCloudVolume({ width, data }, p, out) {
    const x = p.x * width - 0.5,
        y = p.y * width - 0.5,
        z = p.z * width - 0.5;
    const i = Math.floor(x),
        j = Math.floor(y),
        k = Math.floor(z);
    const u = x - i,
        v = y - j,
        w = z - k;
    const mask = width - 1;
    out.set(0, 0, 0, 0);
    for (let c = 0; c < 8; c++) {
        const a = (i + (c & 1)) & mask,
            b = (j + ((c >> 1) & 1)) & mask,
            d = (k + (c >> 2)) & mask;
        const offset = (a + width * (b + width * d)) * 4;
        const weight = ((c & 1 ? u : 1 - u) * (c & 2 ? v : 1 - v) * (c & 4 ? w : 1 - w)) / 255;
        out.x += data[offset] * weight;
        out.y += data[offset + 1] * weight;
        out.z += data[offset + 2] * weight;
        out.w += data[offset + 3] * weight;
    }
    return out;
}

// The same transfer as atlasWeatherField below. High wisps contribute to
// coverage but only a moist, rising low/middle deck can produce rain. The
// less coherent green/alpha cells concentrate showers within a broad front.
function field(synoptic, cells, humidity, rain, out) {
    // Cold air can carry little vapour even where the seasonal rain and
    // terrain indicate condensation. Keep a moisture requirement for
    // frozen deserts and never reduce lift as either input increases.
    const saturation = Math.max(humidity, 0.6 * smoothstep(rain, 0.12, 0.48) * smoothstep(humidity, 0.035, 0.135));
    const lift = 0.48 * saturation + 0.52 * rain;
    const front = 0.7 * synoptic.x + 0.3 * synoptic.y;
    const bank = front * 0.63 + cells.y * 0.25 + cells.w * 0.12;
    const growth = smoothstep(bank + 0.57 * lift, 0.72, 0.98);
    const streak = 0.55 * synoptic.z + 0.45 * cells.z;
    const high = smoothstep(streak, 0.49, 0.87) * (0.12 + 0.28 * humidity);
    const cloud = Math.min(0.97, high + growth * (0.6 + 0.34 * cells.x));
    const updraft = 0.35 * cells.y + 0.65 * cells.w;
    const moisture = smoothstep(saturation, 0.12, 0.55) * smoothstep(rain, 0.14, 0.64);
    const wet = moisture * smoothstep(growth, 0.42, 0.8) * smoothstep(cloud, 0.49, 0.85);
    const intensity = wet * smoothstep(updraft, 0.51, 0.7);
    const tower = smoothstep(updraft, 0.53, 0.78) * smoothstep(intensity, 0.2, 0.55);
    const deck = 2 + smoothstep(growth, 0.26, 0.65) + smoothstep(cloud, 0.61, 0.87) + tower;
    const type = lerp(smoothstep(high, 0.02, 0.12), deck, smoothstep(growth, 0.03, 0.19));
    return out.set(cloud, type, intensity);
}

export const weatherGLSL = `
uniform vec4 atlasWeatherAnchor; // body normal and fade
uniform vec4 atlasWeatherLocal;  // coverage, continuous cloud type, precipitation, snow fraction
uniform vec4 atlasWeatherEdge;   // unit sphere chord lengths at core and outer edge
uniform vec4 atlasWeatherDrift;

vec3 atlasWeatherField(vec4 synoptic,vec4 cells,float humidity,float rain) {
    float saturation = max(humidity,.6*smoothstep(.12,.48,rain)*smoothstep(.035,.135,humidity));
    float lift = .48 * saturation + .52 * rain;
    float front = .7 * synoptic.x + .3 * synoptic.y;
    float bank = front * .63 + cells.y * .25 + cells.w * .12;
    float growth = smoothstep(.72,.98,bank + .57 * lift);
    float streak = .55 * synoptic.z + .45 * cells.z;
    float high = smoothstep(.49,.87,streak) * (.12 + .28 * humidity);
    float cloud = min(.97,high + growth * (.6 + .34 * cells.x));
    float updraft = .35 * cells.y + .65 * cells.w;
    float moisture = smoothstep(.12,.55,saturation) * smoothstep(.14,.64,rain);
    float wet = moisture * smoothstep(.42,.8,growth) * smoothstep(.49,.85,cloud);
    float intensity = wet * smoothstep(.51,.7,updraft);
    float tower = smoothstep(.53,.78,updraft) * smoothstep(.2,.55,intensity);
    float deck = 2. + smoothstep(.26,.65,growth) + smoothstep(.61,.87,cloud) + tower;
    float kind = mix(smoothstep(.02,.12,high),deck,smoothstep(.03,.19,growth));
    return vec3(cloud,kind,intensity);
}

vec3 atlasWeatherSample(vec3 p,vec4 synoptic,vec4 cells,float humidity,float rain) {
    vec3 natural = atlasWeatherField(synoptic,cells,humidity,rain);
    if(atlasWeatherAnchor.w <= 0.) return natural;
    float chord = distance(p,atlasWeatherAnchor.xyz);
    float weight = atlasWeatherAnchor.w * (1.-smoothstep(atlasWeatherEdge.x,atlasWeatherEdge.y,chord));
    vec3 blended = mix(natural,atlasWeatherLocal.xyz,weight);
    blended.z *= smoothstep(.35,.49,blended.x) * smoothstep(1.65,2.35,blended.y);
    return blended;
}
`;

function manualField(mode, amount) {
    const strength = clamp(amount, 0.1, 1);
    const type = types.indexOf(mode);
    if (mode === 'snow' || mode === 'rain') {
        return new THREE.Vector4(0.85 + 0.15 * strength, 4, strength, Number(mode === 'snow'));
    }
    if (mode === 'shower') return new THREE.Vector4(0.76 + 0.19 * strength, type, strength, 0);
    const cloud = [0, 0.11 + 0.19 * strength, 0.33 + 0.29 * strength, 0.58 + 0.23 * strength, 0.89 + 0.1 * strength];
    return type >= 0 ? new THREE.Vector4(cloud[type], type, 0, 0) : null;
}

function normal(lon, lat, out) {
    const c = Math.cos(degToRad(lat));
    return out.set(c * Math.cos(degToRad(lon)), Math.sin(degToRad(lat)), -c * Math.sin(degToRad(lon)));
}

// Blend amounts of liquid and frozen precipitation. A dry, warm sky
// fading to snow must not briefly rain while the flakes are appearing.
function snowBlend(rate, snow, target, t) {
    const a = rate * (1 - t);
    const b = target.z * t;
    return a + b > 0 ? (a * snow + b * target.w) / (a + b) : lerp(snow, target.w, t);
}

export function createWeather({ config = {}, climate, cover }) {
    const planet = { rotationPeriodHours: 24, orbitalPeriodDays: 365.25, axialTiltDegrees: 0, ...config };
    const radius = planet.radiusKm || 6371;
    const year = planet.rotationPeriodHours * planet.orbitalPeriodDays;
    const chord = (km) => 2 * Math.sin(km / (2 * radius));
    const anchor = new THREE.Vector4(0, 0, 0, 0);
    const local = new THREE.Vector4(0, 0, 0, 0);
    const edge = new THREE.Vector4(chord(coreKm), chord(outerKm), 0, 0);
    const drift = new THREE.Vector4();
    const uniforms = {
        atlasWeatherAnchor: { value: anchor },
        atlasWeatherLocal: { value: local },
        atlasWeatherEdge: { value: edge },
        atlasWeatherDrift: { value: drift }
    };
    let hours = 0,
        disposed = false,
        site = null,
        mode = 'auto',
        intensity = 0,
        transition = null;

    function seek(value) {
        if (disposed || !Number.isFinite(value)) return;
        hours = value;
        const elapsed = cycles(hours, year);
        weatherDrift(elapsed - Math.floor(elapsed), planet.orbitalPeriodDays, drift);
    }
    seek(0);

    function place(position) {
        site = position;
        if (site) {
            const up = normal(site.lon, site.lat, new THREE.Vector3());
            anchor.set(up.x, up.y, up.z, 0);
        } else {
            anchor.set(0, 0, 0, 0);
            local.set(0, 0, 0, 0);
        }
    }

    // Real elapsed time keeps a paused calendar interactive. With one patch
    // moving to another site, fade out at the old site before fading in at
    // the new one. Never slide the patch across the intervening landscape.
    function tick(nowMs = performance.now()) {
        if (!transition || disposed) return false;
        const { start, from, weight, target, position, relocate } = transition;
        const t = clamp((nowMs - start) / durationMs, 0, 1);
        if (!target) {
            anchor.w = weight * (1 - smoothstep(t, 0, 1));
            if (t === 1) place(null);
        } else if (relocate && t < 0.5) {
            anchor.w = weight * (1 - smoothstep(t, 0, 0.5));
        } else {
            if (site !== position) place(position);
            const f = smoothstep(t, relocate ? 0.5 : 0, 1);
            if (!weight || relocate || f === 1) {
                local.copy(target);
                anchor.w = f;
            } else {
                local.lerpVectors(from, target, f);
                local.w = snowBlend(from.z, from.w, target, f);
                anchor.w = lerp(weight, 1, f);
            }
        }
        if (t === 1) transition = null;
        return !!transition;
    }

    function setLocal(lon, lat, next, amount = 1, nowMs = performance.now()) {
        if (disposed || !Number.isFinite(nowMs)) return false;
        const target = manualField(next, amount);
        if (next !== 'auto' && (!target || !Number.isFinite(lon + lat + amount) || Math.abs(lat) > 90)) return false;
        tick(nowMs);
        mode = next;
        intensity = target ? clamp(amount, 0.1, 1) : 0;
        const position = target ? { lon, lat } : null;
        if (!target && !anchor.w) {
            transition = null;
            place(null);
            return true;
        }
        const relocate = target && anchor.w > 0 && normal(lon, lat, new THREE.Vector3()).distanceTo(anchor) > chord(1);
        transition = { start: nowMs, from: local.clone(), weight: anchor.w, target, position, relocate };
        tick(nowMs);
        return true;
    }

    // Scratch vectors and a private clock keep look-ahead independent of
    // the visible scene. Only four trilinear samples per location and hour.
    const clock = cloudClock(planet);
    const shift = new THREE.Vector3(0.23, 0.68, 0.49);
    const up = new THREE.Vector3(),
        eastward = new THREE.Vector3(),
        velocity = new THREE.Vector3(),
        a = new THREE.Vector3(),
        b = new THREE.Vector3(),
        curl = new THREE.Vector3(),
        weather = new THREE.Vector3();
    const offset = new THREE.Vector4(),
        synoptic = new THREE.Vector4(),
        cells = new THREE.Vector4(),
        other = new THREE.Vector4();
    function sample(lon, lat, offsetHours = 0) {
        const at = hours + offsetHours;
        if (disposed || !cover?.loaded || !Number.isFinite(lon + lat + at) || Math.abs(lat) > 90) return null;
        const elapsed = cycles(at, year);
        const phase = elapsed - Math.floor(elapsed);
        const air = climate?.sampleAtPhase?.(lon, lat, phase);
        const c = Math.cos(degToRad(lat));
        const ring = smoothstep(c, 0, 0.045);
        const humidity = air ? lerp(0.43, air.humidity, ring) : 0.51;
        const rain = air ? lerp(0.17, air.condensation, ring) : 0.25;
        const east = air?.east ?? 7 - 12 * Math.cos(5 * degToRad(lat));
        const north = air?.north ?? 2 * Math.sin(4 * degToRad(lat));
        const cold = air ? smoothstep(Math.max(air.snow, air.ice), 0.12, 0.7) : 0;
        normal(lon, lat, up);
        eastward.set(-Math.sin(degToRad(lon)), 0, -Math.cos(degToRad(lon)));
        velocity.crossVectors(up, eastward).multiplyScalar(north).addScaledVector(eastward, east);
        velocity.multiplyScalar(smoothstep(c, 0, 0.07));
        clock.seek(at);
        const { flow } = clock;
        weatherDrift(phase, planet.orbitalPeriodDays, offset);
        a.copy(up).addScaledVector(velocity, -flow.x).multiplyScalar(1.63).add(offset);
        b.copy(up).addScaledVector(velocity, -flow.y).multiplyScalar(1.63).add(shift).add(offset);
        const image = cover.texture.image;
        readCloudVolume(image, a, synoptic).lerp(readCloudVolume(image, b, other), flow.z);
        curl.set(synoptic.y - 0.5, synoptic.x - 0.5, synoptic.w - 0.5).multiplyScalar(0.28);
        a.multiplyScalar(5.31).add(curl);
        b.multiplyScalar(5.31).add(curl);
        readCloudVolume(image, a, cells).lerp(readCloudVolume(image, b, other), flow.z);
        field(synoptic, cells, humidity, rain, weather);
        const weight = anchor.w * (1 - smoothstep(up.distanceTo(anchor), edge.x, edge.y));
        const snow = weight === 1 ? local.w : snowBlend(weather.z, cold, local, weight);
        if (weight === 1) weather.copy(local);
        else weather.lerp(local, weight);
        // As in atlasWeatherSample, form a low deck before the first drops
        // and keep it until after the last. This covers the spatial edge as
        // well as time. Natural rain already requires cloud > .49 and growth
        // > .42 (kind > 2.35), so both factors are unity for any wet endpoint.
        weather.z *= smoothstep(weather.x, 0.35, 0.49) * smoothstep(weather.y, 1.65, 2.35);
        // Keep the cloud profile continuous. Apply one ground detection
        // threshold after both fades for the forecast, drops and visibility.
        const wet = weather.z >= visibleRate;
        const rate = wet ? weather.z : 0;
        const cloudType = types[Math.min(wet ? 5 : 4, Math.round(weather.y))];
        const phenomenon = wet ? (snow >= 0.5 ? 'snow' : cloudType === 'shower' ? 'shower' : 'rain') : cloudType;
        return {
            mode: phenomenon,
            intensity: rate,
            snow,
            east,
            north,
            visibilityKm: weatherVisibilityKm(rate, snow),
            cloud: weather.x,
            cloudType,
            localHour: observeSun(planet, at, lon, lat).localHour,
            manual: weight > 0
        };
    }

    return {
        uniforms,
        seek,
        setLocal,
        tick,
        sample,
        diagnostics: () => ({
            hours,
            loaded: !disposed && !!cover?.loaded,
            disposed,
            mode,
            intensity,
            anchor: transition?.position ? { ...transition.position } : site && { ...site },
            activeAnchor: site && { ...site },
            weight: anchor.w,
            transitioning: !!transition,
            coreKm,
            outerKm
        }),
        dispose() {
            disposed = true;
            transition = null;
            mode = 'auto';
            intensity = 0;
            place(null);
        }
    };
}
