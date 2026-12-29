"use strict";
// Hydro.simulate 全链路冒烟：星球→气候→水文在合成 cfg 上完整跑通。
// 背景：径流累积抽 Rust 内核时 section 3 的解构丢了 order/nOrd，
// 后续节引用未定义变量会抛 ReferenceError；此测试钉住全路径不抛错。
const assert = require("node:assert/strict");
const test = require("node:test");
global.self = global.window = global;
const R = require("node:path").join(__dirname, "..", "site/engine/");
require(R + "app/config.js");
for (const n of ["noise-core", "noise", "military", "terrain-coast", "planet", "climate-normals", "climate", "soil", "hydro"])
  require(R + "core/" + n + ".js");
Hydro.bindPriorityFloodFallback();
Hydro.bindRunoffFallback();
const state = Config.defaults();
state.seed = 602423356;
state.res = 360;
const cfg = Config.toCfg(state);
const planet = Planet.build(cfg, () => {});
const weather = Climate.simulate(planet, cfg, () => {});
const derived = Climate.derive(planet, weather, cfg, () => {});

test("Hydro.simulate 全路径跑通且水系非空（JS 兜底）", () => {
  const hydro = Hydro.simulate(planet, derived, cfg, () => {});
  assert.ok(hydro && hydro.q, "返回流量场");
  let wet = 0, rivers = 0;
  for (let i = 0; i < hydro.q.length; i++) { if (hydro.q[i] > 0) wet++; if (hydro.stream && hydro.stream[i]) rivers++; }
  assert.ok(wet > 0, "有径流格");
  assert.ok(hydro.down && hydro.down.length === hydro.q.length, "下游方向场完整");
});

test("an outlet conflict does not erase upstream mountain bends", () => {
  const guide = [], candidate = [];
  for (let i = 0; i <= 40; i++) {
    guide.push(i, 10);
    candidate.push(i, i === 0 || i === 40 ? 10 : 10.6);
  }
  guide.push(35, 10.04, 42, 10.04);
  candidate.push(35, 10.04, 42, 10.04);
  const offsets = [0, 41, 43];
  const points = candidate.slice();
  Hydro.constrainRiverBends(points, guide, offsets, 2, 128, new Set([0]));
  assert.equal(points[15], candidate[15], "retain upstream curvature");
  assert.deepEqual(points.slice(70), guide.slice(70), "restore the outlet without crossing its neighbour");
  assert.deepEqual(points.slice(0, 2), guide.slice(0, 2));
});

test("mountain bends preserve routing, discharge, junctions and the vertex layout", () => {
  const fallback = Hydro.simulate(planet, derived, { ...cfg, terrainV: 1 }, () => {});
  const natural = Hydro.simulate(planet, derived, { ...cfg, terrainV: 2 }, () => {});
  for (const key of ["down", "q", "lake", "dispElev"]) assert.deepEqual(natural[key], fallback[key], key);
  const a = fallback.rivers, b = natural.rivers;
  assert.deepEqual(b.offs, a.offs);
  assert.deepEqual(b.cells, a.cells);
  let moved = 0;
  for (let r = 1; r < a.offs.length; r++) {
    const start = a.offs[r - 1], end = a.offs[r];
    for (let i = start; i < end; i++) {
      const k = 7 * i;
      const same = a.pts[k] === b.pts[k] && a.pts[k + 1] === b.pts[k + 1];
      if (i === start || i === end - 1) assert.ok(same, 'pinned river junction');
      if (!same) moved++;
      for (let j = 2; j < 7; j++) assert.equal(b.pts[k + j], a.pts[k + j]);
    }
  }
  assert.ok(moved > 0, 'the fixture must exercise a mountain bend');
});
