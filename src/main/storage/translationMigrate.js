'use strict';
/**
 * 英语学习插件数据承接：主库 translation_* → 插件库 english-learning.db。
 *
 * 用户已确认「旧表不保留」：承接完成并通过门禁后，在主库单事务内删除四张旧表。
 * 门禁（缺一不可）：
 *   1. 主库在线备份成功且完整性校验通过（由调用方传入）；
 *   2. 逐表源行数 = 目标行数；
 *   3. 批次已记录 retired_tables。
 *
 * 回滚只能依赖迁移前备份；删表后旧环境变量 OPENEXAM_TRANSLATION_LEGACY 自动失效。
 */

const TABLES = Object.freeze([
  'translation_decks',
  'translation_cards',
  'translation_reviews',
  'translation_wrong_book',
]);

const LEGACY_DDL = `
  CREATE TABLE IF NOT EXISTS translation_decks (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    subject TEXT NOT NULL DEFAULT '英语',
    source_file TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS translation_cards (
    id TEXT PRIMARY KEY,
    deck_id TEXT NOT NULL,
    subject TEXT NOT NULL DEFAULT '英语',
    source_no INTEGER,
    prompt_zh TEXT NOT NULL,
    answer_en TEXT NOT NULL,
    tag TEXT,
    trigger_zh TEXT,
    pattern_en TEXT,
    alternatives_en TEXT,
    pitfall TEXT,
    state INTEGER NOT NULL DEFAULT 0,
    due_at TEXT NOT NULL,
    stability REAL NOT NULL DEFAULT 0,
    difficulty REAL NOT NULL DEFAULT 0,
    elapsed_days INTEGER NOT NULL DEFAULT 0,
    scheduled_days INTEGER NOT NULL DEFAULT 0,
    reps INTEGER NOT NULL DEFAULT 0,
    lapses INTEGER NOT NULL DEFAULT 0,
    last_review_at TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (deck_id, prompt_zh, answer_en)
  );
  CREATE TABLE IF NOT EXISTS translation_reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    card_id TEXT NOT NULL,
    rating INTEGER NOT NULL,
    user_answer TEXT,
    correct INTEGER NOT NULL DEFAULT 0,
    score REAL NOT NULL DEFAULT 0,
    duration_ms INTEGER,
    prev_due_at TEXT,
    next_due_at TEXT,
    reviewed_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS translation_wrong_book (
    card_id TEXT PRIMARY KEY,
    wrong_count INTEGER NOT NULL DEFAULT 0,
    last_wrong_at TEXT,
    resolved_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_translation_cards_due ON translation_cards(state, due_at);
  CREATE INDEX IF NOT EXISTS idx_translation_cards_deck ON translation_cards(deck_id);
  CREATE INDEX IF NOT EXISTS idx_translation_cards_tag ON translation_cards(tag);
  CREATE INDEX IF NOT EXISTS idx_translation_reviews_time ON translation_reviews(reviewed_at);
`;

function tableExists(db, name) {
  try {
    return Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
  } catch {
    return false;
  }
}

function countRows(db, table) {
  try {
    return Number(db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get()?.c) || 0;
  } catch {
    return 0;
  }
}

function columnsOf(db, table) {
  try {
    return db.pragma(`table_info(${table})`).map((column) => column.name);
  } catch {
    return [];
  }
}

function planTranslationMigration(mainDb) {
  return TABLES.filter((table) => tableExists(mainDb, table)).map((table) => ({
    table,
    rows: countRows(mainDb, table),
  }));
}

/**
 * 逐表分批复制；任何单行失败只记入 rejects，不中断其它表。
 * 调用方需先确保插件库已建表（translationReview.ensureSchema 在插件库执行）。
 */
function migrateTranslationData({ mainDb, pluginDb, batchSize = 500 } = {}) {
  if (!mainDb || !pluginDb) return { success: false, error: '需要主库与插件库连接' };
  const plan = planTranslationMigration(mainDb);
  if (!plan.length) return { success: true, skipped: true, tables: [], rejects: [] };
  const rejects = [];
  const tables = [];
  for (const item of plan) {
    const columns = columnsOf(mainDb, item.table);
    if (!columns.length) continue;
    if (!tableExists(pluginDb, item.table)) {
      rejects.push({ table: item.table, error: '插件库缺少同名表，请先打开英语学习插件初始化数据表' });
      tables.push({ table: item.table, sourceRows: item.rows, copied: 0, targetRows: 0 });
      continue;
    }
    const placeholders = columns.map(() => '?').join(', ');
    const select = mainDb.prepare(`SELECT ${columns.join(', ')} FROM ${item.table} ORDER BY rowid LIMIT ? OFFSET ?`);
    const insert = pluginDb.prepare(`INSERT OR REPLACE INTO ${item.table} (${columns.join(', ')}) VALUES (${placeholders})`);
    let offset = 0;
    let copied = 0;
    for (;;) {
      const rows = select.all(batchSize, offset);
      if (!rows.length) break;
      pluginDb.transaction(() => {
        rows.forEach((row) => {
          try {
            insert.run(...columns.map((column) => row[column]));
            copied += 1;
          } catch (error) {
            rejects.push({
              table: item.table,
              id: row.id ?? row.card_id ?? '',
              error: error?.message || String(error),
            });
          }
        });
      })();
      offset += rows.length;
      if (rows.length < batchSize) break;
    }
    tables.push({
      table: item.table,
      sourceRows: item.rows,
      copied,
      targetRows: countRows(pluginDb, item.table),
    });
  }
  const countsEqual = tables.every((item) => item.sourceRows === item.targetRows);
  return { success: countsEqual, countsEqual, tables, rejects };
}

function verifyGates({ backupOk = false, backupValid = false, tables = [], retiredRecorded = false } = {}) {
  const failures = [];
  if (!backupOk) failures.push('主库在线备份未成功');
  if (!backupValid) failures.push('备份完整性校验未通过');
  if (!tables.length) failures.push('尚未完成英语数据承接');
  if (tables.length && tables.some((item) => item.sourceRows !== item.targetRows)) {
    failures.push('逐表行数不一致');
  }
  if (!retiredRecorded) failures.push('尚未记录 retired_tables（批次审计信息）');
  return { ok: failures.length === 0, failures };
}

function retireTranslationTables(mainDb, { gates } = {}) {
  if (!gates?.ok) {
    return { success: false, code: 'E_GATE_FAILED', failures: gates?.failures || ['门禁未通过'] };
  }
  const existing = TABLES.filter((table) => tableExists(mainDb, table));
  if (!existing.length) return { success: true, dropped: [] };
  try {
    mainDb.transaction(() => {
      existing.forEach((table) => mainDb.exec(`DROP TABLE IF EXISTS ${table}`));
    })();
    return { success: true, dropped: existing };
  } catch (error) {
    return { success: false, error: `删表失败（事务已回滚）：${error.message}` };
  }
}

/** 回滚前置：在主库重建空表（数据需由迁移前备份导入） */
function restoreLegacySchema(mainDb) {
  try {
    mainDb.exec(LEGACY_DDL);
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

function legacyTablesPresent(mainDb) {
  return TABLES.filter((table) => tableExists(mainDb, table));
}

/**
 * 清理 0 行的旧表：不承接、不过门禁，直接删表，并把建表语句交给回收站保存，
 * 需要时可以按原结构重建空表。非空表一律拒绝，避免误删未承接数据。
 */
function dropEmptyLegacyTables(mainDb) {
  const present = legacyTablesPresent(mainDb);
  if (!present.length) return { success: true, tables: [] };
  const nonEmpty = present.filter((table) => countRows(mainDb, table) > 0);
  if (nonEmpty.length) {
    return { success: false, code: 'E_NOT_EMPTY', tables: nonEmpty, error: `这些旧表还有数据，需先承接：${nonEmpty.join('、')}` };
  }
  const tables = present.map((table) => {
    const row = mainDb.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
    return { name: table, sql: row?.sql || '' };
  });
  try {
    mainDb.transaction(() => {
      present.forEach((table) => mainDb.exec(`DROP TABLE IF EXISTS ${table}`));
    })();
    return { success: true, tables };
  } catch (error) {
    return { success: false, error: `删表失败（事务已回滚）：${error.message}` };
  }
}

/** 按回收站保存的建表语句重建空表 */
function recreateTables(mainDb, tables = []) {
  const created = [];
  for (const item of tables) {
    if (!item?.sql || !item?.name) continue;
    if (tableExists(mainDb, item.name)) continue;
    mainDb.exec(item.sql);
    created.push(item.name);
  }
  return { success: true, created };
}

module.exports = {
  TABLES,
  LEGACY_DDL,
  tableExists,
  countRows,
  columnsOf,
  planTranslationMigration,
  migrateTranslationData,
  verifyGates,
  retireTranslationTables,
  restoreLegacySchema,
  legacyTablesPresent,
  dropEmptyLegacyTables,
  recreateTables,
};