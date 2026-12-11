'use strict';
const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');

const dir = __dirname;
esbuild.buildSync({
  entryPoints: [path.join(dir, 'preview-control.jsx')],
  bundle: true,
  outfile: path.join(dir, 'control-bundle.js'),
  loader: { '.jsx': 'jsx' },
  define: { 'process.env.NODE_ENV': '"production"' },
  platform: 'browser',
  format: 'iife',
  logLevel: 'warning',
});
console.log('control bundle OK', fs.statSync(path.join(dir, 'control-bundle.js')).size, 'bytes');
