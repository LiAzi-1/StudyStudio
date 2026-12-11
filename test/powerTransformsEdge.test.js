'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const t = require('../src/shared/plugins/powerTransforms.js');
const { ANALYSIS_VERSION } = require('../src/main/plugins/manifest.js');

const near = (actual, expected, eps = 1e-4) => assert.ok(
  Math.abs(actual - expected) <= eps,
  `期望 ${expected}，实际 ${actual}`,
);

const baseIr = (extra = {}) => ({
  kind: 'powerSystem',
  phase: 'original',
  bases: { S: 100, uKV: [10.5, 35, 110, 220] },
  nodes: [],
  elements: [],
  ...extra,
});

test('DEF-018 变比「110/220」识别为反向书写并按 220kV 高压侧计算', () => {
  const ir = baseIr();
  const bases = t.buildBases(ir, { SB: 100, mode: 'approx' });
  const element = { id: 'T1', type: 'transformer2', params: { S: 60, Uk: 12.5, ratio: '110/220' } };
  const out = t.transformerPi(element, bases, 'approx');
  assert.equal(out.ratioDirection, 'reversed');
  assert.ok(out.warnings.length > 0, '反向变比必须给出确认提示');
  assert.match(out.warnings[0], /220/);
  near(out.zOhm, (0.125 * 230 * 230) / 60, 1e-6);
  near(out.zPu.im, (0.125 * 100) / 60, 1e-6);
});

test('DEF-018 常规「220/10.5」不产生方向告警，数值与改动前一致', () => {
  const ir = baseIr();
  const bases = t.buildBases(ir, { SB: 100, mode: 'exact' });
  const element = { id: 'T1', type: 'transformer2', params: { S: 60, Uk: 12.5, ratio: '220/10.5' } };
  const out = t.transformerPi(element, bases, 'exact');
  assert.equal(out.ratioDirection, 'normal');
  assert.deepEqual(out.warnings, []);
  near(out.zPu.im, (0.125 * 100) / 60);
});

test('DEF-019 三绕组出现负阻抗时告警并附 zPair 核对信息', () => {
  const ir = baseIr();
  const bases = t.buildBases(ir, { SB: 100, mode: 'exact' });
  const element = { params: { S: 20, uKV: 220, Uk12: 6, Uk13: 3, Uk23: 10 } };
  const out = t.transformer3Pi(element, bases);
  assert.ok(out.zOhm[0] < 0, '构造样例应出现负支路');
  assert.ok(out.warnings.length > 0);
  assert.match(out.warnings[0], /三角不等式/);
  assert.match(out.warnings[0], /Z12=/);
});

test('DEF-019 正常三绕组参数不产生告警', () => {
  const ir = baseIr();
  const bases = t.buildBases(ir, { SB: 100, mode: 'exact' });
  const element = { params: { S: 20, uKV: 220, Uk12: 14, Uk13: 9, Uk23: 6 } };
  const out = t.transformer3Pi(element, bases);
  assert.ok(out.zOhm.every((value) => value > 0));
  assert.deepEqual(out.warnings, []);
});

test('DEF-026 分步快照深拷贝：改写最终参数不影响历史步骤', () => {
  const ir = baseIr({
    elements: [{
      id: 'T1',
      label: 'T1',
      type: 'transformer2',
      from: 'n1',
      to: 'n2',
      params: { S: 60, Uk: 12.5, ratio: '220/10.5' },
    }],
  });
  const out = t.transform(ir, { SB: 100, mode: 'exact' });
  assert.equal(out.ok, true, (out.errors || []).join('；'));
  const step = out.steps.find((item) => item.diagram && item.diagram.elements.some((element) => element.id === 'T1'));
  assert.ok(step, '应存在变压器等值步骤');
  assert.equal(typeof step.diagram.paramDigest, 'string');
  const snapshotZpu = JSON.stringify(step.diagram.elements.find((element) => element.id === 'T1').params.Zpu);
  out.transformedIr.elements[0].params.Zpu.re = 999;
  const after = JSON.stringify(step.diagram.elements.find((element) => element.id === 'T1').params.Zpu);
  assert.equal(after, snapshotZpu, '历史步骤的嵌套参数不能被最终结果改写');
});

test('DEF-026 相同参数的分步摘要稳定', () => {
  const value = [{ id: 'T1', params: { a: 1, b: { c: 2 } } }];
  assert.equal(t.paramDigest(value), t.paramDigest(value));
  assert.notEqual(t.paramDigest(value), t.paramDigest([{ id: 'T1', params: { a: 2, b: { c: 2 } } }]));
});

test('REQ-CALC-012 线路 79/80/300/301 km 边界分类正确', () => {
  const bases = t.buildBases(baseIr(), { SB: 100, mode: 'exact' });
  const line = (length, extra = {}) => ({ params: { length, r: 0.08, x: 0.4, b: 2.8e-6, uKV: 220, ...extra } });
  assert.equal(t.linePi(line(79), bases).kind, 'short');
  assert.equal(t.linePi(line(80), bases).kind, 'medium');
  assert.equal(t.linePi(line(300), bases).kind, 'medium');

  const longLine = t.linePi(line(301), bases);
  assert.equal(longLine.kind, 'long');
  assert.ok(Number.isFinite(longLine.params.kZ.re) && longLine.params.kZ.re >= 0);
  assert.ok(Number.isFinite(longLine.params.kY.re) && longLine.params.kY.re >= 0);
});

test('REQ-CALC-012 长线路缺少电纳时回退并告警，非法长度报错', () => {
  const bases = t.buildBases(baseIr(), { SB: 100, mode: 'exact' });
  const noB = t.linePi({ params: { length: 301, r: 0.08, x: 0.4, uKV: 220 } }, bases);
  assert.equal(noB.kind, 'long');
  assert.ok(noB.warnings.some((item) => item.includes('电纳')), noB.warnings.join('；'));

  const invalid = t.linePi({ params: { length: 0, r: 0.08, x: 0.4 } }, bases);
  assert.equal(invalid.invalid, true);
  assert.ok(invalid.errors[0].includes('长度'));
});

test('REQ-DFX-022 计算算法版本常量已集中导出', () => {
  assert.equal(ANALYSIS_VERSION, 2);
  assert.equal(t.TRANSFORM_VERSION, 2);
});