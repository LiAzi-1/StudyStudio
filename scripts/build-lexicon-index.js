'use strict';
/**
 * 离线词网索引构建（对齐参考项目 orionsheep/wordlink 的连接思路）。
 *
 * 目标：让记忆树「同根词 / 可替换表达」不再只依赖用户词库里恰好有的卡片，
 * 而是从离线词表预计算一份稠密的词网：
 *   kin     —— 同族词：word_families 词族 + ECDICT 词形(exchange) + 常见前后缀派生 + 共享词根
 *   variant —— 可替换表达（近义单词）：word_fission_data 的同义词列
 *   gloss   —— 上述被引用词的中文短释义，供记忆树节点直接展示
 *
 * 输入（均可通过参数或环境变量覆盖）：
 *   --dict      ECDICT 裁剪词表 ecdict-cet.json（默认自动查找）
 *   --families  wordlink 的 word_families.csv（word,family_id）
 *   --fission   wordlink 的 word_fission_data.csv（…,synonym）
 * 产物：plugins/english-learning/data/dict/lexicon-index.json
 *       D:/StudyStudio/plugins/english-learning/data/dict/lexicon-index.json
 *
 * 说明：纯离线、可重复执行；缺任何一个源文件都只影响对应部分，不阻断构建。
 * 不参与判分，不改数据库。
 */

const fs = require('fs');
const path = require('path');
const { relateWords, familyScore } = require('../src/main/english/practice/wordFamily.js');

const ROOT = path.join(__dirname, '..');
const OUT_DIRS = [
  path.join(ROOT, 'plugins', 'english-learning', 'data', 'dict'),
  'D:/StudyStudio/plugins/english-learning/data/dict',
];

const DICT_CANDIDATES = [
  process.env.STUDYSTUDIO_DICT,
  path.join(ROOT, 'plugins', 'english-learning', 'data', 'dict', 'ecdict-cet.json'),
  'D:/StudyStudio/plugins/english-learning/data/dict/ecdict-cet.json',
].filter(Boolean);

const FAMILIES_CANDIDATES = [
  process.env.STUDYSTUDIO_WORD_FAMILIES,
  path.join(process.env.LOCALAPPDATA || '', 'Temp', 'wl', 'word_families.csv'),
  path.join(ROOT, '.test-tmp', 'wordlink', 'word_families.csv'),
].filter(Boolean);

const FISSION_CANDIDATES = [
  process.env.STUDYSTUDIO_WORD_FISSION,
  path.join(process.env.LOCALAPPDATA || '', 'Temp', 'wl', 'word_fission_data.csv'),
  path.join(ROOT, '.test-tmp', 'wordlink', 'word_fission_data.csv'),
].filter(Boolean);

// 只收「构词上真能成族」的前后缀，避免 reserve/serve 这类词源关系噪声
const DERIVATION_PREFIXES = ['un', 'non', 'in', 'im', 'il', 'ir', 'dis', 'mis', 'over', 'under',
  'pre', 'post', 'anti', 'semi', 'multi', 'auto', 'bio', 'micro', 'tele', 'inter', 'trans', 'super', 'sub', 'co'];
const DERIVATION_SUFFIXES = ['ment', 'tion', 'sion', 'ation', 'ness', 'ity', 'ance', 'ence',
  'able', 'ible', 'ive', 'ous', 'ful', 'less', 'al', 'ary', 'ory', 'ize', 'ise', 'ify',
  'ly', 'er', 'or', 'ist', 'ism', 'ic', 'ical'];

// 词根表（与 paper/dict.js 的 MORPHOLOGY_ROOTS 同源，只取长度≥4 的实义词根）
const ROOTS = ['spect', 'struct', 'script', 'scrib', 'graph', 'phon', 'photo', 'chron', 'therm',
  'hydr', 'micro', 'tele', 'audi', 'ceive', 'cept', 'tract', 'vert', 'vers', 'ject', 'duct',
  'duc', 'dict', 'port', 'cred', 'form', 'miss', 'mit', 'fer', 'pos', 'pon', 'vid', 'vis',
  'ped', 'geo', 'bio', 'log', 'scope'];

const KIN_MAX = 12;
const VARIANT_MAX = 10;
const ROOT_NEIGHBOR_MAX = 6;
const WORD_RE = /^[a-z][a-z'-]{2,23}$/;

function firstExisting(list) {
  for (const file of list) {
    try { if (file && fs.existsSync(file)) return file; } catch { /* ignore */ }
  }
  return '';
}

function normalizeWord(word) {
  return String(word || '').toLowerCase().replace(/[^a-z]/g, '');
}

/** ECDICT 释义 → 单行短释义（去技术义标签、截断），供节点展示 */
function shortGloss(raw) {
  const text = String(raw || '')
    .replace(/\\r\\n|\\n|\\r/g, '\n')
    .replace(/\r/g, '');
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  const kept = lines.filter((line) => !/^\[[^\]]+\]/.test(line));
  let merged = (kept.length ? kept : lines)
    .join('；')
    .replace(/[ \t]+/g, ' ')
    .replace(/；{2,}/g, '；')
    .replace(/^[；;，,\s]+|[；;，,\s]+$/g, '')
    .trim();
  if (merged.length > 34) merged = `${merged.slice(0, 34).replace(/[，,；;、\s]+$/, '')}…`;
  return merged;
}

function readCsvLine(line) {
  const out = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') { field += '"'; i += 1; } else { quoted = false; }
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { out.push(field); field = ''; } else field += ch;
  }
  out.push(field);
  return out;
}

function loadDict() {
  const file = firstExisting(DICT_CANDIDATES);
  if (!file) throw new Error('缺少 ECDICT 词表 ecdict-cet.json');
  const payload = JSON.parse(fs.readFileSync(file, 'utf8'));
  return { file, words: payload.words || {}, forms: payload.forms || {} };
}

function run() {
  const started = Date.now();
  const { file: dictFile, words, forms } = loadDict();
  console.log('dict:', dictFile, 'words:', Object.keys(words).length, 'forms:', Object.keys(forms).length);

  const vocab = new Set(Object.keys(words));
  const frqOf = (word) => {
    const n = Number(words[word]?.frq);
    return n > 0 ? n : 999999;
  };
  const glossOf = (word) => shortGloss(words[word]?.t);

  // word -> Set(同族词)
  const kin = new Map();
  const link = (a, b) => {
    const x = normalizeWord(a);
    const y = normalizeWord(b);
    if (!x || !y || x === y || !WORD_RE.test(x) || !WORD_RE.test(y)) return;
    if (!kin.has(x)) kin.set(x, new Set());
    if (!kin.has(y)) kin.set(y, new Set());
    kin.get(x).add(y);
    kin.get(y).add(x);
  };

  // 1) wordlink word_families：同一 family_id 的成员互连
  const familiesFile = firstExisting(FAMILIES_CANDIDATES);
  let familyGroups = 0;
  if (familiesFile) {
    const lines = fs.readFileSync(familiesFile, 'utf8').split(/\r?\n/);
    const groups = new Map();
    for (let i = 1; i < lines.length; i += 1) {
      if (!lines[i]) continue;
      const [word, familyId] = readCsvLine(lines[i]);
      const w = normalizeWord(word);
      const f = normalizeWord(familyId);
      if (!w || !f) continue;
      if (!groups.has(f)) groups.set(f, new Set());
      groups.get(f).add(w);
    }
    for (const members of groups.values()) {
      const list = [...members];
      familyGroups += 1;
      for (let i = 0; i < list.length; i += 1) {
        for (let j = 0; j < list.length; j += 1) {
          if (i !== j) link(list[i], list[j]);
        }
      }
    }
  }
  console.log('word_families:', familiesFile || '(缺失)', 'families:', familyGroups);

  // 2) ECDICT 词形（exchange）：abandoned/abandoning → abandon
  for (const [form, lemma] of Object.entries(forms)) {
    const f = normalizeWord(form);
    const l = normalizeWord(lemma);
    if (!f || !l || !vocab.has(l)) continue;
    link(l, f);
  }

  // 3) 常见前后缀派生（仅当构词判定为同族，或 un-happy 这类“词基在词尾”的否定派生）
  let derivations = 0;
  const vocabList = [...vocab];
  for (const word of vocabList) {
    const w = normalizeWord(word);
    if (!WORD_RE.test(w)) continue;
    for (const suffix of DERIVATION_SUFFIXES) {
      const target = w + suffix;
      if (!vocab.has(target)) continue;
      if (relateWords(w, target) !== 'kin') continue;
      link(w, target);
      derivations += 1;
    }
    for (const prefix of DERIVATION_PREFIXES) {
      const target = prefix + w;
      if (!vocab.has(target)) continue;
      const sameFamily = relateWords(w, target) === 'kin'
        || (target.endsWith(w) && w.length >= 4 && target.length - w.length <= 6);
      if (!sameFamily) continue;
      link(w, target);
      derivations += 1;
    }
  }
  console.log('form/derivation links:', derivations);

  // 4) 共享词根：inspect / spectator / respect 归到同一「同根词」枝
  const rootMembers = new Map();
  for (const word of vocabList) {
    const w = normalizeWord(word);
    if (!WORD_RE.test(w) || w.length < 5) continue;
    for (const root of ROOTS) {
      if (!w.includes(root)) continue;
      if (!rootMembers.has(root)) rootMembers.set(root, []);
      rootMembers.get(root).push(w);
    }
  }
  for (const members of rootMembers.values()) {
    members.sort((a, b) => frqOf(a) - frqOf(b) || a.localeCompare(b));
    if (members.length > 400) members.length = 400;
    for (const word of members) {
      const peers = members.filter((member) => member !== word).slice(0, ROOT_NEIGHBOR_MAX);
      for (const peer of peers) link(word, peer);
    }
  }
  console.log('root groups:', rootMembers.size);

  // 5) 可替换表达：wordlink word_fission_data 的 synonym 列
  const fissionFile = firstExisting(FISSION_CANDIDATES);
  const variants = new Map();
  let variantPairs = 0;
  if (fissionFile) {
    const lines = fs.readFileSync(fissionFile, 'utf8').split(/\r?\n/);
    for (let i = 1; i < lines.length; i += 1) {
      if (!lines[i]) continue;
      const parts = readCsvLine(lines[i]);
      if (parts.length < 6) continue;
      const head = normalizeWord(parts[1]);
      // synonym 列必须是「单个英文单词」：先按原样校验，避免把截断的半句释义拼成假单词
      const rawSyn = String(parts[5] || '').trim().toLowerCase();
      if (!WORD_RE.test(rawSyn)) continue;
      const syn = rawSyn;
      if (!head || !vocab.has(head)) continue;
      if (syn === head) continue;
      // 同族词属于「同根词」，不当近义表达
      if (relateWords(head, syn) === 'kin') continue;
      const kinSet = kin.get(head);
      if (kinSet && kinSet.has(syn)) continue;
      if (!variants.has(head)) variants.set(head, new Set());
      variants.get(head).add(syn);
      variantPairs += 1;
    }
  }
  console.log('word_fission:', fissionFile || '(缺失)', 'variant pairs:', variantPairs);

  const kinOut = {};
  const variantOut = {};
  const gloss = new Set();

  for (const [word, set] of kin) {
    const list = [...set]
      .filter((member) => member !== word)
      .sort((a, b) => (familyScore(word, b) - familyScore(word, a))
        || (frqOf(a) - frqOf(b)) || a.localeCompare(b))
      .slice(0, KIN_MAX);
    if (!list.length) continue;
    kinOut[word] = list;
    for (const member of list) if (words[member]) gloss.add(member);
  }

  for (const [word, set] of variants) {
    const list = [...set]
      .sort((a, b) => frqOf(a) - frqOf(b) || a.localeCompare(b))
      .slice(0, VARIANT_MAX);
    if (!list.length) continue;
    variantOut[word] = list;
    for (const member of list) if (words[member]) gloss.add(member);
  }

  const glossOut = {};
  for (const word of gloss) {
    if (!words[word]) continue;
    const text = glossOf(word);
    if (text) glossOut[word] = text;
  }

  const payload = {
    version: 1,
    source: 'ECDICT + orionsheep/wordlink (word_families, word_fission_data)',
    builtAt: new Date().toISOString(),
    kin: kinOut,
    variant: variantOut,
    gloss: glossOut,
  };
  const json = JSON.stringify(payload);
  for (const dir of OUT_DIRS) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'lexicon-index.json'), json);
      console.log('wrote', path.join(dir, 'lexicon-index.json'), `${(Buffer.byteLength(json) / 1024 / 1024).toFixed(2)} MB`);
    } catch (error) {
      console.warn('skip', dir, error.message);
    }
  }
  console.log('kin words:', Object.keys(kinOut).length,
    'variant words:', Object.keys(variantOut).length,
    'gloss words:', Object.keys(glossOut).length,
    'ms:', Date.now() - started);
}

run();