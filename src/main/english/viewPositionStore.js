'use strict';
/**
 * 英语「观看单词」停留位置共享存储。
 *
 * 桌面端（Electron IPC）与平板端（互通 HTTP）读写同一个 JSON 文件，
 * 让「上次停留在哪个词库、第几张卡、小测进度」在两端口径一致、互相续读。
 * 文件与练习数据库同目录（与 speech-cache 同一套定位方式）。
 */
const fs = require('fs');
const path = require('path');

let ctx = { getDb: null, filePath: '' };

function attach(next = {}) {
  if (next && typeof next === 'object') ctx = { ...ctx, ...next };
}

function resolveFile() {
  if (ctx.filePath) return ctx.filePath;
  let base = '';
  try {
    const db = ctx.getDb ? ctx.getDb() : null;
    const file = db && db.name;
    if (file && file !== ':memory:') base = path.dirname(file);
  } catch { base = ''; }
  if (!base) base = path.join(process.cwd(), 'data');
  return path.join(base, 'english-view-position.json');
}

function get() {
  try {
    return JSON.parse(fs.readFileSync(resolveFile(), 'utf8')) || {};
  } catch {
    return {};
  }
}

function set(value) {
  try {
    const file = resolveFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value && typeof value === 'object' ? value : {}));
  } catch { /* 存储不可用时忽略 */ }
  return get();
}

module.exports = { attach, get, set };
