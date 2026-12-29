'use strict';

const { buildSync } = require('esbuild');
const fs = require('node:fs');
const path = require('node:path');

// This is a stand-alone modelling study, never loaded in the game or the workers.
const dest = path.resolve(__dirname, '../build/globe-assets');
fs.mkdirSync(dest, { recursive: true });
const { outputFiles } = buildSync({
    entryPoints: [path.join(__dirname, 'globe-assets.mjs')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    write: false,
    minify: true,
    legalComments: 'inline'
});
const template = fs.readFileSync(path.join(__dirname, 'globe-assets.html'), 'utf8');
const html = template.replace('/*bundle*/', () => outputFiles[0].text.replaceAll('</script', '<\\/script'));
fs.writeFileSync(path.join(dest, 'index.html'), html);
console.log(path.join(dest, 'index.html'));
