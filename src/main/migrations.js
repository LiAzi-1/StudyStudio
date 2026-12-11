'use strict';
/**
 * 幂等迁移执行器。
 *
 * 双保险：`schema_migrations` 记录已执行迁移，`PRAGMA user_version` 记录最大编号。
 * 每条迁移按批（默认 500 行）在一个事务里执行，中途抛错只会丢失当前批，
 * 已处理的行不再满足 WHERE 条件，重跑即可断点续跑。
 */

const BATCH_SIZE = 500;

function ensureMigrationTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT DEFAULT CURRENT_TIMESTAMP,
      meta TEXT
    )
  `);
}

function appliedIds(db) {
  try {
    return new Set(db.prepare('SELECT id FROM schema_migrations').all().map((row) => row.id));
  } catch {
    return new Set();
  }
}

function countRemaining(db, sql, params = []) {
  try {
    return db.prepare(sql).get(...params)?.c || 0;
  } catch {
    return 0;
  }
}

/**
 * 分批处理：selectSql 必须只返回「尚未处理」的行，处理完即离开结果集。
 */
function processBatches(db, { selectSql, updateSql, transform, batchSize = BATCH_SIZE, onProgress }) {
  const select = db.prepare(`${selectSql} LIMIT ?`);
  const update = db.prepare(updateSql);
  let processed = 0;
  for (;;) {
    const rows = select.all(batchSize);
    if (!rows.length) break;
    db.transaction(() => {
      rows.forEach((row) => {
        const values = transform(row);
        if (values == null) return;
        update.run(...(Array.isArray(values) ? values : [values]), row.rowid);
      });
    })();
    processed += rows.length;
    if (typeof onProgress === 'function') onProgress(processed, rows.length);
    if (rows.length < batchSize) break;
  }
  return processed;
}

const jsonArray = (value, fallback = []) => {
  if (Array.isArray(value)) return value;
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      return value.split(',').map((item) => item.trim()).filter(Boolean);
    }
  }
  return [value];
};

const MIGRATIONS = [
  {
    id: 'M001_normalize_wrong_json',
    description: 'wrong_questions.q_options / images 字符串 → 数组',
    up(db, context) {
      const defs = [
        { column: 'q_options', condition: "q_options IS NOT NULL AND TRIM(q_options) <> '' AND q_options NOT LIKE '[%'" },
        { column: 'images', condition: "images IS NOT NULL AND TRIM(images) <> '' AND images NOT LIKE '[%'" },
      ];
      defs.forEach(({ column, condition }) => {
        processBatches(db, {
          selectSql: `SELECT rowid, ${column} AS value FROM wrong_questions WHERE ${condition}`,
          updateSql: `UPDATE wrong_questions SET ${column} = ? WHERE rowid = ?`,
          transform: (row) => JSON.stringify(jsonArray(row.value)),
          onProgress: (processed) => context.progress(`${processed} 行`),
        });
      });
    },
  },
  {
    id: 'M002_normalize_practice_answers',
    description: 'practice_records.answers 非法 JSON → {} 并记录 parseWarning',
    up(db, context) {
      processBatches(db, {
        selectSql: "SELECT rowid, answers, meta FROM practice_records WHERE answers IS NOT NULL AND TRIM(answers) <> '' AND json_valid(answers) = 0",
        updateSql: 'UPDATE practice_records SET answers = ?, meta = ? WHERE rowid = ?',
        transform: (row) => {
          let meta = null;
          try {
            meta = row.meta ? JSON.parse(row.meta) : null;
          } catch {
            meta = null;
          }
          const nextMeta = { ...(meta && typeof meta === 'object' ? meta : {}), parseWarning: 'answers 不是合法 JSON，已重置为空对象' };
          return ['{}', JSON.stringify(nextMeta)];
        },
        onProgress: (processed) => context.progress(`${processed} 行`),
      });
    },
  },
  {
    id: 'M003_normalize_notes',
    description: 'notes.pinned / meta 归一',
    up(db, context) {
      processBatches(db, {
        selectSql: "SELECT rowid, pinned, meta FROM notes WHERE pinned IS NULL OR pinned NOT IN (0, 1) OR (meta IS NOT NULL AND TRIM(meta) <> '' AND json_valid(meta) = 0)",
        updateSql: 'UPDATE notes SET pinned = ?, meta = ? WHERE rowid = ?',
        transform: (row) => {
          const pinned = Number(row.pinned) ? 1 : 0;
          let meta = row.meta;
          if (meta && String(meta).trim()) {
            try { JSON.parse(meta); } catch { meta = null; }
          }
          return [pinned, meta || null];
        },
        onProgress: (processed) => context.progress(`${processed} 行`),
      });
    },
  },
  {
    id: 'M004_backfill_paper_subject',
    description: 'papers.subject_id 按科目名回填',
    up(db, context) {
      processBatches(db, {
        selectSql: `
          SELECT p.rowid AS rowid, s.id AS subject_id
          FROM papers p
          JOIN subjects s ON s.name = p.subject
          WHERE p.subject_id IS NULL OR p.subject_id = ''
        `,
        updateSql: 'UPDATE papers SET subject_id = ? WHERE rowid = ?',
        transform: (row) => [row.subject_id],
        onProgress: (processed) => context.progress(`${processed} 行`),
      });
    },
  },
  {
    id: 'M005_analysis_version',
    description: 'question_analysis_cache 增加 analysis_version，旧缓存标 stale',
    up(db, context) {
      const columns = db.pragma('table_info(question_analysis_cache)').map((column) => column.name);
      if (!columns.includes('analysis_version')) {
        db.exec('ALTER TABLE question_analysis_cache ADD COLUMN analysis_version INTEGER DEFAULT 0');
      }
      processBatches(db, {
        selectSql: 'SELECT rowid FROM question_analysis_cache WHERE analysis_version IS NULL',
        updateSql: 'UPDATE question_analysis_cache SET analysis_version = 0 WHERE rowid = ?',
        transform: () => [],
        onProgress: (processed) => context.progress(`${processed} 行`),
      });
    },
  },
  {
    id: 'M006_storage_and_sync_tables',
    description: '新增迁移批次 / 明细与同步游标表',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS migration_batches (
          id TEXT PRIMARY KEY,
          device_id TEXT,
          stage TEXT,
          backup_dir TEXT,
          retired_tables TEXT,
          started_at TEXT,
          finished_at TEXT
        );
        CREATE TABLE IF NOT EXISTS migration_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          batch_id TEXT NOT NULL,
          plugin_id TEXT,
          source TEXT,
          target TEXT,
          item_count INTEGER DEFAULT 0,
          bytes INTEGER DEFAULT 0,
          stage TEXT,
          error TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_migration_items_batch ON migration_items(batch_id);
        CREATE INDEX IF NOT EXISTS idx_migration_batches_started ON migration_batches(started_at);
        CREATE TABLE IF NOT EXISTS sync_cursors (
          object_type TEXT PRIMARY KEY,
          last_seq INTEGER DEFAULT 0,
          last_synced_at TEXT,
          baseline_at TEXT
        );
      `);
    },
  },
  {
    id: 'M007_analysis_cache_session',
    description: 'question_analysis_cache 增加 session_id，便于删对话时联动清缓存',
    up(db) {
      const columns = db.pragma('table_info(question_analysis_cache)').map((column) => column.name);
      if (!columns.includes('session_id')) {
        db.exec('ALTER TABLE question_analysis_cache ADD COLUMN session_id TEXT');
      }
      db.exec('CREATE INDEX IF NOT EXISTS idx_qac_session ON question_analysis_cache(session_id)');
    },
  },
];

function runMigrations(db, options = {}) {
  if (!db) throw new Error('runMigrations 需要已打开的数据库连接');
  const batchSize = Math.max(1, Number(options.batchSize) || BATCH_SIZE);
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
  const notify = (id, processed) => {
    if (!onProgress) return;
    try { onProgress({ id, processed }); } catch { /* 进度回调失败不影响迁移 */ }
  };

  ensureMigrationTable(db);
  const applied = appliedIds(db);
  const executed = [];
  for (let index = 0; index < MIGRATIONS.length; index += 1) {
    const migration = MIGRATIONS[index];
    const number = index + 1;
    if (applied.has(migration.id)) continue;
    notify(migration.id, 0);
    const context = { progress: (message) => notify(migration.id, message) };
    try {
      migration.up(db, context);
      db.transaction(() => {
        db.prepare('INSERT OR REPLACE INTO schema_migrations (id, meta) VALUES (?, ?)')
          .run(migration.id, JSON.stringify({ description: migration.description }));
        db.pragma(`user_version = ${number}`);
      })();
      executed.push(migration.id);
    } catch (error) {
      console.error(`[Migrations] ${migration.id} 执行失败，已保留断点，下次启动会重试:`, error?.message || error);
      break;
    }
  }

  return {
    applied: executed,
    pending: MIGRATIONS.filter((migration) => !applied.has(migration.id) && !executed.includes(migration.id)).map((migration) => migration.id),
    total: MIGRATIONS.length,
    userVersion: Number(db.pragma('user_version', { simple: true })) || 0,
  };
}

module.exports = { runMigrations, MIGRATIONS, BATCH_SIZE };