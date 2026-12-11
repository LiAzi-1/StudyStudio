'use strict';
/**
 * 英语学习插件数据目录守卫。
 *
 * 所有读写都必须经过 PluginDataStore，确保不会越出
 * `<pluginRoot>/english-learning/data`；写入前统一做可写预检。
 */

const fs = require('fs');
const path = require('path');
const guard = require('../storage/pathGuard.js');
const { makeError } = require('./errors.js');

const PLUGIN_ID = 'english-learning';
const DB_FILE = 'english-learning.db';
const MANIFEST_FILE = 'plugin.json';

let store = null;

function attach({ pluginDataStore } = {}) {
  if (pluginDataStore) store = pluginDataStore;
}

function hasStore() {
  return Boolean(store);
}

function dataDir() {
  if (!store) throw makeError('E-DIR-001', { message: '插件数据目录尚未初始化' });
  return store.dataDir(PLUGIN_ID);
}

function pluginDir() {
  return path.dirname(dataDir());
}

function resolve(relative) {
  if (!store) throw makeError('E-DIR-001', { message: '插件数据目录尚未初始化' });
  return store.resolve(PLUGIN_ID, relative);
}

function dbPath() {
  try {
    return resolve(DB_FILE);
  } catch {
    return '';
  }
}

function manifestPath() {
  return path.join(pluginDir(), MANIFEST_FILE);
}

/** 拒绝插件目录或 data 目录本身是符号链接，避免写到 pluginRoot 之外 */
function assertNotSymlink(target) {
  try {
    if (fs.lstatSync(target).isSymbolicLink()) {
      throw makeError('E-DIR-001', {
        message: '插件目录是符号链接，已拒绝写入',
        path: target,
        suggestion: '请把插件目录指向真实目录，而不是快捷链接。',
      });
    }
  } catch (error) {
    if (error.code === 'ENOENT') return;
    if (error.code === 'E-DIR-001') throw error;
  }
}

function assertWritable() {
  const dir = dataDir();
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (error) {
    throw makeError('E-DIR-001', {
      message: `无法创建插件数据目录：${error.message}`,
      path: dir,
    });
  }
  assertNotSymlink(pluginDir());
  assertNotSymlink(dir);
  const probe = guard.probeWritable(dir);
  if (!probe?.ok) {
    throw makeError('E-DIR-001', {
      message: probe?.message || '目录不可写',
      path: dir,
    });
  }
  return { ok: true, path: dir };
}

function ensureDirs(names = ['backups']) {
  assertWritable();
  const created = [];
  for (const name of names) {
    const target = resolve(name);
    if (!fs.existsSync(target)) {
      fs.mkdirSync(target, { recursive: true });
      created.push(target);
    }
  }
  return created;
}

module.exports = {
  PLUGIN_ID,
  DB_FILE,
  MANIFEST_FILE,
  attach,
  hasStore,
  dataDir,
  pluginDir,
  resolve,
  dbPath,
  manifestPath,
  assertWritable,
  ensureDirs,
};