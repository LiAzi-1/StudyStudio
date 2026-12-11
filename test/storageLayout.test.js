'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const layout = require('../src/main/storage/layout.js');

const {
  LAYOUT_MARKER,
  defaultBaseDir,
  defaultDataDir,
  defaultPluginRoot,
  legacyPluginRoot,
  prepareStorageLayout,
} = layout;

const isWindows = process.platform === 'win32';

function makeFixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-layout-'));
  const source = path.join(base, 'appdata', 'studystudio');
  const targetBase = path.join(base, 'target');
  const legacyPlugins = path.join(base, 'legacy-plugins');
  fs.mkdirSync(source, { recursive: true });
  const app = {
    getPath: (name) => {
      if (name === 'userData') return source;
      return base;
    },
  };
  test.after(() => {
    try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* 忽略 */ }
  });
  return { base, source, targetBase, legacyPlugins, app };
}

function envFor(targetBase) {
  return { ...process.env, OPENEXAM_STUDY_ROOT: targetBase, OPENEXAM_PLUGIN_ROOT: '' };
}

function findMissingDrive() {
  if (!isWindows) return '';
  for (const letter of 'ZYXWVUTSRQPONMLKJIHG') {
    const root = `${letter}:\\`;
    if (!fs.existsSync(root)) return letter;
  }
  return '';
}

test('默认布局为 D:\\StudyStudio 下的 plugins 与 data', () => {
  assert.equal(defaultBaseDir({ platform: 'win32', env: {} }), path.join('D:\\', 'StudyStudio'));
  assert.equal(defaultDataDir({ platform: 'win32', env: {} }), path.join('D:\\', 'StudyStudio', 'data'));
  assert.equal(defaultPluginRoot({ platform: 'win32', env: {} }), path.join('D:\\', 'StudyStudio', 'plugins'));
  assert.equal(legacyPluginRoot({ platform: 'win32' }), path.join('D:\\', 'StudyStudioPlugins'));
});

test('把学习资料复制到 data 并删除旧目录', () => {
  const { source, targetBase, legacyPlugins, app } = makeFixture();
  fs.writeFileSync(path.join(source, 'openexam.db'), 'db-bytes');
  fs.mkdirSync(path.join(source, 'subjects', 'subj_math'), { recursive: true });
  fs.writeFileSync(path.join(source, 'subjects', 'subj_math', '教材.md'), 'text');
  fs.mkdirSync(path.join(source, 'Cache'), { recursive: true });
  fs.writeFileSync(path.join(source, 'Cache', 'cache.bin'), 'cache');
  fs.mkdirSync(path.join(source, 'Local Storage'), { recursive: true });
  fs.writeFileSync(path.join(source, 'Local Storage', 'pref.db'), 'pref');

  const result = prepareStorageLayout({
    app,
    env: envFor(targetBase),
    legacyPluginDir: legacyPlugins,
    logger: { info() {} },
  });

  assert.equal(result.available, true);
  assert.equal(result.migrated, true);
  assert.equal(result.userDataDir, path.join(targetBase, 'data'));
  assert.equal(fs.readFileSync(path.join(targetBase, 'data', 'openexam.db'), 'utf8'), 'db-bytes');
  assert.equal(
    fs.readFileSync(path.join(targetBase, 'data', 'subjects', 'subj_math', '教材.md'), 'utf8'),
    'text',
  );
  assert.equal(fs.existsSync(path.join(targetBase, 'data', 'Local Storage', 'pref.db')), true);
  assert.equal(fs.existsSync(path.join(targetBase, 'data', 'Cache')), false);
  assert.equal(fs.existsSync(source), false);
});

test('已有迁移标记时不重复复制也不删除旧目录', () => {
  const { source, targetBase, legacyPlugins, app } = makeFixture();
  fs.writeFileSync(path.join(source, 'openexam.db'), 'db-bytes');
  fs.mkdirSync(path.join(targetBase, 'data'), { recursive: true });
  fs.writeFileSync(path.join(targetBase, 'data', 'openexam.db'), 'existing');
  fs.writeFileSync(path.join(targetBase, 'data', LAYOUT_MARKER), '{"migratedAt":"2026-11-26"}');

  const result = prepareStorageLayout({
    app,
    env: envFor(targetBase),
    legacyPluginDir: legacyPlugins,
    logger: { info() {} },
  });

  assert.equal(result.migrated, true);
  assert.equal(result.userDataDir, path.join(targetBase, 'data'));
  assert.equal(fs.readFileSync(path.join(targetBase, 'data', 'openexam.db'), 'utf8'), 'existing');
  assert.equal(fs.existsSync(path.join(source, 'openexam.db')), true);
});

test('旧插件目录搬入统一父目录下的 plugins', () => {
  const { source, targetBase, legacyPlugins, app } = makeFixture();
  fs.writeFileSync(path.join(source, 'note.txt'), 'x');
  fs.mkdirSync(path.join(legacyPlugins, 'english-learning'), { recursive: true });
  fs.writeFileSync(path.join(legacyPlugins, 'english-learning', 'plugin.json'), '{}');

  const result = prepareStorageLayout({
    app,
    env: envFor(targetBase),
    legacyPluginDir: legacyPlugins,
    logger: { info() {} },
  });

  assert.equal(result.pluginMigrated, true);
  assert.equal(result.pluginDir, path.join(targetBase, 'plugins'));
  assert.equal(
    fs.existsSync(path.join(targetBase, 'plugins', 'english-learning', 'plugin.json')),
    true,
  );
  assert.equal(fs.existsSync(legacyPlugins), false);
});

test('关键项复制失败时回退旧目录且不删除源', () => {
  const { source, targetBase, legacyPlugins, app } = makeFixture();
  fs.writeFileSync(path.join(source, 'openexam.db'), 'db-bytes');
  fs.mkdirSync(path.join(targetBase, 'data'), { recursive: true });
  fs.mkdirSync(path.join(targetBase, 'data', 'openexam.db'), { recursive: true });

  const result = prepareStorageLayout({
    app,
    env: envFor(targetBase),
    legacyPluginDir: legacyPlugins,
    logger: { info() {} },
  });

  assert.equal(result.migrated, false);
  assert.equal(result.reason, 'E_COPY_FAILED');
  assert.equal(result.userDataDir, source);
  assert.equal(fs.existsSync(path.join(source, 'openexam.db')), true);
});

test('目标盘不可用时回退原学习数据目录', { skip: !findMissingDrive() }, () => {
  const { source, legacyPlugins, app } = makeFixture();
  const drive = findMissingDrive();
  fs.writeFileSync(path.join(source, 'openexam.db'), 'db-bytes');
  const env = { ...process.env, OPENEXAM_STUDY_ROOT: `${drive}:\\StudyStudio`, OPENEXAM_PLUGIN_ROOT: '' };

  const result = prepareStorageLayout({
    app,
    platform: 'win32',
    env,
    legacyPluginDir: legacyPlugins,
    logger: { info() {} },
  });

  assert.equal(result.available, false);
  assert.equal(result.reason, 'E_VOLUME_UNAVAILABLE');
  assert.equal(result.userDataDir, source);
  assert.equal(fs.existsSync(path.join(source, 'openexam.db')), true);
  assert.equal(result.warnings.some((item) => item.includes('目标盘不可用')), true);
});