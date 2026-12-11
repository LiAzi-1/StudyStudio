'use strict';
/**
 * 插件私有数据域：每个插件的数据只能落在 `<pluginRoot>/<pluginId>/data` 内。
 *
 * 不依赖 electron；better-sqlite3 延迟加载，便于纯路径逻辑在普通 Node 下测试。
 */

const fs = require('fs');
const path = require('path');
const guard = require('./pathGuard.js');

const DATA_DIR = 'data';
const PLUGIN_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

function dataError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function assertPluginId(pluginId) {
  const id = String(pluginId ?? '').trim();
  if (!id || !PLUGIN_ID_PATTERN.test(id) || id === '.' || id === '..' || id.includes('/') || id.includes('\\')) {
    throw dataError('E_FORBIDDEN_PATH', `插件 id 不合法：${pluginId}`);
  }
  return id;
}

function createPluginDataStore({ pluginRoot, requireDatabase } = {}) {
  const handles = new Map();

  function rootPath() {
    const value = typeof pluginRoot === 'function' ? pluginRoot() : pluginRoot;
    const normalized = guard.normalizePath(value);
    if (!normalized.ok) throw dataError('E_PATH_INVALID', `插件根无效：${normalized.message}`);
    return normalized.path;
  }

  function dataDir(pluginId) {
    const id = assertPluginId(pluginId);
    return path.join(rootPath(), id, DATA_DIR);
  }

  function ensureDataDir(pluginId) {
    const target = dataDir(pluginId);
    const created = !fs.existsSync(target);
    fs.mkdirSync(target, { recursive: true });
    return { created, path: target };
  }

  function resolve(pluginId, relative) {
    const dir = dataDir(pluginId);
    const rel = String(relative ?? '').trim();
    if (!rel) throw dataError('E_FORBIDDEN_PATH', '插件数据相对路径不能为空');
    if (path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) {
      throw dataError('E_FORBIDDEN_PATH', '插件数据必须使用相对路径');
    }
    const target = path.resolve(dir, rel);
    if (!guard.isInside(dir, target) && !guard.samePath(dir, target)) {
      throw dataError('E_FORBIDDEN_PATH', '插件数据路径越界');
    }
    if (fs.existsSync(target)) {
      let real = target;
      let realDir = dir;
      try {
        real = fs.realpathSync(target);
        realDir = fs.realpathSync(dir);
      } catch { /* 符号链接解析失败按原路径判定 */ }
      if (!guard.isInside(realDir, real) && !guard.samePath(realDir, real)) {
        throw dataError('E_FORBIDDEN_PATH', '插件数据路径经符号链接后越界');
      }
    }
    return target;
  }

  function loadBetterSqlite3() {
    if (typeof requireDatabase === 'function') return requireDatabase();
    return require('better-sqlite3');
  }

  /** 打开（或复用）插件库句柄，统一 WAL + busy_timeout + 外键 */
  function openDatabase(pluginId, file = 'plugin.db') {
    const id = assertPluginId(pluginId);
    const key = `${id}/${file}`;
    if (handles.has(key)) return handles.get(key);
    ensureDataDir(id);
    const filePath = resolve(id, file);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const Database = loadBetterSqlite3();
    const db = new Database(filePath);
    db.pragma('journal_mode = WAL');
    db.pragma('busy_timeout = 5000');
    db.pragma('foreign_keys = ON');
    handles.set(key, db);
    return db;
  }

  function closeDatabase(pluginId, file = 'plugin.db') {
    const key = `${assertPluginId(pluginId)}/${file}`;
    const db = handles.get(key);
    if (!db) return false;
    try { db.close(); } catch { /* 已关闭 */ }
    handles.delete(key);
    return true;
  }

  function closeAll() {
    for (const key of [...handles.keys()]) {
      const db = handles.get(key);
      try { db?.close(); } catch { /* 忽略 */ }
      handles.delete(key);
    }
  }

  return {
    DATA_DIR,
    rootPath,
    dataDir,
    ensureDataDir,
    resolve,
    openDatabase,
    closeDatabase,
    closeAll,
  };
}

module.exports = {
  DATA_DIR,
  PLUGIN_ID_PATTERN,
  createPluginDataStore,
};