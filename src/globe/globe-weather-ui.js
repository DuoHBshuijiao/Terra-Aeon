import { timeText } from './globe-calendar.js';

const ui = (name) => document.getElementById('globe-weather' + name);
const setText = (node, value) => {
    if (node.textContent !== value) node.textContent = value;
};
const percent = (value) => Math.round(value * 100) + '%';
const position = ({ lat, lon }) =>
    Math.abs(lat).toFixed(3) + (lat < 0 ? '°S ' : '°N ') + Math.abs(lon).toFixed(3) + (lon < 0 ? '°W' : '°E');
const precipitation = (mode) => mode === 'rain' || mode === 'snow' || mode === 'shower';
const directions = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];

function wind({ east, north }, units = false) {
    const speed = Math.hypot(east, north);
    if (speed < 0.05) return '静风';
    // Wind components describe travel. A weather report names the direction of origin.
    const index = (Math.round((Math.atan2(-east, -north) * 4) / Math.PI) + 8) % 8;
    return directions[index] + '风 ' + speed.toFixed(1) + (units ? ' m/s' : '');
}

export function bindWeatherUI({ getStats, setWeather, isGround, signal }) {
    const select = ui('');
    if (!select) return () => {};
    const names = new Map(Array.from(select.options, (option) => [option.value, option.textContent]));
    const intensity = ui('-intensity');
    const reset = ui('-auto');
    const apply = ui('-apply');
    const note = ui('-note');
    const help = note.textContent;
    const forecast = ui('-forecast');
    const body = forecast.tBodies[0];
    body.replaceChildren();
    const rows = Array.from({ length: 6 }, (_, i) => {
        const row = body.insertRow();
        row.title = i + 1 + ' 小时后';
        return Array.from({ length: 4 }, () => row.insertCell());
    });

    function showReport(stats) {
        const { current, cloudOpacity, precipitationEnabled } = stats;
        const name = names.get(current.mode);
        const strength = precipitation(current.mode) ? ' · ' + percent(current.intensity) : '';
        setText(ui('-open'), '天气 · ' + name);
        setText(ui('-current'), name + strength);
        const source = stats.transitioning ? '切换中' : current.manual ? '手动' : '自动';
        setText(ui('-position'), position(stats) + ' · ' + source);
        setText(ui('-time'), timeText(current.localHour));
        setText(ui('-wind'), wind(current, true));
        let cloud = '云量';
        if (current.cloudType === 'shower') cloud = '浓积云';
        if (current.cloudType === 'overcast' && precipitation(current.mode)) cloud = '雨层云';
        setText(ui('-cloud'), cloud + ' ' + percent(current.cloud));
        setText(ui('-visibility'), '能见度 ' + current.visibilityKm.toFixed(1) + ' km');

        const effects = [];
        if (cloudOpacity < 1) effects.push(cloudOpacity === 0 ? '已隐藏云层' : '仅显示薄云');
        if (!precipitationEnabled) effects.push('已隐藏近地雨雪');
        ui('-effects').hidden = !effects.length;
        setText(ui('-effects'), effects.length ? effects.join('，') + '。显示设置不影响预报。' : '');

        forecast.hidden = stats.forecast.length !== rows.length;
        if (forecast.hidden) return;
        rows.forEach(([time, condition, air, amount], i) => {
            const next = stats.forecast[i];
            setText(time, next.localHour === null ? '+' + (i + 1) + ' 时' : timeText(next.localHour));
            setText(condition, names.get(next.mode));
            setText(air, wind(next));
            setText(amount, precipitation(next.mode) ? percent(next.intensity) : '—');
        });
    }

    let lastGround;
    let lastUpdate = -Infinity;
    let pending;
    function refresh() {
        clearTimeout(pending);
        pending = undefined;
        if (signal.aborted) return;
        lastGround = isGround();
        lastUpdate = performance.now();
        const stats = lastGround ? getStats() : null;
        const ready = Boolean(stats?.current);
        select.disabled = !ready;
        note.hidden = ready;
        ui('-report').hidden = !ready;
        if (ready) {
            if (select.value !== stats.mode) select.value = stats.mode;
            if (stats.anchor) setText(ui('-anchor'), '固定在 ' + position(stats.anchor));
            if (precipitation(stats.mode) && intensity.valueAsNumber !== stats.intensity)
                intensity.value = String(stats.intensity);
            showReport(stats);
        } else {
            setText(note, lastGround ? '正在加载当地天气…' : help);
            setText(ui('-open'), '天气');
            ui('-effects').hidden = forecast.hidden = true;
        }
        const manual = select.value !== 'auto';
        reset.disabled = !manual;
        ui('-manual').hidden = !manual;
        apply.disabled = !ready;
        intensity.disabled = ui('-strength').hidden = !ready || !precipitation(select.value);
        const amount = percent(intensity.valueAsNumber);
        setText(ui('-value'), amount);
        intensity.setAttribute('aria-valuetext', amount);
    }

    function change(mode, reanchor) {
        setWeather(mode, precipitation(mode) ? intensity.valueAsNumber : 1, reanchor);
        if (mode === 'auto') select.value = 'auto';
        refresh();
    }
    select.addEventListener('change', () => change(select.value, true), { signal });
    intensity.addEventListener('input', () => change(select.value, false), { signal });
    apply.addEventListener('click', () => change(select.value, true), { signal });
    reset.addEventListener('click', () => change('auto', true), { signal });
    // The map closes the sidebar on pointerdown in short windows. Don't move
    // this HUD button out from under the cursor before its click reaches it.
    ui('-open').addEventListener('pointerdown', (event) => event.stopPropagation(), { signal });
    ui('-open').addEventListener('click', refresh, { signal });
    // A direct calendar jump must appear on the same frame as the new sky.
    let calendarChanged = false;
    const invalidate = () => {
        calendarChanged = true;
    };
    for (const event of ['input', 'change', 'click', 'submit'])
        document.getElementById('celestial-settings')?.addEventListener(event, invalidate, { signal });
    signal.addEventListener('abort', () => clearTimeout(pending), { once: true });
    refresh();
    return function updateWeatherUI() {
        if (signal.aborted) return;
        if (calendarChanged || isGround() !== lastGround) {
            calendarChanged = false;
            return refresh();
        }
        if (!lastGround) return;
        // Read six future samples at most five times per second during flight.
        // The last frame still needs to reach the panel when the clock pauses.
        const wait = lastUpdate + 200 - performance.now();
        if (wait <= 0) refresh();
        else if (pending === undefined) pending = setTimeout(refresh, wait);
    };
}
