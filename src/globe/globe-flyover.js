import { Vector3 } from 'three';

const duration = 30000;
const rad = Math.PI / 180;

// Analytic offsets in a tangent frame. Sampling the path on a faster GPU
// must not extend the route or move the valley turn to a different place.
export function valleyTrack(elapsed) {
    const t = Math.max(0, Math.min(1, elapsed / duration));
    const phase = 2 * Math.PI * t;
    const near = (1 - Math.cos(phase)) * 0.5;
    const drift = (185 * 2 * Math.PI * Math.sin(phase)) / 30;
    const v = 83 - 31 * near;
    return {
        along: 67.5 * 30 * t + (15.5 * 30 * Math.sin(phase)) / (2 * Math.PI),
        across: 185 * (1 - Math.cos(phase)),
        turn: Math.atan2(drift, v) / rad,
        height: 52 + 398 * (1 - near) ** 2,
        pitch: -13 + 12 * near - 3 * Math.sin(phase),
        speed: Math.hypot(v, drift)
    };
}

// G approaches the headland from offshore, climbs the ridge and settles
// at eye height. Integrated horizontal speeds give a tangent-continuous
// turn, and the last few seconds leave time to see the moving ground cover.
export function headlandTrack(elapsed) {
    const t = Math.max(0, Math.min(60, elapsed / 1000));
    const x = t / 60;
    const along = 1860 * (1 - (1 - x) ** 2 * (1 + 1.44 * x));
    const across = 1220 * (1 - (1 - x) ** 3);
    const forward = 31 * (0.56 + 4.32 * x);
    const lateral = 61 * (1 - x);
    const ease = (a, b) => {
        const f = Math.max(0, Math.min(1, (t - a) / (b - a)));
        return f * f * (3 - 2 * f);
    };
    const rise = ease(3, 22), fall = ease(22, 48), land = ease(44, 59);
    return {
        along,
        across,
        turn: Math.atan2(lateral, forward) / rad - 31 * (1 - ease(4, 17)) + 39 * ease(19, 37),
        height: 1.7 + 24 * (1 - land) + 14 * (1 - rise) + 145 * (rise - fall),
        pitch: -19 - 10 * rise + 19 * fall - 8 * land,
        speed: (1 - x) * Math.hypot(forward, lateral)
    };
}

// Fixed benchmarks for seed 111, res 1088. A/B still replay the recorded
// road polylines. E has two independent 30 s legs rather than a teleport.
export function landscapeRoute(code, radius) {
    if (!Number.isFinite(radius) || radius <= 0) return null;
    if (code === 'G') {
        const lat = 5.170243566 - 790 / (radius * rad);
        const lon = 156.142555147 + 340 / (radius * rad * Math.cos(lat * rad));
        return { code, lat, lon, bearing: 270, sample: headlandTrack, duration: 60000 };
    }
    if (code === 'C') return { code, lat: 5.15194, lon: 162.30558, bearing: 225, sample: valleyTrack };
    const routes = {
        D: [-16.350245, 129.823881, 292.5, 2150, 780, 180],
        E1: [46.47831243627, -135.50378070158, 0, 2450, 480, 65],
        E2: [24.52543764, -97.11397059, 180, 2020, 430, 90],
        F: [40.1713 + Math.atan(2500 / radius) / rad, 32.107, 180, 2500, 8000, 5]
    };
    if (!Object.hasOwn(routes, code)) return null;
    const [lat, lon, bearing, length, high, low] = routes[code];
    function sample(elapsed) {
        const t = Math.max(0, Math.min(1, elapsed / duration));
        const descent = code === 'F';
        const phase = (1 - Math.cos(Math.PI * t)) / 2;
        const weight = descent ? 1 - (1 - t) ** 4 : phase;
        return {
            along: length * (descent ? 1 - (1 - t) ** 2 : t),
            across: 0,
            turn: 0,
            height: low + (high - low) * (1 - weight),
            pitch: descent ? -72 + 62 * phase : -25 + 14 * phase,
            speed: (length / 30) * (descent ? 2 * (1 - t) : 1)
        };
    }
    return { lat, lon, bearing, length, sample, code };
}

export function flightSummary(times) {
    if (!times.length) return null;
    const sorted = [...times].sort((a, b) => b - a);
    const tail = Math.ceil(times.length / 100);
    const sum = (a, b) => a + b;
    const ms = sorted.reduce(sum, 0);
    return {
        frames: times.length,
        ms,
        average: (1000 * times.length) / ms,
        low: (1000 * tail) / sorted.slice(0, tail).reduce(sum, 0),
        worst: sorted[0],
        p99: sorted[Math.floor(times.length / 100)]
    };
}

export function createFlyover(flight, canvas, button, report, draw, signal, onStop) {
    const start = new Vector3(),
        north = new Vector3(),
        right = new Vector3();
    let state = 'idle',
        loadingAt = 0,
        warm = 0,
        began = 0,
        last = 0,
        elapsed = 0,
        times = [];
    let track = valleyTrack, trackDuration = duration;
    let origin,
        minWidth,
        minHeight,
        maxWidth,
        maxHeight,
        result = null;
    const label = button.textContent;
    const active = () => state === 'loading' || state === 'playing';
    function stop() {
        if (!active()) return;
        state = 'idle';
        button.textContent = label;
        report.hidden = true;
        times = [];
        flight.endTrack();
        onStop?.();
        draw();
    }
    document.addEventListener(
        'visibilitychange',
        () => {
            if (document.hidden) stop();
        },
        { signal }
    );
    function begin(site) {
        stop();
        track = site.sample || valleyTrack;
        trackDuration = site.duration || duration;
        origin = { lat: site.lat, lon: site.lon, bearing: site.bearing };
        if (site.code) origin.route = site.code;
        else if (site.sample) Object.assign(origin,{city:site.id,metres:site.length});
        const lon = site.lon * rad,
            lat = site.lat * rad,
            yaw = site.bearing * rad;
        start.set(Math.cos(lat) * Math.cos(lon), Math.sin(lat), -Math.cos(lat) * Math.sin(lon));
        north.set(-Math.sin(lat) * Math.cos(lon), Math.cos(lat), Math.sin(lat) * Math.sin(lon));
        north.applyAxisAngle(start, -yaw);
        right.crossVectors(north, start);
        // Preload the actual opening frustum. The headland starts with an
        // oblique view, so using the path axis alone rotates the camera more
        // than 40 degrees and invalidates the visible tile cut on frame one.
        const first = track(0);
        flight.visit(site.lon, site.lat, first.height, site.bearing + first.turn, first.pitch);
        if (!flight.active) return;
        state = 'loading';
        loadingAt = performance.now();
        result = null;
        button.textContent = '停止飞越';
        report.hidden = false;
        report.textContent = '准备起点地形与材质…';
        times = [];
        elapsed = warm = maxWidth = maxHeight = 0;
        minWidth = minHeight = Infinity;
        draw();
    }
    function advance() {
        if (!flight.active) stop();
        if (state !== 'playing') return false;
        elapsed = Math.min(trackDuration, performance.now() - began);
        flight.track(start, north, right, track(elapsed));
        return true;
    }
    // Timestamp once *after* each real scene submission, including frames
    // spent on terrain swaps. No timer ticks, screenshot reads or gl.finish.
    let preparing = false, deadline = 0;
    function prepare(promise) {
        preparing = true;
        deadline = performance.now() + 8000;
        const finish = () => { preparing = false; };
        promise.then(finish, finish);
    }
    function rendered(status) {
        if (!active()) return;
        draw();
        const now = performance.now();
        if (origin.city !== undefined && status.pressure === 'critical') {
            stop();
            report.hidden = false;
            report.textContent = '可用内存不足，已停止城市飞越';
            return;
        }
        if (state === 'loading') {
            if (preparing && now < deadline) return;
            // A neighbouring port may publish its survey well after the first
            // P2 window. Starting before that would replace terrain, shoreline,
            // roads and vegetation together while the camera is moving.
            const vicinityPending = status.settlements?.loading != null ||
                status.urban?.pending > 0 || status.roads?.pending || status.riparian?.pending;
            const settled =
                (!vicinityPending || now - loadingAt >= 12000) &&
                Math.abs(status.metres - track(0).height) < 0.01 &&
                (origin.city === undefined || (status.urban?.ready && status.urban.id === origin.city)) &&
                !status.regional.loading &&
                !status.regional.blending &&
                !status.morphing;
            if (!settled) warm = 0;
            else if (!warm) warm = now;
            if (!warm || now - warm < 700 || (status.ready < status.requested && now - warm < 8000)) return;
            state = 'playing';
            report.textContent = '飞越中 · 拖动或按键可接管';
            began = last = now;
            return;
        }
        times.push(now - last);
        last = now;
        minWidth = Math.min(minWidth, canvas.width);
        minHeight = Math.min(minHeight, canvas.height);
        maxWidth = Math.max(maxWidth, canvas.width);
        maxHeight = Math.max(maxHeight, canvas.height);
        if (elapsed < trackDuration) return;
        result = { ...flightSummary(times), preparationMs: began - loadingAt, origin, minWidth, minHeight, maxWidth, maxHeight, intervals: times };
        state = 'complete';
        button.textContent = label;
        flight.endTrack();
        report.textContent =
            '平均 ' +
            result.average.toFixed(1) +
            ' FPS · 1% low ' +
            result.low.toFixed(1) +
            ' FPS · 最低绘制 ' +
            minWidth +
            ' × ' +
            minHeight;
    }
    return { begin, stop, advance, rendered, active, prepare, stats: () => ({ state, elapsed, result }) };
}
