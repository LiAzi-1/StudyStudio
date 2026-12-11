'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeControlIr,
  solveControl,
  solveBode,
  solveNyquist,
  solveRootLocus,
  solveStep,
  solvePoleZero,
} = require('../src/shared/plugins/controlSolver.js');

const tfIr = (mode, overrides = {}) => ({
  kind: 'control',
  mode,
  tf: { gain: 1, num: [1], den: [1, 1], delay: 0, feedback: 'negative', closedLoop: true },
  range: {},
  display: {},
  ambiguities: [],
  ...overrides,
});

test('IR 形状：kind 与 mode 非法时抛可读错误', () => {
  assert.throws(() => normalizeControlIr({ kind: 'circuit', mode: 'bode' }), /不是控制系统图形/);
  assert.throws(() => normalizeControlIr({ kind: 'control', mode: 'bodee' }), /block/);
});

test('IR 形状：结果字段被剥离并记录', () => {
  const ir = normalizeControlIr({ kind: 'control', mode: 'bode', result: { ok: true }, steps: [], tf: { num: [1], den: [1] } });
  assert.equal(ir.result, undefined);
  assert.equal(ir.steps, undefined);
  assert.ok(ir.__stripped.includes('result'));
  assert.ok(ir.__stripped.includes('steps'));
});

test('IR 形状：ambiguities 非数组按空数组处理', () => {
  const ir = normalizeControlIr({ kind: 'control', mode: 'bode', ambiguities: {}, tf: { num: [1], den: [1] } });
  assert.deepEqual(ir.ambiguities, []);
  assert.ok(ir.__warnings.some((item) => item.includes('ambiguities')));
});

test('7 个 mode 的最小合法输入都能求解', () => {
  const block = solveControl({
    kind: 'control',
    mode: 'block',
    inputs: ['n1'],
    outputs: ['n2'],
    nodes: [{ id: 'n1', type: 'input' }, { id: 'n2', type: 'output' }],
    edges: [{ id: 'e1', from: 'n1', to: 'n2', gain: '1' }],
    ambiguities: [],
  });
  assert.equal(block.ok, true, block.error);

  const signalFlow = solveControl({
    kind: 'control',
    mode: 'signalFlow',
    inputs: ['n1'],
    outputs: ['n2'],
    nodes: [{ id: 'n1', type: 'input' }, { id: 'n2', type: 'output' }],
    edges: [{ id: 'e1', from: 'n1', to: 'n2', gain: '2' }],
    ambiguities: [],
  });
  assert.equal(signalFlow.ok, true, signalFlow.error);

  for (const mode of ['bode', 'nyquist', 'rootLocus', 'step', 'poleZero']) {
    const result = solveControl(tfIr(mode));
    assert.equal(result.ok, true, `${mode}: ${result.error}`);
    assert.equal(result.mode, mode);
  }
});

test('伯德图：400 点、幅相有限、延迟标注', () => {
  const result = solveBode(tfIr('bode', { range: { omegaMin: 0.1, omegaMax: 100, points: 400 } }));
  assert.equal(result.ok, true, result.error);
  assert.equal(result.diagram.points.length, 400);
  const point = result.diagram.points.find((item) => Math.abs(item.omega - 1) / 1 < 0.05);
  assert.ok(point);
  assert.ok(Math.abs(point.magnitudeDb + 3.01) < 0.5);
  assert.ok(result.summary.length >= 3);

  const delayed = solveBode(tfIr('bode', { tf: { gain: 1, num: [1], den: [1, 1], delay: 0.1 } }));
  assert.equal(delayed.ok, true);
  assert.ok(delayed.warnings.some((item) => item.includes('延迟')));
});

test('伯德图：采样点数越界被拒绝', () => {
  const result = solveBode(tfIr('bode', { range: { omegaMin: 0.1, omegaMax: 10, points: 10 } }));
  assert.equal(result.ok, false);
  assert.equal(result.code, 'E_SAMPLE_LIMIT');
});

test('伯德图：10/(s(s+1)) 给出相位裕度与稳定结论', () => {
  const result = solveBode(tfIr('bode', {
    tf: { gain: 10, num: [1], den: [1, 1, 0] },
    range: { omegaMin: 0.01, omegaMax: 100, points: 800 },
  }));
  assert.equal(result.ok, true, result.error);
  assert.equal(typeof result.margins.PM, 'number');
  assert.equal(result.margins.stability, 'stable');
});

test('奈奎斯特：1/(s(s+1)(s+2)) P=0、N=0、闭环稳定', () => {
  const result = solveNyquist(tfIr('nyquist', {
    tf: { gain: 1, num: [1], den: [1, 3, 2, 0] },
    range: { omegaMin: 0, omegaMax: 1000, points: 400 },
  }));
  assert.equal(result.ok, true, result.error);
  assert.equal(result.P.value, 0);
  assert.equal(result.winding.N, 0);
  assert.equal(result.stability, 'stable');
  assert.ok(result.diagram.positive.length === 400);
});

test('奈奎斯特：P 手工修正与非法值', () => {
  const manual = solveNyquist(tfIr('nyquist', { pOverride: 1 }));
  assert.equal(manual.ok, true);
  assert.equal(manual.P.source, 'manual');
  const invalid = solveNyquist(tfIr('nyquist', { pOverride: -1 }));
  assert.equal(invalid.ok, false);
  assert.equal(invalid.code, 'E_PARAM_RANGE');
});

test('根轨迹：Kc 约为 6，K<0 拒绝', () => {
  const result = solveRootLocus(tfIr('rootLocus', {
    tf: { gain: 1, num: [1], den: [1, 3, 2, 0] },
    range: { kMin: 0, kMax: 50, samples: 200, logScale: true },
  }));
  assert.equal(result.ok, true, result.error);
  assert.ok(result.criticalGain > 5.8 && result.criticalGain < 6.2, String(result.criticalGain));
  assert.equal(result.branches.length, 3);
  assert.ok(result.branches.every((branch) => branch.points.length === 200));

  const negative = solveRootLocus(tfIr('rootLocus', { range: { kMin: -1, kMax: 10, samples: 100 } }));
  assert.equal(negative.ok, false);
  assert.equal(negative.code, 'E_FEATURE_OUT_OF_SCOPE');
});

test('根轨迹：采样数越界返回 E_SAMPLE_LIMIT', () => {
  const result = solveRootLocus(tfIr('rootLocus', { range: { kMin: 0, kMax: 10, samples: 5000 } }));
  assert.equal(result.ok, false);
  assert.equal(result.code, 'E_SAMPLE_LIMIT');
});

test('阶跃响应：1/(s+1) 的稳态与调节时间', () => {
  const result = solveStep(tfIr('step', { range: { T: 10, dt: 0.01, amplitude: 1 } }));
  assert.equal(result.ok, true, result.error);
  assert.ok(Math.abs(result.metrics.y_ss - 1) < 0.01);
  assert.ok(result.metrics.ts2 > 3 && result.metrics.ts2 < 5);
  assert.equal(result.timeSeries.t.length, result.timeSeries.y.length);
});

test('阶跃响应：二阶系统有超调', () => {
  const result = solveStep(tfIr('step', {
    tf: { gain: 1, num: [1], den: [1, 1, 1], closedLoop: true },
    range: { T: 20, dt: 0.005, amplitude: 1 },
  }));
  assert.equal(result.ok, true, result.error);
  assert.ok(result.metrics.overshootPct > 0);
  assert.ok(result.metrics.tp > 0);
});

test('零极点图：零点极点与对消标记', () => {
  const result = solvePoleZero(tfIr('poleZero', {
    tf: { gain: 1, num: [1, 1], den: [1, 3, 2] },
  }));
  assert.equal(result.ok, true, result.error);
  assert.equal(result.zeros.length, 1);
  assert.equal(result.poles.length, 2);
  assert.equal(result.cancellations.length, 1);
  assert.equal(result.stable, true);
});

test('非真有理：阶跃响应含直接传递项警告', () => {
  const result = solveStep(tfIr('step', {
    tf: { gain: 1, num: [1, 3], den: [1, 2] },
    range: { T: 5, dt: 0.01, amplitude: 1 },
  }));
  assert.equal(result.ok, true, result.error);
  assert.ok(result.warnings.some((item) => item.includes('理想微分') || item.includes('直接传递')));
});

test('参数表单的 range 覆盖 params 默认值', () => {
  const result = solveBode(tfIr('bode', {
    params: { omegaMin: 0.1, omegaMax: 100, points: 400 },
    range: { omegaMin: 1, omegaMax: 10, points: 200 },
  }));
  assert.equal(result.ok, true, result.error);
  assert.equal(result.diagram.range.omegaMin, 1);
  assert.equal(result.diagram.range.omegaMax, 10);
  assert.equal(result.diagram.range.points, 200);
  assert.equal(result.diagram.points.length, 200);
});

test('延迟过大时提示 Padé 近似可能失效', () => {
  const result = solveStep(tfIr('step', {
    tf: { gain: 1, num: [1], den: [1, 1], delay: 2 },
    range: { T: 5, dt: 0.01, amplitude: 1 },
  }));
  assert.equal(result.ok, true, result.error);
  assert.equal(result.delayApprox, 'pade1');
  assert.ok(result.warnings.some((item) => item.includes('Padé 近似可能失效')));
});


test('不稳定系统的阶跃响应仍返回曲线，但稳态值不适用', () => {
  const result = solveStep(tfIr('step', {
    tf: { gain: 1, num: [1], den: [1, -1] },
    range: { T: 5, dt: 0.01, amplitude: 1 },
  }));
  assert.equal(result.ok, true, result.error);
  assert.equal(result.metrics.y_ss, null);
  assert.ok(result.timeSeries.t.length > 1);
  assert.ok(result.warnings.some((item) => item.includes('不稳定')));
});


test('奈奎斯特曲线穿过临界点时判为临界稳定', () => {
  const result = solveNyquist(tfIr('nyquist', {
    tf: { gain: 1, num: [1], den: [1, -1] },
    range: { omegaMin: 0, omegaMax: 100, points: 400 },
  }));
  assert.equal(result.ok, true, result.error);
  assert.equal(result.P.value, 1);
  assert.equal(result.diagram.criticalPass, true);
  assert.equal(result.stability, 'marginal');
});
