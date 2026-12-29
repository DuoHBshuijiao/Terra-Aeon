// Fragment only. The climate wind is a tangent vector in the rotating
// planet's frame. Each slice is fixed in that same frame, including at
// the date line and across the poles. No additional texture is needed.
export const cirrusGLSL = `
// Compress a short interval along the wind. Both sides of a slice
// boundary reach the same sample with zero fading slope. Projecting
// about a nearby plane keeps the displacement bounded as the wind turns.
vec3 atlasCirrusSlice(vec3 q, vec3 stretch, float axis, float direction, float lod) {
    float f=fract(axis);
    vec3 step3=stretch*(direction/max(.1225,direction*direction));
    vec3 a=textureLod(atlasCloudCover,q-step3*f,lod).rga;
    vec3 b=textureLod(atlasCloudCover,q+step3*(1.-f),lod).rga;
    float t=f*f*(3.-2.*f);
    return (mix(a,b,t)-.5)*inversesqrt(t*t+(1.-t)*(1.-t));
}

float atlasCirrusDensity(float envelope,float plume,float fibre,float cover) {
    float veil=smoothstep(.505,.715,envelope+.08*(cover-.82));
    float hair=smoothstep(-.13,.26,fibre+.45*plume);
    return veil*smoothstep(-.21,.22,plume+.09*(cover-.77))*(.18+.82*hair);
}

float atlasCirrusTrace(vec3 q, vec3 side, vec3 wind, vec3 weights, float pull, float lod, float cover) {
    // Low-frequency shear separates neighbouring tufts. The uncompressed
    // noise also opens gaps across the bundle and breaks up its ends.
    vec4 eddy=textureLod(atlasCloudCover,q*.094,max(0.,lod-3.4));
    vec4 fringe=textureLod(atlasCloudCover,q*1.33+.12*eddy.gra,lod+.41);
    float curl=(smoothstep(.25,.72,eddy.g)-.5)*(.30*eddy.r-.06);
    q+=side*(curl+.57*(eddy.r-.5)+.065*(eddy.g-.5)+.026*(eddy.a-.5)+.014*(fringe.r-.5));
    vec3 planes=q*1.14;
    vec3 stretch=wind*(pull/1.14);
    vec3 wisps=vec3(0.);
    if(weights.x>0.)wisps+=weights.x*atlasCirrusSlice(q,stretch,planes.x,wind.x,lod);
    if(weights.y>0.)wisps+=weights.y*atlasCirrusSlice(q,stretch,planes.y,wind.y,lod);
    if(weights.z>0.)wisps+=weights.z*atlasCirrusSlice(q,stretch,planes.z,wind.z,lod);
    float envelope=.37*eddy.g+.51*eddy.r+.12*eddy.a;
    float plume=.43*wisps.x+.57*wisps.y+.19*(fringe.r-.5);
    float fibre=wisps.z+.29*(fringe.g-.5)+.17*(fringe.a-.5);
    return atlasCirrusDensity(envelope,plume,fibre,cover);
}

float atlasCirrusPull(float speed) {
    return .99*speed/(speed+.72);
}

float atlasCirrusBand(vec3 p,vec3 velocity,vec4 flow,float frequency,float pixel,float cover) {
    float speed2=dot(velocity,velocity);
    vec3 wind=velocity*inversesqrt(speed2+.01);
    vec3 side=cross(p,wind);
    // Blend projections instead of selecting a dominant world axis.
    // In calm air the two taps coincide and the wind basis may be zero.
    vec3 weights=max(abs(wind)-.35,vec3(0.));
    weights*=weights;
    weights.x+=max(0.,.05-speed2);
    weights=normalize(weights);
    float pull=atlasCirrusPull(sqrt(speed2));
    float lod=log2(max(1.,pixel*frequency*float(textureSize(atlasCloudCover,0).x)));
    vec3 a=(p-1.28*velocity*flow.x)*frequency;
    vec3 b=(p-1.28*velocity*flow.y)*frequency+vec3(.23,.68,.49);
    float x=atlasCirrusTrace(a,side,wind,weights,pull,lod,cover);
    float y=atlasCirrusTrace(b,side,wind,weights,pull,lod,cover);
    return mix(x,y,flow.z);
}

float atlasCirrus(vec3 p,vec3 velocity,float cover) {
    float pixel=max(length(dFdx(p)),length(dFdy(p)));
    if(cover<=0.)return 0.;
    float radius=atlasCloudDeck.w;
    // Use the camera altitude, not the distance to a grazing horizon.
    // Otherwise a band of large orbital clouds appears in the ground view.
    float farBand=1.-atlasCloudDetail;
    float density=0.;
    if(farBand<1.)density+=(1.-farBand)*atlasCirrusBand(p,velocity,atlasLocalFlow,radius/4.7,pixel,cover);
    if(farBand>0.)density+=farBand*atlasCirrusBand(p,velocity,atlasCloudFlow,radius/305.,pixel,cover);
    return .65*cover*density;
}
`;
