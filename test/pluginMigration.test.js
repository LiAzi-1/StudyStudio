'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const registry = require('../src/main/plugins/index.js');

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

function analysisManifest(id = 'electrical-analysis', overrides = {}) {
  return {
    schemaVersion: 2,
    kind: 'analysis',
    id,
    name: '电气类分析',
    version: '1.0.0',
    description: '电路、单线图与电力系统分析',
    disciplines: ['电气工程'],
    engines: ['circuit', 'one-line', 'phasor', 'powerSystem'],
    capabilities: ['input:read', 'ai:extract', 'compute:local', 'diagram:render', 'ai:solve', 'ai:explain'],
    prompts: { extract: '读电路题', explain: '讲解电路题' },
    dataSchemaVersion: 1,
    ...overrides,
  };
}

function writeLegacyPlugin(root, files = {}) {
  const dir = path.join(root, 'electrical-analysis');
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(analysisManifest(), null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'data', 'circuit-notes.txt'), 'keep', 'utf8');
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, 'data', name), content, 'utf8');
  }
  return dir;
}

function makeFixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-plugin-migration-'));
  const pluginRoot = path.join(base, 'plugins');
  const legacyRoot = path.join(base, 'legacy');
  const bundledRoot = path.join(base, 'bundled');
  const studyRoot = path.join(base, 'study');
  for (const dir of [pluginRoot, legacyRoot, bundledRoot, studyRoot]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const database = memoryDatabase();
  registry.initForTest({
    database,
    userDataRoot: studyRoot,
    builtinRoot: bundledRoot,
    legacyUserRoot: legacyRoot,
    pluginRoot,
    storage: { validateRoot: () => ({ state: 'ready' }) },
    appVersion: '0.8.0',
  });
  test.after(() => { try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* 忽略 */ } });
  return { base, pluginRoot, legacyRoot, bundledRoot, studyRoot, database };
}

test('无旧资产时计划返回不可迁移且不提示', () => {
  makeFixture();
  const plan = registry.migrationPlan();
  assert.equal(plan.alreadyDone, false);
  assert.equal(plan.canRun, false);
  assert.ok(plan.blockedReasons.some((item) => item.includes('electrical-analysis')));
});

test('迁移生成两个普通插件并继承启用状态', () => {
  const { pluginRoot, database } = makeFixture();
  writeLegacyPlugin(pluginRoot);

  const plan = registry.migrationPlan();
  assert.equal(plan.canRun, true, plan.blockedReasons.join('；'));
  assert.equal(plan.source.kind, 'pluginRoot');

  const result = registry.migratePlugins({ confirm: true });
  assert.equal(result.success, true, result.error);

  for (const id of ['circuit-diagram', 'electrical-machines-diagram']) {
    const manifest = JSON.parse(fs.readFileSync(path.join(pluginRoot, id, 'plugin.json'), 'utf8'));
    assert.equal(manifest.id, id);
    assert.equal(manifest.version, '1.0.0');
  }
  assert.equal(fs.existsSync(path.join(pluginRoot, 'electrical-analysis')), false);
  assert.equal(
    fs.readFileSync(path.join(pluginRoot, 'circuit-diagram', 'data', 'circuit-notes.txt'), 'utf8'),
    'keep',
  );

  const stored = JSON.parse(database.store.get('plugin_registry'));
  assert.equal(stored['circuit-diagram'].origin, 'user');
  assert.equal(stored['circuit-diagram'].enabled, true);
  assert.equal(stored['circuit-diagram'].migratedFrom, 'electrical-analysis');
  assert.equal(stored['electrical-machines-diagram'].enabled, true);

  const map = JSON.parse(database.store.get('plugin_legacy_map'));
  assert.equal(map['electrical-analysis'].status, 'done');
  assert.deepEqual(map['electrical-analysis'].newIds, ['circuit-diagram', 'electrical-machines-diagram']);

  const deleted = JSON.parse(fs.readFileSync(path.join(pluginRoot, '.studystudio', 'deleted-plugins.json'), 'utf8'));
  assert.equal(deleted['electrical-analysis'].retired, true);
  assert.deepEqual(deleted['electrical-analysis'].migratedTo, ['circuit-diagram', 'electrical-machines-diagram']);

  const trash = path.join(pluginRoot, '.studystudio', 'trash');
  assert.ok(fs.readdirSync(trash).some((name) => name.includes('electrical-analysis-migrated')));

  const list = registry.listPlugins();
  const circuit = list.find((item) => item.id === 'circuit-diagram');
  assert.equal(circuit.availability, 'ready');
  assert.equal(circuit.originLabel, '普通插件');
});

test('重复迁移幂等且不产生第二个回收站副本', () => {
  const { pluginRoot } = makeFixture();
  writeLegacyPlugin(pluginRoot);
  assert.equal(registry.migratePlugins({ confirm: true }).success, true);
  const plan = registry.migrationPlan();
  assert.equal(plan.alreadyDone, true);
  const second = registry.migratePlugins({ confirm: true });
  assert.equal(second.success, true);
  assert.equal(second.alreadyDone, true);
  const trash = path.join(pluginRoot, '.studystudio', 'trash');
  const migrated = fs.readdirSync(trash).filter((name) => name.includes('electrical-analysis-migrated'));
  assert.equal(migrated.length, 1);
});

test('回滚恢复旧插件与注册表快照', () => {
  const { pluginRoot } = makeFixture();
  writeLegacyPlugin(pluginRoot);
  assert.equal(registry.migratePlugins({ confirm: true }).success, true);
  const rolled = registry.migrationRollback({ confirm: true });
  assert.equal(rolled.success, true, rolled.error);
  assert.equal(fs.existsSync(path.join(pluginRoot, 'electrical-analysis', 'plugin.json')), true);
  assert.equal(fs.existsSync(path.join(pluginRoot, 'circuit-diagram')), false);
  assert.equal(fs.existsSync(path.join(pluginRoot, 'electrical-machines-diagram')), false);
  const last = registry.migrationLast();
  assert.equal(last.journal.stage, 'rolled_back');
});

test('迁移未确认时拒绝且不写目录', () => {
  const { pluginRoot } = makeFixture();
  writeLegacyPlugin(pluginRoot);
  const result = registry.migratePlugins({ confirm: false });
  assert.equal(result.success, false);
  assert.equal(result.code, 'E_CONFIRM_REQUIRED');
  assert.equal(fs.existsSync(path.join(pluginRoot, 'circuit-diagram')), false);
});