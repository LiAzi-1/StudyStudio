'use strict';
/**
 * paper 域 v3→v4 迁移（T-PR-P0-04）。
 * 单事务、幂等、备份校验、行数守恒、历史 paper 卡例句回填、整批回滚。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { RULE_VERSION } = require('./constants.js');
const { normalizeTitle, textHash, focusKey, buildSourceLabel } = require('./normalize.js');

const SCHEMA_VERSION = 4;
const BACKFILL_ORIGIN = 'backfill';

const LEGACY_TABLES_SQL = `
  CREATE TABLE IF NOT EXISTS paper_documents (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    file_name TEXT,
    kind TEXT DEFAULT 'pdf',
    source_path TEXT,
    page_count INTEGER DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS paper_paragraphs (
    id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL,
    idx INTEGER,
    text TEXT,
    is_heading INTEGER DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS paper_marks (
    id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL,
    paragraph_id TEXT,
    start_offset INTEGER,
    end_offset INTEGER,
    text TEXT,
    category TEXT DEFAULT 'new',
    note TEXT,
    card_id TEXT,
    created_at TEXT NOT NULL
  );
`;

const NEW_TABLES_SQL = `
  CREATE TABLE IF NOT EXISTS paper_sentences (
    id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL,
    paragraph_id TEXT,
    start_offset INTEGER,
    end_offset INTEGER,
    text TEXT,
    text_hash TEXT NOT NULL,
    zh TEXT,
    parse_json TEXT,
    parse_status TEXT NOT NULL DEFAULT 'none',
    parse_source TEXT,
    parse_version TEXT,
    parse_history_json TEXT,
    zh_manual TEXT,
    parse_degrade_reason TEXT,
    degrade_reason TEXT,
    practice_status TEXT NOT NULL DEFAULT 'none',
    practice_count INTEGER NOT NULL DEFAULT 0,
    last_practiced_at TEXT,
    is_deleted INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS paper_examples (
    id TEXT PRIMARY KEY,
    paper_id TEXT,
    paragraph_id TEXT,
    sentence_id TEXT,
    start_offset INTEGER,
    end_offset INTEGER,
    card_id TEXT NOT NULL,
    focus_key TEXT NOT NULL,
    text TEXT NOT NULL,
    text_hash TEXT NOT NULL,
    is_primary INTEGER NOT NULL DEFAULT 0,
    origin TEXT NOT NULL DEFAULT 'mark',
    source_label TEXT,
    source_ref TEXT,
    location_json TEXT,
    source_refs_json TEXT,
    appear_count INTEGER NOT NULL DEFAULT 1,
    truncated INTEGER NOT NULL DEFAULT 0,
    linked_at TEXT,
    provenance_status TEXT NOT NULL DEFAULT 'resolved',
    backfill_batch_id TEXT,
    is_deleted INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS paper_parse_cache (
    cache_key TEXT PRIMARY KEY,
    parse_json TEXT,
    source TEXT,
    model TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS paper_practice_sessions (
    id TEXT PRIMARY KEY,
    paper_id TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    planned INTEGER NOT NULL DEFAULT 0,
    answered INTEGER NOT NULL DEFAULT 0,
    started_at TEXT NOT NULL,
    closed_at TEXT
  );

  CREATE TABLE IF NOT EXISTS paper_practice_records (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    sentence_id TEXT,
    paper_id TEXT,
    user_answer TEXT,
    score REAL,
    verdict TEXT,
    threshold_json TEXT,
    duration_ms INTEGER,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS paper_split_batches (
    id TEXT PRIMARY KEY,
    paper_id TEXT,
    status TEXT NOT NULL DEFAULT 'running',
    source_deck_id TEXT,
    target_deck_id TEXT,
    preview_token TEXT,
    affected_count INTEGER NOT NULL DEFAULT 0,
    moved_count INTEGER NOT NULL DEFAULT 0,
    unresolved_count INTEGER NOT NULL DEFAULT 0,
    moved INTEGER NOT NULL DEFAULT 0,
    unresolved INTEGER NOT NULL DEFAULT 0,
    applied_at TEXT,
    operator TEXT DEFAULT 'user',
    note TEXT,
    created_at TEXT NOT NULL,
    rolled_back_at TEXT
  );

  CREATE TABLE IF NOT EXISTS paper_split_items (
    id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL,
    card_id TEXT NOT NULL,
    from_deck_id TEXT,
    to_deck_id TEXT,
    paper_id TEXT,
    result TEXT NOT NULL,
    reason TEXT,
    reason_code TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS card_recommendations (
    id TEXT PRIMARY KEY,
    card_id TEXT NOT NULL,
    content TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'ai',
    status TEXT NOT NULL DEFAULT 'pending',
    run_id TEXT,
    edited_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS recommendation_runs (
    id TEXT PRIMARY KEY,
    card_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'running',
    model TEXT,
    prompt_version TEXT,
    input_tokens INTEGER DEFAULT 0,
    output_tokens INTEGER DEFAULT 0,
    error_code TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS paper_migration_runs (
    id TEXT PRIMARY KEY,
    version INTEGER NOT NULL,
    backup_rel TEXT,
    backup_sha256 TEXT,
    rows_before_json TEXT,
    rows_after_json TEXT,
    batch_id TEXT,
    result TEXT NOT NULL DEFAULT 'running',
    note TEXT,
    started_at TEXT NOT NULL,
    finished_at TEXT
  );
`;

const DOCUMENT_COLUMNS = [
  ['title_norm', 'TEXT'],
  ['source_hash', 'TEXT'],
  ['meta_json', 'TEXT'],
  ['extract_status', "TEXT NOT NULL DEFAULT 'pending'"],
  ['section_count', 'INTEGER DEFAULT 0'],
  ['question_count', 'INTEGER DEFAULT 0'],
  ['noise_count', 'INTEGER DEFAULT 0'],
  ['answer_status', "TEXT NOT NULL DEFAULT 'none'"],
  ['answer_source', 'TEXT'],
  ['content_summary', 'TEXT'],
  ['deck_id', 'TEXT'],
  ['rule_version', 'TEXT'],
  ['extract_confidence', "TEXT DEFAULT 'medium'"],
  ['needs_review', 'INTEGER NOT NULL DEFAULT 0'],
  ['is_deleted', 'INTEGER NOT NULL DEFAULT 0'],
];

const PARAGRAPH_COLUMNS = [
  ['section', "TEXT NOT NULL DEFAULT 'reading'"],
  ['block_key', "TEXT NOT NULL DEFAULT 'legacy-whole'"],
  ['block_order', 'INTEGER DEFAULT 0'],
  ['block_label', 'TEXT'],
  ['question_no', 'INTEGER'],
  ['page_no', 'INTEGER'],
  ['confidence', "TEXT DEFAULT 'medium'"],
  ['needs_review', 'INTEGER NOT NULL DEFAULT 0'],
  ['noise_reason', 'TEXT'],
  ['is_noise', 'INTEGER NOT NULL DEFAULT 0'],
];

const MARK_COLUMNS = [
  ['mark_kind', "TEXT NOT NULL DEFAULT 'word'"],
  ['sentence_id', 'TEXT'],
  ['example_id', 'TEXT'],
  ['original_text', 'TEXT'],
  ['original_start', 'INTEGER'],
  ['original_end', 'INTEGER'],
  ['is_deleted', 'INTEGER NOT NULL DEFAULT 0'],
  ['updated_at', 'TEXT'],
];

const DECK_COLUMNS = [
  ['deck_kind', "TEXT NOT NULL DEFAULT 'manual'"],
  ['paper_id', 'TEXT'],
  ['name_auto', 'INTEGER NOT NULL DEFAULT 1'],
];

const SENTENCE_EXTRA_COLUMNS = [
  ['parse_version', 'TEXT'],
  ['parse_history_json', 'TEXT'],
  ['zh_manual', 'TEXT'],
  ['parse_degrade_reason', 'TEXT'],
  ['practice_count', 'INTEGER NOT NULL DEFAULT 0'],
  ['last_practiced_at', 'TEXT'],
];

const EXAMPLE_EXTRA_COLUMNS = [
  ['sentence_id', 'TEXT'],
  ['start_offset', 'INTEGER'],
  ['end_offset', 'INTEGER'],
  ['source_refs_json', 'TEXT'],
  ['appear_count', 'INTEGER NOT NULL DEFAULT 1'],
  ['truncated', 'INTEGER NOT NULL DEFAULT 0'],
  ['linked_at', 'TEXT'],
];

const EXAMPLE_QUIZ_COLUMNS = [
  ['translation', 'TEXT'],
  ['blank_start', 'INTEGER'],
  ['blank_end', 'INTEGER'],
  ['blank_source', "TEXT NOT NULL DEFAULT 'auto'"],
  ['alt_answers', "TEXT NOT NULL DEFAULT '[]'"],
];

const SPLIT_BATCH_COLUMNS = [
  ['preview_token', 'TEXT'],
  ['affected_count', 'INTEGER NOT NULL DEFAULT 0'],
  ['moved_count', 'INTEGER NOT NULL DEFAULT 0'],
  ['unresolved_count', 'INTEGER NOT NULL DEFAULT 0'],
  ['applied_at', 'TEXT'],
  ['operator', "TEXT DEFAULT 'user'"],
  ['note', 'TEXT'],
];

const SPLIT_ITEM_COLUMNS = [
  ['paper_id', 'TEXT'],
  ['reason_code', 'TEXT'],
];

const PRACTICE_SESSION_COLUMNS = [
  ['mode', "TEXT NOT NULL DEFAULT 'en_to_zh'"],
  ['planned_count', 'INTEGER NOT NULL DEFAULT 0'],
  ['done_count', 'INTEGER NOT NULL DEFAULT 0'],
  ['completed_count', 'INTEGER NOT NULL DEFAULT 0'],
  ['skipped_count', 'INTEGER NOT NULL DEFAULT 0'],
];

const PRACTICE_RECORD_COLUMNS = [
  ['action_count', 'INTEGER NOT NULL DEFAULT 1'],
  ['fsrs_applied', 'INTEGER NOT NULL DEFAULT 0 CHECK (fsrs_applied = 0)'],
  ['is_skipped', 'INTEGER NOT NULL DEFAULT 0'],
  ['hint_level', 'INTEGER NOT NULL DEFAULT 0'],
  ['sentence_deleted', 'INTEGER NOT NULL DEFAULT 0'],
];

const AI_TRACE_COLUMNS = [
  ['input_hash', 'TEXT'],
  ['input_chars', 'INTEGER DEFAULT 0'],
];

const CARD_RECOMMENDATION_COLUMNS = [
  ['focus_key', 'TEXT'],
  ['en', 'TEXT'],
  ['zh', 'TEXT'],
  ['ai_raw_json', 'TEXT'],
  ['user_value_json', 'TEXT'],
  ['confirmed_at', 'TEXT'],
  ['is_deleted', 'INTEGER NOT NULL DEFAULT 0'],
];

const RECOMMENDATION_RUN_COLUMNS = [
  ['focus_key', 'TEXT'],
  ['focus_en', 'TEXT'],
  ['generated_at', 'TEXT'],
  ['ai_trace_id', 'TEXT'],
  ['item_count', 'INTEGER DEFAULT 0'],
];

function ensureExtendedColumns(db) {
  addColumns(db, 'paper_marks', MARK_COLUMNS);
  addColumns(db, 'paper_sentences', SENTENCE_EXTRA_COLUMNS);
  addColumns(db, 'paper_practice_sessions', PRACTICE_SESSION_COLUMNS);
  addColumns(db, 'paper_practice_records', PRACTICE_RECORD_COLUMNS);
  addColumns(db, 'ai_traces', AI_TRACE_COLUMNS);
  addColumns(db, 'paper_examples', EXAMPLE_EXTRA_COLUMNS);
  addColumns(db, 'paper_split_batches', SPLIT_BATCH_COLUMNS);
  addColumns(db, 'paper_split_items', SPLIT_ITEM_COLUMNS);
  addColumns(db, 'card_recommendations', CARD_RECOMMENDATION_COLUMNS);
  addColumns(db, 'recommendation_runs', RECOMMENDATION_RUN_COLUMNS);
  ensureQuizSchema(db);
}

function ensureQuizSchema(db) {
  addColumns(db, 'paper_examples', EXAMPLE_QUIZ_COLUMNS);
  db.exec(`
    CREATE TABLE IF NOT EXISTS quiz_sessions (
      id TEXT PRIMARY KEY,
      scope_json TEXT NOT NULL DEFAULT '{}',
      requested_count INTEGER NOT NULL DEFAULT 0,
      actual_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'running',
      state_json TEXT DEFAULT '{}',
      started_at TEXT,
      finished_at TEXT,
      created_at TEXT,
      updated_at TEXT
    );
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_quiz_sessions_status ON quiz_sessions(status, started_at)');
}

/** 解析试卷（答案卷）相关表：幂等建表，不提升 dataSchemaVersion。 */
function ensureAnswerSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS paper_answer_documents (
      id TEXT PRIMARY KEY,
      paper_id TEXT NOT NULL,
      title TEXT,
      file_name TEXT,
      kind TEXT,
      source_path TEXT,
      source_hash TEXT,
      extract_status TEXT NOT NULL DEFAULT 'ready',
      question_count INTEGER NOT NULL DEFAULT 0,
      matched_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT,
      updated_at TEXT
    );
    CREATE TABLE IF NOT EXISTS paper_answer_paragraphs (
      id TEXT PRIMARY KEY,
      answer_doc_id TEXT NOT NULL,
      idx INTEGER,
      text TEXT
    );
    CREATE TABLE IF NOT EXISTS paper_answers (
      id TEXT PRIMARY KEY,
      paper_id TEXT NOT NULL,
      answer_doc_id TEXT,
      section TEXT,
      question_no INTEGER NOT NULL,
      question_type TEXT DEFAULT 'choice',
      answer TEXT,
      analysis TEXT,
      answer_source TEXT DEFAULT 'answer_file',
      confidence REAL DEFAULT 0.5,
      needs_review INTEGER NOT NULL DEFAULT 0,
      source_paragraph_idx INTEGER,
      created_at TEXT,
      updated_at TEXT
    );
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_paper_answers_paper ON paper_answers(paper_id, question_no)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_paper_answer_paragraphs_doc ON paper_answer_paragraphs(answer_doc_id, idx)');
}

/** 外刊文章（AI 出题）相关表：幂等建表 + 补列，不提升 dataSchemaVersion。 */
function ensureArticleSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS paper_figures (
      id TEXT PRIMARY KEY,
      paper_id TEXT NOT NULL,
      idx INTEGER NOT NULL DEFAULT 0,
      width INTEGER DEFAULT 0,
      height INTEGER DEFAULT 0,
      page_no INTEGER,
      data TEXT NOT NULL,
      created_at TEXT,
      updated_at TEXT
    );
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_paper_figures_paper ON paper_figures(paper_id, idx)');
  try { db.exec("ALTER TABLE paper_documents ADD COLUMN origin TEXT NOT NULL DEFAULT 'paper'"); } catch { /* 已存在 */ }
  try { db.exec("ALTER TABLE paper_documents ADD COLUMN article_meta TEXT"); } catch { /* 已存在 */ }
}

const INDEX_SQL = [
  'CREATE INDEX IF NOT EXISTS idx_paper_paragraphs_section ON paper_paragraphs(paper_id, section, block_order)',
  'CREATE INDEX IF NOT EXISTS idx_paper_marks_deleted ON paper_marks(paper_id, is_deleted)',
  'CREATE UNIQUE INDEX IF NOT EXISTS ux_paper_examples_primary ON paper_examples(focus_key) WHERE is_primary = 1 AND is_deleted = 0',
  'CREATE UNIQUE INDEX IF NOT EXISTS ux_paper_examples_dedupe ON paper_examples(focus_key, text_hash) WHERE is_deleted = 0',
  'CREATE INDEX IF NOT EXISTS idx_paper_examples_card ON paper_examples(card_id, is_primary)',
  'CREATE INDEX IF NOT EXISTS idx_paper_examples_paper ON paper_examples(paper_id, paragraph_id)',
  'CREATE UNIQUE INDEX IF NOT EXISTS ux_paper_sentences_hash ON paper_sentences(paper_id, text_hash) WHERE is_deleted = 0',
  'CREATE INDEX IF NOT EXISTS idx_paper_sentences_status ON paper_sentences(parse_status, practice_status)',
  'CREATE INDEX IF NOT EXISTS idx_paper_practice_records_session ON paper_practice_records(session_id)',
  'CREATE INDEX IF NOT EXISTS idx_paper_practice_records_sentence ON paper_practice_records(sentence_id)',
  'CREATE INDEX IF NOT EXISTS idx_paper_split_items_batch ON paper_split_items(batch_id)',
  'CREATE INDEX IF NOT EXISTS idx_card_recommendations_card ON card_recommendations(card_id, status)',
  'CREATE UNIQUE INDEX IF NOT EXISTS ux_card_rec_en ON card_recommendations(focus_key, en) WHERE is_deleted = 0 AND focus_key <> \'\' AND en <> \'\'',
  'CREATE INDEX IF NOT EXISTS idx_card_rec_focus ON card_recommendations(focus_key, status, is_deleted)',
  'CREATE INDEX IF NOT EXISTS idx_rec_run_focus ON recommendation_runs(focus_key, generated_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_rec_run_card ON recommendation_runs(card_id, generated_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_recommendation_runs_card ON recommendation_runs(card_id, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_paper_migration_runs_version ON paper_migration_runs(version, started_at)',
  'CREATE UNIQUE INDEX IF NOT EXISTS ux_decks_paper ON translation_decks(paper_id) WHERE deck_kind = \'paper\' AND paper_id IS NOT NULL',
];

const SETTINGS = {
  paper_zh_correct_ratio: '0.85',
  paper_zh_partial_ratio: '0.6',
  paper_batch_size: '40',
  paper_batch_size_low: '20',
  paper_fold_chars: '5000',
  paper_noise_warn_ratio: '0.4',
  paper_question_min: '3',
  paper_sentence_max_chars: '400',
  paper_practice_per_session: '20',
  paper_example_show: '20',
  paper_example_hard: '200',
  paper_recommend_per_card_day: '3',
  paper_recommend_reuse_days: '7',
  paper_split_rollback_days: '7',
  paper_recommend_items_min: '2',
  paper_recommend_items_max: '5',
  paper_parse_ai_enabled: '1',
};

function nowIso() {
  return new Date().toISOString();
}

function makeId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name);
}

function columnNames(db, table) {
  try {
    return db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name);
  } catch {
    return [];
  }
}

function countRows(db) {
  const tables = ['translation_cards', 'translation_reviews', 'translation_decks', 'paper_documents', 'paper_paragraphs', 'paper_marks'];
  const result = {};
  for (const table of tables) {
    try {
      result[table] = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
    } catch {
      result[table] = 0;
    }
  }
  return result;
}

function migrationStatus(db) {
  const version = Number(db.pragma('user_version', { simple: true })) || 0;
  const tables = new Set(tableNames(db));
  const missing = ['paper_sentences', 'paper_examples', 'paper_parse_cache', 'paper_practice_sessions', 'paper_practice_records', 'paper_split_batches', 'paper_split_items', 'card_recommendations', 'recommendation_runs', 'paper_migration_runs']
    .filter((name) => !tables.has(name));
  return { version, ok: version >= SCHEMA_VERSION && missing.length === 0, missing };
}

function backup(db, rowsBefore) {
  if (!db.name || db.name === ':memory:' || !fs.existsSync(db.name)) return { rel: '', sha256: '' };
  const dir = path.join(path.dirname(db.name), 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, `migrate-v3-to-v4-${nowIso().replace(/[:.]/g, '-')}.db`);
  db.pragma('wal_checkpoint(TRUNCATE)');
  fs.copyFileSync(db.name, target);
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex');
  const Database = require('better-sqlite3');
  const probe = new Database(target, { readonly: true, fileMustExist: true });
  try {
    const probeRows = countRows(probe);
    for (const key of Object.keys(rowsBefore)) {
      if (probeRows[key] !== rowsBefore[key]) throw Object.assign(new Error(`备份校验失败：${key}`), { code: 'E-SCHEMA-002' });
    }
  } finally {
    probe.close();
  }
  return { rel: path.relative(path.dirname(db.name), target).replace(/\\/g, '/'), sha256 };
}

function addColumns(db, table, columns) {
  const existing = new Set(columnNames(db, table));
  if (!existing.size) return;
  for (const [name, ddl] of columns) {
    if (!existing.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${ddl}`);
  }
}

function matchPaper(db, sourceRef) {
  const ref = String(sourceRef || '').trim();
  if (!ref) return null;
  const separator = ref.lastIndexOf(' · ');
  const fileName = separator >= 0 ? ref.slice(separator + 3).trim() : ref;
  const title = separator >= 0 ? ref.slice(0, separator).trim() : '';
  const papers = db.prepare('SELECT id, title, file_name FROM paper_documents').all();
  const byFile = papers.filter((paper) => paper.file_name === fileName);
  if (byFile.length === 1) return byFile[0];
  if (byFile.length > 1) return null;
  const wanted = normalizeTitle(title);
  if (!wanted) return null;
  const byTitle = papers.filter((paper) => normalizeTitle(paper.title) === wanted);
  return byTitle.length === 1 ? byTitle[0] : null;
}

function locateInPaper(db, paperId, example) {
  const needle = String(example || '').trim();
  if (!paperId || !needle) return { location: { unknown: true }, paragraph: null };
  const paragraphs = db.prepare('SELECT id, idx, text FROM paper_paragraphs WHERE paper_id = ? ORDER BY idx ASC').all(paperId);
  const hits = [];
  for (const paragraph of paragraphs) {
    const haystack = String(paragraph.text || '');
    let from = haystack.indexOf(needle);
    while (from >= 0) {
      hits.push({ paragraphId: paragraph.id, idx: paragraph.idx, start: from, end: from + needle.length });
      from = haystack.indexOf(needle, from + 1);
      if (hits.length > 1) break;
    }
    if (hits.length > 1) break;
  }
  if (hits.length !== 1) return { location: { unknown: true }, paragraph: null };
  return { location: { unknown: false, paragraphId: hits[0].paragraphId, idx: hits[0].idx, start: hits[0].start, end: hits[0].end }, paragraph: hits[0] };
}

function backfill(db, batchId) {
  const report = { inserted: 0, skipped: { no_focus: 0, empty_example: 0, duplicate: 0 }, unknown: 0, failed: 0 };
  const cards = db.prepare(`
    SELECT * FROM translation_cards
    WHERE (origin = 'paper' OR source_type = 'paper') AND COALESCE(deleted_at, '') = ''
  `).all();

  const insert = db.prepare(`
    INSERT INTO paper_examples (
      id, paper_id, paragraph_id, card_id, focus_key, text, text_hash, is_primary, origin,
      source_label, source_ref, location_json, provenance_status, backfill_batch_id, is_deleted, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
  `);
  const exists = db.prepare('SELECT id FROM paper_examples WHERE focus_key = ? AND text_hash = ? AND is_deleted = 0');
  const hasPrimary = db.prepare('SELECT id FROM paper_examples WHERE focus_key = ? AND is_primary = 1 AND is_deleted = 0');
  const now = nowIso();

  for (const card of cards) {
    try {
      const focus = String(card.focus_en || card.headword || card.pattern_en || card.answer_en || '').trim();
      if (!focus) { report.skipped.no_focus += 1; continue; }
      const example = String(card.answer_en || '').trim();
      if (!example) { report.skipped.empty_example += 1; continue; }
      const key = focusKey(focus);
      const hash = textHash(example);
      if (exists.get(key, hash)) { report.skipped.duplicate += 1; continue; }

      const paper = matchPaper(db, card.source_ref || '');
      const located = paper ? locateInPaper(db, paper.id, example) : { location: { unknown: true }, paragraph: null };
      if (located.location.unknown) report.unknown += 1;
      const sourceLabel = buildSourceLabel({
        title: paper?.title || String(card.source_ref || '').split(' · ')[0] || '出处未知',
        blockLabel: '',
        paragraphOrdinal: located.location.unknown ? 0 : Number(located.location.idx || 0) + 1,
        questionNo: 0,
      });
      const primary = hasPrimary.get(key) ? 0 : 1;
      insert.run(
        makeId('pex'), paper?.id || null, located.location.unknown ? null : located.paragraph.paragraphId,
        card.id, key, example, hash, primary, BACKFILL_ORIGIN,
        sourceLabel, card.source_ref || '', JSON.stringify(located.location),
        located.location.unknown ? 'unknown' : 'known', batchId, now, now,
      );
      report.inserted += 1;
    } catch {
      report.failed += 1;
    }
  }
  return report;
}

function seedSettings(db) {
  const now = nowIso();
  const insert = db.prepare('INSERT OR IGNORE INTO english_settings (key, value, updated_at) VALUES (?, ?, ?)');
  for (const [key, value] of Object.entries(SETTINGS)) insert.run(key, value, now);
}

function migrateV4(db) {
  const status = migrationStatus(db);
  if (status.ok) {
    db.transaction(() => ensureExtendedColumns(db))();
    return { ok: true, skipped: true, version: status.version };
  }

  const integrity = db.pragma('integrity_check', { simple: true });
  if (String(integrity).toLowerCase() !== 'ok') {
    throw Object.assign(new Error(`数据库完整性检查失败：${integrity}`), { code: 'E-SCHEMA-002' });
  }

  const rowsBefore = countRows(db);
  const backupInfo = backup(db, rowsBefore);
  const batchId = makeId('paperbackfill');
  let report = null;

  const run = db.transaction(() => {
    db.exec(LEGACY_TABLES_SQL);
    db.exec(NEW_TABLES_SQL);
    addColumns(db, 'paper_documents', DOCUMENT_COLUMNS);
    addColumns(db, 'paper_paragraphs', PARAGRAPH_COLUMNS);
    addColumns(db, 'paper_marks', MARK_COLUMNS);
    addColumns(db, 'translation_decks', DECK_COLUMNS);
    ensureExtendedColumns(db);
    for (const sql of INDEX_SQL) db.exec(sql);

    db.exec(`
      UPDATE paper_documents SET
        title_norm = COALESCE(NULLIF(title_norm, ''), lower(replace(replace(title, ' ', ''), '　', ''))),
        rule_version = COALESCE(NULLIF(rule_version, ''), '${RULE_VERSION}'),
        extract_status = COALESCE(NULLIF(extract_status, ''), 'pending'),
        updated_at = COALESCE(NULLIF(updated_at, ''), created_at)
    `);
    db.exec(`
      UPDATE paper_paragraphs SET
        section = COALESCE(NULLIF(section, ''), 'reading'),
        block_key = COALESCE(NULLIF(block_key, ''), 'legacy-whole'),
        block_order = CASE WHEN COALESCE(block_order, 0) = 0 THEN COALESCE(idx, 0) + 1 ELSE block_order END,
        is_noise = COALESCE(is_noise, 0)
    `);
    db.exec(`
      UPDATE paper_marks SET
        mark_kind = COALESCE(NULLIF(mark_kind, ''), 'word'),
        is_deleted = COALESCE(is_deleted, 0),
        updated_at = COALESCE(NULLIF(updated_at, ''), created_at)
    `);

    seedSettings(db);
    report = backfill(db, batchId);

    db.pragma(`user_version = ${SCHEMA_VERSION}`);
    db.prepare("INSERT OR REPLACE INTO english_meta (key, value) VALUES ('data_schema_version', '4')").run();
    db.prepare("INSERT OR REPLACE INTO english_meta (key, value) VALUES ('migrated_at', ?)").run(nowIso());
    db.prepare(`
      INSERT INTO paper_migration_runs (
        id, version, backup_rel, backup_sha256, rows_before_json, rows_after_json,
        batch_id, result, note, started_at, finished_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'done', ?, ?, ?)
    `).run(
      makeId('pmig'), SCHEMA_VERSION, backupInfo.rel, backupInfo.sha256,
      JSON.stringify(rowsBefore), JSON.stringify(rowsBefore), batchId,
      JSON.stringify(report), nowIso(), nowIso(),
    );
  });
  run();

  const rowsAfter = countRows(db);
  for (const key of Object.keys(rowsBefore)) {
    if (rowsAfter[key] !== rowsBefore[key]) {
      throw Object.assign(new Error(`v4 迁移后行数不守恒：${key} ${rowsBefore[key]} -> ${rowsAfter[key]}`), { code: 'E-SCHEMA-003' });
    }
  }

  return {
    ok: true,
    skipped: false,
    version: SCHEMA_VERSION,
    batchId,
    backupPath: backupInfo.rel,
    backupSha256: backupInfo.sha256,
    rowsBefore,
    rowsAfter,
    report,
  };
}

function rollbackBackfill(db, batchId) {
  if (!db || typeof db.prepare !== 'function') throw new Error('rollbackBackfill 需要 db');
  if (!batchId) return { ok: false, code: 'E-CONFIRM-REQUIRED' };
  const result = db.prepare('DELETE FROM paper_examples WHERE backfill_batch_id = ?').run(batchId);
  db.prepare("UPDATE paper_migration_runs SET result = 'rolled_back', finished_at = ? WHERE batch_id = ?").run(nowIso(), batchId);
  return { ok: true, removed: result.changes };
}

module.exports = {
  SCHEMA_VERSION,
  migrateV4,
  rollbackBackfill,
  migrationStatus,
  matchPaper,
  locateInPaper,
  countRows,
  ensureQuizSchema,
  ensureAnswerSchema,
  ensureArticleSchema,
};