'use strict';
/**
 * 前后端共用文本纯函数（T-PR-P1-02）。
 * 无 Node/DOM/DB/AI 依赖；同输入输出逐字节一致。
 */

const ABBREVIATIONS = ['mr', 'mrs', 'ms', 'dr', 'prof', 'st', 'vs', 'etc', 'e.g', 'i.e', 'no', 'fig'];

function isAbbreviation(source, dotIndex) {
  const before = source.slice(0, dotIndex);
  const match = before.match(/([A-Za-z.]+)$/);
  if (!match) return false;
  const word = match[1].toLowerCase().replace(/\./g, '');
  return ABBREVIATIONS.includes(word);
}

function isDecimal(source, dotIndex) {
  return /\d/.test(source[dotIndex - 1] || '') && /\d/.test(source[dotIndex + 1] || '');
}

function isInitialism(source, dotIndex) {
  const before = source.slice(0, dotIndex);
  const after = source.slice(dotIndex + 1);
  if (/[A-Z]\.[A-Z]$/.test(before)) return true;
  return /[A-Z]$/.test(before) && /^[A-Z]\./.test(after);
}

function sentenceAround(text, start, end) {
  const source = String(text || '');
  const safeStart = Math.max(0, Math.min(Number(start) || 0, source.length));
  const safeEnd = Math.max(safeStart, Math.min(Number(end) || safeStart, source.length));

  let left = safeStart - 1;
  while (left >= 0) {
    const char = source[left];
    if (/[.!?。！？]/.test(char) && !isAbbreviation(source, left) && !isDecimal(source, left) && !isInitialism(source, left)) {
      break;
    }
    left -= 1;
  }

  let right = safeEnd;
  while (right < source.length) {
    const char = source[right];
    if (/[.!?。！？]/.test(char) && !isAbbreviation(source, right) && !isDecimal(source, right) && !isInitialism(source, right)) {
      right += 1;
      while (right < source.length && /["'”’]/.test(source[right])) right += 1;
      break;
    }
    right += 1;
  }

  let begin = left + 1;
  while (begin < source.length && /\s/.test(source[begin])) begin += 1;
  const value = source.slice(begin, right).trim();
  return { start: begin, end: begin + value.length, text: value };
}

function allOccurrences(text, needle) {
  const source = String(text || '');
  const target = String(needle || '');
  if (!target) return [];
  const hits = [];
  let index = source.indexOf(target);
  while (index >= 0) {
    hits.push(index);
    index = source.indexOf(target, index + 1);
  }
  return hits;
}

function contextOf(text, index, length, radius = 10) {
  const source = String(text || '');
  return source.slice(Math.max(0, index - radius), Math.min(source.length, index + length + radius));
}

function locateWithContext(text, needle, hintStart = 0) {
  const hits = allOccurrences(text, needle);
  if (hits.length === 1) return hits[0];
  if (!hits.length) return null;
  const context = contextOf(text, Math.max(0, Number(hintStart) || 0), String(needle || '').length);
  const matched = hits.filter((index) => contextOf(text, index, String(needle || '').length) === context);
  return matched.length === 1 ? matched[0] : null;
}

const ZH_PUNCT = /[\s，。！？；：、“”‘’（）《》…—,.!?;:"'()\[\]{}<>]/g;

function normalizeZh(text) {
  return String(text == null ? '' : text)
    .normalize('NFKC')
    .replace(ZH_PUNCT, '')
    .toLowerCase();
}

function bigrams(text) {
  const value = normalizeZh(text);
  const result = [];
  for (let index = 0; index < value.length - 1; index += 1) {
    result.push(value.slice(index, index + 2));
  }
  return result;
}

function zhScore(user, reference) {
  const a = bigrams(user);
  const b = bigrams(reference);
  if (!a.length || !b.length) return 0;
  const counts = new Map();
  for (const gram of a) counts.set(gram, (counts.get(gram) || 0) + 1);
  let overlap = 0;
  for (const gram of b) {
    const count = counts.get(gram) || 0;
    if (count > 0) {
      overlap += 1;
      counts.set(gram, count - 1);
    }
  }
  return Number(((2 * overlap) / (a.length + b.length)).toFixed(4));
}

function sourceLabelParts({ title = '', blockLabel = '', paragraphOrdinal = 0, questionNo = 0 } = {}) {
  return {
    title: String(title || '').trim(),
    blockLabel: String(blockLabel || '').trim(),
    paragraphOrdinal: Number(paragraphOrdinal) || 0,
    questionNo: Number(questionNo) || 0,
  };
}

module.exports = {
  sentenceAround,
  allOccurrences,
  locateWithContext,
  normalizeZh,
  bigrams,
  zhScore,
  sourceLabelParts,
};