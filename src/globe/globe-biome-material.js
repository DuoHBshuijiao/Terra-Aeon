// Value noise over the planet's Cartesian position. A fixed lattice shared
// by the terrain and tree scatter avoids latitude seams, degenerate tangent
// projections and the long parallel clearings of a sinusoidal mask.
const gladeSpacing = 92;
const standSpacing = 482;
function lattice(x, y, z) {
    let n = Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791);
    n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
    return ((n ^ (n >>> 15)) >>> 16) / 65535;
}
function curve(t) {
    return t * t * (3 - 2 * t);
}
function slice(x, y, z, u, v) {
    const p = lattice(x, y, z) * (1 - u) + lattice(x + 1, y, z) * u;
    const q = lattice(x, y + 1, z) * (1 - u) + lattice(x + 1, y + 1, z) * u;
    return p * (1 - v) + q * v;
}
function density(east, north, depth, spacing) {
    const x = east / spacing,
        y = north / spacing,
        z = depth / spacing;
    const a = Math.floor(x),
        b = Math.floor(y),
        c = Math.floor(z);
    const u = curve(x - a),
        v = curve(y - b),
        w = curve(z - c);
    return slice(a, b, c, u, v) * (1 - w) + slice(a, b, c + 1, u, v) * w;
}

// Two scales break the pattern of isolated round clearings. Both the
// scatter and far material use the same geocentric coordinates and weights.
export function forestPatch(east, north, depth) {
    const clearing = density(east, north, depth, gladeSpacing);
    const stand = density(east, north, depth, standSpacing);
    return Math.max(0, Math.min(1, 0.68 * clearing + 0.64 * stand - 0.16));
}

// Annual cover is carried by mesh vertices. All scales sample the same
// stationary noise volume, independent of the motion and opacity of clouds.
export const biomeGLSL = `
float atlasSward = 0.;
float atlasForestDensity(vec3 p) {
    vec3 d=fract(p);
    d=d*d*(3.-2.*d);
    highp uvec3 k=uvec3(ivec3(floor(p)));
    highp uvec4 a=(k.x+uvec4(0u,1u,0u,1u))*73856093u ^ (k.y+uvec4(0u,0u,1u,1u))*19349663u;
    highp uvec4 b=a^((k.z+1u)*83492791u);
    a^=k.z*83492791u;
    a=(a^(a>>16u))*0x7feb352du;
    b=(b^(b>>16u))*0x7feb352du;
    vec4 z=mix(vec4((a^(a>>15u))>>16u),vec4((b^(b>>15u))>>16u),d.z)/65535.;
    vec2 y=mix(z.xy,z.zw,d.y);
    return mix(y.x,y.y,d.x);
}
// A randomly placed crown in every cell. Inspect its neighbours too,
// so the centre can move a full cell width without revealing a grid.
// Each frequency divides the 4096 m local terrain rebase period exactly.
float atlasCrownPlane(vec2 p, vec2 along, highp uint mask){
    highp uvec2 base=uvec2(ivec2(floor(p)));
    vec2 f=fract(p);
    float light=0., occluded=0.;
    for(int i=-1;i<=1;++i){
        for(int j=-1;j<=1;++j){
            ivec2 stepCell=ivec2(i,j);
            highp uvec2 k=(base+uvec2(stepCell))&mask;
            highp uint h=(k.x*73856093u ^ k.y*19349663u)+83492791u;
            h=(h^(h>>16u))*0x7feb352du;
            h^=h>>15u;
            vec2 jitter=vec2(uvec2(h,h>>8u)&255u)/255.;
            vec2 delta=f-vec2(stepCell)-jitter;
            float cap=max(0.,1.-(1.26+.83*float((h>>16u)&255u)/255.)*dot(delta,delta));
            float dome=cap*cap*(.6+.4*float(h>>24u)/255.);
            // Project the neighbouring crowns down-sun. The same jitter
            // and height drive both the illuminated cap and its footprint.
            float relief=float(h>>24u)/255.;
            vec2 shadow=delta+along*(.31+.51*relief);
            float block=max(0.,1.-1.84*dot(shadow,shadow));
            occluded=max(occluded,block*block*(.46+.54*relief));
            light=max(light,dome*(.91+1.95*dot(delta,along)));
        }
    }
    return light-.28-.54*occluded*(1.-min(light,1.));
}
float atlasCrownLight(vec3 p, vec3 along, vec3 weights, highp uint mask){
    float value=0.;
    if(weights.x>.001)value+=weights.x*atlasCrownPlane(p.yz,along.yz,mask);
    if(weights.y>.001)value+=weights.y*atlasCrownPlane(p.zx,along.zx,mask);
    if(weights.z>.001)value+=weights.z*atlasCrownPlane(p.xy,along.xy,mask);
    return value;
}
// Cross-wind section in the frame of windRelief(). The first row follows
// the prevailing wind. All coefficients are whole cycles over the terrain
// origin's eight-unit wrap. The same frame stretches sand and snow ridges.
const mat3 atlasDriftFrame=mat3(5.625,0.,-1.25, 3.5,1.75,.625, 4.5,-.875,1.25);
float atlasIceCrack(float phase, float width, float span) {
    float distanceToLip=abs(fract(phase+.5)-.5);
    float blur=.75*span;
    return (1.-smoothstep(.17*width,width+blur,distanceToLip))*width/(width+blur)
           *(1.-smoothstep(.04,.18,span));
}
void atlasBiome(inout vec3 base, vec4 habitat, vec3 p, vec3 direction, vec3 radial, vec3 slope,
                vec4 season, float water, float quality, float range, float altitude, float bank, float shelter,
                out vec3 windBump) {
    windBump=vec3(0.);
    // Keep the forest envelope out to the visible horizon. Fade the
    // individual crowns by pixel footprint and the whole biome by eye
    // altitude on ascent to orbit, never by distance to a ridge.
    float land = (1.-water)*(1.-season.r)*(1.-season.g)
               *(1.-smoothstep(32.,110.,atlasSkyParams.y*atlasSkyParams.w));
    vec3 dx=dFdx(p),dy=dFdy(p);
    float footprint = 512.*max(length(dx),length(dy));
    // At a grazing angle the long axis can erase even clearly resolved
    // cross-slope detail. Limit the bias to a single mip level.
    float shortAxis = 512.*min(length(dx),length(dy));
    float bias = mix(1.,.52,smoothstep(2.,8.,footprint/max(shortAxis,.0001)));
    dx*=bias; dy*=bias;
    float icefield=zones.b*(1.-water)*(1.-smoothstep(8000.,22000.,range));
    if(icefield>.005 && footprint<55.){
        // Broken shear fractures. Width is a physical parameter rather than
        // a threshold on the noise value, which made broad blue pools where
        // the texture gradient was nearly zero. Integrate subpixel slits.
        vec4 flow=textureGrad(atlasCloudCover,p*.375,dx*.375,dy*.375);
        vec4 rift=textureGrad(atlasCloudCover,p*2.+.18*(flow.gra-.5),dx*2.,dy*2.);
        vec3 axis=vec3(12.5,7.625,9.75);
        vec4 chips=textureGrad(atlasCloudCover,p*15.+.11*(rift.rga-.5),dx*15.,dy*15.);
        float span=max(abs(dot(dx,axis)),abs(dot(dy,axis)))/bias+.022*footprint;
        float bend=.85*flow.r+.51*rift.g+.18*rift.a+.094*chips.g+.038*chips.a;
        float cut=dot(p,axis)+bend;
        float side=dot(p,vec3(3.5,12.375,-16.25))-.78*bend+.47*rift.r;
        float broken=.57*rift.a+.43*flow.a+.17*(chips.a-.5);
        float tear=smoothstep(.41,.67,broken);
        float branch=smoothstep(.51,.71,.51*rift.g+.36*flow.a+.13*chips.g);
        float width=.013+.024*tear;
        float slit=atlasIceCrack(cut,width,span)*tear;
        float fork=atlasIceCrack(side,.019,span+.011*footprint)*branch;
        float collar=atlasIceCrack(cut,width*3.,span)*tear+
                     atlasIceCrack(side,.056,span+.011*footprint)*branch;
        float frost=0.;
        float weight=icefield*(1.-smoothstep(9.,55.,footprint));
        if(quality>.5 && footprint<5.){
            vec3 q=atlasDriftFrame*p+.14*(rift.rga-.5);
            vec3 u=atlasDriftFrame*dx,v=atlasDriftFrame*dy;
            vec4 drift=textureGrad(atlasCloudCover,q,u,v);
            vec4 lee=textureGrad(atlasCloudCover,q+vec3(.022,0.,0.),u,v);
            float strength=(1.-smoothstep(.52,5.,footprint))*(.42+.58*smoothstep(.19,.68,rift.g));
            frost=strength*(drift.a-.5+.46*(drift.g-.5));
            vec3 bump=normalize(axis)*(.53*(drift.a-lee.a)*strength);
            if(footprint<.96){
                // Smaller wind crusts break into jagged chips on the lips.
                vec3 grainPos=9.*q+.16*(drift.gra-.5)+.054*(chips.arg-.5);
                vec4 grain=textureGrad(atlasCloudCover,grainPos,u*9.,v*9.);
                float close=1.-smoothstep(.095,.96,footprint);
                float crust=.43+.62*strength+.58*min(1.,collar);
                frost+=close*crust*(grain.a-.5+.64*(grain.g-.5));
                bump+=close*crust*(normalize(axis)*(.46*(grain.g-.5))+.21*(grain.arg-.5));
            }
            windBump+=mat3(modelMatrix)*(bump+.54*collar*(chips.gra-.5))*weight;
        }
        vec3 snow=mix(vec3(.27,.51,.686),vec3(.89,.931,.984),
                      smoothstep(.18,.65,.62*flow.r+.38*rift.g+.09*frost));
        snow*=1.+.27*frost+.13*(rift.a-.5)+.22*collar*(.44+chips.a-.5);
        base=mix(base,mix(snow,vec3(.028,.151,.231),.9*max(slit,fork)),weight);
    }
    if(land<.005) return;
    vec4 patchwork = textureGrad(atlasCloudCover,p*.125,dx*.125,dy*.125);
    // Undo the vertex displacement before sampling the crown field. The
    // periodic rebase is a whole number of texture periods at all scales.
    vec3 groundPoint=p-direction*(altitude*atlasExaggeration/512.);
    vec4 grain = textureGrad(atlasCloudCover,groundPoint*2.,dx*2.,dy*2.);
    float cliff = smoothstep(.10,.56,length(slope-radial)/atlasExaggeration);
    float shade = .5*(patchwork.r-.5)+.36*(grain.g-.5);
    float green = max(0.,season.b);
    float litter = max(0.,-season.b);
    vec3 soil=base;
    float arid=habitat.g;
    float savanna=zones.g, jungle=zones.a;
    if(arid>.005){
        float dune=clamp(zones.r/max(arid,.001),0.,1.);
        vec4 rock=textureGrad(atlasCloudCover,p*11.,dx*11.,dy*11.);
        vec4 fines=textureGrad(atlasCloudCover,p*56.,dx*56.,dy*56.);
        // Desert varnish, pale deflation corridors and beds of angular clasts.
        float fan=smoothstep(.28,.69,grain.g*.65+patchwork.a*.35+.23*(rock.g-.5));
        float pavement=smoothstep(.34,.54,abs(rock.r-.5)+.49*fines.a+.13*rock.g);
        vec3 gobi=mix(vec3(.118,.083,.068),vec3(.415,.306,.192),fan);
        gobi*=.73+.44*pavement+.49*(rock.a-.5)+.32*(fines.g-.5);
        // Irregular trains of ripples. Follow the long dune's wind axis,
        // but let individual crests die out and branch around small fans.
        // Slope at the two sides of a crest reverses with the local sun.
        float sandRib=0.;
        if(quality>.5 && footprint<4. && dune>.005){
            vec3 q=atlasDriftFrame*p+.23*(grain.rga-.5)+.17*(patchwork.agr-.5);
            vec3 u=atlasDriftFrame*dx,v=atlasDriftFrame*dy;
            vec4 wind=textureGrad(atlasCloudCover,q,u,v);
            vec4 lee=textureGrad(atlasCloudCover,q+vec3(.022,0.,0.),u,v);
            float strength=(1.-smoothstep(.51,4.,footprint))*(1.-cliff)
                          *(.34+.66*smoothstep(.27,.71,grain.g));
            float tilt=wind.a-lee.a;
            sandRib=wind.a-.5+.37*(wind.g-.5);
            // Compress ripples on windward faces. Crosswind patches form
            // only in the gaps, with an independent projected wavelength.
            vec3 windAxis=normalize(vec3(5.625,3.5,4.5));
            float aspect=dot(slope-radial,mat3(modelMatrix)*windAxis)/atlasExaggeration;
            vec3 front=vec3(204.,124.,161.);
            vec3 crosswind=vec3(336.,113.,102.);
            float a=max(abs(dot(dx,front)),abs(dot(dy,front)))/bias;
            float b=max(abs(dot(dx,crosswind)),abs(dot(dy,crosswind)))/bias;
            float field=smoothstep(.32,.68,.62*wind.r+.38*grain.g-.63*aspect);
            float w=(1.-smoothstep(.12,.43,a+.054*footprint))*field;
            float v2=(1.-smoothstep(.12,.43,b+.071*footprint))*(1.-field);
            float rippleA=dot(p,front)+1.82*grain.g+.71*wind.g+.19*wind.a;
            float rippleB=dot(p,crosswind)-2.47*grain.r+1.15*wind.r+.13*wind.a;
            vec2 phases=6.283185*vec2(rippleA,rippleB);
            vec2 crests=vec2(w,v2)*cos(phases);
            sandRib+=.47*dot(vec2(w,v2),sin(phases));
            if(footprint<.54){
                vec3 ripple=q*6.+.14*(wind.gra-.5);
                vec4 silk=textureGrad(atlasCloudCover,ripple,u*6.,v*6.);
                float close=1.-smoothstep(.06,.54,footprint);
                sandRib+=.59*close*(silk.a-.5);
                tilt+=.36*close*(silk.g-.5);
            }
            sandRib*=strength;
            vec3 bump=windAxis*(.46*tilt-.152*crests.x)-normalize(crosswind)*(.123*crests.y);
            windBump+=mat3(modelMatrix)*bump*(strength*land*arid*dune);
        }
        vec3 sand=mix(vec3(.45,.195,.067),vec3(.93,.665,.328),smoothstep(.11,.95,patchwork.g+.36*(grain.r-.5)));
        sand*=1.+.23*sandRib+.18*(fines.r-.5);
        soil=mix(soil,mix(gobi,sand,dune),.94*arid);
    }
    vec3 moss=mix(vec3(.136,.083,.051),vec3(.33,.32,.124),smoothstep(.2,.72,grain.g+.53*shade));
    if(habitat.w>.01){
        vec4 lichen=textureGrad(atlasCloudCover,p*9.,dx*9.,dy*9.);
        float mat=smoothstep(.28,.66,grain.g+.38*(lichen.r-.5)+.36*(patchwork.a-.5));
        vec3 heath=mix(vec3(.167,.052,.018),vec3(.43,.237,.048),grain.a);
        vec3 cushion=mix(vec3(.092,.143,.042),vec3(.374,.398,.193),lichen.a);
        moss=mix(heath,cushion,mat);
        moss*=.87+.4*(lichen.g-.38)+.27*(grain.a-.5);
        soil=mix(soil,moss*(1.+green*.32),.91*habitat.w);
    }
    // Use physical grade squared, matching the scatter rejection curve.
    float alignment=max(.01,dot(slope,radial));
    float grade2=max(0.,1.-alignment*alignment)/pow(alignment*atlasExaggeration,2.);
    float forest=habitat.r*(1.-smoothstep(.32,1.16,grade2));
    vec3 ground=direction*(atlasSkyParams.w*1000.);
    // A stand occupies a hillside, not each patch of short turf. Share
    // this longer wavelength between the forest edge and the open sward.
    float stand=mix(atlasForestDensity(ground/${standSpacing}.),.5,smoothstep(310.,920.,footprint));
    // Greens collect in sheltered hollows and beside the actual channel.
    // Preserve exposed gravel, dry biomes, high scree and the seasonal
    // snow/ice mask. Reuse mip-filtered soil samples for the transition.
    float grass=(1.-arid)*(1.-habitat.w)*(1.-smoothstep(.32,1.02,grade2))
                *(1.-smoothstep(2070.+910.*jungle,3670.+890.*jungle,altitude))*(1.-smoothstep(.38,.94,bank));
    atlasSward=clamp(grass*land*(1.-zones.b)*(1.-.68*forest),0.,1.);
    if(grass>.01){
        float hollow=clamp(shelter*1.8+bank*1.6,0.,1.);
        float damp=smoothstep(.19,.81,.38*patchwork.a+.38*grain.r+.24*grain.g
                        +.41*hollow+.16*season.a-.19*cliff-.19*litter+.13*green);
        float sward=smoothstep(.23,.76,grain.a+.27*(grain.r-.5));
        vec3 straw=mix(vec3(.42,.311,.103),vec3(.35,.389,.116),.5+.5*green-.5*litter);
        vec3 turf=mix(vec3(.141,.227,.058),vec3(.051,.164,.072),hollow);
        vec3 prairie=mix(straw,turf,damp);
        // Retain the local brightness range of the underlying biome.
        prairie*=clamp(.59+1.33*dot(base,vec3(.22,.71,.07)),.64,1.22)
                 *(.83+.28*sward+.15*(patchwork.g-.5));
        // Repeat only at the 4096 m tile origin period. Merge grass heads
        // into drifts on slopes, then into pasture rather than bare earth.
        vec3 strawland=mix(vec3(.52,.242,.046),vec3(.65,.483,.156),sward);
        vec3 pasture=mix(vec3(.186,.296,.051),vec3(.049,.164,.039),damp);
        pasture=mix(pasture,vec3(.338,.395,.093),smoothstep(.53,.72,grain.g)*.57);
        float frostline=smoothstep(1820.,3250.,altitude);
        pasture=mix(pasture,vec3(.276,.257,.12),frostline*.63);
        pasture=mix(pasture,strawland,.8*savanna*(1.-.68*hollow));
        pasture=mix(pasture,vec3(.045,.149,.042),.76*jungle);
        pasture=mix(pasture,vec3(.42,.233,.061),.68*litter);
        prairie=mix(prairie,pasture,.69);
        // Sunlit seed heads on the shoulders, deeper green in the folds.
        // Local variation comes chiefly from aspect and shelter. Avoid
        // multiplying the same grain into the albedo and lighting at range.
        float field=smoothstep(6.,52.,range);
        vec3 ray=normalize(atlasStarPosition);
        float aspect=dot(ray,slope-radial)/max(.5,atlasExaggeration);
        float upland=clamp(.56+1.27*aspect-.67*hollow+.34*(.5-stand)
                           +.21*cliff-.16*season.a+.15*litter,0.,1.);
        vec3 loam=mix(vec3(.052,.168,.046),vec3(.118,.299,.052),.52+.4*green);
        vec3 strawTip=mix(vec3(.303,.404,.082),vec3(.379,.431,.092),stand);
        vec3 downs=mix(loam,strawTip,smoothstep(.06,1.,upland));
        downs=mix(downs,vec3(.442,.305,.081),savanna*(.91-.51*hollow));
        downs=mix(downs,vec3(.354,.211,.068),litter*.87);
        downs=mix(downs,vec3(.051,.153,.034),.91*jungle);
        downs=mix(downs,vec3(.202,.220,.089),.69*frostline);
        float summer=field*(1.-.42*savanna)*(1.-.26*frostline);
        prairie=mix(prairie,downs,.89*summer);
        shade*=1.-.88*field;
        // Sheltered strips lie below the sunward edge of each tussock.
        // Anisotropic bundles merge at different distances across a slope.
        // Frequencies divide the 4096 m rebase period in every direction.
        float span=max(shortAxis,min(footprint*bias,1.9*shortAxis+.09*footprint));
        if(quality>.5 && field>.001 && span<15.){
            vec3 wind=vec3(.75,1.5,2.375);
            vec3 q=groundPoint*wind+.065*(patchwork.arg-.5);
            vec3 toward=ray*mat3(modelMatrix);
            vec3 offset=(toward-direction*dot(direction,toward))*wind*.005;
            vec4 head=textureGrad(atlasCloudCover,q,dx*wind,dy*wind);
            vec4 shadeSide=textureGrad(atlasCloudCover,q+offset,dx*wind,dy*wind);
            float crest=clamp(dot(head.ga-shadeSide.ga,vec2(.56,.86)),-.43,.45);
            float light=field*(1.-smoothstep(2.,15.,span));
            float top=smoothstep(.46,.75,.66*head.a+.34*head.g);
            prairie*=1.+light*(.64*crest+.14*(top-.51));
            prairie+=vec3(.047,.045,.008)*light*top*upland*(1.-litter)*(1.-jungle);
            // Carry the grass shell into woodland gaps at the woodland
            // edge. Never overrule water, tundra, snow or altitude masks.
            atlasSward=max(atlasSward,clamp(grass*land*(1.-zones.b)
                *(1.-.68*forest+.24*light*top*forest),0.,1.));
        }
        if(footprint<4. && quality>.5){
            vec4 tufts=textureGrad(atlasCloudCover,p*17.,dx*17.,dy*17.);
            float gust=sin(dot(p,vec3(12.,8.,-17.))*6.283185+grain.r*8.-atlasBreeze*1.6337);
            float heads=smoothstep(.49,.70,tufts.a+.24*(grain.g-.5));
            prairie*=1.+(.19*heads+.54*(tufts.r-.5)-.07)*(1.-.47*field)
                        +.072*gust*(1.-smoothstep(110.,370.,range));
            float bloom=smoothstep(.56,.71,tufts.g)*smoothstep(.42,.68,grain.a)*heads;
            prairie+=vec3(.26,.15,.049)*bloom*(1.-smoothstep(.16,1.1,footprint));
        }
        soil=mix(soil,prairie,grass*(.86+.11*hollow));
    }
    if(forest>.003){
        float gap=.64*stand+.18;
        if(footprint<210.){
            float clearing=atlasForestDensity(ground/${gladeSpacing}.);
            gap+=.68*(clearing-.5)*(1.-smoothstep(48.,210.,footprint));
        }
        // Match the physical treeline of the root scatter. Open glades
        // remain visible between the denser parts of a woodland.
        float aspect=dot(slope-radial,atlasReliefNorth)*direction.y/max(.5,atlasExaggeration);
        float timber=4010.-3860.*direction.y*direction.y+450.*(gap-.5)-250.*grade2+140.*aspect;
        float stress=smoothstep(timber-830.,timber+130.,altitude);
        float edge=smoothstep(.09,.45,gap+.093*(grain.g-.5)+.06*(grain.a-.5));
        float cover=edge*smoothstep(.04,.65,forest)*(1.-stress);
        // Fill the spaces between actual crowns with shaded litter. At
        // distance progressively resolve a sun-facing and a sheltered side
        // of the canopy. The two samples share the same mip footprint.
        float canopy=smoothstep(95.,335.,range);
        float detail=.19*(grain.a-.5);
        float span=max(shortAxis,footprint*bias);
        // The short footprint still resolves trees silhouetted against a
        // distant slope. Use it conservatively to avoid grazing-angle crawl.
        span=min(span,1.65*shortAxis+.17*footprint);
        if(span<39. && range>95. && quality>.5){
            vec3 sun=normalize(atlasStarPosition)*mat3(modelMatrix);
            vec3 along=sun-direction*dot(direction,sun);
            vec3 weights=smoothstep(vec3(.435),vec3(.83),abs(direction));
            weights/=dot(weights,vec3(1.));
            vec3 bend=.43*(grain.gra-.5)+1.36*(patchwork.arg-.5);
            // Broad clusters and a denser stratum of small crowns. Fade
            // each frequency independently before its diameter is subpixel.
            float broad=1.-smoothstep(2.,9.,span);
            float fine=1.-smoothstep(.8,4.6,span);
            // A 32 m clump replaces unresolved trees, then gives way to
            // the 92 / 482 m habitat fields. Its period divides the rebase.
            float groupFade=smoothstep(650.,2650.,range)*(1.-smoothstep(8.,39.,span));
            if(groupFade>.001)detail+=.61*groupFade*atlasCrownLight(groundPoint*16.+.42*bend,along,weights,127u);
            if(broad>.001)detail+=.83*broad*atlasCrownLight(groundPoint*64.+bend,along,weights,511u);
            if(fine>.001)detail+=.96*fine*atlasCrownLight(groundPoint*128.+1.4*bend,along,weights,1023u);
        }
        float maturity=smoothstep(.28,.78,gap);
        vec3 needles=mix(vec3(.094,.163,.046),vec3(.028,.086,.058),maturity);
        vec3 leaves=mix(vec3(.10,.215,.053),needles,habitat.b);
        leaves=mix(leaves,mix(vec3(.016,.084,.044),vec3(.107,.201,.036),grain.r),.86*jungle);
        leaves=mix(leaves,vec3(.164,.153,.049),.7*savanna);
        leaves=mix(leaves,vec3(.21,.105,.028),litter*(1.-habitat.b));
        float crown=clamp(.96+.50*(stand-.5)+.30*(grain.g-.5)+detail,.32,1.68);
        // Dense interiors see less sky than an isolated tree on a meadow.
        leaves*=mix(vec3(1.),vec3(.58,.70,.87),cover*canopy*(.55+.45*maturity));
        leaves*=max(.25,1.+.53*green)*mix(.48,crown,canopy);
        // Graduated understorey at the edges of wooded clearings.
        float verge=smoothstep(.05,.34,cover)*(1.-smoothstep(.34,.77,cover));
        vec3 meadow=mix(soil,vec3(.116,.244,.045),.31*verge*(1.-litter));
        soil=mix(meadow,leaves,cover);
        shade*=1.-.64*cover;
    }
    soil=mix(soil,vec3(.196,.171,.144)*(.52+patchwork.a),cliff*.58*(1.-smoothstep(.025,.6,forest)*.93)*(1.-grass*.79));
    if(quality>.5 && footprint<2.){
        vec4 grit=textureGrad(atlasCloudCover,p*43.,dx*43.,dy*43.);
        float detail=grit.a+grit.g-1.;
        if(footprint<.15) detail+=.63*(textureGrad(atlasCloudCover,p*251.,dx*251.,dy*251.).r-.5);
        shade+=.5*detail;
    }
    // Bare rock, tundra and sand retain the previous local detail range.
    float weight=mix(1.-smoothstep(13000.,24000.,range),1.,smoothstep(.015,.34,forest));
    base=mix(base,soil*max(.38,1.+shade),land*weight);
}
`;
