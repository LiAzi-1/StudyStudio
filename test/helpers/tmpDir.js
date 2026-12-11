'use strict';
/**
 * 测试临时目录统一入口。
 *
 * 背景：历史上大量 db 测试把工作目录建在项目根的 `.test-tmp/<prefix>-<时间戳>`，
 * 且只关闭数据库句柄、不删除目录，导致每跑一次 `npm test` 就在项目里堆一批
 * 复制了插件 fixture 与数据库的临时目录（曾累积到 1.9G、上千个目录）。
 *
 * 现在统一改为：
 *   1) 目录建在系统临时目录（os.tmpdir）下，不再占用项目空间；
 *   2) 进程退出时同步递归删除本进程创建的目录（node --test 每个测试文件独立子进程，
 *      db 句柄此时已释放，rmSync 可正常删除）。
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const created = [];
let hooked = false;

function ensureCleanupHook() {
  if (hooked) return;
  hooked = true;
  process.on('exit', () => {
    for (const dir of created) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* 忽略清理失败，避免影响退出码 */
      }
    }
  });
}

/**
 * 创建并登记一个系统临时目录。
 * @param {string} [prefix] 目录前缀（便于排查，建议以 `-` 结尾）
 * @returns {string} 临时目录绝对路径
 */
function makeTmpDir(prefix = 'studystudio-test-') {
  ensureCleanupHook();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  created.push(dir);
  return dir;
}

module.exports = { makeTmpDir };