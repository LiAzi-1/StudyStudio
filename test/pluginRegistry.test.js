'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const registry = require('../src/main/plugins/index.js');

function memoryDatabase(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    getAppPreference: (key) => (store.has(key) ? { key, value: store.get(key) } : null),
    setAppPreference: (key, value) => {
      store.set(key, String(value ?? ''));
      return { success: true, key, value: String(value ?? '') };
    },
  };
}

function writePlugin(root, dirName, manifest) {
  const dir = path.join(root, dirName);
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(manifest, null, 2), 'utf8');
  return dir;
}

function analysisManifest(id, overrides = {}) {
  return {
    schemaVersion: 2,
    kind: 'analysis',
    id,
    name: `分析插件 ${id}`,
    version: '1.0.0',
    description: '用于测试的分析插件',
    disciplines: ['电气工程'],
    engines: ['circuit'],
    capabilities: ['input:read', 'ai:extract'],
    prompts: { extract: '读题', explain: '讲解' },
    ...overrides,
  };
}

function practiceManifest(id, overrides = {}) {
  return {
    schemaVersion: 2,
    kind: 'practice',
    id,
    name: '英语学习插件',
    version: '0.1.0',
    description: '英语学习卡片练习',
    disciplines: ['英语'],
    engines: [],
    inputs: ['questionText'],
    outputs: [],
    capabilities: ['input:read', 'cards:read', 'cards:write', 'review:schedule'],
    dataSchemaVersion: 1,
    ...overrides,
  };
}

function makeFixture(options = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-plugin-registry-'));
  const bundledRoot = path.join(base, 'bundled');
  const legacyRoot = path.join(base, 'legacy');
  const primaryRoot = path.join(base, 'primary');
  fs.mkdirSync(bundledRoot, { recursive: true });
  fs.mkdirSync(legacyRoot, { recursive: true });
  fs.mkdirSync(primaryRoot, { recursive: true });
  const database = memoryDatabase();
  registry.initForTest({
    database,
    builtinRoot: bundledRoot,
    legacyUserRoot: legacyRoot,
    pluginRoot: primaryRoot,
    storage: options.storage === undefined ? null : options.storage,
    appVersion: options.appVersion || '',
  });
  test.after(() => { try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* 忽略 */ } });
  return { base, bundledRoot, legacyRoot, primaryRoot, database };
}

test('三源合并：插件根 > 旧目录 > 随包模板', () => {
  const { bundledRoot, legacyRoot, primaryRoot } = makeFixture();
  writePlugin(bundledRoot, 'bundled-plugin', analysisManifest('bundled-plugin'));
  writePlugin(legacyRoot, 'legacy-plugin', analysisManifest('legacy-plugin'));
  writePlugin(primaryRoot, 'english-learning', practiceManifest('english-learning'));
  const list = registry.listPlugins();
  assert.equal(list.length, 3);
  const byId = Object.fromEntries(list.map((item) => [item.id, item]));
  assert.equal(byId['english-learning'].source, 'pluginRoot');
  assert.equal(byId['english-learning'].kind, 'practice');
  assert.equal(byId['legacy-plugin'].source, 'legacyUserRoot');
  assert.equal(byId['bundled-plugin'].source, 'bundled');
  assert.equal(byId['english-learning'].dataDir, path.join(primaryRoot, 'english-learning', 'data'));
});

test('同 ID 冲突只返回优先级最高的一条并记录 shadowedSources', () => {
  const { bundledRoot, primaryRoot } = makeFixture();
  writePlugin(bundledRoot, 'electrical-analysis', analysisManifest('electrical-analysis', { version: '1.0.0' }));
  writePlugin(primaryRoot, 'electrical-analysis', analysisManifest('electrical-analysis', { version: '1.1.0' }));
  const list = registry.listPlugins();
  const matches = list.filter((item) => item.id === 'electrical-analysis');
  assert.equal(matches.length, 1);
  assert.equal(matches[0].version, '1.1.0');
  assert.equal(matches[0].source, 'pluginRoot');
  assert.equal(matches[0].shadowedSources.length, 1);
  assert.equal(matches[0].shadowedSources[0].source, 'bundled');
});

test('v2 目录名与 ID 不一致时该插件不可用', () => {
  const { primaryRoot } = makeFixture();
  writePlugin(primaryRoot, 'wrong-dir', practiceManifest('english-learning'));
  const list = registry.listPlugins();
  assert.equal(list.length, 1);
  assert.equal(list[0].invalid, true);
  assert.ok(list[0].errors.some((item) => item.includes('目录名')));
});

test('v1 目录名与 ID 不一致只告警不失效', () => {
  const { primaryRoot } = makeFixture();
  const legacy = {
    schemaVersion: 1,
    id: 'old-analysis',
    name: '旧插件',
    version: '0.9.0',
    description: '旧清单',
    engines: ['circuit'],
    prompts: { extract: '读题', explain: '讲解' },
  };
  writePlugin(primaryRoot, 'old-dir', legacy);
  const list = registry.listPlugins();
  assert.equal(list.length, 1);
  assert.equal(list[0].invalid, false);
  assert.ok(list[0].warnings.some((item) => item.includes('目录名')));
});

test('插件根不存在时仍能列出随包模板插件', () => {
  const { bundledRoot } = makeFixture();
  writePlugin(bundledRoot, 'bundled-plugin', analysisManifest('bundled-plugin'));
  registry.initForTest({ pluginRoot: path.join(path.dirname(bundledRoot), 'missing-primary') });
  const list = registry.listPlugins();
  assert.equal(list.length, 1);
  assert.equal(list[0].source, 'bundled');
});

test('setEnabled 写入 plugin_registry 且停用不删除 data', () => {
  const { primaryRoot, database } = makeFixture();
  const dir = writePlugin(primaryRoot, 'english-learning', practiceManifest('english-learning'));
  fs.writeFileSync(path.join(dir, 'data', 'english-learning.db'), 'x');
  const result = registry.setEnabled('english-learning', false);
  assert.equal(result.success, true);
  assert.equal(result.plugin.enabled, false);
  const stored = JSON.parse(database.store.get('plugin_registry'));
  assert.equal(stored['english-learning'].enabled, false);
  assert.equal(fs.existsSync(path.join(dir, 'data', 'english-learning.db')), true);
});

test('旧 analysis_plugins 状态首次读取时迁移到 plugin_registry', () => {
  const { primaryRoot, database } = makeFixture();
  writePlugin(primaryRoot, 'english-learning', practiceManifest('english-learning'));
  database.store.set('analysis_plugins', JSON.stringify({
    enabled: { 'english-learning': false },
    importedAt: { 'english-learning': '2026-01-01T00:00:00.000Z' },
  }));
  const list = registry.listPlugins();
  assert.equal(list[0].enabled, false);
  const stored = JSON.parse(database.store.get('plugin_registry'));
  assert.equal(stored['english-learning'].enabled, false);
  assert.equal(stored['english-learning'].importedAt, '2026-01-01T00:00:00.000Z');
  assert.ok(database.store.has('analysis_plugins'));
});

test('getRootInfo 返回三根路径与计数', () => {
  const { bundledRoot, primaryRoot } = makeFixture();
  writePlugin(bundledRoot, 'bundled-plugin', analysisManifest('bundled-plugin'));
  writePlugin(primaryRoot, 'english-learning', practiceManifest('english-learning'));
  const info = registry.getRootInfo();
  assert.equal(info.success, true);
  assert.equal(info.roots.pluginRoot, primaryRoot);
  assert.equal(info.counts.plugins, 2);
});

test('删除需要二次确认，未确认时返回待检信息且不动文件', () => {
  const { primaryRoot } = makeFixture();
  const dir = writePlugin(primaryRoot, 'english-learning', practiceManifest('english-learning'));
  const denied = registry.removePlugin({ id: 'english-learning' });
  assert.equal(denied.success, false);
  assert.equal(denied.code, 'E_CONFIRM_REQUIRED');
  assert.equal(denied.inspection.id, 'english-learning');
  assert.equal(fs.existsSync(dir), true);
});

test('确认删除内置插件后进入回收站，可恢复', () => {
  const { primaryRoot } = makeFixture();
  const dir = writePlugin(primaryRoot, 'electrical-analysis', analysisManifest('electrical-analysis'));
  const removed = registry.removePlugin({ id: 'electrical-analysis', confirm: true });
  assert.equal(removed.success, true, removed.error);
  assert.equal(fs.existsSync(dir), false);
  assert.equal(fs.existsSync(removed.backupDir), true);
  assert.equal(registry.listPlugins().length, 0);

  const restored = registry.restorePlugin({ id: 'electrical-analysis', source: 'backup' });
  assert.equal(restored.success, true, restored.error);
  assert.equal(fs.existsSync(dir), true);
  assert.equal(registry.listPlugins().length, 1);
});

test('删除后墓碑使重启不复活，且可从随包模板重装', () => {
  const { primaryRoot, bundledRoot } = makeFixture();
  writePlugin(bundledRoot, 'bundled-plugin', analysisManifest('bundled-plugin'));
  writePlugin(primaryRoot, 'bundled-plugin', analysisManifest('bundled-plugin'));
  const removed = registry.removePlugin({ id: 'bundled-plugin', confirm: true });
  assert.equal(removed.success, true);
  assert.equal(registry.listPlugins().length, 1);
  assert.equal(registry.listPlugins()[0].source, 'bundled');
  const restored = registry.restorePlugin({ id: 'bundled-plugin', source: 'bundled' });
  assert.equal(restored.success, true, restored.error);
  assert.equal(fs.existsSync(path.join(primaryRoot, 'bundled-plugin', 'data')), true);
});
test('随包模板中的退役 ID 被过滤并记录 retiredSources', () => {
  const { bundledRoot, primaryRoot } = makeFixture();
  writePlugin(bundledRoot, 'electrical-analysis', analysisManifest('electrical-analysis'));
  writePlugin(bundledRoot, 'circuit-diagram', analysisManifest('circuit-diagram'));
  writePlugin(primaryRoot, 'english-learning', practiceManifest('english-learning'));
  const list = registry.listPlugins();
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 'english-learning');
  const info = registry.getRootInfo();
  assert.deepEqual(
    info.retiredSources.map((item) => item.id).sort(),
    ['circuit-diagram', 'electrical-analysis'],
  );
});

test('插件根中的旧 ID 标记 retired 且禁止启用', () => {
  const { primaryRoot } = makeFixture();
  writePlugin(primaryRoot, 'electrical-analysis', analysisManifest('electrical-analysis'));
  const item = registry.listPlugins()[0];
  assert.equal(item.availability, 'retired');
  assert.equal(item.enabled, false);
  assert.equal(item.installable, false);
  const denied = registry.setEnabled('electrical-analysis', true);
  assert.equal(denied.success, false);
  assert.match(denied.error, /拆分/);
});

test('延后类别目录标记 not_launched 且禁止启用', () => {
  const { primaryRoot } = makeFixture();
  writePlugin(primaryRoot, 'digital-electronics-diagram', analysisManifest('digital-electronics-diagram'));
  const item = registry.listPlugins()[0];
  assert.equal(item.availability, 'not_launched');
  assert.equal(item.enabled, false);
  const denied = registry.setEnabled('digital-electronics-diagram', true);
  assert.equal(denied.success, false);
  assert.match(denied.error, /尚未上线/);
});

test('自动控制原理绘图上线后可启用', () => {
  const { primaryRoot } = makeFixture();
  writePlugin(primaryRoot, 'automation-diagram', analysisManifest('automation-diagram', { engines: ['control'] }));
  const item = registry.listPlugins()[0];
  assert.equal(item.id, 'automation-diagram');
  assert.equal(item.availability, 'ready');
  const enabled = registry.setEnabled('automation-diagram', true);
  assert.equal(enabled.success, true, enabled.error);
});

test('插件根不可用时返回空列表与引导信息', () => {
  const { primaryRoot } = makeFixture({
    storage: { validateRoot: () => ({ state: 'unavailable' }) },
  });
  writePlugin(primaryRoot, 'english-learning', practiceManifest('english-learning'));
  assert.equal(registry.listPlugins().length, 0);
  const info = registry.getRootInfo();
  assert.equal(info.rootState, 'unavailable');
  assert.match(info.guidance, /插件目录不可用/);
});

test('minAppVersion 高于当前应用时标记 needs_app_update 且保留数据', () => {
  const { primaryRoot } = makeFixture({ appVersion: '0.7.6' });
  const dir = writePlugin(primaryRoot, 'circuit-diagram', analysisManifest('circuit-diagram', {
    minAppVersion: '0.8.0',
  }));
  fs.writeFileSync(path.join(dir, 'data', 'plugin.db'), 'x');
  const item = registry.listPlugins()[0];
  assert.equal(item.availability, 'needs_app_update');
  assert.match(item.availabilityReason, /0\.8\.0/);
  assert.equal(item.enabled, false);
  assert.equal(fs.existsSync(path.join(dir, 'data', 'plugin.db')), true);
});

test('插件根插件标记普通插件来源并透传可安装性', () => {
  const { primaryRoot } = makeFixture();
  writePlugin(primaryRoot, 'circuit-diagram', analysisManifest('circuit-diagram', {
    repository: 'https://github.com/LiAzi-1/studystudio-plugin-circuit-diagram',
    updateSource: {
      provider: 'github',
      channel: 'release',
      tagPrefix: 'v',
      assetName: 'plugin.zip',
      manifestAssetName: 'plugin.json',
      publisher: 'LiAzi-1',
    },
    checksum: {
      algorithm: 'sha256',
      value: 'a'.repeat(64),
      target: 'plugin.zip',
    },
  }));
  const item = registry.listPlugins()[0];
  assert.equal(item.availability, 'ready');
  assert.equal(item.originLabel, '普通插件');
  assert.equal(item.displayOrigin, '插件目录');
  assert.equal(item.installable, true);
  assert.equal(item.updateSourceState, null);
});
test('内置插件列表与播种跳过退役 ID', () => {
  const { bundledRoot, primaryRoot } = makeFixture();
  writePlugin(bundledRoot, 'electrical-analysis', analysisManifest('electrical-analysis'));
  writePlugin(bundledRoot, 'english-learning', practiceManifest('english-learning'));
  const status = registry.bundledStatus();
  assert.deepEqual(status.map((item) => item.id), ['english-learning']);
  const seeded = registry.seedBundled({ confirm: true });
  assert.equal(seeded.success, true);
  assert.deepEqual(seeded.seeded.map((item) => item.id), ['english-learning']);
  assert.equal(fs.existsSync(path.join(primaryRoot, 'electrical-analysis')), false);
  assert.equal(fs.existsSync(path.join(primaryRoot, 'english-learning', 'plugin.json')), true);
});

test('升级退役内置 ID 返回 E_PLUGIN_RETIRED', () => {
  const { bundledRoot } = makeFixture();
  writePlugin(bundledRoot, 'electrical-analysis', analysisManifest('electrical-analysis'));
  const result = registry.updateBundled({ id: 'electrical-analysis', confirm: true });
  assert.equal(result.success, false);
  assert.equal(result.code, 'E_PLUGIN_RETIRED');
});

test('从随包模板恢复退役 ID 被拒绝且墓碑保留', () => {
  const { primaryRoot } = makeFixture();
  const stateDir = path.join(primaryRoot, '.studystudio');
  fs.mkdirSync(stateDir, { recursive: true });
  const deletedFile = path.join(stateDir, 'deleted-plugins.json');
  fs.writeFileSync(deletedFile, JSON.stringify({
    'electrical-analysis': {
      pluginId: 'electrical-analysis',
      name: '电气类分析',
      deletedAt: '2026-11-01T00:00:00.000Z',
      backupDir: '',
    },
  }, null, 2), 'utf8');
  const result = registry.restorePlugin({ id: 'electrical-analysis', source: 'bundled' });
  assert.equal(result.success, false);
  assert.equal(result.code, 'E_PLUGIN_RETIRED');
  const deleted = JSON.parse(fs.readFileSync(deletedFile, 'utf8'));
  assert.ok(deleted['electrical-analysis']);
});

test('英语学习插件播种、升级、删除后从模板恢复保持可用', () => {
  const { bundledRoot, primaryRoot } = makeFixture();
  writePlugin(bundledRoot, 'english-learning', practiceManifest('english-learning', { version: '0.2.0' }));
  const seeded = registry.seedBundled({ confirm: true });
  assert.equal(seeded.success, true, seeded.message);
  assert.deepEqual(seeded.seeded.map((item) => item.id), ['english-learning']);

  const targetDir = path.join(primaryRoot, 'english-learning');
  fs.writeFileSync(path.join(targetDir, 'data', 'english-learning.db'), 'keep');

  fs.writeFileSync(
    path.join(bundledRoot, 'english-learning', 'plugin.json'),
    JSON.stringify(practiceManifest('english-learning', { version: '0.3.0' }), null, 2),
    'utf8',
  );
  const updated = registry.updateBundled({ id: 'english-learning', confirm: true });
  assert.equal(updated.success, true, updated.error);
  const installed = JSON.parse(fs.readFileSync(path.join(targetDir, 'plugin.json'), 'utf8'));
  assert.equal(installed.version, '0.3.0');
  assert.equal(fs.readFileSync(path.join(targetDir, 'data', 'english-learning.db'), 'utf8'), 'keep');

  const removed = registry.removePlugin({ id: 'english-learning', confirm: true });
  assert.equal(removed.success, true, removed.error);
  const restored = registry.restorePlugin({ id: 'english-learning', source: 'bundled' });
  assert.equal(restored.success, true, restored.error);
  assert.equal(fs.existsSync(path.join(primaryRoot, 'english-learning', 'plugin.json')), true);
  assert.equal(fs.existsSync(path.join(primaryRoot, 'english-learning', 'data')), true);
});