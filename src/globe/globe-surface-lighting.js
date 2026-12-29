import { skylightGLSL } from './globe-sky.js';

// Linear-light surface response. The ocean's unresolved waves are represented
// by a rough microfacet distribution, rather than visible globe-sized ripples.
export const naturalSurfaceLightingGLSL=`
${skylightGLSL}
const float ATLAS_SURFACE_PI=3.141592653589793;
float atlasSurfaceFresnel(float cosine,float f0){
  return f0+(1.0-f0)*pow(1.0-clamp(cosine,0.0,1.0),5.0);
}
float atlasSurfaceGGX(float noL,float noV,float noH,float roughness){
  float alpha=roughness*roughness,alpha2=alpha*alpha;
  float denominator=noH*noH*(alpha2-1.0)+1.0;
  float distribution=alpha2/(ATLAS_SURFACE_PI*denominator*denominator);
  float lightMask=noV*sqrt(alpha2+(1.0-alpha2)*noL*noL);
  float viewMask=noL*sqrt(alpha2+(1.0-alpha2)*noV*noV);
  return distribution*.5/max(lightMask+viewMask,0.00001);
}
// One terrain unit is 512 m. All spatial transforms repeat over the 8-unit
// tile-origin wrap. Whole texture periods also close the local weather clock,
// including backward seeks. Gradients come from the continuous tile frame.
vec3 atlasWaveSlope(vec3 p,vec3 dx,vec3 dy,float channel){
  float phase=atlasLocalFlow.w;
  #ifdef ATLAS_SHORE_WIND
    phase+=atlasBreeze/512.;
  #endif
  vec3 swell=textureGrad(atlasCloudCover,p*3.+phase*vec3(-8.,3.,5.),dx*3.,dy*3.).rga-.5;
  // Cross chop is shorter, with elongated fronts oblique to the broad swell.
  const mat3 chopFrame=mat3(13.,1.,-7., 3.,9.,4., -4.,3.,9.);
  vec3 chop=textureGrad(atlasCloudCover,chopFrame*p+phase*vec3(-21.,5.,-9.),
                        chopFrame*dx,chopFrame*dy).gar-.5;
  float footprint=512.*sqrt(max(dot(dx,dx),dot(dy,dy)));
  vec3 tilt=mix(.245,.125,channel)*swell+.255*chop;
  // Blend to the unresolved microfacet lobe before a crest gets too small
  // to sample. The extra tap is limited to close views of open water.
  if(footprint<.44 && channel<1.){
    vec3 capillary=textureGrad(atlasCloudCover,83.*p+phase*vec3(17.,-38.,13.),
                               83.*dx,83.*dy).arg-.5;
    tilt+=.135*capillary*(1.-channel)*(1.-smoothstep(.065,.44,footprint));
  }
  return tilt;
}
// Project to the volume's optical centre in flight, to the weather shell in orbit.
vec2 atlasCloudRayUv(vec3 radial,vec3 ray,vec2 uv,float terrainHeight){
  vec3 east=cross(atlasReliefNorth,radial);float cosLat=length(east);east/=max(cosLat,.00001);
  vec3 north=cross(radial,east);
  float altitude=max(0.0,dot(radial,ray));
  float height=mix(.003,atlasCloudDeck.z/atlasCloudDeck.w,atlasVolumeWeight);
  float offset=max(0.,(height-terrainHeight)*(2.+height+terrainHeight));
  float along=(1.+terrainHeight)*altitude;
  float travel=offset/max(.000001,sqrt(along*along+offset)+along);
  return uv+vec2(dot(ray,east)/(2.0*max(.15,cosLat)),dot(ray,north))*(travel/ATLAS_SURFACE_PI);
}
vec3 atlasSurfaceSky(vec3 radial,vec3 reflected,vec3 sun,vec2 uv,bool fine){
  float altitude=clamp(dot(radial,reflected),0.,1.);
  float height=dot(radial,sun);
  float daylight=smoothstep(-.08,.3,height);
  // Near the horizon the reflected cloud projection stretches hundreds
  // of kilometres per radian. Let the low, hazy sky hide that singularity.
  float haze=atlasCloudDetail*(1.-smoothstep(.02,.36,altitude));
  float dusk=(1.-smoothstep(.01,.27,height))*max(0.,dot(reflected,sun));
  vec3 horizon=mix(vec3(.12,.20,.30),vec3(.255,.391,.56),haze);
  horizon=mix(horizon,vec3(.60,.24,.109),dusk*haze);
  vec3 sky=mix(horizon,vec3(.014,.040,.085),sqrt(altitude));
  if(fine && atlasCloudOpacity>0.){
    float cloud=atlasCloudDensity(atlasCloudRayUv(radial,reflected,uv,0.));
    sky=mix(sky,vec3(.36,.37,.38),smoothstep(.12,.7,cloud)*.75*(1.-.88*haze));
  }
  return sky*daylight;
}
float atlasDirectCloud(vec3 radial,vec3 sun,vec2 uv,float terrainHeight){
  float shell=1.;
  if(atlasVolumeWeight<1.)
    shell=atlasCloudTransmission(atlasCloudRayUv(radial,sun,uv,terrainHeight));
  if(atlasVolumeWeight<=0.)return shell;
  // Recover the rotating-frame sun from the world normal and north axis.
  // This also works for retrograde worlds, and avoids a per-tile matrix.
  float longitude=(uv.x-.5)*2.*ATLAS_SURFACE_PI, latitude=(uv.y-.5)*ATLAS_SURFACE_PI;
  vec3 east=cross(atlasReliefNorth,radial);
  east/=max(length(east),.000001);
  vec3 meridian=vec3(cos(longitude),0.,-sin(longitude));
  vec3 up=meridian*cos(latitude)+vec3(0.,sin(latitude),0.);
  vec3 localEast=vec3(meridian.z,0.,-meridian.x);
  vec3 bodySun=dot(radial,sun)*up+dot(east,sun)*localEast+dot(cross(radial,east),sun)*cross(up,localEast);
  return mix(shell,atlasCanopyLight(up*(1.+terrainHeight),bodySun),atlasVolumeWeight);
}
vec3 atlasSurfaceLight(vec3 albedo,vec3 radial,vec3 view,vec3 sun,
    float starDistance,vec2 uv,float liquid,vec3 groundNormal,vec2 shadow, bool fine, float terrainHeight,vec3 waterNormal){
  vec3 normal=normalize(mix(groundNormal,waterNormal,liquid));
  float noL=max(0.0,dot(normal,sun)),noV=max(.0001,dot(normal,view));
  float macroDay=dot(radial,sun);
  if(macroDay<-.12)return albedo*vec3(.001,.00135,.002);
  float diffuse=atlasSolarDiffuse(dot(normal,sun))*smoothstep(-atlasSolarDiskRadius,.014,macroDay);
  float visible=1.-shadow.x;
  if(diffuse>0. && visible>.001){
    visible*=atlasRingTransmission(radial,sun,starDistance);
    if(atlasCloudOpacity>0.)visible*=atlasDirectCloud(radial,sun,uv,terrainHeight);
  }
  vec3 halfVector=sun+view;
  vec3 halfDirection=halfVector*inversesqrt(max(dot(halfVector,halfVector),.00000001));
  float noH=max(0.0,dot(normal,halfDirection)),voH=max(0.0,dot(view,halfDirection));
  float wind=.5;
  if(liquid>.001 && fine){
  float latitude=(uv.y-.5)*ATLAS_SURFACE_PI,longitude=uv.x*2.0*ATLAS_SURFACE_PI;
  vec3 local=vec3(cos(latitude)*cos(longitude),sin(latitude),cos(latitude)*sin(longitude));
  // Spatial wind variation controls statistical roughness, not painted waves.
  wind=.5+.25*sin(local.x*11.0+local.z*7.0)+.25*sin(local.y*17.0-local.x*9.0);
  }
  // Forest litter, exposed stone and snow have very different grazing
  // highlights. Keep the global map and water BRDF unchanged.
  float local=atlasCloudDetail*(1.-liquid);
  float ice=smoothstep(.40,.77,min(albedo.b,albedo.r));
  float stone=smoothstep(.17,.48,1.-dot(normal,radial));
  float roughness=mix(.86-local*(.11*ice+.13*stone),mix(.28,.36,wind),liquid);
  float fresnel=atlasSurfaceFresnel(voH,mix(.035,.0204,liquid));
  float specular=atlasSurfaceGGX(noL,noV,noH,roughness)*fresnel*noL;
  specular*=smoothstep(-.005,.02,macroDay)*visible*ATLAS_SURFACE_PI;
  // The low Sun reaches the surface through a longer atmospheric path.
  // Warm the existing direct light rather than painting a fixed orange band.
  vec3 sunColor=mix(vec3(1.0,.43,.20),vec3(1.0,.975,.94),smoothstep(0.0,.28,macroDay));
  // Tilted surfaces see less open sky. A small diffuse bounce survives
  // horizon occlusion and preserves detail on shaded cliffs and valley floors.
  float openness=.5+.5*clamp(dot(radial,normal),0.,1.);
  vec3 skyFill=atlasSkylight(macroDay);
  float terrainVisibility=1.-(1.-liquid)*shadow.y;
  if(fine && liquid<.999)terrainVisibility*=1.-(1.-liquid)*atlasReliefOcclusion();
  // A cool bounce on shaded faces offsets the warmer beam. Preserve the
  // broad tone scale of the orbital map and the open-water response.
  sunColor*=mix(vec3(1.),vec3(1.15,1.10,1.025),local);
  diffuse*=.94;
  vec3 ambient=skyFill*mix(vec3(.25,.20,.15),vec3(1.),openness*terrainVisibility);
  float shade=1.-smoothstep(.0,.64,diffuse*visible);
  float sunlit=smoothstep(-.09,.25,macroDay);
  // Reduce skylight in enclosed terrain, retaining weak ground bounce
  // on the lower hemisphere. Keep cast shadows cooler than sunlit rock.
  float cavity=local*clamp(shadow.y,0.,1.);
  ambient*=vec3(1.)-cavity*vec3(.47,.39,.28);
  ambient+=vec3(.001,.009,.028)*local*shade*terrainVisibility*sunlit;
  ambient+=vec3(.070,.062,.043)*local*(1.-openness)*sunlit*(1.-cavity);
  // Approximate a stronger sky bounce on bright tilted snow. Reduce it
  // in deep gullies and soften the terminator on rough, sloping faces.
  float side=clamp(2.*(1.-openness),0.,1.);
  float indirect=shade*local*sunlit*(1.-cavity);
  ambient+=indirect*side*mix(vec3(.032,.055,.085),vec3(.136,.159,.201),ice);
  ambient+=indirect*vec3(.005,.011,.024);
  // A ridge facing away from the sun is lit mostly by the sky. Separate
  // this blue fill from warm interreflection off an illuminated slope.
  float blocked=clamp(shadow.x+.66*cavity,0.,1.);
  float steep=smoothstep(.02,.38,side);
  float lee=local*sunlit*shade*steep;
  ambient*=1.-lee*vec3(.48,.32,.12);
  ambient+=lee*(1.-blocked)*sunColor*(.017+.062*ice)*max(0.,macroDay);
  ambient+=vec3(.002,.009,.022)*local*shade*sunlit*(1.-cavity);
  float grazing=1.-noV;
  float rim=grazing*grazing*(1.-noL)*local;
  ambient+=skyFill*rim*(.12+.18*ice)*terrainVisibility;
  diffuse*=1.+.10*local*(1.-ice)*smoothstep(.18,.8,noL);
  specular*=1.-.42*local*(1.-stone)*(1.-ice);
  vec3 result=albedo*((1.0-fresnel)*diffuse*visible*sunColor+ambient);
  if(liquid>.001){
    // Keep direct sparkles on the resolved facets. For sky reflection,
    // average the normal over a wider lobe at grazing angles; individual
    // ripples must not flicker between a cloud and the horizon.
    float grazingWater=atlasCloudDetail*liquid*(1.-smoothstep(.03,.46,noV));
    vec3 mirror=normalize(mix(normal,radial,.67*grazingWater));
    float reflectedFresnel=atlasSurfaceFresnel(dot(mirror,view),.0204);
    vec3 reflection=atlasSurfaceSky(radial,reflect(-view,mirror),sun,uv,fine);
    result*=1.-liquid*atlasCloudDetail*max(0.,reflectedFresnel-fresnel);
    result+=liquid*reflectedFresnel*reflection;
  }
  result+=sunColor*specular;
  // Smooth highlight shoulder preserves the hue of sunlit ice when
  // linear radiance exceeds the display range.
  float peak=max(result.r,max(result.g,result.b));
  if(peak>.71)result*=mix(1.,(.71+.29*(1.-exp(-3.45*(peak-.71))))/peak,atlasCloudDetail);
  return result;
}
vec3 atlasSurfaceLight(vec3 albedo,vec3 radial,vec3 view,vec3 sun,
    float starDistance,vec2 uv,float liquid,vec3 groundNormal){
  return atlasSurfaceLight(albedo,radial,view,sun,starDistance,uv,liquid,groundNormal,vec2(0.),true,0.,radial);
}
`;
