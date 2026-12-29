'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const esbuild = require('esbuild');

const html = fs.readFileSync(require.resolve('../site/engine/globe/globe.html'), 'utf8');
const source = esbuild.buildSync({
    entryPoints: [require.resolve('../src/globe/globe-weather-ui.js')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node'
}).outputFiles[0].text;

class Control extends EventTarget {
    textContent = '';
    get valueAsNumber() {
        return Number(this.value);
    }
    setAttribute(name, value) {
        this[name] = value;
    }
    fire(type, value) {
        if (value !== undefined) this.value = value;
        this.dispatchEvent(new Event(type));
    }
}

function panel() {
    const nodes = new Map(Array.from(html.matchAll(/id="([^"]+)"/g), ([, id]) => [id, new Control()]));
    const ui = (name = '') => nodes.get('globe-weather' + name);
    const options = html.match(/<select id="globe-weather".*?>([\s\S]*?)<\/select>/)[1];
    ui().options = Array.from(
        options.matchAll(/<option value="(\w+)">([^<]+)<\/option>/g),
        ([, value, textContent]) => ({
            value,
            textContent
        })
    );
    ui().value = 'auto';
    ui('-intensity').value = '0.7';
    ui('-note').textContent = '飞行或步行时可用';
    const rows = [];
    ui('-forecast').tBodies = [
        {
            replaceChildren: () => (rows.length = 0),
            insertRow() {
                const row = [];
                rows.push(row);
                return {
                    insertCell() {
                        const cell = new Control();
                        row.push(cell);
                        return cell;
                    }
                };
            }
        }
    ];
    const controller = new AbortController();
    let now = 0;
    let timer;
    const setTimer = (callback, delay) => (timer = { callback, at: now + delay });
    const cancel = () => (timer = null);
    const mod = {};
    new Function('document', 'performance', 'setTimeout', 'clearTimeout', 'module', source)(
        { getElementById: (id) => nodes.get(id) },
        { now: () => now },
        setTimer,
        cancel,
        mod
    );
    const current = {
        mode: 'cumulus',
        localHour: 95.5,
        intensity: 0,
        manual: false,
        east: 3,
        north: 4,
        cloud: 0.64,
        visibilityKm: 18.5
    };
    const stats = {
        lon: -135.25,
        lat: 71.125,
        ground: false,
        mode: 'auto',
        anchor: null,
        current,
        forecast: Array.from({ length: 6 }, (_, i) => ({ ...current, localHour: i + 0.5 })),
        cloudOpacity: 1,
        precipitationEnabled: true
    };
    const changes = [];
    let reads = 0;
    const update = mod.exports.bindWeatherUI({
        isGround: () => stats.ground,
        getStats: () => {
            reads++;
            return stats;
        },
        setWeather(mode, intensity, reanchor) {
            changes.push({ mode, intensity, reanchor });
            stats.mode = mode;
            stats.intensity = intensity;
            if (mode === 'auto') stats.anchor = null;
            else if (reanchor) stats.anchor = { lon: stats.lon, lat: stats.lat };
        },
        signal: controller.signal
    });
    return {
        ui,
        stats,
        changes,
        update,
        calendar: nodes.get('celestial-settings'),
        reads: () => reads,
        row: (index) => rows[index].map((cell) => cell.textContent),
        elapse(ms) {
            now += ms;
            if (timer && timer.at <= now) timer.callback();
        },
        dispose: () => controller.abort()
    };
}

test('天气入口沿用侧栏导航，地表可设置自动、晴、四种云况和三种降水', () => {
    assert.match(html, /id="globe-weather-open"[^>]+data-globe-section="globe-weather-section"/);
    assert.match(html, /id="globe-weather-heading" tabindex="-1"/);
    assert.match(html, /id="globe-weather-intensity"[^>]+min="0.1" max="1"/);
    const { ui, stats, update, reads, dispose } = panel();
    assert.deepEqual(
        ui().options.map((option) => option.value),
        ['auto', 'clear', 'cirrus', 'cumulus', 'stratocumulus', 'overcast', 'rain', 'snow', 'shower']
    );
    assert.equal(ui().disabled, true);
    assert.equal(ui('-forecast').hidden, true);
    assert.equal(reads(), 0);
    const current = stats.current;
    stats.ground = true;
    stats.current = null;
    update();
    assert.match(ui('-note').textContent, /加载/);
    assert.equal(ui().disabled, true);
    stats.current = current;
    ui('-open').fire('click');
    assert.equal(ui().disabled, false);
    assert.equal(ui('-auto').disabled, true);
    assert.equal(ui('-strength').hidden, true);
    assert.equal(ui('-report').hidden, false);
    assert.equal(ui('-open').textContent, '天气 · 积云');
    dispose();
});

test('天气实况与未来六小时采用当地太阳时，风向指来向，支持长日、跨零与极点', () => {
    const { ui, stats, update, row, dispose } = panel();
    stats.ground = true;
    Object.assign(stats.forecast[1], { mode: 'shower', intensity: 0.72, east: 0, north: -6 });
    Object.assign(stats.forecast[5], { mode: 'snow', intensity: 0.4, localHour: null, east: 0, north: 0 });
    stats.cloudOpacity = 0.32;
    stats.precipitationEnabled = false;
    update();
    assert.equal(ui('-time').textContent, '95:30');
    assert.equal(ui('-current').textContent, '积云');
    assert.equal(ui('-position').textContent, '71.125°N 135.250°W · 自动');
    assert.equal(ui('-wind').textContent, '西南风 5.0 m/s');
    assert.equal(ui('-cloud').textContent, '云量 64%');
    assert.equal(ui('-visibility').textContent, '能见度 18.5 km');
    assert.match(ui('-effects').textContent, /薄云.*近地雨雪/);
    assert.equal(ui('-forecast').hidden, false);
    assert.deepEqual(row(0), ['00:30', '积云', '西南风 5.0', '—']);
    assert.deepEqual(row(1), ['01:30', '强对流阵雨', '北风 6.0', '72%']);
    assert.deepEqual(row(5), ['+6 时', '雪', '静风', '40%']);
    dispose();
});

test('手动天气保留原地点，强度调整不移动天气，同一模式可移到脚下，退出飞行仍可恢复自动', () => {
    const { ui, stats, changes, update, dispose } = panel();
    stats.ground = true;
    update();
    ui().fire('change', 'rain');
    assert.deepEqual(changes.at(-1), { mode: 'rain', intensity: 0.7, reanchor: true });
    assert.equal(ui('-manual').hidden, false);
    assert.equal(ui('-strength').hidden, false);
    stats.lat = -15;
    ui('-intensity').fire('input', '0.1');
    assert.deepEqual(changes.at(-1), { mode: 'rain', intensity: 0.1, reanchor: false });
    assert.equal(ui('-value').textContent, '10%');
    assert.equal(ui('-anchor').textContent, '固定在 71.125°N 135.250°W');
    assert.match(ui('-position').textContent, /15.000°S.*自动/);
    ui('-apply').fire('click');
    assert.deepEqual(changes.at(-1), { mode: 'rain', intensity: 0.1, reanchor: true });
    assert.equal(ui('-anchor').textContent, '固定在 15.000°S 135.250°W');
    ui().fire('change', 'cirrus');
    assert.equal(changes.at(-1).intensity, 1);
    assert.equal(ui('-strength').hidden, true);
    stats.ground = false;
    update();
    assert.equal(ui('-auto').disabled, false);
    assert.equal(ui('-apply').disabled, true);
    ui('-auto').fire('click');
    assert.equal(changes.at(-1).mode, 'auto');
    assert.equal(ui('-manual').hidden, true);
    assert.equal(ui().value, 'auto');
    dispose();
});

test('飞行中限频，暂停后补最后一帧，日期跳转立即刷新，销毁取消定时和事件', () => {
    const { ui, stats, changes, update, reads, calendar, elapse, dispose } = panel();
    stats.ground = true;
    update();
    for (let i = 0; i < 60; i++) update();
    assert.equal(reads(), 1);
    stats.current.mode = 'clear';
    elapse(200);
    assert.equal(ui('-current').textContent, '晴');
    stats.current.mode = 'snow';
    stats.current.cloudType = 'overcast';
    stats.current.intensity = 0.5;
    calendar.fire('change');
    update();
    assert.equal(ui('-current').textContent, '雪 · 50%');
    assert.equal(ui('-cloud').textContent, '雨层云 64%');
    update();
    dispose();
    ui().fire('change', 'shower');
    elapse(500);
    update();
    assert.equal(reads(), 3);
    assert.deepEqual(changes, []);
});
