/* 球体页入口：沿用用户生成器 dev164 的球面与天体显示（globe-celestial / 环境 / 云层 / 星环 / 恒星 / 地形法线），
 * 数据改由主页面通过 postMessage 传入本次推演的自然地表、地形法线与专题纹理。 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createSettlements } from './globe-settlements.js';
import { createCartography } from './globe-cartography.js';
import { createMercator } from './globe-mercator.js';
import { angularSpan, editorView, syncEditor } from './globe-view.js';
import { createQuality } from './globe-quality.js';
import { installProfile } from './globe-profile.js';
import { createTerrain } from './globe-terrain.js';
import { createCelestial } from './globe-celestial.js';
import { bindWeatherUI } from './globe-weather-ui.js';
import { createNaturalSurface } from './globe-surface.js';
import { bindGlobeDrag } from './globe-drag.js';

const SYLLABLES = ['艾', '弥', '洛', '瑟', '诺', '塔', '维', '兰', '伊', '索', '纳', '雅', '卢', '希', '尔', '珀'];
const TEXTURES = ['rock-1', 'rock-2', 'rock-3', 'ice-1', 'ice-2', 'barren-1', 'barren-2', 'gas-1', 'gas-2'];
const SATELLITE_TEXTURES = ['rock-1', 'ice-1', 'barren-1', 'barren-2', 'io', 'europa', 'ganymede', 'callisto'];
const G = 6.67430e-11, SOLAR_GM = 1.3271244e20, SOLAR_RADIUS_KM = 695700, TAU = Math.PI * 2;
async function sha(text) { return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))); }
const hex = b => [...b].map(v => v.toString(16).padStart(2, '0')).join('');
async function fraction(seed, id, purpose) { const d = await sha(`${seed}:${id}:${purpose}`); let v = 0; for (let k = 0; k < 8; k++) v = v * 256 + d[k]; return v / 2 ** 64; }
async function names(seed) {
  const out = {}, used = new Set();
  for (const id of ['star-1', ...Array.from({ length: 8 }, (_, i) => `moon-${i + 1}`), ...Array.from({ length: 8 }, (_, i) => `planet-${i + 1}`)]) {
    const d = await sha(`${seed}:${id}:name`); let n = 0; for (let i = 0; i < 3; i++) n += (d[i] % 16) * 16 ** (2 - i);
    for (;;) { const label = [2, 1, 0].map(i => SYLLABLES[Math.floor(n / 16 ** i) % 16]).join(''); if (!used.has(label)) { out[id] = label; used.add(label); break; } n = (n + 1) % 4096; }
  }
  return out;
}
async function sortBy(seed, list, key) { const h = await Promise.all(list.map(async t => [hex(await sha(`${seed}:system:${key}:${t}`)), t])); h.sort((a, b) => a[0] < b[0] ? -1 : 1); return h.map(x => x[1]); }
// 原版 astronomy.astronomy_config 的移植
async function astronomyConfig(c) {
  const seed = c.seed >>> 0, choice = { one: 'A', many: 'B', none: 'C', ring: 'D' }[c.moons] || 'A';
  const mainRing = choice === 'D', count = c.moonCount ?? { A: 1, B: 3, C: 0, D: 0 }[choice];
  const radius = c.radius, day = c.day, gravity = c.gravity || 9.81 * radius / 6371, mass = gravity * (radius * 1000) ** 2 / G;
  const nm = await names(seed), satTex = await sortBy(seed, SATELLITE_TEXTURES, 'satellite-textures'), satellites = [];
  for (let i = 0; i < (mainRing ? 0 : count); i++) {
    const id = `moon-${i + 1}`, v = await fraction(seed, id, 'orbit');
    const rk = radius * (count === 1 ? 0.2727 : 0.045 + 0.025 * v), period = count === 1 ? 27.3 : 5.3 + i * 6.1 + v * 2;
    const mm = 4 * Math.PI / 3 * (rk * 1000) ** 3 * 3344;
    const orbit = (G * (mass + mm) * (period * day * 3600 / TAU) ** 2) ** (1 / 3) / 1000;
    satellites.push({ id, name: nm[id], textureId: satTex[i], physicalRadiusKm: rk, physicalOrbitKm: orbit, radiusRatio: count === 1 ? 0.18 : 0.045 + 0.025 * v, orbitRadius: count === 1 ? 2.4 : 1.8 + i * 0.65, periodDays: period, inclinationDeg: count === 1 ? 5.1 : (v - 0.5) * 24, phaseRad: v * TAU });
  }
  const year = c.yearDays, mainOrbit = (SOLAR_GM * (year * day * 3600 / TAU) ** 2) ** (1 / 3) / 1000;
  const planets = [], pc = 5 + Math.floor(await fraction(seed, 'system', 'count') * 4), ptex = await sortBy(seed, TEXTURES, 'planet-textures');
  for (let i = 0; i < pc; i++) {
    const id = `planet-${i + 1}`, v = await fraction(seed, id, 'orbit'), ratioO = [0.4, 0.68, 1.5, 2.3, 3.4, 4.7, 6.1, 7.9][i], tex = ptex[i];
    const ratio = !tex.startsWith('gas') ? 0.3 + v * 0.45 : 2.5 + v * 3, sp = await fraction(seed, id, 'rotation-period');
    planets.push({ id, name: nm[id], textureId: tex, physicalRadiusKm: radius * ratio, physicalOrbitKm: mainOrbit * ratioO, radiusRatio: Math.min(0.65, 0.18 + ratio * 0.08), orbitRadius: 12 * ratioO, periodDays: year * ratioO ** 1.5, inclinationDeg: (v - 0.5) * 8, phaseRad: await fraction(seed, id, 'phase') * TAU, rotationPeriodHours: tex.startsWith('gas') ? 8 + 12 * sp : 10 * 60 ** sp, rotationDirection: await fraction(seed, id, 'rotation-direction') < 0.18 ? 'retrograde' : 'prograde', axialTiltDegrees: 85 * (await fraction(seed, id, 'axial-tilt')) ** 2, spinPhaseRad: await fraction(seed, id, 'spin-phase') * TAU, ring: tex.startsWith('gas') && await fraction(seed, id, 'ring') > 0.45 });
  }
  return { schema: 'world-atlas-astronomy-v1', seed, radiusKm: radius, rotationPeriodHours: day, rotationDirection: c.retro ? 'retrograde' : 'prograde', orbitalPeriodDays: year, axialTiltDegrees: c.tilt,
    star: { id: 'star-1', name: nm['star-1'], physicalRadiusKm: SOLAR_RADIUS_KM, massParameterM3S2: SOLAR_GM, temperatureK: 5772, physicalMainOrbitKm: mainOrbit, radiusRatio: 1.3, orbitRadius: 12 },
    satellites, extraPlanetsEnabled: true, planets, mainRing: { enabled: mainRing, innerRadiusRatio: 1.25, outerRadiusRatio: 1.9 },
    model: { orbits: 'analytic-circular-two-body', displayScale: 'independently-compressed', nominalSolarStar: true, satelliteDensityKgM3: 3344, nBodySimulated: false, coastalTidesSimulated: false, ringImpactsSimulated: false } };
}

const status = document.getElementById('globe-status');
const TARGET_ORIGIN = location.origin === 'null' ? '*' : location.origin;
const isTrustedParent = e => e.source === parent && (TARGET_ORIGIN === '*' || e.origin === location.origin);
let latestHostVisible = true;
window.addEventListener('message', e => {
  if (isTrustedParent(e) && e.data && e.data.type === 'globe-visibility') {
    latestHostVisible = Boolean(e.data.visible);
  }
});
async function start(data) {
  if (typeof data.visible === 'boolean') latestHostVisible = data.visible;
  let disposed = false, naturalSurface = null, celestial = null, terrain = null;
  const closeIncomingBitmaps = () => {
    for (const k of ['albedo', 'water', 'relief']) {
      if (data[k] && typeof data[k].close === 'function') { try { data[k].close(); } catch (_e) {} }
    }
    if (data.themes) {
      for (const entry of Object.values(data.themes)) {
        if (entry?.bitmap && typeof entry.bitmap.close === 'function') {
          try { entry.bitmap.close(); } catch (_e) {}
          entry.bitmap = null;
        }
      }
    }
  };
  const earlyDispose = () => {
    if (disposed) return;
    disposed = true;
    closeIncomingBitmaps();
  };
  window.addEventListener('pagehide', earlyDispose);
  const astronomy = await astronomyConfig(data.cfg);
  const manifest = await (await fetch('celestial/manifest.json')).json();
  for (const cat of ['textures', 'planetTextures']) for (const e of Object.values(manifest[cat])) for (const a of Object.values(e)) a.url = 'celestial/' + a.filename;
  manifest.ring.url = 'celestial/' + manifest.ring.filename; manifest.star.url = 'celestial/' + manifest.star.filename;
  if (disposed) { closeIncomingBitmaps(); return; }
  const gridDigest = 'world-' + data.cfg.seed;
  // Scope the viewing preferences to this world and its astronomical parameters.
  // Keep gridDigest unchanged for the original cloud/sky seeds and terrain assets.
  const viewSignature = hex(await sha(JSON.stringify([data.worldKey ?? data.name, data.cfg])));
  const payload = { gridDigest, viewSignature, astronomy, celestialAssets: manifest,
    naturalSurface: { inMemory: true, schema: 'world-atlas-natural-surface-v1', gridDigest, latitudeOrder: 'north-to-south', width: data.albedo.width, height: data.albedo.height,
      albedo: { bitmap: data.albedo, width: data.albedo.width, height: data.albedo.height }, water: { bitmap: data.water, width: data.water.width, height: data.water.height } },
    climate: data.climate,
    relief: data.relief ? { bitmap: data.relief, width: data.relief.width, height: data.relief.height } : null };

  // 侧栏：世界名称、天体清单
  document.getElementById('globe-world-name').textContent = data.name;
  document.title = data.name + ' · 球体';
  const ring = astronomy.mainRing.enabled, moons = astronomy.satellites.length;
  document.querySelector('#celestial-settings .inventory').textContent = ring ? '主世界星环 · 无卫星' : moons ? `${moons} 颗卫星` : '无卫星';
  document.getElementById('globe-moons-note').textContent = moons ? '查看全部卫星及其轨道。' : ring ? '本世界选择主星环，没有卫星。' : '本世界没有卫星。';
  document.getElementById('globe-show-moons').disabled = !moons;
  if (!moons) document.querySelector('#globe-focus [value="moons"]').disabled = true;
  if (ring && !document.getElementById('globe-ring')) document.getElementById('globe-orbits').insertAdjacentHTML('afterend', '<label class="switch-row" for="globe-ring"><span>主世界星环</span><input id="globe-ring" type="checkbox" checked></label>');
  const themeSelect = document.getElementById('globe-theme');
  themeSelect.replaceChildren(new Option('自然地表', 'terrain'), ...Object.entries(data.themes).map(([k, t]) => new Option(t.label, k)));

  const mount = document.getElementById('globe');
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.outputColorSpace = THREE.SRGBColorSpace; mount.appendChild(renderer.domElement);
  let disposeGlobe = () => {
    if (disposed) return;
    disposed = true;
    closeIncomingBitmaps();
    renderer.dispose();
    renderer.forceContextLoss?.();
    renderer.domElement.remove();
  };
  try {
  const scene = new THREE.Scene(), b0 = mount.getBoundingClientRect();
  const initAspect = b0.width > 0 && b0.height > 0 ? b0.width / b0.height : 16 / 9;
  const camera = new THREE.PerspectiveCamera(38, initAspect, 0.01, 100); camera.position.set(0, 0.25, 3.4);
  const mercator = createMercator({ renderer, draw });
  const app = window.parent.app;
  let activeTheme = 'terrain', baseTexture = null;
  const settlements = createSettlements(window.parent, data.terrain, draw);
  const cartography = createCartography({
    app, terrain: data.terrain, settlements, draw, report: text => { status.textContent = text; },
    limit: Math.min(3072, renderer.capabilities.maxTextureSize),
    anisotropy: renderer.capabilities.getMaxAnisotropy()
  });
  window.globeCartographyStats = cartography.diagnostics;
  const controls = new OrbitControls(camera, renderer.domElement); controls.enablePan = false; controls.minDistance = 1.08; controls.maxDistance = 5.5; controls.enableDamping = false;
  const material = new THREE.MeshBasicMaterial(), planet = new THREE.Mesh(new THREE.SphereGeometry(1, 256, 128), material); scene.add(planet);
  naturalSurface = createNaturalSurface({ payload, draw, maxTextureSize: renderer.capabilities.maxTextureSize });
  const globePoint = (lon, lat) => { const a = lat * Math.PI / 180, o = lon * Math.PI / 180; return new THREE.Vector3(Math.cos(a) * Math.cos(o), Math.sin(a), -Math.cos(a) * Math.sin(o)); };
  const gridToggle = document.getElementById('globe-graticule');
  // 太阳方向随演示时间变化。每个顶点按当地昼夜取色，避免在 CPU 上逐帧重建经纬网。
  const gridMaterial = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { sunlight: { value: new THREE.Vector3(1,0,0) }, dayNight: { value: 1 } },
    vertexShader: `
      uniform vec3 sunlight;
      uniform float dayNight;
      varying float day;
      void main() {
        vec3 surface = (modelMatrix * vec4(position, 1.)).xyz;
        day = mix(1., smoothstep(-0.15, 0.3, dot(normalize(surface), normalize(sunlight))), dayNight);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
      }`,
    fragmentShader: `
      varying float day;
      void main() {
        gl_FragColor = mix(vec4(.33,.62,.94,.72), vec4(.018,.045,.105,.57), day);
        #include <colorspace_fragment>
      }`
  });
  const graticule = new THREE.LineSegments(new THREE.BufferGeometry(), gridMaterial);
  scene.add(graticule);
  let lastSteps = '';
  function syncGrid() {
    let m;
    try { m = window.parent.app?.map; } catch (_) { /* 独立页使用球面默认值 */ }
    const width = m?.W * m?.view?.s, height = m?.H * m?.view?.s;
    const source = width > 0 && height > 0 && m?.coordinates;
    const step = source ? source.step({ width, height }, source.options, m.gridStep) : { lon: 30, lat: 30 };
    // 沿用进入球体时的角距；近景地表可小到角秒，球体整球网格下限为 1°。
    const lon = Math.max(1, step.lon), lat = Math.max(1, step.lat);
    const key = lon + '/' + lat;
    gridToggle.checked = graticule.visible = !!m?.app?.aux?.grid;
    if (key === lastSteps) return;
    lastSteps = key;
    graticule.userData.step = { lon, lat };
    const gp = [];
    const band = Math.ceil(90 / lat) - 1, meridian = Math.ceil(180 / lon) - 1;
    for (let i = -band; i <= band; i++) {
      for (let lo = -180; lo < 180; lo += 2) gp.push(globePoint(lo, i * lat).multiplyScalar(1.001), globePoint(lo + 2, i * lat).multiplyScalar(1.001));
    }
    for (let i = -meridian - 1; i <= meridian; i++) {
      const lo = i < -meridian ? -180 : i * lon;
      for (let la = -90; la < 90; la += 2) gp.push(globePoint(lo, la).multiplyScalar(1.001), globePoint(lo, la + 2).multiplyScalar(1.001));
    }
    graticule.geometry.dispose();
    graticule.geometry = new THREE.BufferGeometry().setFromPoints(gp);
    const note = document.getElementById('globe-grid-step');
    if (note) note.textContent = (source ? source.describe({ lon, lat }) : '球面角距 30°') +
      (lon !== step.lon || lat !== step.lat ? ' · 球面最小 1°' : '') + ' · 仅球面，近看更清楚';
  }
  syncGrid();
  // 地名（首都与国家），只显示面向镜头的一侧
  const labelLayer = document.createElement('div'); labelLayer.id = 'globe-place-labels'; mount.appendChild(labelLayer);
  const overview = document.createElement('span');
  overview.className = 'place state';
  overview.textContent = data.name;
  labelLayer.append(overview);
  const focusSelect = document.getElementById('globe-focus');
  const daylight = document.getElementById('globe-day-night');
  let globeMagic = null;
  const places = (data.places || []).map(p => { const el = document.createElement('span'); el.className = 'place ' + p.kind; el.textContent = p.name; labelLayer.appendChild(el); return { ...p, el, v: globePoint(p.lon, p.lat) }; });
  const tmp = new THREE.Vector3(), camDir = new THREE.Vector3();
  function updatePlaces() {
    if (cartography.overview || mount.classList.contains('globe-labels-hidden')) { labelLayer.hidden = true; return; } labelLayer.hidden = false;
    planet.updateWorldMatrix(true, false); const w = mount.clientWidth, h = mount.clientHeight, dist = camera.position.length();
    const px = h / (Math.tan(camera.fov * Math.PI / 360) * Math.sqrt(Math.max(.001, dist * dist - 1)));
    if (focusSelect.value !== 'world' || px < 270) {
      for (const p of places) p.el.style.display = 'none';
      tmp.set(0,0,0).project(camera);
      overview.style.display = focusSelect.value === 'system' || Math.abs(tmp.x) > 1 || Math.abs(tmp.y) > 1 ? 'none' : '';
      overview.style.transform = `translate(${(tmp.x + 1) * w / 2}px,${(1 - tmp.y) * h / 2}px) translate(-50%,-50%)`;
      return;
    }
    overview.style.display = 'none';
    const boxes = [];
    for (const p of places) {
      tmp.copy(p.v).multiplyScalar(terrain?.active ? 1 + terrain.elevation(p.v) : 1).applyMatrix4(planet.matrixWorld); camDir.copy(camera.position).sub(tmp);
      const facing = tmp.dot(camDir.normalize());
      const show = facing > 0.25 && (p.kind === 'state' || dist < 2.6 || (p.major && px > 460)) && (!globeMagic || globeMagic.visible(p, dist));
      if (!show) { p.el.style.display = 'none'; continue; }
      tmp.project(camera); const x = (tmp.x + 1) / 2 * w, y = (1 - tmp.y) / 2 * h + (p.kind === 'wind' ? 17 : p.kind === 'realm' ? 27 : 0);
      const bw = p.name.length * (p.kind === 'state' ? 14 : 12) + 18, bh = 23;
      if (tmp.z < -1 || tmp.z > 1 || x < bw / 2 || x > w - bw / 2 || y < bh / 2 || y > h - bh / 2 || boxes.length > px / 26) { p.el.style.display = 'none'; continue; }
      if (boxes.some(b => x - bw / 2 < b[2] && x + bw / 2 > b[0] && y - bh / 2 < b[3] && y + bh / 2 > b[1])) { p.el.style.display = 'none'; continue; }
      boxes.push([x - bw / 2, y - bh / 2, x + bw / 2, y + bh / 2]);
      p.el.style.display = ''; p.el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) translate(-50%,-50%)`; p.el.style.opacity = Math.min(1, (facing - 0.25) * 4).toFixed(2);
    }
  }
  let queued = false, hostVisible = latestHostVisible, contextLost = false, rafId = 0;
  let updateWeatherUI;
  const quality = createQuality();
  const travelling = () => Boolean(terrain?.travelling || (celestial?.worldView && celestial.dragging));
  const playing = () => Boolean(celestial?.worldView && celestial.playing);
  function adaptResolution(now) {
    const motion = travelling();
    const ratio = quality.sample(now, motion || playing(), !motion);
    if (Math.abs(renderer.getPixelRatio()-ratio)>.001) renderer.setPixelRatio(ratio);
  }
  function draw() {
    if (queued || !hostVisible || document.hidden || contextLost || disposed) return;
    queued = true;
    rafId = requestAnimationFrame(() => {
      queued = false;
      rafId = 0;
      if (!hostVisible || document.hidden || contextLost || disposed) return;
      const topic = activeTheme === 'terrainMap' ? 'terrain' :
        activeTheme === 'terrain' || activeTheme === 'magic' ? null : activeTheme;
      const chartView = topic ? currentView() : null;
      if (chartView) settlements?.chart(chartView);
      cartography.update(topic, chartView, mount.clientWidth, mount.clientHeight, mercator.active);
      material.map = cartography.overview || baseTexture;
      if (mercator.active) {
        updateWeatherUI?.();
        mercator.render(material.map, cartography);
        return;
      }
      const now = performance.now();
      adaptResolution(now);
      celestial?.prepareFrame(now);
      terrain?.prepare(now);
      updateWeatherUI?.();
      if (terrain?.active) celestial.refreshSky();
      if (quality.moving && !travelling() && !playing()) draw();
      if (celestial && graticule.visible) {
        gridMaterial.uniforms.sunlight.value.copy(celestial.starPosition);
        gridMaterial.uniforms.dayNight.value = daylight.checked ? 1 : 0;
      }
      celestial?.drawClouds?.(renderer);
      if (!terrain?.renderWater(scene)) renderer.render(scene, camera);
      terrain?.rendered();
      celestial?.updateLabels();
      updatePlaces();
    });
  }
  function resize() { const { width, height } = mount.getBoundingClientRect(); if (width <= 0 || height <= 0) return; const prev = camera.aspect; camera.aspect = width / height; camera.updateProjectionMatrix(); celestial?.viewportChanged(prev); quality.reset(); renderer.setPixelRatio(quality.display()); renderer.setSize(width, height, false); draw(); }
  const namesStub = { get: () => undefined, applyLabels() {}, attachEditor() {}, destroy() {} };
  celestial = createCelestial({ scene, planet, camera, controls, mount, payload, names: namesStub, draw, surfaceUniforms: naturalSurface.uniforms, anisotropy: renderer.capabilities.getMaxAnisotropy(), maxTextureSize: renderer.capabilities.maxTextureSize });
  if (celestial) {
    celestial.spin.add(graticule);
    window.globeClimateStats = celestial.climateStats;
    if (data.terrain) {
      try {
        // Snow-free albedo needs a different material key. Dates never enter the key.
        const signature = data.climate ? viewSignature + '-seasonal' : viewSignature;
        terrain = createTerrain({ terrain: data.terrain, cartography, settlements, quality, signature, renderer, camera, controls, celestial, planet, graticule, draw, click: selectPoint });
        window.globeTerrainStats = terrain.diagnostics;
        window.globeReplayRoad = terrain.replayRoad;
        window.globeReplayLandscape = terrain.replayLandscape;
      } catch (error) {
        console.warn('球面高程不可用，保留基础球面', error);
      }
    }
    if (!hostVisible) celestial.setHostVisible?.(false);
  }
  const projection = document.getElementById('globe-projection');
  const note = document.querySelector('.globe-gesture-note');
  const centerRay = new THREE.Raycaster();
  const centerPixel = new THREE.Vector2();
  function currentView() {
    if (mercator.active) return mercator.view();
    if (!celestial?.worldView) return null;
    camera.updateMatrixWorld();
    planet.updateWorldMatrix(true, false);
    centerRay.setFromCamera(centerPixel,camera);
    const hit = terrain?.active && terrain.pick(centerRay);
    const up = planet.worldToLocal(camera.position.clone()).normalize();
    const lon = hit ? hit.lon : THREE.MathUtils.radToDeg(Math.atan2(-up.z, up.x));
    const lat = hit ? hit.lat : THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(up.y,-1,1)));
    const height = terrain?.centerClearance() || (camera.position.length()-1);
    const slant = hit && terrain.exploring ? camera.position.distanceTo(
      planet.localToWorld(globePoint(lon,lat).multiplyScalar(1+terrain.elevation(globePoint(lon,lat))))) : height;
    return {lon, lat, span: angularSpan(camera.fov, Math.max(.0000001,slant))};
  }
  const removeProfile = terrain?.compareElevation ? installProfile(terrain.compareElevation, currentView,
    (spec, points) => mercator.active ? null : terrain.inspectSection(spec, points)) : null;
  function frameView(view) {
    if (!celestial || !view) return;
    terrain?.endTravel();
    if (celestial.fixed || !celestial.worldView) celestial.resetCamera();
    // Hold the selected meridian until the user explicitly resumes playback.
    celestial.pauseFree();
    planet.updateWorldMatrix(true,false);
    const local = globePoint(view.lon, THREE.MathUtils.clamp(view.lat,-89.99999,89.99999));
    const radial = local.clone().transformDirection(planet.matrixWorld);
    celestial.frameCamera(radial);
    const maxDistance = camera.position.length();
    const distance = 1 + (terrain?.elevation(local) || 0) + view.span/angularSpan(camera.fov,1);
    const north = new THREE.Vector3(0,1,0).transformDirection(planet.matrixWorld);
    camera.up.copy(north);
    camera.position.copy(radial).multiplyScalar(Math.min(maxDistance,distance));
    camera.lookAt(0,0,0);
    camera.updateMatrixWorld();
    draw();
  }
  function frameMapCenter() {
    let m;
    try { m = window.parent.app?.map; } catch (_) { return; }
    const view = editorView(m, mount.clientHeight);
    if (!view) return;
    if (mercator.active) mercator.enter(view);
    else frameView(view);
  }
  window.globeSyncMap = () => {
    const map = window.parent.app?.map;
    if (map?.d) syncEditor(map,currentView(),mount.clientHeight);
  };
  window.globeMapView = currentView;
  let restoreNatural = false;
  function toggleProjection() {
    const flat = !mercator.active;
    if (flat) {
      const view = currentView();
      terrain?.endTravel();
      terrain?.suspend();
      celestial?.setHostVisible(false);
      restoreNatural = themeSelect.value === 'terrain';
      if (restoreNatural) {
        themeSelect.value = 'terrainMap';
        selectTheme('terrainMap');
      }
      themeSelect.querySelector('[value="terrain"]').disabled = true;
      mercator.enter(view || {});
      renderer.setPixelRatio(quality.display());
    } else {
      const view = mercator.view();
      mercator.leave();
      themeSelect.querySelector('[value="terrain"]').disabled = false;
      if (restoreNatural && themeSelect.value === 'terrainMap') {
        themeSelect.value = 'terrain';
        selectTheme('terrain');
      }
      celestial?.setHostVisible(hostVisible && !contextLost && !mercator.active);
      frameView(view);
    }
    chartControls.querySelector('details').open = flat;
    document.body.classList.toggle('globe-flat',flat);
    projection.setAttribute('aria-pressed',String(flat));
    projection.textContent = flat ? '三维' : '平面图';
    projection.title = flat ? '在当前位置切换到三维星球' : '切换到墨卡托平面图';
    note.textContent = flat ? '墨卡托投影 · 拖动平移 · 滚轮缩放' : '拖动旋转 · 滚轮或双指缩放';
    draw();
  }
  projection.addEventListener('click',toggleProjection);
  const chartControls = document.getElementById('globe-map-layers');
  const chartSeason = document.getElementById('globe-map-season');
  const chartSwitches = document.getElementById('globe-map-switches');
  const labelToggle = document.getElementById('globe-labels-toggle');
  function syncMapControls(key) {
    const visible = key !== 'terrain' && key !== 'magic';
    labelToggle.hidden = visible;
    chartControls.hidden = !visible;
    if (!visible) return;
    chartSeason.parentElement.hidden = app.tab !== 'season';
    chartSeason.value = String(app.season);
    const switches = [...app.seasonOverlays(), ...app.planetLayers()];
    chartSwitches.replaceChildren(...switches.map(({key, label, on}) => {
      const row = document.createElement('label');
      row.className = 'switch-row';
      const title = document.createElement('span');
      title.textContent = label;
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.setAttribute('role','switch');
      input.dataset.layer = key;
      input.checked = !!on;
      row.append(title,input);
      return row;
    }));
  }
  chartSeason.addEventListener('change', () => {
    app.setPlanetSeason(Number(chartSeason.value));
    draw();
  });
  chartSwitches.addEventListener('change', e => {
    const key = e.target.dataset.layer;
    if (app.seasonOverlays().some(item => item.key === key)) app.toggleSeasonOverlay(key);
    else app.setPlanetLayer(key,e.target.checked);
    draw();
  });
  const themeTextures = new Map();
  let loadEpoch = 0;
  async function selectTheme(key) {
    const epoch = ++loadEpoch;
    cloudControl.parentElement.hidden = key !== 'terrain';
    if (key === 'magic' && !data.themes[key].bitmap) {
      status.textContent = '正在生成' + data.themes[key].label + '…';
      try { await window.loadAtlasTheme(data, key); }
      catch (err) { if (epoch === loadEpoch) status.textContent = '专题载入失败，请切换后重试'; return; }
      if (epoch !== loadEpoch) return;
    }
    if (key === 'magic') {
      if (!themeTextures.has(key)) {
        const t = new THREE.Texture(data.themes[key].bitmap);
        t.colorSpace = THREE.SRGBColorSpace;
        t.flipY = false;
        t.wrapS = THREE.RepeatWrapping;
        t.needsUpdate = true;
        themeTextures.set(key, t);
      }
      baseTexture = themeTextures.get(key);
    } else {
      const t = await naturalSurface.load();
      if (disposed || epoch !== loadEpoch) return;
      t.anisotropy = renderer.capabilities.getMaxAnisotropy();
      baseTexture = t;
    }
    activeTheme = key;
    syncMapControls(key);
    cartography.reset();
    material.map = baseTexture;
    naturalSurface.setTheme(key);
    celestial?.setTheme(key);
    material.needsUpdate = true; status.textContent = ''; draw();
  }
  controls.addEventListener('change', draw);
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(mount);
  const onPageVisibility = () => {
    if (document.hidden) {
      cartography.reset();
      terrain?.suspend();
    }
    else draw();
  };
  document.addEventListener('visibilitychange', onPageVisibility);
  const onHostVisibility = e => {
    if (!isTrustedParent(e) || !e.data) return;
    if (e.data.type === 'globe-theme') {
      const key = e.data.key;
      if (themeSelect.value !== key && (key === 'terrain' || Object.hasOwn(data.themes,key))) {
        themeSelect.value = key;
        themeSelect.dispatchEvent(new Event('change'));
      } else if (key === activeTheme) {
        syncMapControls(key);
        draw();
      }
      return;
    }
    if (e.data.type === 'globe-zoom') {
      const direction = e.data.direction;
      if (mercator.active) mercator.zoom(direction);
      else if (direction === 'fit') document.getElementById('globe-reset').click();
      else terrain?.zoomBy(direction === 'in' ? .5 : 2);
      return;
    }
    if (e.data.type !== 'globe-visibility') return;
    const returning = !hostVisible && e.data.visible;
    hostVisible = Boolean(e.data.visible);
    celestial?.setHostVisible?.(hostVisible && !contextLost && !mercator.active);
    if (!hostVisible) {
      cartography.reset();
      terrain?.suspend();
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; queued = false; }
    } else if (!contextLost) {
      syncGrid();
      resize();
      if (returning) frameMapCenter();
      draw();
    }
  };
  window.addEventListener('message', onHostVisibility);
  const onContextLost = e => {
    e.preventDefault();
    contextLost = true;
    cartography.reset();
    terrain?.suspend();
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; queued = false; }
    celestial?.setHostVisible?.(false);
    status.textContent = 'WebGL 图形上下文已断开，正在尝试恢复（如仍黑屏请关闭重开球体）…';
  };
  const onContextRestored = () => {
    contextLost = false;
    status.textContent = '';
    for (const tex of themeTextures.values()) tex.needsUpdate = true;
    naturalSurface?.restoreTextures?.();
    celestial?.restoreTextures?.();
    material.needsUpdate = true;
    if (hostVisible && !mercator.active) celestial?.setHostVisible?.(true);
    resize();
    draw();
  };
  renderer.domElement.addEventListener('webglcontextlost', onContextLost, false);
  renderer.domElement.addEventListener('webglcontextrestored', onContextRestored, false);
  const unbindDrag = bindGlobeDrag(renderer.domElement, camera, celestial, draw, selectPoint, terrain);
  const weatherEvents = new AbortController();
  disposeGlobe = () => {
    if (disposed) return;
    disposed = true;
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; queued = false; }
    resizeObserver.disconnect();
    document.removeEventListener('visibilitychange', onPageVisibility);
    window.removeEventListener('message', onHostVisibility);
    renderer.domElement.removeEventListener('webglcontextlost', onContextLost, false);
    renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored, false);
    unbindDrag();
    weatherEvents.abort();
    delete window.globeWeatherStats;
    projection.removeEventListener('click',toggleProjection);
    clearInterval(watchMap);
    removeProfile?.();
    cartography.dispose();
    settlements?.dispose();
    delete window.globeCartographyStats;
    mercator.dispose();
    delete window.globeSyncMap;
    delete window.globeMapView;
    delete window.globeClimateStats;
    terrain?.dispose();
    delete window.globeTerrainStats;
    delete window.globeReplayRoad;
    delete window.globeReplayLandscape;
    celestial?.dispose?.();
    naturalSurface?.dispose?.();
    for (const tex of themeTextures.values()) {
      if (tex.image && typeof tex.image.close === 'function') { try { tex.image.close(); } catch (_e) {} }
      tex.dispose();
    }
    themeTextures.clear();
    closeIncomingBitmaps();
    planet.geometry.dispose();
    material.dispose();
    graticule.geometry.dispose();
    graticule.material.dispose();
    controls.dispose();
    renderer.dispose();
    renderer.forceContextLoss?.();
    renderer.domElement.remove();
  };
  window.removeEventListener('pagehide', earlyDispose);
  window.addEventListener('pagehide', disposeGlobe);
  // The editor can change layers or a season without moving the camera.
  const watchMap = setInterval(() => {
    if (!document.hidden && hostVisible && !contextLost && cartography.changed()) {
      syncMapControls(activeTheme);
      draw();
    }
  }, 300);
  themeSelect.addEventListener('change', e => {
    restoreNatural = false;
    app?.selectPlanetTheme?.(e.target.value);
    selectTheme(e.target.value).catch(err => status.textContent = '纹理加载失败：' + err.message);
  });
  gridToggle.addEventListener('change', e => { graticule.visible = e.target.checked; draw(); });
  const cloudControl = document.getElementById('globe-clouds');
  // A local forecast and the cloud display are separate choices. Restore
  // the previous display on return to automatic unless explicitly edited.
  let savedCloud = null;
  cloudControl.addEventListener('change', () => {
    savedCloud = null;
    celestial?.setTheme(themeSelect.value);
    draw();
  }, { signal: weatherEvents.signal });
  if (celestial?.weather) {
    const weather = celestial.weather;
    const drops = document.getElementById('globe-precipitation');
    const site = () => terrain?.weatherSite || celestial.fixedSite || celestial.weatherSite();
    const isGround = () => Boolean(terrain?.exploring && celestial.worldView && !mercator.active &&
      activeTheme === 'terrain' && celestial.terrainUniforms.atlasSeasonView.value === 0);
    function getStats(lon, lat) {
      if (lon === undefined && lat === undefined) ({lon,lat} = site());
      const state = weather.diagnostics();
      const current = weather.sample(lon, lat);
      // Future samples are queried on demand. Never seek the live calendar
      // or mutate the uniforms used to render the current weather.
      const forecast = current ? Array.from({length:6}, (_, i) => weather.sample(lon, lat, i + 1)) : [];
      return {...state,lon,lat,current,forecast,ground:isGround(),
        cloudOpacity:celestial.terrainUniforms.atlasCloudOpacity.value,precipitationEnabled:drops?.checked !== false};
    }
    function setWeather(mode, intensity, reanchor = true) {
      if (disposed || (mode !== 'auto' && !isGround())) return false;
      const anchor = !reanchor && weather.diagnostics().anchor;
      const {lon,lat} = anchor || site();
      if (weather.setLocal(lon, lat, mode, intensity, performance.now()) === false) return false;
      if (mode !== 'auto') {
        savedCloud ??= cloudControl.value;
        cloudControl.value = '1';
      } else if (savedCloud !== null) {
        cloudControl.value = savedCloud;
        savedCloud = null;
      }
      celestial.setTheme(activeTheme);
      draw();
      return true;
    }
    window.globeWeatherStats = getStats;
    updateWeatherUI = bindWeatherUI({getStats, setWeather, isGround, signal:weatherEvents.signal});
  }
  labelToggle.addEventListener('click', () => { const hidden = mount.classList.toggle('globe-labels-hidden'); labelToggle.setAttribute('aria-pressed', String(!hidden)); labelToggle.textContent = hidden ? '显示标签' : '隐藏标签'; draw(); });
  const ray = new THREE.Raycaster(); let ps = null;
  renderer.domElement.addEventListener('pointerdown', e => {
    if (e.pointerType === 'touch') ps = { x: e.clientX, y: e.clientY };
  });
  renderer.domElement.addEventListener('pointerup', e => {
    if (e.pointerType !== 'touch') return;
    const start = ps;
    ps = null;
    if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) <= 5) selectPoint(e);
  });
  function selectPoint(e) {
    if (focusSelect.value !== 'world') return;
    camera.updateMatrixWorld();
    planet.updateWorldMatrix(true, false);
    const b = renderer.domElement.getBoundingClientRect(); ray.setFromCamera(new THREE.Vector2((e.clientX - b.left) / b.width * 2 - 1, 1 - (e.clientY - b.top) / b.height * 2), camera);
    if (terrain?.active) {
      const point = terrain.pick(ray);
      if (point) {
        globeMagic?.pick(point.lon, point.lat);
        celestial.pick(point.lon, point.lat);
      }
      return;
    }
    const hit = ray.intersectObject(planet)[0];
    if (hit) {
      const la = hit.uv.y * 180 - 90, lo = hit.uv.x * 360 - 180;
      globeMagic?.pick(lo, la);
      celestial?.pick(lo, la);
    }
  }
  document.getElementById('globe-reset').addEventListener('click', () => {
    if (mercator.active) return mercator.zoom('fit');
    terrain?.endTravel();
    celestial?.resetCamera();
  });
  resize();
  // Enter natural rendering when the user starts a flight or a walk.
  document.getElementById('globe-travel')?.addEventListener('click', e => {
    if (e.target.closest('[data-travel="fly"],[data-travel="walk"]') && themeSelect.value !== 'terrain') {
      themeSelect.value = 'terrain';
      themeSelect.dispatchEvent(new Event('change'));
    }
  }, true);
  const initial = Object.hasOwn(data.themes,data.themeKey) ? data.themeKey : 'terrain';
  themeSelect.value = initial;
  cloudControl.parentElement.hidden = initial !== 'terrain';
  await selectTheme(initial);
  if (!celestial?.fixed && celestial?.worldView) frameMapCenter();
  if (data.magic) globeMagic = window.mountGlobeMagic({ world: data, places, planet, camera, controls, sky: celestial, draw, textures: themeTextures });
  window.WorldAtlasMapLoading?.ready();
  parent.postMessage({ type: 'globe-ready' }, TARGET_ORIGIN);
  } catch (err) {
    window.removeEventListener('pagehide', earlyDispose);
    window.removeEventListener('pagehide', disposeGlobe);
    disposeGlobe();
    throw err;
  }
}
let globeStarted = false;
document.getElementById('atlas-link').addEventListener('click', e => { e.preventDefault(); parent.postMessage({ type: 'globe-close' }, TARGET_ORIGIN); });
window.addEventListener('message', e => {
  if (!isTrustedParent(e) || !e.data || e.data.type !== 'globe-world' || globeStarted) return;
  globeStarted = true;
  start(e.data).catch(err => {
    globeStarted = false;
    status.textContent = '此设备无法启用 WebGL 球体：' + err.message;
    window.WorldAtlasMapLoading.fail(status.textContent);
    parent.postMessage({ type: 'globe-error', message: err?.message || String(err) }, TARGET_ORIGIN);
    console.error(err);
  });
});
parent.postMessage({ type: 'globe-loaded' }, TARGET_ORIGIN);
