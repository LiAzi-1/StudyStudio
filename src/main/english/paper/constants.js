'use strict';
/**
 * paper 域单一来源常量（T-PR-P0-02）。
 * 纯常量/纯函数：禁止 require DB / AI / electron / fs。
 */

const SECTIONS = Object.freeze(['reading', 'writing', 'listening', 'answer_key', 'front_matter', 'ignored']);
const NOISE_REASONS = Object.freeze(['header', 'footer', 'page_number', 'listening_note', 'answer_key', 'watermark', 'binding']);
const CONFIDENCES = Object.freeze(['high', 'medium', 'low']);
const EXTRACT_STATUS = Object.freeze(['pending', 'extracting', 'ready', 'partial', 'failed']);
const MARK_KINDS = Object.freeze(['word', 'phrase', 'sentence']);
const PARSE_STATUS = Object.freeze(['none', 'rule', 'ai', 'ai_confirmed', 'failed']);
const PARSE_SOURCES = Object.freeze(['ai', 'rule']);
const DEGRADE_REASONS = Object.freeze(['no_key', 'timeout', 'invalid', 'quota', 'too_long', 'disabled']);
const PRACTICE_STATUS = Object.freeze(['none', 'eligible', 'in_progress', 'practiced']);
const EXAMPLE_ORIGINS = Object.freeze(['mark', 'sentence', 'manual', 'backfill']);
const PROVENANCE_STATUS = Object.freeze(['resolved', 'unknown', 'paper_deleted']);
const SPLIT_RESULTS = Object.freeze(['moved', 'skipped', 'unresolved']);
const ANSWER_STATUS = Object.freeze(['none', 'detected']);

const RULE_VERSION = 'paper-structure-v1';
const PARSE_SCHEMA_VERSION = 'paper-bd-v1';
const PARSE_PROMPT_VERSION = 'sb-v1';

const BATCH_SIZE = 40;
const BATCH_SIZE_LOW = 20;
const FOLD_CHARS = 5000;
const NOISE_WARN_RATIO = 0.4;
const QUESTION_MIN = 3;
const SENTENCE_MAX_CHARS = 400;
const ZH_CORRECT = 0.85;
const ZH_PARTIAL = 0.6;
const PRACTICE_PER_SESSION = 20;
const EXAMPLE_SHOW = 20;
const EXAMPLE_HARD = 200;
const RECOMMEND_PER_CARD_DAY = 3;
const RECOMMEND_REUSE_DAYS = 7;
const SPLIT_ROLLBACK_DAYS = 7;
const RECOMMEND_ITEMS_MIN = 2;
const RECOMMEND_ITEMS_MAX = 5;

const SETTINGS_KEYS = Object.freeze({
  paper_zh_correct_ratio: { defaultValue: ZH_CORRECT, min: 0.7, max: 0.95 },
  paper_zh_partial_ratio: { defaultValue: ZH_PARTIAL, min: 0.4, max: 0.8 },
  paper_batch_size: { defaultValue: BATCH_SIZE, min: 10, max: 100 },
  paper_batch_size_low: { defaultValue: BATCH_SIZE_LOW, min: 10, max: 40 },
  paper_fold_chars: { defaultValue: FOLD_CHARS, min: 1000, max: 20000 },
  paper_noise_warn_ratio: { defaultValue: NOISE_WARN_RATIO, min: 0.1, max: 0.9 },
  paper_question_min: { defaultValue: QUESTION_MIN, min: 1, max: 20 },
  paper_sentence_max_chars: { defaultValue: SENTENCE_MAX_CHARS, min: 100, max: 1000 },
  paper_practice_per_session: { defaultValue: PRACTICE_PER_SESSION, min: 5, max: 50 },
  paper_example_show: { defaultValue: EXAMPLE_SHOW, min: 5, max: 50 },
  paper_example_hard: { defaultValue: EXAMPLE_HARD, min: 20, max: 1000 },
  paper_recommend_per_card_day: { defaultValue: RECOMMEND_PER_CARD_DAY, min: 1, max: 10 },
  paper_recommend_reuse_days: { defaultValue: RECOMMEND_REUSE_DAYS, min: 1, max: 30 },
  paper_split_rollback_days: { defaultValue: SPLIT_ROLLBACK_DAYS, min: 1, max: 30 },
  paper_recommend_items_min: { defaultValue: RECOMMEND_ITEMS_MIN, min: 1, max: 5 },
  paper_recommend_items_max: { defaultValue: RECOMMEND_ITEMS_MAX, min: 2, max: 8 },
  paper_parse_ai_enabled: { defaultValue: 1, min: 0, max: 1 },
});

function clampSetting(key, value) {
  const spec = SETTINGS_KEYS[key];
  if (!spec) return value;
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return spec.defaultValue;
  return Math.min(spec.max, Math.max(spec.min, numeric));
}

module.exports = Object.freeze({
  SECTIONS,
  NOISE_REASONS,
  CONFIDENCES,
  EXTRACT_STATUS,
  MARK_KINDS,
  PARSE_STATUS,
  PARSE_SOURCES,
  DEGRADE_REASONS,
  PRACTICE_STATUS,
  EXAMPLE_ORIGINS,
  PROVENANCE_STATUS,
  SPLIT_RESULTS,
  ANSWER_STATUS,
  RULE_VERSION,
  PARSE_SCHEMA_VERSION,
  PARSE_PROMPT_VERSION,
  BATCH_SIZE,
  BATCH_SIZE_LOW,
  FOLD_CHARS,
  NOISE_WARN_RATIO,
  QUESTION_MIN,
  SENTENCE_MAX_CHARS,
  ZH_CORRECT,
  ZH_PARTIAL,
  PRACTICE_PER_SESSION,
  EXAMPLE_SHOW,
  EXAMPLE_HARD,
  RECOMMEND_PER_CARD_DAY,
  RECOMMEND_REUSE_DAYS,
  SPLIT_ROLLBACK_DAYS,
  RECOMMEND_ITEMS_MIN,
  RECOMMEND_ITEMS_MAX,
  SETTINGS_KEYS,
  clampSetting,
});