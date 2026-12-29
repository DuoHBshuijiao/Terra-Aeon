'use strict';
// Offline cross-check for exported terrain profiles and completed flyovers.
// Read only files explicitly selected by the caller, without a running server.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function measure(values) {
    if (!values.length) return null;
    assert.ok(values.every(Number.isFinite));
    const ordered = values.toSorted((a, b) => a - b);
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    const percentile = (p) => ordered[Math.ceil(p * values.length) - 1];
    return { count: values.length, mean, p95: percentile(0.95), p99: percentile(0.99), max: ordered.at(-1) };
}

function flight(record) {
    const { intervals, minWidth, minHeight, maxWidth, maxHeight } = record;
    assert.ok(intervals.length > 0 && intervals.every((t) => t > 0 && Number.isFinite(t)));
    assert.equal(intervals.length, record.frames);
    const stats = measure(intervals);
    const average = 1000 / stats.mean;
    const tail = intervals.toSorted((a, b) => b - a).slice(0, Math.ceil(intervals.length / 100));
    const low = 1000 / measure(tail).mean;
    const duration = (list) => list.reduce((a, b) => a + b, 0) / 1000;
    const worstEnd = duration(intervals.slice(0, intervals.indexOf(stats.max) + 1));
    assert.ok(Math.abs(average - record.average) < 1e-6 && Math.abs(low - record.low) < 1e-6);
    const hd = minWidth === 1920 && minHeight === 1080 && maxWidth === 1920 && maxHeight === 1080;
    return {
        origin: record.origin,
        hd,
        average,
        low,
        ms: stats,
        worstEnd,
        seconds: duration(intervals),
        pass: hd && duration(intervals) >= 30 && average >= 45 && low >= 30 && stats.max < 50 && !record.limits?.fail
    };
}

function section(report) {
    const { lat, lon, dx, dy, data, section, scene, spec, metrics } = report;
    const n = spec.width * spec.rows;
    for (const name of ['plane', 'globe', 'natural', 'actual', 'earth', 'shore', 'water', 'lake']) {
        assert.equal(data[name].length, n);
        assert.ok(data[name].every(Number.isFinite));
    }
    const raw = measure(data.globe.map((v, i) => Math.abs(v - Math.max(0, data.plane[i]))));
    assert.ok(Math.abs(metrics.raw.max - raw.max) < 1e-5);
    const hits = section.filter((p) => Number.isFinite(p.mesh));
    if (scene) assert.equal(hits.length, scene.hits);
    const mesh = measure(hits.map((p) => Math.abs(p.mesh - p.field)));
    const field = measure(hits.map((p) => Math.abs(p.field - p.actual)));
    const rendered = measure(hits.map((p) => Math.abs(p.mesh - p.actual)));
    const landWater = metrics.waterMismatch;
    const ridges = metrics.ridges;
    return {
        lat,
        lon,
        dx,
        dy,
        raw,
        landWater,
        ridges,
        earth: measure(data.earth.map(Math.abs)),
        shore: measure(data.shore.map(Math.abs)),
        lod: measure(data.lod.map(Math.abs)),
        scene,
        mesh,
        field,
        rendered,
        rawPass: raw.max <= 0.01 && landWater === 0,
        localRidgePass: ridges?.missing ? false : ridges?.cells ? ridges.cells.max <= 1 : null
    };
}
module.exports = { flight, section };
if (require.main === module) {
    const args = process.argv.slice(2);
    assert.ok(args.length, '请指定剖面或航线 JSON 文件');
    const results = args.map((file) => {
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        const summary = Array.isArray(data.intervals) ? flight(data) : section(data);
        return { file: path.basename(file), ...summary };
    });
    process.stdout.write(JSON.stringify(results, null, 2) + '\n');
    if (results.some((r) => r.pass === false || r.rawPass === false || r.localRidgePass === false))
        process.exitCode = 1;
}
