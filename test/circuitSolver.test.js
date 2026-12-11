'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { solveCircuit } = require('../src/shared/plugins/circuitSolver.js');
const { buildCircuit, nodeVoltage, assertClose } = require('./helpers/circuitFixtures.js');

const resistor = (id, value, from, to) => ({ id, label: id, type: 'resistor', value, unit: 'Ω', from, to });
const source = (id, value, from, to) => ({ id, label: id, type: 'voltage_source', value, unit: 'V', from, to });

test('DEF-001 电压源两端均非参考地：V_A=5、V_B=-5', () => {
  const out = solveCircuit(buildCircuit({
    nodes: [{ id: 'A' }, { id: 'B' }, { id: 'C' }, { id: 'D' }],
    elements: [
      source('Vs', 10, 'A', 'B'),
      resistor('R1', 1, 'A', 'C'),
      resistor('R2', 1, 'B', 'C'),
      resistor('R3', 1, 'C', 'D'),
    ],
  }));
  assert.equal(out.ok, true, out.errors.join('；'));
  assertClose(nodeVoltage(out, 'A'), 5);
  assertClose(nodeVoltage(out, 'B'), -5);
  assertClose(nodeVoltage(out, 'C'), 0);
  assertClose(nodeVoltage(out, 'D'), 0);
  assert.equal(out.verification.ok, true, JSON.stringify(out.verification));
  assert.ok(out.verification.kclResidual <= 1e-6);
  assert.deepEqual(out.warnings, []);
});

test('电压源单端接地：退化为 V_A = value，端口等效同时可算', () => {
  const out = solveCircuit(buildCircuit({
    nodes: [{ id: 'S' }, { id: 'A' }, { id: 'G' }],
    elements: [source('Vs', 10, 'S', 'G'), resistor('R1', 5, 'S', 'A')],
    port: { plus: 'A', minus: 'G' },
  }));
  assert.equal(out.ok, true, out.errors.join('；'));
  assertClose(nodeVoltage(out, 'S'), 10);
  assertClose(nodeVoltage(out, 'G'), 0);
  assertClose(out.port.uoc, 10);
  assertClose(out.port.isc, 2);
  assertClose(out.port.req, 5);
  assert.deepEqual(out.port.conflicts, []);
});

test('电压源串联：两级 5V 叠加得 10V', () => {
  const out = solveCircuit(buildCircuit({
    nodes: [{ id: 'A' }, { id: 'M' }, { id: 'G' }],
    elements: [
      source('Vs1', 5, 'A', 'M'),
      source('Vs2', 5, 'M', 'G'),
      resistor('R1', 10, 'A', 'G'),
    ],
    port: { plus: 'A', minus: 'G' },
  }));
  assert.equal(out.ok, true, out.errors.join('；'));
  assertClose(nodeVoltage(out, 'A'), 10);
  assertClose(nodeVoltage(out, 'M'), 5);
  assert.equal(out.verification.ok, true, JSON.stringify(out.verification));
});

test('两个独立电压源经电阻连接：各节点电压正确', () => {
  const out = solveCircuit(buildCircuit({
    nodes: [{ id: 'A' }, { id: 'B' }, { id: 'C' }, { id: 'G' }],
    elements: [
      source('Vs1', 10, 'A', 'G'),
      source('Vs2', 6, 'C', 'G'),
      resistor('R1', 2, 'A', 'B'),
      resistor('R2', 2, 'B', 'C'),
    ],
    port: { plus: 'A', minus: 'G' },
  }));
  assert.equal(out.ok, true, out.errors.join('；'));
  assertClose(nodeVoltage(out, 'A'), 10);
  assertClose(nodeVoltage(out, 'C'), 6);
  assertClose(nodeVoltage(out, 'B'), 8);
  assert.equal(out.verification.ok, true, JSON.stringify(out.verification));
});

test('电压源并联冲突：矩阵奇异时返回可读错误而不是错误数值', () => {
  const out = solveCircuit(buildCircuit({
    nodes: [{ id: 'A' }, { id: 'G' }],
    elements: [
      source('Vs1', 10, 'A', 'G'),
      source('Vs2', 5, 'A', 'G'),
      resistor('R1', 1, 'A', 'G'),
    ],
  }));
  assert.equal(out.ok, false);
  assert.ok(out.errors.some((item) => /无法求解|冲突|参考节点/.test(item)), out.errors.join('；'));
});

test('两电阻分压：步骤数值与节点电压一致', () => {
  const out = solveCircuit(buildCircuit({
    nodes: [{ id: 'A' }, { id: 'B' }, { id: 'G' }],
    elements: [source('Vs', 12, 'A', 'G'), resistor('R1', 2, 'A', 'B'), resistor('R2', 4, 'B', 'G')],
    port: { plus: 'A', minus: 'G' },
  }));
  assert.equal(out.ok, true, out.errors.join('；'));
  assertClose(nodeVoltage(out, 'B'), 8);
  const divider = out.steps.find((step) => step.title.startsWith('分压'));
  assert.ok(divider, '真实串联分压应生成步骤');
  assert.match(divider.value, /4 V/);
  assert.match(divider.value, /8 V/);
  assert.ok(!divider.detail.includes('近似'));
});

test('DEF-009 两个 100Ω 并联显示为 50Ω，且先并联后串联', () => {
  const out = solveCircuit(buildCircuit({
    nodes: [{ id: 'A' }, { id: 'B' }, { id: 'G' }],
    elements: [
      source('Vs', 10, 'A', 'G'),
      resistor('R1', 100, 'A', 'B'),
      resistor('R2', 100, 'A', 'B'),
      resistor('R3', 1, 'B', 'G'),
    ],
    port: { plus: 'A', minus: 'G' },
  }));
  assert.equal(out.ok, true, out.errors.join('；'));
  assert.equal(out.steps[0].stepKind, 'parallel');
  assert.match(out.steps[0].title, /并联/);
  assert.match(out.steps[0].value, /50 Ω/);
  assert.ok(!out.steps.some((step) => /串联：R1 \+ R2/.test(step.title)), '并联电阻不能展示为串联');
  assert.ok(out.steps.some((step) => step.stepKind === 'series' && /51 Ω/.test(step.value)));
});

test('DEF-017 共用节点有第三支路时不生成分压步骤（allowApprox 才标注近似）', () => {
  const ir = buildCircuit({
    nodes: [{ id: 'A' }, { id: 'B' }, { id: 'G' }],
    elements: [
      source('Vs', 10, 'A', 'G'),
      resistor('R1', 1, 'A', 'B'),
      resistor('R2', 1, 'B', 'G'),
      resistor('R3', 2, 'B', 'G'),
    ],
    port: { plus: 'A', minus: 'G' },
  });
  const strict = solveCircuit(ir);
  assert.equal(strict.ok, true, strict.errors.join('；'));
  assert.ok(!strict.steps.some((step) => step.title.startsWith('分压')), '非严格串联不应生成分压讲解');

  const approx = solveCircuit(ir, { allowApprox: true });
  const step = approx.steps.find((item) => item.title.startsWith('分压'));
  assert.ok(step, '开启 allowApprox 后应生成近似分压步骤');
  assert.match(step.detail, /近似/);
});

test('REQ-CALC-005 端口等效三法一致（戴维南 5V / 2A / 2.5Ω）', () => {
  const out = solveCircuit(buildCircuit({
    nodes: [{ id: 'A' }, { id: 'B' }, { id: 'G' }],
    elements: [
      source('Vs', 10, 'A', 'G'),
      resistor('R1', 5, 'A', 'B'),
      resistor('R2', 5, 'B', 'G'),
    ],
    port: { plus: 'B', minus: 'G' },
  }));
  assert.equal(out.ok, true, out.errors.join('；'));
  assertClose(out.port.uoc, 5);
  assertClose(out.port.isc, 2);
  assertClose(out.port.req, 2.5);
  assertClose(out.port.reqByInjection, 2.5);
  assert.deepEqual(out.port.conflicts, []);
});

test('REQ-CALC-003 两电阻真串联：先并后串结果与最终等效电阻一致', () => {
  const out = solveCircuit(buildCircuit({
    nodes: [{ id: 'A' }, { id: 'B' }, { id: 'G' }],
    elements: [
      source('Vs', 6, 'A', 'G'),
      resistor('R1', 2, 'A', 'B'),
      resistor('R2', 4, 'B', 'G'),
    ],
    port: { plus: 'A', minus: 'G' },
  }));
  const values = out.steps
    .filter((step) => step.stepKind === 'series')
    .map((step) => Number((step.value.match(/^([\d.]+)/) || [])[1]));
  assert.ok(values.includes(6), `串联步骤应得 6Ω，实际 ${JSON.stringify(values)}`);
});