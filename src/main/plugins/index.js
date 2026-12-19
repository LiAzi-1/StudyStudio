'use strict';
/**
 * 学科分析插件：扫描 / 校验 / 启停 / 导入 / 编排。
 *
 * 边界（与产品需求一致）：
 *   - 模型只负责「题目 → 结构化中间结果」（extract）和「结果 → 讲解」（explain）；
 *   - 所有数值由各 engine 的纯函数计算，插件与模型都不能改数；
 *   - 第三方插件只能是声明式清单（无代码执行），引擎只来自应用白名单；
 *   - 插件运行只读本次输入，不读题库 / 笔记 / 其它科目数据。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const powerTransforms = require('../../shared/plugins/powerTransforms.js');
const powerSolutionEngine = require('./engines/powerSolution.js');
const { scorePlugins } = require('./recommend.js');
const circuitModel = require('../../shared/circuit/model.cjs');
const layoutModel = require('../../shared/circuit/layout.cjs');
const pathGuard = require('../storage/pathGuard.js');
const { createPluginDataStore } = require('../storage/pluginData.js');
const { defaultPluginRoot, STATE_DIR: STORAGE_STATE_DIR, SCAN_CACHE_FILE } = require('../storage/config.js');
const { listBundled, compareManifest, seedBundledPlugins, applyBundledUpdate } = require('../storage/bundledPlugins.js');
const {
  validateManifest,
  describeInputs,
  describeOutputs,
  describeCapabilities,
  ENGINE_IDS,
  ANALYSIS_VERSION,
  MAX_MANIFEST_BYTES,
} = require('./manifest.js');
const {
  LEGACY_PLUGIN_ID,
  isDeferredPluginId,
  isRetiredBundledId,
  getOnlinePlugins,
} = require('./catalog.js');
const { createBuiltinMigration } = require('./builtinMigration.js');
const { resolvePluginId } = require('./routing.js');
const { checkUpdates } = require('./distribution/metadata.js');
const { installPlugin } = require('./distribution/installer.js');

const ENGINES = {
  circuit: require('./engines/circuit.js'),
  'one-line': require('./engines/oneLine.js'),
  phasor: require('./engines/phasor.js'),
  powerSystem: require('./engines/powerSystem.js'),
  control: require('./engines/control.js'),
  math: require('./engines/math.js'),
};

const STATE_KEY = 'analysis_plugins';
const REGISTRY_KEY = 'plugin_registry';
const MAX_IMPORT_BYTES = MAX_MANIFEST_BYTES;
const SUPPORTED_DATA_SCHEMA_VERSION = 4;
const MAX_EXTRACT_IMAGES = 8;
const MANIFEST_FILE = 'plugin.json';
const MAX_SCAN_BUDGET_MS = 300;

/** 题目自带图与聊天补图可能重复，按 base64 内容去重，避免多模态请求里出现同一张图 */
function dedupeImages(images) {
  const seen = new Set();
  return (Array.isArray(images) ? images : [])
    .filter((image) => {
      if (!image?.base64) return false;
      const key = crypto.createHash('sha1').update(image.base64).digest('hex');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, MAX_EXTRACT_IMAGES);
}

let ctx = {
  database: null,
  app: null,
  userDataRoot: '',
  builtinRoot: '',
  storage: null,
  pluginRoot: '',
  legacyUserRoot: '',
  store: null,
};

function attach({ database, app, storage } = {}) {
  if (database) ctx.database = database;
  if (app) ctx.app = app;
  if (storage) {
    ctx.storage = storage;
    ctx.store = null;
  }
}

/** 测试 / 离线脚本用：显式指定目录，不依赖 electron */
function initForTest({ database = null, userDataRoot = '', builtinRoot = '', pluginRoot = '', legacyUserRoot = '', storage = undefined, appVersion = '' } = {}) {
  ctx = {
    ...ctx,
    database: database || ctx.database,
    userDataRoot: userDataRoot || ctx.userDataRoot,
    builtinRoot: builtinRoot || ctx.builtinRoot,
    pluginRoot: pluginRoot || ctx.pluginRoot,
    legacyUserRoot: legacyUserRoot || ctx.legacyUserRoot,
    storage: storage === undefined ? ctx.storage : storage,
    appVersion: String(appVersion || ''),
    store: null,
  };
}

/** 随包模板目录：只读，作为内置插件的播种与升级来源 */
function bundledSourceRoot() {
  if (ctx.builtinRoot) return ctx.builtinRoot;
  if (process.env.OPENEXAM_PLUGINS_ROOT) return process.env.OPENEXAM_PLUGINS_ROOT;
  // 打包后随包模板由 electron-builder extraResources 落到 resources/plugins
  try {
    if (ctx.app?.isPackaged && process.resourcesPath) {
      return path.join(process.resourcesPath, 'plugins');
    }
  } catch { /* 忽略，回落开发目录 */ }
  return path.join(__dirname, '..', '..', '..', 'plugins');
}

/** 旧版本的用户插件目录：只读兼容，迁移完成后不再写入 */
function legacyUserRoot() {
  if (ctx.legacyUserRoot) return ctx.legacyUserRoot;
  if (ctx.userDataRoot) return ctx.userDataRoot;
  if (ctx.app) {
    try {
      return path.join(ctx.app.getPath('userData'), 'plugins');
    } catch {
      /* 回落临时目录，保证纯逻辑测试可用 */
    }
  }
  return path.join(os.tmpdir(), 'studystudio-plugins');
}

/** 唯一运行根：所有插件（含内置）最终都在这里加载 */
function pluginRoot() {
  if (ctx.pluginRoot) return ctx.pluginRoot;
  if (ctx.storage?.getPluginRoot) {
    try {
      const value = ctx.storage.getPluginRoot();
      if (value) return value;
    } catch { /* 配置读取失败时回落默认值 */ }
  }
  return defaultPluginRoot({ app: ctx.app });
}

/** 兼容旧调用：内置插件源 */
function builtinRoot() {
  return bundledSourceRoot();
}

/** 兼容旧调用：第三方插件安装目录（旧语义） */
function userRoot() {
  return legacyUserRoot();
}

function getDataStore() {
  if (!ctx.store) {
    ctx.store = createPluginDataStore({ pluginRoot: () => pluginRoot() });
  }
  return ctx.store;
}


/* ------------------------------------------------------------------ 状态 */

function parsePrefJson(key) {
  try {
    const row = ctx.database?.getAppPreference?.(key);
    const raw = row?.value ?? '';
    if (!raw) return null;
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (error) {
    console.warn('[Plugins] 读取偏好失败:', error?.message || error);
    return null;
  }
}

function writeRegistry(registry) {
  try {
    ctx.database?.setAppPreference?.(REGISTRY_KEY, JSON.stringify(registry || {}));
  } catch (error) {
    console.warn('[Plugins] 保存插件注册表失败:', error?.message || error);
  }
}

function readState() {
  const legacy = parsePrefJson(STATE_KEY) || {};
  const legacyEnabled = legacy.enabled && typeof legacy.enabled === 'object' ? legacy.enabled : {};
  const importedAt = legacy.importedAt && typeof legacy.importedAt === 'object' ? legacy.importedAt : {};
  const stored = parsePrefJson(REGISTRY_KEY);
  const registry = stored ? { ...stored } : {};
  let migrated = false;
  // 首次读取时把旧 analysis_plugins 的启停状态幂等合并进 plugin_registry
  Object.entries(legacyEnabled).forEach(([id, value]) => {
    if (typeof value !== 'boolean') return;
    const entry = registry[id] || {};
    if (typeof entry.enabled !== 'boolean') {
      registry[id] = { ...entry, enabled: value };
      migrated = true;
    }
  });
  Object.entries(importedAt).forEach(([id, value]) => {
    if (!value) return;
    const entry = registry[id] || {};
    if (!entry.importedAt) {
      registry[id] = { ...entry, importedAt: value };
      migrated = true;
    }
  });
  const enabled = { ...legacyEnabled };
  Object.entries(registry).forEach(([id, entry]) => {
    if (typeof entry?.enabled === 'boolean') enabled[id] = entry.enabled;
  });
  if (migrated) writeRegistry(registry);
  return { enabled, importedAt, registry };
}

function writeState(state) {
  const registry = { ...(state.registry || {}) };
  Object.entries(state.enabled || {}).forEach(([id, value]) => {
    registry[id] = { ...(registry[id] || {}), enabled: Boolean(value) };
  });
  Object.entries(state.importedAt || {}).forEach(([id, value]) => {
    registry[id] = { ...(registry[id] || {}), importedAt: value };
  });
  state.registry = registry;
  writeRegistry(registry);
  try {
    ctx.database?.setAppPreference?.(STATE_KEY, JSON.stringify({
      enabled: state.enabled || {},
      importedAt: state.importedAt || {},
    }));
  } catch (error) {
    console.warn('[Plugins] 保存启用状态失败:', error?.message || error);
  }
}

function isEnabled(plugin, state) {
  const entry = state.registry?.[plugin.id];
  if (typeof entry?.enabled === 'boolean') return entry.enabled;
  const saved = state.enabled?.[plugin.id];
  if (typeof saved === 'boolean') return saved;
  // 安全默认：内置（含播种到插件根的内置插件）默认启用；第三方导入后默认禁用
  return Boolean(plugin.builtin) || plugin.origin === 'bundled';
}


/* ------------------------------------------------------------ 可用性 */

function currentAppVersion() {
  try {
    return String(ctx.appVersion || ctx.app?.getVersion?.() || '').trim();
  } catch {
    return '';
  }
}

function compareVersions(left, right) {
  const parse = (value) => String(value || '')
    .split(/[.+-]/)
    .slice(0, 3)
    .map((part) => Number.parseInt(part, 10) || 0);
  const a = parse(left);
  const b = parse(right);
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] > b[index] ? 1 : -1;
  }
  return 0;
}

function resolveAvailability(plugin, rootState, appVersionValue) {
  const blocked = String(plugin.installBlockedReason || '');
  if (plugin.invalid) {
    return {
      availability: 'invalid',
      availabilityReason: (plugin.errors || [])[0] || '清单无效',
      installable: false,
      installBlockedReason: blocked || '清单无效',
    };
  }
  if (plugin.availability === 'retired') {
    return {
      availability: 'retired',
      availabilityReason: '旧插件已按类别拆分，可从新插件重新安装或清理',
      installable: false,
      installBlockedReason: blocked || '历史遗留插件不可安装',
    };
  }
  if (plugin.availability === 'not_launched') {
    return {
      availability: 'not_launched',
      availabilityReason: '该类别尚未上线',
      installable: false,
      installBlockedReason: blocked || '该类别尚未上线',
    };
  }
  if (rootState && rootState !== 'ready') {
    return {
      availability: 'invalid',
      availabilityReason: '插件目录不可用',
      installable: false,
      installBlockedReason: blocked || '插件目录不可用',
    };
  }
  if (Number(plugin.dataSchemaVersion || 1) > SUPPORTED_DATA_SCHEMA_VERSION) {
    return {
      availability: 'invalid',
      availabilityReason: `插件数据版本 ${plugin.dataSchemaVersion} 高于当前应用支持的 ${SUPPORTED_DATA_SCHEMA_VERSION}，请更新应用`,
      installable: false,
      installBlockedReason: blocked || '需要更新应用',
    };
  }
  const minAppVersion = String(plugin.minAppVersion || '').trim();
  if (minAppVersion && appVersionValue && compareVersions(minAppVersion, appVersionValue) > 0) {
    return {
      availability: 'needs_app_update',
      availabilityReason: `需要应用 ${minAppVersion} 或更高版本（当前 ${appVersionValue}）`,
      installable: Boolean(plugin.installable),
      installBlockedReason: blocked,
    };
  }
  return {
    availability: 'ready',
    availabilityReason: '',
    installable: Boolean(plugin.installable),
    installBlockedReason: blocked,
  };
}

function studyRootForMigration() {
  if (ctx.userDataRoot) return ctx.userDataRoot;
  try {
    return ctx.app?.getPath?.('userData') || path.join(os.homedir(), 'StudyStudio');
  } catch {
    return path.join(os.homedir(), 'StudyStudio');
  }
}

function migrationApi() {
  return createBuiltinMigration({
    pluginRoot,
    legacyUserRoot,
    bundledRoot: bundledSourceRoot,
    studyRoot: studyRootForMigration,
    database: ctx.database,
    readState,
    writeState,
    readDeleted,
    writeDeleted,
    appVersion: currentAppVersion,
  });
}

function repoList() {
  const { entries } = scanAll();
  return {
    success: true,
    repositories: getOnlinePlugins().map((plugin) => {
      const installed = entries.find((item) => item.id === plugin.id && item.source === 'pluginRoot');
      return {
        id: plugin.id,
        name: plugin.name,
        repository: plugin.repository,
        publisher: 'LiAzi-1',
        installedVersion: installed && !installed.invalid ? installed.version : '',
        available: Boolean(plugin.repository),
      };
    }),
  };
}

async function checkPluginUpdates({ ids = [], force = false } = {}) {
  const root = pluginRoot();
  const { entries } = scanAll();
  const result = await checkUpdates({
    ids,
    force,
    fetchImpl: global.fetch,
    getInstalled: (id) => entries.find((item) => item.id === id && item.source === 'pluginRoot' && !item.invalid) || null,
    appVersion: currentAppVersion(),
    cacheDir: path.join(root, STATE_DIR, 'update-cache'),
  });
  const state = readState();
  (result.results || []).forEach((item) => {
    state.registry[item.id] = {
      ...(state.registry[item.id] || {}),
      updateSourceState: {
        lastCheckedAt: result.checkedAt,
        lastResult: item.state,
        remoteVersion: item.remoteVersion || '',
        repository: item.repository || '',
        error: item.error || '',
      },
    };
  });
  writeState(state);
  return result;
}

async function installFromRepo({ id, confirm = false } = {}) {
  const plugin = getOnlinePlugins().find((item) => item.id === String(id || '').trim());
  if (!plugin) {
    return { success: false, code: 'E_SOURCE_NOT_ALLOWED', error: '该插件不在已上线类别中', id };
  }
  const root = pluginRoot();
  const { entries } = scanAll();
  const local = entries.find((item) => item.id === plugin.id && item.source === 'pluginRoot' && !item.invalid) || null;
  return installPlugin({
    id: plugin.id,
    confirm,
    repository: plugin.repository,
    pluginRoot: root,
    appVersion: currentAppVersion(),
    getInstalled: () => local,
    backupDir: path.join(root, STATE_DIR, 'backups', 'manifests'),
    saveRegistry: (targetId, patch) => {
      const state = readState();
      state.registry[targetId] = { ...(state.registry[targetId] || {}), ...patch };
      state.enabled[targetId] = Boolean(patch.enabled);
      state.importedAt[targetId] = patch.importedAt || new Date().toISOString();
      writeState(state);
    },
  });
}

function localPackageRoots() {
  const roots = [];
  try {
    if (process.resourcesPath) roots.push(path.join(process.resourcesPath, 'plugin-packages'));
  } catch { /* 忽略 */ }
  roots.push(path.join(__dirname, '..', '..', '..', 'plugin-packages'));
  return roots;
}

function findLocalPackage(id) {
  for (const root of localPackageRoots()) {
    const manifestPath = path.join(root, id, MANIFEST_FILE);
    if (fs.existsSync(manifestPath)) return { root, dir: path.join(root, id), manifestPath };
  }
  return null;
}

function installLocalPackage({ id, confirm = false, packageRoot = '', origin = 'user' } = {}) {
  const targetId = String(id || '').trim();
  if (confirm !== true) {
    return { success: false, code: 'E_CONFIRM_REQUIRED', error: '安装插件需要显式确认', id: targetId };
  }
  const definition = getOnlinePlugins().find((item) => item.id === targetId);
  if (!definition) {
    return { success: false, code: 'E_SOURCE_NOT_ALLOWED', error: '该插件不在已上线类别中', id: targetId };
  }
  const ready = ensurePrimaryRootReady();
  if (!ready.ok) {
    return { success: false, code: 'E_ROOT_UNAVAILABLE', error: ready.error, id: targetId };
  }
  const located = packageRoot
    ? { dir: path.join(packageRoot, targetId), manifestPath: path.join(packageRoot, targetId, MANIFEST_FILE) }
    : findLocalPackage(targetId);
  if (!located || !fs.existsSync(located.manifestPath)) {
    return { success: false, code: 'E_PACKAGE_NOT_FOUND', error: '应用内未找到该插件的安装包', id: targetId };
  }
  let raw = null;
  try {
    raw = JSON.parse(fs.readFileSync(located.manifestPath, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    return { success: false, code: 'E_PACKAGE_INVALID', error: `清单解析失败：${error.message}`, id: targetId };
  }
  const checked = validateManifest(raw, { dirName: targetId });
  if (!checked.ok) {
    return { success: false, code: 'E_PACKAGE_INVALID', error: checked.errors.join('；'), id: targetId };
  }
  const targetDir = path.join(ready.root, targetId);
  if (!pathGuard.isInside(ready.root, targetDir)) {
    return { success: false, code: 'E_PATH_INVALID', error: '安装路径不合法', id: targetId };
  }
  try {
    fs.mkdirSync(path.join(targetDir, 'data'), { recursive: true });
    if (fs.existsSync(path.join(targetDir, MANIFEST_FILE))) {
      const backup = path.join(ready.root, STORAGE_STATE_DIR, 'backups', 'manifests');
      fs.mkdirSync(backup, { recursive: true });
      fs.copyFileSync(path.join(targetDir, MANIFEST_FILE), path.join(backup, `${Date.now()}-${targetId}.json`));
    }
    const temp = path.join(targetDir, `${MANIFEST_FILE}.tmp`);
    fs.writeFileSync(temp, JSON.stringify(raw, null, 2), 'utf8');
    fs.renameSync(temp, path.join(targetDir, MANIFEST_FILE));
  } catch (error) {
    return { success: false, code: 'E_INSTALL_FAILED', error: `安装失败：${error.message}`, id: targetId };
  }
  const state = readState();
  const installedAt = new Date().toISOString();
  state.registry[targetId] = {
    ...(state.registry[targetId] || {}),
    origin: origin === 'imported' ? 'imported' : 'user',
    enabled: true,
    installedVersion: checked.plugin.version || '1.0.0',
    importedAt: state.registry[targetId]?.importedAt || installedAt,
    deletedAt: null,
    updatedAt: installedAt,
    dataSchemaVersion: checked.plugin.dataSchemaVersion || 1,
  };
  state.enabled[targetId] = true;
  state.importedAt[targetId] = state.importedAt[targetId] || installedAt;
  writeState(state);
  return {
    success: true,
    id: targetId,
    installedVersion: checked.plugin.version || '1.0.0',
    enabled: true,
    dir: targetDir,
  };
}

function autoImportPlugins({ packageRoot = '' } = {}) {
  const ready = ensurePrimaryRootReady();
  const imported = [];
  const registered = [];
  const skipped = [];
  if (!ready.ok) {
    return { success: false, code: 'E_ROOT_UNAVAILABLE', error: ready.error, imported, registered, skipped };
  }

  const register = (id, manifest) => {
    const state = readState();
    if (state.registry?.[id]) return;
    const importedAt = new Date().toISOString();
    state.registry[id] = {
      origin: 'user',
      enabled: true,
      installedVersion: manifest.version || '1.0.0',
      importedAt,
      deletedAt: null,
      dataSchemaVersion: manifest.dataSchemaVersion || 1,
    };
    state.enabled[id] = true;
    state.importedAt[id] = importedAt;
    writeState(state);
    registered.push({ id, version: manifest.version || '1.0.0' });
  };

  const online = getOnlinePlugins();
  for (const definition of online) {
    const targetDir = path.join(ready.root, definition.id);
    const manifestPath = path.join(targetDir, MANIFEST_FILE);
    if (!fs.existsSync(manifestPath)) {
      const result = installLocalPackage({ id: definition.id, confirm: true, packageRoot, origin: 'imported' });
      if (result.success) imported.push({ id: definition.id, version: result.installedVersion });
      else skipped.push({ id: definition.id, reason: result.error });
      continue;
    }
    try {
      const checked = validateManifest(readManifestFile(manifestPath), { dirName: definition.id });
      if (!checked.ok) {
        skipped.push({ id: definition.id, reason: checked.errors[0] || '清单无效' });
        continue;
      }
      register(definition.id, checked.plugin);
    } catch (error) {
      skipped.push({ id: definition.id, reason: error.message });
    }
  }

  let entries = [];
  try { entries = fs.readdirSync(ready.root, { withFileTypes: true }); } catch { entries = []; }
  const onlineIds = online.map((item) => item.id);
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    if (onlineIds.includes(entry.name) || isRetiredBundledId(entry.name) || isDeferredPluginId(entry.name)) continue;
    const manifestPath = path.join(ready.root, entry.name, MANIFEST_FILE);
    if (!fs.existsSync(manifestPath)) continue;
    try {
      const checked = validateManifest(readManifestFile(manifestPath), { dirName: entry.name });
      if (!checked.ok || checked.plugin.id !== entry.name) {
        skipped.push({ id: entry.name, reason: (checked.errors && checked.errors[0]) || '清单无效' });
        continue;
      }
      register(entry.name, checked.plugin);
    } catch (error) {
      skipped.push({ id: entry.name, reason: error.message });
    }
  }

  return { success: true, imported, registered, skipped };
}

/* ------------------------------------------------------------------ 扫描 */

function readManifestFile(file) {
  const raw = fs.readFileSync(file, 'utf8');
  return JSON.parse(raw.replace(/^\uFEFF/, ''));
}

function loadScanCache(root) {
  try {
    const file = path.join(root, STORAGE_STATE_DIR, SCAN_CACHE_FILE);
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function saveScanCache(root, cache) {
  try {
    const dir = path.join(root, STORAGE_STATE_DIR);
    if (!fs.existsSync(dir)) return;
    const file = path.join(dir, SCAN_CACHE_FILE);
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(cache), 'utf8');
    fs.renameSync(`${file}.tmp`, file);
  } catch {
    /* 缓存失败一律回退全量解析，不影响扫描结果 */
  }
}

function collectLooseFiles(root) {
  try {
    return fs.readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isFile() && (entry.name === MANIFEST_FILE || /\.ssplugin$/i.test(entry.name)))
      .map((entry) => path.join(root, entry.name));
  } catch {
    return [];
  }
}

function loadPluginsFrom(root, builtin, options = {}) {
  const source = options.source || (builtin ? 'bundled' : 'legacyUserRoot');
  const rootState = options.rootState || 'ready';
  const deadline = Number(options.deadline) || 0;
  const collect = options.collect || null;
  const cache = options.cache || {};
  const rootKey = path.resolve(String(root || ''));
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const list = [];
  const nextCache = {};
  const dirs = entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'));
  for (let index = 0; index < dirs.length; index += 1) {
    const entry = dirs[index];
    // 启动扫描预算：超过 300ms 后剩余目录标 deferred，由后台补齐
    if (deadline && Date.now() > deadline && list.length > 0) {
      if (collect) collect.deferred.push(...dirs.slice(index).map((item) => item.name));
      break;
    }
    const dir = path.join(root, entry.name);
    const manifestPath = path.join(dir, MANIFEST_FILE);
    const base = {
      id: entry.name,
      name: entry.name,
      builtin,
      dir,
      manifestPath,
      source,
      rootState,
      root: rootKey,
      invalid: false,
      errors: [],
    };
    if (!fs.existsSync(manifestPath)) {
      list.push({ ...base, invalid: true, errors: [`缺少 ${MANIFEST_FILE}`] });
      continue;
    }
    try {
      const stat = fs.statSync(manifestPath);
      if (stat.size > MAX_IMPORT_BYTES) {
        list.push({ ...base, invalid: true, errors: [`清单超过 ${MAX_IMPORT_BYTES / 1024}KB 限制`] });
        continue;
      }
      let plugin = null;
      const cached = cache[entry.name];
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size && cached.plugin && typeof cached.plugin === 'object') {
        plugin = cached.plugin;
      } else {
        const raw = readManifestFile(manifestPath);
        const checked = validateManifest(raw, { source: builtin ? 'builtin' : 'user', dirName: entry.name });
        if (!checked.ok) {
          list.push({ ...base, id: String(raw?.id || entry.name), name: String(raw?.name || entry.name), invalid: true, errors: checked.errors });
          continue;
        }
        plugin = checked.plugin;
      }
      nextCache[entry.name] = { mtimeMs: stat.mtimeMs, size: stat.size, plugin };
      const warnings = [];
      if ((plugin.schemaVersion || 1) === 1 && plugin.id !== entry.name) {
        warnings.push(`目录名与清单 id 不一致（${entry.name} ≠ ${plugin.id}）；schemaVersion 2 起会直接拒绝`);
      }
      list.push({
        ...base,
        ...plugin,
        id: plugin.id,
        name: plugin.name || plugin.id,
        dir,
        manifestPath,
        builtin,
        source,
        rootState,
        root: rootKey,
        invalid: false,
        errors: [],
        warnings,
        installedAt: stat.mtime ? stat.mtime.toISOString() : '',
      });
    } catch (error) {
      list.push({ ...base, invalid: true, errors: [`清单读取失败：${error.message}`] });
    }
  }
  if (options.persistCache) saveScanCache(root, nextCache);
  return list;
}

function engineList(plugin) {
  return (plugin.engines || []).map((id) => ({
    id,
    label: ENGINES[id]?.label || id,
    description: ENGINES[id]?.description || '',
  }));
}

function toSummary(plugin, state) {
  const availability = plugin.availability || (plugin.invalid ? 'invalid' : 'ready');
  const installable = !plugin.invalid && availability !== 'retired' && availability !== 'not_launched'
    ? Boolean(plugin.installable)
    : false;
  let dataDir = '';
  if (plugin.source === 'pluginRoot' && plugin.id && !plugin.invalid) {
    try { dataDir = getDataStore().dataDir(plugin.id); } catch { dataDir = ''; }
  }
  const origin = plugin.origin
    || (plugin.source === 'bundled' ? 'bundled' : null)
    || state.registry?.[plugin.id]?.origin
    || (plugin.builtin ? 'bundled' : 'user');
  const originLabel = origin === 'bundled' ? '内置' : '普通插件';
  const displayOrigin = plugin.source === 'pluginRoot'
    ? '插件目录'
    : plugin.source === 'legacyUserRoot'
      ? '旧插件目录'
      : plugin.source === 'bundled'
        ? '随包模板'
        : '插件目录';
  return {
    id: plugin.id,
    name: plugin.name || plugin.id,
    version: plugin.version || '',
    description: plugin.description || '',
    author: plugin.author || '',
    disciplines: plugin.disciplines || [],
    match: plugin.match || { categoryKeys: [], keywords: [] },
    inputs: plugin.inputs || [],
    inputLabels: describeInputs(plugin.inputs || []),
    outputs: plugin.outputs || [],
    outputLabels: describeOutputs(plugin.outputs || []),
    capabilities: plugin.capabilities || [],
    capabilityLabels: describeCapabilities(plugin.capabilities || []),
    engines: engineList(plugin),
    builtin: origin === 'bundled',
    origin,
    originLabel,
    displayOrigin,
    invalid: Boolean(plugin.invalid),
    errors: plugin.errors || [],
    warnings: plugin.warnings || [],
    availability,
    availabilityReason: plugin.availabilityReason || '',
    installable,
    installBlockedReason: plugin.installBlockedReason || '',
    enabled: availability === 'ready' && isEnabled(plugin, state),
    dir: plugin.dir || '',
    dataDir,
    kind: plugin.kind || 'analysis',
    entry: plugin.entry || { modes: [plugin.kind === 'practice' ? 'tab' : 'workbench'], label: '', order: 0 },
    schemaVersion: plugin.schemaVersion || 1,
    dataSchemaVersion: plugin.dataSchemaVersion || 1,
    source: plugin.source || (plugin.builtin ? 'bundled' : 'legacyUserRoot'),
    rootState: plugin.rootState || 'ready',
    root: plugin.root || '',
    shadowedSources: plugin.shadowedSources || [],
    updateAvailable: Boolean(plugin.updateAvailable),
    updateSourceState: state.registry?.[plugin.id]?.updateSourceState || null,
    installedAt: plugin.installedAt || '',
  };
}

/**
 * 三源合并扫描：插件根 > 旧用户目录 > 随包模板。
 * 同 id 只返回优先级最高的一条，其余来源记录在 shadowedSources（不报错）。
 */
function scanAll() {
  const state = readState();
  const primaryRoot = pluginRoot();
  const legacyRoot = legacyUserRoot();
  const bundledRoot = bundledSourceRoot();
  let rootState = 'ready';
  if (ctx.storage?.validateRoot) {
    try {
      rootState = ctx.storage.validateRoot({ kind: 'plugin', path: primaryRoot }).state || 'ready';
    } catch {
      rootState = 'unavailable';
    }
  }
  if (rootState !== 'ready') {
    return {
      state,
      entries: [],
      deferred: [],
      rootState,
      looseFiles: [],
      retiredSources: [],
      roots: { pluginRoot: primaryRoot, legacyUserRoot: legacyRoot, bundledSourceRoot: bundledRoot },
    };
  }
  const deadline = Date.now() + MAX_SCAN_BUDGET_MS;
  const collect = { deferred: [] };
  const byId = new Map();
  const shadowed = new Map();
  const looseFiles = [];
  const specs = [
    { root: primaryRoot, builtin: false, source: 'pluginRoot', state: rootState, cache: loadScanCache(primaryRoot), persistCache: true },
    { root: legacyRoot, builtin: false, source: 'legacyUserRoot', state: 'ready', cache: {}, persistCache: false },
    { root: bundledRoot, builtin: true, source: 'bundled', state: 'ready', cache: {}, persistCache: false },
  ];
  for (const spec of specs) {
    if (!fs.existsSync(spec.root)) continue;
    looseFiles.push(...collectLooseFiles(spec.root));
    const list = loadPluginsFrom(spec.root, spec.builtin, {
      source: spec.source,
      rootState: spec.state,
      deadline,
      collect,
      cache: spec.cache,
      persistCache: spec.persistCache,
    });
    for (const plugin of list) {
      const key = plugin.id || path.basename(plugin.dir || '');
      if (!key) continue;
      if (!byId.has(key)) {
        byId.set(key, plugin);
        continue;
      }
      const shadows = shadowed.get(key) || [];
      shadows.push({ source: plugin.source, root: plugin.root, dir: plugin.dir });
      shadowed.set(key, shadows);
    }
  }
  const retiredSources = [];
  const appVersion = currentAppVersion();
  const entries = [];
  for (const plugin of byId.values()) {
    const origin = plugin.origin
      || (plugin.builtin ? 'bundled' : null)
      || (plugin.source === 'bundled' ? 'bundled' : null)
      || state.registry?.[plugin.id]?.origin
      || 'user';
    const marked = {
      ...plugin,
      origin,
      shadowedSources: shadowed.get(plugin.id) || [],
    };
    if (plugin.source === 'bundled' && isRetiredBundledId(plugin.id)) {
      retiredSources.push({ id: plugin.id, source: plugin.source, dir: plugin.dir });
      continue;
    }
    if (plugin.id === LEGACY_PLUGIN_ID) {
      const retired = { ...marked, availability: 'retired' };
      entries.push({ ...retired, ...resolveAvailability(retired, rootState, appVersion) });
      continue;
    }
    if (isDeferredPluginId(plugin.id)) {
      const deferred = { ...marked, availability: 'not_launched' };
      entries.push({ ...deferred, ...resolveAvailability(deferred, rootState, appVersion) });
      continue;
    }
    entries.push({ ...marked, ...resolveAvailability(marked, rootState, appVersion) });
  }
  return {
    state,
    entries,
    deferred: collect.deferred,
    rootState,
    looseFiles,
    retiredSources,
    roots: { pluginRoot: primaryRoot, legacyUserRoot: legacyRoot, bundledSourceRoot: bundledRoot },
  };
}

const SOURCE_ORDER = { pluginRoot: 0, legacyUserRoot: 1, bundled: 2 };

function listPlugins() {
  const { state, entries } = scanAll();
  return entries
    .map((plugin) => toSummary(plugin, state))
    .sort((a, b) => {
      if (a.invalid !== b.invalid) return a.invalid ? 1 : -1;
      const orderA = SOURCE_ORDER[a.source] ?? 3;
      const orderB = SOURCE_ORDER[b.source] ?? 3;
      if (orderA !== orderB) return orderA - orderB;
      return String(a.name).localeCompare(String(b.name), 'zh-CN');
    });
}

function findPlugin(id) {
  const { state, entries } = scanAll();
  const plugin = entries.find((item) => item.id === String(id || '').trim());
  if (!plugin) return null;
  return { plugin, state };
}

function preparePluginForRun({ pluginId, kind } = {}) {
  const resolved = resolvePluginId({ pluginId, kind });
  if (!resolved.ok) return { ok: false, code: resolved.code, error: resolved.message };
  const found = findPlugin(resolved.id);
  if (!found) return { ok: false, code: 'E_PLUGIN_NOT_FOUND', error: `插件不存在：${resolved.id}` };
  const summary = toSummary(found.plugin, found.state);
  if (summary.availability !== 'ready') {
    const code = summary.availability === 'needs_app_update'
      ? 'E_PLUGIN_NEEDS_APP_UPDATE'
      : summary.availability === 'not_launched'
        ? 'E_PLUGIN_NOT_LAUNCHED'
        : summary.availability === 'retired'
          ? 'E_PLUGIN_RETIRED'
          : 'E_MANIFEST_INVALID';
    return { ok: false, code, error: summary.availabilityReason || '插件当前不可用' };
  }
  if (!isEnabled(found.plugin, found.state)) {
    return { ok: false, code: 'E_PLUGIN_DISABLED', error: '插件未启用' };
  }
  return {
    ok: true,
    plugin: found.plugin,
    state: found.state,
    resolvedId: resolved.id,
    resolvedFrom: resolved.mappedFrom || '',
  };
}

function getRootInfo() {
  const scanned = scanAll();
  return {
    success: true,
    roots: scanned.roots,
    rootState: scanned.rootState,
    pluginRootState: ctx.storage?.validateRoot
      ? ctx.storage.validateRoot({ kind: 'plugin', path: scanned.roots.pluginRoot })
      : { state: scanned.rootState, path: scanned.roots.pluginRoot },
    counts: {
      plugins: scanned.entries.length,
      invalid: scanned.entries.filter((item) => item.invalid).length,
      deferred: scanned.deferred.length,
    },
    deferred: scanned.deferred,
    looseFiles: scanned.looseFiles,
    retiredSources: scanned.retiredSources || [],
    guidance: scanned.rootState === 'ready'
      ? ''
      : '插件目录不可用，请检查磁盘是否已连接，或重新指定插件目录',
  };
}

function getDetail(id) {
  const found = findPlugin(id);
  if (!found) return { success: false, error: '插件不存在' };
  const summary = toSummary(found.plugin, found.state);
  return {
    success: true,
    plugin: {
      ...summary,
      analysisVersion: ANALYSIS_VERSION,
      prompts: {
        extract: String(found.plugin.prompts?.extract || '').slice(0, 400),
        explain: String(found.plugin.prompts?.explain || '').slice(0, 400),
      },
      engineSchemas: (found.plugin.engines || []).map((engineId) => ({
        id: engineId,
        schema: ENGINES[engineId]?.describeSchema?.() || '',
      })),
    },
  };
}

function setEnabled(id, enabled) {
  const found = findPlugin(String(id || '').trim());
  if (!found) return { success: false, error: '插件不存在' };
  if (found.plugin.invalid) return { success: false, error: '插件清单无效，无法启用' };
  if (found.plugin.availability && found.plugin.availability !== 'ready') {
    return { success: false, error: found.plugin.availabilityReason || '插件当前不可用，无法启用' };
  }
  const { state, plugin } = found;
  state.enabled[plugin.id] = Boolean(enabled);
  state.registry[plugin.id] = { ...(state.registry[plugin.id] || {}), enabled: Boolean(enabled) };
  writeState(state);
  return { success: true, plugin: toSummary(plugin, state) };
}

/* ------------------------------------------------------------ 学科匹配 */

function subjectKeywords(subject) {
  const profile = subject?.profile && typeof subject.profile === 'object' ? subject.profile : {};
  const extra = [subject?.name, profile?.major, profile?.course, profile?.targetSchool]
    .filter(Boolean)
    .map((item) => String(item));
  return { name: String(subject?.name || ''), text: extra.join(' ') };
}

function matchesSubject(plugin, subject) {
  if (!subject) return false;
  const match = plugin.match || {};
  const categoryKeys = match.categoryKeys || [];
  const keywords = match.keywords || [];
  if (!categoryKeys.length && !keywords.length) return false;
  if (categoryKeys.length && subject.categoryKey && categoryKeys.includes(subject.categoryKey)) return true;
  const { name, text } = subjectKeywords(subject);
  return keywords.some((keyword) => keyword && (name.includes(keyword) || text.includes(keyword)));
}

function forSubject(subjectId) {
  if (!subjectId) return { success: true, subject: null, plugins: [] };
  let subject = null;
  try {
    subject = require('../subjectManager.js').getSubject(String(subjectId));
  } catch (error) {
    return { success: false, error: `读取科目失败：${error?.message || error}`, plugins: [] };
  }
  if (!subject) return { success: true, subject: null, plugins: [] };
  const { state, entries } = scanAll();
  const plugins = entries
    .filter((plugin) => !plugin.invalid && plugin.availability === 'ready' && isEnabled(plugin, state) && matchesSubject(plugin, subject))
    .map((plugin) => toSummary(plugin, state));
  return {
    success: true,
    subject: { id: subject.id, name: subject.name, categoryKey: subject.categoryKey || '' },
    plugins,
  };
}

/**
 * AI 答疑用：只有「绑定科目 + 插件启用 + 匹配」时才返回提示词；
 * 不适用时返回空字符串，模型侧完全看不到插件。
 */
function buildChatPluginPrompt(subjectId) {
  const result = forSubject(subjectId);
  if (!result.success || !result.plugins.length) return '';
  // 只有声明 workbench（分析工作台）入口的插件才需要模型调用 run_analysis_plugin；
  // practice（如英语学习插件）只是数据域，不能注入“必须调用插件”的提示词。
  const plugins = result.plugins.filter((plugin) => {
    const modes = Array.isArray(plugin.entry?.modes)
      ? plugin.entry.modes
      : [(plugin.kind || 'analysis') === 'practice' ? 'tab' : 'workbench'];
    return modes.includes('workbench') && (plugin.engines || []).length > 0;
  });
  if (!plugins.length) return '';
  const ranked = scorePlugins(plugins);
  const blocks = ranked.map(({ plugin }) => {
    const keywordText = (plugin.match?.keywords || []).slice(0, 14).join('、') || '（无）';
    const engineText = (plugin.engines || []).map((engine) => engine.label || engine.id || engine).join('、') || '—';
    return `- ${plugin.name}（负责：${engineText}）｜关键词：${keywordText}`;
  });
  return `## 学科分析插件（本会话已匹配，由统一 AI 工作台自动调用）
当前科目「${result.subject.name}」可用以下解题插件；系统会依据题目自动判断该用哪个，并完成读图、建模、计算和画图：
${blocks.join('\n')}

调用规则（必须遵守）：
- 你不需要、也不要自己选择插件或输出 pluginId；统一 AI 工作台会自动判定题型并驱动对应插件。
- 下列任一情况（针对某道具体题目时），必须调用这个插件，不要只用文字作答：
  1) 用户要求「画相量图 / 画 E0、I 的轨迹 / 定性分析」，尤其是同步电机、异步电机的电动势与电压相量关系、功率因数角、功角、有功 / 无功 / 励磁调节；
  2) 用户贴出电路图、单线图、接线图，要求化简、计算、分析；
  3) 用户贴出电气类题目并明确说「用插件 / 打开分析工作台 / 画图分析」；
  4) 用户贴出自动控制原理题（方框图、信号流图、传递函数、伯德图、奈奎斯特图、根轨迹、阶跃响应、零极点），要求画图、化简、判稳或算指标。
- 定性题（题目没有具体数值、只要判断变化趋势）同样要调用：插件内置分步模板，不需要你再让用户补数值。
- 当前会话已锁定题目时（system 里有「本次会话锁定的题目」），直接用锁定的题干调用，不要让用户重复贴题。
- 输出动作前可以用一两句话说明将打开 AI 工作台分析；正文不要给出完整推导、结论数值或自画的相量图。
- 需要调用时，在回复末尾只输出：
<action>{"type":"run_analysis_plugin"}</action>
- 题目明显不属于上面任何插件范围时，不要输出这个动作；每条回复只输出一个 <action> 块。`;
}

/* -------------------------------------------------------------- 导入/删除 */

/** 第三方插件导入只在开发环境开放；普通用户界面不出现入口 */
function allowThirdParty() {
  // 以 `electron .` 启动时 isPackaged 在部分版本仍为 true，process.defaultApp 才是可靠信号
  if (process.defaultApp === true) return true;
  if (process.env.OPENEXAM_PLUGIN_DEV === '1') return true;
  return ctx.app?.isPackaged === false;
}

function ensureInside(root, target) {
  const resolvedRoot = path.resolve(root);
  const resolvedTarget = path.resolve(target);
  return resolvedTarget.startsWith(resolvedRoot + path.sep);
}

function ensurePrimaryRootReady() {
  const root = pluginRoot();
  if (!fs.existsSync(root)) {
    return { ok: false, error: '插件目录尚未初始化，请先在「设置 → 存储与同步」初始化插件目录' };
  }
  const probe = pathGuard.probeWritable(root);
  if (!probe.ok) {
    return { ok: false, error: `插件目录不可用：${probe.message}` };
  }
  return { ok: true, root };
}

function importFromFile(filePath) {
  if (!allowThirdParty()) return { success: false, error: '当前版本不开放第三方插件导入' };
  const source = String(filePath || '').trim();
  if (!source) return { success: false, error: '没有选择文件' };
  if (!/\.(json|ssplugin)$/i.test(source)) {
    return { success: false, error: '只支持 .json / .ssplugin 清单文件' };
  }
  let stat = null;
  try {
    stat = fs.statSync(source);
  } catch (error) {
    return { success: false, error: `文件不存在或不可读：${error.message}` };
  }
  if (!stat.isFile()) return { success: false, error: '请选择单个清单文件' };
  if (stat.size > MAX_IMPORT_BYTES) {
    return { success: false, error: `文件超过 ${MAX_IMPORT_BYTES / 1024}KB 限制` };
  }
  let raw = null;
  try {
    raw = JSON.parse(fs.readFileSync(source, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    return { success: false, error: `JSON 解析失败：${error.message}` };
  }
  const checked = validateManifest(raw, { source: 'user' });
  if (!checked.ok) {
    return { success: false, error: checked.errors.join('；'), errors: checked.errors };
  }
  const ready = ensurePrimaryRootReady();
  if (!ready.ok) return { success: false, error: ready.error };

  const root = ready.root;
  const { entries } = scanAll();
  const existing = entries.find((item) => item.id === checked.plugin.id);
  if (existing && existing.source === 'bundled') {
    return { success: false, error: `id「${checked.plugin.id}」与内置插件冲突，不能覆盖内置插件` };
  }
  const state = readState();
  if (existing && existing.source === 'pluginRoot' && state.registry?.[checked.plugin.id]?.origin === 'bundled') {
    return { success: false, error: '该插件是内置插件，请通过「检查更新」升级，不要用本地文件覆盖' };
  }
  const replaced = Boolean(existing && (existing.source === 'pluginRoot' || existing.source === 'legacyUserRoot'));
  const targetDir = path.join(root, checked.plugin.id);
  if (!pathGuard.isInside(root, targetDir)) {
    return { success: false, error: '安装路径不合法' };
  }
  try {
    fs.mkdirSync(targetDir, { recursive: true });
    const tempFile = path.join(targetDir, `${MANIFEST_FILE}.tmp`);
    fs.writeFileSync(tempFile, JSON.stringify(checked.plugin, null, 2), 'utf8');
    fs.renameSync(tempFile, path.join(targetDir, MANIFEST_FILE));
  } catch (error) {
    return { success: false, error: `写入插件目录失败：${error.message}` };
  }

  const importedAt = new Date().toISOString();
  // 新导入的第三方插件默认禁用，避免未经确认就出现在答疑里
  if (!replaced) state.enabled[checked.plugin.id] = false;
  state.importedAt[checked.plugin.id] = importedAt;
  state.registry[checked.plugin.id] = {
    ...(state.registry[checked.plugin.id] || {}),
    origin: state.registry[checked.plugin.id]?.origin || 'user',
    installedVersion: checked.plugin.version || '',
    enabled: !replaced ? false : state.enabled[checked.plugin.id],
    importedAt,
    deletedAt: null,
  };
  writeState(state);

  const inst = {
    ...checked.plugin,
    builtin: false,
    invalid: false,
    errors: [],
    dir: targetDir,
    source: 'pluginRoot',
    rootState: 'ready',
    root,
    installedAt: importedAt,
  };
  return { success: true, replaced, plugin: toSummary(inst, state), targetRoot: root };
}

/* ------------------------------------------------------- 删除 / 恢复（trash） */

function statePaths() {
  const root = pluginRoot();
  const stateDir = path.join(root, STORAGE_STATE_DIR);
  return {
    root,
    stateDir,
    trashDir: path.join(stateDir, 'trash'),
    deletedFile: path.join(stateDir, 'deleted-plugins.json'),
  };
}

function readDeleted() {
  try {
    const parsed = JSON.parse(fs.readFileSync(statePaths().deletedFile, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeDeleted(deleted) {
  const paths = statePaths();
  try {
    fs.mkdirSync(paths.stateDir, { recursive: true });
    const file = paths.deletedFile;
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(deleted || {}, null, 2), 'utf8');
    fs.renameSync(`${file}.tmp`, file);
    return true;
  } catch (error) {
    console.warn('[Plugins] 写入删除墓碑失败:', error?.message || error);
    return false;
  }
}

function directoryStats(dir) {
  const stats = { items: 0, bytes: 0 };
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return stats;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const child = directoryStats(full);
      stats.items += child.items;
      stats.bytes += child.bytes;
    } else if (entry.isFile()) {
      stats.items += 1;
      try { stats.bytes += fs.statSync(full).size; } catch { /* 忽略 */ }
    }
  }
  return stats;
}

const TRASH_RETAIN_DAYS = 30;
const TRASH_RETAIN_COUNT = 5;

function cleanupTrash() {
  const paths = statePaths();
  let entries = [];
  try {
    entries = fs.readdirSync(paths.trashDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => ({ name: entry.name, path: path.join(paths.trashDir, entry.name), time: fs.statSync(path.join(paths.trashDir, entry.name)).mtimeMs }));
  } catch {
    return { removed: [] };
  }
  entries.sort((a, b) => b.time - a.time);
  const cutoff = Date.now() - TRASH_RETAIN_DAYS * 24 * 60 * 60 * 1000;
  const removed = [];
  entries.forEach((entry, index) => {
    if (index < TRASH_RETAIN_COUNT && entry.time >= cutoff) return;
    removed.push(entry.path);
  });
  for (const dir of removed) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略 */ }
  }
  return { removed };
}

function inspectRemoval(id) {
  const found = findPlugin(id);
  if (!found) return { success: false, error: '插件不存在' };
  const plugin = found.plugin;
  const dataDir = path.join(plugin.dir, 'data');
  const stats = directoryStats(dataDir);
  const paths = statePaths();
  return {
    success: true,
    inspection: {
      id: plugin.id,
      name: plugin.name || plugin.id,
      origin: plugin.source === 'bundled' ? 'bundled' : (found.state.registry?.[plugin.id]?.origin || 'user'),
      source: plugin.source,
      dataDir,
      dataItems: stats.items,
      dataBytes: stats.bytes,
      trashDir: paths.trashDir,
      restorable: plugin.source !== 'bundled',
      note: plugin.source === 'bundled'
        ? '这只是随包模板，不能直接删除；请删除插件根中已安装的同名插件。'
        : '删除会先把整个插件目录移入回收站，保留 30 天或最近 5 次删除，期间可恢复。',
    },
  };
}

function removePlugin(input, maybeOptions = {}) {
  const options = typeof input === 'string'
    ? { ...maybeOptions, id: input }
    : { ...(input || {}), ...maybeOptions };
  const id = String(options.id || '').trim();
  if (!id) return { success: false, error: '缺少插件 id' };
  if (options.confirm !== true) {
    return {
      success: false,
      code: 'E_CONFIRM_REQUIRED',
      error: '删除插件需要二次确认',
      inspection: inspectRemoval(id).inspection || null,
    };
  }
  const { entries } = scanAll();
  const plugin = entries.find((item) => item.id === id);
  if (!plugin) return { success: false, error: '插件不存在' };
  if (plugin.source === 'bundled') {
    return { success: false, error: '随包模板不能删除；请删除插件根中已安装的插件' };
  }
  const root = plugin.source === 'pluginRoot' ? pluginRoot() : legacyUserRoot();
  if (!pathGuard.isInside(root, plugin.dir)) {
    return { success: false, error: '插件目录不在受管目录内，已拒绝删除' };
  }
  const paths = statePaths();
  const deletedAt = new Date().toISOString();
  const trashTarget = path.join(paths.trashDir, `${Date.now()}-${id}`);
  try {
    fs.mkdirSync(paths.trashDir, { recursive: true });
    try {
      fs.renameSync(plugin.dir, trashTarget);
    } catch {
      // 跨卷或被占用：复制 → 校验清单 → 删源
      fs.cpSync(plugin.dir, trashTarget, { recursive: true });
      if (!fs.existsSync(path.join(trashTarget, MANIFEST_FILE))) {
        throw new Error('复制后清单缺失');
      }
      fs.rmSync(plugin.dir, { recursive: true, force: true });
    }
  } catch (error) {
    try { fs.rmSync(trashTarget, { recursive: true, force: true }); } catch { /* 忽略 */ }
    return { success: false, error: `删除失败：${error.message}` };
  }

  const state = readState();
  const deleted = readDeleted();
  deleted[id] = {
    pluginId: id,
    name: plugin.name || id,
    origin: state.registry?.[id]?.origin || (plugin.builtin ? 'bundled' : 'user'),
    deletedAt,
    deletedVersion: plugin.version || '',
    backupDir: trashTarget,
    restoreSource: plugin.source,
  };
  state.registry[id] = {
    ...(state.registry[id] || {}),
    enabled: false,
    deletedAt,
    deletedVersion: plugin.version || '',
    backupDir: trashTarget,
    restoreSource: plugin.source,
  };
  delete state.enabled[id];
  delete state.importedAt[id];
  const tombstoneWritten = writeDeleted(deleted);
  writeState(state);
  cleanupTrash();
  return { success: true, deletedAt, backupDir: trashTarget, tombstoneWritten };
}

function restorePlugin(input) {
  const options = typeof input === 'string' ? { id: input } : { ...(input || {}) };
  const id = String(options.id || '').trim();
  const source = options.source === 'bundled' ? 'bundled' : 'backup';
  if (!id) return { success: false, error: '缺少插件 id' };
  if (source === 'bundled' && isRetiredBundledId(id)) {
    return {
      success: false,
      code: 'E_PLUGIN_RETIRED',
      error: '该内置插件已按类别退役，请从 GitHub 重新安装新插件',
    };
  }
  const root = pluginRoot();
  const deleted = readDeleted()[id];
  if (!deleted) return { success: false, error: '没有可恢复的删除记录' };
  const targetDir = path.join(root, id);
  if (fs.existsSync(targetDir)) return { success: false, error: '插件目录已存在，无法恢复' };
  try {
    fs.mkdirSync(root, { recursive: true });
    if (source === 'backup') {
      if (!deleted.backupDir || !fs.existsSync(deleted.backupDir)) {
        return { success: false, error: '回收站中的备份已被清理，只能从随包模板重新安装' };
      }
      fs.renameSync(deleted.backupDir, targetDir);
    } else {
      const bundled = path.join(bundledSourceRoot(), id);
      if (!fs.existsSync(bundled)) return { success: false, error: '随包模板中没有该插件' };
      fs.cpSync(bundled, targetDir, { recursive: true });
      fs.mkdirSync(path.join(targetDir, 'data'), { recursive: true });
    }
  } catch (error) {
    return { success: false, error: `恢复失败：${error.message}` };
  }
  delete deleted[id];
  writeDeleted(deleted);
  const state = readState();
  state.registry[id] = {
    ...(state.registry[id] || {}),
    origin: source === 'bundled' ? 'bundled' : (state.registry[id]?.origin || 'user'),
    deletedAt: null,
    restoreSource: source,
    restoredAt: new Date().toISOString(),
  };
  writeState(state);
  return { success: true, source, dir: targetDir };
}

function listDeletedPlugins() {
  const deleted = readDeleted();
  return Object.values(deleted)
    .filter((item) => item && item.pluginId)
    .map((item) => ({
      ...item,
      backupExists: Boolean(item.backupDir && fs.existsSync(item.backupDir)),
      restorable: Boolean(item.backupDir && fs.existsSync(item.backupDir)),
    }));
}

/* ---------------------------------------------------- 内置插件播种 / 升级 */

/** 彻底移除一条删除墓碑：备份已清理、不再需要恢复时使用（删除内容进数据回收站） */
function purgeDeletedRecord({ id } = {}) {
  const key = String(id || '');
  if (!key) return { success: false, error: '缺少插件 id' };
  const deleted = readDeleted();
  const record = deleted[key];
  if (!record) return { success: false, error: '没有这条删除记录' };
  delete deleted[key];
  if (!writeDeleted(deleted)) return { success: false, error: '写入删除记录失败' };
  return { success: true, id: key, record };
}

/** 把一条删除墓碑写回去（回收站恢复用） */
function restoreDeletedRecord({ id, record } = {}) {
  const key = String(id || '');
  if (!key || !record) return { success: false, error: '缺少要恢复的删除记录' };
  const deleted = readDeleted();
  deleted[key] = record;
  if (!writeDeleted(deleted)) return { success: false, error: '写入删除记录失败' };
  return { success: true, id: key };
}

function seedBundled({ confirm = false } = {}) {
  const result = seedBundledPlugins({
    bundledRoot: bundledSourceRoot(),
    pluginRoot: pluginRoot(),
    deleted: readDeleted(),
    confirm,
  });
  if (result.seeded?.length) {
    const state = readState();
    const importedAt = new Date().toISOString();
    result.seeded.forEach((item) => {
      state.registry[item.id] = {
        ...(state.registry[item.id] || {}),
        origin: 'bundled',
        installedVersion: item.version,
        deletedAt: null,
        importedAt: state.registry[item.id]?.importedAt || importedAt,
      };
    });
    writeState(state);
  }
  return result;
}

/**
 * 启动时确保某个随包内置插件已部署到插件根：缺失且未被删除时从随包模板补齐。
 * 只补缺失目录，绝不覆盖已有数据；返回结果，不抛错。
 */
function ensureBundledPlugin(id) {
  const key = String(id || '').trim();
  if (!key) return { success: false, error: '缺少插件 id' };
  try {
    const target = path.join(pluginRoot(), key);
    if (fs.existsSync(path.join(target, MANIFEST_FILE))) {
      return { success: true, seeded: [], skipped: [{ id: key, reason: 'exists' }] };
    }
    const deleted = readDeleted();
    if (deleted[key]) {
      return { success: true, seeded: [], skipped: [{ id: key, reason: 'deleted' }] };
    }
    const result = seedBundledPlugins({
      bundledRoot: bundledSourceRoot(),
      pluginRoot: pluginRoot(),
      deleted,
      confirm: true,
    });
    const seeded = (result.seeded || []).filter((item) => item.id === key);
    if (seeded.length) {
      const state = readState();
      const importedAt = new Date().toISOString();
      seeded.forEach((item) => {
        state.registry[item.id] = {
          ...(state.registry[item.id] || {}),
          origin: 'bundled',
          installedVersion: item.version,
          deletedAt: null,
          importedAt: state.registry[item.id]?.importedAt || importedAt,
        };
      });
      writeState(state);
    }
    if (result.success === false && !seeded.length) {
      return { success: false, error: result.message || '安装内置插件失败', skipped: result.skipped };
    }
    return { success: true, seeded, skipped: result.skipped };
  } catch (error) {
    return { success: false, error: error && error.message ? error.message : String(error) };
  }
}

function bundledStatus() {
  const bundled = listBundled(bundledSourceRoot());
  const { entries } = scanAll();
  return bundled.map((item) => {
    const installed = entries.find((plugin) => plugin.id === item.id && plugin.source === 'pluginRoot');
    const comparison = compareManifest(item, installed);
    return {
      id: item.id,
      name: item.name,
      version: item.version,
      kind: item.kind,
      installedVersion: installed?.version || '',
      comparison,
      updateAvailable: comparison === 'update_available',
      notInstalled: comparison === 'not_installed',
    };
  });
}

function updateBundled({ id, confirm = false } = {}) {
  if (confirm !== true) {
    return { success: false, code: 'E_CONFIRM_REQUIRED', message: '升级内置插件需要确认' };
  }
  if (isRetiredBundledId(String(id || '').trim())) {
    return {
      success: false,
      code: 'E_PLUGIN_RETIRED',
      message: '该内置插件已退役，请从 GitHub 重新安装新插件',
    };
  }
  const item = listBundled(bundledSourceRoot()).find((entry) => entry.id === String(id || '').trim());
  if (!item) return { success: false, error: '随包模板中没有该插件' };
  const targetDir = path.join(pluginRoot(), item.id);
  if (!fs.existsSync(path.join(targetDir, MANIFEST_FILE))) {
    return { success: false, error: '插件尚未安装到插件目录，请先安装内置插件' };
  }
  const result = applyBundledUpdate({
    bundledDir: item.dir,
    targetDir,
    backupDir: path.join(pluginRoot(), STORAGE_STATE_DIR, 'backups', 'manifests'),
  });
  if (result.success) {
    const state = readState();
    state.registry[item.id] = {
      ...(state.registry[item.id] || {}),
      installedVersion: item.version,
      updatedAt: new Date().toISOString(),
    };
    writeState(state);
  }
  return { ...result, id: item.id, version: item.version };
}

/* -------------------------------------------------------------- 编排：模型 */

function engineFor(plugin, kind) {
  const list = (plugin.engines || []).filter((id) => ENGINES[id]);
  if (!list.length) throw new Error('插件没有可用的引擎');
  if (kind) {
    if (!list.includes(kind)) throw new Error(`插件不支持该题目类型：${kind}`);
    return ENGINES[kind];
  }
  return ENGINES[list[0]];
}

function buildExtractSystem(plugin) {
  const schemas = (plugin.engines || [])
    .map((id) => ENGINES[id])
    .filter(Boolean)
    .map((engine) => `#### engine: ${engine.id}（${engine.label}）\n${engine.describeSchema()}`)
    .join('\n\n');
  // 多小题（(1)(2)(3)…）：控制类题目常见且每小问是一道独立的频域/根轨迹/时域题。
  // 这里要求模型用 cases 数组逐题给出各自的 tf/mode，而不是只把第一小问的传递函数塞进顶层 tf。
  const hasControl = (plugin.engines || []).includes('control');
  const multiCaseHint = hasControl
    ? `

多小题（同一大题下 (1)(2)(3)…）：
- 如果题目包含多个相互独立的小问，且每个小问都给出各自的传递函数 / 方框图 / 要求，请用 cases 逐题给出，不要只转写第一小问：
  "cases": [
    { "label": "(1)", "mode": "bode", "tf": { "gain": 2, "num": [2], "den": [16, 10, 1] } },
    { "label": "(2)", "mode": "bode", "tf": { "gain": 1, "num": [50], "den": [1,0,0,0,0] } }
  ]
- 每个 case 的 mode 可各自不同（如 (1) bode、(2) rootLocus），按该小问实际要求选择；顶层 mode 写与第一个 case 一致即可。
- cases 里只放转写结果，不要计算、不要给结论；系数格式与 tf 一致（降幂、缺项补 0、增益 K 写 gain）。
- 只有单小问时不要输出 cases，仍用顶层 tf / 结构字段。`
    : '';
  return `${plugin.prompts.extract}

你可以把题目转换成下面某一种「结构化中间表示」（IR）。只输出一个 JSON 对象，不要 Markdown 代码块，不要解释。

${schemas}
${multiCaseHint}

通用硬约束（优先级最高）：
1. 你只负责读题、读图、结构化；不做计算、不写解题步骤、不给出结论数值。
2. 看不清、有歧义时，把问题写进 ambiguities；宁可不答，也不要猜。
3. 题目是电路图 → 用 kind=circuit；是单线图 / 开关接线图 → 用 kind=one-line；要求画相量图、画 E0 / I 轨迹或做电机定性分析 → 用 kind=phasor（没有具体数值时 mode=qualitative）；电力系统稳态题（多电压等级、等值电路、潮流、频率/电压调整）→ 用 kind=powerSystem，且首轮只还原原图、不计算；自动控制原理题（方框图、信号流图、传递函数、伯德图、奈奎斯特图、根轨迹、阶跃响应、零极点）→ 用 kind=control，并按 control 引擎规则选择 mode，同样只转写、不计算。
4. 输出必须是能被 JSON.parse 直接解析的对象，不要出现注释、尾逗号或额外文字。`;
}

function stripCodeFences(text) {
  return String(text || '')
    .replace(/^\s*```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();
}

/**
 * 修复模型常见 JSON 问题：LaTeX 单反斜杠、字符串内裸换行、尾逗号、输出截断。
 * 只做语法修复，不改动任何字段含义。
 */
function repairJsonText(text) {
  let out = '';
  let inString = false;
  let escaped = false;
  const stack = [];
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        if ('"\\/bfnrtu'.includes(ch)) out += ch;
        else out += `\\${ch}`; // LaTeX 的 \( \% 等补成合法转义
        escaped = false;
        continue;
      }
      if (ch === '\\') { out += ch; escaped = true; continue; }
      if (ch === '"') { inString = false; out += ch; continue; }
      if (ch === '\n') { out += '\\n'; continue; }
      if (ch === '\r') { out += '\\r'; continue; }
      if (ch === '\t') { out += '\\t'; continue; }
      out += ch;
      continue;
    }
    if (ch === '"') { inString = true; out += ch; continue; }
    if (ch === '{' || ch === '[') { stack.push(ch); out += ch; continue; }
    if (ch === '}' || ch === ']') { stack.pop(); out += ch; continue; }
    out += ch;
  }
  if (escaped) out += '\\';
  if (inString) out += '"';
  out = out.replace(/,\s*([}\]])/g, '$1');
  while (stack.length) out += stack.pop() === '{' ? '}' : ']';
  return out;
}

function parseIr(rawText) {
  const text = stripCodeFences(rawText);
  const start = text.indexOf('{');
  if (start < 0) throw new Error('模型没有返回 JSON 对象');
  const candidate = text.slice(start);
  const end = candidate.lastIndexOf('}');
  const attempts = [];
  if (end > 0) attempts.push(candidate.slice(0, end + 1));
  attempts.push(candidate);
  let lastError = null;
  for (const attempt of attempts) {
    try {
      const parsed = JSON.parse(attempt);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch (error) { lastError = error; }
    try {
      const parsed = JSON.parse(repairJsonText(attempt));
      if (parsed && typeof parsed === 'object') return parsed;
    } catch (error) { lastError = error; }
  }
  throw new Error(`JSON 格式错误或输出被截断（${lastError?.message || '未知'}）`);
}

function normalizeAmbiguities(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((item) => {
      const question = String(item?.question || '').trim().slice(0, 200);
      if (!question) return null;
      return {
        question,
        options: Array.isArray(item?.options) ? item.options.map((option) => String(option).slice(0, 60)).filter(Boolean).slice(0, 6) : [],
        about: String(item?.about || '').slice(0, 60),
      };
    })
    .filter(Boolean)
    .slice(0, 12);
}

function normalizeIr(plugin, ir) {
  const kind = String(ir?.kind || '').trim() || (plugin.engines || [])[0];
  if (!(plugin.engines || []).includes(kind)) {
    throw new Error(`模型返回的题目类型不受该插件支持：${kind || '空'}`);
  }
  const normalized = {
    ...ir,
    kind,
    ambiguities: normalizeAmbiguities(ir?.ambiguities),
  };
  if (kind === 'control') {
    // 形状层规范化：剥离结果字段、补默认参数；计算可行性交给 solve 阶段。
    // 多小题可能只给了 cases 而漏写顶层 mode，这里用第一个小题的 mode 兜底。
    if (!normalized.mode && Array.isArray(normalized.cases) && normalized.cases[0]?.mode) {
      normalized.mode = normalized.cases[0].mode;
    }
    const { normalizeControlIr } = require('../../shared/plugins/controlSolver.js');
    const ctrl = normalizeControlIr(normalized);
    // 多小题：仅保留带有效 tf 的 case；不足两个就退化为单题，避免误判。
    if (Array.isArray(ctrl.cases) && ctrl.cases.length) {
      const cases = ctrl.cases
        .map((item, index) => {
          const tf = item && typeof item.tf === 'object' ? item.tf : null;
          if (!tf) return null;
          return {
            label: String(item?.label || `(${index + 1})`).slice(0, 24),
            mode: String(item?.mode || ctrl.mode || 'bode').slice(0, 24),
            tf,
          };
        })
        .filter(Boolean);
      ctrl.cases = cases.length > 1 ? cases : undefined;
    }
    return ctrl;
  }
  if (kind === 'powerSystem') {
    // 新版识别结果直接给出完整电路图（components/ports/wires/waypoints），
    // nodes/elements 由它派生，保证编辑器与下游计算看到的是同一张图。
    if (ir?.circuit && typeof ir.circuit === 'object') {
      const graph = circuitModel.normalizeCircuit(ir.circuit).circuit;
      const derived = circuitModel.powerIrFromCircuit(graph, { ...normalized, phase: 'original' });
      // 模型给的坐标不可信（实测母线被竖放、元件飘在导线外），坐标一律按拓扑重排：
      // 脊线走直线、分支往下挂、元件骑在导线上。
      const laid = layoutModel.layoutPowerIr(derived, { gridSize: graph.gridSize });
      const rebuilt = circuitModel.circuitFromPowerIr({ ...laid, phase: 'original' });
      return {
        ...normalized,
        phase: 'original',
        parentId: null,
        nodes: laid.nodes,
        elements: laid.elements,
        circuit: rebuilt,
        gridSize: rebuilt.gridSize,
        layoutVersion: layoutModel.LAYOUT_VERSION,
        ask: Array.isArray(ir.ask) ? ir.ask.map((v) => String(v).slice(0, 300)).slice(0, 20) : [],
        bases: ir?.bases && typeof ir.bases === 'object' ? ir.bases : null,
        provenance: ir?.provenance && typeof ir.provenance === 'object' ? ir.provenance : null,
        result: undefined,
        steps: undefined,
      };
    }
    const number = (value, fallback = 0) => {
      const n = Number(value);
      return Number.isFinite(n) ? n : fallback;
    };
    const nodes = (Array.isArray(ir.nodes) ? ir.nodes : []).slice(0, 200).map((node) => ({
      ...node,
      id: String(node?.id || '').trim(),
      label: String(node?.label || '').trim(),
      x: number(node?.x, 0),
      y: number(node?.y, 0),
      // 节点标注固定在正上方，不沿用模型可能给偏/互相压叠的坐标
      labelX: number(node?.x, 0) - 24,
      labelY: number(node?.y, 0) - 20,
      port: Boolean(node?.port),
      orientation: node?.orientation === 'vertical' ? 'vertical' : 'horizontal',
    })).filter((node) => node.id);
    const elements = (Array.isArray(ir.elements) ? ir.elements : []).slice(0, 200).map((element) => ({
      ...element,
      id: String(element?.id || '').trim(),
      type: String(element?.type || '').trim(),
      params: element?.params && typeof element.params === 'object' ? element.params : {},
      x: number(element?.x, 0),
      y: number(element?.y, 0),
      labelX: element?.labelX === undefined ? undefined : number(element.labelX, 0),
      labelY: element?.labelY === undefined ? undefined : number(element.labelY, 0),
      confidence: Math.max(0, Math.min(1, number(element?.confidence, 0.85))),
      candidates: Array.isArray(element?.candidates) ? element.candidates.map((v) => String(v).slice(0, 40)).slice(0, 6) : [],
    })).filter((element) => element.id && element.type);

    // 坐标全部由拓扑决定：模型对「谁连着谁」判断得准，对「画在哪」经常给错。
    const laid = layoutModel.layoutPowerIr({ ...normalized, nodes, elements });
    // 新版编辑器以 components/ports/wires/waypoints 为权威结构；
    // nodes/elements 仍保留作为下游等量变换与表格的投影视图。
    const graph = circuitModel.circuitFromPowerIr({
      ...normalized,
      phase: 'original',
      nodes: laid.nodes,
      elements: laid.elements,
    });
    return {
      ...normalized,
      phase: 'original', // 模型无权产出变换后的图
      parentId: null,
      nodes: laid.nodes,
      elements: laid.elements,
      circuit: graph,
      gridSize: graph.gridSize,
      layoutVersion: layoutModel.LAYOUT_VERSION,
      ask: Array.isArray(ir.ask) ? ir.ask.map((v) => String(v).slice(0, 300)).slice(0, 20) : [],
      bases: ir?.bases && typeof ir.bases === 'object' ? ir.bases : null,
      provenance: ir?.provenance && typeof ir.provenance === 'object' ? ir.provenance : null,
      result: undefined,
      steps: undefined,
    };
  }
  return normalized;
}

function resolveChatSettings(settings, hasImages) {
  const aiService = require('../ai/index.js');
  const teacher = aiService.resolveRoleSettings(settings || {}, 'teacher');
  if (!hasImages) return { settings: teacher, warning: '' };
  if (aiService.isVisionCapableSettings(teacher)) return { settings: teacher, warning: '' };
  const vision = aiService.resolveRoleSettings(settings || {}, 'vision');
  if (vision?.apiKey && aiService.isVisionCapableSettings(vision)) {
    return { settings: vision, warning: '当前模型不能读图，本次已自动切换到「识图」模型。' };
  }
  return { settings: null, warning: '', error: '当前模型不能读图，且没有配置可用的「识图」模型。请到「设置 → AI 模型」配置识图角色后重试。' };
}

async function extract({ pluginId, text, images, settings } = {}) {
  const prepared = preparePluginForRun({ pluginId });
  if (!prepared.ok) return { success: false, code: prepared.code, error: prepared.error };
  const { plugin } = prepared;

  const imageList = dedupeImages(images);
  const question = String(text || '').trim();
  if (!question && !imageList.length) return { success: false, error: '请先贴入题干或上传题目图片' };

  const resolved = resolveChatSettings(settings, imageList.length > 0);
  if (resolved.error) return { success: false, error: resolved.error };

  const aiService = require('../ai/index.js');
  const assistantAgent = require('../assistantAgent.js');
  const messages = assistantAgent.attachImagesToMessages(
    [{ role: 'user', content: question || '请识别图片中的题目，并按约定输出结构化 JSON。' }],
    imageList,
  );

  // DeepSeek flash 等推理模型会先消耗大量 reasoning token；6000 时实测 content 被截断为空。
  const result = await aiService.chat(resolved.settings, messages, {
    system: buildExtractSystem(plugin),
    maxTokens: 16000,
  });
  if (!result?.success) return { success: false, error: `识别失败：${result?.error || '未知错误'}` };

  let ir = null;
  try {
    ir = normalizeIr(plugin, parseIr(result.content));
  } catch (error) {
    return { success: false, code: error?.code, error: `模型输出无法解析：${error.message}`, raw: String(result.content || '').slice(0, 1200) };
  }
  return {
    success: true,
    ir,
    warning: resolved.warning,
    model: resolved.settings.model || '',
    raw: String(result.content || '').slice(0, 4000),
  };
}

function solve({ pluginId, ir, ignoreAmbiguities = false, sweep } = {}) {
  const prepared = preparePluginForRun({ pluginId, kind: ir?.kind });
  if (!prepared.ok) return { success: false, code: prepared.code, error: prepared.error };
  const { plugin } = prepared;
  try {
    const engine = engineFor(plugin, String(ir?.kind || '').trim());
    const normalized = { ...ir, kind: engine.kind, ambiguities: normalizeAmbiguities(ir?.ambiguities) };
    const result = engine.solve(normalized, { ignoreAmbiguities, sweep });
    return { success: true, kind: engine.kind, result };
  } catch (error) {
    return { success: false, error: error?.message || String(error) };
  }
}

function explainPayload(ir, result) {
  if (ir && ir.kind === 'control') {
    const controlPayload = {
      ir: { kind: ir.kind, mode: ir.mode, title: ir.title, ask: ir.ask, ambiguities: ir.ambiguities },
      result: result?.ok === false
        ? { ok: false, code: result?.code, errors: result?.errors || [] }
        : {
          ok: true,
          mode: result?.mode,
          approx: Boolean(result?.approx),
          delayApprox: result?.delayApprox || null,
          summary: result?.summary || [],
          steps: (result?.steps || []).map((step) => ({ title: step.title, detail: step.detail, formula: step.formula, value: step.value })),
          assumptions: result?.assumptions || [],
          warnings: result?.warnings || [],
          transferFunction: result?.transferFunction || null,
          margins: result?.margins || null,
          winding: result?.winding || null,
          P: result?.P || null,
          stability: result?.stability || null,
          metrics: result?.metrics || null,
          criticalGain: result?.criticalGain === undefined ? null : result.criticalGain,
        },
    };
    return JSON.stringify(controlPayload, null, 1).slice(0, 20000);
  }
  if (ir && ir.kind === 'math') {
    const mathPayload = {
      ir: {
        kind: ir.kind,
        mode: ir.mode,
        var: ir.var,
        expr: ir.expr,
        domain: ir.domain,
        params: ir.params,
        targets: ir.targets,
        ambiguities: ir.ambiguities,
      },
      result: result?.ok === false
        ? { ok: false, code: result?.code, errors: result?.errors || [] }
        : {
          ok: true,
          mode: result?.mode,
          approx: Boolean(result?.approx),
          summary: result?.summary || [],
          steps: (result?.steps || []).map((step) => (typeof step === 'string'
            ? step
            : { title: step.title, detail: step.detail, formula: step.formula, value: step.value })),
          assumptions: result?.assumptions || [],
          warnings: result?.warnings || [],
          digits: result?.digits || null,
          diagram: result?.diagram
            ? {
              viewport: result.diagram.viewport,
              objects: (result.diagram.objects || []).map((object) => ({
                id: object.id,
                kind: object.kind,
                label: object.label || '',
              })),
            }
            : null,
        },
    };
    return JSON.stringify(mathPayload, null, 1).slice(0, 20000);
  }
  const trimmed = {
    ir,
    result: result?.ok === false
      ? { ok: false, errors: result?.errors || [] }
      : {
        ok: true,
        qualitative: Boolean(result?.qualitative),
        scenarioLabel: result?.scenarioLabel || '',
        port: result?.port || null,
        nodeVoltages: result?.nodeVoltages || [],
        elements: result?.elements || [],
        steps: (result?.steps || []).map((step) => ({ title: step.title, detail: step.detail, value: step.value, formula: step.formula })),
        buses: result?.buses || [],
        branches: result?.branches || [],
        loads: result?.loads || [],
        phasors: result?.phasors || [],
        reference: result?.reference || null,
        unverified: Boolean(result?.unverified),
        notice: result?.notice || '',
        summary: result?.summary || [],
        assumptions: result?.assumptions || [],
      },
  };
  return JSON.stringify(trimmed, null, 1).slice(0, 20000);
}

async function explain({ pluginId, ir, result, question, settings, figures, subjectId } = {}) {
  const prepared = preparePluginForRun({ pluginId, kind: ir?.kind });
  if (!prepared.ok) return { success: false, code: prepared.code, error: prepared.error };
  const { plugin } = prepared;

  const resolved = resolveChatSettings(settings, false);
  if (resolved.error) return { success: false, error: resolved.error };

  const system = `${plugin.prompts.explain}

你要把这道题写成一份「讲得懂、愿意读」的解题讲义：像老师带着学生一步步过题，有来龙去脉，而不是干巴巴的结论清单。

写作要求（按这个顺序组织）：
1. 引入：用一两句话点出这道题在考什么、为什么要这么做，给一个直观的抓手（可用生活化或图像化的直觉帮助理解，但不得引入题目和计算结果以外的数据）。
2. 思路与直觉：先讲整体解题框架——每一步在干什么、为什么这么做，再落到公式和计算。
3. 分步推导：紧贴「计算结果」里的步骤和数值，讲清每一步「为什么这样做、怎么算、得到什么」，承上启下。
4. 易错点：单独点出这类题最容易踩的坑（符号、单位、稳定性判据、近似条件、边界情况等），提醒学生别错。
5. 小结：最后用 2-3 句话回扣结论，说明这道题教会了什么。
6. 排版：用适量的小标题（## / ###）、要点列表和加粗来分层；段落短、语气口语化一些，避免大段公式堆砌。公式用 $...$ 或 $$...$$ 的 LaTeX 写法。

硬约束（最高优先级，任何情况下不得违反）：
- 所有数值只能引用「计算结果」里已经出现的值；不得改写、不得重新计算、不得补充结果里没有的数值。
- 如果结果有假设、待确认项或不支持的部分，必须在讲义里明确指出，不要掩盖。
- 不要输出 <action> 块，不要编造题目里没有的条件。
- 全程用中文写作。`;

  // 教材上下文接线：让讲义对齐本学科教材的术语、符号、章节、例题与插图。
  // 仅当传入 subjectId 且该科目已绑定教材 / 已生成知识清单时才有内容；
  // 取不到（未绑定科目、教材未就绪、清单未生成）或构建报错时保持原有行为（纯计算讲解）。
  let subjectBlock = '';
  if (subjectId) {
    try {
      const { buildSubjectBlock } = require('../subjectContext.js');
      const built = buildSubjectBlock(String(subjectId), {
        messages: [{ role: 'user', content: String(question || '') }],
      });
      if (built?.text) {
        subjectBlock = `

【教材上下文（来自本学科教材，务必优先对齐）】
以下是本学科教材里与本题目相关的知识清单、教材原文与插图目录。请用它来对齐讲义：
- 术语、符号、章节名称一律采用教材里的写法，不要另起叫法。
- 讲解的切入点、推导思路与易错点，尽量贴合教材对本考点的讲法。
- 需要配图时优先引用「教材插图目录」里给出的原图，原样使用其中的 Markdown。
- 注意：概念与写法可以对齐教材，但所有数值、计算步骤和结论仍以【结构化中间结果与计算结果】为准，不得用教材里的数字覆盖本题结果。

${built.text}`;
      }
    } catch (error) {
      console.warn('[PluginExplain] 教材上下文构建失败:', error?.message || error);
    }
  }

  // 讲义模式：把可用图以锚点形式交给模型，模型在需要展示某张图的位置写 [[fig:id]]，
  // 渲染端会把已确认的图就地插入。未传 figures 时行为与旧版完全一致。
  let systemWithFigures = `${system}${subjectBlock}`;
  const figureList = (Array.isArray(figures) ? figures : [])
    .filter((item) => item && item.id)
    .map((item) => `[[fig:${String(item.id)}]]｜${String(item.title || '').slice(0, 60)}`);
  if (figureList.length) {
    systemWithFigures += `

【讲义插图】这份讲解会作为图文讲义排给学生看。凡是需要展示某张图的位置，请单独占一行写出对应锚点（渲染时会把该图就地插入到这一行），不要用“如上图 / 见图 X”之类的文字代替。可用锚点如下，只能使用这些：
${figureList.join('\n')}
没有合适图的位置不要写锚点。`;
  }

  const content = `【题目】
${String(question || '（用户未补充题干，按结构化结果讲解）').slice(0, 4000)}

【结构化中间结果与计算结果（以此为准）】
${explainPayload(ir, result)}`;

  const aiService = require('../ai/index.js');
  const reply = await aiService.chat(resolved.settings, [{ role: 'user', content }], {
    system: systemWithFigures,
    maxTokens: 6000,
  });
  if (!reply?.success) return { success: false, error: `讲解生成失败：${reply?.error || '未知错误'}` };
  return { success: true, text: String(reply.content || '').trim(), model: resolved.settings.model || '' };
}

/* ------------------------------------------------------------ 相量图答疑 */

function assistContext({ question, ir, result }) {
  if (ir && ir.kind === 'control') {
    const payload = {
      question: String(question || '').slice(0, 2000),
      mode: ir.mode,
      title: ir.title || '',
      summary: (result?.summary || []).slice(0, 10),
      steps: (result?.steps || []).slice(0, 10).map((step) => ({ title: step.title, value: step.value })),
      transferFunction: result?.transferFunction?.display || '',
      margins: result?.margins || null,
      stability: result?.stability || null,
      metrics: result?.metrics || null,
      warnings: (result?.warnings || []).slice(0, 8),
      approx: Boolean(result?.approx),
    };
    return JSON.stringify(payload, null, 1).slice(0, 12000);
  }
  const phasors = (Array.isArray(result?.phasors) ? result.phasors : Array.isArray(ir?.phasors) ? ir.phasors : [])
    .map((item) => `${item?.label || ''}：${item?.magnitude ?? ''}${item?.unit || ''} ∠${item?.angle ?? ''}°${item?.dashed ? '（调节前，虚线）' : ''}`)
    .filter((line) => line.length > 3)
    .slice(0, 20);
  const payload = {
    question: String(question || '').slice(0, 2000),
    scenarioLabel: result?.scenarioLabel || '',
    qualitative: Boolean(result?.qualitative),
    normalized: Boolean(result?.normalized),
    summary: (result?.summary || []).slice(0, 10),
    phasors,
    guides: (result?.guides || []).map((guide) => String(guide?.label || guide?.type || '')).filter(Boolean).slice(0, 8),
    notice: result?.notice || '',
  };
  return JSON.stringify(payload, null, 1).slice(0, 12000);
}

function sanitizeAdditions(raw) {
  const list = Array.isArray(raw?.phasors) ? raw.phasors : [];
  const phasors = list.map((item, index) => {
    const quantity = String(item?.quantity || '').toLowerCase() === 'current' ? 'current' : 'voltage';
    const magnitude = Number(item?.magnitude);
    const angle = Number(item?.angle);
    const label = String(item?.label || '').trim().slice(0, 20);
    if (!label || !Number.isFinite(magnitude) || !Number.isFinite(angle)) return null;
    if (magnitude <= 0 || magnitude > 3) return null;
    return {
      id: `AI${index + 1}`,
      label,
      quantity,
      magnitude: Math.round(magnitude * 1000) / 1000,
      unit: '',
      angle: Math.round(angle * 10) / 10,
      real: Math.round(magnitude * Math.cos((angle * Math.PI) / 180) * 1000) / 1000,
      imag: Math.round(magnitude * Math.sin((angle * Math.PI) / 180) * 1000) / 1000,
      source: 'assistant',
      verified: false,
      dashed: true,
    };
  }).filter(Boolean).slice(0, 6);

  const guideList = Array.isArray(raw?.guides) ? raw.guides : [];
  const guides = guideList.map((guide) => {
    const type = String(guide?.type || '').trim();
    const label = String(guide?.label || '').trim().slice(0, 80);
    if (!['vline', 'hline', 'circle'].includes(type)) return null;
    if (type === 'vline') {
      const x = Number(guide?.x);
      if (!Number.isFinite(x)) return null;
      return { type, x: Math.round(x * 1000) / 1000, label, source: 'assistant' };
    }
    if (type === 'hline') {
      const y = Number(guide?.y);
      if (!Number.isFinite(y)) return null;
      return { type, y: Math.round(y * 1000) / 1000, label, source: 'assistant' };
    }
    const cx = Number(guide?.cx);
    const cy = Number(guide?.cy);
    const r = Number(guide?.r);
    if (![cx, cy, r].every(Number.isFinite) || r <= 0) return null;
    return { type, cx, cy, r: Math.round(r * 1000) / 1000, label, source: 'assistant' };
  }).filter(Boolean).slice(0, 4);

  const notes = (Array.isArray(raw?.notes) ? raw.notes : [])
    .map((note) => String(note || '').trim().slice(0, 100))
    .filter(Boolean)
    .slice(0, 4);

  return { phasors, guides, notes };
}

async function assist({ pluginId, question, message, history, ir, result, settings } = {}) {
  const prepared = preparePluginForRun({ pluginId, kind: ir?.kind });
  if (!prepared.ok) return { success: false, code: prepared.code, error: prepared.error };
  const { plugin } = prepared;

  const ask = String(message || '').trim();
  if (!ask) return { success: false, error: '请输入要追问的内容' };

  const resolved = resolveChatSettings(settings, false);
  if (resolved.error) return { success: false, error: resolved.error };

  const isControl = ir?.kind === 'control';
  const system = isControl
    ? `你是自动控制原理的答疑助手，正在配合理科分析插件「${plugin.name}」讲解一张已经画好的控制系统图形。
用户会在看完图后追问，例如「为什么相位裕度是负的」「分离点怎么判断」「K 增大后根怎么走」。

硬约束（最高优先级）：
1. 以给定的「当前图与分析结果」为准，不得改写其中已有的数值 / 结论，也不得与图上的曲线或符号矛盾。
2. 所有数值只能引用结果里已经出现的值；不得重新计算、不得补充结果里没有的数值。
3. 只回答概念关系、判断依据与趋势，用中文，可少量使用 LaTeX（$...$）。回答控制在 300 字以内，先直接回答，再补充一句依据。
4. 如果结果标注了「近似」（approx 或 Padé），必须明确指出近似的适用范围。
5. 只输出一个 JSON 对象：{"answer":"..."}，不要 Markdown 代码块，不要解释 JSON 之外的内容。`
    : `你是电机学 / 电路相量图的答疑助手，正在配合理科分析插件「${plugin.name}」讲解一张已经画好的相量图。
用户会在看完图后就相量之间的关系追问，例如「电枢电流与励磁电流是什么关系」「增大有功时其他量怎么动」。

硬约束（最高优先级）：
1. 以给定的「当前图与分析结果」为准，不得改写其中已有的数值 / 结论，也不得与图上的相量关系矛盾。
2. 只回答概念关系与变化趋势，用中文，可少量使用 LaTeX（$...$）。回答控制在 300 字以内，先直接回答问题，再补充一句依据。
3. 如需在图上补充显示关系，可以在 additions 里给出：
   - phasors：示意相量，label 用相量名（如「İ_f」「ΔE₀」），quantity 是 voltage 或 current，magnitude 用 0.05–3 的归一化相对值（U 基准 = 1），angle 用角度；这些只作示意，不要写成题目数值。
   - guides：补充轨迹，type 是 vline（需 x）/ hline（需 y）/ circle（需 cx、cy、r），坐标与相量图同一套归一化坐标。
   - notes：一句图外标注，最多 4 条，每条不超过 60 字。
4. 不需要补充图形时，additions 里三个数组都返回空数组。不要为了显得完整而硬加。
5. 只输出一个 JSON 对象，不要 Markdown 代码块、不要解释 JSON 之外的内容：
{"answer":"...","additions":{"phasors":[],"guides":[],"notes":[]}}`;

  const recent = (Array.isArray(history) ? history : [])
    .filter((item) => item?.role === 'user' || item?.role === 'assistant')
    .slice(-6)
    .map((item) => ({ role: item.role, content: String(item.content || '').slice(0, 1200) }));

  const content = `【当前图与分析结果（以此为准）】
${assistContext({ question, ir, result })}

【用户追问】
${ask}`;

  const aiService = require('../ai/index.js');
  const reply = await aiService.complete(resolved.settings, {
    system,
    messages: [...recent, { role: 'user', content }],
    maxTokens: 1200,
  });
  if (!reply?.success) return { success: false, error: `答疑失败：${reply?.error || '未知错误'}` };

  let parsed = null;
  try {
    parsed = aiService.parseAIJson(reply.content);
  } catch {
    // 模型没按 JSON 返回时，至少把正文当答案，不让用户这一问白花
    const text = stripCodeFences(reply.content);
    if (!text) return { success: false, error: '答疑没有返回内容' };
    return { success: true, answer: text.slice(0, 4000), additions: { phasors: [], guides: [], notes: [] }, model: resolved.settings.model || '' };
  }

  const answer = String(parsed?.answer || '').trim();
  if (!answer) return { success: false, error: '答疑没有返回有效回答' };
  return {
    success: true,
    answer: answer.slice(0, 4000),
    additions: isControl ? { phasors: [], guides: [], notes: [] } : sanitizeAdditions(parsed?.additions),
    model: resolved.settings.model || '',
  };
}

/**
 * 电力系统等量变换：只处理用户确认后的原题图，原件不落库修改。
 */
function transform({ pluginId, ir, options } = {}) {
  const prepared = preparePluginForRun({ pluginId, kind: 'powerSystem' });
  if (!prepared.ok) return { success: false, code: prepared.code, error: prepared.error };
  try {
    const result = powerTransforms.transform(ir, options || {});
    if (!result?.ok) {
      return { success: false, error: (result?.errors || []).join('；') || '等量变换失败' };
    }
    return { success: true, result };
  } catch (error) {
    return { success: false, error: error?.message || String(error) };
  }
}

/**
 * 电力系统：用户确认原图后，由模型按 ask 做等效变换并解题。
 * 本地纯函数先给出基准/标幺数值，作为不可违背的约束一并送入模型。
 */
async function solvePower({ pluginId, ir, question, options, settings } = {}) {
  if (!ir || ir.kind !== 'powerSystem') {
    return { success: false, code: 'E_PLUGIN_KIND_UNSUPPORTED', error: '请先确认电力系统原题图' };
  }
  const prepared = preparePluginForRun({ pluginId, kind: 'powerSystem' });
  if (!prepared.ok) return { success: false, code: prepared.code, error: prepared.error };
  const { plugin } = prepared;

  // 第一优先：本地潮流。辐射网 + 题目给了某点电压，数值完全可以确定，
  // 不需要模型参与，也就不会出现「模型自己算出一套数」的跳步答案。
  const local = powerSolutionEngine.solveLocally(ir, options || {});
  if (local.ok) {
    const { solution, flow } = local;
    return {
      success: true,
      result: {
        ok: true,
        kind: 'powerSolution',
        answer: solution.answer,
        powerSolution: solution,
        steps: solution.steps,
        metrics: solution.metrics || [],
        transformedIr: solution.finalIr,
        summary: [
          `本地潮流计算 ${solution.steps.length} 步（辐射网逐段推算）`,
          `电源母线电压 ${flow.source.U.toFixed(2)} kV`,
        ],
        assumptions: solution.assumptions,
        notice: '全部数值由本地潮流函数计算，模型未参与任何数值。',
      },
      model: 'local:powerFlow',
      raw: '',
    };
  }

  const aiService = require('../ai/index.js');
  const resolved = resolveChatSettings(settings || {}, false);
  if (resolved.error) return { success: false, error: resolved.error };

  // 教材习题 2-19 这类题目要求精确 / 近似两套，两套本地数值都算好交给模型，
  // 让它按教材规则分别引用，而不是只给工作台当前选中的那一套。
  const modes = ['exact', 'approx'];
  const localByMode = {};
  const localStepSets = {};
  modes.forEach((mode) => {
    const run = powerTransforms.transform(ir, { ...(options || {}), mode });
    localStepSets[mode] = run.ok ? (run.steps || []) : [];
    localByMode[mode] = run.ok ? {
      summary: run.summary,
      base: run.base,
      steps: (run.steps || []).map((step) => ({ title: step.title, formula: step.formula, value: step.value })),
      assumptions: run.assumptions,
    } : { error: (run.errors || []).join('；') || '本地换算未得到有效参数' };
  });
  // 模型只输出文字步骤，图由本地这套步骤提供；选精确/近似决定用哪套图。
  const chosenSteps = localStepSets[options?.mode === 'exact' ? 'exact' : 'approx'] || [];
  const constraints = {
    exact: localByMode.exact,
    approx: localByMode.approx,
    averageVoltageKV: { 3: 3.15, 6: 6.3, 10: 10.5, 15: 15.75, 35: 37, 110: 115, 220: 230, 330: 345, 500: 525 },
    note: 'exact 用实际额定电压与额定变比、保留电阻与励磁支路；approx 用平均额定电压、忽略电阻与对地导纳。两套数值都是本地算好的事实，直接引用，不要混用。',
  };

  const payload = {
    question: String(question || '').slice(0, 4000),
    ask: Array.isArray(ir.ask) ? ir.ask : [],
    confirmedIr: {
      nodes: ir.nodes || [], elements: ir.elements || [], bases: ir.bases || null, given: ir.given || [],
    },
    localConstraints: constraints,
    // 供 diagramRef 引用的本地步骤图清单（只给标题与数值，不传完整电路，控制输入体积）
    localSteps: chosenSteps.map((step, index) => ({ index, title: step.title, value: step.value })),
    representation: options?.representation === 'multi' ? 'multi' : 'single',
  };
  const messages = [{
    role: 'user',
    content: `以下是用户已人工校对并确认的电力系统原题图和题目要求。请按约定 JSON 完成等效变换并解题。
用户选择的等值电路表示：${options?.representation === 'multi' ? '对应于多个电压等级的 Π 形等值电路（变压器用 Π 形三支路，参数不必归算）' : '归算到单一（基本）电压级的等值电路（变压器用归算到一侧的 Γ 形）'}。若题目要求与此不符，以题目要求为准。\n\n${JSON.stringify(payload, null, 1).slice(0, 32000)}`,
  }];

  const result = await aiService.chat(resolved.settings, messages, {
    system: `${powerSolutionEngine.describeSchema()}\n\n使用中文；公式用行内 LaTeX；answer 必须直接回答 ask 里的每一个问题。`,
    maxTokens: 20000,
  });
  if (!result?.success) return { success: false, error: `AI 解题失败：${result?.error || '未知错误'}` };

  let raw = null;
  try {
    raw = powerSolutionEngine.normalizeSolution(parseIr(result.content), ir, chosenSteps);
  } catch (error) {
    return { success: false, error: `AI 解题结果无法解析：${error.message}`, raw: String(result.content || '').slice(0, 4000) };
  }
  if (!raw.answer && !raw.steps.length) {
    return { success: false, error: 'AI 没有给出可用的解答，请重试或补充说明题目要求。', raw: String(result.content || '').slice(0, 1200) };
  }

  return {
    success: true,
    result: {
      ok: true,
      kind: 'powerSolution',
      answer: raw.answer,
      powerSolution: raw,
      steps: raw.steps.map((step) => ({ ...step, diagram: step.diagram })),
      transformedIr: raw.finalIr,
      summary: [
        `按题目要求完成 ${raw.steps.length} 步等效变换`,
      ].filter(Boolean),
      assumptions: [
        ...(localByMode.exact.assumptions || []),
        ...(localByMode.approx.assumptions || []),
        ...raw.assumptions,
      ],
      notice: '数值约束来自本地基准换算；模型只负责按题目要求组织等效变换步骤与回答。',
    },
    model: resolved.settings.model || '',
    raw: String(result.content || '').slice(0, 4000),
  };
}

module.exports = {
  attach,
  initForTest,
  builtinRoot,
  userRoot,
  bundledSourceRoot,
  legacyUserRoot,
  pluginRoot,
  getDataStore,
  scanAll,
  getRootInfo,
  listPlugins,
  getDetail,
  setEnabled,
  allowThirdParty,
  forSubject,
  buildChatPluginPrompt,
  importFromFile,
  removePlugin,
  inspectRemoval,
  restorePlugin,
  listDeletedPlugins,
  purgeDeletedRecord,
  restoreDeletedRecord,
  seedBundled,
  ensureBundledPlugin,
  bundledStatus,
  updateBundled,
  repoList,
  checkPluginUpdates,
  installFromRepo,
  installLocalPackage,
  autoImportPlugins,
  migrationPlan: () => migrationApi().plan(),
  migratePlugins: (options) => migrationApi().migrate(options),
  migrationLast: () => migrationApi().last(),
  migrationRollback: (options) => migrationApi().rollback(options),
  pluginEngines: (id) => {
    const found = findPlugin(id);
    return found ? (found.plugin.engines || []).slice() : [];
  },
  extract,
  solve,
  transform,
  solvePower,
  normalizeIr,
  parseIr,
  repairJsonText,
  explain,
  assist,
  // 统一 AI 工作台编排入口（惰性 require orchestrator，避免加载期循环依赖）
  orchestrate: (payload) => require('./orchestrator.js').runPipeline(payload || {}),
  classifyProblem: (payload) => require('./orchestrator.js').classifyProblem(payload || {}),
  buildPlan: (payload) => require('./orchestrator.js').buildPlan(payload || {}),
  listCapabilities: (subjectId) => require('./capabilities.js').listCapabilities(subjectId),
  ENGINES,
  ENGINE_IDS,
  ANALYSIS_VERSION,
};
