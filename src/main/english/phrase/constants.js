'use strict';
/**
 * 词组卡片纯常量（extract-v1）。
 *
 * 约束：本文件禁止 require 数据库 / AI / Electron，只允许纯数据与纯函数。
 * 版本号变更必须与 tests/englishPhraseExtract 的断言同批。
 */

const EXTRACT_VERSION = 'extract-v1';
const PROMPT_VERSION = 'phrase-v1';
const CONVERT_VERSION = 'convert-v1';
const USER_FIX_VERSION = 'user-fix';

const SESSION_QUESTION_LIMIT = 80;
const NEW_CARD_LIMIT = 20;
const DUE_LIMIT = 200;

/** 与 translationReview.js 的 PASS_SCORE/PARTIAL_SCORE 同值，改动需两处同批 */
const PASS_SCORE = 0.9;
const PARTIAL_SCORE = 0.65;

/** 内部拼接分隔符，避免与用户文本冲突 */
const SEP = '\u0001';

const SENTENCE_MAX_WORDS = 12;
const LEAK_SIMILARITY = 0.95;
const LEAK_NGRAM = 8;
const LEAK_EXAMPLE_SIMILARITY = 0.8;
const SENTENCE_END_RE = /[.?!]$/;

const PLACEHOLDER_ZH = Object.freeze([
  '名词', '动词', '形容词', '副词', '代词', '短语', '句子',
  '某人', '某事', '某物', '某地', '某时',
  '观点', '信息', '内容', '原因', '结果', '影响', '变化',
  '发展', '问题', '措施', '方式', '方法', '情况',
]);

const PLACEHOLDER_EN = Object.freeze([
  'noun', 'n.', 'sb.', 'sth.', 'somebody', 'something', "one's",
  'adj.', 'adv.', 'v.', 'to do', 'doing', 'x', 'y', 'etc.',
]);

const ELLIPSIS = Object.freeze(['...', '…', '。。']);

const ALTERNATIVE_SEPARATORS = Object.freeze(['/', '、', '；', ';', '|']);

const STRUCTURE_PLACEHOLDERS = Object.freeze([
  'to do', 'for sb. to do', '+ do', '+ doing',
]);

const VARIANT_MATCH_POLICY = Object.freeze({
  minWords: 2,
  singleWordMaxAnswerWords: 3,
});

const PLACEHOLDER_SET = new Set([...PLACEHOLDER_ZH, ...PLACEHOLDER_EN]);
const ELLIPSIS_SET = new Set(ELLIPSIS);
const STRUCTURE_SET = new Set(STRUCTURE_PLACEHOLDERS);

/** token 是否只是占位词/省略号（整 token 命中，不做子串匹配） */
function isPlaceholderToken(token) {
  const text = String(token || '').trim().toLowerCase();
  if (!text) return false;
  if (ELLIPSIS_SET.has(text)) return true;
  if (PLACEHOLDER_SET.has(text)) return true;
  return STRUCTURE_SET.has(text);
}

/** 整段是否只有占位符、没有任何可默写内容 */
function isStructureOnlyPlaceholder(text) {
  const tokens = String(text || '')
    .replace(/[+\uFF0B]/g, ' ')
    .split(/[\s,，/、;；|]+/)
    .map((token) => token.trim())
    .filter(Boolean);
  if (!tokens.length) return true;
  return tokens.every((token) => isPlaceholderToken(token) || /^[.…]+$/.test(token));
}

const PRACTICE_SHADOW_MAX_CARDS = 20;
const PRACTICE_SHADOW_MAX_BLOCKS = 40;
const PRACTICE_QUIZ_MAX = 30;
const PRACTICE_QUIZ_PER_CARD_DAILY = 3;
const QUIZ_DISTRACTOR_EXCLUDE = 0.85;
const QUIZ_OPTION_DEDUPE = 0.75;
const TREE_JACCARD = 0.5;
const TREE_EDIT = 0.6;
const TREE_CACHE_TTL_MS = 300000;
const RATING_WINDOW_HOURS = 24;
const RATING_MAX_ACTIONS = 2;
const TEMPLATE_ROLLBACK_DAYS = 7;
const SENTENCE_MAX_CHARS = 400;
const SENTENCE_AI_PER_CARD = 3;
const SENTENCE_AI_PER_DAY = 200;
const SENTENCE_AI_PER_SESSION = 20;
const BD_SCHEMA_VERSION = 'bd-v1';
const SB_PROMPT_VERSION = 'sb-v2';

module.exports = Object.freeze({
  PRACTICE_SHADOW_MAX_CARDS,
  PRACTICE_SHADOW_MAX_BLOCKS,
  PRACTICE_QUIZ_MAX,
  PRACTICE_QUIZ_PER_CARD_DAILY,
  QUIZ_DISTRACTOR_EXCLUDE,
  QUIZ_OPTION_DEDUPE,
  TREE_JACCARD,
  TREE_EDIT,
  TREE_CACHE_TTL_MS,
  RATING_WINDOW_HOURS,
  RATING_MAX_ACTIONS,
  TEMPLATE_ROLLBACK_DAYS,
  SENTENCE_MAX_CHARS,
  SENTENCE_AI_PER_CARD,
  SENTENCE_AI_PER_DAY,
  SENTENCE_AI_PER_SESSION,
  BD_SCHEMA_VERSION,
  SB_PROMPT_VERSION,
  EXTRACT_VERSION,
  PROMPT_VERSION,
  CONVERT_VERSION,
  USER_FIX_VERSION,
  SESSION_QUESTION_LIMIT,
  NEW_CARD_LIMIT,
  DUE_LIMIT,
  PASS_SCORE,
  PARTIAL_SCORE,
  SEP,
  SENTENCE_MAX_WORDS,
  LEAK_SIMILARITY,
  LEAK_NGRAM,
  LEAK_EXAMPLE_SIMILARITY,
  SENTENCE_END_RE,
  PLACEHOLDER_ZH,
  PLACEHOLDER_EN,
  ELLIPSIS,
  ALTERNATIVE_SEPARATORS,
  STRUCTURE_PLACEHOLDERS,
  VARIANT_MATCH_POLICY,
  isPlaceholderToken,
  isStructureOnlyPlaceholder,
});