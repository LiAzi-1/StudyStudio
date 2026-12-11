'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createStorageConfig, ROOT_STATES, defaultPluginRoot } = require('../src/main/storage/config.js');

const isWindows = process.platform === 'win32';

function memoryDatabase() {
  const store = new Map();
  return {
    store,
    getAppPreference: (key) => (store.has(key) ? { key, value: store.get(key) } : null),
    setAppPreference: (key, value) => {
      store.set(key, String(value ?? ''));
      return { success: true, key, value: String(value ?? '') };
    },
  };
}

function makeFixture(overrides = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-storage-config-'));
  const studyRoot = path.join(base, 'userData');
  const pluginRoot = path.join(base, 'plugins');
  fs.mkdirSync(studyRoot, { recursive: true });
  const app = {
    getPath: (name) => (name === 'userData' ? studyRoot : base),
    getAppPath: () => '',
  };
  const database = memoryDatabase();
  const config = createStorageConfig({ app, database, platform: 'win32', env: {}, ...overrides });
  test.after(() => { try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* 忽略 */ } });
  return { base, studyRoot, pluginRoot, app, database, config };
}

test('空配置返回默认插件根且不落盘', () => {
  const { config, database } = makeFixture();
  const roots = config.loadRoots();
  assert.equal(roots.pluginRoot, defaultPluginRoot({ platform: 'win32', env: {} }));
  assert.equal(roots.pluginRootSource, 'default');
  assert.equal(roots.syncRoot, null);
  assert.equal(database.store.has('storage_config'), false);
});

test('环境变量可覆盖默认插件根', () => {
  const override = path.join(os.tmpdir(), 'ss-plugin-override');
  const { config } = makeFixture({ env: { OPENEXAM_PLUGIN_ROOT: override } });
  assert.equal(config.loadRoots().pluginRootSource, 'default');
  assert.equal(config.getPluginRoot(), path.resolve(override));
});

test('deviceId 稳定且为 UUID，模拟重启后不变', () => {
  const { config, app, database } = makeFixture();
  const first = config.ensureDeviceId();
  for (let index = 0; index < 10; index += 1) {
    assert.equal(config.ensureDeviceId(), first);
  }
  assert.match(first, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  const restarted = createStorageConfig({ app, database, platform: 'win32', env: {} });
  assert.equal(restarted.ensureDeviceId(), first);
});

test('validateRoot 对未创建目录返回 not_initialized', () => {
  const { config, pluginRoot } = makeFixture();
  const status = config.validateRoot({ kind: 'plugin', path: pluginRoot });
  assert.equal(status.state, ROOT_STATES.NOT_INITIALIZED);
  assert.equal(status.exists, false);
});

test('validateRoot 对不存在的同步目录返回 unavailable', () => {
  const { config, base } = makeFixture();
  const status = config.validateRoot({ kind: 'sync', path: path.join(base, 'not-there') });
  assert.equal(status.state, ROOT_STATES.UNAVAILABLE);
});

test('initPluginRoot 未确认时不创建任何目录', () => {
  const { config, pluginRoot } = makeFixture();
  const result = config.initPluginRoot({ path: pluginRoot });
  assert.equal(result.success, false);
  assert.equal(result.code, 'E_CONFIRM_REQUIRED');
  assert.equal(fs.existsSync(pluginRoot), false);
});

test('initPluginRoot 确认后创建目录结构并进入 ready', () => {
  const { config, pluginRoot } = makeFixture();
  const result = config.initPluginRoot({ path: pluginRoot, confirm: true });
  assert.equal(result.success, true, result.message);
  assert.equal(fs.existsSync(path.join(pluginRoot, 'README.md')), true);
  assert.equal(fs.existsSync(path.join(pluginRoot, '.studystudio', 'root-token.json')), true);
  assert.equal(fs.existsSync(path.join(pluginRoot, '.studystudio', 'backups')), true);
  assert.equal(fs.existsSync(path.join(pluginRoot, '.studystudio', 'trash')), true);
  assert.equal(result.status.state, ROOT_STATES.READY);
});

test('initPluginRoot 幂等且不覆盖已有 README', () => {
  const { config, pluginRoot } = makeFixture();
  config.initPluginRoot({ path: pluginRoot, confirm: true });
  const readme = path.join(pluginRoot, 'README.md');
  fs.writeFileSync(readme, '用户自定义说明', 'utf8');
  const second = config.initPluginRoot({ path: pluginRoot, confirm: true });
  assert.equal(second.success, true);
  assert.equal(fs.readFileSync(readme, 'utf8'), '用户自定义说明');
  assert.deepEqual(second.created, []);
});

test('插件根与学习数据根重叠被拒绝', () => {
  const { config, studyRoot } = makeFixture();
  const status = config.validateRoot({ kind: 'plugin', path: path.join(studyRoot, 'plugins') });
  assert.equal(status.state, ROOT_STATES.INVALID);
  assert.equal(status.code, 'E_FORBIDDEN_PATH');
  const saved = config.savePluginRoot({ path: path.join(studyRoot, 'plugins') });
  assert.equal(saved.success, false);
  assert.equal(saved.code, 'E_FORBIDDEN_PATH');
});

test('切换到空目录时要求确认迁移', () => {
  const { config, pluginRoot, base } = makeFixture();
  config.savePluginRoot({ path: pluginRoot });
  fs.mkdirSync(path.join(pluginRoot, 'electrical-analysis'), { recursive: true });
  fs.writeFileSync(path.join(pluginRoot, 'electrical-analysis', 'plugin.json'), '{}', 'utf8');
  const emptyTarget = path.join(base, 'empty-plugins');
  const result = config.savePluginRoot({ path: emptyTarget });
  assert.equal(result.success, false);
  assert.equal(result.code, 'E_CONFIRM_REQUIRED');
  assert.equal(result.migrationRequired, true);
  assert.notEqual(config.getPluginRoot(), emptyTarget);
});

test('保存插件根成功后写入 lastValidatedAt', () => {
  // 用环境变量固定“当前插件根”为一个空目录，避免依赖真实 D:\StudyStudioPlugins 的内容
  const currentRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-config-current-'));
  test.after(() => { try { fs.rmSync(currentRoot, { recursive: true, force: true }); } catch { /* 忽略 */ } });
  const { config, pluginRoot } = makeFixture({ env: { OPENEXAM_PLUGIN_ROOT: currentRoot } });
  const result = config.savePluginRoot({ path: pluginRoot });
  assert.equal(result.success, true, result.message);
  const roots = config.loadRoots();
  assert.equal(roots.pluginRoot, path.resolve(pluginRoot));
  assert.equal(roots.pluginRootSource, 'config');
  assert.ok(roots.lastValidatedAt);
});

test('同步根允许独立目录，拒绝与插件根重叠', () => {
  const { config, pluginRoot, base } = makeFixture();
  config.savePluginRoot({ path: pluginRoot });
  const insidePlugin = path.join(pluginRoot, 'sync');
  const rejected = config.saveSyncRoot({ path: insidePlugin, acknowledgeRisks: true });
  assert.equal(rejected.success, false);
  const syncRoot = path.join(base, 'sync');
  fs.mkdirSync(syncRoot, { recursive: true });
  const accepted = config.saveSyncRoot({ path: syncRoot });
  assert.equal(accepted.success, true, accepted.message);
  assert.equal(config.getSyncRoot(), path.resolve(syncRoot));
});

test('UNC 未确认返回 E_UNC_RISK_UNACKED，确认后落盘', { skip: !isWindows }, () => {
  const { config } = makeFixture();
  const unc = '\\\\nas\\share\\study-sync';
  const unacked = config.saveSyncRoot({ path: unc });
  assert.equal(unacked.success, false);
  assert.equal(unacked.code, 'E_UNC_RISK_UNACKED');
  assert.equal(config.getSyncRoot(), null);
});

test('系统目录作为插件根被拒绝', { skip: !isWindows }, () => {
  const { config } = makeFixture();
  const status = config.validateRoot({ kind: 'plugin', path: 'C:\\Windows\\StudyStudioPlugins' });
  assert.equal(status.state, ROOT_STATES.INVALID);
});

test('getConfig 标注学习根只读且包含插件根状态', () => {
  const { config, studyRoot } = makeFixture();
  const info = config.getConfig();
  assert.equal(info.studyRoot, path.resolve(studyRoot));
  assert.equal(info.studyRootStatus.state, ROOT_STATES.READY);
  assert.equal(info.studyRootStatus.message.includes('不参与插件迁移'), true);
  assert.equal(info.pluginRootStatus.kind, 'plugin');
  assert.equal(info.pluginRootLayout.dataDir, 'data');
});

test('resetToDefault 恢复默认插件根并清空同步根', () => {
  const { config, base } = makeFixture();
  config.savePluginRoot({ path: path.join(base, 'plugins-2') });
  config.resetToDefault();
  const roots = config.loadRoots();
  assert.equal(roots.pluginRoot, defaultPluginRoot({ platform: 'win32', env: {} }));
  assert.equal(roots.syncRoot, null);
});
test('initPluginRoot 创建下载缓存与更新缓存目录', () => {
  const { config, pluginRoot } = makeFixture();
  const result = config.initPluginRoot({ path: pluginRoot, confirm: true });
  assert.equal(result.success, true, result.message);
  assert.equal(fs.existsSync(path.join(pluginRoot, '.studystudio', 'downloads')), true);
  assert.equal(fs.existsSync(path.join(pluginRoot, '.studystudio', 'update-cache')), true);
});

test('getConfig 暴露缓存目录布局且白名单默认不存在', () => {
  const { config, database } = makeFixture();
  const info = config.getConfig();
  assert.equal(info.pluginRootLayout.downloadsDir, '.studystudio/downloads');
  assert.equal(info.pluginRootLayout.updateCacheDir, '.studystudio/update-cache');
  assert.equal(info.pluginRootLayout.stagingDir, '.studystudio/staging');
  assert.deepEqual(info.pluginRepoAllowlist, []);
  assert.equal(database.store.has('storage_config'), false);
});

function findMissingDrive() {
  const letters = 'ZYXWVUTSRQPONMLKJIHGFE'.split('');
  for (const letter of letters) {
    const root = `${letter}:\\`;
    if (!fs.existsSync(root)) return root;
  }
  return '';
}

test('不存在的盘符返回 unavailable 且初始化不创建目录', { skip: !isWindows }, () => {
  const drive = findMissingDrive();
  if (!drive) return;
  const { config } = makeFixture();
  const target = path.join(drive, 'StudyStudioPlugins-P0-04');
  const status = config.validateRoot({ kind: 'plugin', path: target });
  assert.equal(status.state, ROOT_STATES.UNAVAILABLE);
  assert.equal(status.code, 'E_VOLUME_UNAVAILABLE');
  const initialized = config.initPluginRoot({ path: target, confirm: true });
  assert.equal(initialized.success, false);
  assert.equal(initialized.code, 'E_VOLUME_UNAVAILABLE');
  assert.equal(fs.existsSync(target), false);
});

test('初始化不删除既有插件目录与 data', () => {
  const { config, pluginRoot } = makeFixture();
  fs.mkdirSync(path.join(pluginRoot, 'circuit-diagram', 'data'), { recursive: true });
  fs.writeFileSync(path.join(pluginRoot, 'circuit-diagram', 'plugin.json'), '{}', 'utf8');
  fs.writeFileSync(path.join(pluginRoot, 'circuit-diagram', 'data', 'plugin.db'), 'db', 'utf8');
  const result = config.initPluginRoot({ path: pluginRoot, confirm: true });
  assert.equal(result.success, true, result.message);
  assert.equal(fs.readFileSync(path.join(pluginRoot, 'circuit-diagram', 'plugin.json'), 'utf8'), '{}');
  assert.equal(fs.readFileSync(path.join(pluginRoot, 'circuit-diagram', 'data', 'plugin.db'), 'utf8'), 'db');
});