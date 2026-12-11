'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const flow = require('../src/shared/plugins/powerFlow.js');

const near = (actual, expected, eps = 5e-4) => assert.ok(
  Math.abs(actual - expected) <= eps,
  `期望 ${expected}，实际 ${actual}`,
);

/**
 * 第 3 章 第 26 题（教材图 3-30）：110kV 线路 80km 经变压器向 36kV 低压负荷供电。
 * 参数与题库 IR（q_1796123260610_d185ea23_25）完全一致。
 */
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

test('第26题：逐段推算的每一步都与教材参考答案一致', () => {
  const res = flow.solvePowerFlow(exercise26());
  assert.equal(res.ok, true, (res.errors || []).join('；'));
  assert.equal(res.direction, 'backward');

  const [transformer, line] = res.segments;
  assert.equal(transformer.branch.id, 'T1');
  assert.equal(line.branch.id, 'L1');

  // 归算到高压侧的低压母线电压
  near(res.known.referredKV, 102.8571, 1e-3);
  // 变压器段
  near(transformer.U2, 102.8571, 1e-3);
  near(transformer.dU, 7.667, 1e-3);
  near(transformer.sU, 8.725, 1e-3);
  near(transformer.U1, 110.868, 1e-3);
  near(transformer.dST.re, 0.164, 1e-3);
  near(transformer.dST.im, 2.111, 1e-3);
  near(transformer.dST0.re, 0.06, 1e-6);
  near(transformer.dST0.im, 0.6, 1e-6);
  near(transformer.S1.re, 15.224, 1e-3);
  near(transformer.S1.im, 13.961, 1e-3);
  // 线路段
  near(line.qB2, -1.357, 1e-3);
  near(line.S1in.re, 15.224, 1e-3);
  near(line.S1in.im, 12.604, 1e-3);
  near(line.dSL.re, 0.686, 1e-3);
  near(line.dSL.im, 1.047, 1e-3);
  near(line.dU, 6.713, 1e-3);
  near(line.sU, 2.070, 1e-3);
  near(line.U1, 117.599, 1e-3);
  // 首端结果
  near(res.source.U, 117.599, 1e-3);
  near(res.source.S.re, 15.910, 1e-3);
  near(res.source.S.im, 12.294, 1e-3);
  // 功率平衡必须严格闭合
  assert.equal(res.check.balanceOk, true, `闭合差 ${res.check.gap.re} / ${res.check.gap.im}`);
});

test('第26题：分步讲解给出全部中间量，且答案与参考答案写法一致', () => {
  const res = flow.solvePowerFlow(exercise26());
  const out = flow.describePowerFlow(res, exercise26());
  const titles = out.steps.map((step) => step.title);
  assert.ok(titles.some((t) => t.includes('参数整理')));
  assert.ok(titles.some((t) => t.includes('归算')));
  assert.ok(titles.some((t) => t.includes('功率损耗')));
  assert.ok(titles.some((t) => t.includes('电压降落')));
  assert.ok(titles.some((t) => t.includes('校核')));

  const text = out.steps.map((step) => `${step.detail}${step.value}`).join('\n');
  ['102.857', '7.667', '8.725', '110.868', '0.164', '2.111', '1.357', '15.224', '12.604', '0.686', '1.047', '6.713', '2.070', '117.599']
    .forEach((token) => assert.ok(text.includes(token), `分步里缺少中间量 ${token}`));

  assert.match(out.answer, /U_\{A\}=117\.60/);
  assert.match(out.answer, /15\.91 \+ j12\.29/);
  // 每一步都要有可渲染的等值图
  out.steps.forEach((step) => {
    assert.equal(step.diagram.kind, 'powerSystem');
    assert.ok(step.diagram.nodes.length >= 3);
    assert.ok(step.diagram.elements.length >= 3);
  });
});

test('第26题：等值电路图换成归算后的有名值，负荷与两处半电纳都在', () => {
  const res = flow.solvePowerFlow(exercise26());
  const ir = res.equivalentIr;
  assert.equal(ir.equivalentSymbols, true);
  assert.equal(ir.phase, 'transformed');
  assert.equal(ir.circuit, undefined, '旧 circuit 必须丢弃，否则渲染层会用旧参数重画');

  const line = ir.elements.find((e) => e.id === 'L1');
  const transformer = ir.elements.find((e) => e.id === 'T1');
  const load = ir.elements.find((e) => e.id === 'LD1');

  assert.equal(line.params.transformed, true);
  near(line.params.Zohm.re, 21.6, 1e-6);
  near(line.params.Zohm.im, 32.96, 1e-6);
  near(line.params.Yohm.im, 2.208e-4, 1e-9);

  assert.equal(transformer.params.transformed, true);
  near(transformer.params.Rohm, 4.9308, 1e-3);
  near(transformer.params.Xohm, 63.525, 1e-3);
  near(transformer.params.G, 4.9587e-6, 1e-10);
  near(transformer.params.B, 4.9587e-5, 1e-9);

  assert.ok(load, '负荷必须留在等值图上');
  near(load.params.p, 15, 1e-6);
  near(load.params.q, 11.25, 1e-6);

  // 节点标运行电压（归算到基本级）
  const busOf = (id) => ir.nodes.find((n) => n.id === id);
  near(busOf('A').voltageKV, 117.599, 1e-3);
  near(busOf('a').voltageKV, 110.868, 1e-3);
  near(busOf('b').voltageKV, 102.857, 1e-3);
  // 同一行排布，元件骑在两端节点中间
  assert.equal(new Set(ir.nodes.map((n) => n.y)).size, 1);
  near(line.x, (busOf('A').x + busOf('a').x) / 2, 1e-6);
});

test('已知首端电压：迭代结果与「再用该末端电压反推」互相自洽', () => {
  const forward = {
    kind: 'powerSystem',
    nodes: [
      { id: 'A', label: 'A', type: 'bus', voltageKV: 110, x: 0, y: 0 },
      { id: 'b', label: 'b', type: 'bus', voltageKV: 110, x: 300, y: 0 },
    ],
    elements: [
      { id: 'L1', label: 'L1', type: 'line', from: 'A', to: 'b', x: 150, y: 0, params: { length: 100, r: 0.17, x: 0.41, b: 2.8e-6, uKV: 110 } },
      { id: 'LD1', label: '负荷', type: 'load', from: 'b', to: '', x: 460, y: 0, params: { p: 20, q: 10, unit: 'MVA' } },
    ],
    given: [{ symbol: 'U_A', value: 115, unit: 'kV', text: '电源电压' }],
    ask: ['求末端电压和功率分布'],
  };
  const res = flow.solvePowerFlow(forward);
  assert.equal(res.ok, true, (res.errors || []).join('；'));
  assert.equal(res.direction, 'forward');
  assert.ok(res.iterations > 0);
  near(res.source.U, 115, 1e-9);
  assert.ok(res.buses.get('b').U < 115, '末端电压应低于首端');
  assert.equal(res.check.balanceOk, true);

  // 用求出的末端电压反推，首端应回到 115 kV、同一个首端功率
  const backward = JSON.parse(JSON.stringify(forward));
  backward.given = [{ symbol: 'U_b', value: res.buses.get('b').U, unit: 'kV', text: '末端电压' }];
  const back = flow.solvePowerFlow(backward);
  assert.equal(back.ok, true);
  near(back.source.U, 115, 2e-3);
  near(back.source.S.re, res.source.S.re, 2e-3);
  near(back.source.S.im, res.source.S.im, 2e-3);
});

test('线路挂在低压侧：阻抗按变比平方归算，功率平衡仍闭合', () => {
  const ir = {
    kind: 'powerSystem',
    nodes: [
      { id: 'A', label: 'A', type: 'bus', voltageKV: 110, x: 0, y: 0 },
      { id: 'm', label: 'm', type: 'bus', voltageKV: 10.5, x: 200, y: 0 },
      { id: 'c', label: 'c', type: 'bus', voltageKV: 10.5, x: 400, y: 0 },
    ],
    elements: [
      { id: 'T1', label: 'T1', type: 'transformer2', from: 'A', to: 'm', x: 100, y: 0, params: { S: 10, ratio: '110/10.5', Uk: 10.5, P0: 20, I0: 1, Pk: 60 } },
      { id: 'L2', label: 'L2', type: 'line', from: 'm', to: 'c', x: 300, y: 0, params: { length: 10, r: 0.27, x: 0.35, b: 0, uKV: 10.5 } },
      { id: 'LD1', label: '负荷', type: 'load', from: 'c', to: '', x: 500, y: 0, params: { p: 5, q: 3, unit: 'MVA' } },
    ],
    given: [{ symbol: 'U_c', value: 10, unit: 'kV', text: '末端电压' }],
    ask: ['求电源电压'],
  };
  const res = flow.solvePowerFlow(ir);
  assert.equal(res.ok, true, (res.errors || []).join('；'));
  // 10.5kV 侧线路归算到 110kV 侧：k = 110/10.5，阻抗乘 k²
  const line = res.branchParams.get('L2');
  near(line.referFactor, (110 / 10.5) ** 2, 1e-6);
  near(line.Z.re, 2.7 * (110 / 10.5) ** 2, 1e-6);
  assert.equal(res.check.balanceOk, true);
  assert.ok(res.source.U > 110, '末端 10kV 偏低，首端应高于额定');
});

test('环网、缺已知电压、缺参数都明确报错，不静默给近似解', () => {  const ring = {
    kind: 'powerSystem',
    nodes: [
      { id: 'A', label: 'A', type: 'bus', voltageKV: 110, x: 0, y: 0 },
      { id: 'b', label: 'b', type: 'bus', voltageKV: 110, x: 200, y: 0 },
      { id: 'c', label: 'c', type: 'bus', voltageKV: 110, x: 200, y: 200 },
    ],
    elements: [
      { id: 'L1', type: 'line', from: 'A', to: 'b', params: { length: 50, r: 0.17, x: 0.4, b: 0, uKV: 110 } },
      { id: 'L2', type: 'line', from: 'b', to: 'c', params: { length: 50, r: 0.17, x: 0.4, b: 0, uKV: 110 } },
      { id: 'L3', type: 'line', from: 'c', to: 'A', params: { length: 50, r: 0.17, x: 0.4, b: 0, uKV: 110 } },
      { id: 'LD1', type: 'load', from: 'b', to: '', params: { p: 10, q: 5, unit: 'MVA' } },
    ],
    given: [{ symbol: 'U_A', value: 110, unit: 'kV' }],
  };
  const ringOut = flow.solvePowerFlow(ring);
  assert.equal(ringOut.ok, false);
  assert.match(ringOut.errors.join('；'), /环网|进线/);

  const noVoltage = exercise26();
  noVoltage.given = [];
  const noVoltOut = flow.solvePowerFlow(noVoltage);
  assert.equal(noVoltOut.ok, false);
  assert.match(noVoltOut.errors.join('；'), /已知电压/);

  const noParam = exercise26();
  delete noParam.elements[0].params.r;
  delete noParam.elements[0].params.x;
  delete noParam.elements[0].params.b;
  const noParamOut = flow.solvePowerFlow(noParam);
  assert.equal(noParamOut.ok, false);
  assert.match(noParamOut.errors.join('；'), /缺少/);

  const three = exercise26();
  three.elements[1] = { ...three.elements[1], type: 'transformer3' };
  const threeOut = flow.solvePowerFlow(three);
  assert.equal(threeOut.ok, false);
  assert.match(threeOut.errors.join('；'), /三绕组/);
});

test('解题入口：潮流题走本地解，只要求作等值电路的题不抢', () => {
  const engine = require('../src/main/plugins/engines/powerSolution.js');

  const solved = engine.solveLocally(exercise26());
  assert.equal(solved.ok, true, solved.reason);
  assert.equal(solved.solution.kind, 'powerSolution');
  assert.match(solved.solution.answer, /117\.60/);
  assert.equal(solved.solution.steps.length, 7);
  assert.equal(solved.solution.finalIr.phase, 'transformed');

  // 第 2 章那种「只作等值电路」的题必须留给等量变换，不能被潮流接管
  const equivalent = exercise26();
  equivalent.ask = ['分别用精确计算和近似计算作该系统的等值电路'];
  const skipped = engine.solveLocally(equivalent);
  assert.equal(skipped.ok, false);
  assert.match(skipped.reason, /等值电路/);

  // 环网：本地解不出，交回模型兜底，但原因要带出去
  const ring = exercise26();
  ring.elements = [
    ...ring.elements,
    { id: 'L2', type: 'line', from: 'a', to: 'A', params: { length: 80, r: 0.27, x: 0.412, b: 2.76e-6, uKV: 110 } },
  ];
  const ringOut = engine.solveLocally(ring);
  assert.equal(ringOut.ok, false);
  assert.ok(ringOut.reason.length > 0);
});

test('等值电路：同一母线挂多个负荷只画一个合并负荷', () => {
  const ir = {
    kind: 'powerSystem',
    phase: 'original',
    nodes: [
      { id: 'S', label: 'S', type: 'bus', voltageKV: 35, x: 0, y: 0 },
      { id: 'b', label: 'b', type: 'bus', voltageKV: 35, x: 200, y: 0 },
    ],
    elements: [
      { id: 'L1', label: 'L1', type: 'line', from: 'S', to: 'b', x: 100, y: 0, params: { length: 15, r: 0.21, x: 0.4, b: 2.8e-6, uKV: 35 } },
      { id: 'D1', label: '动力负荷', type: 'load', from: 'b', to: '', x: 0, y: 0, params: { p: 2, q: 1, unit: 'MVA' } },
      { id: 'D2', label: '照明负荷', type: 'load', from: 'b', to: '', x: 0, y: 0, params: { p: 3, q: 2, unit: 'MVA' } },
    ],
    given: [{ symbol: 'U_b', value: 33, unit: 'kV' }],
    ask: ['求首端电压'],
  };
  const res = flow.solvePowerFlow(ir);
  assert.equal(res.ok, true, (res.errors || []).join('；'));
  const out = flow.describePowerFlow(res, ir);
  const loads = out.finalIr.elements.filter((item) => item.type === 'load');
  assert.equal(loads.length, 1, `应合并成一个负荷，实际 ${loads.length} 个`);
  near(loads[0].params.p, 5, 1e-6);
  near(loads[0].params.q, 3, 1e-6);
  assert.match(String(loads[0].label), /5\+j3/, '合并后标签应写总负荷');
});

test('第26题：结果指标卡给出电源电压 / 功率 / 末端电压 / 电压偏移', () => {
  const out = flow.describePowerFlow(flow.solvePowerFlow(exercise26()), exercise26());
  const labels = out.metrics.map((item) => item.label).join('|');
  assert.match(labels, /电源母线电压/);
  assert.match(labels, /电源功率/);
  assert.match(labels, /末端电压/);
  assert.match(labels, /电压偏移/);
  const byLabel = (key) => out.metrics.find((item) => item.label.includes(key));
  assert.equal(byLabel('电源母线电压').value, '117.60');
  assert.equal(byLabel('电源母线电压').unit, 'kV');
  assert.match(byLabel('电源功率').value, /15\.91 \+ j12\.29/);
  assert.equal(byLabel('电压偏移').value, '+6.91');
});

test('已知首端电压时指标换成总损耗与迭代次数，不再给偏移率', () => {
  const ir = {
    kind: 'powerSystem',
    phase: 'original',
    nodes: [
      { id: 'S', label: 'S', type: 'bus', voltageKV: 110, x: 0, y: 0 },
      { id: 'b', label: 'b', type: 'bus', voltageKV: 110, x: 200, y: 0 },
    ],
    elements: [
      { id: 'L1', label: 'L1', type: 'line', from: 'S', to: 'b', x: 100, y: 0, params: { length: 40, r: 0.27, x: 0.412, b: 2.76e-6, uKV: 110 } },
      { id: 'D1', label: '负荷 10+j6', type: 'load', from: 'b', to: '', x: 300, y: 0, params: { p: 10, q: 6, unit: 'MVA' } },
    ],
    given: [{ symbol: 'U_S', value: 115, unit: 'kV' }],
    ask: ['求各母线电压和功率分布'],
  };
  const out = flow.describePowerFlow(flow.solvePowerFlow(ir), ir);
  const labels = out.metrics.map((item) => item.label).join('|');
  assert.match(labels, /总损耗/);
  assert.match(labels, /迭代次数/);
  assert.doesNotMatch(labels, /电压偏移/);
});
