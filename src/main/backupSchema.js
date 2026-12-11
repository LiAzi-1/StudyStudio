'use strict';
/**
 * 备份表清单：导出/导入的唯一事实来源。
 *
 * 只声明每张表的列白名单（禁止 SELECT *）与 JSON 字段序列化规则；
 * 任何新增业务表都必须先在这里登记，否则「完整备份」会再次漏表。
 */

const BACKUP_VERSION = 4;

const BACKUP_TABLES = [
  {
    table: 'subjects',
    columns: ['id', 'name', 'mode', 'exam_date', 'textbook_name', 'textbook_status', 'textbook_pages', 'profile', 'knowledge_summary', 'created_at', 'updated_at', 'category_key'],
  },
  {
    table: 'papers',
    columns: ['id', 'title', 'year', 'type', 'subject', 'province', 'question_count', 'duration', 'difficulty', 'subject_id', 'created_at'],
  },
  {
    table: 'questions',
    columns: ['id', 'paper_id', 'order_num', 'type', 'category', 'sub_category', 'chapter', 'content', 'content_html', 'material_html', 'material_group_id', 'options', 'answer', 'answer_images', 'analysis', 'analysis_html', 'difficulty', 'tags', 'quality_flag', 'textbook_format_version', 'answer_source', 'answer_status', 'answer_confidence', 'answer_updated_at', 'created_at'],
    jsonFields: { options: 'json', answer_images: 'json', tags: 'csv' },
  },
  {
    table: 'todo_templates',
    columns: ['id', 'title', 'kind', 'config', 'target', 'repeat_rule', 'sort', 'enabled', 'created_at', 'updated_at'],
    jsonFields: { config: 'json', target: 'json' },
  },
  {
    table: 'todo_instances',
    columns: ['id', 'template_id', 'date', 'title', 'kind', 'config', 'target', 'progress', 'status', 'sort', 'done_at', 'meta', 'created_at'],
    jsonFields: { config: 'json', target: 'json', meta: 'json' },
  },
  {
    table: 'practice_records',
    columns: ['id', 'paper_id', 'category', 'sub_category', 'start_time', 'end_time', 'duration', 'status', 'answers', 'correct_count', 'total_count', 'accuracy', 'score', 'meta', 'created_at'],
    jsonFields: { answers: 'json', meta: 'json' },
  },
  {
    table: 'wrong_questions',
    columns: ['id', 'question_id', 'paper_id', 'user_answer', 'correct_answer', 'added_at', 'review_count', 'last_review', 'next_review_at', 'review_stage', 'source_type', 'source_label', 'q_type', 'q_content', 'q_content_html', 'q_options', 'q_analysis', 'q_analysis_html', 'q_category', 'q_sub_category', 'q_answer', 'images', 'reason', 'note'],
    jsonFields: { q_options: 'json', images: 'json' },
  },
  {
    table: 'notes',
    columns: ['id', 'title', 'content', 'tags', 'source_type', 'source_id', 'source_label', 'pinned', 'meta', 'subject_id', 'created_at', 'updated_at'],
    jsonFields: { tags: 'json', meta: 'json' },
  },
  {
    table: 'essay_prompts',
    columns: ['id', 'title', 'essay_type', 'track', 'province', 'year', 'material', 'requirement', 'word_limit', 'duration', 'reference_answer', 'scoring_points', 'source', 'created_at'],
    jsonFields: { scoring_points: 'json' },
  },
  {
    table: 'essay_attempts',
    columns: ['id', 'prompt_id', 'answer', 'word_count', 'duration', 'score', 'max_score', 'review', 'status', 'created_at', 'updated_at'],
  },
  {
    table: 'vocab',
    columns: ['id', 'term', 'kind', 'meaning', 'usage', 'confusable', 'examples', 'source_question_id', 'tags', 'created_at'],
    jsonFields: { examples: 'json', tags: 'json' },
  },
  {
    table: 'vocab_reviews',
    columns: ['vocab_id', 'stage', 'ease', 'interval_days', 'due_at', 'correct_count', 'wrong_count', 'last_review_at'],
  },
  {
    table: 'question_analysis_cache',
    columns: ['question_id', 'plugin_id', 'subject_id', 'analysis_json', 'ir_json', 'result_json', 'created_at', 'updated_at'],
    jsonFields: { analysis_json: 'json', ir_json: 'json', result_json: 'json' },
  },
  {
    table: 'daily_practice',
    columns: ['id', 'date', 'category', 'category_label', 'question_ids', 'status', 'correct_count', 'total_count', 'accuracy', 'completed_at', 'created_at', 'updated_at'],
    jsonFields: { question_ids: 'json' },
  },
  {
    table: 'app_settings',
    columns: ['key', 'value', 'updated_at'],
  },
  {
    table: 'ai_chat_sessions',
    columns: ['id', 'title', 'provider', 'model', 'message_count', 'last_message_at', 'created_at', 'updated_at', 'subject_id', 'context_json', 'source', 'pinned_at'],
    jsonFields: { context_json: 'json' },
  },
  {
    table: 'ai_chat_messages',
    columns: ['id', 'session_id', 'role', 'content', 'created_at', 'meta'],
    jsonFields: { meta: 'json' },
  },
  {
    table: 'translation_decks',
    columns: ['id', 'name', 'subject', 'source_file', 'created_at', 'updated_at'],
  },
  {
    table: 'translation_cards',
    columns: ['id', 'deck_id', 'subject', 'source_no', 'prompt_zh', 'answer_en', 'tag', 'trigger_zh', 'pattern_en', 'alternatives_en', 'pitfall', 'state', 'due_at', 'stability', 'difficulty', 'elapsed_days', 'scheduled_days', 'reps', 'lapses', 'last_review_at', 'created_at', 'updated_at'],
  },
  {
    table: 'translation_reviews',
    columns: ['id', 'card_id', 'rating', 'user_answer', 'correct', 'score', 'duration_ms', 'prev_due_at', 'next_due_at', 'reviewed_at'],
  },
  {
    table: 'translation_wrong_book',
    columns: ['card_id', 'wrong_count', 'last_wrong_at', 'resolved_at'],
  },
  {
    table: 'import_staging',
    columns: ['id', 'task_id', 'batch_id', 'status', 'payload', 'meta', 'error', 'paper_id', 'created_at', 'updated_at', 'committed_at'],
    jsonFields: { payload: 'json', meta: 'json' },
  },
];

const TABLE_NAMES = BACKUP_TABLES.map((def) => def.table);
const TABLE_BY_NAME = new Map(BACKUP_TABLES.map((def) => [def.table, def]));

/** 导出侧：把库里的 JSON 字符串/CSV 字符串还原成可读值；导入侧再转回字符串 */
function parseField(value, kind) {
  if (value === null || value === undefined || value === '') {
    return kind === 'json' ? null : [];
  }
  if (kind === 'csv') {
    if (Array.isArray(value)) return value.map((item) => String(item)).filter(Boolean);
    return String(value).split(',').map((item) => item.trim()).filter(Boolean);
  }
  if (Array.isArray(value) || typeof value === 'object') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  const text = String(value).trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return kind === 'csv' ? text.split(',').map((item) => item.trim()).filter(Boolean) : text;
  }
}

function stringifyField(value, kind) {
  if (kind === 'csv') {
    if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean).join(',');
    return String(value ?? '').trim();
  }
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

function serializeRow(def, row) {
  const out = { ...row };
  Object.entries(def.jsonFields || {}).forEach(([field, kind]) => {
    if (field in out) out[field] = parseField(out[field], kind);
  });
  return out;
}

function deserializeRow(def, row) {
  const out = {};
  def.columns.forEach((column) => {
    out[column] = row?.[column] ?? null;
  });
  Object.entries(def.jsonFields || {}).forEach(([field, kind]) => {
    out[field] = stringifyField(row?.[field], kind);
  });
  return out;
}

function selectAll(db, def) {
  try {
    const sql = `SELECT ${def.columns.join(', ')} FROM ${def.table}`;
    return db.prepare(sql).all().map((row) => serializeRow(def, row));
  } catch {
    // 插件类表可能尚未创建（英语学习插件未初始化）：按空表导出，不影响其它数据
    return [];
  }
}

function collectStats(data = {}) {
  const stats = {};
  BACKUP_TABLES.forEach((def) => {
    stats[def.table] = Array.isArray(data[def.table]) ? data[def.table].length : 0;
  });
  return stats;
}

function emptyData() {
  const data = {};
  BACKUP_TABLES.forEach((def) => {
    data[def.table] = [];
  });
  return data;
}

module.exports = {
  BACKUP_VERSION,
  BACKUP_TABLES,
  TABLE_NAMES,
  TABLE_BY_NAME,
  parseField,
  stringifyField,
  serializeRow,
  deserializeRow,
  selectAll,
  collectStats,
  emptyData,
};