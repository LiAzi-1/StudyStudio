'use strict';
/**
 * 可替换表达拆分（A1~A7）与整句/例句泄漏防护（Q-P06）。
 */

const {
  ALTERNATIVE_SEPARATORS,
  SENTENCE_MAX_WORDS,
  SENTENCE_END_RE,
  LEAK_SIMILARITY,
  LEAK_NGRAM,
  LEAK_EXAMPLE_SIMILARITY,
} = require('./constants.js');
const { cleanText } = require('./clean.js');

function normalizeVariant(text) {
  return cleanText(text)
    .toLowerCase()
    .replace(/^[^a-z0-9']+|[^a-z0-9'.]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function wordsOf(text) {
  return normalizeVariant(text).split(' ').filter(Boolean);
}

function isSentenceLike(text) {
  const raw = cleanText(text);
  if (!raw) return false;
  if (SENTENCE_END_RE.test(raw)) return true;
  return wordsOf(raw).length > SENTENCE_MAX_WORDS;
}

function jaccard(left, right) {
  const a = new Set(wordsOf(left));
  const b = new Set(wordsOf(right));
  if (!a.size || !b.size) return 0;
  let intersection = 0;
  for (const word of a) if (b.has(word)) intersection += 1;
  return intersection / (a.size + b.size - intersection);
}

function sharesLongNgram(candidate, example) {
  const c = wordsOf(candidate);
  const e = wordsOf(example);
  if (c.length < LEAK_NGRAM || e.length < LEAK_NGRAM) return false;
  for (let i = 0; i <= c.length - LEAK_NGRAM; i += 1) {
    const gram = c.slice(i, i + LEAK_NGRAM).join(' ');
    if (e.join(' ').includes(gram)) return true;
  }
  return false;
}

/** 候选答案是否其实是例句（整句或与例句高度重合） */
function isExampleLeak(candidate, example) {
  const c = normalizeVariant(candidate);
  const e = normalizeVariant(example);
  if (!c || !e) return false;
  if (c === e) return true;
  if (jaccard(c, e) >= LEAK_SIMILARITY) return true;
  if (jaccard(c, e) >= LEAK_EXAMPLE_SIMILARITY && isSentenceLike(candidate)) return true;
  return sharesLongNgram(c, e);
}

/**
 * @returns {{accepted:string[], dropped:Array<{text:string,reason:string}>}}
 */
function splitAlternatives(text, { example = '' } = {}) {
  const raw = cleanText(text);
  if (!raw) return { accepted: [], dropped: [] };
  const pattern = new RegExp(`[${ALTERNATIVE_SEPARATORS.map((item) => item.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('')}]`);
  const seen = new Set();
  const accepted = [];
  const dropped = [];
  for (const piece of raw.split(pattern)) {
    const textPiece = cleanText(piece);
    if (!textPiece) continue;
    const key = normalizeVariant(textPiece);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    // 带中文注释的条目（如「perplexing(令人费解的)在阅读中更常考」）是辨析笔记，不是可输入答案；
    // 一旦混进 accepted_answers 会污染跟打判分，也会被当成推荐表达展示
    if (/[\u4e00-\u9fff]/.test(textPiece)) {
      dropped.push({ text: textPiece, reason: 'annotated' });
      continue;
    }
    if (isExampleLeak(textPiece, example)) {
      dropped.push({ text: textPiece, reason: 'example_leak' });
      continue;
    }
    if (isSentenceLike(textPiece)) {
      dropped.push({ text: textPiece, reason: 'sentence' });
      continue;
    }
    accepted.push(textPiece);
  }
  return { accepted, dropped };
}

module.exports = {
  normalizeVariant,
  isSentenceLike,
  isExampleLeak,
  splitAlternatives,
  jaccard,
};