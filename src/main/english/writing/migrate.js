'use strict';
/**
 * 写作模块数据结构（幂等建表，不升 dataSchemaVersion）。
 * 只新增 writing_* 表，与 paper_* / translation_* 并列。
 */

function ensureWritingSchema(db) {
  if (!db) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS writing_marks (
      id             TEXT PRIMARY KEY,
      focus_en       TEXT NOT NULL,
      context_en     TEXT,
      source_kind    TEXT NOT NULL DEFAULT 'sentence',
      source_id      TEXT,
      essay_ref      TEXT,
      sentence_label TEXT,
      category       TEXT NOT NULL DEFAULT 'writing',
      card_id        TEXT,
      note           TEXT,
      is_deleted     INTEGER NOT NULL DEFAULT 0,
      created_at     TEXT NOT NULL,
      updated_at     TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_writing_marks_card  ON writing_marks(card_id);
    CREATE INDEX IF NOT EXISTS idx_writing_marks_focus ON writing_marks(focus_en COLLATE NOCASE);

    CREATE TABLE IF NOT EXISTS writing_templates (
      id           TEXT PRIMARY KEY,
      title        TEXT NOT NULL,
      question_type TEXT,
      source_doc   TEXT,
      is_builtin   INTEGER NOT NULL DEFAULT 0,
      payload_json TEXT NOT NULL,
      is_deleted   INTEGER NOT NULL DEFAULT 0,
      created_at   TEXT NOT NULL,
      updated_at   TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_writing_templates_deleted ON writing_templates(is_deleted);
  `);
}

module.exports = { ensureWritingSchema };