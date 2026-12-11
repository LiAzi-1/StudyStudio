'use strict';

/**
 * 端到端：plugins.solvePower 走完整插件路径（查找 → 可用性 → 启用 → 路由），
 * 确认潮流题由本地 powerFlow 引擎直接解出，模型不参与任何数值；
 * 同时锁定等值电路 IR 的关键数值与结构，防止「答案对、图不对」的回归。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const plugins = require('../src/main/plugins/index.js');

const near = (actual, expected, eps = 1e-3) => assert.ok(
  Math.abs(Number(actual) - expected) <= eps,
  `期望 ${expected}，实际 ${actual}`,
);

function memoryDatabase(registry = {}) {
  const store = new Map(Object.entries(registry));
  return {
    getAppPreference: (key) => (store.has(key) ? { key, value: store.get(key) } : null),
    setAppPreference: (key, value) => {
      store.set(key, String(value ?? ''));
      return { success: true, key, value: String(value ?? '') };
    },
  };
}

/** 沙箱会拦截 fs.cpSync，这里逐文件复制，避免测试进程被直接终止 */
function copyPluginDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(from)) {
    const src = path.join(from, name);
    if (fs.statSync(src).isFile()) fs.copyFileSync(src, path.join(to, name));
  }
}

/** 第 3 章 第 26 题：110kV 线路 80km 经变压器向 36kV 低压负荷供电（教材图 3-30） */
const exercise26 = () => ({
  kind: 'powerSystem',
  phase: 'original',
  title: '110kV 线路经变压器向低压负荷供电',
  nodes: [
    { id: 'A', label: 'A', type: 'bus', voltageKV: 110, x: 0, y: 0 },
    { id: 'a', label: 'a', type: 'bus', voltageKV: 110, x: 200, y: 0 },
    { id: 'b', label: 'b', type: 'bus', voltageKV: 38.5, x: 400, y: 0 },
  ],
  elements: [
    { id: 'L1', label: '线路', type: 'line', from: 'A', to: 'a', x: 100, y: 0, params: { length: 80, r: 0.27, x: 0.412, b: 2.76e-6, uKV: 110 } },
    { id: 'T1', label: 'T1', type: 'transformer2', from: 'a', to: 'b', x: 300, y: 0, params: { S: 20, ratio: '110/38.5', Uk: 10.5, P0: 60, I0: 3, Pk: 163 } },
    { id: 'LD1', label: '负荷 15+j11.25 MVA', type: 'load', from: 'b', to: '', x: 920, y: 300, params: { p: 15, q: 11.25, unit: 'MVA' } },
  ],
  given: [
    { symbol: 'l', value: 80, unit: 'km', text: '线路长度' },
    { symbol: 'U_b', value: 36, unit: 'kV', text: '低压侧要求电压' },
    { symbol: 'S_LD', value: '15+j11.25', unit: 'MVA', text: '低压侧负荷' },
  ],
  ask: ['求电源处母线应有的电压和功率'],
});

test('solvePower：潮流题直接由本地引擎解出，模型不参与数值', async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-power-routing-'));
  t.after(() => { try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* 忽略 */ } });

  copyPluginDir(path.join(ROOT, 'plugin-packages/circuit-diagram'), path.join(base, 'circuit-diagram'));
  fs.mkdirSync(path.join(base, 'circuit-diagram', 'data'), { recursive: true });

  plugins.initForTest({
    pluginRoot: base,
    builtinRoot: path.join(ROOT, 'plugin-packages'),
    // 插件根里的插件属于「用户目录」来源，默认禁用；显式置为已启用
    database: memoryDatabase({ plugin_registry: JSON.stringify({ 'circuit-diagram': { enabled: true } }) }),
    appVersion: '0.7.8',
  });

  const out = await plugins.solvePower({ pluginId: 'circuit-diagram', ir: exercise26() });

  assert.equal(out.success, true, out.error || out.code);
  assert.equal(out.model, 'local:powerFlow', '应由本地潮流解出，不应回落模型');

  const result = out.result || {};
  assert.equal(result.kind, 'powerSolution');
  assert.ok(Array.isArray(result.steps) && result.steps.length >= 5, '分步讲解步骤缺失');

  const answer = String(result.answer || '');
  assert.match(answer, /117\.6/, '答案缺少电源母线电压');
  assert.match(answer, /15\.9\d/, '答案缺少电源有功');
  assert.match(answer, /12\.29/, '答案缺少电源无功');

  const stepText = result.steps
    .map((step) => [step.title, step.formula, step.value, step.note].filter(Boolean).join(' '))
    .join('\n');
  ['102.857', '7.667', '8.725', '6.713', '2.070'].forEach((value) => {
    assert.ok(stepText.includes(value), `步骤缺少中间量 ${value}`);
  });

  // 等值电路：节点标运行电压，支路带有名值参数
  const ir = result.transformedIr || {};
  assert.equal(ir.kind, 'powerSystem');
  assert.equal(ir.phase, 'transformed');
  assert.equal((ir.nodes || []).length, 3);
  const branches = (ir.elements || []).filter((item) => item.type !== 'load');
  const loads = (ir.elements || []).filter((item) => item.type === 'load');
  assert.equal(branches.length, 2);
  assert.equal(loads.length, 1);

  const voltageOf = Object.fromEntries((ir.nodes || []).map((node) => [node.id, node.voltageKV]));
  near(voltageOf.A, 117.599);
  near(voltageOf.a, 110.868);
  near(voltageOf.b, 102.857);

  const transformer = branches.find((item) => item.type === 'transformer2');
  assert.ok(transformer, '等值电路缺少变压器支路');
  assert.equal(transformer.params.transformed, true);
  near(transformer.params.Rohm, 4.9308, 1e-3);
  near(transformer.params.Xohm, 63.525, 1e-3);

  const line = branches.find((item) => item.type === 'line');
  assert.ok(line, '等值电路缺少线路支路');
  assert.equal(line.params.transformed, true);
  near(line.params.Zohm.re, 21.6);
  near(line.params.Zohm.im, 32.96);
});

test('solvePower：只要求作等值电路的题目不抢，交回模型/其它路径', async () => {
  // 不经过 solvePower 的模型分支（会发起网络请求、拖慢单测），
  // 直接验证本地入口的判定：ask 里只要等值电路、没有潮流目标时就不接管。
  const engine = require('../src/main/plugins/engines/powerSolution.js');
  const ir = { ...exercise26(), ask: ['画出等值电路'] };
  const local = engine.solveLocally(ir);
  assert.equal(local.ok, false);
  assert.match(String(local.reason || ''), /等值电路/);

  const flowIr = exercise26();
  assert.equal(engine.solveLocally(flowIr).ok, true, '潮流题应被本地入口接管');
});
