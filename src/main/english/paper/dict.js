'use strict';
/**
 * 本地词典与标记校验（生词标记第一批）。
 * 数据：ECDICT 裁剪 JSON（words + forms），离线可用。
 * 职责：词形查询、编辑距离候选、word/phrase/sentence 推断、自动修正建议。
 * 不做长难句解析，不写任何表。
 */
const fs = require('fs');
const path = require('path');

const CANDIDATES = [
  process.env.STUDYSTUDIO_DICT,
  'D:/StudyStudio/plugins/english-learning/data/dict/ecdict-cet.json',
  path.join(__dirname, '../../../../plugins/english-learning/data/dict/ecdict-cet.json'),
].filter(Boolean);

const ctx = { file: '', words: null, forms: null };
const cache = { loaded: false, file: '' };

function load(file = '') {
  const target = file || CANDIDATES.find((candidate) => {
    try { return fs.existsSync(candidate); } catch { return false; }
  });
  if (!target || !fs.existsSync(target)) return false;
  if (cache.loaded && cache.file === target) return true;
  const raw = JSON.parse(fs.readFileSync(target, 'utf8'));
  ctx.file = target;
  ctx.words = raw.words || {};
  ctx.forms = raw.forms || {};
  cache.loaded = true;
  cache.file = target;
  return true;
}

function isReady() {
  return cache.loaded || load();
}

function normalizeWord(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/^[^a-z']+|[^a-z']+$/g, '');
}

function lookup(raw) {
  if (!isReady()) return null;
  const word = normalizeWord(raw);
  if (!word) return null;
  if (ctx.words[word]) return { word, ...ctx.words[word], matched: word };
  const lemma = ctx.forms[word];
  if (lemma && ctx.words[lemma]) return { word: lemma, ...ctx.words[lemma], matched: word };
  return null;
}

function lemmaCandidates(word) {
  const list = [];
  if (word.length > 4 && word.endsWith('ies')) list.push(`${word.slice(0, -3)}y`);
  if (word.length > 3 && word.endsWith('es')) list.push(word.slice(0, -2));
  if (word.length > 3 && word.endsWith('s')) list.push(word.slice(0, -1));
  if (word.length > 4 && word.endsWith('ied')) list.push(`${word.slice(0, -3)}y`);
  if (word.length > 3 && word.endsWith('ed')) list.push(word.slice(0, -2), word.slice(0, -1));
  if (word.length > 4 && word.endsWith('ing')) list.push(word.slice(0, -3), `${word.slice(0, -3)}e`);
  if (word.length > 4 && word.endsWith('er')) list.push(word.slice(0, -2), word.slice(0, -1));
  if (word.length > 4 && word.endsWith('est')) list.push(word.slice(0, -3), word.slice(0, -2));
  if (word.length > 5 && word.endsWith('ly')) list.push(word.slice(0, -2));
  return list;
}

function lookupLoose(raw) {
  const exact = lookup(raw);
  if (exact) return exact;
  const word = normalizeWord(raw);
  for (const candidate of lemmaCandidates(word)) {
    const hit = lookup(candidate);
    if (hit) return { ...hit, matched: word };
  }
  return null;
}

function lookupWithPhonetic(raw) {
  const word = normalizeWord(raw);
  const exact = lookup(word);
  if (exact && exact.p) return exact;
  for (const candidate of lemmaCandidates(word)) {
    const hit = lookup(candidate);
    if (hit && hit.p) return { ...hit, matched: word };
  }
  return exact || null;
}

function editDistance(a, b, max = 2) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const rows = a.length + 1;
  const cols = b.length + 1;
  const dp = Array.from({ length: rows }, () => new Array(cols).fill(0));
  for (let i = 0; i < rows; i += 1) dp[i][0] = i;
  for (let j = 0; j < cols; j += 1) dp[0][j] = j;
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + 1);
      }
    }
  }
  return dp[a.length][b.length];
}

function distanceLimit(word) {
  if (word.length <= 4) return 1;
  if (word.length <= 8) return 1;
  return 2;
}

function commonFix(word) {
  return word
    .replace(/rn/g, 'm')
    .replace(/vv/g, 'w')
    .replace(/cl/g, 'd')
    .replace(/l/g, 'i')
    .replace(/0/g, 'o')
    .replace(/1/g, 'l');
}

function suggest(raw, limit = 3) {
  if (!isReady()) return [];
  const word = normalizeWord(raw);
  if (!word || word.length < 3) return [];
  const fixed = commonFix(word);
  const max = distanceLimit(word);
  const hits = [];
  const seen = new Set();
  const candidates = [word, fixed];
  for (const base of candidates) {
    for (const [key, item] of Object.entries(ctx.words)) {
      if (Math.abs(key.length - base.length) > max + 1) continue;
      if (key[0] !== base[0] && base.length > 4) continue;
      const distance = editDistance(base, key, max);
      if (distance === 0 || distance > max) continue;
      const rank = distance * 100000 + (Number(item.frq) || 999999);
      if (seen.has(key)) continue;
      seen.add(key);
      hits.push({ word: key, translation: item.t || '', frq: Number(item.frq) || 0, distance, rank });
    }
  }
  return hits.sort((a, b) => a.rank - b.rank).slice(0, limit);
}

function inferKind(text) {
  const value = String(text || '').trim();
  const words = value.split(/\s+/).filter(Boolean);
  if (!value) return 'word';
  if (/[.!?。！？]["'”’)]*$/.test(value) && (words.length >= 5 || value.length >= 60)) return 'sentence';
  if (words.length <= 1) return 'word';
  if (words.length <= 4) return 'phrase';
  return 'sentence';
}

function translateOf(text) {
  const value = String(text || '').trim();
  const single = lookupLoose(value);
  if (single) return { word: single.word, translation: single.t || '', phonetic: single.p || '' };
  const words = value.split(/\s+/).filter(Boolean);
  if (words.length > 1) {
    const pieces = words.map((word) => {
      const hit = lookupLoose(word);
      return hit ? `${word}: ${String(hit.t || '').split('\n')[0].slice(0, 40)}` : '';
    }).filter(Boolean);
    if (pieces.length) return { word: value, translation: pieces.join('；'), phonetic: '' };
  }
  return null;
}

/**
 * 校验选区：推断类型、找漏字母、给出是否可自动修正。
 * 返回 { kind, corrected, suggestions, gloss, autoCorrect }。
 */
function validate(text) {
  const value = String(text || '').trim();
  const kind = inferKind(value);
  if (kind === 'sentence') {
    return { kind, corrected: value, suggestions: [], gloss: null, autoCorrect: false };
  }
  const gloss = translateOf(value);
  const words = value.split(/\s+/).filter(Boolean);
  const suggestions = [];
  let corrected = value;
  let autoCorrect = false;

  for (const word of words) {
    const hit = lookupLoose(word);
    if (hit) continue;
    const candidates = suggest(word, 3);
    if (!candidates.length) continue;
    suggestions.push({ original: word, candidates });
    const top = candidates[0];
    const second = candidates[1];
    const proper = /^[A-Z]/.test(word) && word.length > 2;
    const highFrequency = !top.frq || top.frq <= 20000;
    const dominant = !second
      || (top.frq > 0 && top.frq <= 1000 && (!second.frq || second.frq >= top.frq * 2));
    if ((candidates.length === 1 || dominant) && top.distance === 1 && !proper && highFrequency) {
      corrected = corrected.replace(word, top.word);
      autoCorrect = true;
    }
  }

  return {
    kind,
    corrected: autoCorrect ? corrected : value,
    suggestions,
    gloss: gloss || (autoCorrect ? translateOf(corrected) : null),
    autoCorrect,
  };
}

const MORPHOLOGY_PREFIXES = [
  ['under', '不足/在下'], ['inter', '之间'], ['super', '超过'], ['trans', '跨越'], ['anti', '反对'],
  ['auto', '自己'], ['mono', '单一'], ['multi', '多'], ['semi', '半'], ['fore', '前'], ['post', '后'],
  ['over', '过度'], ['pre', '之前'], ['pro', '向前'], ['mis', '错误'], ['dis', '否定/分离'],
  ['sub', '在下'], ['con', '共同'], ['com', '共同'], ['bio', '生命'], ['uni', '单一'], ['tri', '三'],
  ['re', '再/回'], ['de', '向下/去除'], ['ex', '向外'], ['en', '使/进入'], ['in', '不/进入'],
  ['im', '不/进入'], ['il', '不'], ['ir', '不'], ['co', '共同'], ['bi', '二'],
  ['un', '不/否定'], ['non', '不'],
];

const MORPHOLOGY_SUFFIXES = [
  ['ation', '名词：行为/状态'], ['ition', '名词：行为/状态'], ['sion', '名词：行为/状态'],
  ['tion', '名词：行为/状态'], ['ment', '名词：结果/状态'], ['ness', '名词：性质'],
  ['ance', '名词：状态'], ['ence', '名词：状态'], ['ship', '名词：关系/状态'],
  ['hood', '名词：身份/时期'], ['ism', '名词：主义'], ['ist', '名词：人'],
  ['able', '形容词：能…的'], ['ible', '形容词：能…的'], ['less', '形容词：没有…'],
  ['ous', '形容词：充满…'], ['ful', '形容词：充满…'], ['ive', '形容词：有…性质'],
  ['ity', '名词：性质'], ['ize', '动词：使…化'], ['ify', '动词：使…'],
  ['age', '名词：行为/集合'], ['ary', '形容词/名词'], ['al', '形容词：…的'],
  ['er', '名词：人/物'], ['or', '名词：人/物'], ['ly', '副词/形容词'], ['ic', '形容词：…的'],
];

const MORPHOLOGY_ROOTS = [
  ['spect', '看'], ['struct', '建造'], ['script', '写'], ['scrib', '写'], ['graph', '写/画'],
  ['phon', '声音'], ['photo', '光'], ['chron', '时间'], ['therm', '热'], ['hydr', '水'],
  ['micro', '小'], ['tele', '远'], ['audi', '听'], ['ceive', '拿'], ['cept', '拿'],
  ['tract', '拉'], ['vert', '转'], ['vers', '转'], ['ject', '投掷'], ['duct', '引导'],
  ['duc', '引导'], ['dict', '说'], ['port', '携带'], ['cred', '相信'], ['form', '形状'],
  ['miss', '送'], ['mit', '送'], ['fer', '带来'], ['pos', '放'], ['pon', '放'],
  ['vid', '看'], ['vis', '看'], ['ped', '脚'], ['man', '手'], ['geo', '地球'],
  ['bio', '生命'], ['log', '说/学'], ['scope', '看'], ['sound', '声音'], ['track', '轨迹'],
];

function morphology(raw) {
  const word = normalizeWord(raw);
  if (!word || word.length < 5 || /\s/.test(word)) return [];
  const parts = [];
  let rest = word;
  const prefix = MORPHOLOGY_PREFIXES
    .slice()
    .sort((a, b) => b[0].length - a[0].length)
    .find(([text]) => rest.startsWith(text) && rest.length - text.length >= 4);
  if (prefix) {
    parts.push({ type: 'prefix', text: prefix[0], meaning: prefix[1] });
    rest = rest.slice(prefix[0].length);
  }
  const suffix = MORPHOLOGY_SUFFIXES
    .slice()
    .sort((a, b) => b[0].length - a[0].length)
    .find(([text]) => rest.endsWith(text) && rest.length - text.length >= 4);
  if (suffix) rest = rest.slice(0, -suffix[0].length);

  const roots = MORPHOLOGY_ROOTS
    .slice()
    .sort((a, b) => b[0].length - a[0].length)
    .filter(([text]) => rest.includes(text) || word.includes(text))
    .slice(0, 3);
  const seen = new Set();
  for (const [text, meaning] of roots) {
    if (seen.has(text)) continue;
    seen.add(text);
    parts.push({ type: 'root', text, meaning });
  }
  if (suffix) parts.push({ type: 'suffix', text: suffix[0], meaning: suffix[1] });
  return parts;
}

function stats() {
  if (!isReady()) return { ready: false, file: '', words: 0, forms: 0 };
  return { ready: true, file: ctx.file, words: Object.keys(ctx.words).length, forms: Object.keys(ctx.forms).length };
}

module.exports = {
  load,
  isReady,
  lookup: lookupLoose,
  lookupPhonetic: lookupWithPhonetic,
  suggest,
  inferKind,
  translate: translateOf,
  validate,
  morphology,
  stats,
  editDistance,
};