import * as THREE from 'three';
import { cartographyGLSL } from './globe-cartography.js';

const rad = Math.PI / 180;
const tau = 2 * Math.PI;
const clampY = (y) => Math.max(-Math.PI, Math.min(Math.PI, y));
const latitude = (y) => Math.atan(Math.sinh(y));
const maxLatitude = latitude(Math.PI);
const wrap = (x) => x - tau * Math.floor((x + Math.PI) / tau);

// Center and pointer math stay in doubles. Only the final display uses
// floats to sample the shared atlas and its current view.
export function createMercator({ renderer, draw }) {
    const canvas = renderer.domElement;
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 2);
    const geometry = new THREE.PlaneGeometry(2, 2);
    const center = new THREE.Vector2();
    const extent = new THREE.Vector2();
    const material = new THREE.ShaderMaterial({
        uniforms: {
            atlas: { value: null },
            chart: { value: null },
            chartBounds: { value: new THREE.Vector4() },
            chartAnchor: { value: new THREE.Vector4() },
            center: { value: center },
            extent: { value: extent }
        },
        depthTest: false,
        depthWrite: false,
        vertexShader: `
            varying vec2 screen;
            void main() {
                screen = position.xy * .5;
                gl_Position = vec4(position.xy, 0., 1.);
            }`,
        fragmentShader: `
            ${cartographyGLSL}
            uniform sampler2D atlas, chart;
            uniform vec2 center, extent;
            uniform vec4 chartAnchor;
            varying vec2 screen;
            void main() {
                const float pi = 3.141592653589793;
                vec2 offset = screen * extent;
                vec2 p = center + offset;
                // Mountain and topic bitmaps share the globe UV convention:
                // north is v=1. RepeatWrapping keeps mip derivatives smooth
                // across the date line, unlike fract() on the longitude.
                float v = (2. / pi) * atan(exp(clamp(p.y, -pi, pi)));
                vec2 uvMap = vec2(.5 + p.x / (2. * pi), v);
                vec4 color = texture2D(atlas, uvMap);
                vec2 delta = uvMap - chartBounds.xy;
                if (extent.y < .125) {
                    // Expand atan(sinh(y)) about the camera. Subtracting two
                    // absolute float UVs here quantises streets into metre
                    // blocks. For |dy| < 1/16 the cubic error is < .03 px
                    // on a 2160-line display, including at high latitudes.
                    float t = offset.y, s = chartAnchor.w;
                    float dLat = t*chartAnchor.z*(1.-.5*s*t+(2.*s*s-1.)*t*t/6.);
                    delta = chartAnchor.xy + vec2(offset.x/(2.*pi),dLat/pi);
                }
                color.rgb = chartColor(chart,color.rgb,delta);
                gl_FragColor = abs(p.y) <= pi ? color : vec4(.003, .006, .012, 1.);
                #include <colorspace_fragment>
            }`
    });
    const plane = new THREE.Mesh(geometry, material);
    plane.frustumCulled = false;
    scene.add(plane);
    let active = false,
        disposed = false,
        drag = null,
        cursor = '';
    let height = tau;
    const controller = new AbortController();
    const rect = () => canvas.getBoundingClientRect();
    const aspect = (box) => (box.width > 0 && box.height > 0 ? box.width / box.height : 1);
    const fitHeight = () => tau / Math.min(1, aspect(rect()));
    function finishDrag() {
        if (!drag) return;
        const { id } = drag;
        drag = null;
        if (canvas.hasPointerCapture?.(id)) canvas.releasePointerCapture(id);
        canvas.style.cursor = 'grab';
    }
    function reposition(x, y, next) {
        center.set(wrap(x), clampY(y));
        height = next;
        draw();
    }
    function enter({ lon = 0, lat = 0, span } = {}) {
        if (disposed) return;
        if (!active) cursor = canvas.style.cursor;
        active = true;
        finishDrag();
        canvas.style.cursor = 'grab';
        const phi = THREE.MathUtils.clamp(Number.isFinite(lat) ? lat * rad : 0, -maxLatitude, maxLatitude);
        // Mercator's local magnification is sec(phi). Do not constrain the
        // center by the viewport edges; that shifts high-latitude sites.
        const next = Number.isFinite(span) && span > 0 ? span / Math.cos(phi) : fitHeight();
        reposition(Number.isFinite(lon) ? lon * rad : 0, Math.asinh(Math.tan(phi)), next);
    }
    function view() {
        const phi = latitude(center.y);
        return { lon: center.x / rad, lat: phi / rad, span: height * Math.cos(phi) };
    }
    function scaleBy(factor, e) {
        const box = rect();
        if (box.height <= 0 || box.width <= 0) return;
        const x = e ? (e.clientX - box.left - box.width / 2) / box.height : 0;
        const y = e ? (box.top + box.height / 2 - e.clientY) / box.height : 0;
        const next = THREE.MathUtils.clamp(height * factor, Math.min(height, 1e-9), Math.max(height, fitHeight()));
        finishDrag();
        reposition(center.x + (height - next) * x, center.y + (height - next) * y, next);
    }
    function zoom(direction) {
        if (!active) return;
        if (direction === 'fit') {
            finishDrag();
            reposition(0, 0, fitHeight());
        } else if (direction === 'in' || direction === 'out') scaleBy(direction === 'in' ? 0.5 : 2);
    }
    function move(e) {
        if (!drag || e.pointerId !== drag.id) return;
        reposition(drag.x - (e.clientX - drag.left) * drag.unit, drag.y + (e.clientY - drag.top) * drag.unit, height);
    }
    // Register before OrbitControls and the terrain pick/flight handlers.
    // Inactive mode leaves both event propagation and cursor untouched.
    function listen(name, handle) {
        canvas.addEventListener(
            name,
            (e) => {
                if (!active) return;
                e.stopImmediatePropagation();
                if (e.cancelable) e.preventDefault();
                handle?.(e);
            },
            { capture: true, passive: false, signal: controller.signal }
        );
    }
    listen('pointerdown', (e) => {
        const { height: pixels } = rect();
        if (drag || e.button !== 0 || !(pixels > 0)) return;
        drag = { id: e.pointerId, x: center.x, y: center.y, left: e.clientX, top: e.clientY, unit: height / pixels };
        if (e.isTrusted) canvas.setPointerCapture(e.pointerId);
        canvas.style.cursor = 'grabbing';
    });
    listen('pointermove', move);
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'])
        listen(name, (e) => {
            if (drag?.id !== e.pointerId) return;
            if (name === 'pointerup') move(e);
            finishDrag();
        });
    listen('wheel', (e) => {
        const units = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? rect().height : 1;
        scaleBy(Math.exp(THREE.MathUtils.clamp(e.deltaY * units * 0.0025, -2, 2)), e);
    });
    listen('dblclick', (e) => scaleBy(e.shiftKey ? 2 : 0.5, e));
    listen('click');
    listen('contextmenu');
    canvas.ownerDocument?.defaultView?.addEventListener('blur', finishDrag, { signal: controller.signal });
    function render(texture, layer) {
        if (!active || !texture) return;
        extent.set(height * aspect(rect()), height);
        material.uniforms.atlas.value = texture;
        material.uniforms.chart.value = layer?.detail ?? null;
        if (layer) {
            const bounds = layer.bounds;
            material.uniforms.chartBounds.value.copy(bounds);
            // The chart may still be from the previous frame while dragging.
            // Wrap before conversion to floats, including date-line crossings.
            const phi = latitude(center.y);
            material.uniforms.chartAnchor.value.set(
                wrap(center.x - (bounds.x - 0.5) * tau) / tau,
                phi / Math.PI - (bounds.y - 0.5),
                Math.cos(phi),
                Math.sin(phi)
            );
        } else material.uniforms.chartBounds.value.set(0, 0, 0, 0);
        renderer.render(scene, camera);
    }
    function leave() {
        if (!active) return;
        finishDrag();
        active = false;
        canvas.style.cursor = cursor;
        material.uniforms.atlas.value = material.uniforms.chart.value = null;
        draw();
    }
    function dispose() {
        if (disposed) return;
        disposed = true;
        leave();
        controller.abort();
        geometry.dispose();
        material.dispose();
    }
    return {
        enter,
        view,
        render,
        leave,
        dispose,
        zoom,
        get active() {
            return active;
        }
    };
}
