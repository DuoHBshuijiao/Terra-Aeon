import { createShoreRocks } from './globe-shore-rocks.js';
import * as THREE from 'three';
import { beginGlobeDrag } from './globe-drag.js';
import { createRoads } from './globe-roads.js';
import { createUrban } from './globe-urban.js';
import { createFlyover, landscapeRoute } from './globe-flyover.js';
import { createHabitat } from './globe-habitat.js';
import { createForest } from './globe-forest.js';
import { createGroundCover } from './globe-ground-cover.js';
import { createFlight, visibleFloor, inspectSection } from './globe-flight.js';
import { createRegions, regionSize } from './globe-region.js';
import { createField } from './globe-field.js';
import { selectTiles, tileKey, cubeDirection } from './globe-cube.js';
import { SEGMENTS, buildPatch, transitionCut, parentOf } from './globe-mesh.js';
import { createTextureQueue } from './globe-textures.js';
import { createShadows, shadowBytes } from './globe-shadows.js';
import { createQuality } from './globe-quality.js';
import { recordedStreetFlight } from './globe-city-track.js';
import { createCityShadow } from './globe-city-shadow.js';
import { createRiparian } from './globe-riparian.js';
import { createGlobeCache } from './globe-cache.js';
import { createTerrainMaterial } from './globe-terrain-material.js';
import { createWaterOptics } from './globe-water-optics.js';
import { createPrecipitation } from './globe-precipitation.js';

const FADE_MS = 220;
const ui = (id) => document.getElementById('globe-' + id);
const textureKey = (tile) => 't:' + tileKey(tile);
const releasePatch = (record) => {
    record.mesh.removeFromParent();
    record.geometry.dispose();
};
const releaseTexture = (record) => record.map.dispose();

// Logarithmic travel in distance from the ground, independent of planet radius.
// Limit the number of octaves per frame even after a slow frame or a hidden tab.
export function approach(height, target, elapsed) {
    const gap = Math.log(target / height);
    if (Math.abs(gap) < 0.002) return target;
    const step = gap * (1 - Math.exp(-elapsed / 60));
    return height * Math.exp(THREE.MathUtils.clamp(step, -0.58, 0.58));
}

export function createTerrain({
    terrain,
    signature,
    cartography,
    settlements,
    renderer,
    camera,
    controls,
    celestial,
    planet,
    graticule,
    draw,
    click,
    quality = createQuality()
}) {
    const field = createField(terrain);
    const radius = terrain.radiusKm * 1000;
    let peak = 0;
    for (const h of terrain.elevation) peak = Math.max(peak, h);
    const group = new THREE.Group();
    group.name = 'cube-terrain';
    celestial.spin.add(group);
    const fieldBytes = terrain.elevation.byteLength + terrain.colors.byteLength + 256 * 1024;
    // The seasonal layers are shared and never cloned into the tile worker.
    const habitat = createHabitat(terrain);
    const cityShadow = settlements && createCityShadow({ renderer, camera, celestial, terrain });
    const roads = settlements && createRoads({ celestial, terrain, camera, draw, field, cityShadow, network: settlements.world });
    const urban = settlements && createUrban({ celestial, terrain, camera, draw, cityShadow, clearedRoad: roads.plannedClearance });
    const cleared = settlements ? (gx, gy, extra = 0) => settlements.cleared(gx, gy, extra) || roads.cleared(gx, gy, extra) : null;
    const banks = settlements && createRiparian({ celestial, terrain, camera, draw, cleared, cityShadow });
    let placedCity = null, placedRoads, placedBridges, hadStreetMask = false, hadPlan = false;
    const forest =
        typeof window !== 'undefined' && habitat.available
            ? createForest({ celestial, terrain, camera, habitat, cleared })
            : null;
    const cover =
        typeof window !== 'undefined' ? createGroundCover({ celestial, terrain, field, camera, habitat, cleared }) : null;
    const rocks = cover && createShoreRocks({ celestial, terrain, camera, cleared });
    const water = renderer.isWebGLRenderer ? createWaterOptics(renderer, camera, radius, celestial, group) : null;
    const precipitation = renderer.isWebGLRenderer ? createPrecipitation({ celestial, terrain, camera }) : null;
    // Compile materials that first appear after descending through the clouds
    // during the loading period. Keep the real buffers, render no ghost meshes.
    let preparation;
    function warmLandscape() {
        if (preparation || typeof renderer?.compileAsync !== 'function') return;
        const pending = new THREE.Scene();
        for (const mesh of celestial.spin.children) {
            if (mesh.isMesh && (mesh.name === 'atlas-roads' || mesh.name.startsWith('surface-'))) {
                pending.add(new THREE.Mesh(mesh.geometry, mesh.material));
            }
        }
        const tasks = [forest?.warmup(renderer, camera), water?.warmup()];
        if (pending.children.length) tasks.push(Promise.resolve().then(() => renderer.compileAsync(pending, camera)));
        preparation = Promise.allSettled(tasks);
        flyover?.prepare(preparation);
    }
    const shadows = createShadows(terrain);
    const cache = createGlobeCache(
        signature,
        fieldBytes,
        celestial.climateBytes || 0,
        (cover?.diagnostics().gpuBytes || 0) +
            (precipitation?.diagnostics().gpuBytes || 0) +
            (rocks?.diagnostics().gpuBytes || 0) +
            (forest?.diagnostics().gpuBytes || 0) +
            shadowBytes(regionSize.width, regionSize.rows),
        terrain.ecology?.byteLength || 0,
        () => {
            const optics = water?.diagnostics().gpuBytes || 0;
            if (!settlements) return { cpu: 0, gpu: optics };
            const street = roads.diagnostics();
            const city = urban.diagnostics().gpuBytes;
            const extra = settlements.city ? shadowBytes(321, 321) - shadowBytes(regionSize.width, regionSize.rows) : 0;
            const bank = banks.diagnostics();
            return {
                cpu: settlements.bytes() + street.cpuBytes + city + extra + bank.cpuBytes,
                gpu: street.gpuBytes + city + extra + bank.gpuBytes + cityShadow.diagnostics().gpuBytes + optics
            };
        }
    );
    const regions = createRegions(terrain, field, cache, draw, undefined, true, settlements);
    const shader = createTerrainMaterial(celestial, camera, renderer, planet, graticule, shadows, cartography, cityShadow);
    const abort = new AbortController();
    const { signal } = abort;
    const canvas = renderer.domElement;
    const local = new THREE.PerspectiveCamera();
    const inverse = new THREE.Quaternion();
    const nadir = new THREE.Vector3();
    let weatherSite = null;
    const panel = ui('lod');
    const settings = ui('quality');
    const shadeControl = ui('mountain-shadow');
    const waterControl = ui('water-optics');
    const finishControl = ui('finish');
    const weatherControl = ui('precipitation');
    waterControl?.addEventListener('change', draw, { signal });
    finishControl?.addEventListener('change', draw, { signal });
    weatherControl?.addEventListener('change', draw, { signal });
    function updateSettings() {
        quality.set(settings?.value);
        draw();
    }
    settings?.addEventListener('change', updateSettings, { signal });
    shadeControl?.addEventListener('change', draw, { signal });
    if (settings?.value) updateSettings();
    const oldMin = controls.minDistance,
        oldNear = camera.near;
    const twoMetres = 2 / radius;
    let scale = 1 / radius,
        clearance = 0,
        target = 0,
        lastDistance = 0,
        lastTime = 0;
    let desired = [],
        current = [],
        signatureLast = '',
        active = false,
        morphing = false;
    let useWorker = true;
    let jobs,
        requested = new Set(),
        epoch = 0,
        status = {};
    const pending = new Set();
    const failed = new Set();
    const heightAt = (x, y, z) => regions.height(x, y, z) * scale;
    const elevation = (point) => heightAt(point.x, point.y, point.z);
    let flight,
        lift = 0,
        contact = null;
    const rotation = new THREE.Quaternion();
    if (typeof window !== 'undefined' && ui('travel')) {
        flight = createFlight({
            camera,
            controls,
            celestial,
            canvas,
            radius,
            signal,
            draw,
            click,
            altitude: () => clearance * radius,
            targetHeight: () => target * radius,
            setHeight: (metres) => setTarget(metres / radius)
        });
    }
    let flyover, replayRoad, replayLandscape;
    const flyButton = ui('flyover');
    const headland = ui('headland');
    const selector = ui('habitat');
    const cityButton = ui('city-tour');
    const stopCity = () => {
        settlements?.unlock();
        if (cityButton) cityButton.textContent = '沿路进城 · 30 秒';
    };
    if (flight && selector) {
        const views = habitat.viewpoints();
        const overlook = habitat.forestOverlook();
        if (overlook) views.unshift(overlook);
        selector.options.length = 1;
        for (const view of views) selector.add(new Option(view.name, String(view.id)));
        ui('habitat-field').hidden = !views.length;
        const placeholder = selector.options[0].text;
        // Prefer a high-relief evergreen forest. Worlds without one can
        // still take the same route from a surveyed wooded shoulder.
        const launch = views.find((view) => view.id === 13) || overlook;
        const selected = new Map();
        let surveyId = 0;
        let locating = false;
        function interrupt(event) {
            // Collapsing the panel is part of watching the flight.
            if (event?.target?.closest?.('[data-globe-sidebar-toggle], [data-globe-section]')) return;
            if (
                event &&
                (event.target === flyButton || event.target === cityButton || event.target === headland) &&
                (event.type === 'pointerdown' || event.key === 'Enter' || event.key === ' ')
            )
                return;
            flyover?.stop();
            stopCity();
            if (!locating) return;
            if (settlements?.loading) {
                settlements.suspend();
                ui('flyover-report').hidden = true;
            }
            locating = false;
            surveyId++;
            selector.options[0].text = placeholder;
            regions.cancelSurvey();
        }
        for (const event of ['pointerdown', 'wheel', 'keydown'])
            window.addEventListener(event, interrupt, { capture: true, passive: true, signal });
        async function visit(view, autoplay) {
            interrupt();
            if (!active || !view) return;
            if (autoplay) warmLandscape();
            const key = autoplay ? 'flight' : view.id;
            if ((autoplay || view === overlook) && !selected.has(key)) {
                const id = ++surveyId;
                locating = true;
                selector.options[0].text = '正在寻找山口…';
                const spec = habitat.surveySpec(view, autoplay);
                const grid = await regions.survey(spec);
                if (id !== surveyId || signal.aborted) return;
                locating = false;
                selector.options[0].text = placeholder;
                if (!active || grid === undefined) return;
                if (grid) selected.set(key, habitat.refineOverlook(view, spec, grid, autoplay));
            }
            const site = selected.get(key) || view;
            if (autoplay) flyover.begin(site);
            else flight.visit(site.lon, site.lat, site.height, site.bearing, site.pitch);
        }
        selector.addEventListener(
            'change',
            () => {
                const view = views.find((v) => String(v.id) === selector.value);
                selector.selectedIndex = 0;
                visit(view, false);
            },
            { signal }
        );
        if (flyButton) {
            flyButton.hidden = !launch;
            flyover = createFlyover(flight, canvas, flyButton, ui('flyover-report'), draw, signal, stopCity);
            replayLandscape = (code) => {
                if (!active || locating || flyover.active()) return false;
                const route = landscapeRoute(code, radius);
                if (!route) return false;
                interrupt();
                warmLandscape();
                flyover.begin(route);
                return true;
            };
            if (headland) {
                // This is a geographical replay of the reference world. Never
                // send other seeds to those coordinates in the open ocean.
                headland.hidden = Number(terrain.seed) !== 111 || terrain.width !== 1088 || terrain.radiusKm !== 5200;
                headland.addEventListener('click', () => {
                    if (flyover.active()) return flyover.stop();
                    replayLandscape('G');
                }, { signal });
            }
            if (launch) {
                flyButton.textContent = '山谷飞越 · 30 秒';
                flyButton.title = '按住 Shift 点击，从定位栏的经纬度和当前航向开始飞越';
                flyButton.addEventListener(
                    'click',
                    (event) => {
                        if (flyover.active()) return flyover.stop();
                        if (!event.shiftKey) return visit(launch, true);
                        // Replaying a survey must not re-select a different ridge
                        // when the regional elevation model changes.
                        const lat = ui('lat');
                        const lon = ui('lon');
                        if (!lat.checkValidity() || !lon.checkValidity()) {
                            const report = ui('flyover-report');
                            report.hidden = false;
                            report.textContent = '请先在定位栏填写有效的纬度和经度';
                            return;
                        }
                        interrupt();
                        warmLandscape();
                        flyover.begin({
                            lat: lat.valueAsNumber,
                            lon: lon.valueAsNumber,
                            bearing: ui('bearing').valueAsNumber
                        });
                    },
                    { signal }
                );
            }
        }
        if (cityButton && settlements && flyover) {
            const choose = ui('city');
            const report = ui('flyover-report');
            const panel = ui('city-panel');
            panel.hidden = false;
            const options = document.createDocumentFragment();
            for (const {id,city} of settlements.items) {
                const name = settlements.cityName(id);
                options.append(new Option(name + (city.coastal ? ' · 沿海' : '') + ' · ' + city.pop.toLocaleString('zh-CN') + ' 人',String(id)));
            }
            choose.append(options);
            const tourLabel = flyButton.textContent;
            const startCity = async (tour, track = null) => {
                if (!active) return;
                if (tour && (locating || flyover.active())) {
                    interrupt();
                    settlements.suspend();
                    report.hidden = true;
                    flyButton.textContent = tourLabel;
                    return;
                }
                interrupt();
                const id = Number(choose.value);
                if (!choose.value) return;
                if (cache.budget().pressure === 'critical') {
                    report.hidden = false;
                    report.textContent = '可用内存不足，已暂停加载城市';
                    return;
                }
                const theme = ui('theme');
                if (theme.value !== 'terrain') {
                    theme.value = 'terrain';
                    theme.dispatchEvent(new Event('change'));
                }
                if (Number(ui('season-view')?.value) >= 2) {
                    ui('season-view').value = '0';
                    ui('season-view').dispatchEvent(new Event('change'));
                }
                const job = ++surveyId;
                locating = true;
                report.hidden = false;
                report.textContent = '正在读取街道、桥梁与建筑布局…';
                cityButton.textContent = '取消载入';
                const city = await settlements.select(id);
                if (signal.aborted || job !== surveyId || !active) return;
                locating = false;
                if (!city) {
                    report.textContent = '未能读取城镇布局，请重试';
                    stopCity();
                    return;
                }
                const route = tour && (track || settlements.route(city));
                if (route) {
                    warmLandscape();
                    flyover.begin(route);
                    cityButton.textContent = '停止飞越';
                    flyButton.textContent = tourLabel;
                } else {
                    const place = settlements.items.find(item=>item.id===id);
                    flight.visit(place.lon,place.lat,1150,0,-85);
                    report.hidden = !tour;
                    report.textContent = tour ? '没有可连续飞越的道路，已定位到城市' : '';
                    stopCity();
                }
            };
            replayRoad = ({city,points} = {}) => {
                if (!active || locating || flyover.active()) return false;
                const site = settlements.items.find(item=>item.id===city);
                const track = recordedStreetFlight(points, site, radius);
                if (!track) return false;
                choose.value = String(city);
                startCity(true, { ...track, id:city });
                return true;
            };
            cityButton.addEventListener('click',()=>startCity(true),{signal});
            ui('city-visit').addEventListener('click',()=>startCity(false),{signal});
        }
    }
    for (const kind of ['bend', 'oxbow'])
        ui(kind)?.addEventListener(
            'click',
            () => {
                const point = regions.current.meso?.meanders?.[kind];
                if (!point || !flight || !active) return;
                const lon = 360 * (point.gx / terrain.width - Math.floor(point.gx / terrain.width)) - 180;
                const lat = 90 - (180 * point.gy) / terrain.height;
                // A reach spans one Meso subcell. Frame both arms of a cutoff.
                const height = THREE.MathUtils.clamp(regions.current.meso.cellMeters * 0.75, 350, 3500);
                flight.visit(lon, lat, height);
            },
            { signal }
        );
    let zoomAnchor = null;
    function setTarget(value) {
        zoomAnchor = null;
        target = THREE.MathUtils.clamp(value, flight ? flight.minimum / radius : twoMetres, controls.maxDistance - 1);
        if (target < 0.25 && target < clearance) celestial.pauseFree();
        draw();
    }
    canvas.addEventListener(
        'wheel',
        (event) => {
            if (!active || !celestial.worldView) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            const pixels =
                event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? canvas.clientHeight : 1);
            const height = target * Math.exp(THREE.MathUtils.clamp(pixels * 0.0025, -1.2, 1.2));
            if (flight?.active) flight.flyAt(height * radius);
            else {
                setTarget(height);
                if (celestial.fixed || celestial.playing || celestial.dragging) return;
                const { clientX: x, clientY: y } = event;
                if (!Number.isFinite(x + y)) return;
                const drag = beginGlobeDrag(camera, canvas.getBoundingClientRect(), x, y, grabRadius(event, false),
                    (eye) => 1 + clearance + elevation(eye.clone().normalize().applyQuaternion(inverse)));
                if (drag) zoomAnchor = { drag, x, y };
            }
        },
        { capture: true, passive: false, signal }
    );
    panel.addEventListener(
        'click',
        (event) => {
            const value = event.target.closest('[data-ground-m]')?.dataset.groundM;
            if (value) flight?.exit();
            if (value === 'world') {
                const halfFov = Math.atan(Math.tan((camera.fov * Math.PI) / 360) * Math.min(1, camera.aspect));
                setTarget(1.07 / Math.sin(halfFov) - 1);
            } else if (Number(value) > 0) setTarget(Number(value) / radius);
        },
        { signal }
    );
    ui('exaggeration').addEventListener(
        'change',
        (event) => {
            scale = Number(event.target.value) / radius;
            signatureLast = '';
            draw();
        },
        { signal }
    );

    function show(value) {
        active = group.visible = value;
        planet.visible = panel.hidden = !value;
        for (const layer of [graticule, celestial.overlay.overlay]) layer.layers.set(value ? 1 : 0);
        controls.minDistance = value ? 1 + twoMetres : oldMin;
        if (!value) {
            flight?.exit(true);
            camera.near = oldNear;
            camera.updateProjectionMatrix();
            suspend();
        }
    }
    function cancelRequests() {
        epoch++;
        jobs?.dispose();
        jobs = null;
        requested.clear();
        pending.clear();
        backlog = [];
        failed.clear();
    }
    function suspend() {
        water?.release();
        precipitation?.reset();
        zoomAnchor = null;
        flyover?.stop();
        flight?.resetInput();
        cover?.reset();
        rocks?.reset();
        forest?.reset();
        roads?.reset();
        cityShadow?.reset();
        banks?.reset();
        urban?.reset();
        settlements?.suspend();
        stopCity();
        shadows.reset();
        lift = 0;
        lastTime = 0;
        cancelRequests();
        group.clear();
        shader.reset();
        regions.suspend();
        desired = current = [];
        signatureLast = '';
        cache.clear();
    }
    // Refill idle worker slots between frames on slower GPUs. Replace the
    // list every frame and reserve space for in-flight textures plus mips.
    let backlog = [];
    function refill(betweenFrames) {
        if (!backlog.length || signal.aborted) return;
        const limits = cache.budget();
        if (betweenFrames) {
            if (limits.pressure === 'critical' || globalThis.document?.hidden) return;
            const stats = cache.stats();
            const bytes = (pending.size + 1) * 256 * 256 * 4;
            if (
                stats.cpuBytes + bytes > limits.cpuBytes ||
                stats.gpuBytes + Math.ceil((bytes * 4) / 3) > limits.gpuBytes
            )
                return;
        }
        while (backlog.length && pending.size < limits.concurrency) {
            const c = backlog.pop();
            request(c.tile, c.key, epoch);
            if (betweenFrames) break;
        }
    }
    async function request(tile, key, version) {
        pending.add(key);
        const needed = () => epoch === version && requested.has(key);
        try {
            let pixels = await cache.read(tile);
            if (!needed()) return;
            if (!pixels) {
                jobs ??= createTextureQueue(terrain, field, useWorker);
                pixels = await jobs.render(tile);
                if (!needed()) return;
                if (!pixels) {
                    failed.add(key);
                    return;
                }
                cache.write(tile, pixels);
            }
            const map = new THREE.DataTexture(pixels, 256, 256);
            map.colorSpace = THREE.SRGBColorSpace;
            map.minFilter = THREE.LinearMipmapLinearFilter;
            map.magFilter = THREE.LinearFilter;
            map.generateMipmaps = true;
            map.needsUpdate = true;
            const record = { map, tile, at: performance.now() };
            cache.set(key, record, pixels.byteLength, Math.ceil((pixels.byteLength * 4) / 3), releaseTexture);
        } finally {
            if (epoch === version) {
                pending.delete(key);
                refill(true);
                draw();
            }
        }
    }
    let patchBuilds = 0;
    const patchKey = (tile, surface) => 'g:' + scale + ':' + surface.key + ':' + tileKey(tile);
    function patch(tile, pinned, surface) {
        const key = patchKey(tile, surface);
        pinned.add(key);
        let record = cache.get(key);
        if (!record) {
            record = buildPatch(tile, surface.height, scale, surface.uv, habitat);
            patchBuilds++;
            const mesh = new THREE.Mesh(record.geometry, shader.material);
            mesh.position.copy(record.origin);
            mesh.onBeforeRender = () => shader.bind(record);
            mesh.userData.reset = () => {
                record.own = record.ancestor = null;
            };
            record.mesh = mesh;
            cache.set(key, record, record.cpuBytes, record.gpuBytes, releasePatch);
        }
        record.tile = tile;
        record.update(tile.mask, tile.weight, tile.edges, surface === regions.current && !!regions.previous);
        return record;
    }

    // Update the camera before selecting a cut so selection and rendering
    // see the same clearance, including under a fixed site on a moving body.
    function position(elapsed) {
        celestial.spin.getWorldQuaternion(rotation);
        inverse.copy(rotation).invert();
        if (flight?.active) {
            if (!flyover?.advance()) flight.tick(elapsed / 1000, !regions.waitingForGround(flight.up));
            nadir.copy(flight.up);
        } else {
            nadir.copy(camera.position).normalize().applyQuaternion(inverse);
            const priorGround = 1 + elevation(nadir);
            if (Math.abs(camera.position.length() - lastDistance) > 1e-9) {
                clearance = target = Math.max(twoMetres, camera.position.length() - priorGround);
            }
        }
        const exploring = !!flight?.active;
        // A fixed-site descent already has a known landing footprint. Ask for
        // that lattice from the start, rather than after the zoom has ended.
        // A wheel gesture anchored on the cursor can still move its centre.
        const descent = !exploring && !zoomAnchor && target < clearance && target * radius <= 16000;
        if (descent) regions.update(nadir, target, false, false, settlements?.city?.frame);
        // Keep descending over a provisional global grid, but wait above
        // the final approach until the valley data has actually arrived.
        const hold = exploring && clearance * radius > 64.99 && target * radius < 65 && regions.waitingForGround(nadir);
        let destination = hold ? 65 / radius : target;
        if (descent && regions.landingProgress < 1) {
            // Never pull a close view back up. Hold a wide view while the
            // mesh is being built, then follow the same blend as its vertices.
            const gate = Math.min(clearance, 24000 / radius);
            destination = target + (gate - target) * (1 - regions.landingProgress);
        }
        clearance = approach(clearance, destination, exploring ? elapsed * 0.42 : elapsed);
        if (clearance !== destination || hold) draw();
        if (zoomAnchor) {
            if (!exploring && !celestial.fixed && !celestial.playing && !celestial.dragging) {
                camera.position.setLength(1 + clearance + elevation(nadir));
                zoomAnchor.drag.move(zoomAnchor.x, zoomAnchor.y);
                nadir.copy(camera.position).normalize().applyQuaternion(inverse);
            }
            if (exploring || clearance === target || celestial.fixed || celestial.playing || celestial.dragging) zoomAnchor = null;
        }
        const zooming = Math.abs(Math.log(target / clearance)) > 0.015;
        // During a descent request the landing footprint early. Yaw and
        // horizontal movement must never starve the geographic sampler.
        if (!descent) regions.update(
            exploring ? flight.ahead : nadir,
            exploring ? target : clearance,
            zooming && !exploring,
            exploring,
            settlements?.city?.frame
        );
        lastDistance = 1 + elevation(nadir) + clearance;
        if (exploring) {
            camera.position.copy(nadir).applyQuaternion(rotation).multiplyScalar(lastDistance);
            flight.point(rotation);
        } else camera.position.setLength(lastDistance);
        camera.near = Math.min(oldNear, clearance * 0.04);
        camera.updateProjectionMatrix();
        camera.updateMatrixWorld();
        local.position.copy(nadir).multiplyScalar(lastDistance);
        local.quaternion.copy(inverse).multiply(camera.quaternion);
        local.near = camera.near;
        local.far = camera.far;
        local.projectionMatrix.copy(camera.projectionMatrix);
    }

    function select(elapsed, budget) {
        // Resolve the inner orbit DEM with more vertices, inside the same
        // leaf and memory limits. The off-axis flight cut is unaffected.
        const footprint = (regions.staged || regions.current).spec;
        const forwardDetail = !!flight?.active && budget.pressure === 'normal' && quality.profile > 0;
        const detail = !flight?.active && budget.pressure === 'normal' && quality.profile > 0 &&
            footprint?.vista && !footprint.town ? 2.2 : 1;
        const key = [
            detail,
            Number(forwardDetail),
            budget.maxTiles,
            quality.profile,
            quality.display(),
            Number(!!flight?.active),
            camera.projectionMatrix.elements[5],
            scale,
            canvas.clientHeight || canvas.height,
            camera.aspect,
            clearance,
            lastDistance,
            regions.fraction,
            ...nadir,
            ...local.quaternion
        ]
            .map((n) => n.toFixed(12))
            .join('/');
        const changed = key !== signatureLast || regions.previous !== null;
        if (changed) {
            signatureLast = key;
            desired = selectTiles({
                camera: local,
                // Select at display density even if the renderer temporarily
                // reduces fill rate. The ground beneath the eye stays fixed.
                viewportHeight: canvas.clientHeight
                    ? canvas.clientHeight * detail * quality.display() * [0.8, 1, 1.28][quality.profile]
                    : canvas.height,
                maxTiles: budget.maxTiles,
                maxLevel: budget.maxLevel,
                segments: SEGMENTS,
                maxHeight: Math.max(1, peak * 1.27, regions.current.peak, regions.previous?.peak || 0) * scale,
                clearance,
                sampleHeight: heightAt,
                surface: regions.current,
                previousSurface: flight?.active ? regions.previous : null,
                fraction: regions.fraction,
                heightScale: scale,
                nearView: !!flight?.active,
                forwardDetail,
                morphFrom: current,
                previous: desired
            });
        }
        if (changed || morphing) {
            const fade = forwardDetail ? 275 : 185;
            current = transitionCut(desired, current, Math.min(elapsed / fade, 0.32), budget.maxTiles);
            morphing = current.some((t) => t.weight < 1);
            if (morphing) draw();
        }
    }
    function prepare(now = performance.now()) {
        if (active !== celestial.worldView) show(celestial.worldView);
        if (!active) return;
        const elapsed = lastTime ? Math.min(Math.max(1, now - lastTime), 70) : 16;
        lastTime = now;
        const budget = cache.budget();
        // Avoid cloning a second world into a worker under critical pressure.
        const allowWorker = budget.pressure !== 'critical';
        if (useWorker !== allowWorker) {
            cancelRequests();
            useWorker = allowWorker;
        }
        position(elapsed);
        // Bound work on a moving camera cut. Keep the native framebuffer
        // and reserve full tessellation for still views and the fine preset.
        const cutLimit = quality.profile === 0 ? 72 : flight?.active && quality.profile === 1 ? 152 : Infinity;
        const tileLimit = Math.min(cutLimit, budget.maxTiles);
        select(elapsed, tileLimit === budget.maxTiles ? budget : { ...budget, maxTiles: tileLimit });

        const natural = celestial.terrainUniforms.atlasNaturalSurface.value > 0.5;
        const pinned = new Set(),
            candidates = [],
            rendered = [];
        const previews = new Set();
        pinned.add(regions.current.key);
        if (regions.previous) pinned.add(regions.previous.key);
        const leaves = new Set(desired.map(tileKey));
        requested = new Set();
        for (const mesh of group.children) mesh.userData.reset();
        group.clear();
        let ready = 0,
            level = 0;
        for (const tile of current) {
            const record = patch(tile, pinned, regions.current);
            if (regions.previous) {
                const prior = patch(tile, pinned, regions.previous);
                record.blendFrom(prior, regions.fraction);
                record.mesh.position.lerpVectors(prior.origin, record.origin, regions.fraction);
            } else record.mesh.position.copy(record.origin);
            record.mesh.userData.tile = tile;
            group.add(record.mesh);
            rendered.push(record);
            level = Math.max(level, tile.z);
            record.own = record.ancestor = null;
            record.weight = 0;
            if (!natural || tile.z < 3 || clearance >= 0.9) continue;
            const key = textureKey(tile);
            const wanted = leaves.has(tileKey(tile));
            if (wanted) requested.add(key);
            const own = cache.get(key);
            if (own) {
                if (wanted) ready++;
                pinned.add(key);
                record.own = own;
                record.weight = Math.min(1, (now - own.at) / FADE_MS, tile.weight);
                if (record.weight < 1) draw();
            } else if (wanted && !pending.has(key) && !failed.has(key)) {
                const span = 2 ** -tile.z;
                const [x, y, z] = cubeDirection(tile.face, (tile.x + 0.5) * span, (tile.y + 0.5) * span);
                const distance = 1 - (x * nadir.x + y * nadir.y + z * nadir.z);
                candidates.push({ tile, key, distance: distance / (tile.focus || 1) ** 2 });
            }
            // During horizontal travel dozens of differently sized leaves
            // can enter at once. Load their common base material first.
            if (flight?.active && tile.z > 10 && record.weight < 1) {
                let preview = parentOf(tile);
                while (preview.z > 10) preview = parentOf(preview);
                const k = textureKey(preview);
                pinned.add(k);
                if (!previews.has(k) && !cache.get(k) && !pending.has(k) && !failed.has(k)) {
                    previews.add(k);
                    requested.add(k);
                    candidates.push({ tile: preview, key: k, distance: -tile.z });
                } else if (pending.has(k)) requested.add(k);
            }
            if (record.weight < 1) {
                for (let p = parentOf(tile); p.z >= 3; p = parentOf(p)) {
                    const ancestorKey = textureKey(p);
                    const ancestor = cache.get(ancestorKey);
                    if (ancestor) {
                        pinned.add(ancestorKey);
                        record.ancestor = ancestor;
                        record.ancestorFade = Math.min(1, (now - ancestor.at) / FADE_MS);
                        if (record.ancestorFade < 1) draw();
                        break;
                    }
                }
            }
        }
        const staged = regions.staged;
        if (staged) {
            // Keep the same cut, UVs and morph targets for both surfaces.
            // Pin completed work, so eviction cannot force an endless rebuild.
            pinned.add(staged.key);
            // At 184 leaves a fixed 4 ms slice can lose every race against
            // the next valley window. Give large cuts more time, charging
            // foreground mesh misses against the same CPU budget. Advance
            // by at least one patch even during sustained fast turns.
            const slice = tileLimit > 155 && !quality.reduced ? 6 : flight?.active ? 2.25 : 4;
            const until = Math.min(performance.now() + slice, now + slice + 2);
            let complete = true,
                progressed = false;
            for (const tile of current) {
                const key = patchKey(tile, staged);
                if (cache.get(key)) pinned.add(key);
                else if (!progressed || performance.now() < until) {
                    patch(tile, pinned, staged);
                    progressed = true;
                } else complete = false;
            }
            if (complete) regions.finishStage();
            else draw();
        }
        // Follow the local sampler and the actual triangulation throughout
        // both kinds of morph. Raise immediately, damp the release after a
        // coarser tile disappears. Never feed this correction back into LOD.
        const metres = clearance * radius;
        const ground = elevation(nadir) * radius;
        const floor = metres < 2000 ? visibleFloor(rendered, nadir, radius) : -Infinity;
        contact = Number.isFinite(floor) ? floor : null;
        const correction = Math.max(0, floor - ground);
        lift = Math.max(correction, lift * Math.exp(-elapsed / 120));
        if (lift - correction < 0.001) lift = correction;
        else draw();
        if (lift > 0) {
            lastDistance += lift / radius;
            camera.position.setLength(lastDistance);
            camera.updateMatrixWorld();
        }
        if (flight?.active) flight.readout(metres + lift);
        const u = celestial.terrainUniforms;
        const tier = budget.pressure === 'critical' ? 0 : Math.min(quality.profile, budget.pressure === 'low' ? 1 : 2);
        const lit = u.atlasDayNight?.value > 0.5;
        const surfaceView = natural && u.atlasTerrain?.value > 0.5 && !(u.atlasSeasonView?.value >= 2);
        const optical = surfaceView && lit && tier > 0 && budget.pressure === 'normal';
        if (waterControl) waterControl.disabled = !optical;
        if (finishControl) finishControl.disabled = !optical;
        const rippling = water?.update(optical, metres, regions, waterControl?.checked !== false, finishControl?.checked !== false);
        if (selector && selector.disabled === surfaceView) {
            selector.disabled = !surfaceView;
            if (flyButton) flyButton.disabled = !surfaceView;
            if (headland) headland.disabled = !surfaceView;
            selector.title = surfaceView ? '飞往本世界的代表性群系，保留当前日期和光照设置' : '切换到自然地表可用';
        }
        const cast = lit && shadeControl?.checked !== false;
        if (shadeControl) {
            const reason =
                quality.profile === 0
                    ? '流畅模式关闭山体投影。'
                    : tier === 0
                      ? '内存紧张，已暂时停用投影。'
                      : !surfaceView
                        ? '切换到自然地表可用。'
                        : !lit
                          ? '开启昼夜光照后可用。'
                          : !regions.current.relief
                            ? '放大到区域或河谷后可见山体投影。'
                            : cast
                              ? '山影随太阳和地形高度变化。'
                              : '当前只显示坡面明暗和天空散射光。';
            const disabled = !tier || !lit || !surfaceView;
            if (shadeControl.disabled !== disabled) shadeControl.disabled = disabled;
            const hint = ui('shadow-note');
            if (hint && hint.textContent !== reason) hint.textContent = reason;
        }
        shadows.update(
            regions,
            celestial.starPosition,
            inverse,
            scale * radius,
            u.atlasSolarDiskRadius?.value || 0.00465,
            tier,
            surfaceView,
            cast
        );
        const sunshine = shadows.visibility(nadir, regions);
        const weather = surfaceView && u.atlasSeasonView?.value === 0 && u.atlasCloudOpacity?.value > 0 &&
            budget.pressure !== 'critical';
        if (weatherControl) weatherControl.disabled = !weather;
        // The picked site can be far away from the camera after a walk.
        // Retain the last ground location when switching back to orbit.
        if (flight?.active && surfaceView) {
            weatherSite ??= {};
            weatherSite.lon = THREE.MathUtils.radToDeg(Math.atan2(-nadir.z, nadir.x));
            weatherSite.lat = THREE.MathUtils.radToDeg(Math.atan2(nadir.y, Math.hypot(nadir.x, nadir.z)));
        }
        const enabled = weather && !!flight?.active && weatherControl?.checked !== false;
        const sample = enabled && metres + lift < 240 ? celestial.weather?.sample(weatherSite.lon, weatherSite.lat) : null;
        const falling = precipitation?.update(nadir, metres + lift, enabled, sunshine, tier, now, sample);
        const shadingQuality = quality.reduced && tier < 2 ? 0 : tier;
        if (u.atlasCloudQuality) u.atlasCloudQuality.value = shadingQuality;
        if (settlements) {
            const enabled = surfaceView && budget.pressure !== 'critical';
            if (budget.pressure === 'critical') settlements.trim();
            else if (surfaceView) settlements.probe(nadir.x, nadir.y, nadir.z, metres + lift);
            const city = settlements.city;
            roads.update(nadir, metres + lift, regions, scale, enabled, sunshine, tier, city);
            const { roads: lines, bridges } = settlements.world;
            const ready = !!roads.clearanceKey;
            const changedLayout = placedCity !== city || placedRoads !== lines || placedBridges !== bridges;
            // The city was already built with the planned clearance. Crossing
            // the pavement draw threshold must not dispose thousands of roofs.
            if (changedLayout || (roads.plannedKey && !hadPlan)) urban.reset();
            hadPlan = !!roads.plannedKey;
            if (changedLayout || (ready && !hadStreetMask)) {
                placedCity = city;
                placedRoads = lines;
                placedBridges = bridges;
                forest?.reset();
                cover?.reset();
                rocks?.reset();
                banks.reset();
            }
            hadStreetMask = ready;
            urban.update(nadir, metres + lift, regions, scale, enabled, sunshine, tier, city);
            banks.update(nadir, metres + lift, regions, scale, enabled, sunshine, tier, city);
            const shadowTier = budget.pressure === 'normal' && quality.diagnostics().profile === 'native' ? 2 : tier;
            cityShadow.update(urban, city, metres + lift, enabled && cast, shadowTier, regions);
        }
        forest?.update(
            nadir,
            metres + lift,
            regions,
            scale,
            surfaceView && budget.pressure !== 'critical',
            sunshine,
            tier
        );
        cover?.update(
            nadir,
            metres + lift,
            regions,
            scale,
            !!flight?.active && surfaceView && budget.pressure !== 'critical',
            sunshine,
            tier
        );
        rocks?.update(
            nadir,
            metres + lift,
            regions,
            scale,
            surfaceView && budget.pressure !== 'critical',
            sunshine,
            tier
        );
        // Vegetation and swash move even with the astronomical clock paused.
        // draw() coalesces requests and suspends while the host is hidden.
        if (rippling || falling || (flight?.active && surfaceView && metres < 240 && budget.pressure !== 'critical')) draw();
        shader.frame(clearance, elevation, regions, radius, shadingQuality, scale * radius);
        // Skip transient levels during rapid travel. Existing resources stay
        // pinned until a replacement can be sampled on the same frame.
        backlog =
            Math.abs(Math.log(target / clearance)) < 0.22 ? candidates.sort((a, b) => b.distance - a.distance) : [];
        refill(false);
        cache.prune(pinned);
        const format =
            metres < 1000
                ? metres.toFixed(metres < 10 ? 1 : 0) + ' 米'
                : (metres / 1000).toLocaleString('zh-CN', { maximumFractionDigits: 1 }) + ' 千米';
        const detail = requested.size ? ' · 高清 ' + ready + '/' + requested.size : '';
        const label = 'LOD ' + level + detail;
        if (ui('ground-distance').textContent !== format) ui('ground-distance').textContent = format;
        if (ui('lod-level').textContent !== label) ui('lod-level').textContent = label;
        const regional = regions.diagnostics();
        const biome = habitat.sample(nadir.x, nadir.y, nadir.z);
        const source = ui('terrain-source');
        if (source && regional.enabled) {
            const spacing = regional.spacing;
            const groundMeters = Math.round(elevation(nadir) / scale);
            const description = regional.failed
                ? '区域数据暂不可用'
                : regional.loading
                  ? '正在细化地形与水系…'
                  : spacing > 0
                    ? '地表采样 ' +
                      (spacing >= 1000
                          ? (spacing / 1000).toFixed(1) + ' 千米'
                          : spacing.toFixed(spacing < 1 ? 2 : spacing < 10 ? 1 : 0) + ' 米')
                    : '全球网格';
            const text =
                description +
                (flight?.active ? ' · 脚下海拔 ' : ' · 中心海拔 ') +
                groundMeters.toLocaleString('zh-CN') +
                ' 米' +
                (biome.name && metres < 100000 ? ' · ' + biome.name : '');
            source.hidden = false;
            const meso = regional.meso;
            const sites = ui('river-sites');
            if (sites) {
                sites.hidden = !meso?.meanders?.bend || regional.failed;
                ui('oxbow').hidden = !meso?.meanders?.oxbow;
            }
            const title = meso?.sediment
                ? '中尺度侵蚀格距约 ' +
                  Math.round(meso.cellMeters).toLocaleString('zh-CN') +
                  ' 米。地表采样间距随缩放变化，中心海拔按实际高度显示。'
                : '地表采样间距随缩放变化，中心海拔按实际高度显示。';
            if (source.title !== title) source.title = title;
            if (source.textContent !== text) source.textContent = text;
        }
        status = {
            regional,
            performance: { ...quality.diagnostics(), tileLimit },
            shadows: shadows.diagnostics(),
            travel: flight?.diagnostics(),
            biome,
            roads: roads?.diagnostics(),
            urban: urban?.diagnostics(),
            cityShadow: cityShadow?.diagnostics(),
            riparian: banks?.diagnostics(),
            settlements: settlements?.diagnostics(),
            forest: forest?.diagnostics(),
            cover: cover?.diagnostics(),
            precipitation: precipitation?.diagnostics(),
            shoreRocks: rocks?.diagnostics(),
            collisionLift: lift,
            meshClearance: contact === null ? null : metres + ground + lift - contact,
            limit: budget.maxTiles,
            cpuLimit: budget.cpuBytes,
            pressure: budget.pressure,
            metres,
            level,
            ready,
            requested: requested.size,
            visible: current.length,
            morphing,
            groundMetres: elevation(nadir) / scale,
            exaggeration: scale * radius,
            direction: nadir.toArray()
        };
    }

    function hit(ray) {
        if (!active) return null;
        const point = ray.intersectObjects(group.children, false)[0]?.point;
        if (point) return point;
        // At a shared edge a ray may fall between two independently rounded
        // float32 vertex positions. Refine the analytic intersection in doubles.
        const sphere = new THREE.Sphere(new THREE.Vector3(), lastDistance - clearance);
        const p = new THREE.Vector3();
        const normal = new THREE.Vector3();
        for (let i = 0; i < 6; i++) {
            if (!ray.ray.intersectSphere(sphere, p)) return null;
            const next = 1 + elevation(normal.copy(p).normalize().applyQuaternion(inverse));
            if (Math.abs(next - sphere.radius) < 1e-11) break;
            sphere.radius = next;
        }
        return p;
    }
    function pick(ray) {
        const point = hit(ray);
        if (!point) return null;
        celestial.spin.worldToLocal(point).normalize();
        return {
            lon: THREE.MathUtils.radToDeg(Math.atan2(-point.z, point.x)),
            lat: THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(point.y, -1, 1)))
        };
    }
    function grabRadius(event, stop = true) {
        if (!active) return 1;
        const b = canvas.getBoundingClientRect();
        const ray = new THREE.Raycaster();
        ray.setFromCamera(
            new THREE.Vector2(
                (2 * (event.clientX - b.left)) / b.width - 1,
                1 - (2 * (event.clientY - b.top)) / b.height
            ),
            camera
        );
        if (stop) {
            target = clearance;
            zoomAnchor = null;
        }
        return hit(ray)?.length() ?? lastDistance - clearance;
    }
    // Also respond to P-1 pressure on a paused, stationary globe.
    const monitor = setInterval(() => {
        if (!active || !group.children.length) return;
        const budget = cache.budget();
        if (budget.maxTiles !== status.limit || budget.pressure !== status.pressure) draw();
        else if (cache.stats().cpuBytes > budget.cpuBytes && budget.cpuBytes !== status.cpuLimit) draw();
    }, 1500);
    return {
        get active() {
            return active;
        },
        get travelling() {
            return active && (clearance !== target || !!(flight?.active && flight.adjusting));
        },
        get exploring() {
            return !!flight?.active;
        },
        get weatherSite() {
            return weatherSite;
        },
        elevation,
        pick,
        grabRadius,
        endTravel() {
            flyover?.stop();
            flight?.exit(true);
            zoomAnchor = null;
        },
        centerClearance: () => clearance,
        zoomBy(factor) {
            const next = target * factor;
            if (flight?.active) flight.flyAt(next * radius);
            else setTarget(next);
        },
        distanceAt(position) {
            return 1 + clearance + elevation(position.clone().normalize().applyQuaternion(inverse));
        },
        prepare,
        renderWater: (scene) => active && water?.render(scene, shader.material.uniforms.waterCapture, status.precipitation, precipitation),
        suspend,
        rendered() {
            if (!flyover?.active()) return;
            flyover.rendered(status);
            if (!flyover.active()) stopCity();
        },
        compareElevation(lon, lat, metres, signal) {
            return regions.compare(lon, lat, metres, signal, () =>
                !active || !group.children.length || flight?.active || (!morphing && clearance === target)
            );
        },
        inspectSection(spec, points) {
            if (!active || !group.children.length) return null;
            const records = group.children.map((mesh) => ({ mesh, geometry: mesh.geometry, tile: mesh.userData.tile }));
            const result = inspectSection(records, terrain, spec, points, regions.height, scale);
            return {
                ...result,
                source: regions.current.key,
                spacing: regions.current.relief?.dyMeters ?? null,
                transitioning: morphing || !!regions.previous
            };
        },
        replayRoad: route => replayRoad?.(route) ?? false,
        replayLandscape: code => replayLandscape?.(code) ?? false,
        diagnostics: () => ({ ...status, active, patchBuilds, waterOptics: water?.diagnostics(), flyover: flyover?.stats(), ...cache.stats() }),
        dispose() {
            clearInterval(monitor);
            abort.abort();
            show(false);
            roads?.dispose();
            cityShadow?.dispose();
            banks?.dispose();
            urban?.dispose();
            cover?.dispose();
            rocks?.dispose();
            water?.dispose();
            precipitation?.dispose();
            forest?.dispose();
            shadows.reset();
            group.removeFromParent();
            shader.material.dispose();
        }
    };
}
