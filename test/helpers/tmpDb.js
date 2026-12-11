'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** 创建独立临时目录 + 数据库路径；cleanup 会递归删除目录 */
function createTempDb(prefix = 'studystudio-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const dbPath = path.join(dir, 'test.db');
  return {
    dir,
    dbPath,
    cleanup() {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // Windows 上仍被句柄占用时忽略，由操作系统回收临时目录
      }
    },
  };
}

module.exports = { createTempDb };