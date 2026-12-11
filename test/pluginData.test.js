'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createPluginDataStore } = require('../src/main/storage/pluginData.js');

function makeStore() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-plugin-data-'));
  const pluginRoot = path.join(base, 'StudyStudioPlugins');
  fs.mkdirSync(pluginRoot, { recursive: true });
  test.after(() => { try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* 忽略 */ } });
  return { base, pluginRoot, store: createPluginDataStore({ pluginRoot }) };
}

test('dataDir 指向插件根内的 data 子目录', () => {
  const { pluginRoot, store } = makeStore();
  assert.equal(store.dataDir('english-learning'), path.join(pluginRoot, 'english-learning', 'data'));
});

test('非法插件 id 被拒绝', () => {
  const { store } = makeStore();
  for (const id of ['', ' ', '../x', '..', '.', 'a/b', 'a\\b']) {
    assert.throws(() => store.dataDir(id), (error) => error.code === 'E_FORBIDDEN_PATH');
  }
});

test('ensureDataDir 创建目录并报告 created', () => {
  const { store } = makeStore();
  const first = store.ensureDataDir('english-learning');
  assert.equal(first.created, true);
  assert.equal(fs.existsSync(first.path), true);
  const second = store.ensureDataDir('english-learning');
  assert.equal(second.created, false);
});

test('resolve 正常相对路径落在 data 之下', () => {
  const { store } = makeStore();
  const target = store.resolve('english-learning', 'english-learning.db');
  assert.equal(path.basename(target), 'english-learning.db');
  assert.equal(path.basename(path.dirname(target)), 'data');
});

test('resolve 拒绝 .. 越界', () => {
  const { store } = makeStore();
  assert.throws(
    () => store.resolve('english-learning', '../../openexam.db'),
    (error) => error.code === 'E_FORBIDDEN_PATH',
  );
});

test('resolve 拒绝绝对路径与盘符路径', () => {
  const { store } = makeStore();
  assert.throws(() => store.resolve('english-learning', path.resolve(os.tmpdir(), 'x.db')));
  assert.throws(() => store.resolve('english-learning', 'D:\\openexam.db'));
});

test('resolve 允许子目录中的文件', () => {
  const { store } = makeStore();
  const target = store.resolve('english-learning', path.join('exports', 'cards.json'));
  assert.equal(path.basename(target), 'cards.json');
  assert.equal(path.basename(path.dirname(target)), 'exports');
});

test('openDatabase 在缺少 better-sqlite3 时抛错但不产生半文件', () => {
  const { store, pluginRoot } = makeStore();
  assert.throws(() => store.openDatabase('english-learning', 'test.db'), /better-sqlite3|Cannot find module/);
  const dataDir = path.join(pluginRoot, 'english-learning', 'data');
  assert.equal(fs.existsSync(dataDir), true);
  const files = fs.readdirSync(dataDir);
  assert.equal(files.includes('test.db'), false);
});