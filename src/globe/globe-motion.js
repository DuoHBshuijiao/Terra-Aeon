/* One clock; periods use saved world days, physical geometry uses kilometres. */
export function celestialScales(config,physical=false,focus='world'){
 const scale=body=>({radius:physical?body.physicalRadiusKm/config.radiusKm:body.radiusRatio,
   orbit:physical?body.physicalOrbitKm/config.radiusKm:body.orbitRadius});
 const satellites=config.satellites.map(scale),planets=config.planets.map(scale);
 const star={radius:physical?config.star.physicalRadiusKm/config.radiusKm:config.star.radiusRatio,
   orbit:physical?config.star.physicalMainOrbitKm/config.radiusKm:config.star.orbitRadius};
 const moonEnvelope=Math.max(config.mainRing.enabled?config.mainRing.outerRadiusRatio:1,...satellites.map(body=>body.orbit+body.radius));
 let layoutPadding=0;
 if(!physical){
   // Keep local moon geometry and established body sizes. Place system bands
   // individually, so automatic framing cannot cancel a uniform expansion.
   const orbits=[star.orbit,...planets.map(body=>body.orbit)];
   planets.forEach((body,index)=>{
     const clearance=Math.min(body.orbit,...orbits.filter((_,other)=>other!==index+1).map(orbit=>Math.abs(orbit-body.orbit)));
     body.radius=Math.min(Math.sqrt(config.planets[index].physicalRadiusKm/config.radiusKm),
       clearance*.25/(config.planets[index].ring?2:1));
   });
   const innerEnvelope=Math.min(star.orbit-moonEnvelope,...planets.map((body,index)=>body.orbit-body.radius*(config.planets[index].ring?2:1)));
   star.radius=Math.max(config.star.radiusRatio,Math.min(Math.sqrt(config.star.physicalRadiusKm/config.radiusKm),innerEnvelope*.6));
   if(planets.length||star.orbit-moonEnvelope<=star.radius){
     layoutPadding=Math.max(2,Math.min(6,moonEnvelope));
     const bands=[{body:star,extent:moonEnvelope},...planets.map((body,index)=>
       ({body,extent:body.radius*(config.planets[index].ring?2:1)}))].sort((a,b)=>a.body.orbit-b.body.orbit);
     let previousOuter=star.radius;
     for(const {body,extent} of bands){
       body.orbit=Math.max(body.orbit+layoutPadding,previousOuter+layoutPadding+extent);
       previousOuter=body.orbit+extent;
     }
   }
 }
 return{mode:physical?'physical-kilometres':'schematic',scope:focus,worldRadius:1,star,satellites,planets,moonEnvelope,layoutPadding,
   systemOrbits:[{id:'main-world',orbit:star.orbit,extent:moonEnvelope},...planets.map((body,index)=>
     ({id:config.planets[index].id,orbit:body.orbit,extent:body.radius*(config.planets[index].ring?2:1)}))]};
}
export function orbitPosition(config,body,phase,physical=false,origin=[0,0,0],displayRadius=null){
  const tilt=body.inclinationDeg*Math.PI/180;
 const radius=displayRadius??(physical?body.physicalOrbitKm/config.radiusKm:body.orbitRadius);
  return[origin[0]+radius*Math.cos(phase),origin[1]+radius*Math.sin(phase)*Math.sin(tilt),origin[2]-radius*Math.sin(phase)*Math.cos(tilt)];
}

// Reopening a scene uses its saved day, phase and direction without rerolling.
export function displaySpinAngle(body,hours){
  return body.spinPhaseRad+(body.rotationDirection==='retrograde'?-1:1)*
    (hours%body.rotationPeriodHours)/body.rotationPeriodHours*Math.PI*2;
}

// The schematic view compresses a long lunar day to three world days so its
// surface visibly turns. Physical mode retains the saved synchronous period.
export function satelliteSpinPeriod(config,body,physical=false){
  return config.rotationPeriodHours*(physical?body.periodDays:Math.min(body.periodDays,3));
}
export function satelliteSpinAngle(config,body,hours,physical=false){
  const period=satelliteSpinPeriod(config,body,physical);
  return body.phaseRad+(hours%period)/period*Math.PI*2;
}

const TAU = 2 * Math.PI;
const RAD = Math.PI / 180;
const fract = (x) => x - Math.floor(x);
const signOfSpin = (config) => (config.rotationDirection === 'retrograde' ? -1 : 1);
const degrees = (sine) => Math.asin(Math.max(-1, Math.min(1, sine))) / RAD;

// A non-integral day or year may round just below its exact boundary after
// a multiply/divide round trip. Snap only within a few units of roundoff.
export function cycles(elapsed, period) {
    const count = elapsed / period,
        nearest = Math.round(count);
    return Math.abs(count - nearest) <= Number.EPSILON * 4 * Math.max(1, Math.abs(count)) ? nearest : count;
}

// Epoch: northern spring equinox, mean midnight on the prime meridian.
// A saved day is a mean solar day. Add orbital motion to get the inertial spin.
export function solarAt(config, hours) {
    const day = config.rotationPeriodHours;
    const phase = fract(cycles(hours, day * config.orbitalPeriodDays));
    const yearAngle = TAU * phase + Math.PI / 2;
    // Reduce whole turns before trigonometry so reversing across old years
    // cannot move an exact midnight just outside the selected day.
    const spin = TAU * (signOfSpin(config) * fract(cycles(hours, day)) + phase) - Math.PI / 2;
    const sun = [Math.cos(yearAngle), 0, -Math.sin(yearAngle)];

    // Invert the scene's Rz(tilt) Ry(spin) transform. East points towards −Z.
    const tilt = config.axialTiltDegrees * RAD;
    const x = Math.cos(tilt) * sun[0],
        y = -Math.sin(tilt) * sun[0],
        z = sun[2];
    const c = Math.cos(spin),
        s = Math.sin(spin);
    const localSun = [x * c - z * s, y, x * s + z * c];
    const longitude = Math.hypot(x, z) < 1e-12 ? null : Math.atan2(-localSun[2], localSun[0]) / RAD;
    return { spin, sun, yearAngle, localSun, declination: degrees(y), longitude, phase };
}

// Longitude in degrees east doubles as the chosen reference meridian at either pole.
export function observeSun(config, hours, lon, lat) {
    const {
        localSun: [x, y, z],
        longitude
    } = solarAt(config, hours);
    const horizontal = x * Math.cos(lon * RAD) - z * Math.sin(lon * RAD);
    const altitude = degrees(horizontal * Math.cos(lat * RAD) + y * Math.sin(lat * RAD));
    const fraction = longitude === null ? null : fract(0.5 + (signOfSpin(config) * (lon - longitude)) / 360);
    const localHour = fraction === null ? null : fraction > 1 - 1e-12 ? 0 : fraction * config.rotationPeriodHours;
    return { altitude, localHour };
}

// Dot product of the Sun with a fixed surface normal, expanded into three
// harmonics. u spans one prime-meridian day. Keeping declination in motion
// matters near polar sunrise, on short years and at large obliquities.
function dailyProjection(config, dayIndex, lon, lat) {
    const tilt = config.axialTiltDegrees * RAD,
        azimuth = lon * RAD;
    const p = Math.cos(lat * RAD),
        q = Math.cos(tilt);
    const a = (-p * (1 + q)) / 2,
        b = (-p * (1 - q)) / 2,
        c = Math.sin(lat * RAD) * Math.sin(tilt);
    const w = TAU * signOfSpin(config),
        v = TAU / config.orbitalPeriodDays,
        k = w + 2 * v;
    const l = TAU * fract(dayIndex / config.orbitalPeriodDays);
    const value = (u) =>
        a * Math.cos(azimuth + w * u) + b * Math.cos(azimuth + 2 * l + k * u) + c * Math.sin(l + v * u);
    const slope = (u) =>
        -a * w * Math.sin(azimuth + w * u) - b * k * Math.sin(azimuth + 2 * l + k * u) + c * v * Math.cos(l + v * u);
    const second = (u) =>
        -a * w * w * Math.cos(azimuth + w * u) -
        b * k * k * Math.cos(azimuth + 2 * l + k * u) -
        c * v * v * Math.sin(l + v * u);
    const curvature = Math.abs(a) * w * w + Math.abs(b) * k * k + Math.abs(c) * v * v;
    const thirdBound = curvature * Math.max(Math.abs(w), Math.abs(k), v);
    return { value, slope, second, curvature, thirdBound };
}

function bisect(fn, lo, hi) {
    const positive = fn(lo) > 0;
    for (let i = 0; i < 48; i++) {
        const u = (lo + hi) / 2;
        const above = fn(u) > 0;
        if (above === positive) lo = u;
        else hi = u;
    }
    return (lo + hi) / 2;
}

// A fixed sampling grid can miss both crossings of a short polar twilight.
// The bound on |f''| lets us reject empty intervals or prove monotonicity.
// Where f'' keeps its sign, split at the sole possible extremum first.
function crossings({ value, slope, second, curvature, thirdBound }) {
    const roots = [],
        tolerance = 2e-14;
    if (!Number.isFinite(curvature)) return roots;
    function add(u) {
        if (!roots.length || u - roots[roots.length - 1] > 1e-9) roots.push(u);
    }
    function monotone(lo, hi) {
        const left = value(lo),
            right = value(hi);
        if (Math.abs(left) <= tolerance) add(lo);
        else if (Math.abs(right) <= tolerance) add(hi);
        else if (left * right < 0) add(bisect(value, lo, hi));
    }
    function visit(lo, hi) {
        const mid = (lo + hi) / 2,
            h = (hi - lo) / 2;
        const f = value(mid),
            m = Math.abs(slope(mid));
        if (Math.abs(f) > m * h + (curvature * h * h) / 2 + tolerance) return;
        if (m > curvature * h) return monotone(lo, hi);
        if (Math.abs(second(mid)) > thirdBound * h) {
            if (slope(lo) * slope(hi) >= 0) return monotone(lo, hi);
            const extremum = bisect(slope, lo, hi);
            monotone(lo, extremum);
            monotone(extremum, hi);
            return;
        }
        if (curvature * h * h <= tolerance) return add(mid);
        visit(lo, mid);
        visit(mid, hi);
    }
    visit(0, 1);
    return roots;
}

export function daylightAt(config, hours, lon, lat) {
    const day = config.rotationPeriodHours;
    const projection = dailyProjection(config, Math.floor(cycles(hours, day)), lon, lat);
    const roots = crossings(projection);
    const rises = [],
        sets = [];
    let duration = 0,
        previous = 0,
        tangent = false;
    for (const u of [...roots, 1]) {
        if (projection.value((previous + u) / 2) > 2e-14) duration += (u - previous) * day;
        previous = u;
        if (u === 1) break;
        const derivative = projection.slope(u);
        if (Math.abs(derivative) < 1e-10) tangent = true;
        else (derivative > 0 ? rises : sets).push(u * day);
    }
    const kind =
        rises.length || sets.length ? 'normal' : tangent ? 'tangent' : duration > 0 ? 'polarDay' : 'polarNight';
    return { duration, rises, sets, kind };
}

// Solve for the requested subsolar meridian. The perpendicular dot product
// stays continuous across midnight. Reject the opposite meridian and polar
// singularities, retaining the nearest branch if several instants match.
export function solveSolarTime(config, hours, lon, localHour) {
    const day = config.rotationPeriodHours,
        dayIndex = Math.floor(cycles(hours, day));
    const target = lon - signOfSpin(config) * 360 * (localHour / day - 0.5);
    const perpendicular = dailyProjection(config, dayIndex, target + 90, 0);
    const along = dailyProjection(config, dayIndex, target, 0);
    let best = null;
    for (const u of crossings(perpendicular)) {
        if (u >= 1 || along.value(u) < 1e-12) continue;
        const t = (dayIndex + u) * day;
        if (Math.floor(cycles(t, day)) !== dayIndex) continue;
        if (best === null || Math.abs(t - hours) < Math.abs(best - hours)) best = t;
    }
    return best;
}

export function motionAt(config,hours,physical=false,scale=celestialScales(config,physical)){
  const day=config.rotationPeriodHours,solar=solarAt(config,hours);
  const star=solar.sun.map(component=>component*scale.star.orbit);
 const position=(body,origin,mapped)=>{
    const phase=body.phaseRad+hours/(day*body.periodDays)*Math.PI*2;
   return{id:body.id,phase,position:orbitPosition(config,body,phase,physical,origin,mapped.orbit)};
  };
  return{...solar,star,
    day:Math.floor(cycles(hours,day))+1,hour:fract(cycles(hours,day))*day,
 moons:config.satellites.map((body,index)=>position(body,[0,0,0],scale.satellites[index])),
 planets:config.planets.map((body,index)=>position(body,star,scale.planets[index]))};
}

export function simulationClock(initialHours=0){
  let hours=initialHours,last=null;
  return{get hours(){return hours;},suspend(){last=null;},reset(){hours=0;last=null;},
    seek(value){if(Number.isFinite(value))hours=value;last=null;return hours;},
    tick(now,hoursPerSecond){if(last!==null)hours+=Math.max(0,Math.min(.25,(now-last)/1000))*hoursPerSecond;last=now;return hours;}};
}
