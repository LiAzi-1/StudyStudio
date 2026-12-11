'use strict';
const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');

const dir = __dirname;
esbuild.buildSync({
  entryPoints: [path.join(dir, 'preview.jsx')],
  bundle: true,
  outfile: path.join(dir, 'bundle.js'),
  loader: { '.jsx': 'jsx' },
  define: { 'process.env.NODE_ENV': '"production"' },
  platform: 'browser',
  format: 'iife',
  logLevel: 'warning',
});
console.log('bundle OK', fs.statSync(path.join(dir, 'bundle.js')).size, 'bytes');
