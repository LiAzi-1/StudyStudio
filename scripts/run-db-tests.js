'use strict';
/**
 * better-sqlite3 是为 Electron 的 Node ABI 编译的，直接 `node --test` 会报 NODE_MODULE_VERSION 不匹配。
 * 这里用 `ELECTRON_RUN_AS_NODE=1 electron --test` 运行数据层用例，跨平台（Windows / macOS / Linux）一致。
 */

const { spawnSync } = require('node:child_process');
const path = require('node:path');

const electronPath = require('electron');
const manifest = require('./test-manifest.js');
const files = manifest.dbTests.map((file) => path.resolve(__dirname, '..', 'test', file));

const result = spawnSync(electronPath, ['--test', '--test-concurrency=1', ...files], {
  stdio: 'inherit',
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  timeout: 180000,
});

process.exit(typeof result.status === 'number' ? result.status : 1);