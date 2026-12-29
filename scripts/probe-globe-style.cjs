'use strict';

// Isolated local study. Only the offline page imports the alternate meshes.
const path = require('node:path');
const fs = require('node:fs');
const { buildSync } = require('esbuild');

const sites = [
    { label: '山地常绿林', lat: 5.12868, lon: 162.29779 },
    { label: '高山雪坡', lat: -16.158910845588238, lon: 129.93158481919141 }
];

function sampleSites() {
    const { makeWorld } = require('./probe-globe.cjs');
    const state = Config.defaults();
    state.seed = 111;
    state.a.radius = '5200';
    state.res = 1088;
    const world = makeWorld(Config.toCfg(state));
    const { W, H } = world.P,
        renderer = Render.create(world);
    const n = 161,
        step = 4;
    const sy = (step * W) / (2 * Math.PI * world.cfg.radius * 1000);
    return sites.map(({ lat, lon, label }) => {
        const sx = sy / Math.cos((lat * Math.PI) / 180);
        const x = W * (0.5 + lon / 360),
            y = H * (0.5 - lat / 180);
        const grid = renderer.sampleGlobeGrid(x - 80 * sx, y - 80 * sy, sy, n, n, step / 1000, sx);
        const k = Math.floor(y) * W + Math.floor(x);
        const encode = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64');
        return {
            label,
            lat,
            lon,
            n,
            step,
            biome: world.Cl.biome[k],
            veg: world.Cl.veg[k],
            height: encode(grid.elevation),
            water: encode(grid.water)
        };
    });
}

function buildPage(samples, dir) {
    fs.mkdirSync(dir, { recursive: true });
    const code = buildSync({
        entryPoints: [path.join(__dirname, 'globe-style-view.mjs')],
        bundle: true,
        write: false,
        format: 'iife',
        platform: 'browser',
        minify: true,
        legalComments: 'inline',
        define: { SAMPLE_SITES: JSON.stringify(samples) }
    }).outputFiles[0].text;
    const page = fs.readFileSync(path.join(__dirname, 'globe-style-view.html'), 'utf8');
    const inject = () => code.replaceAll('</script', '<\\/script');
    const target = path.join(dir, 'index.html');
    fs.writeFileSync(target, page.replace('/*bundle*/', inject));
    return target;
}

if (require.main === module) console.log(buildPage(sampleSites(), path.resolve(__dirname, '../build/globe-style')));
module.exports = { sampleSites, buildPage };
