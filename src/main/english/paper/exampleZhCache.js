'use strict';
/**
 * 例句中文译文「按句」持久化缓存：key = 规整后句子文本的短哈希，value = 中文译文。
 *
 * 为什么要单独一个文件，而不是塞进 enrich-cache.json：
 *  - enrich-cache.json 有 18MB，每次翻译一句就整表重写太亏；
 *  - 例句译文是「按句子」共享的：同一句英文无论出现在哪个单词、哪本词库，都只翻一次；
 *  - 这个文件只装翻译过的句子，小、快、可增量落盘。
 *
 * 与 enrichCache.js 同目录：data/dict/example-zh-cache.json
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let map = null;
let filePath = '';
let dirty = false;

function resolveFile() {
  if (filePath) return filePath;
  try {
    const dict = require('./dict.js');
    const st = dict.stats && dict.stats();
    if (st && st.file) {
      filePath = path.join(path.dirname(st.file), 'example-zh-cache.json');
      return filePath;
    }
  } catch { /* 忽略 */ }
  const candidates = [
    process.env.STUDYSTUDIO_EXAMPLE_ZH_CACHE,
    'D:/StudyStudio/plugins/english-learning/data/dict/example-zh-cache.json',
    path.join(__dirname, '../../../../plugins/english-learning/data/dict/example-zh-cache.json'),
  ].filter(Boolean);
  filePath = candidates.find((p) => {
    try { return fs.existsSync(path.dirname(p)); } catch { return false; }
  }) || candidates[0];
  return filePath;
}

function normalize(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

function key(text) {
  const t = normalize(text);
  if (!t) return '';
  return crypto.createHash('sha1').update(t.toLowerCase()).digest('hex').slice(0, 16);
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

function get(text) {
  load();
  const k = key(text);
  return k ? (map.get(k) || '') : '';
}

function has(text) {
  load();
  const k = key(text);
  return k ? map.has(k) : false;
}

function put(text, zh) {
  load();
  const k = key(text);
  const z = normalize(zh);
  if (!k || !z) return;
  if (map.get(k) === z) return;
  map.set(k, z);
  dirty = true;
}

function count() {
  load();
  return map.size;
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

module.exports = { get, has, put, count, normalize, key, flush, file: resolveFile };
