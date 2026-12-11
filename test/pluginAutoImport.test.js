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

function analysisManifest(id, overrides = {}) {
  return {
    schemaVersion: 2,
    kind: 'analysis',
    id,
    name: id,
    version: '1.0.0',
    description: '测试插件',
    disciplines: ['电气工程'],
    engines: ['circuit'],
    capabilities: ['input:read', 'ai:extract', 'compute:local', 'diagram:render', 'ai:explain'],
    prompts: { extract: '读题', explain: '讲解' },
    dataSchemaVersion: 1,
    ...overrides,
  };
}

function makeFixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-plugin-auto-import-'));
  const pluginRoot = path.join(base, 'plugins');
  const builtinRoot = path.join(base, 'bundled');
  const legacyRoot = path.join(base, 'legacy');
  for (const dir of [pluginRoot, builtinRoot, legacyRoot]) fs.mkdirSync(dir, { recursive: true });
  registry.initForTest({
    database: memoryDatabase(),
    userDataRoot: path.join(base, 'study'),
    builtinRoot,
    legacyUserRoot: legacyRoot,
    pluginRoot,
    storage: { validateRoot: () => ({ state: 'ready' }) },
    appVersion: '0.7.8',
  });
  test.after(() => { try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* 忽略 */ } });
  return { pluginRoot };
}

function writePlugin(root, id, overrides = {}) {
  const dir = path.join(root, id);
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(analysisManifest(id, overrides), null, 2), 'utf8');
  return dir;
}

test('打开插件页时自动导入自带包并启用', () => {
  const { pluginRoot } = makeFixture();
  const result = registry.autoImportPlugins({ packageRoot: PACKAGE_ROOT });
  assert.equal(result.success, true, result.error);
  assert.deepEqual(result.imported.map((item) => item.id).sort(), [
    'automation-diagram',
    'circuit-diagram',
    'electrical-machines-diagram',
    'math-diagram',
  ]);
  const list = registry.listPlugins();
  for (const id of ['circuit-diagram', 'electrical-machines-diagram', 'automation-diagram', 'math-diagram']) {
    const item = list.find((entry) => entry.id === id);
    assert.equal(item.availability, 'ready');
    assert.equal(item.enabled, true);
  }
});

test('插件根中已存在但未注册的合法插件自动注册并启用', () => {
  const { pluginRoot } = makeFixture();
  writePlugin(pluginRoot, 'custom-plugin');
  const result = registry.autoImportPlugins({ packageRoot: PACKAGE_ROOT });
  assert.equal(result.success, true, result.error);
  assert.equal(result.registered.some((item) => item.id === 'custom-plugin'), true);
  const item = registry.listPlugins().find((entry) => entry.id === 'custom-plugin');
  assert.equal(item.enabled, true);
  assert.equal(item.availability, 'ready');
});

test('退役与真正延后的 ID 不自动注册', () => {
  const { pluginRoot } = makeFixture();
  writePlugin(pluginRoot, 'electrical-analysis');
  writePlugin(pluginRoot, 'digital-electronics-diagram');
  const result = registry.autoImportPlugins({ packageRoot: PACKAGE_ROOT });
  assert.equal(result.success, true, result.error);
  const ids = [...result.registered, ...result.imported].map((item) => item.id);
  assert.equal(ids.includes('electrical-analysis'), false);
  assert.equal(ids.includes('digital-electronics-diagram'), false);
});

test('随包分发：自动导入自动控制原理绘图且 origin 记为 imported', () => {
  const { pluginRoot } = makeFixture();
  const result = registry.autoImportPlugins({ packageRoot: PACKAGE_ROOT });
  assert.equal(result.success, true, result.error);
  assert.equal(result.imported.some((item) => item.id === 'automation-diagram'), true);
  const item = registry.listPlugins().find((entry) => entry.id === 'automation-diagram');
  assert.ok(item, 'automation-diagram 应已安装');
  assert.equal(item.origin, 'imported');
  assert.equal(item.builtin, false);
  assert.equal(item.availability, 'ready');
  assert.equal(result.imported.filter((entry) => entry.id === 'automation-diagram').length, 1);
  const again = registry.autoImportPlugins({ packageRoot: PACKAGE_ROOT });
  assert.equal(again.imported.filter((entry) => entry.id === 'automation-diagram').length, 0);
});

test('插件根不可用时跳过自动导入', () => {
  const { pluginRoot } = makeFixture();
  fs.rmSync(pluginRoot, { recursive: true, force: true });
  const result = registry.autoImportPlugins({ packageRoot: PACKAGE_ROOT });
  assert.equal(result.success, false);
  assert.equal(result.code, 'E_ROOT_UNAVAILABLE');
});