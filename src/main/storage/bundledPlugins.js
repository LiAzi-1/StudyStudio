'use strict';
/**
 * 随包内置插件的播种与升级协调。
 *
 * - 随包目录（plugins/）只读，是模板与升级来源；
 * - 首次播种需要用户确认，复制到 staging 后同卷 rename，避免半成品；
 * - 升级只覆盖 plugin.json，绝不触碰 data/。
 */

const fs = require('fs');
const path = require('path');
const { validateManifest } = require('../plugins/manifest.js');
const { isRetiredBundledId } = require('../plugins/catalog.js');

const STATE_DIR = '.studystudio';
const MANIFEST_FILE = 'plugin.json';

function compareVersion(left, right) {
  const parse = (value) => String(value || '0')
    .split(/[.+-]/)
    .map((item) => Number.parseInt(item, 10))
    .map((item) => (Number.isFinite(item) ? item : 0));
  const a = parse(left);
  const b = parse(right);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const x = a[index] || 0;
    const y = b[index] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

function listBundled(bundledRoot) {
  const root = String(bundledRoot || '').trim();
  if (!root) return [];
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const list = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    if (isRetiredBundledId(entry.name)) continue;
    const dir = path.join(root, entry.name);
    const manifestPath = path.join(dir, MANIFEST_FILE);
    try {
      const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''));
      const checked = validateManifest(raw, { source: 'builtin', dirName: entry.name });
      if (!checked.ok) continue;
      if (isRetiredBundledId(checked.plugin.id)) continue;
      list.push({
        id: checked.plugin.id,
        name: checked.plugin.name,
        version: checked.plugin.version || '0.0.0',
        schemaVersion: checked.plugin.schemaVersion,
        kind: checked.plugin.kind,
        dir,
        manifestPath,
        manifest: checked.plugin,
      });
    } catch {
      /* 随包目录里的坏清单直接跳过 */
    }
  }
  return list;
}

function compareManifest(bundled, installed) {
  if (!bundled) return 'missing';
  if (!installed) return 'not_installed';
  if (Number(bundled.schemaVersion) > 2) return 'unsupported_schema';
  const versions = compareVersion(bundled.version, installed.version);
  if (versions === 0) return 'same';
  return versions > 0 ? 'update_available' : 'installed_newer';
}

function copyFilter(source) {
  const base = path.basename(source);
  if (base.endsWith('.tmp')) return false;
  if (/\.(db|sqlite)-wal$|\.(db|sqlite)-shm$/i.test(base)) return false;
  return true;
}

function seedBundledPlugins({ bundledRoot, pluginRoot, deleted = {}, confirm = false, onSeed = null } = {}) {
  if (confirm !== true) {
    return { success: false, code: 'E_CONFIRM_REQUIRED', message: '安装内置插件需要显式确认', seeded: [], skipped: [] };
  }
  const root = String(pluginRoot || '').trim();
  if (!root) return { success: false, code: 'E_PATH_INVALID', message: '插件目录无效', seeded: [], skipped: [] };
  const bundled = listBundled(bundledRoot);
  const seeded = [];
  const skipped = [];
  for (const item of bundled) {
    if (isRetiredBundledId(item.id)) {
      skipped.push({ id: item.id, reason: 'retired' });
      continue;
    }
    if (deleted[item.id]) {
      skipped.push({ id: item.id, reason: 'deleted' });
      continue;
    }
    const target = path.join(root, item.id);
    if (fs.existsSync(target)) {
      skipped.push({ id: item.id, reason: 'exists' });
      continue;
    }
    const stagingRoot = path.join(root, STATE_DIR, 'staging');
    const staging = path.join(stagingRoot, `${Date.now()}-${item.id}`);
    try {
      fs.mkdirSync(stagingRoot, { recursive: true });
      fs.cpSync(item.dir, staging, { recursive: true, filter: copyFilter });
      if (!fs.existsSync(path.join(staging, MANIFEST_FILE))) {
        throw new Error('复制后缺少 plugin.json');
      }
      fs.mkdirSync(path.join(staging, 'data'), { recursive: true });
      fs.renameSync(staging, target);
      seeded.push({ id: item.id, name: item.name, version: item.version, schemaVersion: item.schemaVersion, kind: item.kind });
      if (typeof onSeed === 'function') onSeed(item);
    } catch (error) {
      try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* 忽略 */ }
      return {
        success: false,
        code: 'E_SEED_FAILED',
        message: `安装内置插件「${item.name || item.id}」失败：${error.message}`,
        seeded,
        skipped,
      };
    }
  }
  return { success: true, seeded, skipped };
}

/** 升级只覆盖清单：旧清单先备份，data/ 完全不动 */
function applyBundledUpdate({ bundledDir, targetDir, backupDir = '' } = {}) {
  if (isRetiredBundledId(path.basename(String(bundledDir || '')))) {
    return { success: false, code: 'E_PLUGIN_RETIRED', error: '该内置插件已退役，请从 GitHub 重新安装' };
  }
  const sourceManifest = path.join(String(bundledDir || ''), MANIFEST_FILE);
  const targetManifest = path.join(String(targetDir || ''), MANIFEST_FILE);
  if (!fs.existsSync(sourceManifest)) return { success: false, error: '随包清单缺失' };
  if (!fs.existsSync(targetManifest)) return { success: false, error: '已安装清单缺失，请重新安装内置插件' };
  try {
    if (backupDir) {
      fs.mkdirSync(backupDir, { recursive: true });
      fs.copyFileSync(targetManifest, path.join(backupDir, `${Date.now()}-${MANIFEST_FILE}`));
    }
    const raw = fs.readFileSync(sourceManifest, 'utf8');
    const temp = `${targetManifest}.tmp`;
    fs.writeFileSync(temp, raw, 'utf8');
    fs.renameSync(temp, targetManifest);
    return { success: true };
  } catch (error) {
    return { success: false, error: `升级内置插件失败：${error.message}` };
  }
}

module.exports = {
  STATE_DIR,
  MANIFEST_FILE,
  compareVersion,
  compareManifest,
  listBundled,
  seedBundledPlugins,
  applyBundledUpdate,
};