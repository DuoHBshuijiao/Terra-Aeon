import { Vector3, Quaternion, MathUtils, Ray } from 'three';
import { cubeUV } from './globe-cube.js';

const { clamp, degToRad, radToDeg, smoothstep } = MathUtils;
const northPole = new Vector3(0, 1, 0);
const eyeHeight = 1.7;
const wrap = (angle) => ((angle % 360) + 360) % 360;
const ui = (id) => document.getElementById('globe-' + id);
const orbitHint = '滚轮缩放至地表，选择低空飞行或第一人称环顾四周。';
const flightHint = '拖动环顾 · WASD 移动 · Q 降 E 升 · 滚轮调高 · Shift 加速 · Esc 俯瞰';
const walkHint = '拖动环顾 · WASD 行走 · Shift 快走 · E 起飞 · Esc 俯瞰';
const keys = new Set([
    'KeyW',
    'KeyS',
    'KeyA',
    'KeyD',
    'KeyQ',
    'KeyE',
    'ShiftLeft',
    'ShiftRight',
    'ArrowLeft',
    'ArrowRight',
    'ArrowUp',
    'ArrowDown'
]);

// A unit tangent vector is the bearing. Transport it along the great circle
// with the observer. Neither longitude nor Euler angles are integrated.
export function localFrame() {
    const up = new Vector3(1, 0, 0),
        forward = new Vector3(0, 1, 0);
    const east = new Vector3(),
        north = new Vector3(),
        right = new Vector3();
    const axis = new Vector3(),
        change = new Quaternion();
    function compass() {
        east.crossVectors(northPole, up);
        if (east.lengthSq() < 1e-22) east.set(0, 0, -1);
        east.normalize();
        north.crossVectors(up, east);
    }
    function place(normal, look) {
        up.copy(normal).normalize();
        compass();
        forward.copy(look || north).projectOnPlane(up);
        if (forward.lengthSq() < 1e-20) forward.copy(north);
        forward.normalize();
    }
    function turn(degrees) {
        forward.applyAxisAngle(up, -degToRad(degrees)).projectOnPlane(up).normalize();
    }
    function yaw() {
        compass();
        return wrap(radToDeg(Math.atan2(forward.dot(east), forward.dot(north))));
    }
    function step(front, side, radians) {
        right.crossVectors(forward, up);
        axis.copy(forward).multiplyScalar(side).addScaledVector(right, -front);
        if (!radians || !axis.lengthSq()) return;
        change.setFromAxisAngle(axis.normalize(), radians);
        up.applyQuaternion(change).normalize();
        forward.applyQuaternion(change).projectOnPlane(up).normalize();
    }
    return { up, forward, place, turn, yaw, step };
}

// Test the same stitched, morphing triangles the GPU will draw. A bilinear
// height alone can be below the visible diagonal, especially on an 8× ridge.
export function visibleFloor(records, normal, radius) {
    const { face, u, v } = cubeUV(normal.x, normal.y, normal.z);
    const ray = new Ray(),
        a = new Vector3(),
        b = new Vector3(),
        c = new Vector3(),
        hit = new Vector3();
    let top = -Infinity;
    ray.direction.copy(normal).negate();
    for (const { tile, mesh, geometry } of records) {
        const side = 2 ** tile.z;
        if (
            tile.face !== face ||
            Math.abs(u * side - tile.x - 0.5) > 0.50001 ||
            Math.abs(v * side - tile.y - 0.5) > 0.50001
        )
            continue;
        const vertices = geometry.attributes.position,
            indices = geometry.index.array;
        // Local origin close to the patch even on large worlds. Start above
        // its bounding sphere so that packed float32 vertices stay local.
        const start = mesh.position.dot(normal) + geometry.boundingSphere.radius * 2 + 1e-8;
        ray.origin.copy(normal).multiplyScalar(start).sub(mesh.position);
        const end = Math.min(indices.length, geometry.drawRange.count);
        for (let k = 0; k < end; k += 3) {
            a.fromBufferAttribute(vertices, indices[k]);
            b.fromBufferAttribute(vertices, indices[k + 1]);
            c.fromBufferAttribute(vertices, indices[k + 2]);
            if (ray.intersectTriangle(a, b, c, false, hit)) {
                top = Math.max(top, (hit.add(mesh.position).dot(normal) - 1) * radius);
                break;
            }
        }
    }
    return top;
}

// On-demand snapshot of the actual triangle buffers after both patch and
// region morphs. A culled patch has no observation, never fill it with a DEM.
export function inspectSection(records, terrain, spec, points, height, scale) {
    const normal = new Vector3();
    const factor = terrain.radiusKm * 1000 * scale;
    if (!(factor > 0)) return null;
    for (const p of points) {
        const lon = ((spec.x0 + p.x * spec.stepX) / terrain.width - 0.5) * 2 * Math.PI;
        const lat = (0.5 - (spec.y0 + p.y * spec.step) / terrain.height) * Math.PI;
        normal.set(Math.cos(lat) * Math.cos(lon), Math.sin(lat), -Math.cos(lat) * Math.sin(lon));
        p.field = height(normal.x, normal.y, normal.z);
        const z = visibleFloor(records, normal, 1 / scale);
        p.mesh = Number.isFinite(z) ? z : null;
    }
    const hits = points.filter((p) => p.mesh !== null);
    return {
        exaggeration: factor,
        hits: hits.length,
        samples: points.length,
        meshToFieldMax: hits.length ? Math.max(...hits.map((p) => Math.abs(p.mesh - p.field))) : null,
        fieldToSurveyMax: hits.length ? Math.max(...hits.map((p) => Math.abs(p.field - p.actual))) : null
    };
}

export function createFlight({
    camera,
    controls,
    celestial,
    canvas,
    radius,
    signal,
    draw,
    altitude,
    targetHeight,
    setHeight,
    click
}) {
    const frame = localFrame();
    const worldUp = new Vector3(),
        worldForward = new Vector3(),
        look = new Vector3(),
        right = new Vector3();
    const spin = new Quaternion(),
        inverse = new Quaternion();
    const held = new Set(),
        unticked = new Set(),
        taps = new Set();
    const ahead = new Vector3();
    let climb = 0,
        tilting = false;
    const menu = ui('travel'),
        hud = ui('flight-hud');
    const baseFov = camera.fov;
    let mode = 'orbit',
        pitch = -90,
        desiredPitch = -90,
        pointer = null,
        speed = 0,
        multiplier = 1,
        moved = false;
    let headingChanged = false;
    const active = () => mode !== 'orbit';
    const on = (el, ev, fn, options = {}) => el.addEventListener(ev, fn, { signal, ...options });
    function resetInput() {
        if (pointer || held.size || speed) draw();
        held.clear();
        unticked.clear();
        taps.clear();
        climb = 0;
        speed = 0;
        if (pointer && canvas.hasPointerCapture(pointer.id)) canvas.releasePointerCapture(pointer.id);
        pointer = null;
        canvas.style.cursor = active() ? 'grab' : '';
    }
    function sync() {
        hud.hidden = ui('flight-options').hidden = !active();
        menu.querySelectorAll('[data-travel]').forEach((b) =>
            b.setAttribute('aria-pressed', String(b.dataset.travel === mode))
        );
        ui('gesture-hint').textContent = active() ? (mode === 'walk' ? walkHint : flightHint) : orbitHint;
        ui('flight-mode').textContent = mode === 'walk' ? '第一人称' : '低空飞行';
        canvas.style.cursor = active() ? 'grab' : '';
        const hint = document.querySelector('.globe-gesture-note');
        if (hint) hint.textContent = active() ? '拖动环顾 · WASD 移动 · Esc 俯瞰' : '拖动旋转 · 滚轮或双指缩放';
    }
    function focus() {
        document.getElementById('globe').focus({ preventScroll: true });
    }
    function exit(reframe = false) {
        if (!active()) return;
        mode = 'orbit';
        resetInput();
        controls.enabled = true;
        camera.fov = baseFov;
        camera.updateProjectionMatrix();
        if (!reframe) {
            camera.up.copy(frame.forward).applyQuaternion(celestial.spin.getWorldQuaternion(spin));
            camera.lookAt(0, 0, 0);
            setHeight(Math.max(2, altitude()));
        }
        celestial.setExploring(false, moved && !reframe);
        sync();
        draw();
    }
    function enter(next) {
        if (next === 'orbit') return exit();
        if (!celestial.worldView || !['walk', 'fly'].includes(next)) return;
        if (!active()) {
            celestial.spin.getWorldQuaternion(inverse).invert();
            frame.place(
                worldUp.copy(camera.position).applyQuaternion(inverse),
                worldForward.set(0, 1, 0).applyQuaternion(camera.quaternion).applyQuaternion(inverse)
            );
            pitch = -90;
            moved = headingChanged = false;
            controls.enabled = false;
            celestial.setExploring(true);
        }
        mode = next;
        desiredPitch = mode === 'walk' ? -6 : -23;
        const h = altitude();
        setHeight(mode === 'walk' ? eyeHeight : h < 6 ? 80 : Math.min(h, 450));
        sync();
        focus();
        draw();
    }
    function flyAt(h) {
        if (mode === 'walk') {
            mode = 'fly';
            sync();
        }
        setHeight(Math.max(eyeHeight, h));
    }
    function steer(delta, tilt) {
        frame.turn(delta);
        desiredPitch = clamp(tilt, -90, 90);
        headingChanged = true;
        draw();
    }
    function locate() {
        if (!active() || !celestial.fixedSite) return;
        const lon = degToRad(celestial.fixedSite.lon),
            lat = degToRad(celestial.fixedSite.lat);
        const yaw = frame.yaw();
        frame.place(worldUp.set(Math.cos(lat) * Math.cos(lon), Math.sin(lat), -Math.cos(lat) * Math.sin(lon)));
        frame.turn(yaw);
        moved = false;
        resetInput();
        draw();
    }
    on(menu, 'click', (e) => {
        const m = e.target.closest('[data-travel]')?.dataset.travel;
        if (m) enter(m);
    });
    on(ui('flight-exit'), 'click', () => exit());
    for (const id of ['focus', 'scale']) on(ui(id), 'change', () => exit(true), { capture: true });
    for (const id of ['reset', 'show-moons']) on(ui(id), 'click', () => exit(true), { capture: true });
    on(ui('locate'), 'submit', locate);
    on(ui('mode'), 'change', locate);
    on(ui('bearing'), 'input', (e) => steer(e.target.valueAsNumber - frame.yaw(), desiredPitch));
    on(ui('pitch'), 'input', (e) => steer(0, e.target.valueAsNumber));
    on(ui('throttle'), 'input', (e) => {
        multiplier = 2 ** e.target.valueAsNumber;
        ui('throttle-value').textContent = multiplier + '×';
        draw();
    });
    on(
        window,
        'keydown',
        (e) => {
            if (
                !active() ||
                e.metaKey ||
                e.ctrlKey ||
                e.altKey ||
                (e.code !== 'Escape' &&
                    (e.target?.matches?.('input:not([type=range]),select,textarea,[contenteditable=true]') ||
                        (e.code.startsWith('Arrow') && e.target?.matches?.('input[type=range]'))))
            )
                return;
            if (e.code === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                exit();
            } else if (keys.has(e.code)) {
                e.preventDefault();
                if (mode === 'walk' && e.code === 'KeyE') flyAt(eyeHeight + 2);
                if (!held.has(e.code)) unticked.add(e.code);
                held.add(e.code);
                draw();
            }
        },
        { capture: true }
    );
    // A tap can start and end between two expensive frames. Consume it
    // once before releasing the key, without restarting on key repeat.
    on(window, 'keyup', (e) => {
        if (!held.has(e.code)) return;
        if (unticked.has(e.code)) taps.add(e.code);
        else held.delete(e.code);
        draw();
    });
    on(window, 'blur', resetInput);
    on(document, 'visibilitychange', resetInput);
    on(
        canvas,
        'pointerdown',
        (e) => {
            if (!active()) return;
            e.stopImmediatePropagation();
            if (pointer || e.button !== 0) return;
            focus();
            pointer = { id: e.pointerId, x: e.clientX, y: e.clientY, drag: false };
            canvas.setPointerCapture(e.pointerId);
            canvas.style.cursor = 'grabbing';
        },
        { capture: true }
    );
    function drag(e) {
        if (!pointer || e.pointerId !== pointer.id) return;
        const dx = e.clientX - pointer.x,
            dy = e.clientY - pointer.y;
        if (!pointer.drag && Math.hypot(dx, dy) < 2) return;
        pointer.drag = true;
        const k = (camera.fov / Math.max(1, canvas.clientHeight)) * 1.55;
        steer(dx * k, desiredPitch - dy * k);
        pointer.x = e.clientX;
        pointer.y = e.clientY;
    }
    on(canvas, 'pointermove', drag, { capture: true });
    function end(e) {
        if (!pointer || e.pointerId !== pointer.id) return;
        e.stopImmediatePropagation();
        if (e.type === 'pointerup') drag(e);
        const picked = !pointer.drag && e.type === 'pointerup';
        pointer = null;
        canvas.style.cursor = 'grab';
        if (picked) click?.(e);
        draw();
    }
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) on(canvas, ev, end, { capture: true });
    function axis(positive, negative) {
        return Number(held.has(positive)) - Number(held.has(negative));
    }
    function tick(dt, ready) {
        const h = altitude();
        const turn = axis('ArrowRight', 'ArrowLeft'),
            tilt = axis('ArrowUp', 'ArrowDown');
        if (turn || tilt) steer(turn * dt * 70, desiredPitch + tilt * dt * 55);
        const front = axis('KeyW', 'KeyS'),
            side = axis('KeyD', 'KeyA');
        const vertical = mode === 'fly' ? axis('KeyE', 'KeyQ') : 0;
        const boost = held.has('ShiftLeft') || held.has('ShiftRight') ? 3 : 1;
        const cruise = mode === 'walk' ? 1.65 : clamp(6 + h * 0.19, 6, 1000000);
        const limit = mode === 'walk' ? 6 : Math.max(9, h * 0.85);
        const pace = Math.min(cruise * multiplier * boost, limit, ready ? Infinity : Math.max(1.6, h * 0.09));
        if (vertical) {
            const from = climb === vertical ? targetHeight() : h;
            flyAt(from + vertical * dt * Math.max(6, from * 1.6) * boost);
        }
        climb = vertical;
        speed = front || side ? pace : 0;
        if (speed) {
            frame.step(front, side, (speed * dt) / radius);
            moved = true;
            // Lead by about half a second. Limit it to twelve samples,
            // leaving ample overlap when slowing down or reversing.
            ahead
                .crossVectors(frame.forward, frame.up)
                .multiplyScalar(side)
                .addScaledVector(frame.forward, front)
                .normalize();
            ahead
                .multiplyScalar(Math.min(0.55 * speed, 12 * Math.max(1, h / 88)) / radius)
                .add(frame.up)
                .normalize();
        } else ahead.copy(frame.up);
        for (const key of taps) held.delete(key);
        unticked.clear();
        taps.clear();
        const auto = headingChanged ? 0 : smoothstep(Math.log(Math.max(1, h)), Math.log(1000), Math.log(radius * 0.8));
        const goal = desiredPitch + (-90 - desiredPitch) * auto;
        pitch = MathUtils.lerp(pitch, goal, 1 - Math.exp(-dt * 14));
        if (Math.abs(pitch - goal) < 0.015) pitch = goal;
        camera.fov =
            baseFov +
            (62 - baseFov) * (1 - smoothstep(Math.log(Math.max(1, h)), Math.log(1800), Math.log(radius * 0.15)));
        tilting = pitch !== goal;
        if (speed || vertical || turn || tilt || tilting) draw();
    }
    function point(q) {
        worldUp.copy(frame.up).applyQuaternion(q);
        worldForward.copy(frame.forward).applyQuaternion(q);
        right.crossVectors(worldForward, worldUp);
        look.copy(worldForward).applyAxisAngle(right, degToRad(pitch));
        camera.up.crossVectors(right, look).normalize();
        camera.lookAt(look.add(camera.position));
    }
    function readout(metres) {
        const bearing = Math.round(frame.yaw()) % 360,
            angle = Math.round(pitch);
        const str = (m) => (m >= 1000 ? (m / 1000).toFixed(1) + ' km' : m.toFixed(m < 10 ? 1 : 0) + ' m');
        const set = (id, text) => {
            const el = ui(id);
            if (el.textContent !== text) el.textContent = text;
        };
        if (document.activeElement !== ui('bearing')) ui('bearing').value = bearing;
        if (document.activeElement !== ui('pitch')) ui('pitch').value = angle;
        set('bearing-value', bearing + '°');
        set('pitch-value', angle + '°');
        const lat = radToDeg(Math.asin(clamp(frame.up.y, -1, 1))),
            lon = radToDeg(Math.atan2(-frame.up.z, frame.up.x));
        set(
            'flight-position',
            Math.abs(lat).toFixed(4) +
                '°' +
                (lat < 0 ? 'S' : 'N') +
                '  ' +
                Math.abs(lon).toFixed(4) +
                '°' +
                (lon < 0 ? 'W' : 'E')
        );
        set(
            'flight-motion',
            String(bearing).padStart(3, '0') + '° · 离地 ' + str(metres) + ' · ' + speed.toFixed(1) + ' m/s'
        );
    }
    sync();
    return {
        get adjusting() {
            return !!pointer || speed > 0 || held.size > 0 || tilting;
        },
        get active() {
            return active();
        },
        ahead,
        get up() {
            return frame.up;
        },
        get minimum() {
            return active() ? eyeHeight : 2;
        },
        tick,
        point,
        exit,
        resetInput,
        readout,
        flyAt,
        track(start, north, rightward, step) {
            worldUp
                .copy(start)
                .addScaledVector(north, step.along / radius)
                .addScaledVector(rightward, step.across / radius)
                .normalize();
            frame.place(worldUp, north);
            frame.turn(step.turn);
            speed = step.speed;
            moved = headingChanged = true;
            pitch = desiredPitch = step.pitch;
            ahead
                .copy(frame.up)
                .addScaledVector(frame.forward, Math.min(speed * 0.45, 30) / radius)
                .normalize();
            flyAt(step.height);
        },
        endTrack() {
            speed = 0;
            ahead.copy(frame.up);
        },
        visit(lon, lat, height, bearing = 0, tilt = -80) {
            celestial.locate(lon, lat);
            if (celestial.fixedSite?.lon !== lon || celestial.fixedSite.lat !== lat) return;
            enter('fly');
            locate();
            steer(bearing - frame.yaw(), tilt);
            setHeight(height);
        },
        diagnostics: () => ({ mode, bearing: frame.yaw(), pitch, speed, multiplier })
    };
}
