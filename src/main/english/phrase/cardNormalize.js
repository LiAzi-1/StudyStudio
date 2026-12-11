'use strict';
/**
 * P1 词组卡片规范化与校验（纯函数，作为「AI 抽取 → 规则校验 → 人工兜底」的校验层）。
 * - 词块按在 focus 模板中的首次出现位置排序，纠正乱序
 * - join(blocks) 与 focus（去占位符）一致性校验，不一致标记 needsReview
 * - 剔除混入中文的词块；统一空格与英文标点
 * 返回 { ok, normalized, warnings, needsReview }，不直接入库。
 */

const PLACEHOLDER = String.raw`(^|\s)(?:x|\+\s?(?:noun|n|v|adj|adv|sb|sth)|…|\.\.\.)(?=\s|$)`;
const PUNCT_MAP = {
  '，': ',', '。': '.', '；': ';', '：': ':', '！': '!', '？': '?',
  '（': '(', '）': ')', '“': '"', '”': '"', '‘': "'", '’': "'",
  '\u3000': ' ', '\u00A0': ' ',
};

function cleanText(value) {
  return String(value == null ? '' : value)
    .replace(/[\u3000\u00A0]/g, ' ')
    .replace(/[，。；：！？（）“”‘’]/g, (ch) => PUNCT_MAP[ch] || ch)
    .replace(/\s+/g, ' ')
    .trim();
}

function stripPlaceholders(value) {
  return cleanText(value)
    .replace(new RegExp(PLACEHOLDER, 'gi'), ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function compact(value) {
  return cleanText(value).toLowerCase().replace(/[^a-z0-9]/g, '');
}

function normalizeCard(input = {}) {
  const warnings = [];
  const focus = cleanText(input.focus || input.focusEn || '');

  let blocks = (Array.isArray(input.blocks) ? input.blocks : [])
    .map(cleanText)
    .filter(Boolean);

  blocks = blocks.filter((block) => {
    if (/[\u4e00-\u9fa5]/.test(block)) {
      warnings.push({ code: 'block_chinese', block });
      return false;
    }
    return true;
  });

  const lowerFocus = focus.toLowerCase();
  const seen = new Set();
  const unique = [];
  for (const block of blocks) {
    const key = block.toLowerCase();
    if (seen.has(key)) { warnings.push({ code: 'block_duplicate', block }); continue; }
    seen.add(key);
    unique.push(block);
  }

  const withPos = unique.map((block, index) => ({ block, index, pos: lowerFocus.indexOf(block.toLowerCase()) }));
  withPos.forEach((item) => { if (item.pos < 0) warnings.push({ code: 'block_not_found', block: item.block }); });

  const ordered = withPos
    .slice()
    .sort((a, b) => {
      const pa = a.pos < 0 ? Number.MAX_SAFE_INTEGER : a.pos;
      const pb = b.pos < 0 ? Number.MAX_SAFE_INTEGER : b.pos;
      return pa - pb || a.index - b.index;
    })
    .map((item) => item.block);

  const joined = ordered.join(' ');
  const base = stripPlaceholders(focus);
  const consistent = compact(joined) === compact(base);
  if (focus && !consistent) warnings.push({ code: 'blocks_mismatch', joined, base });

  const accepted = (Array.isArray(input.accepted) ? input.accepted : [])
    .map(cleanText)
    .filter(Boolean);

  const needsReview = !ordered.length
    || warnings.some((item) => item.code === 'block_not_found' || item.code === 'blocks_mismatch');

  return {
    ok: true,
    normalized: {
      focus,
      blocks: ordered,
      accepted,
      hint: cleanText(input.hint || input.hintZh || ''),
      answer: cleanText(input.answer || input.answerEn || ''),
    },
    warnings,
    needsReview,
  };
}

module.exports = { normalizeCard, cleanText, stripPlaceholders, compact };