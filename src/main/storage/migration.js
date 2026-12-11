'use strict';
/**
 * 插件目录迁移：把旧用户插件目录中的插件迁到唯一插件根（默认 D 盘）。
 *
 * 流程：预检 → 备份 data → 复制到 staging → 校验 → 同卷 rename → 清理旧位置。
 * 跨卷时 rename 可能失败，因此始终先复制到插件根内的 staging，再在插件根内 rename。
 * 学习数据目录不在迁移范围内。
 */

const fs = require('fs');
const path = require('path');
const guard = require('./pathGuard.js');

const STATE_DIR = '.studystudio';
const MANIFEST_FILE = 'plugin.json';
const JOURNAL_FILE = 'migration-journal.json';
const SAFETY_RATIO = 0.1;
const SAFETY_MIN_BYTES = 200 * 1024 * 1024;

function walkStats(dir) {
  const stats = { files: 0, bytes: 0 };
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return stats;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const child = walkStats(full);
      stats.files += child.files;
      stats.bytes += child.bytes;
    } else if (entry.isFile()) {
      stats.files += 1;
      try { stats.bytes += fs.statSync(full).size; } catch { /* 忽略 */ }
    }
  }
  return stats;
}

function copyFilter(source) {
  const base = path.basename(source);
  if (base.endsWith('.tmp')) return false;
  if (/-(wal|shm)$/i.test(base)) return false;
  return true;
}

function createMigrationService({ storage, database = null } = {}) {
  const studyRoot = () => storage.getStudyRoot();
  const pluginRoot = () => storage.getPluginRoot();
  const legacyRoot = () => storage.getLegacyPluginRoot
    ? storage.getLegacyPluginRoot()
    : path.join(studyRoot(), 'plugins');

  function backupRoot() {
    return path.join(studyRoot(), 'backups', 'plugin-migration');
  }

  function journalPath() {
    return path.join(pluginRoot(), STATE_DIR, JOURNAL_FILE);
  }

  function writeJournal(payload) {
    const file = journalPath();
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(`${file}.tmp`, file);
    } catch (error) {
      console.warn('[Migration] 写入 journal 失败:', error?.message || error);
    }
  }

  function plan() {
    const target = pluginRoot();
    const source = legacyRoot();
    const blockedReasons = [];
    const items = [];
    if (guard.samePath(target, source)) {
      blockedReasons.push('插件根与旧插件目录相同，无需迁移');
    }
    if (!fs.existsSync(source)) {
      blockedReasons.push('旧插件目录不存在，没有需要迁移的插件');
    }
    let entries = [];
    try {
      entries = fs.readdirSync(source, { withFileTypes: true });
    } catch {
      entries = [];
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const sourceDir = path.join(source, entry.name);
      if (!fs.existsSync(path.join(sourceDir, MANIFEST_FILE))) continue;
      const targetDir = path.join(target, entry.name);
      const stats = walkStats(sourceDir);
      items.push({
        pluginId: entry.name,
        source: 'legacyUserRoot',
        sourceDir,
        targetDir,
        files: stats.files,
        bytes: stats.bytes,
        hasPrivateData: fs.existsSync(path.join(sourceDir, 'data')) && walkStats(path.join(sourceDir, 'data')).files > 0,
        conflict: fs.existsSync(targetDir),
      });
    }
    const totalBytes = items.reduce((sum, item) => sum + item.bytes, 0);
    const required = totalBytes + Math.max(SAFETY_MIN_BYTES, Math.ceil(totalBytes * SAFETY_RATIO));
    const free = fs.existsSync(target) ? guard.probeFreeBytes(target) : null;
    if (!fs.existsSync(target)) blockedReasons.push('插件根尚未初始化，请先在「存储与同步」初始化插件目录');
    if (free && free.freeBytes < required) {
      blockedReasons.push(`可用空间不足：需要约 ${Math.ceil(required / 1024 / 1024)} MB，当前可用 ${Math.floor(free.freeBytes / 1024 / 1024)} MB`);
    }
    if (items.some((item) => item.conflict)) {
      blockedReasons.push('目标位置已存在同名插件；迁移时会先移入回收站再替换，请确认后再执行');
    }
    return {
      sourceRoot: source,
      targetRoot: target,
      items,
      totalBytes,
      requiredBytes: required,
      freeBytes: free?.freeBytes ?? null,
      canRun: blockedReasons.length === 0 && items.length > 0,
      blockedReasons,
    };
  }

  function run({ confirm = false, batchId } = {}) {
    if (confirm !== true) {
      return { success: false, code: 'E_CONFIRM_REQUIRED', message: '迁移插件需要显式确认', plan: plan() };
    }
    const currentPlan = plan();
    if (!currentPlan.items.length) {
      return { success: false, error: '没有需要迁移的插件', plan: currentPlan };
    }
    const target = currentPlan.targetRoot;
    const status = storage.validateRoot({ kind: 'plugin', path: target });
    if (status.state !== 'ready') {
      return { success: false, error: `插件目录不可用：${status.message}`, plan: currentPlan };
    }
    const id = batchId || `${storage.ensureDeviceId()}-${Date.now()}`;
    const stagingRoot = path.join(target, STATE_DIR, 'staging', id);
    const backup = path.join(backupRoot(), id);
    const results = [];
    writeJournal({ batchId: id, stage: 'precheck', updatedAt: new Date().toISOString(), completedIds: [] });
    try {
      fs.mkdirSync(stagingRoot, { recursive: true });
      fs.mkdirSync(backup, { recursive: true });
    } catch (error) {
      return { success: false, error: `准备迁移目录失败：${error.message}`, plan: currentPlan };
    }

    const completed = [];
    writeJournal({ batchId: id, stage: 'backup', updatedAt: new Date().toISOString(), completedIds: [] });
    for (const item of currentPlan.items) {
      const itemDir = path.join(stagingRoot, item.pluginId);
      const itemBackup = path.join(backup, item.pluginId);
      try {
        // 1) 备份私有数据（学习数据根内，D 盘故障不影响回滚源）
        const sourceData = path.join(item.sourceDir, 'data');
        if (fs.existsSync(sourceData)) {
          fs.cpSync(sourceData, path.join(itemBackup, 'data'), { recursive: true, filter: copyFilter });
        }
        // 2) 复制整个插件到 staging
        fs.cpSync(item.sourceDir, itemDir, { recursive: true, filter: copyFilter });
        if (!fs.existsSync(path.join(itemDir, MANIFEST_FILE))) throw new Error('复制后缺少 plugin.json');
        // 3) 校验文件数与字节数
        const copied = walkStats(itemDir);
        if (copied.files !== item.files || copied.bytes !== item.bytes) {
          throw new Error(`校验失败：源 ${item.files} 个文件 / ${item.bytes} 字节，目标 ${copied.files} / ${copied.bytes}`);
        }
        // 4) 插件根内同卷 rename
        const dest = path.join(target, item.pluginId);
        if (fs.existsSync(dest)) {
          const trash = path.join(target, STATE_DIR, 'trash', `${Date.now()}-${item.pluginId}-migrated`);
          fs.mkdirSync(path.dirname(trash), { recursive: true });
          fs.renameSync(dest, trash);
        }
        fs.renameSync(itemDir, dest);
        // 5) 旧位置移入备份（不直接删除）
        const original = path.join(itemBackup, 'original');
        fs.mkdirSync(itemBackup, { recursive: true });
        try {
          fs.renameSync(item.sourceDir, original);
        } catch {
          fs.cpSync(item.sourceDir, original, { recursive: true, filter: copyFilter });
          fs.rmSync(item.sourceDir, { recursive: true, force: true });
        }
        completed.push(item.pluginId);
        results.push({ pluginId: item.pluginId, success: true, targetDir: dest, backupDir: itemBackup, files: copied.files, bytes: copied.bytes });
        writeJournal({ batchId: id, stage: 'switching', updatedAt: new Date().toISOString(), completedIds: [...completed] });
      } catch (error) {
        results.push({ pluginId: item.pluginId, success: false, error: error?.message || String(error), backupDir: itemBackup });
        try { fs.rmSync(itemDir, { recursive: true, force: true }); } catch { /* 忽略 */ }
      }
    }

    writeJournal({ batchId: id, stage: 'cleanup', updatedAt: new Date().toISOString(), completedIds: completed });
    try { fs.rmSync(stagingRoot, { recursive: true, force: true }); } catch { /* 忽略 */ }
    const success = results.every((item) => item.success);
    writeJournal({ batchId: id, stage: success ? 'done' : 'failed', updatedAt: new Date().toISOString(), completedIds: completed });

    if (database?.getDatabase) {
      try {
        const { createRecords } = require('./records.js');
        const records = createRecords(database.getDatabase());
        records.createBatch({ id, deviceId: storage.ensureDeviceId(), stage: success ? 'done' : 'failed', backupDir: backup });
        results.forEach((item) => records.createItem({
          batchId: id,
          pluginId: item.pluginId,
          source: 'legacyUserRoot',
          target: target,
          itemCount: item.files || 0,
          bytes: item.bytes || 0,
          stage: item.success ? 'done' : 'failed',
          error: item.error || '',
        }));
        records.finishBatch({ id, stage: success ? 'done' : 'failed', retiredTables: { backup, items: results.length } });
      } catch (error) {
        console.warn('[Migration] 记录批次失败:', error?.message || error);
      }
    }

    return { success, batchId: id, backupDir: backup, items: results, plan: plan() };
  }

  function lastMigration() {
    try {
      return JSON.parse(fs.readFileSync(journalPath(), 'utf8'));
    } catch {
      return null;
    }
  }

  function rollback({ batchId, confirm = false } = {}) {
    if (confirm !== true) return { success: false, code: 'E_CONFIRM_REQUIRED', message: '回滚需要显式确认' };
    const journal = lastMigration();
    const id = String(batchId || journal?.batchId || '').trim();
    if (!id) return { success: false, error: '没有可回滚的迁移批次' };
    const backup = path.join(backupRoot(), id);
    if (!fs.existsSync(backup)) return { success: false, error: '迁移备份不存在或已被清理' };
    const restored = [];
    const failed = [];
    for (const entry of fs.readdirSync(backup, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pluginId = entry.name;
      const original = path.join(backup, pluginId, 'original');
      const targetDir = path.join(pluginRoot(), pluginId);
      try {
        if (!fs.existsSync(original)) throw new Error('备份中的原目录缺失');
        if (fs.existsSync(targetDir)) {
          const trash = path.join(pluginRoot(), STATE_DIR, 'trash', `${Date.now()}-${pluginId}-rollback`);
          fs.mkdirSync(path.dirname(trash), { recursive: true });
          fs.renameSync(targetDir, trash);
        }
        const restoreTarget = path.join(legacyRoot(), pluginId);
        fs.mkdirSync(legacyRoot(), { recursive: true });
        fs.renameSync(original, restoreTarget);
        restored.push(pluginId);
      } catch (error) {
        failed.push({ pluginId, error: error?.message || String(error) });
      }
    }
    writeJournal({ batchId: id, stage: 'rolled_back', updatedAt: new Date().toISOString(), restored, failed });
    return { success: failed.length === 0, batchId: id, restored, failed };
  }

  return { plan, run, lastMigration, rollback, backupRoot };
}

module.exports = {
  STATE_DIR,
  MANIFEST_FILE,
  JOURNAL_FILE,
  walkStats,
  createMigrationService,
};