import * as THREE from 'three';

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const wrap = (x) => (x - Math.floor(x)) % 1;

// Use the exact phase of the star, including at the polar solstices, on
// retrograde worlds and while the clock is locked to local solar time.
export function seasonWeights(phase) {
    const q = wrap(phase) * 4;
    const a = Math.floor(q),
        t = q - a;
    return [a, (a + 1) % 4, t * t * (3 - 2 * t)];
}

function valid(source) {
    if (!source) return false;
    const { width, height, surface, air } = source;
    return (
        Number.isInteger(width) &&
        Number.isInteger(height) &&
        width > 0 &&
        height > 0 &&
        width <= 1024 &&
        height <= 512 &&
        [surface, air].every(
            (a) =>
                ArrayBuffer.isView(a) &&
                Object.prototype.toString.call(a) === '[object Uint8Array]' &&
                a.length === width * height * 16
        )
    );
}

function texture(data, width, height) {
    const map = new THREE.DataArrayTexture(data, width, height, 4);
    map.magFilter = map.minFilter = THREE.LinearFilter;
    map.wrapS = THREE.RepeatWrapping;
    map.flipY = false;
    map.needsUpdate = true;
    return map;
}

// Mirror linear texture sampling at one site. The globe's UV origin is at
// the south pole, whereas all climate arrays start at the north pole.
function lookup(source, pixels, weights, lon, lat, annual = false) {
    const { width: w, height: h } = source;
    const x = wrap(0.5 + lon / 360) * w - 0.5,
        y = clamp((0.5 - lat / 180) * h - 0.5, 0, h - 1);
    const ix = Math.floor(x),
        iy = Math.floor(y);
    const l = (ix + w) % w,
        r = (l + 1) % w,
        top = iy * w,
        bottom = Math.min(h - 1, iy + 1) * w;
    const [a, b, t] = weights;
    function channel(c) {
        function sample(layer) {
            const p = layer * w * h * 4 + c;
            const row = (offset) =>
                pixels[p + 4 * (offset + l)] * (1 - x + ix) + pixels[p + 4 * (offset + r)] * (x - ix);
            return row(top) * (1 - y + iy) + row(bottom) * (y - iy);
        }
        if (annual) return (sample(0) + sample(1) + sample(2) + sample(3)) * 0.25;
        return sample(a) * (1 - t) + sample(b) * t;
    }
    return [channel(0), channel(1), channel(2), channel(3)];
}

export function createSeasonalClimate(source) {
    const ready = valid(source);
    const width = ready ? source.width : 1,
        height = ready ? source.height : 1;
    const surface = texture(ready ? source.surface : new Uint8Array(16), width, height);
    const air = texture(ready ? source.air : new Uint8Array(16), width, height);
    const bytes = width * height * 32;
    const weights = new THREE.Vector3(0, 1, 0);
    const uniforms = {
        atlasSurfaceSeason: { value: surface },
        atlasAir: { value: air },
        atlasSeason: { value: weights },
        atlasClimateReady: { value: ready ? 1 : 0 },
        atlasSeasonView: { value: 0 }
    };
    let current = 0,
        disposed = false;
    function update(phase) {
        if (disposed || !ready || !Number.isFinite(phase) || phase === current) return;
        current = wrap(phase);
        weights.fromArray(seasonWeights(current));
    }
    function surfaceAt(lon, lat, annual, at = weights) {
        const [snow, ice, leaf, wet] = lookup(source, source.surface, at, lon, lat, annual);
        return {
            snow: snow / 255,
            ice: ice / 255,
            vegetation: (leaf - 128) / 127,
            wetness: (wet - 128) / 127
        };
    }
    function sample(lon, lat, at = weights) {
        if (!ready || disposed || !Number.isFinite(lon + lat)) return null;
        const [humidity, condensation, east, north] = lookup(source, source.air, at, lon, lat);
        return {
            ...surfaceAt(lon, lat, false, at),
            humidity: humidity / 255,
            condensation: condensation / 255,
            east: (east - 128) / 4,
            north: (north - 128) / 4
        };
    }
    function diagnostics(lon, lat) {
        const site = sample(lon, lat);
        return {
            ready: ready && !disposed,
            width,
            height,
            phase: current,
            weights: weights.toArray(),
            view: uniforms.atlasSeasonView.value,
            versions: [surface.version, air.version],
            bytes: disposed ? 0 : bytes,
            // Vegetation follows the rendered surface. The observer and
            // weather continue to report the selected time in both views.
            sample: site,
            annualSurface: site && uniforms.atlasSeasonView.value === 1 ? surfaceAt(lon, lat, true) : null
        };
    }
    return {
        ready,
        uniforms,
        bytes,
        update,
        sample,
        // A forecast may cross a season or year boundary. Keep the live
        // texture layers and interpolation weight fixed while looking ahead.
        sampleAtPhase(lon, lat, phase) {
            return Number.isFinite(phase) ? sample(lon, lat, seasonWeights(phase)) : null;
        },
        diagnostics,
        setView(view) {
            uniforms.atlasSeasonView.value = ready && Number.isInteger(view) && view >= 0 && view <= 4 ? view : 0;
        },
        restore() {
            if (!disposed) surface.needsUpdate = air.needsUpdate = true;
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            uniforms.atlasClimateReady.value = 0;
            surface.dispose();
            air.dispose();
        }
    };
}

// Both the system-view sphere and P1 mesh shade the same unlit land/water
// material. The channel mask and terrain heights remain independent of time.
export const seasonSurfaceGLSL = `
uniform highp sampler2DArray atlasSurfaceSeason;
uniform float atlasSeasonView;

vec4 atlasSeasonalSurface(vec2 uv){
    if(atlasClimateReady<.5) return vec4(0.);
    vec2 p=vec2(uv.x,1.-uv.y);
    vec4 v;
    if(atlasSeasonView==1.){
        v=.25*(texture(atlasSurfaceSeason,vec3(p,0.))+texture(atlasSurfaceSeason,vec3(p,1.))
             +texture(atlasSurfaceSeason,vec3(p,2.))+texture(atlasSurfaceSeason,vec3(p,3.)));
    }else{
        v=mix(texture(atlasSurfaceSeason,vec3(p,atlasSeason.x)),
              texture(atlasSurfaceSeason,vec3(p,atlasSeason.y)),atlasSeason.z);
    }
    v.ba=(v.ba*255.-128.)/127.;
    return v;
}
`;
export const seasonGLSL =
    seasonSurfaceGLSL +
    `
// A mip averages the noise, but thresholding that average still turns a
// regional coverage near 50% into almost bare or almost solid ice. Fade
// the threshold itself as the grain ceases to be resolved on screen.
float atlasFrostCover(float coverage, float edge, float strength, float texels) {
    float detail = 1. - smoothstep(.35, 1.25, texels);
    return mix(coverage, smoothstep(edge-.1, edge+.1, coverage), strength*detail);
}

void atlasSeasonalLight(inout vec3 base, inout float liquid, vec4 season, float stream, vec2 uv){
    if(atlasClimateReady<.5) return;
    float snow=season.r, ice=season.g, leaf=season.b, water=season.a;
    float land=1.-liquid;
    float green=max(0.,leaf), dormant=max(0.,-leaf);
    float brightness=dot(base,vec3(.2126,.7152,.0722));
    // Preserve spatial variation in the underlying rock and forest albedo.
    vec3 growth=vec3(.32,1.15,.24)*(.055+brightness*.69);
    vec3 litter=vec3(1.,.60,.22)*(.135+brightness*1.05);
    base=mix(base,growth,land*min(.91,1.14*green));
    base=mix(base,litter,land*min(.91,1.15*dormant));

    // Floodplain potential is bounded in the Worker by wetland, drainage
    // and terrain. Do not raise the global water plane or move the sea.
    float freshet=max(0.,water), drought=max(0.,-water);
    float flood=land*smoothstep(.1,.92,freshet)*.75;
    float exposed=liquid*drought*mix(.48,.95,stream);
    base=mix(base,vec3(.026,.126,.155),flood);
    base=mix(base,vec3(.27,.19,.092),exposed);
    liquid=clamp(liquid+flood-exposed,0.,1.);
    if(atlasSeasonView<2.){
        // Break up partial cover in body coordinates. This reads the fixed
        // noise volume, never its wind displacement or the cloud opacity.
        // Body-space derivatives stay continuous across the date line.
        float grain=.5;
        if(atlasCloudReady>.5){
            float lon=(uv.x-.5)*6.28318530718, lat=(uv.y-.5)*3.14159265359;
            vec3 p=vec3(cos(lon)*cos(lat),sin(lat),-sin(lon)*cos(lat));
            vec3 dx=dFdx(p), dy=dFdy(p);
            if(ice>0. || snow>0.){
                float pixel=max(length(dx),length(dy))*float(textureSize(atlasCloudCover,0).x);
                vec3 detail=1.-smoothstep(vec3(.35),vec3(1.25),pixel*vec3(21.,370.,2170.));
                vec4 ridge=vec4(.5);
                if(detail.x>0.){
                    ridge=textureGrad(atlasCloudCover,p*21.,dx*21.,dy*21.);
                    float crystals=textureGrad(atlasCloudCover,p*370.,dx*370.,dy*370.).a;
                    float fine=textureGrad(atlasCloudCover,p*2170.,dx*2170.,dy*2170.).a;
                    grain=clamp(.5+dot(detail,vec3(.8,.7,.5)*(vec3(ridge.a,crystals,fine)-.5)),0.,1.);
                    float coverEdge=clamp(.5+1.5*(grain-.5)+.45*(ridge.g-.5),.1,.9);
                    snow=atlasFrostCover(snow,coverEdge,.75,pixel*21.);
                }
                if(ice>0. && liquid>0.){
                    vec4 floes=textureGrad(atlasCloudCover,p*4.2,dx*4.2,dy*4.2);
                    float edge=clamp(.5+.72*(floes.g-.5)+.94*(floes.a-.5)+.64*detail.x*(ridge.a-.5),.1,.9);
                    ice=atlasFrostCover(ice,edge,.9*liquid,pixel*4.2);
                }
            }
        }
        vec3 glacial=mix(vec3(.52,.70,.79),vec3(.63,.80,.86),liquid);
        base=mix(base,glacial*(.78+.4*grain),ice);
        base=mix(base,vec3(.85,.91,.96)*(.78+.36*grain),snow*max(1.-liquid,ice));
        liquid*=1.-ice;
    }else{
        vec3 neutral=mix(vec3(.018,.052,.088),vec3(.14,.16,.17),land)*(.78+.65*brightness);
        if(atlasSeasonView==2.){
            base=mix(mix(neutral,vec3(.02,.64,.91),ice),vec3(.96),snow*(1.-ice*.8));
        }else if(atlasSeasonView==3.){
            base=mix(neutral,leaf>0.?vec3(.05,.73,.22):vec3(.94,.45,.05),sqrt(abs(leaf)));
        }else{
            base=mix(neutral,water>0.?vec3(.012,.48,.92):vec3(.9,.39,.08),sqrt(abs(water)));
        }
        liquid=0.;
    }
}
`;

const legends = {
    2: [
        ['无冰雪', '#5d676b'],
        ['积雪', '#fafbfd'],
        ['冰川与海冰', '#28d0f5']
    ],
    3: [
        ['枯黄', '#f9b744'],
        ['接近年均', '#697070'],
        ['返青', '#40df82']
    ],
    4: [
        ['偏枯', '#f2a453'],
        ['接近年均', '#697070'],
        ['偏丰', '#1db9f6']
    ]
};
export function bindSeasonControls(climate, environment, signal, draw) {
    const ui = (id) => document.getElementById('globe-season-' + id);
    const select = ui('view'),
        legend = ui('key'),
        panel = ui('panel'),
        site = ui('site');
    const clouds = document.getElementById('globe-clouds');
    let theme = 'terrain';
    function refresh() {
        const view = Number(select.value);
        const thematic = theme === 'terrain' && climate.ready && view >= 2;
        panel.hidden = theme !== 'terrain' || !climate.ready;
        legend.hidden = !thematic;
        if (thematic)
            legends[view].forEach(([text, color], i) => {
                legend.children[i].textContent = text;
                legend.children[i].style.setProperty('--key-color', color);
            });
        clouds.disabled = thematic;
        climate.setView(view);
        environment.setTheme(thematic ? 'climate' : theme);
    }
    if (!climate.ready) ui('note').textContent = '缺少四季气候数据，使用静态地表和程序化云层。';
    select.addEventListener(
        'change',
        () => {
            refresh();
            draw();
        },
        { signal }
    );
    return {
        setTheme(key) {
            theme = key;
            refresh();
        },
        showSite(point) {
            site.hidden = !point || !climate.ready;
            if (site.hidden) return;
            const local = climate.sample(point.lon, point.lat);
            const vegetation =
                local.vegetation > 0.07 ? '植被返青' : local.vegetation < -0.07 ? '植被枯黄' : '植被平稳';
            const water = local.wetness > 0.07 ? '偏丰' : local.wetness < -0.07 ? '偏枯' : '平稳';
            const text =
                '季节估算 · 积雪 ' +
                Math.round(local.snow * 100) +
                '% · 冰层 ' +
                Math.round(local.ice * 100) +
                '%\n' +
                vegetation +
                ' · 水量' +
                water +
                ' · 风速 ' +
                Math.hypot(local.east, local.north).toFixed(1) +
                ' m/s';
            if (site.textContent !== text) site.textContent = text;
        }
    };
}
