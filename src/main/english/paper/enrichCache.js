'use strict';
/**
 * 内置词典「补充信息」持久化缓存：英英释义 / 单词例句 / 短语搭配 / 中文义项 / 音标。
 * - 文件与内置词典同目录：data/dict/enrich-cache.json
 * - 预取脚本批量写入、运行时 wordInfo 优先读这里（命中即瞬时、且离线可用）
 * - 整表 JSON 落盘，原子替换；批量时按需 flush()。
 */

const fs = require('fs');
const path = require('path');

let map = null;
let filePath = '';

function resolveFile() {
  if (filePath) return filePath;
  try {
    const dict = require('./dict.js');
    const st = dict.stats && dict.stats();
    if (st && st.file) {
      filePath = path.join(path.dirname(st.file), 'enrich-cache.json');
      return filePath;
    }
  } catch { /* 忽略 */ }
  const candidates = [
    process.env.STUDYSTUDIO_ENRICH_CACHE,
    'D:/StudyStudio/plugins/english-learning/data/dict/enrich-cache.json',
    path.join(__dirname, '../../../../plugins/english-learning/data/dict/enrich-cache.json'),
  ].filter(Boolean);
  filePath = candidates.find((p) => {
    try { return fs.existsSync(path.dirname(p)); } catch { return false; }
  }) || candidates[0];
  return filePath;
}

function key(word) {
  return String(word || '').toLowerCase().trim();
}

function load() {
  if (map) return map;
  map = new Map();
  const file = resolveFile();
  try {
    if (fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8') || '{}');
      for (const [k, v] of Object.entries(raw)) map.set(k, v);
    }
  } catch { /* 损坏则从空开始 */ }
  return map;
}

function get(word) {
  load();
  return map.get(key(word)) || null;
}

function has(word) {
  load();
  return map.has(key(word));
}

function put(word, value) {
  load();
  const k = key(word);
  if (!k || !value) return;
  map.set(k, value);
  dirty = true;
}

let dirty = false;

function count() {
  load();
  return map.size;
}

function words() {
  load();
  return Array.from(map.keys());
}

function flush() {
  if (!dirty || !map) return false;
  const file = resolveFile();
  try {
    const obj = {};
    for (const [k, v] of map) obj[k] = v;
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(obj));
    fs.renameSync(tmp, file);
    dirty = false;
    return true;
  } catch { return false; }
}

module.exports = { load, get, has, put, count, words, flush, file: resolveFile };
