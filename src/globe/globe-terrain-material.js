import * as THREE from 'three';
import { cityShadowGLSL } from './globe-city-shadow.js';
import { cartographyGLSL, createChartFrame, globeChartGLSL } from './globe-cartography.js';
import { alpineGLSL } from './globe-alpine.js';
import { littoralGLSL } from './globe-littoral-material.js';
import { biomeGLSL } from './globe-biome-material.js';
import { solarLightingGLSL, ringLightingGLSL, ringShadowGLSL } from './globe-lighting.js';
import { cloudShadowGLSL } from './globe-environment.js';
import { aerialGLSL } from './globe-sky.js';
import { reliefLightingGLSL } from './globe-relief.js';
import { naturalSurfaceLightingGLSL } from './globe-surface-lighting.js';
import { seasonGLSL } from './globe-seasons.js';
import { solarOverlayGLSL } from './globe-solar-overlay.js';

// The mesh position is relative to a nearby origin. Only reconstruct unit
// directions for global maps. Never subtract planet-scale floats for depth,
// parallax, the view vector, or texture coordinates on the final metres.
const vertexShader = `
    uniform vec3 tileOrigin;
    uniform float originHeight, atlasExaggeration;
    attribute vec4 habitat, ecotones;
    attribute float rimElevation;
    varying vec4 zones;
    varying vec4 biomes;
    varying float altitude, atlasCrest;
    uniform vec4 localGround;
    varying vec3 soilPoint;
    attribute vec2 regionUv, previousUv;
    varying vec4 watershedUv;
    varying vec3 body, radialWorld, towardsEye, ground;
    varying vec2 localUv;
    void main() {
        vec4 p = modelViewMatrix * vec4(position, 1.);
        body = tileOrigin + position;
        biomes = habitat;
        zones = ecotones;
        // Subtract squared radii analytically before float rounding.
        altitude = originHeight + dot(2.*tileOrigin+position,position) * (512.*localGround.w)
            / ((length(tileOrigin)+length(body))*atlasExaggeration);
        atlasCrest=rimElevation;
        soilPoint=localGround.xyz+position*localGround.w;
        radialWorld = mat3(modelMatrix) * body;
        towardsEye = -p.xyz;
        ground = mat3(modelMatrix) * normal;
        localUv = uv;
        watershedUv = vec4(previousUv, regionUv);
        gl_Position = projectionMatrix * p;
    }
`;

const fragmentShader = [
    cartographyGLSL,
    globeChartGLSL,
    solarLightingGLSL,
    ringLightingGLSL,
    ringShadowGLSL,
    reliefLightingGLSL.replace('varying vec2 atlasReliefUv;', 'vec2 atlasReliefUv;'),
    cloudShadowGLSL,
    aerialGLSL,
    'uniform sampler2D atlasWaterTexture;',
    '#define ATLAS_SHORE_WIND\nuniform float atlasBreeze;',
    naturalSurfaceLightingGLSL,
    seasonGLSL,
    solarOverlayGLSL,
    'uniform float atlasExaggeration;',
    alpineGLSL,
    'varying vec4 zones;',
    biomeGLSL,
    `
    uniform bool chartActive;
    uniform sampler2D globalMap, detailMap, parentMap, waterGrid, oldWaterGrid, channels, oldChannels;
    uniform sampler2D coastSoil, oldCoastSoil;
    // Share the old ground slot outside a region blend. This keeps the
    // terrain pass within the WebGL 2 minimum of 16 fragment texture units.
    #define ATLAS_TOWN_DEPTH oldCoastSoil
    ${cityShadowGLSL}
    uniform vec2 regionMix, shadowSlots, streamStep, oldStreamStep;
    uniform sampler2D valleyShadow;
    uniform vec2 shadowSizes[8];
    uniform vec4 ridgeUV, oldRidgeUV, vistaUV, oldVistaUV;
    uniform float shadingQuality, waterCapture, ancestorFade;
    varying vec4 biomes;
    varying float altitude, atlasCrest;
    vec4 sampleHorizon(vec2 p, float slot, out float weight) {
        vec2 page=vec2(textureSize(valleyShadow,0))*vec2(1.,.125);
        vec2 size=shadowSizes[int(slot)];
        vec2 edge=min(p,1.-p)*size-.5;
        weight=smoothstep(0.,14.,min(edge.x,edge.y));
        if(weight<=0.)return vec4(0.);
        p *= size/page;
        vec4 packedLight=texture2D(valleyShadow,vec2(p.x,(p.y+slot)*.125));
        return vec4(packedLight.rg,(packedLight.ba*255.-128.)/127.*weight);
    }
    void addBand(inout vec4 here, inout float nearW, vec2 p, float slot, vec4 extent) {
        if(extent.x<=0.)return;
        float farW;
        vec4 wide=sampleHorizon(p*extent.xy+extent.zw,slot,farW);
        // Retain broad shadow casters even over high-resolution grids.
        // Only blend in lower-frequency normals beyond the fine apron.
        here.rg=max(here.rg,wide.rg);
        here.ba+=wide.ba*(1.-nearW);
        nearW+=farW*(1.-nearW);
    }
    vec4 horizon(vec2 p, float slot, vec4 outer, vec4 ridge, vec4 vista, float blend,
                 inout float support, inout float shelter) {
        if(slot<0. || blend<=0.)return vec4(0.);
        float nearW;
        vec4 here=sampleHorizon(p,slot,nearW);
        addBand(here,nearW,p,slot+1.,outer);
        // A surrounding range dims sky light but cannot trap snow
        // on every exposed ledge. Only local concavity feeds snow cover.
        shelter+=here.g*blend;
        addBand(here,nearW,p,slot+2.,ridge);
        addBand(here,nearW,p,slot+3.,vista);
        support+=nearW*blend;
        return here*blend;
    }
    varying vec3 soilPoint;
    uniform vec4 localGround;
    uniform vec4 outerUV,oldOuterUV,waterSizes,oldWaterSizes;
    varying vec4 watershedUv;
    vec4 waterBand(sampler2D grid, vec2 p, vec2 size, float row, vec2 texel) {
        // Keep bilinear taps in their own page, including a 193-wide band
        // packed below a 321-wide town. Alpha already includes the apron.
        vec2 pixel = clamp(p * size, vec2(.5), size - .5);
        return texture2D(grid, (pixel + vec2(0., row)) * texel);
    }
    ${littoralGLSL}
    vec4 nextWater(sampler2D grid, vec2 p, vec4 extent, vec2 size, float row, vec2 texel, vec4 nearWater,
                   float limit, float weight, inout Strand beach) {
        if (nearWater.b >= 1.) return nearWater;
        vec2 q = p * extent.xy + extent.zw;
        if (any(lessThan(q,vec2(0.))) || any(greaterThan(q,vec2(1.)))) return nearWater;
        vec4 s = waterBand(grid,q,size,row,texel);
        addStrand(beach,grid,q,size,row,texel,limit,weight*s.a*(1.-nearWater.b));
        return nearWater + vec4(s.rg,1.,s.b) * (s.a * (1. - nearWater.b));
    }
    vec4 hydrology(sampler2D grid, sampler2D links, vec2 p, float weight, vec4 outer,
                   vec4 ridge, vec4 vista, vec4 sizes, out float surveyed, vec4 limits, inout Strand beach, inout float outlet) {
        surveyed = 0.;
        if (weight <= 0.) return vec4(0.);
        vec2 texel = 1. / vec2(textureSize(grid,0));
        vec4 s = waterBand(grid,p,sizes.xy,0.,texel);
        vec3 subcell = texture2D(links,p).rgb;
        // R-only river textures have zero G/B. In ports G carries surveyed
        // sea coverage and B its weight, including sub-cell coves and piers.
        // The atlas rectangle is a sampling footprint, not shallow water.
        // Only partial texels beside a surveyed coast need a shallow tint.
        surveyed = weight * s.a * subcell.g * (1. - subcell.g);
        // Keep surveyed sub-cell inlets authoritative. Discard the coarse
        // distance if its contour would override finer harbour coverage.
        outlet+=weight*s.a*subcell.r;
        float agreement=1.-smoothstep(.06,.45,abs(subcell.g-s.r*subcell.b));
        addStrand(beach,grid,p,sizes.xy,0.,texel,limits.x,weight*s.a*agreement);
        s.r = s.r * (1. - subcell.b) + subcell.g;
        s.g = max(s.g, subcell.r * (1. - s.r));
        vec4 result=vec4(s.rg,1.,s.b)*s.a;
        // The old valley-only coverage vanished along a rectangle even
        // where both the ridge and vista grids still classified a lake.
        float row = sizes.y;
        if (outer.x > 0.) {
            result = nextWater(grid,p,outer,sizes.zw,row,texel,result,limits.y,weight,beach);
            row += sizes.w;
        }
        if (ridge.x > 0.) {
            result = nextWater(grid,p,ridge,sizes.zw,row,texel,result,limits.z,weight,beach);
            row += sizes.w;
        }
        if (vista.x > 0.) result = nextWater(grid,p,vista,sizes.zw,row,texel,result,limits.w,weight,beach);
        return result*weight;
    }
    // Leave the hydraulic mask and its central thread intact. Only vary
    // the exposed margin where a coarse link meets a dry floodplain. The
    // two sides read the same terrain-space drift, even during an LOD blend.
    float atlasStreamEdge(sampler2D links,vec2 uv,vec2 metre,vec2 drift){
        if(metre.x<=0.)return 0.;
        vec3 nearLink=textureLod(links,uv,0.).rgb;
        if(nearLink.b>.01)return 0.;
        float offset=textureLod(links,uv+drift*metre,0.).r;
        return offset-nearLink.r;
    }
    // A single ring of probes copies the bank as a sharp line into deep
    // water. Integrate the exposed part of a short cross-section instead.
    // Only the water colour depends on this, never channel width or level.
    vec4 atlasBanks(sampler2D links, vec2 uv, vec2 d){
        vec2 a=vec2(d.x,0.),b=vec2(0.,d.y);
        return 1.-vec4(textureLod(links,uv-a,0.).r,textureLod(links,uv+a,0.).r,
                      textureLod(links,uv-b,0.).r,textureLod(links,uv+b,0.).r);
    }
    float atlasLand(vec4 dry){
        return max(max(dry.x,dry.y),max(dry.z,dry.w));
    }
    float atlasShoal(sampler2D links, vec2 uv, vec2 delta, float reach){
        if(delta.x<=0.) return 0.;
        vec2 d=delta*reach;
        vec4 farBank=atlasBanks(links,uv,d);
        float land=atlasLand(farBank);
        if(land<.001) return 0.;
        // Evaluate all four directions at every radius. Picking one dry
        // neighbour creates seams as a diagonal bank crosses a texel.
        float bed=.22*atlasLand(atlasBanks(links,uv,d*.17))
                 +.28*atlasLand(atlasBanks(links,uv,d*.38))
                 +.25*atlasLand(atlasBanks(links,uv,d*.59))
                 +.18*atlasLand(atlasBanks(links,uv,d*.8))+.07*land;
        float shallow=smoothstep(0.,1.,bed);
        // A second bank keeps the bed visible across narrow channels.
        float opposite=max(min(farBank.x,farBank.y),min(farBank.z,farBank.w));
        if(opposite>.001){
            vec4 banks=atlasBanks(links,uv,delta*5.5);
            float narrow=clamp(.69*max(banks.x+banks.y,banks.z+banks.w)-.06,0.,1.);
            shallow=mix(shallow,narrow,opposite);
        }
        return shallow;
    }
    uniform float atlasDayNight, atlasTerrain, atlasNaturalSurface, detailWeight, normalWeight, detailMix;
    uniform vec3 parentTransform;
    uniform vec2 gridStep, sunPixel, sitePixel;
    uniform bool annotations;
    varying vec3 body, radialWorld, towardsEye, ground;
    varying vec2 localUv;
    vec2 bordered(vec2 p) { return (1.5 + p * 253.) / 256.; }
    void main(){
        vec3 n = normalize(body);
        vec2 uv = vec2(.5 + atan(-n.z,n.x) / 6.28318530718, .5 + asin(clamp(n.y,-1.,1.)) / 3.14159265359);
        atlasReliefUv = uv;
        vec2 dx = dFdx(uv), dy = dFdy(uv);
        dx.x -= round(dx.x);
        dy.x -= round(dy.x);
        vec3 albedo = textureGrad(globalMap,uv,dx,dy).rgb;
        bool natural = atlasTerrain > .5 && atlasNaturalSurface > .5;
        float outlet=0., channelCover=0., water = 0., originalWater = 0., bank = 0., shallows = 0.;
        vec4 season = vec4(0.);
        Strand beach=Strand(vec4(0.),vec2(0.));
        if (natural) {
            vec4 overview = vec4(albedo, 1. - textureGrad(atlasWaterTexture,uv,dx,dy).r);
            vec4 base = overview;
            if (parentTransform.z > 0.) {
                base = mix(overview,texture2D(parentMap, bordered(parentTransform.xy + localUv * parentTransform.z)),ancestorFade);
            }
            if (detailWeight > 0.) {
                vec2 margin=min(localUv,1.-localUv);
                float edge=smoothstep(0.,.12,min(margin.x,margin.y));
                float weight=detailWeight*mix(edge,1.,detailWeight);
                base=mix(base,texture2D(detailMap,bordered(localUv)),weight);
            }
            base = mix(overview,base,detailMix);
            water = 1. - base.a;
            albedo = base.rgb;
            // The same two complete grids and interpolation fraction drive
            // height, shore position and river coverage. Never bake a transient
            // projection of a river into a persistent face texture.
            season = atlasSeasonalSurface(uv);
            float oldSurvey, newSurvey;
            vec4 flow = hydrology(oldWaterGrid,oldChannels,watershedUv.xy,regionMix.x,oldOuterUV,
                                  oldRidgeUV,oldVistaUV,oldWaterSizes,oldSurvey,oldShoreLimits,beach,outlet);
            flow += hydrology(waterGrid,channels,watershedUv.zw,regionMix.y,outerUV,
                                  ridgeUV,vistaUV,waterSizes,newSurvey,shoreLimits,beach,outlet);
            // Move the banks within their antialiased footprint. The underlying
            // D8 paths, widths and standing water mask stay in the P2 cache.
            float channel = clamp(flow.g + 1.8*season.a*flow.g*(flow.b-flow.g),0.,flow.b);
            flow.r += season.a*flow.r*(flow.b-flow.r);
            // A river centreline can continue across submerged cells at its
            // outlet. Its residual coverage cannot exceed the exposed land.
            channel=min(channel,max(0.,flow.b-flow.r));
            if(flow.a>.45 && flow.r<.01 && localGround.w>0. && atlasSeasonView<2. && atlasCloudReady>.5){
                float dist=length(towardsEye)*512.*localGround.w;
                if(dist<240.){
                    vec2 eddy=textureLod(atlasCloudCover,soilPoint*5.,0.).ga-.5;
                    vec2 pebble=textureLod(atlasCloudCover,soilPoint*17.,0.).ar-.5;
                    vec2 drift=(eddy*2.1+pebble*.52)*(1.-smoothstep(65.,240.,dist));
                    float change=0.;
                    if(regionMix.x>.001)change+=regionMix.x*atlasStreamEdge(oldChannels,watershedUv.xy,oldStreamStep,drift);
                    if(regionMix.y>.001)change+=regionMix.y*atlasStreamEdge(channels,watershedUv.zw,streamStep,drift);
                    // Seasonal and P2 masks still bound the effect.
                    float altered=channel+.81*change*smoothstep(.45,.9,flow.a);
                    channel=clamp(altered,channel*.85*smoothstep(.38,.91,channel),max(0.,flow.b-flow.r));
                }
            }
            channelCover=channel;
            float shore = clamp(flow.r + channel,0.,flow.b);
            // A coverage ramp across a whole simulation cell reads as
            // translucent grass. Restrict the standing-water edge to a pixel.
            float standing=flow.r/max(flow.b,.0001);
            float rim=clamp(.57*fwidth(standing),.018,.5);
            float resolved=smoothstep(.5-rim,.5+rim,standing);
            if (atlasSeasonView<2. && localGround.w>0.) {
                float sharp=smoothstep(.72,1.,flow.b)*(1.-max(outlet,channel));
                shore=mix(shore,min(flow.b,resolved*flow.b+channel),sharp);
            }
            // On sea cliffs, a single face can traverse tens of metres
            // vertically within one survey cell. Clip the *material* to
            // the water level, leaving the shared DEM and lakes untouched.
            float cliff=beach.cover.y*smoothstep(.25,.8,beach.field.y);
            shore*=1.-cliff*smoothstep(.12,1.1,altitude);
            float flood = max(0.,shore - water*flow.b);
            float exposed = max(0.,water*flow.b - shore);
            if (exposed > 0.) {
                vec4 soil = texture2D(oldCoastSoil,watershedUv.xy)*regionMix.x
                          + texture2D(coastSoil,watershedUv.zw)*regionMix.y;
                vec3 dry = soil.a > .01 ? soil.rgb / soil.a : vec3(.22,.20,.12);
                albedo = mix(albedo,dry,exposed);
            }
            // A single shallow-water tint on both sides of the old coarse shore.
            albedo = mix(albedo,vec3(.021,.16,.25),max(flood,oldSurvey + newSurvey));
            // Wet gravel and sand bars are confined to the P2 channel
            // neighbourhood, including where an abandoned loop meets land.
            bank=max(0.,flow.a-shore);
            // Read the unified survey, not a second shoreline threshold.
            // Fade the shallow bed over a resolved bank pixel, suppress
            // colour fringes on channels narrower than a pixel.
            float edgeWidth = max(.001, fwidth(shore));
            shallows = clamp(4.*shore*(flow.b-shore),0.,1.) *
                (1.-smoothstep(.34,.94,edgeWidth)) * (1.-channel);
            float runoff=clamp(.5+.5*season.a,0.,1.);
            vec3 gravel=mix(vec3(.31,.235,.13),vec3(.095,.115,.061),runoff);
            // Fine damp shingle between the bank and the floodplain.
            // The coordinates are anchored to the terrain, never the camera.
            if(bank>.002 && localGround.w>0. && atlasSeasonView<2.){
                vec3 pebbles=soilPoint*218.;
                float grit=dot(sin(pebbles+cos(pebbles.zxy*.32)),vec3(.16,.24,.15));
                vec3 moss=mix(vec3(.14,.171,.053),vec3(.058,.118,.043),runoff);
                vec3 silt=mix(moss,gravel,smoothstep(.17,.85,bank+grit*.45));
                albedo=mix(albedo,silt*(1.+grit*.42),smoothstep(.02,.97,bank)*.76);
            }
            vec3 river=mix(vec3(.013,.098,.119),vec3(.039,.167,.189),runoff);
            river+=.019*smoothstep(.04,.56,1.-channel);
            if (atlasSeasonView < 2.) {
                vec3 sediment = mix(vec3(.155,.216,.136),vec3(.041,.145,.121),runoff);
                albedo = mix(albedo,sediment,.57*shallows*(1.-season.g));
            }
            albedo = mix(albedo,river,channel);
            water = water*(1.-flow.b)+shore;
            // A surveyed estuary can fill the full width of a bay before
            // becoming salt water. Keep this an open water connection:
            // no cross-channel beach and no colour step at the last river cell.
            if(beach.cover.y > .001 && outlet > 0. && atlasSeasonView < 2.){
                float dist=beach.field.x/max(.001,beach.cover.x);
                float width=mix(oldShoreLimits.x,shoreLimits.x,regionMix.y);
                float plume=(1.-smoothstep(0.,max(95.,width*.92),dist))*beach.cover.y;
                plume*=smoothstep(.08,.62,outlet);
                albedo=mix(albedo,vec3(.021,.16,.25),plume);
            }
            // Flood stage is a regional signal. Resolve it into shoreline
            // and channel coverage instead of tinting an entire valley.
            if (atlasSeasonView < 2. && season.a>0.)
                season.a *= 1.-flow.b+min(flow.b,shore*1.35+bank*.48);
            originalWater = water;
            atlasSeasonalLight(albedo,water,season,channel,uv);
        }
        vec3 radial = normalize(radialWorld);
        vec3 lightDir = normalize(atlasStarPosition);
        vec3 view = normalize(towardsEye * mat3(viewMatrix));
        float day = dot(radial,lightDir);
        vec3 color = albedo;
        float terrainShade = 0., opticalColumn = 0.;
        if (natural) {
            vec3 slope = normalize(ground);
            if (normalWeight < 1.) slope=normalize(mix(atlasReliefNormal(radial),slope,normalWeight));
            float support=0.,shelter=0.;
            vec4 shadeField=horizon(watershedUv.xy,shadowSlots.x,oldOuterUV,oldRidgeUV,oldVistaUV,regionMix.x,support,shelter);
            shadeField+=horizon(watershedUv.zw,shadowSlots.y,outerUV,ridgeUV,vistaUV,regionMix.y,support,shelter);
            terrainShade = clamp(shadeField.r+.45*shadeField.g,0.,1.);
            if(support>.001){
                vec3 east=cross(atlasReliefNorth,radial);
                east/=max(length(east),.00001);
                vec2 tilt=shadeField.ba/support;
                vec3 detailNormal=radial*sqrt(max(.0001,1.-dot(tilt,tilt)))+
                    east*tilt.x+cross(radial,east)*tilt.y;
                slope=normalize(mix(slope,detailNormal,support*.84));
            }
            vec3 waterNormal=radial;
            if(localGround.w>0. && atlasSeasonView<2. && atlasCloudReady>.5){
                float mask=max(water,originalWater);
                float range=length(towardsEye)*localGround.w*512.;
                vec3 windBump;
                atlasBiome(albedo,biomes,soilPoint,n,radial,slope,season,mask,shadingQuality,range,altitude,bank,shelter,windBump);
                atlasAlpine(albedo,slope,radial,n,soilPoint,altitude,season,mask,shadingQuality,shelter,range,biomes.r,zones.b);
                // A world-locked capillary normal breaks the mirror band
                // on rivers. Resolve only ripples larger than a pixel.
                vec3 sx=dFdx(soilPoint), sy=dFdy(soilPoint);
                float margin=0.;
                if((channelCover>.001 || bank>.18) && range<450.){
                    if(channelCover>.001){
                        vec2 bar=textureGrad(atlasCloudCover,soilPoint*3.,sx*3.,sy*3.).ga;
                        float reach=clamp(9.+(bar.x-.5)*6.+(bar.y-.5)*3.,5.5,13.);
                        if(regionMix.x>.001)margin+=regionMix.x*atlasShoal(oldChannels,watershedUv.xy,oldStreamStep,reach);
                        if(regionMix.y>.001)margin+=regionMix.y*atlasShoal(channels,watershedUv.zw,streamStep,reach);
                    }
                    paintStream(albedo,soilPoint,sx,sy,bank,channelCover,margin,range,season);
                }
                if(beach.cover.x>.001){
                    paintStrand(albedo,water,slope,radial,soilPoint,sx,sy,beach.field/beach.cover.x,
                                beach.cover.x,beach.cover.y/beach.cover.x,channelCover,season.r,season.g,shadingQuality,altitude,outlet);
                }
                if(waterCapture>1.5 && range<4100. && water>.025){
                    float coast=beach.field.x/max(.001,beach.cover.x);
                    float edge=beach.cover.x*(1.-smoothstep(0.,32.,max(0.,-coast)));
                    float bed=clamp(edge*.92+shallows*.28,0.,1.);
                    float fresh=smoothstep(.24,.85,channelCover);
                    float bar=margin*(1.-smoothstep(220.,450.,range));
                    if(water>.42 && season.g<.38) opticalColumn=mix(.29+.31*bed,.69+.29*bar,fresh);
                }else if(waterCapture>.5 && range<5000. && water<.01){
                    // Reserve a narrow interval above ordinary pasture and
                    // below water for the trailing roots at a sea cliff.
                    opticalColumn=atlasRimGrass>.12 ? .17+.04*atlasRimGrass : .155*atlasSward;
                }
                if(water>.01 && shadingQuality>.5 && range<5600. && atlasDayNight>.5){
                    float ripple=(1.-season.g)*(1.-smoothstep(950.,5600.,range))*(1.-.62*shallows);
                    vec3 tilt=mat3(modelMatrix)*atlasWaveSlope(soilPoint,sx,sy,channelCover);
                    waterNormal=normalize(radial+ripple*(tilt-radial*dot(radial,tilt)));
                }
                // Apply micro-relief after snow, rock and coastline masks.
                slope=normalize(slope+windBump-slope*dot(windBump,slope));
                color=albedo;
            }
            if (atlasDayNight > .5 && atlasSeasonView < 2.) {
                color = atlasSurfaceLight(albedo,radial,view,lightDir,length(atlasStarPosition),uv,water,slope,shadeField.rg,shadingQuality>.5,length(body)-1.,waterNormal);
            } else {
                // Neutral hill shading for exploration while daylight is disabled.
                vec3 key = vec3(-.65,.75,.1) * mat3(viewMatrix);
                float relief = dot(slope - radial,key);
                float contrast = atlasSeasonView >= 2. ? .65 : mix(1.35, 3.5, normalWeight);
                float shade = clamp(1. + contrast * relief, .32, 1.68);
                // Keep texture contrast on bright ice as well as on rock.
                float snow = smoothstep(.64,.9,albedo.b) * smoothstep(.52,.84,albedo.r);
                shade = mix(shade, .84 + (shade-1.) * .73, snow);
                color *= mix(shade*(1.-.52*shadeField.g),1.,water);
            }
            if(atlasTownParams.x>0. && atlasSeasonView<2.) {
                float shadow=1.-atlasCityShadow(-towardsEye*atlasTownParams.w);
                color*=mix(vec3(1.),vec3(.33,.42,.55),shadow);
            }
        } else if (chartActive) {
            color = chartColor(detailMap,albedo,globeChartDelta(-towardsEye,uv));
        } else if (atlasDayNight > .5) {
            float direct = atlasSolarDiffuse(day);
            float transmission = atlasRingTransmission(radial,lightDir,length(atlasStarPosition));
            color *= .018 + .07 * smoothstep(-.16,.25,day) + 1.08 * direct * transmission;
        }
        if (natural && atlasSeasonView < 2. && atlasSkyParams.x > 0.) {
            color = atlasVista(color,-view,length(towardsEye),lightDir,atlasDayNight,terrainShade);
        }
        if (gridStep.x > 0.) {
            vec2 stepUv = gridStep / vec2(360.,180.);
            vec2 dist = abs(fract((uv-.5)/stepUv+.5)-.5) * stepUv / max(abs(dx)+abs(dy),vec2(1e-8));
            float line = 1.-smoothstep(.2,1.,min(dist.x,dist.y)/dpr);
            float lit = mix(1., smoothstep(-.15,.3,day),atlasDayNight);
            color = mix(color, mix(vec3(.33,.62,.94),vec3(.018,.045,.105),lit), .65*line);
        }
        if (annotations) {
            vec4 layer = solarLayer(n,sunPixel,sitePixel);
            color = mix(color,layer.rgb,layer.a);
        }
        gl_FragColor = vec4(color,1.-opticalColumn);
        #include <colorspace_fragment>
    }`
].join('\n');

export function createTerrainMaterial(celestial, camera, renderer, planet, graticule, shadows, cartography, cityShadow) {
    const { spin, overlay } = celestial;
    const chartFrame = createChartFrame();
    const u = {
        ...celestial.terrainUniforms,
        ...overlay.uniforms,
        shadowSlots: { value: new THREE.Vector2(-1, -1) },
        valleyShadow: { value: null },
        shadowSizes: { value: new Float32Array(16) },
        ...shadows?.uniforms,
        atlasTownClip: cityShadow?.uniforms.atlasTownClip || { value: new THREE.Matrix4() },
        atlasTownParams: { value: new THREE.Vector4(0,0,0,0) },
        atlasBreeze: { value: 0 },
        waterCapture: { value: 0 },
        ancestorFade: { value: 1 },
        shadingQuality: { value: 1 },
        atlasExaggeration: { value: 1 },
        originHeight: { value: 0 },
        annotations: { value: false },
        globalMap: { value: null },
        chartActive: { value: false },
        chartBounds: { value: cartography?.bounds ?? new THREE.Vector4(0, 0, 0, 0) },
        ...chartFrame.uniforms,
        coastSoil: { value: null },
        oldCoastSoil: { value: null },
        channels: { value: null },
        oldChannels: { value: null },
        waterGrid: { value: null },
        oldWaterGrid: { value: null },
        shoreLimits: { value: new THREE.Vector4() },
        oldShoreLimits: { value: new THREE.Vector4() },
        waterSizes: { value: new THREE.Vector4() },
        oldWaterSizes: { value: new THREE.Vector4() },
        regionMix: { value: new THREE.Vector2() },
        streamStep: { value: new THREE.Vector2() },
        oldStreamStep: { value: new THREE.Vector2() },
        outerUV: { value: new THREE.Vector4() },
        oldOuterUV: { value: new THREE.Vector4() },
        ridgeUV: { value: new THREE.Vector4() },
        oldRidgeUV: { value: new THREE.Vector4() },
        vistaUV: { value: new THREE.Vector4() },
        oldVistaUV: { value: new THREE.Vector4() },
        detailMap: { value: null },
        parentMap: { value: null },
        gridStep: { value: new THREE.Vector2() },
        sunPixel: { value: new THREE.Vector2() },
        sitePixel: { value: new THREE.Vector2() },
        tileOrigin: { value: null },
        localGround: { value: new THREE.Vector4(0, 0, 0, 0) },
        parentTransform: { value: new THREE.Vector3() },
        detailWeight: { value: 0 },
        detailMix: { value: 0 },
        normalWeight: { value: 0 }
    };
    const material = new THREE.ShaderMaterial({ uniforms: u, vertexShader, fragmentShader });
    material.defaultAttributeValues.rimElevation = [0];
    const point = new THREE.Vector3();
    function project(direction, pixel, elevation) {
        point
            .copy(direction)
            .multiplyScalar(1 + elevation(direction))
            .applyMatrix4(spin.matrixWorld);
        if (point.dot(camera.position) <= point.lengthSq()) return pixel.set(-100, -100);
        point.project(camera);
        pixel
            .set(point.x + 1, point.y + 1)
            .multiply(u.size.value)
            .multiplyScalar(0.5);
    }
    const emptyExtent = new THREE.Vector4(0, 0, 0, 0);
    function streamFootprint(target, region) {
        const grid = region?.relief, spec = region?.spec;
        if (!grid || !spec || !region.channels || grid.dyMeters > 20) return target.set(0, 0);
        target.set(1 / (grid.dxMeters * spec.width), 1 / (grid.dyMeters * spec.rows));
    }
    function frame(clearance, elevation, regions, radius = 0, quality = 1, exaggeration = 1) {
        streamFootprint(u.streamStep.value, regions.current);
        streamFootprint(u.oldStreamStep.value, regions.previous);
        u.atlasBreeze.value = (performance.now() / 1000) % 4096;
        u.atlasExaggeration.value = exaggeration;
        u.shadingQuality.value = quality;
        u.localGround.value.w = clearance * radius < 115000 ? radius / 512 : 0;
        u.coastSoil.value = regions.current.coast ?? null;
        const projected = cityShadow && !regions.previous && cityShadow.uniforms.atlasTownParams.value.x > 0;
        if (projected) u.atlasTownParams.value.copy(cityShadow.uniforms.atlasTownParams.value);
        else u.atlasTownParams.value.x = 0;
        u.oldCoastSoil.value = projected ? cityShadow.uniforms.atlasTownDepth.value : regions.previous?.coast ?? null;
        u.channels.value = regions.current.channels ?? null;
        u.oldChannels.value = regions.previous?.channels ?? null;
        u.waterGrid.value = regions.current.map ?? null;
        u.oldWaterGrid.value = regions.previous?.map ?? null;
        u.shoreLimits.value.copy(regions.current.shoreLimits ?? emptyExtent);
        u.oldShoreLimits.value.copy(regions.previous?.shoreLimits ?? emptyExtent);
        u.waterSizes.value.copy(regions.current.waterSizes ?? emptyExtent);
        u.oldWaterSizes.value.copy(regions.previous?.waterSizes ?? emptyExtent);
        u.outerUV.value.copy(regions.current.outerUV ?? emptyExtent);
        u.oldOuterUV.value.copy(regions.previous?.outerUV ?? emptyExtent);
        u.ridgeUV.value.copy(regions.current.ridgeUV ?? emptyExtent);
        u.oldRidgeUV.value.copy(regions.previous?.ridgeUV ?? emptyExtent);
        u.vistaUV.value.copy(regions.current.vistaUV ?? emptyExtent);
        u.oldVistaUV.value.copy(regions.previous?.vistaUV ?? emptyExtent);
        u.regionMix.value.set(
            u.oldWaterGrid.value ? 1 - regions.fraction : 0,
            u.waterGrid.value ? regions.fraction : 0
        );
        u.globalMap.value = planet.material.map;
        u.chartActive.value = !!cartography?.overview;
        if (cartography?.detail) chartFrame.update(cartography.bounds, spin, camera);
        u.detailMix.value = 1 - THREE.MathUtils.smoothstep(clearance, 0.32, 0.9);
        u.normalWeight.value = 1 - THREE.MathUtils.smoothstep(clearance, 0.015, 0.25);
        u.dpr.value = renderer.getPixelRatio();
        const step = graticule.userData.step;
        u.gridStep.value.set(graticule.visible && step ? step.lon : 0, step?.lat || 0);
        u.annotations.value = overlay.overlay.visible;
        if (u.annotations.value) {
            renderer.getDrawingBufferSize(u.size.value);
            project(u.sun.value, u.sunPixel.value, elevation);
            project(u.site.value, u.sitePixel.value, elevation);
        }
    }
    // Shared shader and uniforms for every draw. Only tile-local state changes.
    function bind({ mesh, tile, own, ancestor, weight, ancestorFade = 1 }) {
        u.tileOrigin.value = mesh.position;
        const local = u.localGround.value;
        if (local.w) {
            u.originHeight.value = ((mesh.position.length() - 1) * 512 * local.w) / u.atlasExaggeration.value;
            local.x = (mesh.position.x * local.w) % 8;
            local.y = (mesh.position.y * local.w) % 8;
            local.z = (mesh.position.z * local.w) % 8;
        }
        u.detailMap.value = cartography?.detail ?? own?.map ?? null;
        u.parentMap.value = ancestor?.map ?? null;
        u.ancestorFade.value = ancestorFade;
        u.detailWeight.value = weight;
        if (ancestor) {
            const scale = 2 ** (ancestor.tile.z - tile.z);
            u.parentTransform.value.set(tile.x * scale - ancestor.tile.x, tile.y * scale - ancestor.tile.y, scale);
        } else u.parentTransform.value.z = 0;
        material.uniformsNeedUpdate = true;
    }
    function reset() {
        u.detailMap.value = u.parentMap.value = u.tileOrigin.value = null;
        u.waterGrid.value = u.oldWaterGrid.value = u.channels.value = u.oldChannels.value = null;
        u.coastSoil.value = u.oldCoastSoil.value = null;
    }
    return { material, frame, bind, reset };
}
