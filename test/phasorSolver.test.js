'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { solvePhasor, parseAngle, parseMagnitude } = require('../src/shared/plugins/phasorSolver.js');

function given(phasors, extra = {}) {
  return { mode: 'given', phasors, ...extra };
}

test('DEF-008 角度带 ° 时正确解析为 30°', () => {
  const out = solvePhasor(given([
    { id: 'U1', label: 'U1', quantity: 'voltage', magnitude: 220, unit: 'V', angle: '30°' },
  ]));
  assert.equal(out.ok, true, out.errors.join('；'));
  assert.equal(out.phasors[0].angle, 30);
  assert.equal(out.reference.angle, 0);
});

test('DEF-008 弧度带单位 rad 时折算为角度', () => {
  const out = solvePhasor(given([
    { id: 'I1', label: 'I1', quantity: 'current', magnitude: 10, angle: '0.523rad' },
  ]));
  assert.equal(out.ok, true, out.errors.join('；'));
  assert.ok(Math.abs(out.phasors[0].angle - 29.96) <= 1e-2, `实际 ${out.phasors[0].angle}`);
});

test('DEF-008 无法识别的角度必须报错，不能静默归零', () => {
  const out = solvePhasor(given([
    { id: 'U1', label: 'U1', quantity: 'voltage', magnitude: 220, angle: '三十度' },
  ]));
  assert.equal(out.ok, false);
  assert.ok(out.errors.some((item) => item.includes('角度无法识别')), out.errors.join('；'));
});

test('REQ-CALC-007 负幅值拒绝，0 幅值允许并标注零相量', () => {
  const negative = solvePhasor(given([
    { id: 'U1', label: 'U1', quantity: 'voltage', magnitude: -1, angle: 0 },
  ]));
  assert.equal(negative.ok, false);
  assert.ok(negative.errors.some((item) => item.includes('幅值')), negative.errors.join('；'));

  const zero = solvePhasor(given([
    { id: 'U1', label: 'U1', quantity: 'voltage', magnitude: 0, angle: 0 },
  ]));
  assert.equal(zero.ok, true, zero.errors.join('；'));
  assert.ok(zero.warnings.some((item) => item.includes('零相量')), zero.warnings.join('；'));
});

test('参考相量角度非法时报错并置空参考', () => {
  const out = solvePhasor(given([
    { id: 'U1', label: 'U1', quantity: 'voltage', magnitude: 220, angle: 0 },
  ], { reference: { label: 'U1', angle: '未知' } }));
  assert.equal(out.ok, false);
  assert.ok(out.errors.some((item) => item.includes('参考相量')), out.errors.join('；'));
});

test('parseAngle / parseMagnitude 支持常见书写', () => {
  assert.equal(parseAngle('30 度').value, 30);
  assert.equal(parseAngle('30deg').value, 30);
  assert.equal(parseAngle('30').value, 30);
  assert.equal(parseAngle(30).value, 30);
  assert.equal(parseAngle('').value, 0, '缺省角度沿用 0°');
  assert.ok(Math.abs(parseAngle('0.523rad').value - 29.96) <= 1e-2);
  assert.equal(parseAngle('abc').ok, false);

  assert.equal(parseMagnitude('220V').value, 220);
  assert.equal(parseMagnitude('10A').value, 10);
  assert.equal(parseMagnitude(-1).ok, false);
  assert.equal(parseMagnitude('').ok, false);
});

test('REQ-CALC-008 三组合法定性组合结论与轨迹一致', () => {
  const cases = [
    { change: 'active', hold: 'reactive', direction: 'increase', keyword: '有功功率增大' },
    { change: 'reactive', hold: 'active', direction: 'increase', keyword: '无功功率增大' },
    { change: 'active', hold: 'excitation', direction: 'increase', keyword: '有功功率增大' },
  ];
  cases.forEach((item) => {
    const out = solvePhasor({
      mode: 'qualitative',
      qualitative: {
        machine: 'cylindrical-sync-generator',
        change: item.change,
        hold: item.hold,
        direction: item.direction,
      },
    });
    assert.equal(out.ok, true, `${item.change}/${item.hold}：${out.errors.join('；')}`);
    assert.ok(out.steps.length >= 6, `步数 ${out.steps.length}`);
    assert.ok(out.steps.filter((step) => step.diagram).length >= 5);
    assert.ok(out.steps[out.steps.length - 1].title.includes('结论'));
    assert.ok(out.scenarioLabel.includes(item.keyword), out.scenarioLabel);
    assert.ok(out.summary.some((line) => line.includes('结论')), out.summary.join('；'));
  });
});

test('REQ-CALC-008 不支持的定性组合给出可读提示', () => {
  const out = solvePhasor({
    mode: 'qualitative',
    qualitative: { machine: 'cylindrical-sync-generator', change: 'active', hold: 'active', direction: 'increase' },
  });
  assert.equal(out.ok, false);
  assert.ok(out.errors.some((item) => item.includes('不支持的组合')), out.errors.join('；'));
});