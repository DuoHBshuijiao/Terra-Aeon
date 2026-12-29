import * as THREE from 'three';
import { ringLightingGLSL, ringShadowGLSL, solarLightingGLSL } from './globe-lighting.js';
import { weatherGLSL, cloudClock } from './globe-weather.js';
import { cirrusGLSL } from './globe-cirrus.js';

export { cloudClock };

// Scale optical thickness, keeping dense cores visible through the thin-cloud
// setting. Use the same bounded fit for the view ray and the solar probe.
const cloudExtinctionGLSL = `
float atlasCloudExtinction(float coverage, float opacity) {
    return coverage*opacity/(1.-.86*coverage*(1.-opacity));
}
`;

// Globe UVs are south-first. Climate arrays are north-first, and eastward
// wind is positive in increasing u. The noise lives in three dimensions so
// the date line never cuts across a cloud, its shadow or its reflection.
export const cloudShadowGLSL = `
uniform sampler3D atlasCloudCover;
uniform sampler2DArray atlasAir;
uniform vec3 atlasSeason;
uniform float atlasClimateReady;
uniform vec4 atlasCloudFlow;
uniform vec4 atlasLocalFlow;
uniform float atlasCloudOpacity;
uniform float atlasCloudReady;
uniform float atlasCloudDetail;
uniform float atlasCloudQuality;
uniform float atlasVolumeWeight;
uniform vec4 atlasCloudDeck; // base, thickness, reference height, planet radius in km

${cloudExtinctionGLSL}
${weatherGLSL}

vec3 atlasCloudWeather(vec2 uv, out vec3 a, out vec3 b, out vec3 velocity) {
    if (atlasCloudReady < .5 || atlasCloudOpacity <= 0.) {
        a = b = velocity = vec3(0.);
        return vec3(0.);
    }
    float lon = (uv.x - .5) * 6.28318530718;
    float lat = (clamp(uv.y, 0., 1.) - .5) * 3.14159265359;
    float c = cos(lat), s = sin(lat);
    vec3 meridian = vec3(cos(lon), 0., -sin(lon));
    vec3 p = meridian * c + vec3(0.,s,0.);
    vec3 east = vec3(meridian.z, 0., -meridian.x);
    vec3 north = vec3(0., c, 0.) - s * meridian;

    float humidity = .51, rain = .25;
    vec2 wind = vec2(7. - 12. * cos(5. * lat), 2. * sin(4. * lat));
    if (atlasClimateReady > .5) {
        vec2 grid = vec2(uv.x, 1. - uv.y);
        vec4 air = mix(textureLod(atlasAir, vec3(grid, atlasSeason.x), 0.),
                       textureLod(atlasAir, vec3(grid, atlasSeason.y), 0.), atlasSeason.z);
        // The tangent basis degenerates at the poles. Converge on one value.
        float ring = smoothstep(0., .045, c);
        humidity = mix(.43, air.r, ring);
        rain = mix(.17, air.g, ring);
        wind = (air.ba * 255. - 128.) * .25;
    }
    velocity = (wind.x * east + wind.y * north) * smoothstep(0., .07, c);
    // Two overlapping, finite backtraces keep local wind shear bounded.
    // Each trace resets only at zero contribution.
    a = (p - velocity * atlasCloudFlow.x) * 1.63 + atlasWeatherDrift.xyz;
    b = (p - velocity * atlasCloudFlow.y) * 1.63 + vec3(.23,.68,.49) + atlasWeatherDrift.xyz;
    vec4 synoptic = mix(texture(atlasCloudCover,a),texture(atlasCloudCover,b),atlasCloudFlow.z);
    vec3 curl = (synoptic.gra - .5) * .28;
    vec4 cells = mix(texture(atlasCloudCover,a * 5.31 + curl),
                     texture(atlasCloudCover,b * 5.31 + curl),atlasCloudFlow.z);
    vec3 weather = atlasWeatherSample(p,synoptic,cells,humidity,rain);
    if (atlasCloudDetail<1. && atlasWeatherAnchor.w>0.) {
        // Ruffle only the visible perimeter of a local front. Its centre,
        // precipitation strength and the forecast itself stay fixed.
        vec3 delta=p-atlasWeatherAnchor.xyz;
        float frequency=atlasCloudDeck.w/485.;
        vec3 x=(p-.25*velocity*atlasCloudFlow.x)*frequency+atlasWeatherDrift.xyz;
        vec3 y=(p-.25*velocity*atlasCloudFlow.y)*frequency+atlasWeatherDrift.xyz+vec3(.23,.68,.49);
        vec4 front=mix(texture(atlasCloudCover,x),texture(atlasCloudCover,y),atlasCloudFlow.z);
        float ripple=dot(front.rga-.5,vec3(1.24,.67,.24));
        float edge=smoothstep(.5*atlasWeatherEdge.x,1.45*atlasWeatherEdge.x,length(delta));
        vec3 warped=p+delta*(edge*clamp(.04+ripple,-.35,.51));
        vec3 visual=atlasWeatherSample(warped,synoptic,cells,humidity,rain);
        weather.xy=mix(visual.xy,weather.xy,atlasCloudDetail);
    }
    // A full synoptic backtrace can span hundreds of kilometres. Applying
    // that same shear to a two-kilometre plume flattens it into a ribbon.
    // Use periodic local advection for the high frequency water field.
    a = (p - velocity*atlasLocalFlow.x)*1.63;
    b = (p - velocity*atlasLocalFlow.y)*1.63+vec3(.23,.68,.49);
    return weather;
}

// Resolve the same wind-advected lobes above and below the shell, in
// reflections and in solar transmission. Keep the silhouette independent
// of the frame budget. Orbital views resolve larger wind-driven clusters.
vec4 atlasCloudLobe(vec3 a, vec3 b, vec3 offset) {
    float frequency = atlasCloudDeck.w/23.;
    return mix(texture(atlasCloudCover,frequency*a + offset),
               texture(atlasCloudCover,frequency*b + offset),atlasLocalFlow.z);
}

float atlasCloudWater(vec4 cell) {
    return dot(cell.rga,vec3(.63,.27,.10));
}

// A high-only forecast has no liquid column, even along a grazing ray.
float atlasLowerCover(float cloud,float kind) {
    return cloud*smoothstep(1.,2.,kind);
}

float atlasCirrusCover(float cloud,float kind) {
    return smoothstep(.0,.245,cloud)*(1.-smoothstep(1.,2.35,kind));
}

float atlasCloudMoisture(float bank) {
    return .235*(bank-.50)+.003;
}

float atlasPlumeCover(float bank) {
    return smoothstep(.025,.32,bank);
}

// The deck uniform describes a fair-weather cumulus. Share the adjusted
// bounds, vertical shear, liquid content and extinction between the eye and
// the Sun. The fractional type is interpolated in both space and time.
struct AtlasCloudProfile {
    float base, depth, cover, moisture, erosion;
    float flatness, blanket, storm;
    vec3 axis;
};

AtlasCloudProfile atlasCloudProfile(vec3 weather,vec3 up,vec3 velocity) {
    float bank=atlasLowerCover(weather.x,weather.y);
    float roll=smoothstep(2.,3.,weather.y);
    float sheet=smoothstep(3.,4.,weather.y);
    float tower=smoothstep(4.,5.,weather.y);
    float wet=smoothstep(.01,.75,weather.z);
    AtlasCloudProfile layer;
    layer.flatness=roll*(1.-tower);
    layer.blanket=max(sheet*(1.-tower),wet);
    layer.storm=wet;
    layer.base=atlasCloudDeck.x*(1.-.26*roll-.22*sheet-.15*wet);
    layer.depth=atlasCloudDeck.y*(1.-.49*roll+.61*sheet+1.12*tower+.30*wet);
    layer.cover=atlasPlumeCover(bank)*(1.+.38*wet+.16*sheet);
    layer.moisture=atlasCloudMoisture(bank)+.015*roll+.025*wet;
    layer.erosion=.385*(1.-.4*layer.flatness)+.39*layer.blanket;
    // Stratocumulus spreads into low rolls. Deep towers stretch vertically
    // and lean downwind at their tops, keeping their foot in the same air.
    layer.axis=up*(.59-.25*layer.flatness+.23*tower)+velocity*(.005+.012*roll+.014*tower);
    return layer;
}

float atlasPlumeWater(vec4 cell) {
    // The greener, smaller cells form lateral turrets. The least coherent
    // octave is reserved for fine erosion rather than vertical streaks.
    return dot(cell.rga,vec3(.61,.47,.044))-.062;
}

float atlasCloudPlume(vec3 a, vec3 b, vec3 offset, float lod) {
    vec4 cell=mix(textureLod(atlasCloudCover,a+offset,lod),
                  textureLod(atlasCloudCover,b+offset,lod),atlasLocalFlow.z);
    return atlasPlumeWater(cell);
}

vec3 atlasCloudColumn(vec3 axis, float heightKm) {
    return axis*((heightKm-atlasCloudDeck.z)*(1.63/23.));
}

// Strong currents condense lower than weak ones. Dry entrainment lifts
// the sides of a plume off the shell, including along grazing sightlines.
// Both the eye and solar probes integrate this same rounded profile.
float volumeDensity(float water,float height,float flatness,float blanket) {
    float entrainment=(.275-.14*flatness)*(1.-smoothstep(.0,.258,height));
    float threshold=.508+entrainment+(.086-.054*flatness)*height*height+.112*smoothstep(.67,1.,height);
    float billow=smoothstep(.0,.145,height)*(1.-smoothstep(.85,1.,height))
        *smoothstep(threshold,threshold+.064,water);
    // Even the driest gap in a rain band retains a common, opaque core.
    // The wettest columns condense lower and grow into taller turrets.
    float condensate=smoothstep(.37,.89,water);
    float bottom=(.13+.06*flatness)*(1.-condensate);
    float top=.43+.15*flatness+(.50-.15*flatness)*condensate;
    float sheet=(.68+.31*condensate)*smoothstep(bottom,bottom+.1,height)
        *(1.-smoothstep(top-.08,top+.07,height));
    return billow+(sheet-billow)*blanket;
}

// Shared by terrain and canopy. The shadow follows the wind and is displaced
// from the visible cloud by the actual solar elevation. Probe several chords
// through the same cloud lobes as the view march, without another shadow map.
float atlasCanopyLight(vec3 planetPoint, vec3 bodySun) {
    float radius=atlasCloudDeck.w;
    float h=(length(planetPoint)-1.)*radius;
    if (atlasCloudOpacity<=0. || atlasCloudReady<.5) return 1.;
    float d=max(h,atlasCloudDeck.z)-h;
    float along=max(0.,dot(planetPoint,bodySun)*radius);
    float offset=d*(2.*(radius+h)+d);
    float travel=offset/max(.00001,sqrt(along*along+offset)+along);
    vec3 q=normalize(planetPoint+bodySun*(travel/radius));
    float c=length(q.xz);
    vec2 coord=vec2(.5+(c>.000001 ? atan(-q.z,q.x) : 0.)/6.28318530718,.5+atan(q.y,c)/3.14159265359);
    vec3 a,b,velocity;
    vec3 weather=atlasCloudWeather(coord,a,b,velocity);
    AtlasCloudProfile layer=atlasCloudProfile(weather,q,velocity);
    float top=layer.base+layer.depth;
    if(layer.cover<.002 || h>=top)return 1.;
    float base=max(h,layer.base);
    float extent=top-base;
    float mu=max(.21,dot(q,bodySun));
    float opacity=0.;
    a*=radius/23.;
    b*=radius/23.;
    int probes=atlasCloudQuality<.5 ? 3 : 6;
    for(int i=0;i<6;i++){
        if(i>=probes)break;
        float z=base+extent*(float(i)+.5)/float(probes);
        vec3 p=q*(max(h,atlasCloudDeck.z)-atlasCloudDeck.z)+bodySun*(z-(h+d))/mu;
        vec3 offset3=p*(1.63/23.)-atlasCloudColumn(layer.axis,z);
        float water=atlasCloudPlume(a,b,offset3,0.)+layer.moisture;
        opacity+=volumeDensity(water,(z-layer.base)/layer.depth,layer.flatness,layer.blanket);
    }
    float transmission=exp(-opacity*extent*layer.cover*2.53/(float(probes)*mu));
    // A small broad forward-scattered component survives dense cumulus.
    return 1.-(.89+.09*layer.storm)*atlasCloudExtinction(1.-transmission,atlasCloudOpacity);
}

// Large fronts break up into banks and smaller billows. Shorten the wind
// backtrace at these scales and bend each octave with its parent. All
// octaves remain continuous across the longitude seam and the year wrap.
vec4 atlasCloudBanks(vec3 p,vec3 velocity) {
    float frequency=atlasCloudDeck.w/285.;
    vec3 a=(p-.27*velocity*atlasCloudFlow.x)*frequency+atlasWeatherDrift.xyz;
    vec3 b=(p-.27*velocity*atlasCloudFlow.y)*frequency+atlasWeatherDrift.xyz+vec3(.23,.68,.49);
    vec4 broad=mix(texture(atlasCloudCover,a),texture(atlasCloudCover,b),atlasCloudFlow.z);
    vec3 wind=.098*velocity*inversesqrt(1.+dot(velocity,velocity));
    vec4 upstream=mix(texture(atlasCloudCover,a-wind),texture(atlasCloudCover,b-wind),atlasCloudFlow.z);
    broad=mix(broad,upstream,.5);
    vec3 curl=(broad.gra-.5)*.28;
    vec4 bank=mix(texture(atlasCloudCover,a*4.23+curl),texture(atlasCloudCover,b*4.23+curl),atlasCloudFlow.z);
    vec3 bend=(bank.gra-.5)*.21;
    vec4 cap=mix(texture(atlasCloudCover,a*15.6+bend),texture(atlasCloudCover,b*15.6+bend),atlasCloudFlow.z);
    return vec4(atlasCloudWater(broad),atlasCloudWater(bank),atlasCloudWater(cap),.45*bank.a+.55*cap.g);
}

float atlasCloudDensity(vec3 weather,vec3 a,vec3 b,vec3 velocity,out vec4 cell,out vec4 banks) {
    float bank = atlasLowerCover(weather.x,weather.y);
    cell = banks = vec4(.5);
    if (bank <= 0.) return 0.;
    if (atlasCloudDetail < 1.) {
        vec3 p=a/1.63+velocity*atlasLocalFlow.x;
        banks=atlasCloudBanks(p,velocity);
        // Modulate optical coverage only. The forecast and storm strength
        // stay tied to the synoptic field, including at the manual anchor.
        float mass=dot(banks.rgb,vec3(.63,.25,.12));
        float edge=smoothstep(.0,.24,bank)*(1.-.60*smoothstep(.65,1.,bank));
        bank=clamp(bank+2.87*(mass-.5)*edge,0.,.995);
    }
    if (atlasCloudDetail <= 0.) return bank;
    cell = atlasCloudLobe(a,b,vec3(0.));
    AtlasCloudProfile layer=atlasCloudProfile(weather,vec3(0.),vec3(0.));
    float updraft=atlasPlumeWater(cell)+layer.moisture;
    float puff=smoothstep(.49,.60-.025*layer.flatness,updraft);
    float floorCover=mix(.075*bank,.93+.065*layer.storm,layer.blanket);
    float density=mix(floorCover,.995,puff*atlasPlumeCover(bank));
    return mix(bank,density,atlasCloudDetail);
}

float atlasCloudDensity(vec2 uv) {
    vec3 a,b,velocity;
    vec4 cell,banks;
    vec3 weather=atlasCloudWeather(uv,a,b,velocity);
    return atlasCloudDensity(weather,a,b,velocity,cell,banks);
}

float atlasCloudTransmission(vec2 uv) {
    float density = atlasCloudDensity(uv);
    return mix(1.,exp(-density * 2.35),atlasCloudOpacity);
}`;

// The local march fades before the horizon. Resolve the ceiling once per
// fullscreen vertex so the distant haze and the disc behind that fade see
// the same overcast as the near billows. Never darken the view in orbit.
export const cloudCeilingGLSL =
    cloudShadowGLSL +
    `
varying vec2 cloudCeiling;
vec2 atlasCloudCeiling(vec3 eye,float heightKm) {
    if(atlasCloudOpacity<=0. || atlasCloudReady<.5 || heightKm>12.)return vec2(0.);
    vec3 up=normalize(eye);
    float c=length(up.xz);
    vec2 uv=vec2(.5+(c>.000001 ? atan(-up.z,up.x) : 0.)/6.28318530718,.5+atan(up.y,c)/3.14159265359);
    vec3 a,b,velocity;
    vec3 weather=atlasCloudWeather(uv,a,b,velocity);
    AtlasCloudProfile layer=atlasCloudProfile(weather,up,velocity);
    float below=1.-smoothstep(layer.base+.3*layer.depth,layer.base+.86*layer.depth,heightKm);
    float cover=layer.blanket*below*min(1.,layer.cover);
    return vec2(atlasCloudExtinction(cover,atlasCloudOpacity),layer.storm);
}`;

export const cloudHazeGLSL = `
varying vec2 cloudCeiling;
vec3 atlasOvercastHaze(float day) {
    vec3 air=mix(vec3(.37,.424,.486),vec3(.19,.225,.274),cloudCeiling.y);
    return mix(vec3(.003,.006,.011),air,day);
}`;

// Cirrus uses pixel derivatives. Keep it out of the vertex shaders used
// for tree and grass shadows, and out of the volume integration pass.
export const cloudSkyGLSL =
    cloudShadowGLSL +
    cirrusGLSL +
    `
// A short optical-depth probe toward the light separates sun-facing
// bulges from one another. All inputs are in the planet's rotating frame.
// The view from above receives more direct light than the cloud base.
float atlasCloudLayer(vec2 uv, vec3 radial, vec3 sun, float top, out vec3 tint) {
    vec3 a,b,velocity;
    vec4 cell,banks;
    vec3 weather = atlasCloudWeather(uv,a,b,velocity);
    float high = atlasCirrus(radial,velocity,atlasCirrusCover(weather.x,weather.y));
    tint = vec3(1.);
    if (atlasVolumeWeight>=1.) return high;
    float density = (1.-atlasVolumeWeight)*atlasCloudDensity(weather,a,b,velocity,cell,banks);
    float coverage = density+(1.-density)*high;
    if (density <= 0.) return coverage;
    float fraction=density*(1.-top*high)/max(.0001,coverage);
    vec3 tangent = sun - radial*dot(radial,sun);
    if (atlasCloudDetail < 1.) {
        vec3 p=a/1.63+velocity*atlasLocalFlow.x;
        vec4 blocker=atlasCloudBanks(p+(6.*tangent+1.5*radial)/atlasCloudDeck.w,velocity);
        float relief=dot(banks-blocker,vec4(1.3,1.38,.54,.19));
        float summit=dot(banks,vec4(.48,.27,.18,.07));
        float brightness=.49+.51*smoothstep(.32,.69,summit)+clamp(relief,-.32,.31);
        vec3 distant=mix(vec3(.29,.36,.51),vec3(1.15,1.14,1.12),smoothstep(.29,1.07,brightness));
        tint=mix(tint,distant,fraction);
    }
    if (atlasCloudDetail <= 0.) return coverage;
    float water = atlasCloudWater(cell);
    // A lit shoulder borders the cooler dense core. The green and alpha
    // bands carry smaller rolling structures than the broad red lobe.
    float shoulder = smoothstep(.12,.56,density)*(1.-smoothstep(.60,.99,density));
    float light = .80 + .16*top - .36*density + .24*shoulder + .57*(cell.g-.5) + .16*(cell.a-.5);
    if (atlasCloudQuality > .5) {
        float blocker = atlasCloudWater(atlasCloudLobe(a,b,.047*tangent));
        light += clamp(3.1*(water-blocker),-.33,.48);
    }
    if (atlasCloudQuality > 1.5) {
        vec3 bend = (cell.gra-.5)*.35;
        vec4 fibre = mix(texture(atlasCloudCover,617.*a+bend),
                         texture(atlasCloudCover,617.*b+bend),atlasLocalFlow.z);
        light += .33*(fibre.g-.5) + .12*(fibre.b-.5);
    }
    vec3 shade = mix(vec3(.25,.31,.47),vec3(1.14,1.13,1.13),smoothstep(.08,.84,light));
    // Seen from above, fine fibres cross the lit tops. Below the deck,
    // only the gaps in the lower layer reveal ice at high altitude.
    shade*=1.-(.32-.2*top)*weather.z;
    tint = mix(tint,mix(vec3(1.),shade,fraction),atlasCloudDetail);
    return coverage;
}`;

// Smooth periodic value noise. Adjacent voxels interpolate the same lattice
// across all six faces. The scratch lattice is released once the volume is ready.
function lattice(seed) {
    const data = new Uint8Array(32 ** 3);
    let state = seed >>> 0;
    for (let i = 0; i < data.length; i++) {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), state | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        data[i] = (t ^ (t >>> 14)) >>> 24;
    }
    const smooth = (v) => v * v * (3 - 2 * v);
    return (x, y, z, period) => {
        const mask = period - 1;
        const i = Math.floor(x),
            j = Math.floor(y),
            k = Math.floor(z);
        const l = i & mask,
            r = (i + 1) & mask;
        const d = (j & mask) << 5,
            u = ((j + 1) & mask) << 5;
        const f = (k & mask) << 10,
            b = ((k + 1) & mask) << 10;
        const tx = smooth(x - i),
            ty = smooth(y - j),
            tz = smooth(z - k);
        const v0 = data[f + d + l] * (1 - tx) + data[f + d + r] * tx;
        const v1 = data[f + u + l] * (1 - tx) + data[f + u + r] * tx;
        const v2 = data[b + d + l] * (1 - tx) + data[b + d + r] * tx;
        const v3 = data[b + u + l] * (1 - tx) + data[b + u + r] * tx;
        return ((v0 * (1 - ty) + v1 * ty) * (1 - tz) + (v2 * (1 - ty) + v3 * ty) * tz) / 255;
    };
}

async function generateCloudVolume(data, size, seed, cancelled) {
    const noise = lattice(seed);
    const byte = (v) => Math.max(0, Math.min(255, Math.round(v * 255)));
    let offset = 0;
    let tick = performance.now();
    for (let k = 0; k < size; k++) {
        if (cancelled()) return;
        const z = (k * 4) / size;
        for (let j = 0; j < size; j++) {
            const y = (j * 4) / size;
            for (let i = 0; i < size; i++) {
                const x = (i * 4) / size;
                const bend = noise(x, y, z, 4) - 0.5;
                const eddy = noise(x + 2.2, y + 1.8, z + 0.4, 4) - 0.5;
                const u = x + eddy * 0.85,
                    v = y - bend * 0.58,
                    w = z + bend;
                const bank = noise(u, v, w, 4);
                const cell = noise(u * 2, v * 2, w * 2, 8);
                const detail = noise(u * 4, v * 4, w * 4, 16);
                const wisps = noise(x * 2, v * 8 + eddy, z * 2, 8);
                const grain = noise(x * 8, y * 8, z * 8, 32);
                data[offset++] = byte(0.5 + 1.25 * (0.67 * bank + 0.23 * cell + 0.1 * detail - 0.5));
                data[offset++] = byte(0.52 * cell + 0.33 * detail + 0.15 * grain);
                data[offset++] = byte(1 - Math.abs(2 * wisps - 1) * 1.9);
                data[offset++] = byte(grain);
            }
        }
        if (performance.now() - tick >= 6 && k + 1 < size) {
            await new Promise((resolve) => setTimeout(resolve, 0));
            tick = performance.now();
        }
    }
}

export function createCloudCover({ seed, gridDigest, maxTextureSize }) {
    const limit = Number.isInteger(maxTextureSize) && maxTextureSize > 0 ? maxTextureSize : 64;
    const size = 2 ** Math.min(6, Math.floor(Math.log2(limit)));
    const texture = new THREE.Data3DTexture(new Uint8Array(size ** 3 * 4), size, size, size);
    texture.wrapS = texture.wrapT = texture.wrapR = THREE.RepeatWrapping;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = true;
    let loaded = false,
        disposed = false,
        milliseconds = 0;
    const started = performance.now();
    const ready = generateCloudVolume(texture.image.data, size, seed, () => disposed).then(() => {
        if (disposed) return;
        milliseconds = performance.now() - started;
        texture.needsUpdate = true;
        loaded = true;
    });
    function diagnostics() {
        const bytes = texture.image.data?.byteLength || 0;
        return {
            loaded,
            pending: !disposed && !loaded,
            disposed,
            gridDigest,
            width: size,
            height: size,
            depth: size,
            seed,
            bytes,
            channel: 'RGBA8',
            provenance: 'procedural-weather',
            estimatedMipBytes: Math.floor((bytes * 8) / 7),
            generationMilliseconds: milliseconds
        };
    }
    function dispose() {
        if (disposed) return;
        disposed = true;
        loaded = false;
        texture.dispose();
        texture.image = { data: null, width: 0, height: 0, depth: 0 };
    }
    return {
        texture,
        ready,
        get loaded() {
            return loaded;
        },
        diagnostics,
        dispose
    };
}

// Low altitude clouds use the same two wind traces and seasonal weather as
// the distant shell. March only the first intersection with a spherical
// layer. Distances below are kilometres, including on non-Earth worlds.
function volumeVertex(composite) {
    return `
${composite ? cloudCeilingGLSL + 'uniform mat3 volumeToBody; uniform float volumeHeight;' : ''}
varying vec3 vWorldRay;
void main() {
    ${composite ? 'cloudCeiling = atlasCloudCeiling(volumeToBody*cameraPosition,volumeHeight);' : ''}
    vec2 focal = vec2(projectionMatrix[0][0],projectionMatrix[1][1]);
    vWorldRay = vec3(position.xy/focal,-1.) * mat3(viewMatrix);
    gl_Position = vec4(position.xy,0.,1.);
}`;
}

const marchShader =
    cloudShadowGLSL +
    `
uniform mat3 volumeToBody;
uniform vec3 volumeSun;
uniform float volumeHeight, volumeSteps, volumeMaxSteps;
varying vec3 vWorldRay;

vec4 marchCloud() {
    vec3 up = normalize(volumeToBody*cameraPosition);
    vec3 ray = normalize(volumeToBody*vWorldRay);
    float radius = atlasCloudDeck.w;
    float h = volumeHeight;
    float elevation = dot(up,ray);
    float along = (radius+h)*elevation;
    // Locate the slow field near the reference height before intersecting
    // its actual base and top. Regularise the tangent ray so a change in
    // pitch does not jump to weather on the opposite side of the horizon.
    float anchor = clamp((atlasCloudDeck.z-h)*elevation/(elevation*elevation+.003),0.,65.);
    vec3 q = normalize(up*(radius+h)+ray*anchor);
    float c = length(q.xz);
    vec2 uv = vec2(.5+(c>.000001 ? atan(-q.z,q.x) : 0.)/6.28318530718,.5+atan(q.y,c)/3.14159265359);
    vec3 a,b,velocity;
    vec3 weather = atlasCloudWeather(uv,a,b,velocity);
    AtlasCloudProfile layer=atlasCloudProfile(weather,q,velocity);
    float cover=layer.cover;
    if (cover < .002) return vec4(0.);
    float base=layer.base, deep=layer.depth;
    vec2 levels = vec2(base,base+deep);
    vec2 disc = along*along+(levels-h)*(2.*radius+levels+h);
    if (disc.y <= 0.) return vec4(0.);
    vec2 roots = sqrt(max(vec2(0.),disc));
    float start = max(0.,-along-roots.y);
    float end = min(90.,roots.y-along);
    if (h < base) start = roots.x-along;
    else if (disc.x>0. && along<0.) end = min(end,-along-roots.x);
    end = min(end,start+46.);
    if (end <= start) return vec4(0.);

    float frequency = radius/23.;
    a *= frequency;
    b *= frequency;
    float scale = 1.63*frequency/radius;
    vec3 origin = (up-q)*radius + up*h - q*atlasCloudDeck.z;
    float moisture = layer.moisture;
    float sunlight = dot(volumeSun,up);
    float path = end-start;
    float bend = .54*smoothstep(3.,22.,path);
    // Short, almost vertical rays need no extra work. At grazing angles
    // keep the step below the size of a billow for longer. Blend the last
    // partial interval rather than snapping the whole column to a new count.
    // Viewed from above, a rapidly changing sample count maps each
    // integration interval to a visible horizontal stripe on the cloud
    // side. Ease into a common, higher count across the whole deck.
    float overhead=smoothstep(base+.4*deep,base+deep,h);
    float count=mix(volumeSteps,volumeMaxSteps,mix(smoothstep(4.,14.,path),1.,overhead));
    // A common phase along each ray keeps neighbouring samples one
    // interval apart. Scramble the order and phase of each 2x2 footprint
    // to keep all four strata without a repeated diagonal on the base.
    vec2 cell=floor(gl_FragCoord.xy);
    highp uvec2 pixel=uvec2(cell*.5);
    highp uint hash=pixel.x*73856093u^pixel.y*19349663u;
    hash=(hash^(hash>>16u))*0x7feb352du;
    hash=hash^(hash>>15u);
    vec2 bit=mod(cell,2.);
    if((hash&1u)!=0u)bit=bit.yx;
    float stratum=2.*abs(bit.x-bit.y)+bit.y;
    float rotation=float((hash>>1u)&65535u)/65536.;
    float jitter=fract(.25*stratum+rotation);
    float spread=mix(.52,.98,max(overhead,smoothstep(4.,15.,path)));
    float dither=.5+(jitter-.5)*spread;
    float voxelRate=scale*float(textureSize(atlasCloudCover,0).x);
    float trans = 1.;
    vec3 integral = vec3(0.);
    float slope = .5*(1.-elevation*elevation)/(radius+h);
    vec3 lightStep=volumeSun*scale-atlasCloudColumn(layer.axis,atlasCloudDeck.z+sunlight);
    float phase=pow(max(0.,dot(volumeSun,ray)),6.);
    for(int i=0;i<96;i++) {
        if(float(i)>=count || trans<.022) break;
        float fraction=min(1.,count-float(i));
        float x = (float(i)+fraction*dither)/count;
        float t = start+path*x*(1.-bend+bend*x);
        float dt = path*(1.-bend+2.*bend*(float(i)+.5*fraction)/count)*fraction/count;
        float y = (h-base+t*(elevation+slope*t))/deep;
        vec3 p = (origin+ray*t)*scale;
        // Each step integrates a finite length of cloud. The erosion
        // field runs 4.7 times faster and needs its own mip footprint.
        float footprint=max(.001,dt*voxelRate);
        float lod = clamp(log2(footprint*.53),0.,2.4);
        float fineLod=clamp(log2(footprint*4.7*.246),0.,2.8);
        vec3 column=p-atlasCloudColumn(layer.axis,base+y*deep);
        float water = atlasCloudPlume(a,b,column,lod)+moisture;
        if (water < .29 && layer.blanket < .002) continue;
        float erosion=layer.erosion*(1.-smoothstep(.23,.88,dt));
        if (atlasCloudQuality>.5 && erosion>.001) {
            // Isotropic small scale erosion cuts the smooth updraft into
            // lobes. It is advected with the parent, not screen-space noise.
            // Filter high frequencies against ray step length as well as
            // the texture footprint. Long grazing steps cannot resolve them.
            float fine=atlasCloudPlume(4.7*a,4.7*b,4.7*p,fineLod);
            water+=erosion*(fine-.5);
        }
        float density = volumeDensity(water,y,layer.flatness,layer.blanket);
        if(density < .003) continue;
        float atten = exp(-density*dt*3.94*cover);
        float weight = trans*(1.-atten);
        float shade = density*(1.-y);
        if (atlasCloudQuality>.5 && sunlight>-.15) {
            // Exponential cone probes: a near contact, the next lobe and
            // finally the surrounding bank. Widen the footprint toward the
            // Sun so the far blocker cannot introduce a second sharp edge.
            float nearWater=atlasCloudPlume(a,b,column+.135*lightStep,lod)+moisture;
            // The small sunward probe sees the same isotropic erosion as
            // the eye. Without it sunlit scallops merge into a white sheet.
            if(erosion>.001 && nearWater>.29) {
                vec3 probe=4.7*(p+.135*volumeSun*scale);
                nearWater+=erosion*(atlasCloudPlume(4.7*a,4.7*b,probe,fineLod+.12)-.5);
            }
            float midWater=atlasCloudPlume(a,b,column+.58*lightStep,lod+.27)+moisture;
            float farWater=atlasCloudPlume(a,b,column+1.53*lightStep,lod+.8)+moisture;
            shade=.69*volumeDensity(nearWater,y+.135*sunlight/deep,layer.flatness,layer.blanket)
                 +1.18*volumeDensity(midWater,y+.58*sunlight/deep,layer.flatness,layer.blanket)
                 +1.51*volumeDensity(farWater,y+1.53*sunlight/deep,layer.flatness,layer.blanket);
            if (atlasCloudQuality>1.5) {
                float bankWater=atlasCloudPlume(a,b,column+2.3*lightStep,lod+1.25)+moisture;
                shade+=.8*volumeDensity(bankWater,y+2.3*sunlight/deep,layer.flatness,layer.blanket);
            }
        }
        // A broad diffuse term outlives directional light inside a tower.
        // Sunward scattering is strongest at the optically thin rim.
        float optical=shade*cover;
        float direct=(.91+.26*phase)*exp(-1.40*optical)*(1.-.64*layer.storm*(1.-y));
        float diffuse=(.155+.23*y)*exp(-.42*optical);
        // Separate rims from nearby thick lobes even when their view-ray
        // coverage is almost identical. Sunward probes supply the depth.
        diffuse+=phase*.23*exp(-.73*optical)*(1.-.55*density);
        // The top of each plume receives more diffuse sky than its base.
        // A thin, illuminated edge scatters back into the viewing ray.
        float light=.026+.165*y+direct+diffuse+.10*(1.-density);
        // Opaque columns receive diffuse skylight through neighbouring
        // thinner cells. Low hanging, wet lobes are darkest underneath.
        float thin=1.-smoothstep(.40,.87,water);
        float bottomLight=(.036+.52*thin+.12*exp(-.52*optical))*(1.-.31*layer.storm);
        float topLight=(.32+.14*(1.-thin))*light;
        float sheetLight=mix(bottomLight,topLight,smoothstep(.23,.73,y));
        // Reserve highlight headroom for the high lobes. Sunlit tops
        // otherwise clip to white before the final atmospheric pass.
        light*=1.-.4*smoothstep(.29,.81,y);
        light=mix(light,sheetLight,layer.blanket);
        // 8-bit storage. Keep even the brightest sunlit lobe in range.
        integral += weight*vec3(.48*light,y,log2(1.+t)/7.);
        trans *= atten;
    }
    // Premultiplication keeps depth and colour stable when upsampling
    // silhouette pixels. Pack the optical centroid into B for depth testing.
    return vec4(integral,1.-trans);
}
void main() { gl_FragColor = marchCloud(); }
`;

const compositeShader =
    solarLightingGLSL +
    ringLightingGLSL +
    ringShadowGLSL +
    cloudExtinctionGLSL +
    cloudHazeGLSL +
    `
uniform sampler2D volumeMap;
uniform vec4 volumeUv;
uniform float volumeAlpha,volumeRadius,atlasDayNight,atlasCloudOpacity,atlasAerosol,atlasSkyCold;
uniform mat4 projectionMatrix;
varying vec3 vWorldRay;
void main() {
    vec2 uv = gl_FragCoord.xy*volumeUv.xy;
    // Reconstruct premultiplied energy, coverage and log depth together.
    // Fold the outer pairs of a 5x5 Gaussian into bilinear taps. Clamp
    // each one to the active viewport within the fixed-size allocation.
    vec2 d = 1.21/vec2(textureSize(volumeMap,0));
    vec4 centre=texture2D(volumeMap,min(uv,volumeUv.zw));
    vec4 sides=texture2D(volumeMap,min(uv+vec2(d.x,0.),volumeUv.zw))
        +texture2D(volumeMap,min(uv-vec2(d.x,0.),volumeUv.zw))
        +texture2D(volumeMap,min(uv+vec2(0.,d.y),volumeUv.zw))
        +texture2D(volumeMap,min(uv-vec2(0.,d.y),volumeUv.zw));
    vec4 corners=texture2D(volumeMap,min(uv+d,volumeUv.zw))
        +texture2D(volumeMap,min(uv-d,volumeUv.zw))
        +texture2D(volumeMap,min(uv+vec2(d.x,-d.y),volumeUv.zw))
        +texture2D(volumeMap,min(uv+vec2(-d.x,d.y),volumeUv.zw));
    vec4 sampleCloud=.1296*centre+.1152*sides+.1024*corners;
    // Let coherent gradients carry fine structure. A lone noisy centre
    // has little support in its four neighbours and stays filtered.
    float support=1.-smoothstep(.025,.13,abs(centre.a-.25*sides.a)+abs(centre.r-.25*sides.r));
    sampleCloud=mix(sampleCloud,.35*centre+.1625*sides,.58*support);
    vec3 ray = normalize(vWorldRay), sun = normalize(atlasStarPosition);
    float chord=length(ray-sun);
    float width=max(.00008,.65*fwidth(chord));
    if(sampleCloud.a<.008) discard;
    vec3 cloud = sampleCloud.rgb/sampleCloud.a;
    float km = max(.015,exp2(min(1.,cloud.b)*7.)-1.);
    float z = km/(length(vWorldRay)*volumeRadius);
    float ndc = -projectionMatrix[2][2]+projectionMatrix[3][2]/z;
    gl_FragDepth = clamp(.5*ndc+.5,0.,1.);
    vec3 here = cameraPosition+ray*(km/volumeRadius);
    float altitude = dot(normalize(here),sun);
    float day = smoothstep(-.12,.20,altitude);
    float visibility = 1.;
    if (atlasDayNight>.5) {
        visibility = atlasRingTransmission(here,sun,length(atlasStarPosition));
    } else {
        day = 1.;
        altitude = .7;
    }
    // Cool skylight lights the underside. Split the low Sun into a broad
    // warm multiple-scattering lobe and a tighter transmitted silver edge.
    float gap = 1.-clamp(dot(ray,sun),0.,1.);
    float forward = 1./(1.+12.*gap);
    float rim = forward*forward*(1.-sampleCloud.a);
    float low = 1.-smoothstep(.04,.52,altitude);
    float grazing = low*forward*visibility*(1.-cloudCeiling.x);
    vec3 sunlight = mix(vec3(1.,.99,.96),vec3(1.54,.86,.33),low);
    vec3 shade = mix(vec3(.067,.112,.192),vec3(.217,.298,.434),cloud.g);
    vec3 light = shade + sunlight*(.26+.84*smoothstep(-.05,.56,altitude))
        * visibility*(cloud.r*1.8+.56*rim);
    float opacity = atlasCloudExtinction(sampleCloud.a,atlasCloudOpacity);
    float escape = clamp(.64*(1.-opacity)+1.45*cloud.r,0.,1.);
    light += vec3(1.,.64,.28)*grazing*(.095+.25*forward+.54*escape+.29*rim);
    vec3 excess = max(vec3(0.),light-.8);
    light = min(light,vec3(.8))+.21*(1.-exp(-excess*4.8));
    vec3 colour = mix(vec3(.006,.012,.024),light,day);
    float haze = 1.-exp(-km*(.0035*atlasAerosol+.00031*km)*(1.-.2*atlasSkyCold));
    vec3 air = mix(vec3(.423,.682,.965),vec3(1.,.74,.46),grazing);
    vec3 veil = mix(mix(vec3(.003,.008,.017),air,day),atlasOvercastHaze(day),cloudCeiling.x);
    vec3 result = mix(colour,veil,haze);
    // The sky behind this translucent layer has already been clamped to
    // display range. Retain the narrow direct component through mist,
    // with the same angular radius and ring eclipse as the sky pass.
    float disk=1.-smoothstep(atlasSolarDiskRadius-width,atlasSolarDiskRadius+width,chord);
    float leak=(1.-smoothstep(.61,.98,opacity))*smoothstep(-.006,.02,altitude)*visibility*(1.-cloudCeiling.x);
    if(atlasDayNight>.5)result+=leak*vec3(1.,.89,.69)*(.64*disk+.23*exp(-45.*chord));
    gl_FragColor = vec4(result,opacity*volumeAlpha*(1.-smoothstep(22.,65.,km)));
    #include <colorspace_fragment>
}`;

// The 16 texture slots of the terrain shader are occupied. A small separate
// pass integrates the clouds once, then composites against the scene depth.
// Keep its allocation fixed through dynamic-resolution and quality changes.
const maxWidth = 1280;
const maxHeight = 720;
export const cloudPassBytes = maxWidth * maxHeight * 4;

export function createCloudPass(spin, camera, lighting) {
    const target = new THREE.WebGLRenderTarget(maxWidth, maxHeight, {
        depthBuffer: false,
        stencilBuffer: false,
        generateMipmaps: false
    });
    const radius = lighting.atlasCloudDeck.value.w;
    const panel = new THREE.PlaneGeometry(2, 2);
    const inverse = new THREE.Matrix3();
    const sun = new THREE.Vector3();
    const size = new THREE.Vector2();
    const uniforms = {
        ...lighting,
        volumeToBody: { value: inverse },
        volumeSun: { value: sun },
        volumeHeight: { value: 0 },
        volumeSteps: { value: 0 },
        volumeMaxSteps: { value: 0 },
        volumeMap: { value: target.texture },
        volumeUv: { value: new THREE.Vector4() },
        volumeRadius: { value: radius },
        volumeAlpha: { value: 0 }
    };
    function plane(fragmentShader, composite) {
        const mesh = new THREE.Mesh(
            panel,
            new THREE.ShaderMaterial({
                uniforms,
                vertexShader: volumeVertex(composite),
                fragmentShader,
                transparent: composite,
                depthTest: composite,
                depthWrite: false
            })
        );
        mesh.frustumCulled = false;
        return mesh;
    }
    const march = plane(marchShader, false);
    const overlay = plane(compositeShader, true);
    overlay.name = 'main-world-volume';
    overlay.renderOrder = 3;
    overlay.visible = false;
    spin.add(overlay);
    let width = 0,
        height = 0,
        renders = 0,
        previous = '',
        failed = false,
        disposed = false;

    function draw(renderer) {
        const h = lighting.atlasSkyParams.value.y * radius;
        const start = Math.max(9, 0.0045 * radius);
        const weight = 1 - THREE.MathUtils.smoothstep(h, start, 2 * start);
        lighting.atlasVolumeWeight.value = 0;
        overlay.visible = false;
        if (
            !weight ||
            failed ||
            disposed ||
            !lighting.atlasCloudReady.value ||
            !lighting.atlasCloudOpacity.value ||
            !lighting.atlasStarPosition
        )
            return;
        renderer.getDrawingBufferSize(size);
        if (!size.x || !size.y) return;
        const tier = lighting.atlasCloudQuality.value;
        const ratio = Math.min(maxWidth / size.x, maxHeight / size.y, tier < 1 ? 0.31 : tier < 2 ? 0.55 : 2 / 3);
        width = Math.max(1, Math.floor(size.x * ratio));
        height = Math.max(1, Math.floor(size.y * ratio));
        const x = width / maxWidth;
        const y = height / maxHeight;
        uniforms.volumeUv.value.set(x / size.x, y / size.y, x - 0.5 / maxWidth, y - 0.5 / maxHeight);
        uniforms.volumeAlpha.value = weight;
        uniforms.volumeSteps.value = tier < 1 ? 8 : tier < 2 ? 28 : 36;
        uniforms.volumeMaxSteps.value = tier < 1 ? 8 : tier < 2 ? 80 : 96;
        uniforms.volumeHeight.value = h;
        spin.updateWorldMatrix(true, false);
        inverse.setFromMatrix4(spin.matrixWorld).transpose();
        sun.copy(lighting.atlasStarPosition.value).normalize().applyMatrix3(inverse);
        if (!lighting.atlasDayNight.value) {
            const up = camera.position.clone().normalize().applyMatrix3(inverse);
            sun.addScaledVector(up, Math.max(0, 0.68 - up.dot(sun))).normalize();
        }
        const signature = [
            width,
            height,
            tier,
            ...camera.position,
            ...camera.quaternion,
            ...camera.projectionMatrix.elements,
            ...inverse.elements,
            ...sun,
            ...lighting.atlasCloudFlow.value,
            ...lighting.atlasLocalFlow.value,
            ...lighting.atlasWeatherAnchor.value,
            ...lighting.atlasWeatherLocal.value,
            ...lighting.atlasWeatherEdge.value,
            ...lighting.atlasWeatherDrift.value,
            ...lighting.atlasSeason.value,
            lighting.atlasClimateReady.value
        ].join('/');
        lighting.atlasVolumeWeight.value = weight;
        if (previous !== signature) {
            target.viewport.set(0, 0, width, height);
            const prior = renderer.getRenderTarget();
            try {
                renderer.setRenderTarget(target);
                renderer.render(march, camera);
                renders++;
                previous = signature;
            } catch (error) {
                failed = true;
                lighting.atlasVolumeWeight.value = 0;
                console.warn('体积云暂不可用，保留气候云层', error);
                return;
            } finally {
                renderer.setRenderTarget(prior);
            }
        }
        overlay.visible = true;
    }
    return {
        draw,
        restore() {
            previous = '';
            failed = false;
        },
        diagnostics() {
            return {
                visible: overlay.visible,
                weight: lighting.atlasVolumeWeight.value,
                width,
                height,
                steps: uniforms.volumeSteps.value,
                maxSteps: uniforms.volumeMaxSteps.value,
                renders,
                failed,
                gpuBytes: renders && !disposed ? cloudPassBytes : 0
            };
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            overlay.visible = false;
            lighting.atlasVolumeWeight.value = 0;
            overlay.removeFromParent();
            target.dispose();
            panel.dispose();
            overlay.material.dispose();
            march.material.dispose();
        }
    };
}
