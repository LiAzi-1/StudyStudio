'use strict';
/**
 * 个人双端同步 MVP。
 *
 * 同步根 = 个人云盘同步文件夹或局域网共享。每台设备导出白名单表的 JSON 快照到
 * `<syncRoot>/devices/<deviceId>/snapshot.json`，另一端读取并按主键合并：
 *   - 本地不存在 → 插入；
 *   - 本地存在且内容不同 → 写冲突副本到 `<syncRoot>/conflicts/`，本地保持不变（人工选择）。
 *
 * 硬排除：app_settings（含明文密钥）、日志、缓存、导入暂存。AI 会话导出前脱敏。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const guard = require('./pathGuard.js');

const SNAPSHOT_VERSION = 1;
const MAX_SNAPSHOT_BYTES = 200 * 1024 * 1024;

// source: 'plugin' 表示该表在英语学习插件的独立库（english-learning.db）里，
// 不在主库 openexam.db。迁移完成后主库里的同名表是空的，只读主库会导致同步落空。
const SYNC_TABLES = Object.freeze([
  { table: 'subjects', pk: 'id' },
  { table: 'papers', pk: 'id' },
  { table: 'questions', pk: 'id' },
  { table: 'todo_templates', pk: 'id' },
  { table: 'todo_instances', pk: 'id' },
  { table: 'practice_records', pk: 'id' },
  { table: 'wrong_questions', pk: 'id' },
  { table: 'notes', pk: 'id' },
  { table: 'essay_prompts', pk: 'id' },
  { table: 'essay_attempts', pk: 'id' },
  { table: 'vocab', pk: 'id' },
  { table: 'vocab_reviews', pk: 'vocab_id' },
  { table: 'daily_practice', pk: 'id' },
  { table: 'ai_chat_sessions', pk: 'id' },
  { table: 'ai_chat_messages', pk: 'id' },
  // —— 英语学习插件库（card_* / practice_* / paper_* / writing_* / reading_*）——
  { table: 'translation_decks', pk: 'id', source: 'plugin' },
  { table: 'translation_cards', pk: 'id', source: 'plugin' },
  { table: 'translation_reviews', pk: 'id', source: 'plugin' },
  { table: 'translation_wrong_book', pk: 'card_id', source: 'plugin' },
  { table: 'card_sessions', pk: 'id', source: 'plugin' },
  { table: 'practice_sessions', pk: 'id', source: 'plugin' },
  { table: 'practice_records', pk: 'id', source: 'plugin' },
  { table: 'rating_overrides', pk: 'id', source: 'plugin' },
  { table: 'note_orphans', pk: 'id', source: 'plugin' },
  { table: 'template_applies', pk: 'id', source: 'plugin' },
  { table: 'paper_documents', pk: 'id', source: 'plugin' },
  { table: 'paper_paragraphs', pk: 'id', source: 'plugin' },
  { table: 'paper_marks', pk: 'id', source: 'plugin' },
  { table: 'paper_sentences', pk: 'id', source: 'plugin' },
  { table: 'paper_examples', pk: 'id', source: 'plugin' },
  { table: 'paper_practice_sessions', pk: 'id', source: 'plugin' },
  { table: 'paper_practice_records', pk: 'id', source: 'plugin' },
  { table: 'paper_answer_documents', pk: 'id', source: 'plugin' },
  { table: 'paper_answer_paragraphs', pk: 'id', source: 'plugin' },
  { table: 'paper_answers', pk: 'id', source: 'plugin' },
  { table: 'quiz_sessions', pk: 'id', source: 'plugin' },
  { table: 'writing_marks', pk: 'id', source: 'plugin' },
  { table: 'writing_templates', pk: 'id', source: 'plugin' },
  { table: 'reading_materials', pk: 'id', source: 'plugin' },
  { table: 'reading_annotations', pk: 'id', source: 'plugin' },
]);

// 明确禁止同步的表（白名单机制的兜底断言）
const HARD_EXCLUDED = Object.freeze(['app_settings', 'import_staging', 'question_analysis_cache']);

const SECRET_PATTERN = /\bsk-[A-Za-z0-9_-]{8,}\b/g;
const SECRET_KEYS = /^(api_?key|apikey|token|secret|password|authorization)$/i;
const SECRET_URL = /([?&](?:api_?key|key|token|access_token)=)[^&\s]+/gi;

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function sanitizeText(value) {
  return String(value)
    .replace(SECRET_PATTERN, 'sk-***')
    .replace(SECRET_URL, '$1***');
}

function sanitizeValue(value, depth = 0) {
  if (depth > 6) return value;
  if (typeof value === 'string') return sanitizeText(value);
  if (Array.isArray(value)) return value.map((item) => sanitizeValue(item, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    Object.entries(value).forEach(([key, item]) => {
      if (SECRET_KEYS.test(key)) return;
      out[key] = sanitizeValue(item, depth + 1);
    });
    return out;
  }
  return value;
}

function tableExists(db, table) {
  try {
    return Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
  } catch {
    return false;
  }
}

/**
 * 英语插件库句柄。插件未启用/未初始化时返回 null，相关表按「不存在」跳过，
 * 不能让英语插件缺席拖垮主库同步。
 */
function resolvePluginDb() {
  try {
    const translationReview = require('../translationReview.js');
    if (typeof translationReview.ensureSchema === 'function') translationReview.ensureSchema();
    return translationReview.getPracticeDb ? translationReview.getPracticeDb() : null;
  } catch (error) {
    console.warn('[Sync] 英语插件库不可用，跳过插件表同步:', error?.message || error);
    return null;
  }
}

function dbFor(def, mainDb, pluginDb) {
  return def.source === 'plugin' ? pluginDb : mainDb;
}

function columnsOf(db, table) {
  try {
    return db.pragma(`table_info(${table})`).map((column) => column.name);
  } catch {
    return [];
  }
}

function createSyncService({ database, storage } = {}) {
  const STATE_KEY = 'sync_state';

  function readState() {
    try {
      const row = database?.getAppPreference?.(STATE_KEY);
      const parsed = row?.value ? JSON.parse(row.value) : null;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  function writeState(patch = {}) {
    try {
      const next = { ...readState(), ...patch };
      database?.setAppPreference?.(STATE_KEY, JSON.stringify(next));
      return next;
    } catch {
      return readState();
    }
  }

  function syncRoot() {
    return storage?.getSyncRoot?.() || null;
  }

  function deviceId() {
    return storage?.ensureDeviceId?.() || '';
  }

  function sessionSyncEnabled() {
    return readState().sessionSyncEnabled !== false;
  }

  function setSessionSync({ enabled } = {}) {
    writeState({ sessionSyncEnabled: Boolean(enabled) });
    return { success: true, sessionSyncEnabled: Boolean(enabled) };
  }

  function status() {
    const root = syncRoot();
    const state = readState();
    return {
      enabled: Boolean(root),
      syncRoot: root,
      rootState: root ? storage.validateRoot({ kind: 'sync', path: root }).state : 'not_initialized',
      deviceId: deviceId(),
      lastSyncAt: state.lastSyncAt || '',
      lastError: state.lastError || '',
      sessionSyncEnabled: sessionSyncEnabled(),
      pendingConflicts: root ? countConflicts(root) : 0,
      offline: false,
      queuedChanges: 0,
    };
  }

  function countConflicts(root) {
    const dir = path.join(root, 'conflicts');
    let count = 0;
    const walk = (current) => {
      let entries = [];
      try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile() && entry.name.endsWith('.json')) count += 1;
      }
    };
    walk(dir);
    return count;
  }

  function exportSnapshot({ root = syncRoot() } = {}) {
    const db = database?.getDatabase?.();
    if (!db) return { success: false, error: '数据库尚未初始化' };
    if (!root) return { success: false, error: '尚未配置同步目录' };
    const tables = {};
    const counts = {};
    const pluginDb = resolvePluginDb();
    for (const def of SYNC_TABLES) {
      if (HARD_EXCLUDED.includes(def.table)) continue;
      if (def.table.startsWith('ai_chat_') && !sessionSyncEnabled()) continue;
      const sourceDb = dbFor(def, db, pluginDb);
      if (!sourceDb) continue;
      if (!tableExists(sourceDb, def.table)) continue;
      const columns = columnsOf(sourceDb, def.table);
      if (!columns.length) continue;
      let rows = sourceDb.prepare(`SELECT ${columns.join(', ')} FROM ${def.table}`).all();
      if (def.table === 'ai_chat_messages' || def.table === 'ai_chat_sessions') {
        rows = rows.map((row) => sanitizeValue(row));
      }
      tables[def.table] = rows;
      counts[def.table] = rows.length;
    }
    const payload = {
      schemaVersion: SNAPSHOT_VERSION,
      deviceId: deviceId(),
      exportedAt: new Date().toISOString(),
      tables,
    };
    const json = JSON.stringify(payload);
    if (Buffer.byteLength(json, 'utf8') > MAX_SNAPSHOT_BYTES) {
      return { success: false, code: 'E_SNAPSHOT_TOO_LARGE', error: '快照超过 200MB，请先精简数据或按类别同步' };
    }
    if (/\bapiKey\b|\bsk-[A-Za-z0-9_-]{8,}\b/.test(json)) {
      return { success: false, code: 'E_SECRET_LEAK', error: '快照自检发现疑似密钥，已中止导出' };
    }
    const dir = path.join(root, 'devices', deviceId());
    const file = path.join(dir, 'snapshot.json');
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(`${file}.tmp`, json, 'utf8');
      fs.renameSync(`${file}.tmp`, file);
      fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
        schemaVersion: SNAPSHOT_VERSION,
        deviceId: deviceId(),
        exportedAt: payload.exportedAt,
        size: Buffer.byteLength(json, 'utf8'),
        sha256: sha256(json),
        counts,
      }, null, 2), 'utf8');
    } catch (error) {
      return { success: false, error: `写入同步快照失败：${error.message}` };
    }
    writeState({ lastSyncAt: payload.exportedAt, lastError: '' });
    return { success: true, deviceId: deviceId(), exportedAt: payload.exportedAt, counts, size: Buffer.byteLength(json, 'utf8') };
  }

  function readSnapshots(root) {
    const devicesDir = path.join(root, 'devices');
    let entries = [];
    try { entries = fs.readdirSync(devicesDir, { withFileTypes: true }); } catch { return { snapshots: [], failures: [] }; }
    const snapshots = [];
    const failures = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === deviceId()) continue;
      const dir = path.join(devicesDir, entry.name);
      const file = path.join(dir, 'snapshot.json');
      const manifestFile = path.join(dir, 'manifest.json');
      try {
        const json = fs.readFileSync(file, 'utf8');
        let manifest = null;
        try { manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')); } catch { manifest = null; }
        if (manifest && manifest.sha256 && sha256(json) !== manifest.sha256) {
          failures.push({ deviceId: entry.name, error: '摘要不匹配，已跳过（可能正在写入）' });
          continue;
        }
        const payload = JSON.parse(json);
        if (!payload?.tables) {
          failures.push({ deviceId: entry.name, error: '快照结构无效' });
          continue;
        }
        snapshots.push({ deviceId: entry.name, payload });
      } catch (error) {
        failures.push({ deviceId: entry.name, error: error.message });
      }
    }
    return { snapshots, failures };
  }

  function importSnapshots({ root = syncRoot() } = {}) {
    const db = database?.getDatabase?.();
    if (!db) return { success: false, error: '数据库尚未初始化' };
    if (!root) return { success: false, error: '尚未配置同步目录' };
    const { snapshots, failures } = readSnapshots(root);
    const imported = {};
    const conflicts = [];
    const pluginDb = resolvePluginDb();
    for (const snapshot of snapshots) {
      for (const def of SYNC_TABLES) {
        const rows = snapshot.payload.tables?.[def.table];
        if (!Array.isArray(rows) || !rows.length) continue;
        const targetDb = dbFor(def, db, pluginDb);
        if (!targetDb) continue;
        if (!tableExists(targetDb, def.table)) continue;
        const columns = columnsOf(targetDb, def.table);
        if (!columns.length) continue;
        const usable = columns.filter((column) => !(def.table.startsWith('ai_chat_') && false) && rows.some((row) => column in row));
        if (!usable.length) continue;
        const pkColumn = usable.includes(def.pk) ? def.pk : usable[0];
        const select = targetDb.prepare(`SELECT ${usable.join(', ')} FROM ${def.table} WHERE ${pkColumn} = ?`);
        const insert = targetDb.prepare(`INSERT OR IGNORE INTO ${def.table} (${usable.join(', ')}) VALUES (${usable.map(() => '?').join(', ')})`);
        for (const row of rows) {
          const key = row?.[pkColumn];
          if (key === null || key === undefined) continue;
          const local = select.get(key);
          if (!local) {
            try {
              insert.run(...usable.map((column) => row[column] ?? null));
              imported[def.table] = (imported[def.table] || 0) + 1;
            } catch (error) {
              failures.push({ deviceId: snapshot.deviceId, table: def.table, error: error.message });
            }
            continue;
          }
          const differs = usable.some((column) => String(local[column] ?? '') !== String(row[column] ?? ''));
          if (!differs) continue;
          const conflictDir = path.join(root, 'conflicts', def.table);
          try {
            fs.mkdirSync(conflictDir, { recursive: true });
            const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
            fs.writeFileSync(
              path.join(conflictDir, `${key}.${snapshot.deviceId}.${timestamp}.json`),
              JSON.stringify({ table: def.table, pk: key, deviceId: snapshot.deviceId, row, local }, null, 2),
              'utf8',
            );
            conflicts.push({ table: def.table, pk: String(key), deviceId: snapshot.deviceId });
          } catch (error) {
            failures.push({ deviceId: snapshot.deviceId, table: def.table, error: error.message });
          }
        }
      }
    }
    writeState({ lastSyncAt: new Date().toISOString(), lastError: failures[0]?.error || '' });
    return { success: true, imported, conflicts, failures, snapshotCount: snapshots.length };
  }

  function pluginIdsForSync() {
    try {
      const { getOnlinePlugins } = require('../plugins/catalog.js');
      return getOnlinePlugins().map((item) => item.id);
    } catch {
      return [];
    }
  }

  function copyPluginTree(source, target, conflictRoot, id, relative = '') {
    const conflicts = [];
    let files = 0;
    let bytes = 0;
    for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      if (/-wal$|-shm$/i.test(entry.name)) continue;
      const rel = relative ? path.join(relative, entry.name) : entry.name;
      const from = path.join(source, entry.name);
      const to = path.join(target, entry.name);
      if (entry.isDirectory()) {
        fs.mkdirSync(to, { recursive: true });
        const sub = copyPluginTree(from, to, conflictRoot, id, rel);
        conflicts.push(...sub.conflicts);
        files += sub.files;
        bytes += sub.bytes;
        continue;
      }
      const size = fs.statSync(from).size;
      if (fs.existsSync(to)) {
        if (!fs.readFileSync(from).equals(fs.readFileSync(to))) {
          const conflict = path.join(conflictRoot, id, rel);
          fs.mkdirSync(path.dirname(conflict), { recursive: true });
          fs.copyFileSync(from, conflict);
          conflicts.push(rel);
        }
        continue;
      }
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
      files += 1;
      bytes += size;
    }
    return { files, bytes, conflicts };
  }

  function syncPlugins({ root, direction = 'both' } = {}) {
    const localRoot = (() => {
      try { return storage?.getPluginRoot?.() || ''; } catch { return ''; }
    })();
    const remoteRoot = path.join(root, 'plugins');
    const conflictRoot = path.join(root, 'conflicts', 'plugins');
    const ids = pluginIdsForSync();
    const exported = [];
    const imported = [];
    const failures = [];
    if (!localRoot) {
      return { exported, imported, failures: [{ id: '*', error: '插件目录不可用' }] };
    }
    if (direction !== 'pull') {
      for (const id of ids) {
        const source = path.join(localRoot, id);
        if (!fs.existsSync(path.join(source, 'plugin.json'))) continue;
        try {
          const target = path.join(remoteRoot, id);
          fs.mkdirSync(target, { recursive: true });
          const stats = copyPluginTree(source, target, conflictRoot, id);
          exported.push({ id, files: stats.files, bytes: stats.bytes, skipped: stats.conflicts });
        } catch (error) {
          failures.push({ id, error: error.message });
        }
      }
    }
    if (direction !== 'push' && fs.existsSync(remoteRoot)) {
      for (const entry of fs.readdirSync(remoteRoot, { withFileTypes: true })) {
        if (!entry.isDirectory() || !ids.includes(entry.name)) continue;
        const target = path.join(localRoot, entry.name);
        if (fs.existsSync(target)) continue;
        try {
          fs.cpSync(path.join(remoteRoot, entry.name), target, { recursive: true });
          imported.push({ id: entry.name, files: 0, conflicts: [], skipped: [] });
        } catch (error) {
          failures.push({ id: entry.name, error: error.message });
        }
      }
    }
    return { exported, imported, failures };
  }

  function run({ direction = 'both', includePlugins = true } = {}) {
    const root = syncRoot();
    if (!root) return { success: false, error: '尚未配置同步目录' };
    const statusRoot = storage.validateRoot({ kind: 'sync', path: root });
    if (statusRoot.state !== 'ready') {
      writeState({ lastError: statusRoot.message || '同步目录不可用' });
      return { success: false, error: `同步目录不可用：${statusRoot.message || '未知原因'}` };
    }
    const exported = direction === 'pull' ? null : exportSnapshot({ root });
    if (exported && !exported.success) {
      writeState({ lastError: exported.error || '导出失败' });
      return { success: false, error: exported.error, exported };
    }
    const imported = direction === 'push' ? null : importSnapshots({ root });
    if (imported && !imported.success) {
      return { success: false, error: imported.error, exported, imported };
    }
    const plugins = includePlugins ? syncPlugins({ root, direction }) : { exported: [], imported: [], failures: [] };
    return { success: true, exported, imported, plugins, status: status() };
  }

  // 冲突目录（不含 plugins 子树，插件冲突仍走文件级目录浏览）
  function conflictsRoot(root) {
    return path.join(root, 'conflicts');
  }

  // 列出可合并的行级冲突（devices 快照导入时写入的 conflicts/<table>/<pk>.<device>.<ts>.json）
  function listConflicts({ root = syncRoot() } = {}) {
    if (!root) return { success: false, error: '尚未配置同步目录', items: [] };
    const base = conflictsRoot(root);
    const items = [];
    const walk = (dir, rel = '') => {
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        const nextRel = rel ? path.join(rel, entry.name) : entry.name;
        if (entry.isDirectory()) {
          if (entry.name === 'plugins') continue;
          walk(full, nextRel);
          continue;
        }
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
        try {
          const data = JSON.parse(fs.readFileSync(full, 'utf8'));
          if (!data || !data.table) continue;
          let at = '';
          try { at = fs.statSync(full).mtime.toISOString(); } catch { at = ''; }
          items.push({
            file: nextRel.replace(/\\/g, '/'),
            table: data.table,
            pk: String(data.pk ?? ''),
            deviceId: data.deviceId || '',
            local: data.local || null,
            remote: data.row || null,
            at,
          });
        } catch { /* 跳过损坏的冲突文件 */ }
      }
    };
    walk(base);
    items.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    return { success: true, count: items.length, items };
  }

  // 解决单个冲突：local=保留本地（删掉冲突副本）；remote=用对端行覆盖本地并删副本
  function resolveConflict({ file, action } = {}) {
    const root = syncRoot();
    if (!root) return { success: false, error: '尚未配置同步目录' };
    if (!file) return { success: false, error: '缺少冲突文件名' };
    if (action !== 'local' && action !== 'remote') return { success: false, error: '未知处理方式' };
    const base = conflictsRoot(root);
    const full = path.resolve(base, file);
    if (!full.startsWith(path.resolve(base) + path.sep)) {
      return { success: false, error: '非法的冲突文件路径' };
    }
    let data;
    try {
      data = JSON.parse(fs.readFileSync(full, 'utf8'));
    } catch (error) {
      return { success: false, error: `读取冲突文件失败：${error.message}` };
    }
    if (action === 'remote') {
      const def = SYNC_TABLES.find((item) => item.table === data.table);
      if (!def) return { success: false, error: `未知数据表：${data.table}` };
      const targetDb = dbFor(def, database?.getDatabase?.(), resolvePluginDb());
      if (!targetDb) return { success: false, error: '目标数据库不可用' };
      if (!tableExists(targetDb, def.table)) return { success: false, error: `表不存在：${def.table}` };
      const columns = columnsOf(targetDb, def.table);
      const row = data.row || {};
      const usable = columns.filter((column) => Object.prototype.hasOwnProperty.call(row, column));
      if (!usable.includes(def.pk)) {
        return { success: false, error: '对端数据缺少主键，无法覆盖' };
      }
      const setColumns = usable.filter((column) => column !== def.pk);
      try {
        if (setColumns.length) {
          const sql = `INSERT INTO ${def.table} (${usable.join(', ')}) VALUES (${usable.map(() => '?').join(', ')}) `
            + `ON CONFLICT(${def.pk}) DO UPDATE SET ${setColumns.map((c) => `${c} = excluded.${c}`).join(', ')}`;
          targetDb.prepare(sql).run(...usable.map((column) => row[column] ?? null));
        } else {
          targetDb.prepare(`INSERT OR IGNORE INTO ${def.table} (${usable.join(', ')}) VALUES (${usable.map(() => '?').join(', ')})`)
            .run(...usable.map((column) => row[column] ?? null));
        }
      } catch (error) {
        return { success: false, error: `写回对端数据失败：${error.message}` };
      }
    }
    try {
      fs.unlinkSync(full);
    } catch (error) {
      return { success: false, error: `删除冲突副本失败：${error.message}` };
    }
    return { success: true, action, table: data.table, pk: String(data.pk ?? '') };
  }

  return {
    SYNC_TABLES,
    HARD_EXCLUDED,
    status,
    setSessionSync,
    exportSnapshot,
    importSnapshots,
    syncPlugins,
    listConflicts,
    resolveConflict,
    run,
  };
}

module.exports = {
  SNAPSHOT_VERSION,
  MAX_SNAPSHOT_BYTES,
  SYNC_TABLES,
  HARD_EXCLUDED,
  sha256,
  sanitizeText,
  sanitizeValue,
  createSyncService,
};