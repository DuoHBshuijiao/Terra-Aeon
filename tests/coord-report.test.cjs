const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadCoordReport() {
    const file = path.join(__dirname, '..', 'site', 'engine', 'app', 'coord-report.js');
    const code = fs.readFileSync(file, 'utf8');
    const sandbox = { globalThis: {} };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(code, sandbox, { filename: file });
    assert.ok(sandbox.CoordReport, 'CoordReport should register on globalThis');
    return sandbox.CoordReport;
}

test('coord-report formats coordinates, wind, and ocean currents accurately', () => {
    const cr = loadCoordReport();
    assert.equal(cr.formatCoords(35.214, 121.432), '35.21°N, 121.43°E');
    assert.equal(cr.formatCoords(-12.5, -77.04, 1), '12.5°S, 77.0°W');
    assert.equal(cr.formatWind([0.1, 0.2]), '静风');
    assert.equal(cr.formatWind([0, -5]), '北风 5.0 m/s');
    assert.equal(cr.formatWind([-4, 0]), '东风 4.0 m/s');
    assert.equal(cr.formatCurrent([0, 0.5]), '向北 · 0.50 m/s');
    assert.equal(cr.formatCurrent([0.02, 0.02]), '微弱（0.03 m/s）');
    assert.equal(cr.formatCurrent(null), null);
});

test('coord-report formats full land coordinate report in expected section order', () => {
    const cr = loadCoordReport();
    const report = cr.formatReport({
        worldName: '泰拉',
        title: '大梁帝国',
        probe: {
            lat: 31.23,
            lon: 121.47,
            elev: 18,
            land: true,
            lake: false,
            lakeDepth: null,
            tann: 16.4,
            pann: 1180,
            ts: 26.8,
            ps: 450,
            pres: 1006,
            referencePressure: 1008,
            wind: [-3.5, 4.2],
            monsoon: 3.1,
            currentHeat: 1.4,
            current: null,
            climateCell: {
                tmax: 28.1,
                tmin: 4.5,
                warmMonths: 8,
                temperatures: [15.0, 26.8, 17.5, 6.3],
                rain: [260, 450, 290, 180],
                summerRain: 450,
                winterRain: 180,
                annualRunoff: 520,
                seasonRunoff: 210
            },
            seasons: [
                { ts: 15.0, ps: 260, pres: 1014, referencePressure: 1016, wind: [-2.0, 1.5], monsoon: 0.6, runoff: 110 },
                { ts: 26.8, ps: 450, pres: 1006, referencePressure: 1008, wind: [-3.5, 4.2], monsoon: 3.1, runoff: 210 },
                { ts: 17.5, ps: 290, pres: 1015, referencePressure: 1017, wind: [-1.0, -2.0], monsoon: -0.4, runoff: 130 },
                { ts: 6.3, ps: 180, pres: 1024, referencePressure: 1026, wind: [2.8, -4.5], monsoon: -2.4, runoff: 70 }
            ]
        },
        rows: {
            landform: [['地貌', '平原 · 冲积平原']],
            elev: [['海拔', '18 m']],
            plate: [['所属板块', '东陆板块'], ['板块类型', '大陆板块']],
            basin: [['流域', '清江流域'], ['汇水面积', '420,000 km²']],
            flow: [['全年估计流量', '12,400 m³/s']],
            koppen: [['气候', 'Cfa 亚热带湿润气候']],
            tann: [['年均气温', '16.4 °C']],
            pann: [['年降水', '1180 mm']],
            climateLimits: [['估计最暖月 / 最冷月', '28.1 / 4.5 °C']],
            biome: [['群系', '亚热带常绿阔叶林']],
            veg: [['植被覆盖', '68%']],
            soil: [['土壤', '冲积土']],
            soilfert: [['土壤肥力', '84%']],
            agri: [['农业潜力', '91 分']],
            hab: [['宜居度', '88 分']],
            pop: [['本格人口密度', '142 人/km²']],
            culture: [['文明', '东华 · 梁楚']],
            language: [['语言', '梁语']],
            religion: [['宗教', '礼天教']],
            province: [['省份', '吴郡 · 京畿']],
            polity: [['政体', '帝国']]
        },
        landmark: {
            kindLabel: '城市',
            name: '临海城',
            rows: [['人口', '285,000 人']]
        }
    });

    const idxGeo = report.indexOf('【基本地理】');
    const idxMonsoon = report.indexOf('【季风与洋流】');
    const idxClimate = report.indexOf('【降水与全年气温】');
    const idxEco = report.indexOf('【生态与土壤】');
    const idxHuman = report.indexOf('【人文数据】');
    const idxLandmark = report.indexOf('【所在城市】');

    assert.ok(idxGeo >= 0 && idxMonsoon > idxGeo && idxClimate > idxMonsoon && idxEco > idxClimate && idxHuman > idxEco && idxLandmark > idxHuman);
    assert.match(report, /泰拉 · 大梁帝国（31\.23°N, 121\.47°E）/);
    assert.match(report, /冬夏主风向反转明显/);
    assert.match(report, /洋流对陆地气温贡献：\+1\.4 °C/);
    assert.match(report, /春分：气温 15\.0 °C \| 降水 260 mm\/季/);
    assert.match(report, /夏至：气温 26\.8 °C \| 降水 450 mm\/季/);
    assert.match(report, /秋分：气温 17\.5 °C \| 降水 290 mm\/季/);
    assert.match(report, /冬至：气温 6\.3 °C \| 降水 180 mm\/季/);
    assert.match(report, /本格人口密度：142 人\/km²/);
    assert.match(report, /省份：吴郡 · 京畿/);
    assert.match(report, /名称：临海城/);
});

test('coord-report formats ocean coordinate without empty land/human sections', () => {
    const cr = loadCoordReport();
    const report = cr.formatReport({
        title: '海洋',
        probe: {
            lat: -20.5,
            lon: 160.25,
            elev: -3800,
            land: false,
            lake: false,
            lakeDepth: null,
            tann: 24.5,
            pann: 1500,
            ts: 25.0,
            ps: 380,
            pres: 1012,
            referencePressure: 1012,
            wind: [-6.0, 2.0],
            monsoon: -0.2,
            currentHeat: -0.8,
            current: [-0.35, 0.25],
            climateCell: null,
            seasons: [
                { ts: 25.0, ps: 380, pres: 1012, referencePressure: 1012, wind: [-6.0, 2.0], monsoon: -0.2, runoff: null },
                { ts: 22.0, ps: 290, pres: 1017, referencePressure: 1017, wind: [-5.2, 1.8], monsoon: -0.3, runoff: null },
                { ts: 24.5, ps: 350, pres: 1013, referencePressure: 1013, wind: [-5.8, 1.9], monsoon: -0.1, runoff: null },
                { ts: 27.2, ps: 480, pres: 1009, referencePressure: 1009, wind: [-6.4, 2.1], monsoon: 0.1, runoff: null }
            ]
        },
        rows: {
            elev: [['水深', '3800 m']],
            plate: [['所属板块', '南洋板块'], ['板块类型', '大洋板块']],
            sst: [['海表气温', '25.0 °C']]
        }
    });

    assert.match(report, /地表类型：海洋/);
    assert.match(report, /洋流海温异常：−0\.8 °C/);
    assert.match(report, /表层洋流：向西北 · 0\.43 m\/s/);
    assert.match(report, /全年海表均温：24\.7 °C/);
    assert.match(report, /夏至：海温 22\.0 °C/);
    assert.equal(report.includes('【生态与土壤】'), false);
    assert.equal(report.includes('【人文数据】'), false);
});
