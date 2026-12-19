'use strict';
/**
 * 离线词网（记忆树「同根词 / 可替换表达」的数据源）。
 *
 * 由 scripts/build-lexicon-index.js 预计算生成 lexicon-index.json：
 *   kin     同族词（词族 / 词形 / 前后缀派生 / 共享词根）
 *   variant 近义单词（wordlink 的同义词列）
 *   gloss   上述词的中文短释义
 *
 * 运行时只读、进程内缓存；文件缺失时静默降级为「只用词库卡片」，
 * 不阻断记忆树，也不碰数据库。
 */

const fs = require('fs');
const path = require('path');
const dataDir = require('../dataDir.js');
const { normalizeWord } = require('./wordFamily.js');

const FILE = 'dict/lexicon-index.json';
let cache = { loaded: false, file: '', data: null };

function candidates() {
  const list = [];
  const env = process.env.STUDYSTUDIO_LEXICON;
  if (env) list.push(env);
  try {
    if (dataDir.hasStore()) list.push(dataDir.resolve(FILE));
  } catch { /* 数据目录未初始化时退回静态路径 */ }
  list.push(path.join(__dirname, '../../../../plugins/english-learning/data', FILE));
  list.push('D:/StudyStudio/plugins/english-learning/data/dict/lexicon-index.json');
  return [...new Set(list.filter(Boolean))];
}

function load() {
  if (cache.loaded) return Boolean(cache.data);
  cache.loaded = true;
  for (const file of candidates()) {
    try {
      if (!fs.existsSync(file)) continue;
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!parsed || typeof parsed !== 'object') continue;
      cache.data = {
        kin: parsed.kin && typeof parsed.kin === 'object' ? parsed.kin : {},
        variant: parsed.variant && typeof parsed.variant === 'object' ? parsed.variant : {},
        gloss: parsed.gloss && typeof parsed.gloss === 'object' ? parsed.gloss : {},
      };
      cache.file = file;
      return true;
    } catch { /* 坏文件继续尝试下一个候选 */ }
  }
  cache.data = null;
  return false;
}

function pick(list, glossMap) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const text = String(raw || '').trim();
    if (!text) continue;
    out.push({ text, gloss: glossMap[text] || '' });
  }
  return out;
}

/**
 * 取某个词的离线同族 / 近义候选。只处理单个英文单词。
 * @param {string} word
 * @returns {{kin: Array<{text: string, gloss: string}>, variant: Array<{text: string, gloss: string}>}|null}
 */
function neighborsOf(word) {
  if (!load()) return null;
  const key = normalizeWord(word);
  if (!key) return null;
  const kin = pick(cache.data.kin[key], cache.data.gloss);
  const variant = pick(cache.data.variant[key], cache.data.gloss);
  if (!kin.length && !variant.length) return null;
  return { kin, variant };
}

function stats() {
  const ready = load();
  return {
    ready,
    file: cache.file,
    kin: ready ? Object.keys(cache.data.kin).length : 0,
    variant: ready ? Object.keys(cache.data.variant).length : 0,
  };
}

module.exports = { neighborsOf, stats, load };