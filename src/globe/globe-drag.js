import { Quaternion, Vector3 } from 'three';

// The main world is a unit sphere at the orbit target. Work in camera space
// so screen pixels, not a fixed number of radians, determine each rotation.
export function beginGlobeDrag(camera, rect, x, y, radius = 1, distanceAt) {
    if (rect.width <= 0 || rect.height <= 0 || camera.position.lengthSq() <= radius * radius) return null;
    const initial = camera.quaternion.clone();
    const delta = new Quaternion();
    const anchor = new Vector3();
    const current = new Vector3();

    function surfacePoint(out, clientX, clientY, clampToLimb, eye = camera.position.length()) {
        const projection = camera.projectionMatrix.elements;
        const distance = eye / radius;
        const far = distance * distance - 1;
        let u = ((2 * (clientX - rect.left)) / rect.width - 1 + projection[8]) / projection[0];
        let v = (1 - (2 * (clientY - rect.top)) / rect.height + projection[9]) / projection[5];
        // Intersect (0,0,d) + t (u,v,-1) with the unit sphere. Use the
        // smaller root in rationalized form to avoid cancellation near d=1.
        const radial = far * (u * u + v * v);
        if (radial > 1) {
            if (!clampToLimb) return false;
            u /= Math.sqrt(radial);
            v /= Math.sqrt(radial);
        }
        const t = far / (distance + Math.sqrt(Math.max(0, 1 - radial)));
        out.set(t * u, t * v, distance - t).normalize();
        return true;
    }

    if (!surfacePoint(anchor, x, y, false)) return null;
    return {
        move(clientX, clientY) {
            // A constant clearance changes the camera radius as a slope passes
            // beneath it. Reproject the grabbed point at the new radius before
            // the next frame, so the cursor does not slide over the surface.
            const distance = camera.position.length();
            let eye = distance;
            for (let i = 0; i < 6; i++) {
                surfacePoint(current, clientX, clientY, true, eye);
                delta.setFromUnitVectors(current, anchor);
                camera.quaternion.copy(initial).multiply(delta);
                camera.position.set(0, 0, distance).applyQuaternion(camera.quaternion);
                if (!distanceAt) break;
                const next = distanceAt(camera.position);
                if (next <= radius || Math.abs(eye - next) < 1e-13) break;
                eye = next;
            }
            camera.up.set(0, 1, 0).applyQuaternion(camera.quaternion);
            camera.updateMatrixWorld();
        }
    };
}

// Intercept primary mouse drags only when the initial ray hits ground.
// Use the grabbed point’s actual radius on displaced terrain.
export function bindGlobeDrag(canvas, camera, celestial, draw, click, terrain) {
    const abort = new AbortController();
    const options = { capture: true, signal: abort.signal };
    let grab = null;
    function down(event) {
        if (grab || event.pointerType === 'touch' || event.button !== 0 || !celestial?.worldView) return;
        const { clientX: x, clientY: y, pointerId } = event;
        const drag = beginGlobeDrag(
            camera,
            canvas.getBoundingClientRect(),
            x,
            y,
            terrain?.grabRadius(event),
            terrain?.distanceAt
        );
        if (!drag) return;
        event.stopImmediatePropagation();
        canvas.setPointerCapture(pointerId);
        grab = { pointerId, x, y, drag, moved: false };
        celestial.startDrag();
    }
    function move(event) {
        if (!grab || grab.pointerId !== event.pointerId) return;
        if (!grab.moved && Math.hypot(event.clientX - grab.x, event.clientY - grab.y) < 2) return;
        grab.moved = true;
        canvas.style.cursor = 'grabbing';
        grab.drag.move(event.clientX, event.clientY);
        draw();
    }
    function end(event) {
        if (!grab || (event.pointerId !== undefined && event.pointerId !== grab.pointerId)) return;
        if (event.type === 'pointerup') move(event);
        const { moved, pointerId } = grab;
        grab = null;
        canvas.style.cursor = '';
        if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
        celestial.endDrag(moved);
        if (!moved && event.type === 'pointerup') click(event);
    }
    canvas.addEventListener('pointerdown', down, options);
    canvas.addEventListener('pointermove', move, options);
    canvas.addEventListener('pointerup', end, options);
    canvas.addEventListener('pointercancel', end, options);
    canvas.addEventListener('lostpointercapture', end, options);
    window.addEventListener('blur', end, options);
    return () => abort.abort();
}
