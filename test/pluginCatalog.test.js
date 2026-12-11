'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const catalog = require('../src/main/plugins/catalog.js');

const CATALOG_SOURCE = fs.readFileSync(
  path.join(__dirname, '..', 'src', 'main', 'plugins', 'catalog.js'),
  'utf8',
);

test('五类结构中本期上线四类、延后一类', () => {
  const categories = catalog.getPluginCategories();
  assert.equal(categories.length, 5);
  assert.equal(categories.filter((entry) => entry.status === 'online').length, 4);
  assert.equal(categories.filter((entry) => entry.status === 'deferred').length, 1);
  assert.deepEqual(catalog.getOnlinePluginIds(), ['circuit-diagram', 'electrical-machines-diagram', 'automation-diagram', 'math-diagram']);
  assert.deepEqual(catalog.getDeferredPluginIds(), ['digital-electronics-diagram']);
});

test('四个上线插件的 ID 与中文名对齐已确认决策', () => {
  const circuit = catalog.getPluginDefinition('circuit-diagram');
  const machines = catalog.getPluginDefinition('electrical-machines-diagram');
  const automation = catalog.getPluginDefinition('automation-diagram');
  const math = catalog.getPluginDefinition('math-diagram');
  assert.equal(circuit.name, '电路图绘制');
  assert.deepEqual(circuit.engines, ['circuit', 'one-line', 'powerSystem']);
  assert.equal(machines.name, '电机学图示');
  assert.deepEqual(machines.engines, ['phasor']);
  assert.equal(automation.name, '自动控制原理绘图');
  assert.deepEqual(automation.engines, ['control']);
  assert.deepEqual(automation.plannedEngines, []);
  assert.equal(automation.priority, 10);
  assert.equal(automation.targetDir, 'automation-diagram');
  assert.equal(math.name, '考研数学图示');
  assert.deepEqual(math.engines, ['math']);
  assert.deepEqual(math.plannedEngines, []);
  assert.equal(math.priority, 10);
  assert.equal(math.targetDir, 'math-diagram');
});

test('延后类别只保留规划引擎且不进入运行白名单', () => {
  const digital = catalog.getPluginDefinition('digital-electronics-diagram');
  assert.equal(digital.name, '数字电子技术图示');
  assert.deepEqual(digital.engines, []);
  assert.deepEqual(digital.plannedEngines, ['digitalLogic']);
});

test('退役名单包含旧 ID 与五类 ID，延后名单只含一类', () => {
  assert.deepEqual(catalog.RETIRED_BUNDLED_IDS, [
    'electrical-analysis',
    'circuit-diagram',
    'electrical-machines-diagram',
    'digital-electronics-diagram',
    'automation-diagram',
    'math-diagram',
  ]);
  assert.equal(catalog.isRetiredBundledId('electrical-analysis'), true);
  assert.equal(catalog.isRetiredBundledId('english-learning'), false);
  assert.equal(catalog.isDeferredPluginId('automation-diagram'), false);
  assert.equal(catalog.isOnlinePluginId('automation-diagram'), true);
  assert.equal(catalog.isOnlinePluginId('phasor'), false);
});

test('自动控制原理绘图关键词覆盖六类图形且不与其他类别抢题', () => {
  const automation = catalog.getPluginDefinition('automation-diagram');
  const required = [
    '自动控制原理', '传递函数', '方框图', '系统框图', '信号流图', '梅森增益',
    '伯德图', '频域', '奈奎斯特图', '根轨迹', '阶跃响应', '超调量',
    '调节时间', '零极点', '相位裕度', '增益裕度', '稳定性判据',
  ];
  for (const word of required) assert.equal(automation.keywords.includes(word), true, word);
  for (const word of ['电路', '相量', '逻辑门']) assert.equal(automation.keywords.includes(word), false, word);
});

test('只有上线类别可作为安装/迁移目标，延后类别没有目标目录', () => {
  const targets = catalog.getInstallTargets();
  assert.deepEqual(targets, [
    { id: 'circuit-diagram', targetDir: 'circuit-diagram' },
    { id: 'electrical-machines-diagram', targetDir: 'electrical-machines-diagram' },
    { id: 'automation-diagram', targetDir: 'automation-diagram' },
    { id: 'math-diagram', targetDir: 'math-diagram' },
  ]);
  for (const id of catalog.getDeferredPluginIds()) {
    assert.equal(catalog.getPluginDefinition(id).targetDir, null);
    assert.equal(targets.some((item) => item.id === id), false);
  }
});

test('返回的是副本，修改调用方结果不会污染常量', () => {
  const first = catalog.getPluginDefinition('circuit-diagram');
  first.engines.push('digital');
  first.keywords.push('被污染');
  const second = catalog.getPluginDefinition('circuit-diagram');
  assert.deepEqual(second.engines, ['circuit', 'one-line', 'powerSystem']);
  assert.equal(second.keywords.includes('被污染'), false);
});

test('catalog 模块不进行文件系统调用', () => {
  assert.equal(/require\(\s*['"](?:node:)?fs['"]\s*\)/.test(CATALOG_SOURCE), false);
  assert.equal(/from\s+['"](?:node:)?fs['"]/.test(CATALOG_SOURCE), false);
});