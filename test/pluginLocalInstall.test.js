'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const registry = require('../src/main/plugins/index.js');

const PACKAGE_ROOT = path.join(__dirname, '..', 'plugin-packages');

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

function makeFixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-plugin-local-install-'));
  const pluginRoot = path.join(base, 'plugins');
  const builtinRoot = path.join(base, 'bundled');
  const legacyRoot = path.join(base, 'legacy');
  for (const dir of [pluginRoot, builtinRoot, legacyRoot]) fs.mkdirSync(dir, { recursive: true });
  const database = memoryDatabase();
  registry.initForTest({
    database,
    userDataRoot: path.join(base, 'study'),
    builtinRoot,
    legacyUserRoot: legacyRoot,
    pluginRoot,
    storage: { validateRoot: () => ({ state: 'ready' }) },
    appVersion: '0.8.0',
  });
  test.after(() => { try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* 忽略 */ } });
  return { base, pluginRoot, database };
}

test('安装项目内置插件包后立即启用并可被扫描', () => {
  const { pluginRoot, database } = makeFixture();
  const result = registry.installLocalPackage({ id: 'circuit-diagram', confirm: true, packageRoot: PACKAGE_ROOT });
  assert.equal(result.success, true, result.error);
  assert.equal(result.enabled, true);
  assert.equal(result.installedVersion, '1.0.0');
  assert.equal(fs.existsSync(path.join(pluginRoot, 'circuit-diagram', 'plugin.json')), true);
  assert.equal(fs.existsSync(path.join(pluginRoot, 'circuit-diagram', 'data')), true);

  const list = registry.listPlugins();
  const item = list.find((entry) => entry.id === 'circuit-diagram');
  assert.equal(item.availability, 'ready');
  assert.equal(item.enabled, true);
  assert.equal(item.originLabel, '普通插件');

  const state = JSON.parse(database.store.get('plugin_registry'));
  assert.equal(state['circuit-diagram'].origin, 'user');
  assert.equal(state['circuit-diagram'].enabled, true);
});

test('重复安装保留 data 并更新清单', () => {
  const { pluginRoot } = makeFixture();
  assert.equal(registry.installLocalPackage({ id: 'electrical-machines-diagram', confirm: true, packageRoot: PACKAGE_ROOT }).success, true);
  const dataFile = path.join(pluginRoot, 'electrical-machines-diagram', 'data', 'custom.db');
  fs.writeFileSync(dataFile, 'keep', 'utf8');
  const second = registry.installLocalPackage({ id: 'electrical-machines-diagram', confirm: true, packageRoot: PACKAGE_ROOT });
  assert.equal(second.success, true, second.error);
  assert.equal(fs.readFileSync(dataFile, 'utf8'), 'keep');
});

test('未确认或延后类别被拒绝', () => {
  makeFixture();
  const denied = registry.installLocalPackage({ id: 'circuit-diagram', confirm: false, packageRoot: PACKAGE_ROOT });
  assert.equal(denied.success, false);
  assert.equal(denied.code, 'E_CONFIRM_REQUIRED');
  const deferred = registry.installLocalPackage({ id: 'digital-electronics-diagram', confirm: true, packageRoot: PACKAGE_ROOT });
  assert.equal(deferred.success, false);
  assert.equal(deferred.code, 'E_SOURCE_NOT_ALLOWED');
});