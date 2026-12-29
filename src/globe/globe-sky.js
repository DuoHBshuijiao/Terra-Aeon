import * as THREE from 'three';
import { solarLightingGLSL, ringLightingGLSL, ringShadowGLSL } from './globe-lighting.js';
import { cloudCeilingGLSL, cloudHazeGLSL, cloudSkyGLSL } from './globe-clouds.js';

// Linear RGB irradiance on an open, horizontal patch. Trees and grass take
// one sample per frame. Terrain evaluates the same curve at its own latitude.
const noonFill = [0.074, 0.139, 0.242];
const duskFill = [0.012, 0.016, 0.032];
const nightFill = [0.001, 0.00135, 0.002];

export function setAtlasSkylight(target, solarHeight) {
    const day = THREE.MathUtils.smoothstep(solarHeight, -0.12, 0.21);
    const dusk = THREE.MathUtils.smoothstep(solarHeight, -0.12, -0.01) * (1 - day);
    return target.set(
        nightFill[0] + noonFill[0] * day + duskFill[0] * dusk,
        nightFill[1] + noonFill[1] * day + duskFill[1] * dusk,
        nightFill[2] + noonFill[2] * day + duskFill[2] * dusk
    );
}

export const skylightGLSL = `
vec3 atlasSkylight(float solarHeight) {
    float day = smoothstep(-.12,.21,solarHeight);
    float dusk = smoothstep(-.12,-.01,solarHeight) * (1.-day);
    return vec3(${nightFill}) + vec3(${noonFill}) * day + vec3(${duskFill}) * dusk;
}
`;

// One weather lookup directly below the camera, shared by terrain and sky.
// At the poles blend away the arbitrary longitude. High above the weather
// layer a single valley can no longer determine planet-wide visibility.
export function createAerosolSampler(spin, climate, cold = { value: 0 }) {
    const inverse = new THREE.Quaternion();
    const nadir = new THREE.Vector3();
    const { radToDeg, smoothstep } = THREE.MathUtils;
    return function sample(position, heightKm) {
        cold.value = 0;
        if (!climate?.ready || heightKm >= 28) return 1;
        spin.getWorldQuaternion(inverse).invert();
        nadir.copy(position).normalize().applyQuaternion(inverse);
        const c = Math.hypot(nadir.x, nadir.z);
        const weather = climate.sample(radToDeg(Math.atan2(-nadir.z, nadir.x)), radToDeg(Math.atan2(nadir.y, c)));
        if (!weather) return 1;
        const influence = smoothstep(c, 0, 0.05) * (1 - smoothstep(heightKm, 6, 28));
        const moisture = 0.7 * weather.humidity + 0.3 * weather.condensation;
        // Snow and sea ice are seasonal indicators, including on tropical
        // mountains. Do not infer temperature from latitude alone.
        cold.value = influence * smoothstep(Math.max(weather.snow || 0, weather.ice || 0), 0.05, 0.8);
        return 1 + influence * (1.4 * smoothstep(moisture, 0.22, 0.88) - 0.52);
    };
}

// Compute the small height difference in doubles. The same vector controls
// the background and aerial perspective, including while changing altitude.
export function updateSky(params, distance, radiusKm) {
    const altitude = Math.max(0, distance - 1);
    params.set(
        1 - THREE.MathUtils.smoothstep(altitude, 0.04, 0.1),
        altitude,
        1 - THREE.MathUtils.smoothstep(altitude, 0.0025, 0.003),
        radiusKm
    );
}

export const aerialGLSL = `
uniform vec4 atlasSkyParams; // atmosphere blend, height/R, cloud interior blend, R in km
uniform float atlasAerosol, atlasSkyCold;

vec3 atlasSkySun(vec3 up, vec3 star, float dayNight) {
    // Neutral exploration light keeps a daytime sky at every longitude.
    if (dayNight < .5) return normalize(star + up * max(0., .68 - dot(up, star)));
    return star;
}

float atlasHorizonDip() {
    float h = atlasSkyParams.y;
    return sqrt(h * (2. + h)) / (1. + h);
}

vec3 atlasHorizon(vec3 ray, vec3 sun, float altitude) {
    float daylight = smoothstep(-.12,.20,altitude);
    float dusk = smoothstep(-.21,-.02,altitude) * (1. - smoothstep(.01,.30,altitude));
    float alignment = clamp(.5 + .5 * dot(ray,sun),0.,1.);
    float forward = alignment * alignment * alignment;
    float dust = (1.-smoothstep(.46,1.,atlasAerosol))*(1.-atlasSkyCold);
    vec3 pale = vec3(.455,.704,.988) + vec3(.085,.018,-.063)*dust;
    vec3 sky = mix(vec3(.002,.004,.011),pale,daylight);
    vec3 warm = mix(vec3(.16,.125,.19),vec3(1.,.52,.204),forward);
    float glare = (.084+.075*atlasAerosol) * forward * daylight;
    float amber = forward * smoothstep(-.04,.13,altitude) * (1.-smoothstep(.17,.58,altitude));
    vec3 horizon = mix(mix(sky,warm,dusk),vec3(.995,.756,.444),amber);
    return horizon + vec3(1.,.72,.15) * glare * (1.-dusk);
}

// Two-point Gauss quadrature on the curved sightline, in km. Expanding the
// radial height about the eye preserves precision even for grazing rays.
// The aerosol layer has one quarter the scale height of the molecular air.
vec2 atlasAirColumns(float distanceR, float elevation) {
    vec2 d = distanceR * vec2(.2113248654,.7886751346);
    float curvature = .5 * (1.-elevation*elevation) / (1.+atlasSkyParams.y);
    vec2 h = max(vec2(0.),atlasSkyParams.y + d*(elevation+d*curvature));
    vec2 air = exp(h * (-.125*atlasSkyParams.w));
    vec2 mist = air*air;
    return .5 * (distanceR*atlasSkyParams.w) * vec2(air.x+air.y,dot(mist,mist));
}

vec3 atlasVista(vec3 color, vec3 ray, float distanceR, vec3 star, float dayNight, float terrainShade) {
    vec3 up = normalize(cameraPosition);
    float elevation = dot(ray,up);
    float km = distanceR * atlasSkyParams.w;
    // Preserve local contrast under the canopy and in top-down map views.
    float grazing = 1. - smoothstep(.18,.88,abs(elevation));
    float path = atlasSkyParams.x * grazing * smoothstep(.14,.84,km);
    if (path <= 0.) return color;
    vec2 columns = atlasAirColumns(distanceR,elevation);
    vec3 sun = atlasSkySun(up,star,dayNight);
    float altitude = dot(up,sun) + atlasHorizonDip();
    vec3 horizon = atlasHorizon(ray,sun,altitude);
    // Shorter wavelengths scatter sooner. Let the warm near-sunset sky
    // take over as the direct source reddens. Wet air adds a neutral veil,
    // strongest looking towards the sun and confined to low elevations.
    float blue = smoothstep(-.02,.30,altitude);
    vec3 molecular = mix(vec3(.021),vec3(.010,.020,.046),blue);
    float mu = max(0.,dot(ray,sun));
    float mist = (.004+.013*mu*mu*mu*mu)*atlasAerosol;
    // Humidity pools below the rim. Evaluate the altitude of the far
    // endpoint on the curved planet so a ray over the next ridge does
    // not inherit the dense mist at the valley floor.
    float fall = -km*(elevation+.5*distanceR*(1.-elevation*elevation)/(1.+atlasSkyParams.y));
    float valley = smoothstep(-.55,.75,fall);
    float wet = clamp(atlasAerosol,.45,1.9)*(1.-.22*atlasSkyCold);
    float depth = columns.y*wet*(.004+.011*valley);
    vec3 opticalDepth = columns.x*molecular + columns.y*mist
                      + depth*mix(vec3(1.),vec3(.73,1.03,1.36),blue);
    // A second, shallow haze layer separates overlapping foothills.
    // Its column is bounded at long range. It does not tint overhead maps.
    float basin = wet * smoothstep(.55,5.5,km) * (.32+.68*valley);
    float column = (1.-exp(-.21*columns.x)) * basin * blue;
    opticalDepth += column * vec3(.084,.147,.246);
    vec3 transmission = exp(-opticalDepth);
    // In a valley the low air is mostly lit by blue sky, especially away
    // from the sun. Distant crests converge to the same pale horizon as the
    // sky pass. Ground-level paths retain stronger shading than open ridges.
    float lowAir = clamp(columns.y/max(.001,columns.x),0.,1.);
    float cool = blue * (.34+.66*lowAir) * (1.-.72*mu*mu) * exp(-.041*columns.x);
    vec3 scatter = horizon * (1.-cool*vec3(.77,.42,.096));
    // Limit the close veil to blue skylight, leaving nearby dark tree
    // silhouettes distinct even when the summit behind them is hazy.
    scatter*=1.-blue*exp(-.165*km)*vec3(.46,.33,.24);
    // Preserve dark foreground silhouettes. Near the sun a forward lobe
    // warms the aerosol veil; away from it the fill is dominated by sky.
    scatter += column * (.055*mu*mu*mu*mu) * vec3(1.,.79,.5);
    // The final part of the path is shaded by the receiving valley.
    // Its fraction approaches zero on long paths. Keep molecular skylight
    // even there; only the forward aerosol lobe loses direct illumination.
    float nearAir=(1.-exp(-.49*km))*exp(-.072*km);
    float shield=terrainShade*nearAir*dayNight;
    float forwardLobe=pow(max(.045,1.046-dot(ray,sun)), -1.14);
    float veil=clamp(.052*forwardLobe,0.,.78)*wet*nearAir*(1.-shield);
    scatter=mix(scatter,vec3(.96,.84,.67)*smoothstep(-.08,.24,altitude),min(.62,veil));
    scatter*=1.-blue*shield*vec3(.74,.57,.31);
    // More blue separation between the first two ranges, preserving the
    // contrast of the foreground and the colour of the true horizon.
    transmission*=exp(-nearAir*blue*(.31+.69*valley)*vec3(.032,.072,.132));
    return mix(color,scatter,path*(1.-transmission));
}
`;

// Clip-space background at the far depth. It cannot write depth or cover
// terrain. The sphere's model matrix rotates body-fixed cloud rays only.
const vertexShader =
    cloudCeilingGLSL +
    `
uniform vec3 atlasStarPosition;
uniform vec4 atlasSkyParams;
varying vec3 skyRay, localRay, localEye, localStar;
void main() {
    vec2 extent = vec2(projectionMatrix[0][0],projectionMatrix[1][1]);
    skyRay = vec3(position.xy / extent,-1.) * mat3(viewMatrix);
    localRay = skyRay * mat3(modelMatrix);
    localEye = cameraPosition * mat3(modelMatrix);
    cloudCeiling = atlasCloudCeiling(localEye,atlasSkyParams.y*atlasSkyParams.w);
    localStar = normalize(atlasStarPosition) * mat3(modelMatrix);
    gl_Position = vec4(position.xy,1.,1.);
}`;

const fragmentShader = [
    solarLightingGLSL,
    ringLightingGLSL,
    ringShadowGLSL,
    cloudSkyGLSL,
    cloudHazeGLSL,
    aerialGLSL,
    `
uniform float atlasDayNight;
varying vec3 skyRay, localRay, localEye, localStar;
void main() {
    vec3 ray = normalize(skyRay);
    vec3 up = normalize(cameraPosition);
    float r = atlasSkyParams.w;
    float h = atlasSkyParams.y;
    float dip = atlasHorizonDip();
    float elevation = dot(up,ray);
    float above = elevation + dip;
    vec3 sun = atlasSkySun(up,normalize(atlasStarPosition),atlasDayNight);
    float solarHeight = dot(up,sun) + dip;
    float day = smoothstep(-.16,.16,solarHeight);
    float sunset = 1. - smoothstep(.025,.29,abs(solarHeight));
    // The nearest altitude along a grazing ray sets the atmospheric column.
    float nearest = elevation < 0. ? (1.+h) * sqrt(max(0.,1.-elevation*elevation)) - 1. : h;
    float column = exp(-max(0.,nearest) * r / 8.);
    float air = 1. - exp(-column * 4. / max(.08,elevation));
    // Keep a narrow, pale band at the horizon while the blue of the
    // upper sky remains visible even with a shallow flight pitch.
    float rise = clamp(above,0.,1.);
    float scaleHeight = .099+.031*atlasAerosol-.026*atlasSkyCold;
    float zenith = (1.+scaleHeight)*rise/(scaleHeight+rise);
    vec3 horizon = atlasHorizon(ray,sun,solarHeight);
    vec3 noon = mix(vec3(.012,.169,.525),vec3(.008,.105,.411),atlasSkyCold);
    vec3 blue = mix(vec3(.0004,.001,.004),noon,day);
    blue = mix(blue,vec3(.008,.037,.115),.55*sunset);
    float veil = zenith*(1.-zenith);
    // Longer blue paths stay bright above the pale horizon. A dry,
    // sun-facing sky warms a little while shaded snowfields stay cool.
    vec3 sky = mix(horizon,blue,zenith);
    sky += vec3(-.13,.087,.13)*veil*day;
    sky += vec3(.086,.055,.025)*veil*day*(atlasAerosol-1.);
    sky *= mix(.23,1.,sqrt(column));

    // Work in chord length to keep the stellar disc stable at small angles.
    float chord = length(ray-sun);
    float edge = max(.00008,.65*fwidth(chord));
    float disk = 1. - smoothstep(atlasSolarDiskRadius-edge,atlasSolarDiskRadius+edge,chord);
    float lit = smoothstep(-atlasSolarDiskRadius-.003,atlasSolarDiskRadius+.003,solarHeight);
    if (atlasDayNight > .5) lit *= atlasRingTransmission(cameraPosition,sun,length(atlasStarPosition));
    // At low sun, the long path through aerosols warms the illuminated
    // sector well beyond the disc. Desaturate its blue base first, so
    // adding red radiance does not make the horizon turn magenta.
    float gold = smoothstep(-.04,.06,solarHeight)*(1.-smoothstep(.12,.58,solarHeight));
    float forward = exp(-2.35*chord)*air*gold*lit;
    sky = mix(sky,vec3(.98,.66,.31),forward);
    float halo = (.22*exp(-4.*chord) + .62*exp(-23.*chord)) * air;
    vec3 sunlight = mix(vec3(1.,.96,.82),vec3(1.,.49,.145),max(sunset,.66*gold));
    sky += sunlight * (halo + disk * 1.7) * lit;
    float opacity = max(air * mix(.26,1.,day), disk*lit);

    // The volume pass replaces only low and middle clouds. Thin cirrus
    // remains in the background, behind the liquid layer and the terrain.
    if (atlasSkyParams.z > 0. && atlasCloudOpacity > 0. && atlasCloudReady > .5) {
        // Intersect the same 1.003 R shell as P3 from inside. Factor the
        // difference of squares for a stable positive root near the shell.
        float delta = max(0.,(.003-h)*(2.003+h));
        float along = (1.+h)*elevation;
        float root = sqrt(along*along+delta);
        float travel = along > 0. ? delta/max(1e-8,root+along) : root-along;
        vec3 q = normalize(localEye + travel * normalize(localRay));
        float equator = length(q.xz);
        float longitude = equator > .000001 ? atan(-q.z,q.x) : 0.;
        vec2 uv = vec2(.5+longitude/6.28318530718,.5+atan(q.y,equator)/3.14159265359);
        vec3 bodySun = atlasSkySun(normalize(localEye),normalize(localStar),atlasDayNight);
        vec3 tint;
        float density = atlasCloudLayer(uv,q,bodySun,0.,tint);
        float coverage = density * atlasCloudOpacity * atlasSkyParams.z * smoothstep(-.015,.065,above);
        float shellLight = smoothstep(-.12,.12,dot(q,bodySun));
        if (atlasDayNight > .5 && atlasRingEnabled > .5)
            shellLight *= atlasRingTransmission(cameraPosition+ray*travel,sun,length(atlasStarPosition));
        float rim = (1.-density)*exp(-3.5*chord);
        vec3 cloudLight = mix(vec3(1.,.985,.97),sunlight,sunset);
        vec3 cloud = mix(vec3(.007,.011,.023),(tint+rim)*cloudLight,shellLight);
        cloud = mix(horizon,cloud,smoothstep(.0,.17,above));
        sky = mix(sky,cloud,coverage);
        opacity += (1.-opacity)*coverage;
    }
    // A grazing view can leave the finite volume before meeting the
    // wet base. Keep its distant veil continuous with the volume pass.
    sky = mix(sky,atlasOvercastHaze(day),cloudCeiling.x);
    opacity += (1.-opacity)*cloudCeiling.x;
    gl_FragColor = vec4(sky,opacity*atlasSkyParams.x);
    #include <colorspace_fragment>
}`
].join('\n');

export function createNearSky(spin, uniforms) {
    const material = new THREE.ShaderMaterial({
        uniforms,
        vertexShader,
        fragmentShader,
        transparent: true,
        depthTest: true,
        depthWrite: false
    });
    const sky = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
    sky.name = 'main-world-sky';
    sky.frustumCulled = false;
    sky.renderOrder = -999;
    spin.add(sky);
    return sky;
}
