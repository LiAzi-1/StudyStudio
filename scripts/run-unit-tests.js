'use strict';

/**
 * 单元测试运行器：从 scripts/test-manifest.js 读取清单并交给 node --test。
 * 新增测试只需在 test/ 下创建 *.test.js 并登记到清单（清单覆盖率由 testManifest.test.js 校验）。
 */

const { spawnSync } = require('node:child_process');
const path = require('node:path');
const manifest = require('./test-manifest.js');

const files = manifest.unitTests.map((file) => path.resolve(__dirname, '..', 'test', file));
const result = spawnSync(process.execPath, ['--test', ...files], {
  stdio: 'inherit',
  env: process.env,
});

process.exit(typeof result.status === 'number' ? result.status : 1);
