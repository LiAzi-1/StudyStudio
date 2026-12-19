'use strict';
/**
 * 轻量审计日志（W11-数据安全）。
 * 记录同步、备份、恢复、冲突处理、设置导入导出等敏感操作，落到 userData/audit-log.jsonl。
 * 只追加、按行存储、容量封顶（默认保留最近 2000 条），不含任何密钥。
 */

const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const FILE_NAME = 'audit-log.jsonl';
const MAX_LINES = 2000;

function filePath() {
  return path.join(app.getPath('userData'), FILE_NAME);
}

function readLines() {
  try {
    return fs.readFileSync(filePath(), 'utf8').split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

function append(entry = {}) {
  try {
    const item = {
      at: new Date().toISOString(),
      action: String(entry.action || 'unknown'),
      detail: entry.detail ? String(entry.detail).slice(0, 500) : '',
      ok: entry.ok !== false,
    };
    const lines = readLines();
    lines.push(JSON.stringify(item));
    const trimmed = lines.length > MAX_LINES ? lines.slice(-MAX_LINES) : lines;
    fs.writeFileSync(filePath(), `${trimmed.join('\n')}\n`, 'utf8');
    return { success: true };
  } catch (error) {
    return { success: false, error: error?.message || String(error) };
  }
}

function list({ limit = 200 } = {}) {
  const lines = readLines();
  const take = Math.max(1, Math.min(Number(limit) || 200, MAX_LINES));
  const items = lines
    .slice(-take)
    .map((line) => {
      try { return JSON.parse(line); } catch { return null; }
    })
    .filter(Boolean)
    .reverse();
  return { success: true, items, total: lines.length };
}

function clear() {
  try {
    fs.rmSync(filePath(), { force: true });
  } catch { /* 忽略 */ }
  return { success: true };
}

module.exports = { append, list, clear, FILE_NAME };
