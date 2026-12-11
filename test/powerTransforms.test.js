'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const t = require('../src/shared/plugins/powerTransforms.js');
const { validateManifest, ENGINE_IDS } = require('../src/main/plugins/manifest.js');

const ROOT = path.resolve(__dirname, '..');

/** 习题 2-19（韦钢《电力系统分析基础》）的接线图，按原图还原 */
const exercise219 = () => ({
  kind: 'powerSystem',
  phase: 'original',
  bases: { S: 100, uKV: [10.5, 220, 110, 35] },
  nodes: [
    { id: 'nG', label: 'G端', x: 40, y: 120 },
    { id: 'B220', label: '220kV', type: 'bus', voltageKV: 220, x: 350, y: 120 },
    { id: 'B110', label: '110kV', type: 'bus', voltageKV: 110, x: 760, y: 120 },
  ],
  elements: [
    { id: 'G1', label: 'G', type: 'generator', from: 'nG', to: 'B220', params: { S: 60, U: 10.5, Xd: 0.15 }, x: 120, y: 120, confidence: 0.95 },
    { id: 'T1', label: 'T1', type: 'transformer2', from: 'nG', to: 'B220', params: { S: 60, Uk: 12.5, ratio: '220/10.5' }, x: 230, y: 120, confidence: 0.92 },
    { id: 'L1', label: 'L1', type: 'line', from: 'B220', to: 'B110', params: { length: 180, x: 0.4, uKV: 220 }, x: 540, y: 90, confidence: 0.88 },
    { id: 'L4', label: 'L4', type: 'line', from: 'B110', to: 'B110', params: { length: 50, x: 0.4, uKV: 110 }, x: 880, y: 120, confidence: 0.9 },
    { id: 'T2', label: 'T2', type: 'transformer2', from: 'B110', to: 'B110', params: { S: 31.5, Uk: 14, ratio: '110/220' }, x: 700, y: 120, confidence: 0.9 },
    { id: 'T3', label: 'T3', type: 'transformer3', from: 'B220', to: 'B220', params: { S: 20, uKV: 220, Uk12: 14, Uk13: 9, Uk23: 6 }, x: 460, y: 240, confidence: 0.8 },
  ],
  ask: ['分别用精确计算和近似计算作该系统的等值电路'],
  ambiguities: [],
});

const near = (actual, expected, eps = 1e-4) => assert.ok(
  Math.abs(actual - expected) <= eps,
  `期望 ${expected}，实际 ${actual}`,
);

test('基准电压：平均额定电压不重复放大', () => {
  assert.equal(t.averageVoltage(220), 230);
  assert.equal(t.averageVoltage(110), 115);
  assert.equal(t.averageVoltage(35), 37);
  assert.equal(t.averageVoltage(10.5), 10.5);
});

test('标幺值基准：Z_B = U_B² / S_B', () => {
  const exact = t.buildBases(exercise219(), { SB: 100, mode: 'exact' });
  near(exact.byKV['220'].Z, 484);
  near(exact.byKV['110'].Z, 121);

  const approx = t.buildBases(exercise219(), { SB: 100, mode: 'approx' });
  near(approx.byKV['220'].Z, 529);
  near(approx.byKV['110'].Z, 132.25);
});

test('发电机电抗换算：0.15 × 100/60 = 0.25 pu', () => {
  const ir = exercise219();
  const bases = t.buildBases(ir, { SB: 100, mode: 'exact' });
  const out = t.generatorConversion(ir.elements[0], bases);
  near(out.xPu, 0.25);
  near(out.xOhm, 0.15 * 10.5 * 10.5 / 60);
});

test('双绕组变压器 π 型：精确 0.125×100/60，近似按平均额定电压同样折算', () => {
  const ir = exercise219();
  const t1 = ir.elements[1];
  const exact = t.transformerPi(t1, t.buildBases(ir, { SB: 100, mode: 'exact' }), 'exact');
  near(exact.zPu.im, 0.125 * 100 / 60);

  // 教材例 2-6：X_T = U_k%·U_av²/(100·S_N)，分子分母同用 230kV，
  // 不能拿 220kV 算欧姆值再除以 230kV 的基准阻抗（那会得到 0.1906 这种半精确值）。
  const approx = t.transformerPi(t1, t.buildBases(ir, { SB: 100, mode: 'approx' }), 'approx');
  near(approx.zOhm, 0.125 * 230 * 230 / 60, 1e-6);
  near(approx.zPu.im, 0.125 * 100 / 60, 1e-6);
  assert.equal(approx.gPu, 0);
});

test('线路 π 型：180km × 0.4Ω/km = 72Ω，短/中/长分类正确', () => {
  const ir = exercise219();
  const basesExact = t.buildBases(ir, { SB: 100, mode: 'exact' });
  const l1 = t.linePi(ir.elements[2], basesExact);
  assert.equal(l1.kind, 'medium');
  near(l1.zOhm.im, 72);
  near(l1.zPu.im, 72 / 484, 1e-5);

  const l4 = t.linePi(ir.elements[3], basesExact);
  assert.equal(l4.kind, 'short');
  near(l4.zOhm.im, 20);

  const longLine = { params: { length: 400, r: 0.08, x: 0.4, b: 2.8e-6, uKV: 220 } };
  const long = t.linePi(longLine, basesExact);
  assert.equal(long.kind, 'long');
  assert.ok(Number.isFinite(long.params.kZ.re) && Number.isFinite(long.params.kY.re));
  assert.ok(Math.abs(long.params.kZ.re) > 0.5);
});

test('三绕组变压器星形等值：三支路阻抗均为正', () => {
  const ir = exercise219();
  const bases = t.buildBases(ir, { SB: 100, mode: 'exact' });
  const out = t.transformer3Pi(ir.elements[5], bases);
  assert.equal(out.zOhm.length, 3);
  out.zOhm.forEach((v) => assert.ok(v > 0, `支路阻抗应为正：${v}`));
});

test('完整变换：只产出变换副本，不修改原题图，步骤可展示', () => {
  const ir = exercise219();
  const before = JSON.stringify(ir);
  const out = t.transform(ir, { SB: 100, mode: 'approx' });
  assert.equal(out.ok, true);
  assert.equal(JSON.stringify(ir), before, '原题图不能被改写');
  assert.equal(out.transformedIr.phase, 'transformed');
  assert.equal(out.transformedIr.parentId, null);
  assert.ok(out.steps.length >= 7);
  out.steps.forEach((step) => assert.ok(step.diagram, '每一步都要带图'));
  assert.ok(out.transformedIr.elements.every((element) => element.params.transformed));
});

test('分步图冻结每一步的参数：第 2 步只变换了发电机，且标记等值符号', () => {
  const out = t.transform(exercise219(), { SB: 100, mode: 'approx' });
  assert.equal(out.transformedIr.equivalentSymbols, true, '变换图要带等值符号标记，旧缓存据此作废');
  const step2 = out.steps[1].diagram;
  const g = step2.elements.find((e) => e.id === 'G1');
  const t1 = step2.elements.find((e) => e.id === 'T1');
  assert.equal(g.params.transformed, true);
  assert.ok(!t1.params.transformed, '还没轮到的元件不能提前变成等值参数');
  assert.equal(step2.equivalentSymbols, true);
});

test('非法输入：非 powerSystem 不参与变换', () => {
  const out = t.transform({ kind: 'circuit', elements: [] }, {});
  assert.equal(out.ok, false);
});

test('插件清单已注册 powerSystem 引擎', () => {
  assert.ok(ENGINE_IDS.includes('powerSystem'));
  const raw = JSON.parse(require('fs').readFileSync(path.join(__dirname, 'fixtures', 'plugins', 'electrical-analysis.plugin.json'), 'utf8'));
  assert.ok(raw.engines.includes('powerSystem'));
  const checked = validateManifest(raw);
  assert.equal(checked.ok, true, JSON.stringify(checked.errors));
});
