'use strict';
/**
 * 存储根配置：学习数据根（启动阶段决定）+ 插件根（统一父目录下的 plugins）+ 同步根。
 *
 * 设计约束：
 *   - 学习数据根由主进程启动阶段决定（默认 D:\StudyStudio\data），本模块只读不迁移；
 *   - 插件根默认 `D:\StudyStudio\plugins`，只在用户显式确认后创建；
 *   - 先校验后落盘：任何写入配置的入口都先走 validateRoot；
 *   - 不依赖 electron：app / database 通过参数注入，便于单测。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const guard = require('./pathGuard.js');
const storageLayout = require('./layout.js');

const CONFIG_KEY = 'storage_config';
const DEVICE_KEY = 'device_id';
const CONFIG_VERSION = 1;
const PLUGIN_ROOT_NAME = storageLayout.PLUGINS_DIR_NAME;
const STATE_DIR = '.studystudio';
const ROOT_TOKEN_FILE = 'root-token.json';
const SCAN_CACHE_FILE = 'scan-cache.json';
const JOURNAL_FILE = 'migration-journal.json';
const DELETED_FILE = 'deleted-plugins.json';
const DOWNLOADS_DIR = 'downloads';
const UPDATE_CACHE_DIR = 'update-cache';

const ROOT_STATES = Object.freeze({
  READY: 'ready',
  NOT_INITIALIZED: 'not_initialized',
  UNAVAILABLE: 'unavailable',
  NEEDS_CONFIRM: 'needs_confirm',
  INVALID: 'invalid',
});

const README_TEMPLATE = `# StudyStudio 插件目录

本目录集中存放 StudyStudio 的插件（学科分析插件、学习练习插件等），与学习数据目录分开。

## 目录约定

- 一个插件一个子目录，目录名必须等于插件清单 \`plugin.json\` 里的 \`id\`；
- \`plugin.json\` 位于插件子目录根部，声明 \`schemaVersion\`（1 或 2）、\`kind\`（analysis / practice）、能力白名单；
- 插件私有数据只能写在插件子目录的 \`data/\` 内，不要写到插件根或学习数据目录；
- \`.studystudio/\` 是应用维护的状态目录（扫描缓存、迁移 journal、删除墓碑、备份与回收站），请勿手工修改。

## 删除与恢复

删除插件会先把整个插件目录移入 \`.studystudio/trash/\`，保留 30 天或最近 5 次删除，期间可在设置页恢复。

## 同步

本目录下的插件代码与数据可参与「同步根」的白名单同步；\`.studystudio/\`、\`trash/\`、\`backups/\` 不参与同步。
`;

function defaultPluginRoot({ app = null, platform = process.platform, env = process.env } = {}) {
  return storageLayout.defaultPluginRoot({ platform, env });
}

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function writeJsonAtomic(file, value) {
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(temp, file);
}

function hasPluginDirs(root) {
  try {
    return fs.readdirSync(root, { withFileTypes: true })
      .some((entry) => entry.isDirectory() && fs.existsSync(path.join(root, entry.name, 'plugin.json')));
  } catch {
    return false;
  }
}

function createStorageConfig({
  app = null,
  database = null,
  platform = process.platform,
  env = process.env,
} = {}) {
  function readPref(key) {
    try {
      const row = database?.getAppPreference?.(key);
      return row?.value ?? '';
    } catch {
      return '';
    }
  }

  function writePref(key, value) {
    try {
      database?.setAppPreference?.(key, String(value ?? ''));
      return true;
    } catch (error) {
      console.warn('[Storage] 写入偏好失败:', error?.message || error);
      return false;
    }
  }

  function readJsonPref(key) {
    const raw = readPref(key);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  function studyRoot() {
    try {
      if (app?.getPath) {
        const value = app.getPath('userData');
        if (value) return path.resolve(value);
      }
    } catch { /* 纯逻辑测试没有 app */ }
    return path.join(os.homedir(), 'StudyStudio');
  }

  function installDir() {
    try {
      return app?.getAppPath?.() || '';
    } catch {
      return '';
    }
  }

  function homeDir() {
    try {
      return app?.getPath?.('home') || os.homedir();
    } catch {
      return os.homedir();
    }
  }

  function loadRoots() {
    const stored = readJsonPref(CONFIG_KEY) || {};
    let pluginRoot = defaultPluginRoot({ app, platform, env });
    let pluginRootSource = 'default';
    const storedPluginRoot = guard.normalizePath(stored.pluginRoot);
    if (storedPluginRoot.ok) {
      pluginRoot = storedPluginRoot.path;
      pluginRootSource = 'config';
      const legacyRoot = storageLayout.legacyPluginRoot({ platform, home: homeDir() });
      const nextRoot = guard.normalizePath(defaultPluginRoot({ app, platform, env }));
      if (guard.samePath(storedPluginRoot.path, legacyRoot) && nextRoot.ok && fs.existsSync(nextRoot.path)) {
        pluginRoot = nextRoot.path;
      }
    }
    let syncRoot = null;
    const storedSyncRoot = guard.normalizePath(stored.syncRoot);
    if (storedSyncRoot.ok) syncRoot = storedSyncRoot.path;
    return {
      configVersion: CONFIG_VERSION,
      storedVersion: Number(stored.configVersion) || 0,
      studyRoot: studyRoot(),
      pluginRoot,
      pluginRootSource,
      syncRoot,
      lastValidatedAt: typeof stored.lastValidatedAt === 'string' ? stored.lastValidatedAt : '',
      syncRootRiskAckAt: typeof stored.syncRootRiskAckAt === 'string' ? stored.syncRootRiskAckAt : '',
      pluginRepoAllowlist: Array.isArray(stored.pluginRepoAllowlist)
        ? stored.pluginRepoAllowlist.map((item) => String(item || '').trim()).filter(Boolean)
        : [],
    };
  }

  function patchRoots(patch = {}) {
    const current = loadRoots();
    const stored = readJsonPref(CONFIG_KEY) || {};
    return writePref(CONFIG_KEY, JSON.stringify({
      ...stored,
      configVersion: CONFIG_VERSION,
      pluginRoot: patch.pluginRoot ?? current.pluginRoot,
      syncRoot: patch.syncRoot !== undefined ? patch.syncRoot : current.syncRoot,
      lastValidatedAt: patch.lastValidatedAt ?? current.lastValidatedAt,
      syncRootRiskAckAt: patch.syncRootRiskAckAt !== undefined ? patch.syncRootRiskAckAt : current.syncRootRiskAckAt,
      ...(patch.pluginRepoAllowlist !== undefined
        ? { pluginRepoAllowlist: Array.isArray(patch.pluginRepoAllowlist) ? patch.pluginRepoAllowlist : [] }
        : {}),
    }));
  }

  function ensureDeviceId() {
    const existing = String(readPref(DEVICE_KEY) || '').trim();
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(existing)) return existing;
    const id = typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : crypto.randomBytes(16).toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
    writePref(DEVICE_KEY, id);
    return id;
  }

  function volumeMarker(root) {
    return {
      driveRoot: path.parse(root).root,
      platform,
    };
  }

  function readRootToken(root) {
    return readJsonFile(path.join(root, STATE_DIR, ROOT_TOKEN_FILE));
  }

  function validateRoot({ kind = 'plugin', path: inputPath } = {}) {
    const normalized = guard.normalizePath(inputPath);
    const base = {
      kind,
      path: normalized.ok ? normalized.path : '',
      exists: false,
      writable: false,
      state: ROOT_STATES.INVALID,
      freeBytes: null,
      totalBytes: null,
      lastValidatedAt: new Date().toISOString(),
      message: '',
      suggestion: '',
      code: '',
    };
    if (!normalized.ok) {
      return { ...base, message: normalized.message, code: normalized.code };
    }
    const target = normalized.path;
    const forbidden = guard.forbidReason({
      kind,
      path: target,
      userDataRoot: studyRoot(),
      installDir: installDir(),
    });
    if (!forbidden.ok) {
      return { ...base, message: forbidden.message, suggestion: forbidden.suggestion || '', code: forbidden.code };
    }

    const volumeRoot = path.parse(target).root;
    if (platform === 'win32' && volumeRoot && !fs.existsSync(volumeRoot)) {
      return {
        ...base,
        state: ROOT_STATES.UNAVAILABLE,
        message: `插件目录所在磁盘不可用（${volumeRoot}）`,
        suggestion: '请检查磁盘是否已连接，或重新指定一个可用的目录',
        code: 'E_VOLUME_UNAVAILABLE',
      };
    }

    const exists = fs.existsSync(target);
    const probeTarget = exists ? target : guard.nearestExistingParent(target);
    const writeProbe = probeTarget
      ? guard.probeWritable(probeTarget)
      : { ok: false, code: guard.CODES.NOT_WRITABLE, message: '找不到可写的上级目录' };
    const free = probeTarget ? guard.probeFreeBytes(probeTarget) : null;
    const result = {
      ...base,
      exists,
      writable: Boolean(writeProbe.ok),
      freeBytes: free?.freeBytes ?? null,
      totalBytes: free?.totalBytes ?? null,
    };

    if (!exists) {
      result.state = kind === 'plugin' ? ROOT_STATES.NOT_INITIALIZED : ROOT_STATES.UNAVAILABLE;
      result.message = kind === 'plugin' ? '插件目录尚未初始化' : '同步目录不存在';
      result.suggestion = kind === 'plugin'
        ? '点击「初始化插件目录」创建目录结构，或重新指定一个已存在的目录'
        : '请选择一个已存在、可写的同步目录（云盘同步文件夹或局域网共享）';
      result.code = kind === 'plugin' ? 'E_NOT_INITIALIZED' : guard.CODES.NOT_WRITABLE;
      return result;
    }

    if (!result.writable) {
      result.state = ROOT_STATES.UNAVAILABLE;
      result.message = writeProbe.message || '目录不可写';
      result.suggestion = '请检查磁盘是否已连接、目录是否有写权限，或重新指定目录';
      result.code = writeProbe.code || guard.CODES.NOT_WRITABLE;
      return result;
    }

    if (kind === 'plugin') {
      const token = readRootToken(target);
      const deviceId = ensureDeviceId();
      if (!token) {
        result.state = ROOT_STATES.NEEDS_CONFIRM;
        result.message = '该目录尚未由 StudyStudio 初始化';
        result.suggestion = '点击「初始化插件目录」写入目录标记；已有插件会被保留';
        result.code = 'E_NEEDS_CONFIRM';
        return result;
      }
      if (token.deviceId && token.deviceId !== deviceId) {
        result.state = ROOT_STATES.NEEDS_CONFIRM;
        result.message = '该插件目录由另一台设备初始化';
        result.suggestion = '确认要继续使用后，点击「初始化」接管该目录（不会删除已有插件）';
        result.code = 'E_NEEDS_CONFIRM';
        return result;
      }
    }

    result.state = ROOT_STATES.READY;
    result.message = '目录可用';
    return result;
  }

  function savePluginRoot({ path: inputPath, confirmMigrate = false } = {}) {
    const status = validateRoot({ kind: 'plugin', path: inputPath });
    if (status.state === ROOT_STATES.INVALID || status.state === ROOT_STATES.UNAVAILABLE) {
      return { success: false, code: status.code || 'E_ROOT_INVALID', message: status.message, status };
    }
    if (guard.isOverlapping(studyRoot(), status.path)) {
      return {
        success: false,
        code: 'E_ROOT_OVERLAP',
        message: '插件目录不能与学习数据目录重叠，请选择独立目录',
        status,
      };
    }
    const current = loadRoots().pluginRoot;
    const migrationRequired = !guard.samePath(current, status.path)
      && hasPluginDirs(current)
      && !hasPluginDirs(status.path);
    if (migrationRequired && confirmMigrate !== true) {
      return {
        success: false,
        code: 'E_CONFIRM_REQUIRED',
        migrationRequired: true,
        message: `当前插件目录有插件（${current}），新目录为空。请先完成迁移或确认迁移后再切换。`,
        status,
      };
    }
    if (!patchRoots({ pluginRoot: status.path, lastValidatedAt: status.lastValidatedAt })) {
      return { success: false, code: 'E_CONFIG_WRITE_FAILED', message: '配置保存失败，请重试', status };
    }
    return { success: true, migrationRequired, config: getConfig() };
  }

  function saveSyncRoot({ path: inputPath, acknowledgeRisks = false, clear = false } = {}) {
    if (clear === true) {
      if (!patchRoots({ syncRoot: null, syncRootRiskAckAt: '' })) {
        return { success: false, code: 'E_CONFIG_WRITE_FAILED', message: '配置保存失败' };
      }
      return { success: true, config: getConfig() };
    }
    const normalized = guard.normalizePath(inputPath);
    // UNC 风险确认先于存在性检查：共享暂时不可访问时也应先让用户明确风险
    if (normalized.ok && guard.isUnc(normalized.path) && acknowledgeRisks !== true) {
      return {
        success: false,
        code: 'E_UNC_RISK_UNACKED',
        message: '网络共享（UNC）存在并发写入与断线风险，请确认后再启用',
        requiresAck: true,
        status: {
          kind: 'sync',
          path: normalized.path,
          exists: false,
          writable: false,
          state: ROOT_STATES.NEEDS_CONFIRM,
          message: '网络共享需要先确认风险',
          suggestion: '确认后将启用，并建议只在一台设备上执行合并',
        },
      };
    }
    const status = validateRoot({ kind: 'sync', path: inputPath });
    if (status.state === ROOT_STATES.INVALID || status.state === ROOT_STATES.UNAVAILABLE) {
      return { success: false, code: status.code || 'E_ROOT_INVALID', message: status.message, status };
    }
    const pluginRoot = loadRoots().pluginRoot;
    if (guard.isOverlapping(pluginRoot, status.path)) {
      return {
        success: false,
        code: 'E_FORBIDDEN_PATH',
        message: '同步目录不能与插件目录重叠',
        status,
      };
    }
    const unc = guard.isUnc(status.path);
    if (unc && acknowledgeRisks !== true) {
      return {
        success: false,
        code: 'E_UNC_RISK_UNACKED',
        message: '网络共享（UNC）存在并发写入与断线风险，请确认后再启用',
        status,
        requiresAck: true,
      };
    }
    if (!patchRoots({
      syncRoot: status.path,
      syncRootRiskAckAt: unc ? new Date().toISOString() : '',
    })) {
      return { success: false, code: 'E_CONFIG_WRITE_FAILED', message: '配置保存失败，请重试', status };
    }
    return { success: true, config: getConfig() };
  }

  function initPluginRoot({ path: inputPath, confirm = false } = {}) {
    if (confirm !== true) {
      return {
        success: false,
        code: 'E_CONFIRM_REQUIRED',
        message: '初始化插件目录会在目标位置创建目录结构，需要显式确认',
        created: [],
      };
    }
    const status = validateRoot({ kind: 'plugin', path: inputPath });
    if (status.state === ROOT_STATES.INVALID || status.state === ROOT_STATES.UNAVAILABLE) {
      return { success: false, code: status.code || 'E_ROOT_UNAVAILABLE', message: status.message, created: [] };
    }
    const root = status.path;
    const created = [];
    try {
      const dirs = [
        root,
        path.join(root, STATE_DIR),
        path.join(root, STATE_DIR, 'backups'),
        path.join(root, STATE_DIR, 'trash'),
        path.join(root, STATE_DIR, 'staging'),
        path.join(root, STATE_DIR, DOWNLOADS_DIR),
        path.join(root, STATE_DIR, UPDATE_CACHE_DIR),
      ];
      for (const dir of dirs) {
        if (!fs.existsSync(dir)) {
          fs.mkdirSync(dir, { recursive: true });
          created.push(dir);
        }
      }
      const readme = path.join(root, 'README.md');
      if (!fs.existsSync(readme)) {
        fs.writeFileSync(readme, README_TEMPLATE, 'utf8');
        created.push(readme);
      }
      const tokenFile = path.join(root, STATE_DIR, ROOT_TOKEN_FILE);
      const existingToken = readJsonFile(tokenFile);
      if (!existingToken) {
        writeJsonAtomic(tokenFile, {
          kind: 'plugin-root',
          deviceId: ensureDeviceId(),
          volumeMarker: volumeMarker(root),
          createdAt: new Date().toISOString(),
        });
        created.push(tokenFile);
      } else if (existingToken.deviceId && existingToken.deviceId !== ensureDeviceId()) {
        writeJsonAtomic(tokenFile, {
          ...existingToken,
          deviceId: ensureDeviceId(),
          adoptedAt: new Date().toISOString(),
        });
        created.push(tokenFile);
      }
      const placeholders = [
        [path.join(root, STATE_DIR, SCAN_CACHE_FILE), {}],
        [path.join(root, STATE_DIR, DELETED_FILE), {}],
      ];
      for (const [file, value] of placeholders) {
        if (!fs.existsSync(file)) {
          writeJsonAtomic(file, value);
          created.push(file);
        }
      }
    } catch (error) {
      return {
        success: false,
        code: 'E_INIT_FAILED',
        message: `初始化失败：${error.message}`,
        created,
      };
    }
    const finalStatus = validateRoot({ kind: 'plugin', path: root });
    const config = loadRoots();
    if (config.pluginRootSource === 'default' && guard.samePath(config.pluginRoot, root)) {
      patchRoots({ pluginRoot: root, lastValidatedAt: finalStatus.lastValidatedAt });
    }
    return { success: true, created, status: finalStatus, config: getConfig() };
  }

  function resetToDefault() {
    const pluginRoot = defaultPluginRoot({ app, platform, env });
    if (!patchRoots({ pluginRoot, syncRoot: null, syncRootRiskAckAt: '' })) {
      return { success: false, code: 'E_CONFIG_WRITE_FAILED', message: '配置保存失败' };
    }
    return { success: true, config: getConfig() };
  }

  function getConfig() {
    const roots = loadRoots();
    const pluginRootStatus = validateRoot({ kind: 'plugin', path: roots.pluginRoot });
    const syncRootStatus = roots.syncRoot ? validateRoot({ kind: 'sync', path: roots.syncRoot }) : null;
    let studyRootExists = false;
    try {
      studyRootExists = fs.existsSync(roots.studyRoot);
    } catch { /* 读取失败按不存在处理 */ }
    return {
      ...roots,
      deviceId: ensureDeviceId(),
      stateDir: STATE_DIR,
      pluginRootLayout: {
        manifest: 'plugin.json',
        dataDir: 'data',
        stateDir: STATE_DIR,
        trashDir: `${STATE_DIR}/trash`,
        backupsDir: `${STATE_DIR}/backups`,
        stagingDir: `${STATE_DIR}/staging`,
        downloadsDir: `${STATE_DIR}/${DOWNLOADS_DIR}`,
        updateCacheDir: `${STATE_DIR}/${UPDATE_CACHE_DIR}`,
        readme: 'README.md',
      },
      studyRootStatus: {
        path: roots.studyRoot,
        kind: 'study',
        exists: studyRootExists,
        state: studyRootExists ? ROOT_STATES.READY : ROOT_STATES.NOT_INITIALIZED,
        message: '学习资料、数据库与会话数据都保存在这里，不参与插件迁移',
        writable: studyRootExists,
      },
      pluginRootStatus,
      syncRootStatus,
    };
  }

  return {
    CONFIG_KEY,
    DEVICE_KEY,
    CONFIG_VERSION,
    STATE_DIR,
    loadRoots,
    getConfig,
    getStudyRoot: studyRoot,
    getPluginRoot: () => loadRoots().pluginRoot,
    getSyncRoot: () => loadRoots().syncRoot,
    ensureDeviceId,
    validateRoot,
    savePluginRoot,
    saveSyncRoot,
    initPluginRoot,
    resetToDefault,
    readRootToken,
  };
}

module.exports = {
  CONFIG_KEY,
  DEVICE_KEY,
  CONFIG_VERSION,
  PLUGIN_ROOT_NAME,
  STATE_DIR,
  ROOT_TOKEN_FILE,
  SCAN_CACHE_FILE,
  JOURNAL_FILE,
  DELETED_FILE,
  DOWNLOADS_DIR,
  UPDATE_CACHE_DIR,
  ROOT_STATES,
  defaultPluginRoot,
  createStorageConfig,
  hasPluginDirs,
};