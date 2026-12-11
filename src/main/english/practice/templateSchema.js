'use strict';
/**
 * 卡片模板结构校验与旧模板兼容解析（T-M2-01）。
 * 纯函数；字段白名单只允许 11 个来源，答案类字段不得出现在 prompt 阶段。
 */

const FIELD_SOURCES = Object.freeze([
  'hint_zh', 'prompt_zh', 'focus_en', 'focus_blocks', 'accepted_answers',
  'example_en', 'context_zh', 'pitfall', 'tag', 'note', 'source_label',
]);

const ANSWER_FIELDS = new Set(['focus_en', 'focus_blocks', 'accepted_answers', 'example_en', 'context_zh']);

const DEFAULT_QUESTION_TYPES = Object.freeze({ write: true, spell: true, shadow: true, quiz: true });

function safeJson(value, fallback) {
  if (Array.isArray(value) || (value && typeof value === 'object')) return value;
  try {
    const parsed = JSON.parse(String(value || ''));
    return parsed == null ? fallback : parsed;
  } catch {
    return fallback;
  }
}

function normalizeQuestionTypes(input) {
  const base = { ...DEFAULT_QUESTION_TYPES };
  let value = input;
  if (typeof value === 'string') {
    const text = value.trim();
    if (text.includes(',') || text.includes(';')) value = text.split(/[,;]/).map((item) => item.trim()).filter(Boolean);
    else value = safeJson(text, null);
  }
  if (Array.isArray(value)) {
    const set = new Set(value);
    return { write: set.has('write'), spell: set.has('spell'), shadow: set.has('shadow'), quiz: set.has('quiz') };
  }
  if (value && typeof value === 'object') {
    for (const key of Object.keys(base)) {
      if (value[key] !== undefined) base[key] = Boolean(value[key]);
    }
  }
  return base;
}

function normalizeFields(list) {
  if (!Array.isArray(list)) return [];
  return list.map((field, index) => ({
    key: String(field?.key || `f${index + 1}`),
    source: String(field?.source || ''),
    label: String(field?.label || '').slice(0, 20),
    stage: field?.stage === 'result' ? 'result' : 'prompt',
    order: Number(field?.order) || index + 1,
  }));
}

function validateTemplate(def = {}, { existing = [] } = {}) {
  const errors = [];
  const name = String(def.name || '').trim();
  if (!name || name.length > 40) errors.push('E-TPL-001');
  if (Array.isArray(existing) && existing.some((item) => item.name === name && item.id !== def.id)) errors.push('E-TPL-001');

  const frontFields = normalizeFields(def.frontFields);
  const backFields = normalizeFields(def.backFields);
  if (!frontFields.length) errors.push('E-TPL-001');

  const seen = new Set();
  for (const field of [...frontFields, ...backFields]) {
    if (!FIELD_SOURCES.includes(field.source)) errors.push('E-TPL-001');
    if (seen.has(field.source)) errors.push('E-TPL-001');
    seen.add(field.source);
    if (field.label.length > 20) errors.push('E-TPL-001');
    if (field.stage === 'prompt' && ANSWER_FIELDS.has(field.source)) errors.push('E-TPL-002');
  }

  const questionTypes = normalizeQuestionTypes(def.questionTypes);
  const enabled = Object.keys(questionTypes).filter((key) => questionTypes[key]);
  if (!enabled.length) errors.push('E-TPL-003');
  if ((questionTypes.write === false || questionTypes.spell === false) && !def.confirmWriteSpell) errors.push('E-TPL-006');
  if (frontFields.some((field) => field.source === 'note') && !def.confirmNoteLeak) errors.push('E-TPL-001');

  const unique = [...new Set(errors)];
  return {
    ok: unique.length === 0,
    errors: unique,
    normalized: {
      id: def.id || '',
      name,
      description: String(def.description || '').slice(0, 200),
      deckId: def.deckId || null,
      frontFields,
      backFields,
      questionTypes,
      isDefault: Boolean(def.isDefault),
    },
  };
}

function parseTemplate(row = {}) {
  let legacyFallback = false;
  let frontFields = normalizeFields(safeJson(row.front_fields, []));
  let backFields = normalizeFields(safeJson(row.back_fields, []));

  if (!frontFields.length && !backFields.length) {
    const legacy = safeJson(row.fields, null);
    const list = Array.isArray(legacy)
      ? legacy
      : String(row.fields || '').split('\n').map((item) => item.trim()).filter(Boolean);
    frontFields = list.map((source, index) => ({
      key: `legacy-${index + 1}`,
      source: FIELD_SOURCES.includes(String(source)) ? String(source) : 'note',
      label: String(source || '').slice(0, 20),
      stage: 'prompt',
      order: index + 1,
    }));
    legacyFallback = true;
  }

  const rawTypes = safeJson(row.question_types, null);
  const questionTypes = normalizeQuestionTypes(rawTypes == null ? String(row.question_types || '') : rawTypes);

  return {
    id: row.id,
    name: row.name,
    description: row.description || '',
    deckId: row.deck_id || null,
    frontFields,
    backFields,
    questionTypes,
    isBuiltin: Number(row.is_builtin) || 0,
    isDefault: Number(row.is_default) || 0,
    status: row.status || 'active',
    version: Number(row.version) || 1,
    legacyFallback,
  };
}

module.exports = {
  FIELD_SOURCES,
  ANSWER_FIELDS,
  DEFAULT_QUESTION_TYPES,
  normalizeQuestionTypes,
  normalizeFields,
  validateTemplate,
  parseTemplate,
};