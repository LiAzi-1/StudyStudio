'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const manifest = require('../src/main/plugins/manifest.js');
const routing = require('../src/main/plugins/routing.js');
const catalog = require('../src/main/plugins/catalog.js');
const engine = require('../src/main/plugins/engines/math.js');

const ROOT = path.join(__dirname, '..');
const MANIFEST_PATH = path.join(ROOT, 'plugin-packages', 'math-diagram', 'plugin.json');

function readManifest() {
  return JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
}

test('math 引擎已加入白名单与注册表', () => {
  assert.equal(manifest.ENGINE_IDS.includes('math'), true);
  assert.equal(manifest.ENGINE_IDS.length, 6);
  assert.equal(manifest.ANALYSIS_VERSION, 2);
  const source = fs.readFileSync(path.join(ROOT, 'src', 'main', 'plugins', 'index.js'), 'utf8');
  assert.match(source, /math:\s*require\('\.\/engines\/math\.js'\)/);
});

test('math 引擎导出契约完整且 describeSchema 覆盖 6 个 M1 mode', () => {
  assert.equal(engine.id, 'math');
  assert.equal(engine.kind, 'math');
  assert.equal(typeof engine.label, 'string');
  assert.equal(typeof engine.description, 'string');
  assert.equal(typeof engine.describeSchema, 'function');
  assert.equal(typeof engine.solve, 'function');
  const schema = engine.describeSchema();
  for (const mode of ['function', 'limit', 'derivative', 'integral', 'series', 'ode']) {
    assert.equal(schema.includes(mode), true, mode);
  }
  assert.equal(schema.includes('E_MATH_FEATURE_OUT_OF_SCOPE'), true);
});

test('math 引擎 solve 返回合法成功骨架且不抛异常', () => {
  const result = engine.solve({
    kind: 'math',
    mode: 'function',
    var: 'x',
    expr: 'x^3-3*x+1',
    domain: { x: [-3, 3] },
  });
  assert.equal(result.ok, true);
  assert.equal(result.mode, 'function');
  assert.ok(Array.isArray(result.summary) && result.summary.length > 0);
  assert.ok(Array.isArray(result.steps));
  assert.deepEqual(result.digits, { default: 4, axis: 3 });
  assert.equal(result.mathSchemaVersion, 1);
});

test('math 引擎对越界 mode 返回 E_MATH_FEATURE_OUT_OF_SCOPE', () => {
  const result = engine.solve({ kind: 'math', mode: 'region3d', params: {} });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'E_MATH_FEATURE_OUT_OF_SCOPE');
  assert.deepEqual(result.steps, []);
  assert.equal(result.diagram, null);
});

test('math 引擎对非法 IR 返回 E_MATH_IR_INVALID 而不是抛异常', () => {
  const result = engine.solve({ kind: 'circuit', mode: 'function' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'E_MATH_IR_INVALID');
});

test('math-diagram 清单通过校验且能力不含文件/网络/执行', () => {
  const raw = readManifest();
  const checked = manifest.validateManifest(raw, { dirName: 'math-diagram' });
  assert.equal(checked.ok, true, checked.errors.join('；'));
  assert.equal(checked.plugin.id, 'math-diagram');
  assert.equal(checked.plugin.kind, 'analysis');
  assert.deepEqual(checked.plugin.engines, ['math']);
  assert.equal(checked.plugin.dataSchemaVersion, 1);
  assert.ok(checked.plugin.prompts.extract.length > 0);
  assert.ok(checked.plugin.prompts.explain.length > 0);
  for (const capability of checked.plugin.capabilities) {
    assert.equal(manifest.CAPABILITY_IDS.includes(capability), true, capability);
  }
  assert.equal(checked.plugin.capabilities.includes('files:read'), false);
  assert.equal(checked.plugin.capabilities.includes('network'), false);
  assert.equal(checked.plugin.capabilities.includes('execute'), false);
});

test('math-diagram 清单目录名与 id 不一致时被拒绝', () => {
  const raw = readManifest();
  const checked = manifest.validateManifest(raw, { dirName: 'wrong-dir' });
  assert.equal(checked.ok, false);
  assert.ok(checked.errors.some((item) => item.includes('目录名')));
});

test('math kind 路由到 math-diagram', () => {
  assert.equal(routing.KIND_ROUTES.math, 'math-diagram');
  assert.deepEqual(routing.resolvePluginId({ kind: 'math' }), { ok: true, id: 'math-diagram' });

});

test('catalog 中的 math-diagram 条目与清单一致', () => {
  const definition = catalog.getPluginDefinition('math-diagram');
  assert.ok(definition);
  assert.equal(definition.status, 'online');
  assert.deepEqual(definition.engines, ['math']);
  assert.equal(definition.targetDir, 'math-diagram');
  assert.equal(definition.repository, readManifest().repository);
});