// Local material only. P2 still owns the height, river network and collision
// surface. All texture coordinates repeat after eight 512 m units, the same
// modulus used by the terrain material when rebasing a tile in double precision.
export const alpineGLSL = `
uniform mat4 modelMatrix;

float atlasAlpineSnow(float mass, float cliff, float gully, float poleward,
                      float elevation, float grain, float blur) {
    // Snow sloughs off exposed walls. Sheltered chutes retain it much
    // farther downhill. The climate field is the only source of snow.
    float threshold=.43+.79*cliff-(.18+.49*cliff)*gully;
    float balance=mass+.09*poleward+.11*(elevation-.5)+grain-threshold;
    return smoothstep(0.,.17,mass)*smoothstep(-blur,blur,balance);
}

// A cracked contact has a narrow recess below a projecting lip. Both
// halves vanish together before adjacent contacts share a screen pixel.
// x is in cycles; footprint includes foreshortening on steep walls.
float atlasBedLip(float x, float footprint) {
    float distanceToBed=abs(fract(x+.5)-.5);
    float bevel=.018+.42*footprint;
    float recess=1.-smoothstep(.024-bevel,.066+bevel,distanceToBed);
    float shelf=1.-smoothstep(.035-bevel,.115+bevel,abs(fract(x+.38)-.5));
    return (.66*shelf-recess)*(1.-smoothstep(.12,.46,footprint));
}

// Avoid drawing a razor-thin white contour along every small ledge. The
// transition also covers the uncertainty in grade on a foreshortened wall.
float atlasSnowWidth(float pixel) {
    return .071+.074*smoothstep(.26,3.8,pixel)+.105*smoothstep(3.8,18.,pixel);
}

void atlasAlpine(inout vec3 albedo, inout vec3 slope, vec3 radial, vec3 bodyNormal,
                 vec3 coords, float altitude, vec4 season, float water, float quality,
                 float shelter, float range, float woodland, float icefield) {
    if(atlasCloudReady<.5) return;
    float stretch=max(.01,atlasExaggeration);
    float up=dot(slope,radial);
    vec3 downhill=slope-up*radial;
    float tilt=length(downhill);
    float grade=tilt/(max(.01,up)*stretch);
    float high=smoothstep(1300.,3650.,altitude);
    float mass=max(season.r,.86*season.g);
    // Older worlds have only the baked land colour. Never infer snow from
    // light rock or sand if the seasonal field is available.
    if(atlasClimateReady<.5) mass=smoothstep(.49,.81,min(albedo.r,albedo.b));
    float alpine=max(high,smoothstep(.10,.64,mass)*smoothstep(.025,.16,grade));
    // A temperate forest can climb a scree slope well above 1300 m.
    // Do not let the altitude tint alone turn a wooded hillside into rock.
    float forest=smoothstep(.12,.64,woodland)*(1.-smoothstep(.03,.36,mass));
    float rock=max(smoothstep(.28+.40*forest,.74+.43*forest,grade),
                   alpine*smoothstep(.018,.135,grade)*(1.-forest));
    // Compress radial relief into long, nearly vertical creases. The offset
    // corrects the user's vertical exaggeration without scaling the map.
    vec3 surface=coords-bodyNormal*(altitude*(stretch-1.)/512.);
    vec3 wall=surface-bodyNormal*(altitude*.875/512.);
    vec3 dx=dFdx(wall), dy=dFdy(wall);
    vec3 sx=dFdx(surface), sy=dFdy(surface);
    float pixel=512.*max(length(sx),length(sy));
    // Restrict anisotropy to 2:1. At grazing incidence don't blur an
    // entire rock band merely because the other axis spans several metres.
    float shortSide=512.*min(length(sx),length(sy));
    float bias=mix(1.,.5,smoothstep(2.,7.,pixel/max(.0001,shortSide)));
    pixel*=bias;
    dx*=bias; dy*=bias; sx*=bias; sy*=bias;
    float dz=fwidth(altitude);
    float weight=rock*(1.-smoothstep(0.,.86,water))*(1.-smoothstep(15.,64.,pixel));
    // A low wind drift on a continuous ice sheet isn't an exposed alpine
    // outcrop. Keep the shared snowfield visible until the slope breaks.
    weight*=1.-icefield*(1.-smoothstep(.16,.61,grade));
    // Keep outcrop detail local while the forest envelope continues to the horizon.
    weight*=1.-smoothstep(20000.,34000.,range);
    if(weight<.002) return;

    // Take explicit gradients before any per-pixel branches. The coarse
    // fold displaces the tighter joints so a gully can split around spurs.
    vec4 fold=textureGrad(atlasCloudCover,wall*.125,dx*.125,dy*.125);
    vec3 joints=wall+.19*(fold.gra-.5);
    vec4 cut=textureGrad(atlasCloudCover,joints,dx,dy);
    float grit=0., chips=0., splinter=0.;
    if(quality>.5 && pixel<9.) {
        vec4 fine=textureGrad(atlasCloudCover,surface*5.,sx*5.,sy*5.);
        grit=(fine.r+fine.a-1.)*(1.-smoothstep(2.,9.,pixel));
        splinter=(smoothstep(.35,.63,fine.g)-.5)*(1.-smoothstep(2.,8.,pixel));
        if(pixel<1.8) {
            vec4 chip=textureGrad(atlasCloudCover,surface*19.,sx*19.,sy*19.);
            chips=(chip.a-.5)*(1.-smoothstep(.26,1.8,pixel));
            if(quality>1.5 && pixel<.5) {
                vec4 sand=textureGrad(atlasCloudCover,surface*71.,sx*71.,sy*71.);
                chips+=(sand.a-.5)*(1.-smoothstep(.05,.5,pixel));
            }
        }
    }
    // Draw exposed ledges in broken groups, avoiding a continuous band at
    // the treeline when a whole hillside has nearly the same grade.
    weight*=1.-forest*(1.-smoothstep(.78,1.28,grade))*
            smoothstep(.33,.67,.48*fold.a+.52*cut.r);
    float cleft=cut.g-.5+.24*(fold.a-.5)+.07*grit;
    float groove=1.-smoothstep(.012,.081,abs(cleft));
    groove*=1.-smoothstep(5.,22.,pixel);
    // P2 sky loss measures concavity independent of the current solar
    // direction. Keep its effect even when a narrow groove is unresolved.
    float valley=smoothstep(.012,.16,shelter/stretch);
    float gully=valley;
    float rib=0.;
    float flute=0., split=0., bankSlope=0.;
    if(quality>.5 && pixel<29.) {
        // The very same fall-line ribs persist in summer, when the snow
        // reveals an incised, shadowed joint instead of a white chute.
        vec3 fall=(downhill*mat3(modelMatrix))*(.042/max(.035,tilt));
        vec3 offset=wall*.5+.057*(fold.gra-.5);
        vec3 profile=textureGrad(atlasCloudCover,offset,dx*.5,dy*.5).rga*.22;
        for(int k=1;k<=3;k++){
            vec3 d=fall*float(k);
            float w=.19-.03*float(k);
            profile+=w*(textureGrad(atlasCloudCover,offset+d,dx*.5,dy*.5).rga
                        +textureGrad(atlasCloudCover,offset-d,dx*.5,dy*.5).rga);
        }
        float seam=profile.g-.5+.33*(profile.r-.5)+.18*(profile.b-.5)+.031*grit;
        float fade=1.-smoothstep(8.,29.,pixel);
        float throat=mix(.65,1.27,smoothstep(.21,.74,cut.r+.24*(profile.r-.5)+.16*grit));
        float trace=1.-smoothstep(.009*throat,.056*throat,abs(seam));
        rib=smoothstep(.025,.092,abs(seam))*fade;
        // Compare the two shoulders of a chute in a body-fixed reference
        // frame. A wall leans into the gully on one side and away on the
        // other, so moving the sun reverses their relative brightness.
        vec3 span=cross(bodyNormal,fall)*.34;
        vec2 left=textureGrad(atlasCloudCover,offset-span,dx*.5,dy*.5).gr;
        vec2 right=textureGrad(atlasCloudCover,offset+span,dx*.5,dy*.5).gr;
        float gradient=dot(right-left,vec2(1.,.33));
        bankSlope=clamp(gradient*4.6,-1.,1.)*(.5-smoothstep(-.024,.024,seam));
        bankSlope*=fade*smoothstep(.043,.27,grade)*(1.-.67*rib);
        // A concave valley can still have exposed ribs. Reserve strong
        // snow retention for resolved chutes on the sheltered face.
        gully=mix(valley,max(.74*valley,trace*(.80+.20*valley)),fade);
        flute=(smoothstep(-.062,.062,seam)-.5)*fade;
        split=(1.-smoothstep(.002,.017,abs(seam)))*fade;
    }
    // Oblique joints intersect the fall-line flutes. Intersections of
    // the two slopes form angular blocks; a narrow rim on only one side
    // lights the edge. Reuse the already filtered 3D fields.
    float strike=cut.r-.5+.31*flute+.19*(fold.g-.5);
    float crossCut=cleft-.45*(cut.a-.5)+.08*grit;
    float edge=max(abs(strike)-.14,abs(crossCut+.47*strike)-.105);
    float bevel=.024+.005*min(pixel,12.);
    float blockFade=1.-smoothstep(4.,19.,pixel);
    float block=(smoothstep(-bevel,bevel,edge)-.5)*blockFade;
    float joint=(1.-smoothstep(.002,.014+bevel,abs(edge)))*blockFade;
    float rim=(1.-smoothstep(.004,.016+bevel,abs(edge+.024)))*blockFade;
    // Slip one block against its neighbour and expose the contacts in
    // short runs. No new sampling or view-dependent texture coordinate.
    float z=altitude+189.*(fold.r-.5)+52.*(fold.g-.5)+28.*(cut.r-.5)+16.*(smoothstep(-.03,.03,edge)-.5);
    float span=dz+.44*pixel;
    float shear=3.7*(cut.g-.5)+.63*grit;
    float mainBed=atlasBedLip(z/68.,span/68.);
    float subBed=atlasBedLip((z+shear)/19.,span/19.);
    float lamina=atlasBedLip((z+shear+.41*splinter)/4.6,span/4.6);
    float bedding=smoothstep(.40,.77,cut.g+.31*flute+.16*block)*(.36+.64*smoothstep(.21,.64,fold.a));
    float contact=bedding*(.59*mainBed+.58*subBed+.45*lamina);
    float hollow=max(0.,-contact);
    float lip=max(0.,contact);
    float cliff=smoothstep(mix(.14,.053,high),mix(.65,.334,high),grade+.14*rib);
    float poleward=dot(downhill,atlasReliefNorth)*clamp(bodyNormal.y*4.,-1.,1.)/max(.03,tilt);
    float grain=.22*(fold.a-.5)+.22*(cut.a-.5)+.14*grit+.083*chips+.067*block;
    float snow=atlasAlpineSnow(mass,cliff,gully,poleward,high,
                              grain-.21*rib+.16*lip-.12*hollow,atlasSnowWidth(pixel));

    float facet=(smoothstep(.43,.57,cut.a+.17*strike)-.5)*(1.-smoothstep(4.,15.,pixel));
    float fracture=.26*facet+abs(cleft)*1.62-.16-.20*groove+.18*block+.12*rim;
    float mineral=smoothstep(.26,.72,fold.r+.22*strike+.14*flute+.16*block);
    vec3 stone=mix(vec3(.072,.085,.11),vec3(.19,.176,.17),mineral);
    float cavity=clamp(.58*hollow+.33*split+.17*joint,0.,.65);
    stone*=max(.34,1.+.75*fracture+.39*lip+.86*grit+.85*chips+.26*splinter)*(1.-cavity);
    vec3 pack=mix(vec3(.83,.89,.95),vec3(.50,.68,.78),season.g*(1.-season.r));
    pack*=1.+.17*grain-.073*gully+.12*chips-.08*cavity;
    albedo=mix(albedo,mix(stone,pack,snow),weight);

    // Across-slope facets follow the fluting. Beds turn the normal in
    // the fall line. Both directions rotate with the globe, even at a pole.
    vec3 across=cross(radial,downhill)/max(tilt,.015);
    vec3 along=cross(across,slope);
    vec3 bump=across*(.76*cleft+.33*grit+.27*chips+.38*flute+.25*block)
             +along*(.17*(rim-joint)+.41*strike+.25*facet+.43*(cut.a-.5)+.25*chips
                    +.22*splinter-.62*contact);
    bump=bump*mix(.94,.082,snow)+across*bankSlope*mix(.89,.31,snow);
    slope=normalize(slope+bump*weight);
}
`;
