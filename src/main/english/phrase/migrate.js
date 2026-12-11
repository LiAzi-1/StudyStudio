'use strict';
/**
 * 词组卡片 v2 合并迁移（RK-P02）。
 *
 * 一次幂等迁移同时落地上一期 22 列 + 本期 15 列 + 13 张新表，
 * 迁移前强制备份并校验；失败即抛，由上层转入只读 blocked 态。
 * 不删除旧唯一键，也不删除旧列。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EXTRACT_VERSION, PROMPT_VERSION } = require('./constants.js');

const SCHEMA_VERSION = 3;
const SCHEMA_VERSION_V2 = 2;

const REQUIRED_TABLES = [
  'card_sessions',
  'card_candidates',
  'import_batches',
  'import_batch_rows',
  'rebuild_runs',
  'legacy_conversions',
  'english_meta',
  'english_settings',
  'english_migrations',
  'ai_traces',
  'card_tags',
  'reading_materials',
  'reading_annotations',
  'card_templates',
];

const REQUIRED_CARD_COLUMNS = [
  // v1.1 已存在（三分词库）
  'primary_category', 'categories', 'origin',
  // 本期 15 列
  'focus_en', 'focus_blocks', 'accepted_answers', 'focus_key', 'hint_zh', 'hint_note',
  'tag_list', 'focus_type', 'card_kind', 'legacy', 'extraction_status', 'extract_version',
  'ai_confidence', 'ai_reason', 'converted_at',
  // 上一期 22 列中尚未落地的部分
  'lemma', 'sense_key', 'headword', 'source_type', 'source_ref', 'template_id',
  'template_snapshot', 'pron', 'pos', 'examples', 'collocations', 'deleted_at',
];

const CARD_COLUMN_ADDITIONS = [
  ['primary_category', "TEXT NOT NULL DEFAULT 'new'"],
  ['categories', 'TEXT'],
  ['origin', "TEXT DEFAULT 'import'"],
  ['focus_en', 'TEXT'],
  ['focus_blocks', 'TEXT'],
  ['accepted_answers', 'TEXT'],
  ['focus_key', 'TEXT'],
  ['hint_zh', 'TEXT'],
  ['hint_note', 'TEXT'],
  ['tag_list', 'TEXT'],
  ['focus_type', "TEXT DEFAULT 'phrase'"],
  ['card_kind', "TEXT DEFAULT 'phrase'"],
  ['legacy', 'INTEGER NOT NULL DEFAULT 0'],
  ['extraction_status', "TEXT DEFAULT 'ready'"],
  ['extract_version', 'TEXT'],
  ['ai_confidence', 'REAL'],
  ['ai_reason', 'TEXT'],
  ['converted_at', 'TEXT'],
  ['lemma', 'TEXT'],
  ['sense_key', "TEXT DEFAULT 'default'"],
  ['headword', 'TEXT'],
  ['source_type', "TEXT DEFAULT 'import'"],
  ['source_ref', 'TEXT'],
  ['template_id', 'TEXT'],
  ['template_snapshot', 'TEXT'],
  ['pron', 'TEXT'],
  ['pos', 'TEXT'],
  ['examples', 'TEXT'],
  ['collocations', 'TEXT'],
  ['deleted_at', 'TEXT'],
  // 拓展词（AI 补的同根词 / 易混词，落在同一词库）
  ['is_extension', 'INTEGER NOT NULL DEFAULT 0'],
  ['ext_kind', 'TEXT'],
  ['ext_parent_key', 'TEXT'],
  ['ext_source', 'TEXT'],
];

const REVIEW_COLUMN_ADDITIONS = [
  ['question_type', "TEXT DEFAULT 'write'"],
  ['rating_source', "TEXT DEFAULT 'auto'"],
  ['session_id', 'TEXT'],
  ['session_seq', 'INTEGER'],
  ['verdict', 'TEXT'],
  ['matched_candidate', 'TEXT'],
  ['missing_blocks', 'TEXT'],
  ['hint_level', 'INTEGER DEFAULT 0'],
  ['hint_count', 'INTEGER DEFAULT 0'],
  ['normalized_user', 'TEXT'],
];

const CREATE_TABLES_SQL = `
  CREATE TABLE IF NOT EXISTS card_sessions (
    id TEXT PRIMARY KEY,
    card_id TEXT NOT NULL,
    day TEXT NOT NULL,
    session_seq INTEGER NOT NULL DEFAULT 1,
    stage TEXT NOT NULL DEFAULT 'write',
    session_completed INTEGER NOT NULL DEFAULT 0,
    write_result TEXT,
    spell_result TEXT,
    opened_at TEXT NOT NULL,
    closed_at TEXT,
    hint_level INTEGER NOT NULL DEFAULT 0,
    hint_count INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS card_candidates (
    id TEXT PRIMARY KEY,
    batch_id TEXT,
    deck_id TEXT,
    source_row INTEGER,
    focus_en TEXT,
    focus_blocks TEXT,
    accepted_answers TEXT,
    hint_zh TEXT,
    context_zh TEXT,
    example_en TEXT,
    pitfall TEXT,
    tag TEXT,
    tag_list TEXT,
    focus_type TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    confidence REAL,
    reason TEXT,
    marks TEXT,
    created_at TEXT NOT NULL,
    reviewed_at TEXT
  );

  CREATE TABLE IF NOT EXISTS import_batches (
    id TEXT PRIMARY KEY,
    source_file TEXT,
    deck_name TEXT,
    total_rows INTEGER NOT NULL DEFAULT 0,
    ready_rows INTEGER NOT NULL DEFAULT 0,
    review_rows INTEGER NOT NULL DEFAULT 0,
    rejected_rows INTEGER NOT NULL DEFAULT 0,
    extract_version TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS import_batch_rows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id TEXT NOT NULL,
    source_row INTEGER,
    status TEXT NOT NULL,
    reason_code TEXT,
    detail TEXT
  );

  CREATE TABLE IF NOT EXISTS rebuild_runs (
    id TEXT PRIMARY KEY,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    status TEXT NOT NULL DEFAULT 'running',
    backup_rel TEXT,
    cards_before INTEGER,
    cards_after INTEGER,
    decks_before INTEGER,
    decks_after INTEGER,
    operator TEXT,
    note TEXT
  );

  CREATE TABLE IF NOT EXISTS legacy_conversions (
    id TEXT PRIMARY KEY,
    card_id TEXT NOT NULL,
    from_version TEXT,
    to_version TEXT,
    changed INTEGER NOT NULL DEFAULT 0,
    reason TEXT,
    converted_at TEXT NOT NULL,
    undone_at TEXT
  );

  CREATE TABLE IF NOT EXISTS english_meta (
    key TEXT PRIMARY KEY,
    value TEXT
  );

  CREATE TABLE IF NOT EXISTS english_settings (
    key TEXT PRIMARY KEY,
    value TEXT,
    updated_at TEXT
  );

  CREATE TABLE IF NOT EXISTS english_migrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    version INTEGER NOT NULL,
    applied_at TEXT NOT NULL,
    note TEXT
  );

  CREATE TABLE IF NOT EXISTS ai_traces (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    purpose TEXT NOT NULL,
    model TEXT,
    prompt_version TEXT,
    input_tokens INTEGER DEFAULT 0,
    output_tokens INTEGER DEFAULT 0,
    duration_ms INTEGER DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'ok',
    error_code TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS card_tags (
    card_id TEXT NOT NULL,
    tag TEXT NOT NULL,
    PRIMARY KEY (card_id, tag)
  );

  CREATE TABLE IF NOT EXISTS reading_materials (
    id TEXT PRIMARY KEY,
    title TEXT,
    body_path TEXT,
    body_hash TEXT,
    word_count INTEGER,
    imported_at TEXT
  );

  CREATE TABLE IF NOT EXISTS reading_annotations (
    id TEXT PRIMARY KEY,
    material_id TEXT NOT NULL,
    card_id TEXT,
    start_offset INTEGER,
    end_offset INTEGER,
    matched_text TEXT,
    category TEXT,
    material_hash TEXT
  );

  CREATE TABLE IF NOT EXISTS card_templates (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    fields TEXT,
    question_types TEXT,
    created_at TEXT
  );
`;

const INDEX_SQL = [
  'CREATE INDEX IF NOT EXISTS idx_cards_queue ON translation_cards(state, due_at, legacy)',
  'CREATE INDEX IF NOT EXISTS idx_cards_focus_key ON translation_cards(focus_key) WHERE legacy = 0 AND deleted_at IS NULL',
  'CREATE INDEX IF NOT EXISTS idx_cards_phrase_type ON translation_cards(card_kind, focus_type)',
  'CREATE UNIQUE INDEX IF NOT EXISTS ux_reviews_session_type ON translation_reviews(session_id, session_seq) WHERE session_id IS NOT NULL',
  'CREATE INDEX IF NOT EXISTS idx_reviews_time_type ON translation_reviews(reviewed_at, question_type)',
  'CREATE UNIQUE INDEX IF NOT EXISTS ux_sessions_open ON card_sessions(card_id) WHERE session_completed = 0 AND closed_at IS NULL',
  'CREATE INDEX IF NOT EXISTS idx_sessions_day ON card_sessions(day)',
  'CREATE INDEX IF NOT EXISTS idx_cand_batch ON card_candidates(batch_id, status)',
  'CREATE INDEX IF NOT EXISTS idx_rows_batch ON import_batch_rows(batch_id)',
  'CREATE INDEX IF NOT EXISTS idx_rebuild_time ON rebuild_runs(started_at)',
  'CREATE INDEX IF NOT EXISTS idx_conv_card ON legacy_conversions(card_id)',
];

const BUSINESS_UNIQUE_SQL = 'CREATE UNIQUE INDEX IF NOT EXISTS ux_cards_business_key ON translation_cards(deck_id, lemma, sense_key, card_kind) WHERE deleted_at IS NULL';

const SETTINGS_DEFAULTS = {
  accepted_allow_sentence: '0',
  session_question_limit: '80',
  easy_enabled: '1',
  easy_total_ms: '12000',
  hint_downgrade: '0',
  ai_batch_size: '30',
  ai_concurrency: '2',
  ai_max_tokens: '3000',
  legacy_in_queue: '0',
  extract_version: EXTRACT_VERSION,
  prompt_version: PROMPT_VERSION,
};

const META_DEFAULTS = {
  data_schema_version: String(SCHEMA_VERSION),
  extract_version: EXTRACT_VERSION,
  prompt_version: PROMPT_VERSION,
  fixture_version: 'fixture-119-v1',
  last_doctor_code: '',
};

function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name);
}

function columnNames(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name);
}

function schemaStatus(db) {
  const tables = new Set(tableNames(db));
  const missingTables = REQUIRED_TABLES.filter((name) => !tables.has(name));
  const cards = new Set(columnNames(db, 'translation_cards'));
  const missingColumns = REQUIRED_CARD_COLUMNS.filter((name) => !cards.has(name));
  const version = Number(db.pragma('user_version', { simple: true })) || 0;
  return {
    ok: version >= SCHEMA_VERSION_V2 && missingTables.length === 0 && missingColumns.length === 0,
    version,
    missing: { tables: missingTables, columns: missingColumns },
  };
}

function countRows(db) {
  const result = {};
  for (const table of ['translation_decks', 'translation_cards', 'translation_reviews', 'translation_wrong_book']) {
    try {
      result[table] = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
    } catch {
      result[table] = 0;
    }
  }
  return result;
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function fileSha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function isFileDatabase(db) {
  return Boolean(db && db.name && db.name !== ':memory:' && fs.existsSync(db.name));
}

function backupsDir(dbFile) {
  const dir = path.join(path.dirname(dbFile), 'backups');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function findReusableBackup(dir, rows, prefix = 'migrate-v1-to-v2') {
  try {
    const pattern = new RegExp(`^${prefix}-.*\\.db$`);
    const files = fs.readdirSync(dir)
      .filter((name) => pattern.test(name))
      .map((name) => path.join(dir, name))
      .sort()
      .reverse();
    if (!files.length) return '';
    const latest = files[0];
    const Database = require('better-sqlite3');
    const probe = new Database(latest, { readonly: true, fileMustExist: true });
    try {
      const probeRows = countRows(probe);
      const same = Object.keys(rows).every((key) => probeRows[key] === rows[key]);
      return same ? latest : '';
    } finally {
      probe.close();
    }
  } catch {
    return '';
  }
}

function backupDatabase(db, rowsBefore, prefix = 'migrate-v1-to-v2') {
  if (!isFileDatabase(db)) return { path: '', sha256: '' };
  const dir = backupsDir(db.name);
  const reusable = findReusableBackup(dir, rowsBefore, prefix);
  if (reusable) return { path: reusable, sha256: fileSha256(reusable), reused: true };
  const target = path.join(dir, `${prefix}-${stamp()}.db`);
  db.pragma('wal_checkpoint(TRUNCATE)');
  fs.copyFileSync(db.name, target);
  const sha256 = fileSha256(target);
  const Database = require('better-sqlite3');
  const probe = new Database(target, { readonly: true, fileMustExist: true });
  try {
    const probeRows = countRows(probe);
    for (const key of Object.keys(rowsBefore)) {
      if (probeRows[key] !== rowsBefore[key]) {
        throw Object.assign(new Error(`备份校验失败：${key} 行数不一致`), { code: 'E-SCHEMA-002' });
      }
    }
  } finally {
    probe.close();
  }
  return { path: target, sha256, reused: false };
}

function addColumns(db, table, additions) {
  const existing = new Set(columnNames(db, table));
  for (const [name, ddl] of additions) {
    if (!existing.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${ddl}`);
  }
}

function backfillLegacyCards(db) {
  db.exec(`
    UPDATE translation_cards
    SET lemma = lower(substr(answer_en, 1, 120)),
        sense_key = COALESCE(NULLIF(sense_key, ''), 'default'),
        headword = COALESCE(headword, answer_en),
        card_kind = COALESCE(NULLIF(card_kind, ''), 'phrase'),
        source_type = 'legacy',
        source_ref = 'legacy:' || deck_id,
        extraction_status = COALESCE(NULLIF(extraction_status, ''), 'ready'),
        legacy = 1,
        extract_version = COALESCE(extract_version, '')
    WHERE headword IS NULL OR headword = '';
  `);
  // 同 deck 下同 lemma 卡可能撞新业务键，按 rowid 给后续冲突行改 sense_key
  db.exec(`
    UPDATE translation_cards
    SET sense_key = 'legacy_' || rowid
    WHERE rowid IN (
      SELECT rowid FROM (
        SELECT rowid, ROW_NUMBER() OVER (
          PARTITION BY deck_id, lemma, sense_key, card_kind ORDER BY rowid
        ) AS rn
        FROM translation_cards
      ) WHERE rn > 1
    );
  `);
}

function seedSettings(db) {
  const now = new Date().toISOString();
  const insert = db.prepare('INSERT OR IGNORE INTO english_settings (key, value, updated_at) VALUES (?, ?, ?)');
  for (const [key, value] of Object.entries(SETTINGS_DEFAULTS)) insert.run(key, value, now);
  const meta = db.prepare('INSERT OR IGNORE INTO english_meta (key, value) VALUES (?, ?)');
  for (const [key, value] of Object.entries(META_DEFAULTS)) meta.run(key, value);
}

function migrateV2(db) {
  const status = schemaStatus(db);
  if (status.ok) {
    const v3 = migrateV3(db);
    return { ok: true, skipped: true, version: status.version, v3 };
  }

  const integrity = db.pragma('integrity_check', { simple: true });
  if (String(integrity).toLowerCase() !== 'ok') {
    throw Object.assign(new Error(`数据库完整性检查失败：${integrity}`), { code: 'E-SCHEMA-002' });
  }

  const rowsBefore = countRows(db);
  const backup = backupDatabase(db, rowsBefore);

  const run = db.transaction(() => {
    db.exec(CREATE_TABLES_SQL);
    addColumns(db, 'translation_cards', CARD_COLUMN_ADDITIONS);
    addColumns(db, 'translation_reviews', REVIEW_COLUMN_ADDITIONS);
    backfillLegacyCards(db);
    db.exec(BUSINESS_UNIQUE_SQL);
    for (const sql of INDEX_SQL) db.exec(sql);
    seedSettings(db);
  });
  run();

  db.pragma(`user_version = ${SCHEMA_VERSION_V2}`);
  const now = new Date().toISOString();
  db.prepare("INSERT OR REPLACE INTO english_meta (key, value) VALUES ('data_schema_version', ?)").run(String(SCHEMA_VERSION_V2));
  db.prepare("INSERT OR REPLACE INTO english_meta (key, value) VALUES ('migrated_at', ?)").run(now);
  db.prepare('INSERT INTO english_migrations (version, applied_at, note) VALUES (?, ?, ?)')
    .run(SCHEMA_VERSION_V2, now, `merge-v1-to-v2 from ${EXTRACT_VERSION}`);

  const rowsAfter = countRows(db);
  for (const key of Object.keys(rowsBefore)) {
    if (rowsAfter[key] !== rowsBefore[key]) {
      throw Object.assign(new Error(`迁移后行数不守恒：${key} ${rowsBefore[key]} -> ${rowsAfter[key]}`), { code: 'E-SCHEMA-003' });
    }
  }

  const v3 = migrateV3(db);
  return {
    ok: true,
    skipped: false,
    version: SCHEMA_VERSION_V2,
    backupPath: backup.path,
    backupSha256: backup.sha256,
    backupReused: Boolean(backup.reused),
    rowsBefore,
    rowsAfter,
    v3,
  };
}

const V3_REQUIRED_TABLES = [
  'practice_sessions',
  'practice_records',
  'rating_overrides',
  'note_orphans',
  'template_applies',
  'sentence_parses',
];

const V3_CARD_COLUMNS = [
  ['note', 'TEXT'],
  ['note_source', 'TEXT'],
  ['note_updated_at', 'TEXT'],
];

const V3_TEMPLATE_COLUMNS = [
  ['status', "TEXT NOT NULL DEFAULT 'active'"],
  ['is_default', 'INTEGER NOT NULL DEFAULT 0'],
  ['deck_id', 'TEXT'],
  ['version', 'INTEGER NOT NULL DEFAULT 1'],
  ['front_fields', 'TEXT'],
  ['back_fields', 'TEXT'],
  ['is_builtin', 'INTEGER NOT NULL DEFAULT 0'],
  ['description', 'TEXT'],
  ['sort_order', 'INTEGER NOT NULL DEFAULT 0'],
  ['created_by', 'TEXT'],
  ['updated_at', 'TEXT'],
];

const V3_SESSION_COLUMNS = [
  ['auto_snapshot', 'TEXT'],
  ['abandon_reason', 'TEXT'],
  ['closed_stage', 'TEXT'],
  ['practice_blocked', 'INTEGER NOT NULL DEFAULT 0'],
];

const V3_TAG_COLUMNS = [['created_at', 'TEXT']];

const V3_CREATE_SQL = `
  CREATE TABLE IF NOT EXISTS practice_sessions (
    id TEXT PRIMARY KEY,
    mode TEXT NOT NULL,
    scope TEXT,
    deck_id TEXT,
    planned_questions INTEGER NOT NULL DEFAULT 0,
    answered INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'open',
    started_at TEXT NOT NULL,
    closed_at TEXT
  );

  CREATE TABLE IF NOT EXISTS practice_records (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    card_id TEXT NOT NULL,
    question_type TEXT NOT NULL,
    day TEXT NOT NULL,
    result TEXT NOT NULL,
    is_completed INTEGER NOT NULL DEFAULT 0,
    is_skipped INTEGER NOT NULL DEFAULT 0,
    action_count INTEGER NOT NULL DEFAULT 1,
    fsrs_applied INTEGER NOT NULL DEFAULT 0,
    hit_ratio REAL,
    target_tokens INTEGER,
    correct_tokens INTEGER,
    diff_json TEXT,
    sub_mode TEXT,
    attempt_no INTEGER NOT NULL DEFAULT 1,
    option_snapshot TEXT,
    correct_index INTEGER,
    chosen_index INTEGER,
    tf_is_true INTEGER,
    tamper_note TEXT,
    duration_ms INTEGER,
    card_deleted INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    CHECK (is_completed = 0 OR is_skipped = 0),
    CHECK (action_count = 1),
    CHECK (fsrs_applied = 0),
    CHECK (question_type NOT IN ('write', 'spell'))
  );

  CREATE TABLE IF NOT EXISTS rating_overrides (
    id TEXT PRIMARY KEY,
    card_id TEXT NOT NULL,
    session_id TEXT,
    original_rating INTEGER NOT NULL,
    new_rating INTEGER NOT NULL,
    auto_snapshot TEXT,
    action_count INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    undone_at TEXT,
    CHECK (new_rating BETWEEN 1 AND 4)
  );

  CREATE TABLE IF NOT EXISTS note_orphans (
    id TEXT PRIMARY KEY,
    card_id TEXT,
    note TEXT,
    source TEXT,
    created_at TEXT NOT NULL,
    claimed_at TEXT
  );

  CREATE TABLE IF NOT EXISTS template_applies (
    id TEXT PRIMARY KEY,
    template_id TEXT NOT NULL,
    applied_at TEXT NOT NULL,
    affected INTEGER NOT NULL DEFAULT 0,
    snapshot TEXT,
    rolled_back_at TEXT
  );

  CREATE TABLE IF NOT EXISTS sentence_parses (
    card_id TEXT NOT NULL,
    example_hash TEXT NOT NULL,
    prompt_version TEXT NOT NULL,
    parse_json TEXT,
    model TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (card_id, example_hash, prompt_version)
  );
`;

const V3_INDEX_SQL = [
  "CREATE UNIQUE INDEX IF NOT EXISTS ux_practice_open ON practice_sessions(status) WHERE status = 'open'",
  'CREATE INDEX IF NOT EXISTS idx_practice_records_session ON practice_records(session_id)',
  'CREATE INDEX IF NOT EXISTS idx_practice_records_card_day ON practice_records(card_id, day)',
  'CREATE INDEX IF NOT EXISTS idx_practice_records_type_day ON practice_records(question_type, day)',
  'CREATE INDEX IF NOT EXISTS idx_rating_overrides_card ON rating_overrides(card_id, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_sentence_parses_hash ON sentence_parses(example_hash)',
];

const V3_SETTINGS = {
  practice_shadow_max_cards: '20',
  practice_quiz_max: '30',
  practice_quiz_per_card_daily: '3',
  quiz_distractor_exclude: '0.85',
  quiz_option_dedupe: '0.75',
  tree_jaccard: '0.5',
  tree_edit: '0.6',
  tree_cache_ttl_ms: '300000',
  rating_window_hours: '24',
  rating_max_actions: '2',
  template_rollback_days: '7',
  sentence_ai_per_day: '200',
};

function schemaStatusV3(db) {
  const tables = new Set(tableNames(db));
  const missingTables = V3_REQUIRED_TABLES.filter((name) => !tables.has(name));
  const cards = new Set(columnNames(db, 'translation_cards'));
  const missingColumns = V3_CARD_COLUMNS.filter(([name]) => !cards.has(name)).map(([name]) => name);
  const templates = new Set(columnNames(db, 'card_templates'));
  const missingTemplateColumns = V3_TEMPLATE_COLUMNS.filter(([name]) => !templates.has(name)).map(([name]) => name);
  const version = Number(db.pragma('user_version', { simple: true })) || 0;
  return {
    ok: version >= 3 && missingTables.length === 0 && missingColumns.length === 0 && missingTemplateColumns.length === 0,
    version,
    missing: { tables: missingTables, columns: missingColumns, templateColumns: missingTemplateColumns },
  };
}

function seedV3Settings(db) {
  const now = new Date().toISOString();
  const insert = db.prepare('INSERT OR IGNORE INTO english_settings (key, value, updated_at) VALUES (?, ?, ?)');
  for (const [key, value] of Object.entries(V3_SETTINGS)) insert.run(key, value, now);
}

function migrateV3(db) {
  const status = schemaStatusV3(db);
  if (status.ok) return { ok: true, skipped: true, version: 3 };

  const integrity = db.pragma('integrity_check', { simple: true });
  if (String(integrity).toLowerCase() !== 'ok') {
    throw Object.assign(new Error(`数据库完整性检查失败：${integrity}`), { code: 'E-SCHEMA-002' });
  }

  const rowsBefore = countRows(db);
  const backup = backupDatabase(db, rowsBefore, 'migrate-v2-to-v3');

  const run = db.transaction(() => {
    db.exec(V3_CREATE_SQL);
    addColumns(db, 'translation_cards', V3_CARD_COLUMNS);
    addColumns(db, 'card_templates', V3_TEMPLATE_COLUMNS);
    addColumns(db, 'card_sessions', V3_SESSION_COLUMNS);
    addColumns(db, 'card_tags', V3_TAG_COLUMNS);
    addColumns(db, 'translation_reviews', REVIEW_COLUMN_ADDITIONS);
    // 主库里有同名的刷题记录表 practice_records（无 session_id），
    // 迁移窗口期在同一个库上跑 v3 时不能按插件表结构建索引。
    const practiceColumns = new Set(columnNames(db, 'practice_records'));
    for (const sql of V3_INDEX_SQL) {
      if (/ON practice_records\(/.test(sql) && !practiceColumns.has('session_id')) continue;
      db.exec(sql);
    }
    seedV3Settings(db);
  });
  run();

  db.pragma('user_version = 3');
  const now = new Date().toISOString();
  db.prepare("INSERT OR REPLACE INTO english_meta (key, value) VALUES ('data_schema_version', '3')").run();
  db.prepare("INSERT OR REPLACE INTO english_meta (key, value) VALUES ('migrated_at', ?)").run(now);
  db.prepare('INSERT INTO english_migrations (version, applied_at, note) VALUES (?, ?, ?)')
    .run(3, now, 'practice-modes-v3');

  const rowsAfter = countRows(db);
  for (const key of Object.keys(rowsBefore)) {
    if (rowsAfter[key] !== rowsBefore[key]) {
      throw Object.assign(new Error(`v3 迁移后行数不守恒：${key} ${rowsBefore[key]} -> ${rowsAfter[key]}`), { code: 'E-SCHEMA-003' });
    }
  }

  return {
    ok: true,
    skipped: false,
    version: 3,
    backupPath: backup.path,
    backupSha256: backup.sha256,
    backupReused: Boolean(backup.reused),
    rowsBefore,
    rowsAfter,
  };
}

/** 从备份恢复：调用方必须先关闭数据库句柄 */
function restoreFromBackup({ dbFile, backupPath } = {}) {
  if (!dbFile || !backupPath || !fs.existsSync(dbFile) || !fs.existsSync(backupPath)) {
    return { success: false, code: 'E-DOCTOR-001', message: '数据库文件或备份不存在' };
  }
  const preRestore = path.join(path.dirname(dbFile), 'pre-restore-' + stamp() + '.db');
  fs.copyFileSync(dbFile, preRestore);
  const temp = `${dbFile}.tmp-${Date.now()}`;
  fs.copyFileSync(backupPath, temp);
  const Database = require('better-sqlite3');
  const probe = new Database(temp, { readonly: true, fileMustExist: true });
  try {
    if (String(probe.pragma('integrity_check', { simple: true })).toLowerCase() !== 'ok') {
      fs.rmSync(temp, { force: true });
      return { success: false, code: 'E-SCHEMA-002', message: '备份文件完整性校验失败' };
    }
  } finally {
    probe.close();
  }
  fs.renameSync(temp, dbFile);
  for (const sidecar of [`${dbFile}-wal`, `${dbFile}-shm`]) {
    try { fs.rmSync(sidecar, { force: true }); } catch { /* 忽略 */ }
  }
  return { success: true, restoredFrom: backupPath, preRestorePath: preRestore };
}

module.exports = {
  SCHEMA_VERSION,
  SCHEMA_VERSION_V2,
  V3_REQUIRED_TABLES,
  REQUIRED_TABLES,
  REQUIRED_CARD_COLUMNS,
  SETTINGS_DEFAULTS,
  schemaStatus,
  schemaStatusV3,
  migrateV2,
  migrateV3,
  restoreFromBackup,
  countRows,
  backupDatabase,
};