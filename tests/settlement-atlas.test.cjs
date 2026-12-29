const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function engine(...scripts) {
    const scope = { performance };
    scope.window = scope.self = scope;
    vm.createContext(scope);
    for (const script of scripts) {
        const file = path.join(__dirname, '../site/engine', script + '.js');
        vm.runInContext(fs.readFileSync(file, 'utf8'), scope, { filename: file });
    }
    return scope;
}

test('城外完整河段按米绘制，经过弯道和缩放仍保留全宽，远景只用地图线', () => {
    const { Hydro } = engine('core/hydro');
    const window = { AtlasViewport: {}, MapIcons: {}, Hydro };
    const arcs = [];
    class Path2D {
        moveTo() {}
        lineTo() {}
        closePath() {}
        arc(x, y, r) {
            arcs.push(r * 1000);
        }
    }
    const script = fs.readFileSync(path.join(__dirname, '../site/engine/app/map.js'), 'utf8');
    vm.runInNewContext(script, { window, Path2D, matchMedia: () => ({ matches: false }) });
    const map = Object.assign(Object.create(window.MapView.prototype), {
        W: 64,
        H: 32,
        kmPerGrid: 1,
        vw: 800,
        vh: 600,
        app: { aux: {} },
        paths: { rivers: {} },
        newPath: () => new Path2D(),
        draftGeography: () => null,
        d: {
            qth: 25,
            rivers: {
                pts: [9, 16, 100, 0, 0, 0, 0, 10, 16, 100, 0, 0, 0, 0, 11, 17, 100, 0, 0, 0, 0],
                widths: [0, 72, 0],
                offs: [0, 3]
            }
        }
    });
    const ctx = { save() {}, restore() {}, scale() {}, fill() {} };
    const { beds } = map.riverPaths(null);
    for (const s of [200, 800, 3200, 1]) {
        map.view = { s, x: 400 - 10 * s, y: 300 - 16 * s };
        arcs.length = 0;
        map.drawRiverBeds(ctx, beds, 0, 3, [0.55, 0.8, 1.15, 1.6, 2.3], 2.4);
        assert.deepEqual(arcs, s === 1 ? [] : [10.5, 10.5, 36, 36]);
    }
});

function atlas() {
    const { MapDetail } = engine('app/map-detail');
    const detail = Object.create(MapDetail.prototype);
    detail.map = {
        W: 360,
        H: 180,
        vw: 800,
        vh: 600,
        dpr: 2,
        d: {},
        app: { aux: { cities: true } },
        view: { s: 32000, x: 0, y: 0 },
        maxScale: () => 48,
        minScale: () => 1,
        kmPerGrid: 100,
        toGrid: () => [360.01, 30.001]
    };
    detail.frame = { originX: 359.999, originY: 30, metresX: 50000, metresY: 100000, half: 1500 };
    detail.entry = { inline: true, base: 48 };
    detail.renderer = {};
    return detail;
}

test('聚落加载期间不回退倍率，跨日期线按两轴实际米数取景，拖出图幅不改相机', () => {
    const d = atlas();
    assert.equal(d.scale(64000, 400, 300), 64000);
    assert.equal(d.scale(1e7, 400, 300), 800000);
    const before = { ...d.map.view };
    d.constrain();
    assert.ok(Math.abs(d.camera.cx - 550) < 1e-6);
    assert.ok(Math.abs(d.camera.cy - 100) < 1e-6);
    assert.equal(d.camera.stretch, 2);
    assert.equal(d.camera.s, 0.32);
    d.map.toGrid = () => [0.999, 30];
    d.constrain();
    assert.ok(Math.abs(d.camera.cx - 50000) < 1e-6);
    assert.deepEqual(d.map.view, before);
});

test('邻城仅选择与视口相交的有人聚落，路口对齐后才裁世界道路', () => {
    const d = atlas();
    const city = { kind: 'city', x: 359.999, y: 30, item: { pop: 8000 }, radius: 1500 };
    d.index = [city, { ...city, x: 200 }, { ...city, item: { pop: 0 } }, { ...city, kind: 'fort' }];
    assert.equal(d.visibleTowns().length, 1);
    assert.equal(d.visibleTowns()[0], city);
    const roads = [{ pts: [-2000, 0, 2000, 0] }],
        streets = [{ cls: 0, pts: [-1500, 0, 0, 0] }];
    assert.equal(d.connectedRoads(1500, roads, streets), false);
    streets.push({ cls: 0, pts: [0, 0, 1500, 0] });
    assert.equal(d.connectedRoads(1500, roads, streets), true);
    assert.equal(d.connectedRoads(1500, [], streets), false);
});

test('表音文化优先于借用的编号，手选传统优先，未知库使用乡土建筑', () => {
    const g = engine('town/building-traditions', 'town/building-materials', 'town/civic-prefabs', 'town/town-view');
    const ids = {
        cordillera: 'cordillera',
        savanna: 'savanna',
        desert: 'mideast',
        steppe: 'steppe',
        island: 'archipelago',
        roman: 'mediterranean',
        maritime: 'mediterranean',
        celtic: 'celtic',
        germanic: 'west',
        slavic: 'slavic'
    };
    for (const [id, key] of Object.entries(ids)) {
        assert.equal(g.chooseTradition({ id: 'phono-' + id, style: 0 }), key);
    }
    assert.equal(g.chooseTradition({ id: 'phono-steppe', plan: { tradition: 'fjord' } }), 'fjord');
    assert.equal(g.chooseTradition({ id: 'east-hybrid' }), 'japanese');
    assert.equal(g.chooseTradition({ id: 'han-classical' }), 'east');
    assert.equal(g.chooseTradition({ id: 'unknown', style: 0, cat: 'agrarian' }), 'local');
    assert.equal(g.chooseTradition(null), 'local');
    for (const [key, t] of Object.entries(g.TRADITIONS)) {
        assert.equal(g.TownView.AXIS_LABEL.culture[key], t.label);
        assert.ok(g.CULTURE[key].length);
        const recipe = g.TownCivicPrefabs.traditions[key];
        for (const part of recipe.slice(3)) assert.ok(g.TownCivicPrefabs.modules[part], part);
    }
});

test('山地沿等高线组织街坊，缺水区和多雨区采用不同屋顶和院落', () => {
    const g = engine(
        'town/rng',
        'town/archipelago-shelf',
        'town/building-traditions',
        'town/building-materials',
        'town/civic-prefabs',
        'town/styles',
        'town/government',
        'town/fortify'
    );
    const input = {
        key: { worldSeed: 8, cityIndex: 1, gridW: 360, year: 1 },
        city: { population: 12000, tier: 'town', lib: { id: 'unknown' } },
        climate: { precipMm: 150 }
    };
    const axes = { culture: 'local', terrain: 'valley', material: 'stone' };
    const dry = g.resolveParams(axes, input, 0);
    input.climate.precipMm = 1500;
    const wet = g.resolveParams(axes, input, 0);
    assert.equal(dry.roof, 'flat');
    assert.equal(wet.roof, 'gable');
    assert.ok(dry.plans.court > wet.plans.court);
    assert.equal(wet.terraces, true);
    input.city.lib.plan = { plan: 'grid' };
    assert.equal(g.resolveCity(input, {}, axes, wet, {}, () => 0.5).plan, 'organic');
    assert.equal(g.resolveCity(input, { plan: 'grid' }, axes, wet, {}, () => 0.5).plan, 'grid');
    input.city.tier = 'site';
    const village = g.resolveCity(input, {}, axes, wet, {}, () => 0.5);
    assert.equal(village.kind, 'town');
    assert.equal(village.wall, 'none');
});

test('移出城郊后释放自动载入的聚落，继续缩放不会突然缩回地形上限', () => {
    const d = atlas();
    d.index = [];
    d.map.toGrid = () => [0.999, 30];
    d.constrain();
    let draws = 0;
    d.map.draw = () => draws++;
    d.release = () => {
        d.entry = null;
    };
    d.refreshTowns();
    assert.equal(d.entry, null);
    assert.equal(draws, 1);
    d.pick = () => null;
    assert.equal(d.scale(64000, 400, 300), 32000);
    assert.equal(d.scale(28000, 400, 300), 28000);
});

test('缺失文化库不套用首个词库，保留宗教信息、手工选项和改名', async () => {
    const { TownView } = engine('town/town-view');
    const city = {
        lib: { id: 'han-classical', plan: { tradition: 'east' } },
        naming: { roots: ['旧词根'], faith: { name: '星' } }
    };
    const names = { 'landmark|府署': '第一行政厅' };
    const result = await TownView.prepareLayout({ city }, { axes: { culture: 'fjord' }, names }, { lib: 'missing' });
    assert.equal(city.lib.id, 'missing');
    assert.equal(city.lib.plan, null);
    assert.equal(city.naming.roots.length, 0);
    assert.equal(city.naming.faith.name, '星');
    assert.equal(result.axes.culture, 'fjord');
    const label = { kind: 'landmark', text: '府署', localized: '行政厅', citySuffix: '行政厅' };
    assert.equal(TownView.displayLabel(label, '东港', {}), '东港行政厅');
    assert.equal(TownView.displayLabel(label, '东港', result.labelNames), '第一行政厅');
});

test('莫洛坦北侧两条次级路方向接近，保留两个出口，重叠线路只取高等级道路', () => {
    const g = engine('town/geom', 'town/skeleton');
    const roads = [
        { cls: 1, pts: [0, 0, 1789, -11673] },
        { cls: 1, pts: [0, 0, -123, -14175] },
        { cls: 2, pts: [0, 0, 1789, -11673] }
    ];
    const gates = roads.map(({ cls, pts }) => {
        const [outlet] = g.frameRoadEnds(pts, 2863);
        return { x: outlet[0], y: outlet[1], cls, outlet };
    });
    const merged = g.mergeGateApproaches(gates);
    assert.equal(merged.length, 2);
    assert.ok(merged.every((p) => p.cls === 1));
    assert.ok(Math.abs(merged[1].x - merged[0].x - 463.66) < 0.1);
    assert.equal(
        atlas().connectedRoads(
            2863,
            roads,
            merged.map((p) => ({ cls: 0, pts: [...p.outlet, 0, 0] }))
        ),
        true
    );
});

test('未标桥时仅从穿出城市的真实道路与河段交点选址，排除平行路和窗口外河段', () => {
    const g = engine('town/geom', 'town/skeleton');
    const input = {
        frame: { half: 500 },
        city: {},
        roads: [{ pts: [0, 0, 700, 0] }, { pts: [600, 0, 0, 0] }, { pts: [0, 20, 300, 20] }],
        rivers: [
            { pts: [230, -100, 50, 230, 100, 50] },
            { pts: [520, -100, 30, 520, 100, 30] },
            { pts: [0, 200, 15, 700, 200, 15] }
        ]
    };
    assert.deepEqual(
        Array.from(g.worldRoadCrossings(input), (p) => Array.from(p)),
        [[230, 0]]
    );
});

test('图幅边缘的河曲回到世界折线，城内河道和支流不平移', () => {
    const g = engine('town/landform');
    const channel = [-900, 70, 0, 120, 900, -85];
    g.alignChannelToAtlas(channel, [-1200, 0, 60, 1200, 0, 60], (x) => g.lfStep(120, 400, 1000 - Math.abs(x)));
    assert.deepEqual(channel, [-900, 0, 0, 120, 900, 0]);
});

test('桥位按最近经度副本换算，过期世界和窗口以外的桥不进入新城', async () => {
    const g = engine('town/town-view');
    const city = { lib: 'unknown' };
    g.app = {
        data: {
            W: 360,
            cities: [city],
            bridges: [
                [0.001, 30],
                [10, 30],
                [359.999, 31]
            ]
        }
    };
    const input = { frame: atlas().frame, city: { lib: { id: 'unknown' } }, key: { cityIndex: 0 }, rivers: [{}] };
    await g.TownView.prepareLayout(input, null, city);
    assert.equal(input.atlasBridges.length, 1);
    assert.ok(Math.abs(input.atlasBridges[0][0] - 100) < 1e-5);
    const next = { ...input, atlasBridges: undefined };
    await g.TownView.prepareLayout(next, null, { ...city });
    assert.equal(next.atlasBridges, undefined);
});
