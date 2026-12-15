// Optional vendor rebuild only. With three@0.171.0 and esbuild@0.24.2 installed
// under this directory or NODE_PATH, run: node vendor/three/build.cjs
const fs = require('node:fs');
const path = require('node:path');
const license = fs.readFileSync(path.join(__dirname, 'LICENSE'), 'utf8');
require('esbuild').buildSync({
  absWorkingDir: __dirname, nodePaths: process.env.NODE_PATH?.split(path.delimiter),
  entryPoints: ['preview.mjs'],
  bundle: true, minify: true, format: 'iife', globalName: 'ReviewThree',
  banner: {js: '/* Three.js 0.171.0\n' + license + '*/'},
  outfile: 'preview-0.171.0.js',
});

