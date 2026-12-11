'use strict';
/**
 * 迁移批次与明细读写（migration_batches / migration_items）。
 * 只做参数化 SQL，不涉及文件系统。
 */

const STAGES = Object.freeze(['precheck', 'backup', 'copy', 'verify', 'switching', 'cleanup', 'done', 'rolled_back', 'failed']);

function assertStage(stage) {
  const value = String(stage || '').trim();
  if (!STAGES.includes(value)) throw new Error(`未知迁移阶段：${stage}`);
  return value;
}

function createRecords(db) {
  if (!db) throw new Error('Records 需要数据库连接');

  const insertBatch = db.prepare(`
    INSERT INTO migration_batches (id, device_id, stage, backup_dir, retired_tables, started_at, finished_at)
    VALUES (@id, @deviceId, @stage, @backupDir, @retiredTables, @startedAt, NULL)
    ON CONFLICT(id) DO UPDATE SET
      device_id = excluded.device_id,
      stage = excluded.stage,
      backup_dir = excluded.backup_dir
  `);
  const insertItem = db.prepare(`
    INSERT INTO migration_items (batch_id, plugin_id, source, target, item_count, bytes, stage, error)
    VALUES (@batchId, @pluginId, @source, @target, @itemCount, @bytes, @stage, @error)
  `);
  const updateItemStage = db.prepare(`
    UPDATE migration_items SET stage = @stage, error = @error WHERE batch_id = @batchId AND plugin_id = @pluginId
  `);
  const finish = db.prepare('UPDATE migration_batches SET stage = @stage, finished_at = @finishedAt, retired_tables = @retiredTables WHERE id = @id');
  const last = db.prepare('SELECT * FROM migration_batches ORDER BY started_at DESC LIMIT 1');
  const items = db.prepare('SELECT * FROM migration_items WHERE batch_id = ? ORDER BY id ASC');

  return {
    STAGES,
    createBatch({ id, deviceId = '', stage = 'precheck', backupDir = '', retiredTables = null, startedAt = new Date().toISOString() } = {}) {
      if (!id) throw new Error('缺少批次 id');
      insertBatch.run({
        id: String(id),
        deviceId: String(deviceId || ''),
        stage: assertStage(stage),
        backupDir: String(backupDir || ''),
        retiredTables: retiredTables ? JSON.stringify(retiredTables) : null,
        startedAt,
      });
      return { id, stage, startedAt };
    },
    createItem({ batchId, pluginId, source = '', target = '', itemCount = 0, bytes = 0, stage = 'copy', error = '' } = {}) {
      insertItem.run({
        batchId: String(batchId || ''),
        pluginId: String(pluginId || ''),
        source: String(source || ''),
        target: String(target || ''),
        itemCount: Number(itemCount) || 0,
        bytes: Number(bytes) || 0,
        stage: assertStage(stage),
        error: error ? String(error) : null,
      });
    },
    updateStage({ batchId, pluginId, stage, error = '' } = {}) {
      updateItemStage.run({
        batchId: String(batchId || ''),
        pluginId: String(pluginId || ''),
        stage: assertStage(stage),
        error: error ? String(error) : null,
      });
    },
    finishBatch({ id, stage = 'done', retiredTables = null } = {}) {
      finish.run({
        id: String(id || ''),
        stage: assertStage(stage),
        finishedAt: new Date().toISOString(),
        retiredTables: retiredTables ? JSON.stringify(retiredTables) : null,
      });
    },
    lastBatch() {
      const row = last.get();
      if (!row) return null;
      return { ...row, retiredTables: safeJson(row.retired_tables) };
    },
    listItems(batchId) {
      return items.all(String(batchId || ''));
    },
  };
}

function safeJson(value) {
  if (!value) return null;
  try { return JSON.parse(value); } catch { return null; }
}

module.exports = { STAGES, createRecords };