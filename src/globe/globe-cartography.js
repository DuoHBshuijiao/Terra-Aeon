import * as THREE from 'three';

import { coastVersion } from './globe-coast.js';

const tau = Math.PI * 2;
const rad = Math.PI / 180;
const clamp = THREE.MathUtils.clamp;

// Both projections consume the same north-up MapView canvas. Keep it in
// native grid coordinates so tiles, antimeridian copies and label layout
// are resolved by the editor, before resampling into either projection.
export function planMapView(map, view, width, height, flat, limit = 3072, town = null) {
    const { W, H } = map;
    const fitScale = map.fitScale();
    const base = Math.min(2048, limit, map.texDataKey === map.texKey && map.tex ? map.tex.width : 2048);
    const overview = {
        cx: W / 2,
        cy: H / 2,
        spanW: W,
        spanH: H,
        ow: base,
        oh: Math.round((base * H) / W),
        logicalW: W * fitScale,
        logicalH: H * fitScale,
        fitScale
    };
    if (!view || !(width > 0 && height > 0 && view.span > 0)) return { overview };
    const phi = clamp(view.lat, -90, 90) * rad;
    const cos = Math.max(0.086, Math.cos(phi));
    const minimum = ((height / map.maxScale()) * tau) / W;
    const span = town ? view.span : Math.max(view.span, minimum);
    const scale = (height * tau) / (span * W);
    if (scale * W <= base * 1.03 && scale <= fitScale * 1.25) return { overview };
    const half = span * (flat ? 0.58 : 0.68);
    const y = Math.asinh(Math.tan(phi));
    const north = flat ? Math.atan(Math.sinh(y + half / cos)) : Math.min(Math.PI / 2, phi + half);
    const south = flat ? Math.atan(Math.sinh(y - half / cos)) : Math.max(-Math.PI / 2, phi - half);
    const lonScale = flat ? cos : Math.max(0.001, Math.cos(Math.max(Math.abs(north), Math.abs(south))));
    const spanW = W * Math.min(1, (2 * half * width) / height / lonScale / tau);
    const spanH = (H * (north - south)) / Math.PI;
    // TownView draws in metres and accepts independent X/Y scales. Allocate
    // square *ground* pixels for streets. Otherwise at 80° N a 16:9 view
    // spends the texture budget on longitude and has only ~300 rows left.
    const streets = town && view.span < minimum;
    const rasterW = streets ? (spanW * town.frame.metresX) / town.frame.metresY : spanW;
    const density = Math.min(scale, limit / Math.max(rasterW, spanH), Math.sqrt(4200000 / (rasterW * spanH)));
    const ow = Math.max(2, Math.round(rasterW * density));
    const oh = Math.max(2, Math.round(spanH * density));
    const sampledH = streets ? spanH : (spanW * oh) / ow;
    const detail = {
        cx: spanW === W ? W / 2 : W * THREE.MathUtils.euclideanModulo(view.lon / 360 + 0.5, 1),
        cy: H * (0.5 - (north + south) / tau),
        spanW,
        spanH: sampledH,
        ow,
        oh,
        logicalW: spanW * scale,
        logicalH: sampledH * scale,
        fitScale
    };
    if (streets) {
        const frame = town.frame;
        const dx = detail.cx - frame.originX;
        const townX = (dx - W * Math.round(dx / W)) * frame.metresX;
        const townY = (detail.cy - frame.originY) * frame.metresY;
        if (
            Math.abs(townX) + (spanW * frame.metresX) / 2 > frame.half ||
            Math.abs(townY) + (detail.spanH * frame.metresY) / 2 > frame.half
        )
            return planMapView(map, view, width, height, flat, limit);
        Object.assign(detail, { town: town.id, townX, townY });
    }
    return { overview, detail };
}

// Offsets for a street view can be thousands of times smaller than the
// precision of an absolute float UV. Both projections supply local offsets.
export const cartographyGLSL = `
    uniform vec4 chartBounds;
    vec3 chartColor(sampler2D chart,vec3 base,vec2 delta) {
        if (chartBounds.z <= 0.) return base;
        vec2 dx = dFdx(delta), dy = dFdy(delta);
        dx.x -= round(dx.x);
        dy.x -= round(dy.x);
        delta.x -= floor(delta.x+.5);
        vec2 p = .5 + delta*chartBounds.zw;
        vec2 edge = min(p,1.-p);
        float fade = smoothstep(0.,.026, min(chartBounds.z <= 1. ? 1. : edge.x,edge.y));
        if (fade <= 0.) return base;
        return mix(base,textureGrad(chart,p,dx*chartBounds.zw,dy*chartBounds.zw).rgb,fade);
    }`;

// Rotate the camera and its origin into the chart's east, north, up frame
// in double precision. The two small tangential offsets survive even when
// the camera is just a few metres above a rotating planet.
export function createChartFrame() {
    const fromEye = new THREE.Matrix4();
    const latitude = new THREE.Vector2();
    const inverseSpin = new THREE.Matrix4();
    return {
        uniforms: { chartFromEye: { value: fromEye }, chartLatitude: { value: latitude } },
        update(bounds, spin, camera) {
            const lon = (bounds.x - 0.5) * tau;
            const lat = (bounds.y - 0.5) * Math.PI;
            const a = Math.cos(lon),
                b = Math.sin(lon);
            const c = Math.cos(lat),
                s = Math.sin(lat);
            latitude.set(c, s);
            fromEye.set(
                -b, 0, -a, 0,
                -s * a, c, s * b, 0,
                c * a, s, -c * b, 0,
                0, 0, 0, 1
            );
            fromEye.multiply(inverseSpin.copy(spin.matrixWorld).invert()).multiply(camera.matrixWorld);
        }
    };
}

export const globeChartGLSL = `
    uniform mat4 chartFromEye;
    uniform vec2 chartLatitude;
    vec2 globeChartDelta(vec3 eyePoint, vec2 uv) {
        if (chartBounds.z <= 16. || chartBounds.w <= 16.) return uv-chartBounds.xy;
        vec3 p = (chartFromEye * vec4(eyePoint,1.)).xyz;
        float c = chartLatitude.x, s = chartLatitude.y;
        float along = c*p.z-s*p.y;
        float parallel = length(vec2(along,p.x));
        // parallel - along, rationalised to preserve small differences.
        float bend = along > 0. ? p.x*p.x/max(1.e-15,parallel+along) : parallel-along;
        return vec2(atan(p.x,along), atan(p.y-s*bend,p.z+c*bend)) / vec2(6.28318530718,3.14159265359);
    }`;

function release(texture) {
    if (!texture) return;
    texture.dispose();
    texture.image.width = texture.image.height = 0;
}

export function createCartography({ app, terrain, settlements, draw, report, limit, anisotropy }) {
    const layer = { overview: null, detail: null, bounds: new THREE.Vector4(0, 0, 0, 0) };
    let state,
        timer,
        busy = false,
        disposed = false,
        serial = 0;
    const renderIds = new Set();
    function cancelJobs() {
        for (const id of renderIds) app.cancelRender(id);
        renderIds.clear();
    }
    function clearDetail() {
        release(layer.detail);
        layer.detail = null;
        layer.bounds.set(0, 0, 0, 0);
    }
    function reset() {
        cancelJobs();
        clearTimeout(timer);
        timer = undefined;
        state = null;
        release(layer.overview);
        layer.overview = null;
        clearDetail();
    }
    function fingerprint(map) {
        return JSON.stringify([map.rasterKeyFor(app.aux, false), app.season, app.aux, app.sx, app.placeRevision, terrain && coastVersion(terrain), settlements?.city?.id]);
    }
    function schedule(ms) {
        clearTimeout(timer);
        if (state && !disposed) timer = setTimeout(render, ms);
    }
    function publish(slot, canvas, repeat) {
        const texture = new THREE.CanvasTexture(canvas);
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.anisotropy = Math.min(8, anisotropy);
        if (repeat) texture.wrapS = THREE.RepeatWrapping;
        release(layer[slot]);
        layer[slot] = texture;
    }
    async function render() {
        timer = undefined;
        const request = state;
        if (!request || busy || disposed) return;
        const { map, world, key, id, plan } = request;
        const slot = layer.overview ? 'detail' : 'overview';
        let opts = plan[slot];
        if (!opts || (slot === 'detail' && request.ready)) return;
        if (map.exportPins) return schedule(100);
        // Let the normal overview request finish first, avoiding a second
        // global batch of worker tiles while the topic is being switched.
        const hasBase = !map.surfaceEnabled && map.texKey === map.rasterKeyFor(app.aux, false) && map.backdrop();
        const previewOnly = !!hasBase && (slot === 'overview' || !request.preview);
        if (!previewOnly && map.textureRequest) return schedule(80);
        busy = true;
        const checkCancelled = () => {
            if (
                !state ||
                state.id !== id ||
                (slot === 'detail' && state !== request) ||
                app.data !== world ||
                fingerprint(map) !== key
            )
                throw new DOMException('视野已切换', 'AbortError');
        };
        // Publish at most one intermediate snapshot per second. Each snapshot
        // is a synchronous cache read plus the normal symbol pass, never a
        // second fetch. A later view or a finished full pass always wins.
        let nextPreview = performance.now() + 1000;
        function updateProgress(fraction, label) {
            if (previewOnly || state !== request || fraction > 0.72) return;
            report(label);
            const now = performance.now();
            if (slot !== 'detail' || !hasBase || !request.preview || now < nextPreview || fraction >= 0.69) return;
            nextPreview = now + 1000;
            map.renderViewportExport({ ...opts, aux: {}, planetView: true, previewOnly: true, checkCancelled })
                .then(({ canvas }) => {
                    if (state !== request || request.ready || request.failed) {
                        canvas.width = canvas.height = 0;
                        return;
                    }
                    publish('detail', canvas, opts.spanW === map.W);
                    draw();
                })
                .catch((error) => {
                    if (error.name !== 'AbortError') console.warn('地图预览失败', error);
                });
        }
        let canvas;
        try {
            checkCancelled();
            const streets = opts.town !== undefined && settlements?.streetMap?.(opts);
            if (opts.town !== undefined && !streets) {
                // MapView assumes square grid pixels and its own zoom cap.
                // Never send it the town's metre-based, anisotropic window.
                opts = plan.detail = request.fallback;
                if (!opts) {
                    clearDetail();
                    draw();
                    return;
                }
            }
            const result = streets ? { canvas: streets, stats: { town: opts.town } } : await map.renderViewportExport({
                ...opts,
                aux: {},
                planetView: true,
                previewOnly,
                checkCancelled,
                onRenderId: (id) => renderIds.add(id),
                onProgress: updateProgress
            });
            canvas = result.canvas;
            checkCancelled();
            publish(slot, canvas, opts.spanW === map.W);
            canvas = null;
            if (slot === 'detail') {
                layer.bounds.set(opts.cx / map.W, 1 - opts.cy / map.H, map.W / opts.spanW, map.H / opts.spanH);
                request.preview = true;
                request.ready = !!streets || !previewOnly || map.exportTileZoom((opts.ow / opts.spanW) * map.W, true) === 0;
            }
            if (slot === 'overview') state.base = hasBase;
            state.stats = result.stats;
            report('');
            draw();
        } catch (error) {
            if (error.name !== 'AbortError' && state === request) {
                request.failed = true;
                console.warn('地图合成失败', error);
                report('专题制图失败，请重新选择专题');
            }
        } finally {
            if (canvas) canvas.width = canvas.height = 0;
            renderIds.clear();
            busy = false;
            if (state && !state.failed && (!layer.overview || (state.plan.detail && !state.ready))) schedule(110);
        }
    }
    function update(topic, view, width, height, flat) {
        const map = app?.map;
        if (!topic || disposed || !map?.d || app.topic() !== topic) {
            if (state) reset();
            return;
        }
        const key = fingerprint(map);
        if (state?.world !== app.data || state.key !== key || (state.base && state.base !== map.backdrop())) {
            reset();
            state = { key, topic, map, world: app.data, id: ++serial };
            report('正在生成' + app.topicName(topic) + '…');
        }
        const town = topic === 'terrain' || topic === 'compo' ? settlements?.city : null;
        const plan = planMapView(map, view, width, height, flat, limit, town);
        const signature = JSON.stringify(plan.detail, (_k, v) => (typeof v === 'number' ? +v.toFixed(5) : v));
        if (state.plan && state.signature === signature) return;
        const fallback = plan.detail?.town !== undefined ? planMapView(map, view, width, height, flat, limit).detail : null;
        if (layer.overview) {
            cancelJobs();
            report('');
        }
        state = { ...state, plan, fallback, signature, preview: false, ready: false, failed: false };
        if (!plan.detail) clearDetail();
        if (!layer.overview) {
            if (!busy && !timer) schedule(0);
        } else if (plan.detail) schedule(125);
    }
    return Object.assign(layer, {
        update,
        reset,
        changed: () =>
            !!state &&
            (state.world !== app.data ||
                fingerprint(state.map) !== state.key ||
                (state.base && state.base !== state.map.backdrop())),
        dispose() {
            disposed = true;
            reset();
        },
        diagnostics: () => ({
            topic: state?.topic,
            overview: !!layer.overview,
            detail: !!layer.detail,
            ready: !!layer.overview && (!state?.plan.detail || state.ready),
            busy,
            failed: state?.failed,
            stats: state?.stats
        })
    });
}
