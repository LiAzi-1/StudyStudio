'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { scorePlugins, pluginModes } = require('../src/main/plugins/recommend.js');

function plugin(overrides = {}) {
  return {
    id: 'p',
    name: 'p',
    kind: 'analysis',
    entry: { modes: ['workbench'] },
    engines: [{ id: 'math', label: '数学' }],
    match: { keywords: [], priority: 0 },
    ...overrides,
  };
}

test('practice 插件被排除在 workbench 候选之外', () => {
  const ranked = scorePlugins([plugin({ id: 'eng', kind: 'practice', entry: { modes: ['tab'] } })]);
  assert.equal(ranked.length, 0);
});

test('缺省 entry 按 kind 推断', () => {
  assert.deepEqual(pluginModes({ kind: 'practice' }), ['tab']);
  assert.deepEqual(pluginModes({ kind: 'analysis' }), ['workbench']);
});

test('按 priority 降序排序', () => {
  const ranked = scorePlugins([
    plugin({ id: 'a', name: 'A', match: { keywords: [], priority: 5 } }),
    plugin({ id: 'b', name: 'B', match: { keywords: [], priority: 20 } }),
    plugin({ id: 'c', name: 'C', match: { keywords: [], priority: 1 } }),
  ]);
  assert.deepEqual(ranked.map((item) => item.plugin.id), ['b', 'a', 'c']);
});

test('关键词命中数提升次序并给出命中原因', () => {
  const plugins = [
    plugin({ id: 'ctrl', name: '控制', match: { keywords: ['传递函数', '伯德图', '根轨迹'], priority: 10 } }),
    plugin({ id: 'circ', name: '电路', match: { keywords: ['电路', '节点电压'], priority: 10 } }),
  ];
  const ranked = scorePlugins(plugins, { questionText: '求传递函数并画伯德图' });
  assert.equal(ranked[0].plugin.id, 'ctrl');
  assert.deepEqual(ranked[0].matchedKeywords, ['传递函数', '伯德图']);
  assert.equal(ranked[0].hits, 2);
});

test('priority 权重高于关键词命中数', () => {
  const plugins = [
    plugin({ id: 'hi', name: '高优先级', match: { keywords: [], priority: 20 } }),
    plugin({ id: 'kw', name: '多命中', match: { keywords: ['a', 'b', 'c'], priority: 1 } }),
  ];
  const ranked = scorePlugins(plugins, { questionText: 'a b c' });
  assert.equal(ranked[0].plugin.id, 'hi');
});

test('同分按名称稳定排序', () => {
  const ranked = scorePlugins([
    plugin({ id: 'z', name: '乙', match: { keywords: [], priority: 0 } }),
    plugin({ id: 'j', name: '甲', match: { keywords: [], priority: 0 } }),
  ]);
  assert.equal(ranked.length, 2);
  const names = ranked.map((item) => item.plugin.name);
  const sorted = [...names].sort((a, b) => a.localeCompare(b, 'zh'));
  assert.deepEqual(names, sorted);
});

test('非 workbench（none）插件不进入候选', () => {
  const ranked = scorePlugins([plugin({ id: 'x', entry: { modes: ['none'] } })]);
  assert.equal(ranked.length, 0);
});