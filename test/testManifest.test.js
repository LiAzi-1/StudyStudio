'use strict';

/**
 * 测试清单门禁：
 * 1) test/ 下每个 *.test.js 必须出现在 unitTests / dbTests / pendingTests 之一，且只能出现一次；
 * 2) 清单里登记的文件必须真实存在。
 * 新增测试若忘记登记，本用例会失败并指出文件名。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const manifest = require('../scripts/test-manifest.js');

const TEST_DIR = path.resolve(__dirname);

test('测试清单覆盖 test/ 下所有 *.test.js，且无重复、无失效条目', () => {
  const actual = fs.readdirSync(TEST_DIR)
    .filter((name) => name.endsWith('.test.js'))
    .sort();

  const listed = [
    ...manifest.unitTests,
    ...manifest.dbTests,
    ...manifest.pendingTests.map((item) => item.file),
  ];

  const duplicates = listed.filter((name, index) => listed.indexOf(name) !== index);
  assert.deepEqual(duplicates, [], `清单中存在重复登记：${duplicates.join(', ')}`);

  const missing = actual.filter((name) => !listed.includes(name));
  assert.deepEqual(missing, [], `以下测试文件尚未登记到 scripts/test-manifest.js：${missing.join(', ')}`);

  const stale = listed.filter((name) => !actual.includes(name));
  assert.deepEqual(stale, [], `清单中登记了不存在的测试文件：${stale.join(', ')}`);
});
