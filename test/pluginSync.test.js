'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createSyncService } = require('../src/main/storage/sync.js');

function makeFixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-plugin-sync-'));
  const pluginRoot = path.join(base, 'plugins');
  const syncRoot = path.join(base, 'sync');
  fs.mkdirSync(pluginRoot, { recursive: true });
  fs.mkdirSync(syncRoot, { recursive: true });
  const service = createSyncService({
    database: null,
    storage: {
      getPluginRoot: () => pluginRoot,
      validateRoot: () => ({ state: 'ready' }),
    },
  });
  test.after(() => { try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* 忽略 */ } });
  return { base, pluginRoot, syncRoot, service };
}

function writePlugin(root, id, dataFiles = {}) {
  const dir = path.join(root, id);
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({ id }), 'utf8');
  for (const [name, content] of Object.entries(dataFiles)) {
    fs.writeFileSync(path.join(dir, 'data', name), content, 'utf8');
  }
  return dir;
}

test('插件目录按白名单导出到同步根', () => {
  const { pluginRoot, syncRoot, service } = makeFixture();
  writePlugin(pluginRoot, 'circuit-diagram', { 'note.txt': 'hello' });
  const result = service.syncPlugins({ root: syncRoot, direction: 'push' });
  assert.equal(result.failures.length, 0);
  assert.equal(result.exported.some((item) => item.id === 'circuit-diagram'), true);
  assert.equal(fs.existsSync(path.join(syncRoot, 'plugins', 'circuit-diagram', 'plugin.json')), true);
  assert.equal(
    fs.readFileSync(path.join(syncRoot, 'plugins', 'circuit-diagram', 'data', 'note.txt'), 'utf8'),
    'hello',
  );
});

test('同名不同内容生成冲突副本且本机不被覆盖', () => {
  const { pluginRoot, syncRoot, service } = makeFixture();
  const local = writePlugin(pluginRoot, 'circuit-diagram', { 'note.txt': 'local' });
  service.syncPlugins({ root: syncRoot, direction: 'push' });
  fs.writeFileSync(path.join(local, 'data', 'note.txt'), 'local-v2', 'utf8');
  const result = service.syncPlugins({ root: syncRoot, direction: 'push' });
  const exported = result.exported.find((item) => item.id === 'circuit-diagram');
  assert.equal(exported.skipped.length, 1);
  assert.equal(fs.readFileSync(path.join(local, 'data', 'note.txt'), 'utf8'), 'local-v2');
  assert.equal(
    fs.readFileSync(path.join(syncRoot, 'conflicts', 'plugins', 'circuit-diagram', 'data', 'note.txt'), 'utf8'),
    'local-v2',
  );
});

test('远端存在而本机缺失时导入，退役 ID 不同步', () => {
  const { pluginRoot, syncRoot, service } = makeFixture();
  const remotePlugins = path.join(syncRoot, 'plugins');
  writePlugin(remotePlugins, 'electrical-machines-diagram', { 'note.txt': 'remote' });
  writePlugin(remotePlugins, 'electrical-analysis', { 'note.txt': 'legacy' });
  const result = service.syncPlugins({ root: syncRoot, direction: 'pull' });
  assert.equal(result.imported.some((item) => item.id === 'electrical-machines-diagram'), true);
  assert.equal(fs.existsSync(path.join(pluginRoot, 'electrical-machines-diagram', 'plugin.json')), true);
  assert.equal(fs.existsSync(path.join(pluginRoot, 'electrical-analysis')), false);
});