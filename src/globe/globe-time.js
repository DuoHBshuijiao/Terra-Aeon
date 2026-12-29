import { daylightAt, observeSun } from './globe-motion.js';
import { calendarAt, createCalendar, dateHours, parseHour, playbackRates, timeText } from './globe-calendar.js';

const ui = (name) => document.getElementById('globe-' + name);
const text = (name, content) => {
    const node = ui(name);
    if (node.textContent !== content) node.textContent = content;
};
const coordinate = (value, pos, neg) => Math.abs(value).toFixed(2) + '°' + (value < -0.005 ? neg : pos);
const locationText = (lon, lat) => coordinate(lat, 'N', 'S') + (lon === null ? '' : ' · ' + coordinate(lon, 'E', 'W'));
const noMatch = '所选日期内没有这个当地太阳时，已保留上一次有效时刻。';

export function readView(config, key, legacyKey) {
    const state = {
        hours: config.rotationPeriodHours / 2,
        speed: 1,
        solarSpeed: config.rotationPeriodHours * 7,
        reverse: false,
        playing: true,
        physical: false,
        dayNight: true,
        orbits: true,
        ring: config.mainRing.enabled,
        focus: 'world',
        guides: false,
        site: null,
        mode: 'free'
    };
    try {
        const store = window.PlanetPreferences ?? localStorage;
        const current = store.getItem(key);
        const saved = JSON.parse(current ?? store.getItem(legacyKey));
        if (saved?.schema !== (current ? 'world-atlas-celestial-view-v3' : 'world-atlas-celestial-view-v2'))
            return state;
        for (const field of ['physical', 'dayNight', 'orbits', 'ring', 'guides', 'reverse', 'playing']) {
            if (typeof saved[field] === 'boolean') state[field] = saved[field];
        }
        const rates = playbackRates(config);
        if (Number.isFinite(saved.hours) && Math.abs(saved.hours) < 1e12) state.hours = saved.hours;
        if (rates.has(saved.speed)) state.speed = saved.speed;
        if (rates.has(saved.solarSpeed) && saved.solarSpeed >= config.rotationPeriodHours)
            state.solarSpeed = saved.solarSpeed;
        if (window.parent === window && ['world', 'moons', 'system'].includes(saved.focus)) state.focus = saved.focus;
        const { lon, lat } = saved.site ?? {};
        if (Number.isFinite(lon) && Math.abs(lon) <= 180 && Number.isFinite(lat) && Math.abs(lat) <= 90) {
            state.site = { lon, lat };
            if (state.focus === 'world' && ['fixed', 'solar'].includes(saved.mode)) state.mode = saved.mode;
        }
    } catch {
        /* Private browsing or damaged preferences must not block a world. */
    }
    return state;
}

export function createTimeControls({ config, state, signal, save, redraw, center, focusWorld }) {
    const day = config.rotationPeriodHours,
        days = config.orbitalPeriodDays;
    const calendar = createCalendar(config, state.hours);
    const anchors = Array.from(ui('clock').querySelectorAll('[data-season]'));
    const date = ui('date'),
        hour = ui('hour'),
        dateInput = ui('day-input'),
        hourInput = ui('hour-input');
    const on = (node, type, fn) => node.addEventListener(type, fn, { signal });
    const isSolar = () => state.mode === 'solar';
    const speed = () => (isSolar() ? state.solarSpeed : state.speed);
    const targetAt = (site) => observeSun(config, calendar.hours, site.lon, site.lat).localHour;
    let target = isSolar() ? targetAt(state.site) : null;
    if (isSolar() && target === null) state.mode = 'fixed';
    calendar.seek(calendar.hours, state.site, target);
    let previousSite = null,
        previousDay = null;
    let editing = false,
        dragDate = null,
        hostVisible = true,
        animation = null,
        lastFrame = null;
    let dragging = false;
    const ready = () => !signal.aborted && hostVisible && !document.hidden && state.playing && !editing && !dragging;
    function schedule() {
        if (ready() && animation === null) animation = requestAnimationFrame(animate);
    }
    function animate(now) {
        animation = null;
        if (!ready()) return;
        if (lastFrame === null || now - lastFrame >= 1000 / 30) {
            lastFrame = now;
            const changed = calendar.tick(now, (state.reverse ? -1 : 1) * speed(), state.site, target);
            if (changed === null) text('clock-note', noMatch);
            if (changed) {
                if (isSolar()) text('clock-note', '');
                redraw();
            }
        }
        schedule();
    }
    function suspend() {
        calendar.suspend();
        lastFrame = null;
        if (animation !== null) cancelAnimationFrame(animation);
        animation = null;
        schedule();
    }
    function play(value) {
        state.playing = value;
        text('play', value ? '暂停' : '播放');
        ui('play').setAttribute('aria-pressed', String(value));
        suspend();
    }
    function setDirection(reverse) {
        state.reverse = reverse;
        ui('reverse').setAttribute('aria-pressed', String(reverse));
        text('reverse', reverse ? '反向' : '正向');
        suspend();
    }
    function syncMode() {
        ui('mode').value = state.mode;
        const options = [];
        for (const [rate, label] of playbackRates(config)) {
            if (!isSolar() || rate >= day) options.push(new Option(label + ' / 秒', String(rate)));
        }
        ui('speed').replaceChildren(...options);
        ui('speed').value = String(speed());
        text('hour-label', isSolar() ? '当地太阳时' : '本初平均时');
        text(
            'mode-note',
            isSolar()
                ? '每天取同一当地太阳时。节气按钮选定节气所在日，滑动时刻可更改目标。'
                : state.mode === 'fixed'
                  ? '镜头随地点转动。滚轮缩放，拖动可将观测点移到新的视野中心。'
                  : '点击球面查看日照。未选点时，固定地点会使用视野中心。'
        );
    }
    function release(clear = false) {
        state.mode = 'free';
        if (clear) state.site = null;
        target = null;
        calendar.seek(calendar.hours, null, null);
        text('clock-note', '');
        syncMode();
    }
    function choose(site, mode) {
        if (mode !== 'free' && state.focus !== 'world') focusWorld();
        if (mode !== 'free') site ??= center();
        const requested = mode === 'solar' ? (target ?? targetAt(site)) : null;
        const singular = mode === 'solar' && requested === null;
        if (!calendar.seek(calendar.hours, site, requested)) {
            text('clock-note', noMatch);
            syncMode();
            return;
        }
        target = requested;
        state.mode = singular ? 'fixed' : mode;
        state.site = site;
        text('clock-note', singular ? '太阳直射极点，此刻无法确定当地太阳时。请先改变日期。' : '');
        syncMode();
        redraw();
        save();
    }
    function seek(next, requested = target, withinYear) {
        if (!calendar.seek(next, state.site, requested, withinYear)) {
            text('clock-note', noMatch);
            redraw();
            return;
        }
        target = requested;
        text('clock-note', '');
        redraw();
        if (!editing) save();
    }
    function edit(node) {
        editing = true;
        if (node === date) dragDate = calendarAt(config, calendar.hours);
        suspend();
    }
    function finish() {
        if (!editing) return;
        editing = false;
        dragDate = null;
        suspend();
        redraw();
        save();
    }
    function pickDate(number) {
        const current = dragDate ?? calendarAt(config, calendar.hours);
        if (Number.isInteger(number) && number >= 1 && number <= current.count)
            seek(dateHours(config, current, number), target, current.year);
        else text('clock-note', '日序范围为 1 至 ' + current.count + '。');
    }
    function pickHour(value) {
        if (isSolar()) seek(calendar.hours, value);
        else seek(calendarAt(config, calendar.hours).index * day + value);
    }
    for (const node of [date, hour]) {
        on(node, 'pointerdown', () => edit(node));
        on(node, 'keydown', (event) => {
            if (!editing && /^(Arrow|Home|End|Page)/.test(event.key)) edit(node);
        });
        on(node, 'keyup', finish);
        on(node, 'blur', finish);
    }
    on(window, 'pointerup', () => {
        if (document.activeElement !== hourInput && document.activeElement !== dateInput) finish();
    });
    on(window, 'pointercancel', finish);
    on(window, 'blur', finish);
    on(date, 'input', () => pickDate(date.valueAsNumber));
    on(hour, 'input', () => pickHour(hour.valueAsNumber / 60));
    for (const node of [dateInput, hourInput]) {
        on(node, 'focus', () => edit(node));
        on(node, 'keydown', (event) => {
            if (event.key === 'Enter') node.blur();
        });
        on(node, 'change', () => {
            if (node === dateInput) pickDate(node.valueAsNumber);
            else {
                const value = parseHour(node.value, day);
                if (value === null)
                    text('clock-note', '请按 时:分 输入，范围为 00:00 至 ' + timeText((day * 60 - 1) / 60) + '。');
                else pickHour(value);
            }
        });
        on(node, 'blur', finish);
    }
    anchors.forEach((button, index) =>
        on(button, 'click', () => {
            play(false);
            const { year } = calendarAt(config, calendar.hours);
            seek((year + index / 4) * (day * days), target, year);
        })
    );
    on(ui('mode'), 'change', (e) => choose(state.site, e.target.value));
    on(ui('locate'), 'submit', (event) => {
        event.preventDefault();
        choose({ lon: ui('lon').valueAsNumber, lat: ui('lat').valueAsNumber }, isSolar() ? 'solar' : 'fixed');
    });
    on(ui('clear-site'), 'click', () => {
        release(true);
        redraw();
        save();
    });
    on(ui('speed'), 'change', (event) => {
        state[isSolar() ? 'solarSpeed' : 'speed'] = Number(event.target.value);
        suspend();
        save();
    });
    on(ui('play'), 'click', () => {
        play(!state.playing);
        if (!state.playing) redraw();
        save();
    });
    on(ui('reverse'), 'click', () => {
        setDirection(!state.reverse);
        save();
    });
    on(ui('time-reset'), 'click', () => {
        if (isSolar()) choose(state.site, 'fixed');
        play(false);
        seek(0);
    });
    on(ui('solar-guides'), 'change', (event) => {
        state.guides = event.target.checked;
        redraw();
        save();
    });
    on(document, 'visibilitychange', suspend);
    signal.addEventListener('abort', suspend, { once: true });
    function showSite(current) {
        const site = state.site;
        ui('observer').hidden = !site || state.focus !== 'world';
        if (site !== previousSite) {
            ui('lat').value = site ? Number(site.lat.toFixed(5)) : '';
            ui('lon').value = site ? Number(site.lon.toFixed(5)) : '';
        }
        if (!site) {
            previousSite = null;
            return;
        }
        const { lon, lat } = site;
        const { altitude, localHour } = observeSun(config, calendar.hours, lon, lat);
        text('coordinates', locationText(lon, lat));
        text('local-hour', timeText(target ?? localHour));
        text('altitude', (altitude > 0 ? '+' : '') + altitude.toFixed(2) + '°');
        if (current.index === previousDay && site === previousSite) return;
        previousDay = current.index;
        previousSite = site;
        const { duration, rises, sets, kind } = daylightAt(config, calendar.hours, lon, lat);
        const localTimes = (times) =>
            times.map((t) => timeText(observeSun(config, current.index * day + t, lon, lat).localHour)).join(' / ') ||
            '—';
        text('sunrise', localTimes(rises));
        text('sunset', localTimes(sets));
        const condition = { polarDay: '极昼 · ', polarNight: '极夜 · ', tangent: '相切 · ' }[kind] ?? '';
        text('daylight', condition + '昼长 ' + timeText(Math.round(duration * 60) / 60));
        ui('day-meter').value = duration / day;
    }
    function render(value) {
        const current = calendarAt(config, calendar.hours);
        const shownHour = target ?? current.hour;
        const label = '第 ' + current.number + ' 日';
        text('time', label + (isSolar() ? ' 本初 ' : '  ') + timeText(current.hour));
        text('year', current.year < 0 ? '前 ' + -current.year + ' 年' : '第 ' + (current.year + 1) + ' 年');
        text('subsolar', '太阳直射  ' + locationText(value.longitude, value.declination));
        date.max = dateInput.max = current.count;
        date.value = current.number;
        date.setAttribute('aria-valuetext', label);
        hour.value = Math.min(Number(hour.max), Math.floor(shownHour * 60 + 1e-7));
        hour.setAttribute('aria-valuetext', timeText(shownHour));
        if (document.activeElement !== dateInput) dateInput.value = current.number;
        if (document.activeElement !== hourInput) hourInput.value = timeText(shownHour);
        ui('guide-key').hidden = !state.guides;
        anchors.forEach((button, i) => {
            const instant = (current.year + i / 4) * (day * days);
            const active = isSolar()
                ? current.index === calendarAt(config, instant).index
                : Math.abs(calendar.hours - instant) < 1e-7;
            button.setAttribute('aria-current', String(active));
        });
        showSite(current);
    }
    hour.max = Math.round(day * 60) - 1;
    ui('solar-guides').checked = state.guides;
    text('day-length', '每日 ' + day + ' 小时');
    text(
        'periods',
        '每年 ' +
            days +
            ' 日 · 轴倾 ' +
            config.axialTiltDegrees +
            '° · ' +
            (config.rotationDirection === 'retrograde' ? '逆行' : '顺行')
    );
    syncMode();
    setDirection(state.reverse);
    play(state.playing);
    return {
        pauseFree() {
            if (state.playing && state.mode === 'free') {
                play(false);
                save();
            }
        },
        get hours() {
            return calendar.hours;
        },
        get fixed() {
            return state.mode !== 'free' && state.focus === 'world';
        },
        get dragging() {
            return dragging;
        },
        setDragging(active) {
            dragging = active;
            suspend();
        },
        render,
        release,
        locate(lon, lat) {
            choose({ lon, lat }, isSolar() ? 'solar' : 'fixed');
        },
        pick(lon, lat) {
            choose({ lon, lat }, state.mode);
        },
        setHostVisible(visible) {
            hostVisible = Boolean(visible);
            if (!hostVisible) {
                finish();
                save();
            }
            suspend();
        }
    };
}
