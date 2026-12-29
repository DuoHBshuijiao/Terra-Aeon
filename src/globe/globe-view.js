// Center scale is measured north-south in planet radians per viewport height.
// This keeps it independent of the simulated radius and display pixel ratio.
const degrees = 180 / Math.PI;
const wrap = (x) => x - Math.floor(x);

export function editorView(map, pixels) {
    if (!map?.W || !map.H || !(map.view?.s > 0) || !(pixels > 0)) return null;
    const [cx, cy] = map.focusCenter?.() ?? [map.vw / 2, map.vh / 2];
    const [x, y] = map.toGrid(cx, cy);
    if (!Number.isFinite(x + y)) return null;
    return {
        lon: wrap(x / map.W) * 360 - 180,
        lat: Math.max(-90, Math.min(90, 90 - (180 * y) / map.H)),
        span: (Math.PI * pixels) / (map.H * map.view.s)
    };
}

export function syncEditor(map, view, pixels) {
    if (!map?.d || !view || !(view.span > 0) || !(pixels > 0)) return;
    map.stopMotion();
    map.detail?.exit();
    const s = Math.min(map.maxScale(), Math.max(map.minScale(), (Math.PI * pixels) / (map.H * view.span)));
    const [cx, cy] = map.focusCenter?.() ?? [map.vw / 2, map.vh / 2];
    map.view.s = s;
    map.view.x = cx - wrap(view.lon / 360 + 0.5) * map.W * s;
    map.view.y = cy - (0.5 - view.lat / 180) * map.H * s;
    map.clamp();
    map.clearMotionPreview?.();
    map.draw();
    map.scheduleFrame();
}

export function angularSpan(fov, distance) {
    return 2 * Math.tan(fov / (2 * degrees)) * distance;
}
