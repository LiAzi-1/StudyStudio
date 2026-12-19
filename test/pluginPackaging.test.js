'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { validateManifest } = require('../src/main/plugins/manifest.js');

const ROOT = path.join(__dirname, '..');
const PACKAGE_JSON = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const RETIRED_IDS = [
  'electrical-analysis',
  'circuit-diagram',
  'electrical-machines-diagram',
  'digital-electronics-diagram',
  'automation-diagram',
  'math-diagram',
];

test('安装包不再内置插件与随包插件包（外部接入）', () => {
  assert.equal(PACKAGE_JSON.build.files.includes('plugins/**/*'), false, 'build.files 不应再打包 plugins 内置目录');
  for (const id of RETIRED_IDS) {
    assert.equal(PACKAGE_JSON.build.files.includes(`!plugins/${id}/**`), false);
  }
  const extraResources = PACKAGE_JSON.build.extraResources || [];
  assert.equal(extraResources.some((item) => item.from === 'plugin-packages'), false, 'extraResources 不应再分发 plugin-packages');
});

test('应用仓库只内置核心英语学习插件，其余插件全部外部接入', () => {
  const pluginsDir = path.join(ROOT, 'plugins');
  const dirs = fs.existsSync(pluginsDir)
    ? fs.readdirSync(pluginsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()
    : [];
  // 英语学习是核心学习页，随包内置并首次运行播种；其余学科插件全部走外置安装。
  assert.deepEqual(dirs, ['english-learning']);
});

test('项目内插件包清单有效且不放在 plugins 内置目录', () => {
  for (const id of ['circuit-diagram', 'electrical-machines-diagram', 'math-diagram']) {
    const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin-packages', id, 'plugin.json'), 'utf8'));
    const checked = validateManifest(raw, { dirName: id });
    assert.equal(checked.ok, true, checked.errors.join('；'));
    assert.equal(checked.plugin.installable, true);
    assert.equal(fs.existsSync(path.join(ROOT, 'plugins', id)), false);
  }
});