'use strict';
/**
 * 8 列资料 → 词组卡片（P-01/P-07）。
 *
 * 只做确定性抽取，不写库、不调 AI；无法可靠抽取的行进入 needs_review。
 */

const {
  EXTRACT_VERSION,
  SENTENCE_MAX_WORDS,
  SENTENCE_END_RE,
  LEAK_SIMILARITY,
} = require('./constants.js');
const { cleanText, extractHintNote } = require('./clean.js');
const { normalizePattern, segmentPattern, isStructureOnlyPlaceholder } = require('./segment.js');
const { splitAlternatives, jaccard, normalizeVariant, isExampleLeak } = require('./variants.js');
const { cardKindOf } = require('../practice/quizFilters.js');

function wordsOf(text) {
  return normalizeVariant(text).split(' ').filter(Boolean);
}

function baseCard(row, patch) {
  const tag = cleanText(row.tag);
  return {
    source_row: Number(row.no) || null,
    focus_en: '',
    focus_blocks: '[]',
    accepted_answers: '[]',
    hint_zh: '',
    hint_note: '',
    context_zh: cleanText(row.prompt),
    example_en: cleanText(row.answer),
    pitfall: cleanText(row.pitfall),
    tag,
    tag_list: JSON.stringify(tag ? [tag] : []),
    focus_type: 'phrase',
    card_kind: 'phrase',
    extraction_status: 'ready',
    reason_code: '',
    marks: '[]',
    extract_version: EXTRACT_VERSION,
    confidence: 0.6,
    ...patch,
  };
}

function reviewCard(row, code, detail = '') {
  return baseCard(row, {
    extraction_status: 'needs_review',
    reason_code: code,
    confidence: 0,
    marks: JSON.stringify(detail ? [{ code, detail }] : [{ code }]),
  });
}

function rejectedCard(row, code, detail = '') {
  return baseCard(row, {
    extraction_status: 'rejected',
    reason_code: code,
    confidence: 0,
    marks: JSON.stringify(detail ? [{ code, detail }] : [{ code }]),
  });
}

/**
 * @param {object} row 8 列原始行（no/tag/trigger/pattern/alternatives/answer/prompt/pitfall）
 */
function extractPhraseCard(row = {}) {
  const rawPattern = cleanText(row.pattern);
  const trigger = cleanText(row.trigger);
  const answer = cleanText(row.answer);
  const { text: pattern, note: hintNote } = extractHintNote(rawPattern);

  if (!pattern) return reviewCard(row, 'E1', '推荐句型为空');
  if (isStructureOnlyPlaceholder(pattern)) return reviewCard(row, 'E2', '只有占位符，无可默写词块');

  const segment = segmentPattern(pattern);
  if (!segment.blocks.length) return reviewCard(row, 'E4', '无法切出固定词块');

  if (!/[a-z]/i.test(pattern) && normalizeVariant(pattern) === normalizeVariant(trigger)) {
    return reviewCard(row, 'E5', '句型与触发词相同且无英文');
  }

  const letters = (segment.blocks.join(' ').match(/[a-z]/gi) || []).length;
  if (letters < 3) return rejectedCard(row, 'E3', '有效字母不足 3 个');

  const maxBlockWords = Math.max(0, ...segment.blocks.map((block) => block.split(' ').length));
  const singleRealWord = segment.blocks.length === 1
    && maxBlockWords === 1
    && segment.blocks[0].replace(/[^a-z]/gi, '').length >= 3;
  if (segment.hasPlaceholder && maxBlockWords < 2 && !singleRealWord) {
    return reviewCard(row, 'E4', '占位过多，固定词块不足以默写');
  }

  if (wordsOf(pattern).length > SENTENCE_MAX_WORDS || SENTENCE_END_RE.test(pattern)) {
    if (jaccard(pattern, answer) >= LEAK_SIMILARITY) {
      return reviewCard(row, 'E6', '句型与例句几乎一致，疑似整句');
    }
  }

  const variants = splitAlternatives(row.alternatives, { example: answer });
  const marks = [];
  if (variants.dropped.length) {
    marks.push({ code: 'variants_dropped', count: variants.dropped.length, reasons: variants.dropped.map((item) => item.reason) });
  }
  if (hintNote) marks.push({ code: 'hint_note', note: hintNote });

  // 资料里「推荐表达 / 议论文用法 / 高频搭配」直接给出的搭配，随卡片一起进推荐表达，
  // 不用等 AI 再生成一遍；与焦点相同或与例句重合的丢掉。
  const focusKey = normalizeVariant(normalizePattern(pattern));
  const seeded = (Array.isArray(row.recommended) ? row.recommended : [])
    .filter((item) => item && item.en)
    .filter((item) => {
      const key = normalizeVariant(item.en);
      return key && key !== focusKey && !isExampleLeak(item.en, answer);
    })
    .slice(0, 6)
    .map((item) => ({ en: cleanText(item.en), zh: cleanText(item.zh || '') }));

  return baseCard(row, {
    focus_en: normalizePattern(pattern),
    focus_blocks: JSON.stringify(segment.blocks),
    accepted_answers: JSON.stringify(variants.accepted),
    hint_zh: cleanText(trigger),
    hint_note: hintNote,
    pron: cleanText(row.pron),
    focus_type: segment.hasPlaceholder || segment.blocks.length > 1 ? 'pattern' : 'phrase',
    // card_kind 按 focus_en 实际形态判定，不能跟着 focus_type 一律写 phrase ——
    // 否则单词卡（soundtrack / inducing / slept）会被当成词组，「仅单词」筛选失效。
    card_kind: cardKindOf({ focus_en: normalizePattern(pattern) }),
    marks: JSON.stringify(marks),
    confidence: variants.accepted.length ? 0.72 : 0.6,
    ...(seeded.length ? { __recommended: seeded } : {}),
  });
}

function extractBatch(rows = []) {
  const items = [];
  const counts = { ready: 0, needsReview: 0, rejected: 0 };
  for (const row of Array.isArray(rows) ? rows : []) {
    let item;
    try {
      item = extractPhraseCard(row);
    } catch (error) {
      item = rejectedCard(row || {}, 'E7', error?.message || '抽取异常');
    }
    if (item.extraction_status === 'ready') counts.ready += 1;
    else if (item.extraction_status === 'rejected') counts.rejected += 1;
    else counts.needsReview += 1;
    items.push(item);
  }
  return { items, counts };
}

module.exports = { extractPhraseCard, extractBatch };