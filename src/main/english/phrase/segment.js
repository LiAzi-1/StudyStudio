'use strict';
/**
 * 占位符识别与固定词块切分（P-01/P-02）。
 *
 * 核心原则：整 token 命中；只保留可默写的固定英文词块；
 * 占位符、省略号与中文占位词一律不参与判分。
 */

const {
  PLACEHOLDER_ZH,
  PLACEHOLDER_EN,
  ELLIPSIS,
  isPlaceholderToken,
  isStructureOnlyPlaceholder,
} = require('./constants.js');
const { cleanText } = require('./clean.js');

const ZH_SET = new Set(PLACEHOLDER_ZH);
const EN_SET = new Set(PLACEHOLDER_EN.map((item) => item.toLowerCase()));
const ELLIPSIS_SET = new Set(ELLIPSIS);

function normalizePattern(text) {
  return cleanText(text).replace(/\.{3,}/g, '...');
}

function tokenize(text) {
  const normalized = normalizePattern(text);
  if (!normalized) return [];
  const parts = normalized.split(/\s+/).filter(Boolean);
  const tokens = [];
  for (let index = 0; index < parts.length; index += 1) {
    const raw = parts[index];
    const lower = raw.toLowerCase();

    if (raw === '+') {
      tokens.push({ kind: 'sep', text: '+' });
      continue;
    }

    // 不定式结构：to do / to doing 作为一个占位单元
    if (lower === 'to' && parts[index + 1] && /^(do|doing)$/i.test(parts[index + 1])) {
      tokens.push({ kind: 'placeholder', text: `to ${parts[index + 1].toLowerCase()}` });
      index += 1;
      continue;
    }
    if (/^(do|doing)$/i.test(lower) && tokens.length && tokens[tokens.length - 1].text === '+') {
      tokens.push({ kind: 'placeholder', text: lower });
      continue;
    }

    // 内嵌省略号：on... / It is ... that
    if (/\.{2,}/.test(raw) || raw === '…') {
      const head = raw.replace(/\.{2,}/g, '').replace(/…/g, '').trim();
      if (head && /[a-z]/i.test(head)) tokens.push({ kind: 'fixed', text: head.toLowerCase() });
      tokens.push({ kind: 'placeholder', text: '...' });
      continue;
    }

    if (ELLIPSIS_SET.has(raw)) {
      tokens.push({ kind: 'placeholder', text: '...' });
      continue;
    }

    if (ZH_SET.has(raw)) {
      tokens.push({ kind: 'placeholder', text: raw });
      continue;
    }

    if (EN_SET.has(lower) || lower === 'x' || lower === 'y') {
      tokens.push({ kind: 'placeholder', text: lower });
      continue;
    }

    // 其他中文片段（如「名词短语」）一律视为占位，避免误当默写内容
    if (/[\u4e00-\u9fa5]/.test(raw)) {
      tokens.push({ kind: 'placeholder', text: raw });
      continue;
    }

    const fixed = lower.replace(/^[^a-z0-9']+|[^a-z0-9'.]+$/g, '');
    if (fixed) tokens.push({ kind: 'fixed', text: fixed });
  }
  return tokens;
}

function toBlocks(tokens) {
  const blocks = [];
  let current = [];
  const flush = () => {
    const text = current.join(' ').trim();
    if (text) blocks.push(text);
    current = [];
  };
  for (const token of tokens) {
    if (token.kind === 'fixed') current.push(token.text);
    else flush();
  }
  flush();
  return blocks;
}

/**
 * @returns {{display:string, blocks:string[], hasPlaceholder:boolean, tokens:Array}}
 */
function segmentPattern(text) {
  const display = normalizePattern(text);
  const tokens = tokenize(display);
  const blocks = toBlocks(tokens);
  return {
    display,
    blocks,
    hasPlaceholder: tokens.some((token) => token.kind === 'placeholder'),
    tokens,
  };
}

/** 判分侧：去掉占位符后的固定文本（与提取共用同一词表） */
function stripPlaceholderText(text) {
  return segmentPattern(text).blocks.join(' ');
}

module.exports = {
  normalizePattern,
  tokenize,
  segmentPattern,
  stripPlaceholderText,
  isPlaceholderToken,
  isStructureOnlyPlaceholder,
};