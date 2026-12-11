'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const orchestrator = require('../src/main/plugins/orchestrator.js');

function plugin(id, name, keywords = [], priority = 10) {
  return {
    id,
    name,
    kind: 'analysis',
    entry: { modes: ['workbench'] },
    engines: [{ id: 'x' }],
    match: { keywords, priority },
  };
}

function fakeCapability(overrides = {}) {
  const engines = overrides.engines || ['control'];
  return {
    id: overrides.id || 'automation-diagram',
    name: overrides.name || '控制',
    engines,
    requiresOriginalConfirm: Boolean(overrides.requiresOriginalConfirm),
    validateKind: (kind) => engines.includes(String(kind === undefined || kind === null ? '' : kind).trim()),
    extract: overrides.extract || (async () => ({ success: true, ir: { kind: engines[0] } })),
    solve: overrides.solve || (() => ({ success: true, result: { ok: true } })),
    transform: overrides.transform || (() => ({ success: true, result: {} })),
    solvePower: overrides.solvePower || (async () => ({ success: true, result: { ok: true } })),
  };
}

function fakeCaps(capability) {
  return {
    getCapability: (id) => (capability && capability.id === id ? capability : null),
  };
}

/* ------------------------------------------------------ ruleClassify */

test('规则分类：命中≥2 且领先≥1 置信 0.9', () => {
  const pool = [
    plugin('ctrl', '控制', ['传递函数', '伯德图']),
    plugin('circ', '电路', ['电路']),
  ];
  const result = orchestrator.ruleClassify({ text: '求传递函数并画伯德图', plugins: pool });
  assert.equal(result.confidence, 0.9);
  assert.equal(result.candidates[0].pluginId, 'ctrl');
  assert.deepEqual(result.candidates[0].matchedKeywords, ['传递函数', '伯德图']);
});

test('规则分类：仅 1 命中并列置信 0.5', () => {
  const pool = [
    plugin('ctrl', '控制', ['传递函数']),
    plugin('circ', '电路', ['电路']),
  ];
  const result = orchestrator.ruleClassify({ text: '传递函数 电路', plugins: pool });
  assert.equal(result.confidence, 0.5);
});

test('规则分类：零命中置信 0.2', () => {
  const pool = [plugin('ctrl', '控制', ['传递函数']), plugin('circ', '电路', ['电路'])];
  const result = orchestrator.ruleClassify({ text: '完全无关的文本', plugins: pool });
  assert.equal(result.confidence, 0.2);
});

test('规则分类：候选最多 3 个', () => {
  const pool = [1, 2, 3, 4, 5].map((n) => plugin(`p${n}`, `P${n}`, []));
  const result = orchestrator.ruleClassify({ text: '', plugins: pool });
  assert.equal(result.candidates.length, 3);
});

/* --------------------------------------------------- classifyProblem */

test('高置信规则直接采纳，不调用模型', async () => {
  const pool = [plugin('ctrl', '控制', ['传递函数', '伯德图']), plugin('circ', '电路', ['电路'])];
  let modelCalled = false;
  const result = await orchestrator.classifyProblem({
    text: '求传递函数并画伯德图',
    plugins: pool,
    classifyModel: async () => { modelCalled = true; return null; },
  });
  assert.equal(modelCalled, false);
  assert.equal(result.source, 'rule');
  assert.equal(result.pluginId, 'ctrl');
  assert.equal(result.needsUserPick, false);
});

test('低置信转模型：模型高置信采纳', async () => {
  const pool = [plugin('ctrl', '控制', ['传递函数']), plugin('circ', '电路', ['电路'])];
  const result = await orchestrator.classifyProblem({
    text: '完全无关的文本',
    plugins: pool,
    classifyModel: async () => ({ pluginId: 'ctrl', confidence: 0.9, reason: '测试' }),
  });
  assert.equal(result.source, 'model');
  assert.equal(result.pluginId, 'ctrl');
  assert.equal(result.needsUserPick, false);
});

test('低置信转模型：模型低置信交用户选择', async () => {
  const pool = [plugin('ctrl', '控制', ['传递函数']), plugin('circ', '电路', ['电路'])];
  const result = await orchestrator.classifyProblem({
    text: '完全无关的文本',
    plugins: pool,
    classifyModel: async () => ({ pluginId: 'ctrl', confidence: 0.3, reason: '不确定' }),
  });
  assert.equal(result.needsUserPick, true);
  assert.ok(result.candidates.length > 0);
});

test('无可用插件返回 unavailable', async () => {
  const result = await orchestrator.classifyProblem({ text: '任意', plugins: [] });
  assert.equal(result.unavailable, true);
  assert.equal(result.pluginId, null);
});

/* ------------------------------------------------------- buildPlan */

test('buildPlan：电路图需原图确认、含变换步骤', () => {
  const plan = orchestrator.buildPlan({ pluginId: 'circuit-diagram' });
  assert.equal(plan.supported, true);
  assert.equal(plan.gates.originalConfirm, true);
  assert.ok(plan.steps.includes('transform'));
  assert.ok(plan.steps.includes('solvePower'));
});

test('buildPlan：控制插件无需原图确认、直接 solve', () => {
  const plan = orchestrator.buildPlan({ pluginId: 'automation-diagram' });
  assert.equal(plan.gates.originalConfirm, false);
  assert.ok(plan.steps.includes('solve'));
  assert.ok(!plan.steps.includes('transform'));
});

test('buildPlan：不支持的插件 supported=false', () => {
  const plan = orchestrator.buildPlan({ pluginId: 'math-diagram' });
  assert.equal(plan.supported, false);
});

/* ----------------------------------------------------- runPipeline */

test('runPipeline：kind 不被插件支持时报错', async () => {
  const capability = fakeCapability({
    id: 'automation-diagram',
    engines: ['control'],
    extract: async () => ({ success: true, ir: { kind: 'circuit' } }),
  });
  const result = await orchestrator.runPipeline({
    pluginId: 'automation-diagram',
    text: '题',
    capabilitiesModule: fakeCaps(capability),
  });
  assert.equal(result.success, false);
  assert.equal(result.stage, 'extract');
  assert.match(result.error, /不受插件/);
});

test('runPipeline：抽取歧义暂停等待确认', async () => {
  const capability = fakeCapability({
    id: 'automation-diagram',
    engines: ['control'],
    extract: async () => ({ success: true, ir: { kind: 'control', ambiguities: [{ question: '?' }] } }),
  });
  const result = await orchestrator.runPipeline({
    pluginId: 'automation-diagram',
    text: '题',
    capabilitiesModule: fakeCaps(capability),
  });
  assert.equal(result.success, true);
  assert.equal(result.needsAmbiguityConfirm, true);
});

test('runPipeline：电力系统未确认原图前不求解', async () => {
  let powerSolved = false;
  const capability = fakeCapability({
    id: 'circuit-diagram',
    engines: ['circuit', 'one-line', 'powerSystem'],
    requiresOriginalConfirm: true,
    extract: async () => ({ success: true, ir: { kind: 'powerSystem' } }),
    solvePower: async () => { powerSolved = true; return { success: true, result: { ok: true } }; },
  });
  const result = await orchestrator.runPipeline({
    pluginId: 'circuit-diagram',
    text: '电力系统题',
    capabilitiesModule: fakeCaps(capability),
  });
  assert.equal(result.needsOriginalConfirm, true);
  assert.equal(powerSolved, false);
});

test('runPipeline：stopAfter=extract 只抽取不求解', async () => {
  let solved = false;
  const capability = fakeCapability({
    id: 'automation-diagram',
    engines: ['control'],
    extract: async () => ({ success: true, ir: { kind: 'control' } }),
    solve: () => { solved = true; return { success: true, result: {} }; },
  });
  const result = await orchestrator.runPipeline({
    pluginId: 'automation-diagram',
    text: '题',
    stopAfter: 'extract',
    capabilitiesModule: fakeCaps(capability),
  });
  assert.equal(result.stage, 'extract');
  assert.equal(solved, false);
});

test('runPipeline：普通插件完整求解', async () => {
  const capability = fakeCapability({
    id: 'automation-diagram',
    engines: ['control'],
    extract: async () => ({ success: true, ir: { kind: 'control' } }),
    solve: () => ({ success: true, result: { ok: true, summary: ['done'] } }),
  });
  const result = await orchestrator.runPipeline({
    pluginId: 'automation-diagram',
    text: '题',
    capabilitiesModule: fakeCaps(capability),
  });
  assert.equal(result.success, true);
  assert.equal(result.stage, 'done');
  assert.equal(result.result.ok, true);
});

test('runPipeline：低置信分类在分类阶段停下', async () => {
  const pool = [plugin('ctrl', '控制', []), plugin('circ', '电路', [])];
  const capability = fakeCapability({ id: 'automation-diagram', engines: ['control'] });
  const result = await orchestrator.runPipeline({
    text: '完全无关',
    options: { plugins: pool },
    classifyModel: async () => ({ pluginId: 'ctrl', confidence: 0.3 }),
    capabilitiesModule: fakeCaps(capability),
  });
  assert.equal(result.needsUserPick, true);
  assert.equal(result.stage, 'classify');
});
