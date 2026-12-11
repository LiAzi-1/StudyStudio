'use strict';
/**
 * 统一存储布局：父目录（Windows 默认 D:\StudyStudio）下 data 与 plugins 两个同级子目录。
 * 学习资料从旧的 userData 目录复制到 data，校验通过后删除旧目录；关键项失败即回退。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT_DIR_NAME = 'StudyStudio';
const DATA_DIR_NAME = 'data';
const PLUGINS_DIR_NAME = 'plugins';
const LEGACY_PLUGIN_DIR_NAME = 'StudyStudioPlugins';
const LAYOUT_MARKER = '.layout-migrated.json';

const STUDY_ENTRIES = Object.freeze([
  'openexam.db',
  'openexam.db-wal',
  'openexam.db-shm',
  'subjects',
  'question-assets',
  'obsidian-vault',
  'backups',
  'note-assets',
  'wrong-assets',
  'ai-assets',
  'share-import',
  'mineru',
  '笔记快照',
]);

const PREFERENCE_ENTRIES = Object.freeze([
  'Local Storage',
  'Session Storage',
  'Local State',
  'Preferences',
]);

const CRITICAL_ENTRIES = Object.freeze([
  'openexam.db',
  'subjects',
  'question-assets',
  'obsidian-vault',
  'backups',
  'note-assets',
  'wrong-assets',
  'ai-assets',
  'share-import',
  'mineru',
  '笔记快照',
]);

function normalizeDir(input) {
  const text = String(input || '').trim();
  return text ? path.resolve(text) : '';
}

function samePath(a, b) {
  if (!a || !b) return false;
  const left = path.resolve(a);
  const right = path.resolve(b);
  return process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

function defaultBaseDir({ platform = process.platform, env = process.env } = {}) {
  const override = normalizeDir(env?.OPENEXAM_STUDY_ROOT);
  if (override) return override;
  if (platform === 'win32') return path.join(path.parse('D:\\').root, ROOT_DIR_NAME);
  return path.join(os.homedir(), ROOT_DIR_NAME);
}

function defaultDataDir(options = {}) {
  return path.join(defaultBaseDir(options), DATA_DIR_NAME);
}

function defaultPluginRoot({ platform = process.platform, env = process.env } = {}) {
  const override = normalizeDir(env?.OPENEXAM_PLUGIN_ROOT);
  if (override) return override;
  return path.join(defaultBaseDir({ platform, env }), PLUGINS_DIR_NAME);
}

function legacyPluginRoot({ platform = process.platform, home = os.homedir() } = {}) {
  if (platform === 'win32') return path.join(path.parse('D:\\').root, LEGACY_PLUGIN_DIR_NAME);
  return path.join(home, LEGACY_PLUGIN_DIR_NAME);
}

function isSelectedEntry(name) {
  const value = String(name || '');
  if (STUDY_ENTRIES.includes(value) || PREFERENCE_ENTRIES.includes(value)) return true;
  return value.startsWith('openexam.db') || value.startsWith('openexam.before-textbook-');
}

function isCriticalEntry(name) {
  const value = String(name || '');
  if (CRITICAL_ENTRIES.includes(value)) return true;
  return value.startsWith('openexam.db') || value.startsWith('openexam.before-textbook-');
}

function safeHome(app) {
  try {
    return app?.getPath?.('home') || os.homedir();
  } catch {
    return os.homedir();
  }
}

function safeUserDataPath(app, home) {
  try {
    const value = app?.getPath?.('userData');
    if (value) return path.resolve(value);
  } catch { /* 纯逻辑测试没有 app */ }
  return path.join(home, 'StudyStudio');
}

function readLayoutMarker(dir) {
  try {
    const raw = fs.readFileSync(path.join(dir, LAYOUT_MARKER), 'utf8');
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function writeLayoutMarker(dir, value) {
  const file = path.join(dir, LAYOUT_MARKER);
  const temp = `${file}.tmp`;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(temp, file);
}

function copyEntry(source, target, onWarn = () => {}) {
  const stat = fs.lstatSync(source);
  if (stat.isSymbolicLink()) {
    onWarn(`跳过符号链接 ${source}`);
    return;
  }
  if (stat.isDirectory()) {
    fs.mkdirSync(target, { recursive: true });
    for (const name of fs.readdirSync(source)) {
      copyEntry(path.join(source, name), path.join(target, name), onWarn);
    }
    return;
  }
  if (!stat.isFile()) {
    onWarn(`跳过非普通文件 ${source}`);
    return;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
}

function verifyEntry(source, target) {
  const stat = fs.lstatSync(source);
  if (stat.isDirectory()) {
    let targetStat = null;
    try { targetStat = fs.statSync(target); } catch { return false; }
    if (!targetStat.isDirectory()) return false;
    return fs.readdirSync(source).every((name) => (
      verifyEntry(path.join(source, name), path.join(target, name))
    ));
  }
  if (!stat.isFile()) return true;
  try {
    const targetStat = fs.statSync(target);
    return targetStat.isFile() && targetStat.size === stat.size;
  } catch {
    return false;
  }
}

function migrateStudyEntries({ source, target, onWarn = () => {} }) {
  fs.mkdirSync(target, { recursive: true });
  const names = fs.readdirSync(source);
  const selected = names.filter(isSelectedEntry);

  for (const name of selected) {
    try {
      copyEntry(path.join(source, name), path.join(target, name), onWarn);
    } catch (error) {
      if (isCriticalEntry(name)) {
        return {
          ok: false,
          code: 'E_COPY_FAILED',
          entry: name,
          message: error?.message || String(error),
        };
      }
      onWarn(`复制 ${name} 失败，已跳过：${error?.message || error}`);
    }
  }

  for (const name of selected) {
    if (!isCriticalEntry(name)) continue;
    let ok = false;
    try {
      ok = verifyEntry(path.join(source, name), path.join(target, name));
    } catch {
      ok = false;
    }
    if (!ok) {
      return {
        ok: false,
        code: 'E_VERIFY_FAILED',
        entry: name,
        message: '复制后校验不一致',
      };
    }
  }

  return { ok: true, entries: selected };
}

function removeDirectoryBestEffort(dir) {
  if (!fs.existsSync(dir)) return { removed: true, remaining: [] };
  const remaining = [];
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return { removed: false, remaining: [dir] };
  }
  for (const entry of entries) {
    const target = path.join(dir, entry.name);
    try {
      fs.rmSync(target, { recursive: true, force: true });
    } catch {
      remaining.push(entry.name);
    }
  }
  try {
    fs.rmdirSync(dir);
    return { removed: true, remaining: [] };
  } catch {
    return { removed: false, remaining };
  }
}

function prepareStorageLayout({
  app,
  platform = process.platform,
  env = process.env,
  logger = console,
  legacyPluginDir: legacyPluginDirOverride = '',
} = {}) {
  const home = safeHome(app);
  const legacyStudyDir = safeUserDataPath(app, home);
  const baseDir = defaultBaseDir({ platform, env });
  const dataDir = path.join(baseDir, DATA_DIR_NAME);
  const pluginDir = defaultPluginRoot({ platform, env });
  const oldPluginDir = normalizeDir(legacyPluginDirOverride)
    || legacyPluginRoot({ platform, home });
  const warnings = [];

  const result = {
    baseDir,
    dataDir,
    pluginDir,
    legacyStudyDir,
    legacyPluginDir: oldPluginDir,
    userDataDir: legacyStudyDir,
    available: false,
    migrated: false,
    pluginMigrated: false,
    warnings,
    reason: '',
  };

  if (!legacyStudyDir) {
    result.reason = 'E_USER_DATA_UNAVAILABLE';
    return result;
  }

  if (platform === 'win32') {
    const volume = path.parse(baseDir).root;
    let volumeReady = false;
    try {
      volumeReady = Boolean(volume) && fs.existsSync(volume);
    } catch {
      volumeReady = false;
    }
    if (!volumeReady) {
      result.reason = 'E_VOLUME_UNAVAILABLE';
      warnings.push(`目标盘不可用（${volume || baseDir}），继续使用原学习数据目录`);
      return result;
    }
  }

  try {
    fs.mkdirSync(baseDir, { recursive: true });
  } catch (error) {
    result.reason = 'E_BASE_NOT_WRITABLE';
    warnings.push(`无法创建统一目录 ${baseDir}：${error?.message || error}`);
    return result;
  }
  result.available = true;

  if (!samePath(pluginDir, oldPluginDir) && fs.existsSync(oldPluginDir)) {
    if (fs.existsSync(pluginDir)) {
      warnings.push(`旧插件目录 ${oldPluginDir} 仍在，新目录 ${pluginDir} 已存在，未自动合并`);
    } else {
      try {
        fs.mkdirSync(path.dirname(pluginDir), { recursive: true });
        fs.renameSync(oldPluginDir, pluginDir);
        result.pluginMigrated = true;
      } catch (error) {
        warnings.push(`插件目录搬迁失败，继续使用 ${oldPluginDir}：${error?.message || error}`);
      }
    }
  }

  if (samePath(legacyStudyDir, dataDir)) {
    result.userDataDir = dataDir;
    result.migrated = true;
    return result;
  }

  if (readLayoutMarker(dataDir)) {
    result.userDataDir = dataDir;
    result.migrated = true;
    return result;
  }

  if (!fs.existsSync(legacyStudyDir)) {
    try {
      writeLayoutMarker(dataDir, {
        source: legacyStudyDir,
        migratedAt: new Date().toISOString(),
        empty: true,
      });
      result.userDataDir = dataDir;
      result.migrated = true;
    } catch (error) {
      result.reason = 'E_MARKER_WRITE_FAILED';
      warnings.push(`无法初始化学习数据目录 ${dataDir}：${error?.message || error}`);
    }
    return result;
  }

  const report = migrateStudyEntries({
    source: legacyStudyDir,
    target: dataDir,
    onWarn: (message) => warnings.push(message),
  });
  if (!report.ok) {
    result.reason = report.code;
    warnings.push(
      `学习数据迁移失败（${report.entry || report.code}），继续使用原目录：${report.message || ''}`.trim(),
    );
    return result;
  }

  try {
    writeLayoutMarker(dataDir, {
      source: legacyStudyDir,
      migratedAt: new Date().toISOString(),
      entries: report.entries,
    });
  } catch (error) {
    result.reason = 'E_MARKER_WRITE_FAILED';
    warnings.push(`迁移已完成但写入标记失败，继续使用原目录：${error?.message || error}`);
    return result;
  }

  result.userDataDir = dataDir;
  result.migrated = true;

  const removal = removeDirectoryBestEffort(legacyStudyDir);
  if (!removal.removed) {
    warnings.push(
      `旧学习数据目录未能完全删除，仍残留：${removal.remaining.join('、') || legacyStudyDir}`,
    );
  }

  logger?.info?.(`[Storage] 学习资料已迁移到 ${dataDir}`);
  return result;
}

module.exports = {
  ROOT_DIR_NAME,
  DATA_DIR_NAME,
  PLUGINS_DIR_NAME,
  LEGACY_PLUGIN_DIR_NAME,
  LAYOUT_MARKER,
  STUDY_ENTRIES,
  PREFERENCE_ENTRIES,
  CRITICAL_ENTRIES,
  samePath,
  defaultBaseDir,
  defaultDataDir,
  defaultPluginRoot,
  legacyPluginRoot,
  readLayoutMarker,
  writeLayoutMarker,
  prepareStorageLayout,
  removeDirectoryBestEffort,
};