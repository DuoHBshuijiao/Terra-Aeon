// A page follows each hydrology band at the same texel centres. Carry the
// physical distance through region blending, then perform AA in screen space.
export const littoralGLSL = `
uniform vec4 shoreLimits, oldShoreLimits;
struct Strand {
    vec4 field; // signed metres, rock, mud, mangrove
    vec2 cover; // available fraction, marine fraction
};
// Horizontal seaward direction (east, north), accumulated with the same
// weights as the shoreline survey. Unlike a triangle normal this survives
// changes in the tessellation of a nearly vertical, one-cell-high face.
vec2 atlasCliffOut=vec2(0.);
float atlasRimGrass=0.;
void addStrand(inout Strand s, sampler2D grid, vec2 p, vec2 size, float row, vec2 texel, float limit, float w) {
    if (limit <= 0. || w <= 0.) return;
    vec4 data = waterBand(grid,p,size,row + .5/texel.y,texel);
    float dist = (data.r*2.-1.)*limit;
    // The zero contour survives at all scales. Do not project a bright
    // ribbon over distant sub-pixel beaches or saturated edge texels.
    float kind = data.g*255.;
    float marine = step(127.5,kind);
    float rock=clamp((kind-128.*marine)/127.,0.,1.);
    s.field += w*vec4(dist,rock,data.ba);
    s.cover += w*vec2(1.,marine);
    if(marine*rock>.25 && abs(dist)<22. && w>.001){
        vec2 c=p*size, hi=size-.5;
        vec2 row0=vec2(0.,row+.5/texel.y);
        // Stay in this atlas page, even for clamped apron samples.
        vec2 x=vec2(3.5,0.), y=x.yx;
        float west=textureLod(grid,(clamp(c-x,vec2(.5),hi)+row0)*texel,0.).r;
        float east=textureLod(grid,(clamp(c+x,vec2(.5),hi)+row0)*texel,0.).r;
        float north=textureLod(grid,(clamp(c-y,vec2(.5),hi)+row0)*texel,0.).r;
        float south=textureLod(grid,(clamp(c+y,vec2(.5),hi)+row0)*texel,0.).r;
        vec2 dir=vec2(west-east,south-north);
        atlasCliffOut+=dir/max(.004,length(dir))*(w*smoothstep(.25,.8,rock)*(1.-smoothstep(12.,22.,abs(dist))));
    }
}

// A fixed bed and a separate moving light pattern. Projected ripples do
// not advect the pebbles, including across the tile-local 4096 m wrap.
vec3 atlasShingle(vec3 p, vec3 dx, vec3 dy, float span, float wet) {
    vec4 gravel=textureGrad(atlasCloudCover,p*54.,dx*54.,dy*54.);
    vec4 salt=textureGrad(atlasCloudCover,p*198.,dx*198.,dy*198.);
    float cobble=smoothstep(.30,.61,gravel.a+.25*(salt.g-.5));
    vec3 colour=mix(vec3(.138,.106,.075),vec3(.57,.455,.317),gravel.r);
    colour=mix(colour,vec3(.145,.138,.109),smoothstep(.46,.69,gravel.g)*.84);
    colour*=.58+.87*cobble+.54*(salt.a-.5);
    vec3 drift=vec3(.03125,.015625,-.0234375)*atlasBreeze;
    vec3 a=textureGrad(atlasCloudCover,p*17.+drift,dx*17.,dy*17.).rga;
    vec3 b=textureGrad(atlasCloudCover,p*24.-drift.yzx,dx*24.,dy*24.).gar;
    float caustic=1.-smoothstep(.01,.065+.26*span,abs(a.g-b.r+.12*(a.r-b.b)));
    return colour*(1.+wet*(1.-smoothstep(.08,.55,span))*(.84*caustic+.26*(a.b-.5)));
}
void paintStream(inout vec3 rgb, vec3 p, vec3 dx, vec3 dy, float bank, float channel,
                 float margin, float range, vec4 season){
    float pixel=512.*max(length(dx),length(dy));
    if(pixel>.98)return;
    vec4 shoal=textureGrad(atlasCloudCover,p*5.,dx*5.,dy*5.);
    vec4 ripples=textureGrad(atlasCloudCover,p*26.,dx*26.,dy*26.);
    float stage=.5+.5*season.a;
    float see=clamp(margin*.85+shoal.a*.44-.27*stage,.0,1.);
    vec3 bed=atlasShingle(p,dx,dy,pixel,see);
    float wet=smoothstep(.63,.96,bank+.31*(shoal.g-.5));
    // Wet gravel gives way to irregular pockets of moss and sandy silt.
    // Expose the channel edge through the pebbles, not through a uniform rim.
    float barWidth=bank+.68*(shoal.r-.5)+.37*(ripples.g-.5);
    vec3 moss=mix(vec3(.047,.093,.015),vec3(.246,.249,.066),shoal.a);
    vec3 bar=mix(moss,bed*(1.-.38*wet),smoothstep(.39,.86,barWidth));
    vec3 stream=mix(vec3(.015,.105,.115),bed*vec3(.59,.85,.84)+vec3(.019,.087,.071),see);
    vec4 eddy=textureGrad(atlasCloudCover,p*13.+vec3(.0078125,0.,-.0234375)*atlasBreeze,dx*13.,dy*13.);
    float froth=smoothstep(.52,.69,eddy.a)*smoothstep(.47,.68,shoal.g)*see;
    float broken=smoothstep(.41,.68,ripples.g)*smoothstep(.39,.67,shoal.a);
    froth+=broken*see*smoothstep(.51,.72,eddy.g)*.62;
    stream=mix(stream,vec3(.71,.843,.803),min(.9,froth*.88));
    float cover=mix(.89*smoothstep(.2,.73,barWidth),.94,channel);
    cover*=(1.-smoothstep(.24,.98,pixel))*(1.-smoothstep(180.,450.,range));
    rgb=mix(rgb,mix(bar,stream,channel),cover*(1.-max(season.r,season.g)));
}

// Each bed has a different thickness and a projecting upper edge. Keep
// both lobes inside their interval, even under the widest AA footprint.
// A signed profile lets the colour and normal follow the same contact.
float atlasChalkContact(float layer, float span) {
    float k=floor(layer);
    float shift=fract(k*(.1063*k+.618034)+.37);
    float x=fract(layer)-(.27+.42*shift);
    float bevel=.013+.34*min(span,.28);
    float cut=1.-smoothstep(.008,.039+bevel,abs(x));
    float lip=1.-smoothstep(.011,.062+bevel,abs(x-.078));
    float hardness=.45+.55*fract(k*.414214+.71);
    return (.63*lip-cut)*hardness*(1.-smoothstep(.052,.28,span));
}

void paintStrand(inout vec3 rgb, inout float water, inout vec3 normal, vec3 radial, vec3 point,
                 vec3 sx, vec3 sy, vec4 beach, float shoreWeight, float marine, float channel,
                 float snow, float ice, float quality, float height, float mouth) {
    if (shoreWeight <= .001 || abs(beach.x)>102.) return;
    // Restore physical metres for the rock, including its gradients.
    // Height is unexaggerated, whereas the tile coordinates are stretched.
    vec3 axis=radial*mat3(modelMatrix);
    float stretch=max(.01,atlasExaggeration);
    vec2 dh=vec2(dot(axis,sx),dot(axis,sy))/stretch;
    point-=axis*(height*(stretch-1.)/512.);
    sx-=axis*(dh.x*(stretch-1.));
    sy-=axis*(dh.y*(stretch-1.));
    float footprint = 512.*max(length(sx),length(sy));
    if (footprint>110.) return;
    float rock=beach.y, mud=beach.z, grove=beach.w;
    float weight=(1.-smoothstep(89.,102.,abs(beach.x)))*shoreWeight*(1.-smoothstep(35.,110.,footprint));
    // Frequencies divide the 4096 m rebase period. Explicit gradients keep
    // the pattern stationary through oblique views and neighbouring tiles.
    vec3 patchNoise=textureGrad(atlasCloudCover,point*1.5,sx*1.5,sy*1.5).rag-.5;
    vec3 smallNoise=textureGrad(atlasCloudCover,point*7.,sx*7.,sy*7.).rag-.5;
    vec3 fineNoise=vec3(0.);
    if(quality>.5 && footprint<2.)
        fineNoise=(textureGrad(atlasCloudCover,point*31.,sx*31.,sy*31.).rag-.5)*(1.-smoothstep(.5,2.,footprint));
    float grit=smallNoise.x+.6*fineNoise.z+.26*smallNoise.g;
    float d=beach.x;
    float width=mix(23.,63.,mud)*(1.-.81*rock)*clamp(1.+patchNoise.x*.85+grit*.29,.55,1.35);
    float wetness=1.-smoothstep(1.,mix(10.,44.,mud),d+grit*2.);
    float dry=smoothstep(.32*width,width,d+patchNoise.y*5.+grit*2.);
    vec3 sand=mix(vec3(.62,.47,.28),vec3(.30,.207,.104),wetness);
    sand*=1.+patchNoise.z*.26+grit*.23+fineNoise.r*.15;
    // Interleaved drainage runnels and wet silt at estuaries.
    float seam=abs(smallNoise.r+.48*patchNoise.b+.21*fineNoise.g);
    float stripe=sin(.91*d+10.*smallNoise.r+3.*fineNoise.r);
    float rib=sin(4.2*d+12.*grit+6.*smallNoise.z)*(1.-smoothstep(.12,.88,footprint));
    sand*=1.+wetness*(.055*stripe+.041*rib);
    float pool=(1.-smoothstep(.014,.064,seam))*wetness*mud*(1.-rock);
    vec3 silt=mix(vec3(.235,.174,.103),vec3(.105,.083,.054),wetness);
    silt*=1.+grit*.65+patchNoise.b*.54+stripe*.084+rib*.08;
    vec3 bank=mix(sand,silt,mud);
    bank=mix(bank,vec3(.048,.092,.031)*(1.+grit*.7),grove*smoothstep(2.,18.,d));
    vec3 shale=mix(vec3(.058,.055,.053),vec3(.265,.245,.204),smoothstep(-.16,.16,grit+patchNoise.y));
    bank=mix(bank,shale*(1.-wetness*.33),rock);
    bank=mix(bank,vec3(.053,.105,.101),pool*.82);
    float phase=atlasBreeze*1.317689+atlasLocalFlow.w*6.2831853*53.;
    float wind=marine*(1.-.98*mud);
    float runup=sin(phase+patchNoise.z*4.)+.39*sin(phase*1.5+smallNoise.x*4.);
    float swash=d+(.4*smallNoise.b+.18*fineNoise.g)*marine-runup*wind*(1.45-1.21*rock);
    float film=(1.-smoothstep(.12,3.6,swash))*smoothstep(-.8,.3,swash);
    bank*=1.-film*.29*wind;
    float shoreWater=1.-smoothstep(-max(.14,.55*footprint),max(.14,.55*footprint),swash);
    // Keep the bed continuous under the end cap of a sub-cell river.
    // Its upstream edge retains the detailed river material.
    float estuary=channel*(1.-smoothstep(0.,76.,d));
    // A high plateau behind a cliff can be grassland. Only expose
    // the rock face itself and a narrow, irregular lip above it.
    vec3 facet=cross(sx,sy);
    float incline=1.-abs(dot(facet,axis))/max(1.e-15,length(facet));
    float wall=smoothstep(.26,.82,incline);
    float lip=1.-smoothstep(1.+wall*6.,8.+wall*5.,d+grit*3.);
    float high=marine*smoothstep(.25,.8,rock)*smoothstep(.12,1.1,height)*lip;
    // In the estuary both surveys overlap. Resolve the liquid union
    // before painting the bed, even at partial ocean texels.
    float connected=max(mouth,smoothstep(.93,.997,water));
    float backwash=wind*(1.-rock)*smoothstep(-2.1,-.25,d)*(1.-smoothstep(.0,.9,channel));
    shoreWater=max(connected*(1.-backwash),clamp(shoreWater+channel,0.,1.))*(1.-high);
    float shallows=1.-smoothstep(1.,mix(78.,28.,rock),-d+patchNoise.x*10.);
    vec3 bed=mix(vec3(.043,.205,.182),vec3(.045,.31,.30),marine);
    bed=mix(bed,vec3(.118,.155,.092),mud);
    bed*=1.+grit*.24+patchNoise.b*.22;
    if(footprint<.96 && d> -24. && d<3.){
        vec3 shell=atlasShingle(point,sx,sy,footprint,1.)*vec3(.62,.95,1.03)+vec3(.02,.095,.085);
        float clarity=(1.-mud)*smoothstep(-24.,-2.,d+patchNoise.x*5.)*(1.-smoothstep(.3,.96,footprint));
        bed=mix(bed,shell,.84*clarity);
    }
    vec3 blue=mix(vec3(.016,.098,.166),bed,shallows);
    // Discontinuous windward wash. Filter the thin crest in distant views.
    float surge=-runup;
    float crest=d+1.55+smallNoise.g*1.5+patchNoise.g*2.+fineNoise.g*.72+surge*.65;
    float aa=max(.34,footprint*.63);
    float foam=(1.-smoothstep(.15,.64+aa,abs(crest)))*min(1.,1.3/aa);
    float lace=smallNoise.z+.82*fineNoise.g+.49*patchNoise.r;
    foam+=.31*(1.-smoothstep(.3,1.7+aa,abs(crest+3.7+grit*4.)))*smoothstep(-.04,.29,smallNoise.g);
    float front=fract((-d+patchNoise.r*5.+smallNoise.y*2.)/12.+phase/6.2831853);
    float breaking=1.-smoothstep(.025,.116+aa*.027,abs(front-.41));
    float trail=(1.-smoothstep(.05,.44,abs(front-.65)))*smoothstep(.02,.24,lace);
    float surgeZone=smoothstep(-47.,-8.,d)*(1.-smoothstep(-4.,.05,d));
    foam+=surgeZone*(.81*breaking+.71*trail)*smoothstep(-.24,.19,patchNoise.g+grit*.6)*min(1.,1.9/aa);
    foam+=.66*(1.-smoothstep(.1,1.3+aa,abs(swash)))*min(1.,1.7/aa);
    foam=clamp(foam*wind*smoothstep(-.18,.19,lace+.042+surge*.084),0.,1.);
    // A survey can mark a wide, already-submerged outlet as a river.
    // The estuary transitions to open sea without a transverse surf line.
    float discharge=smoothstep(.03,.59,mouth);
    // Suppress an isolated crest over the submerged continuation
    // of the channel. Attenuate the clear-water tint on both sides.
    blue=mix(blue,vec3(.021,.16,.25),discharge*(1.-mud));
    blue=mix(blue,vec3(.77,.87,.84),foam*.81*(1.-max(channel,discharge)));
    if(high>.001){
        // Bias fault planes down the wall, but cut them into short runs
        // with a separate, unstretched volume of weathered stone.
        vec3 column=point-axis*(height*.76/512.);
        vec3 cx=sx-axis*(.76*dh.x),cy=sy-axis*(.76*dh.y);
        vec4 facies=textureGrad(atlasCloudCover,column*.125,cx*.125,cy*.125);
        float chalk=smoothstep(.12,.49,facies.g+.18*(facies.a-.5));
        vec3 flute=textureGrad(atlasCloudCover,column*4.+patchNoise*.083,cx*4.,cy*4.).rag-.5;
        vec3 flake=textureGrad(atlasCloudCover,point*2.625+.058*flute,sx*2.625,sy*2.625).rag-.5;
        vec3 spall=textureGrad(atlasCloudCover,point*16.+flute*.027,sx*16.,sy*16.).rga-.5;
        float split=flute.g+.36*flute.r+.39*flake.b+.22*smallNoise.r+.096*spall.g;
        float crack=1.-smoothstep(.001,.014+.038*footprint,abs(split));
        float broken=smoothstep(-.14,.14,flake.g+.46*patchNoise.b+.31*spall.r);
        float resolved=1.-smoothstep(.32,1.2,footprint);
        float joint=crack*resolved*broken;
        float block=(smoothstep(-.042,.042,split)-.5)*(1.-smoothstep(1.,4.,footprint));
        // Break away the softer side of a fracture. Turn the two faces
        // in opposite directions so the lip follows the actual sunlight.
        float recess=1.-smoothstep(.015,.125,abs(split+.03));
        recess*=resolved*smoothstep(-.14,.15,flute.b+.63*flake.g+.22*spall.r);
        float bevel=recess*(1.-2.*smoothstep(-.061,.014,split));
        // Downthrow displaces adjacent blocks of chalk. Lens-shaped
        // secondary beds peter out on one side of the displaced contact.
        float dip=height+13.*facies.g+6.4*flute.r+4.2*patchNoise.x+1.56*block+.64*smallNoise.z;
        float layer=dip+.72*flake.b+.26*spall.g+.19*spall.b;
        float span=512.*length(dh)+.51*footprint;
        float beds=smoothstep(-.24,.19,patchNoise.y+.61*flake.r-.23*flute.g);
        float lens=smoothstep(-.09,.22,flake.g-.63*flute.b+.26*spall.r);
        float ledge=atlasChalkContact(layer*.125,span*.125)*beds
                   +.72*atlasChalkContact((layer+.91*flake.r)*.375,span*.375)*lens;
        float chips=0.,porosity=0.;
        if(quality>.5 && footprint<.54){
            vec3 vein=textureGrad(atlasCloudCover,point*101.+spall*.035,sx*101.,sy*101.).rag-.5;
            float flint=abs(vein.r+.26*vein.g+.14*spall.r);
            chips=(.47*vein.g+.55*vein.b-.17*(1.-smoothstep(.018,.064,flint)))
                  *(1.-smoothstep(.086,.54,footprint));
            if(footprint<.095){
                vec3 grain=textureGrad(atlasCloudCover,point*617.,sx*617.,sy*617.).rga-.5;
                porosity=(grain.b+.65*grain.g)*(1.-smoothstep(.017,.095,footprint));
            }
        }
        vec3 shaleFace=mix(vec3(.18,.175,.166),vec3(.52,.432,.32),clamp(.55+grit+patchNoise.y*.65,0.,1.));
        vec3 ivory=mix(vec3(.43,.412,.367),vec3(.87,.85,.776),smoothstep(-.22,.19,patchNoise.x+flute.r*.34));
        vec3 strata=mix(shaleFace,ivory,clamp(.62*wall+.78*chalk,0.,1.));
        float crust=smoothstep(-.1,.11,flake.b+.66*smallNoise.r+.25*spall.b)-.5;
        strata*=clamp(.96+.64*ledge-.32*joint-.31*recess+.17*block+.24*spall.r+.18*crust,.27,1.37);
        strata*=max(.4,1.+.155*fineNoise.g+.097*fineNoise.b+.46*chips+.32*porosity);
        float wetFoot=1.-smoothstep(.15,3.6+patchNoise.x*3.,height-.85*spall.r);
        strata*=mix(vec3(1.),vec3(.26,.33,.31),wetFoot);
        // Climate controls the strength of fixed seepage paths. The
        // salt-sprayed foot, dry headlands and icy cliffs stay bare.
        float damp=.18+.65*biomes.r;
        if(atlasClimateReady>.5){
            vec2 grid=vec2(atlasReliefUv.x,1.-atlasReliefUv.y);
            vec2 air=mix(textureLod(atlasAir,vec3(grid,atlasSeason.x),0.).rg,
                         textureLod(atlasAir,vec3(grid,atlasSeason.y),0.).rg,atlasSeason.z);
            damp=smoothstep(.25,.78,.71*air.r+.38*air.g+.17*biomes.r);
        }
        damp*=(1.-biomes.g)*(1.-max(ice,snow));
        float rill=smoothstep(.05,.28,flute.b+.74*flute.g+.26*spall.b);
        float seep=damp*rill*smoothstep(.34,.76,facies.a+.61*flake.r-.18*ledge);
        strata*=1.-.34*seep;

        // Elevation of the surrounding landward shelf comes from the same
        // height field as the cliff, so a triangle boundary is never a lip.
        float below=max(0.,atlasCrest-height);
        if(atlasCrest<.1)below=35.;
        float exposed=smoothstep(2.4,8.,height)*(1.-biomes.g)*(1.-biomes.w)*(1.-max(ice,snow));
        vec3 comb=textureGrad(atlasCloudCover,column*39.+.04*flute,cx*39.,cy*39.).arg-.5;
        float fray=clamp(.49+.68*flute.r+.74*comb.r+.65*comb.b+.38*smallNoise.b+.31*spall.b,0.,1.);
        float reach=(.46+3.15*fray*fray)*(.65+.5*damp);
        float rim=1.-smoothstep(reach-.28-footprint,reach+.28+footprint,below);
        rim*=smoothstep(.12,.74,wall);
        float shelves=max(atlasSward,smoothstep(.64,.92,dot(normal,radial)+.10*flute.g+.12*spall.b));
        shelves*=1.-wall;
        float turf=max(shelves,rim)*exposed;
        float moss=max(seep*.69,1.-smoothstep(reach,reach+2.85,below))*(1.-wetFoot)*damp*exposed;
        float sod=(1.-smoothstep(reach+.09,reach+.74+fray,below))*exposed;
        strata=mix(strata,vec3(.18,.113,.051)*(.91+.63*chips),sod*.73);
        strata=mix(strata,vec3(.10,.145,.035)*(.92+.66*spall.b+.50*chips),.78*moss);
        vec3 grass=mix(vec3(.062,.118,.018),vec3(.254,.354,.05),smoothstep(-.28,.32,comb.g+flute.g+.46*spall.r));
        strata=mix(strata,grass*(.97+.68*comb.r+.29*chips),turf);
        // Interpolated terrain normals can face up halfway down a steep
        // triangle. Limit pasture shells there and hang grass only at the
        // surveyed crest, never on the full shelf or a bright rock face.
        atlasRimGrass=rim*exposed*high*weight*(1.-shoreWater);
        atlasSward=mix(atlasSward,turf,high*weight*(1.-shoreWater));
        bank=mix(bank,strata,high);
        // Suppress the straight seams produced by near-vertical foldovers.
        // Keep a portion of the local face orientation and reconstruct the
        // smaller shelves and shear planes in this continuous coastal frame.
        vec3 east=cross(atlasReliefNorth,radial);
        east/=max(.0001,length(east));
        vec3 offshore=east*atlasCliffOut.x+cross(radial,east)*atlasCliffOut.y;
        float valid=smoothstep(.02,.54,length(offshore));
        vec3 seaNormal=normalize(offshore+radial*.16);
        vec3 relief=mix(normal,seaNormal,.84*wall*valid);
        vec3 strike=cross(radial,relief);
        strike/=max(.23,length(strike));
        vec3 face=normalize(relief+strike*(.39*block+.88*bevel+.53*flute.r+.37*spall.g+.32*chips+.46*flake.b)
                        +radial*(.12+.28*spall.b+.19*fineNoise.r-.58*ledge+.44*chips+.23*porosity+.52*turf+.34*crust));
        normal=normalize(mix(normal,face,weight*high*(1.-max(snow,ice))));
    }
    float landWeight=max(1.-dry,high)*(1.-snow);
    float seaWeight=(1.-smoothstep(44.,100.,-d))*(1.-channel+estuary);
    vec3 shoreColor=mix(mix(rgb,bank,landWeight),mix(rgb,blue,seaWeight),shoreWater);
    rgb=mix(rgb,shoreColor,weight*(1.-ice));
    water=mix(water,max(shoreWater,landWeight*pool*.62),weight*(1.-max(snow,ice)));
    vec3 tilt=mat3(modelMatrix)*(smallNoise*.15+fineNoise*.27);
    normal=normalize(normal+(tilt-radial*dot(tilt,radial))*weight*landWeight*(.35+rock)*(1.-shoreWater));
}
`;
