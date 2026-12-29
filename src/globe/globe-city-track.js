import { Vector3, MathUtils } from 'three';

const rad = Math.PI / 180;
const upAt = ({ lon, lat }) =>
    new Vector3(
        Math.cos(lat * rad) * Math.cos(lon * rad),
        Math.sin(lat * rad),
        -Math.cos(lat * rad) * Math.sin(lon * rad)
    );

// Route points come from the actual road graph in city -> countryside order.
// Project once into the same tangent frame used by flight.track. Resample by
// metres so an extra intersection or a duplicate road vertex cannot alter speed.
export function cityTrack(points, radius) {
    if (!points?.length || !(radius > 0)) return null;
    const start = upAt(points.at(-1));
    const east = new Vector3(-Math.sin(points.at(-1).lon * rad), 0, -Math.cos(points.at(-1).lon * rad));
    const north = new Vector3().crossVectors(start, east);
    let length = 0;
    const route = [],
        bridges = [];
    for (let i = points.length - 1; i >= 0; i--) {
        const p = upAt(points[i]);
        const k = radius / p.dot(start);
        const x = k * p.dot(east),
            y = k * p.dot(north);
        const prev = route.at(-1);
        if (prev) {
            const delta = Math.hypot(x - prev.x, y - prev.y);
            if (delta < 0.05) continue;
            if (points[i + 1].bridge) bridges.push(length + delta / 2);
            length += delta;
        }
        route.push({ x, y, s: length });
    }
    if (!Number.isFinite(length) || length < 120) return null;
    const count = Math.max(60, Math.ceil(length / 6));
    const cells = [];
    for (let i = 0, j = 1; i <= count; i++) {
        const s = (length * i) / count;
        while (j < route.length - 1 && s > route[j].s) j++;
        const a = route[j - 1],
            b = route[j];
        const f = (s - a.s) / (b.s - a.s);
        cells.push(new Vector3(MathUtils.lerp(a.x, b.x, f), MathUtils.lerp(a.y, b.y, f), 0));
    }
    function position(s, width) {
        const q = new Vector3();
        let sum = 0;
        for (let i = -12; i <= 12; i++) {
            const t = MathUtils.clamp(((s + (i * width) / 12) / length) * count, 0, count);
            const j = Math.min(count - 1, Math.floor(t));
            const w = 13 - Math.abs(i);
            q.addScaledVector(cells[j], w * (1 - (t - j))).addScaledVector(cells[j + 1], w * (t - j));
            sum += w;
        }
        return q.divideScalar(sum);
    }
    // A short moving average follows the road. A longer one smooths the
    // camera heading over corners and looks ahead as the aircraft banks.
    const raw = [];
    const rate = 30;
    const duration = 30;
    let yaw = 0;
    for (let i = 0; i <= rate * duration; i++) {
        const t = i / (rate * duration);
        const s = length * (1.32 * t - 0.32 * t * t);
        const q = position(s, Math.min(78, s, length - s));
        const ahead = position(s + 95, 325).sub(position(s - 62, 325));
        const a = Math.atan2(ahead.x, ahead.y) / rad;
        yaw += MathUtils.euclideanModulo(a - yaw + 180, 360) - 180;
        const descend = MathUtils.smootherstep(t, 0, 0.52);
        const rise = MathUtils.smootherstep(t, 0.58, 1);
        let dip = 0;
        for (const crossing of bridges)
            dip = Math.max(dip, 1 - MathUtils.smootherstep(Math.abs(s - crossing + 155), 20, 330));
        raw.push({
            x: q.x,
            y: q.y,
            yaw,
            height: 152 - 86 * descend + 100 * rise,
            pitch: -19 + 6 * descend - 27 * rise - 15 * dip,
            speed: (length * (1.32 - 0.64 * t)) / duration
        });
    }
    // Suppress abrupt turns at closely spaced junctions.
    const heading = raw.map((_, i) => {
        let sum = 0;
        for (let j = -48; j <= 48; j++) sum += raw[MathUtils.clamp(i + j, 0, raw.length - 1)].yaw * (49 - Math.abs(j));
        return sum / 2401;
    });
    const bearing = heading[0];
    const c = Math.cos(bearing * rad),
        s = Math.sin(bearing * rad);
    function sample(ms) {
        const tick = MathUtils.clamp((ms * rate) / 1000, 0, raw.length - 1);
        const j = Math.min(raw.length - 2, Math.floor(tick));
        const f = tick - j;
        const value = (k) => MathUtils.lerp(raw[j][k], raw[j + 1][k], f);
        return {
            along: value('y') * c + value('x') * s,
            across: value('x') * c - value('y') * s,
            turn: MathUtils.lerp(heading[j], heading[j + 1], f) - bearing,
            height: value('height'),
            pitch: value('pitch'),
            speed: value('speed')
        };
    }
    return { lon: points.at(-1).lon, lat: points.at(-1).lat, bearing, length, sample };
}

// Geographic tracks are recorded separately from a world. Replaying a prior
// survey must not re-run route selection after an atlas road or gate moves.
export function recordedStreetFlight(points, place, radius) {
    if (!place || !Array.isArray(points) || points.length < 2 || points.length > 2048) return null;
    const centre = upAt(place);
    let distance = 0,
        last;
    for (const point of points) {
        if (
            !point ||
            !Number.isFinite(point.lat) ||
            !Number.isFinite(point.lon) ||
            Math.abs(point.lat) > 90 ||
            Math.abs(point.lon) > 180
        )
            return null;
        const up = upAt(point);
        if (up.dot(centre) < 0.99 || up.distanceTo(centre) * radius > 30000) return null;
        if (last) distance += up.distanceTo(last) * radius;
        if (distance > 15000) return null;
        last = up;
    }
    return cityTrack(points, radius);
}
