'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const S = require('../src/shared/plugins/mathSolver.js');
const D = require('../src/shared/plugins/mathDiagram.js');

function solve(expr, extra = {}) {
  return S.solveMath({
    kind: 'math',
    mode: 'function',
    var: 'x',
    expr,
    domain: { x: [-10, 10] },
    ...extra,
  });
}

test('normalizeMathIr 拒绝非法 kind / mode / 定义域', () => {
  assert.throws(() => S.normalizeMathIr({ kind: 'circuit', mode: 'function' }), (err) => err.code === 'E_MATH_IR_INVALID');
  assert.throws(() => S.normalizeMathIr({ kind: 'math', mode: 'unknown' }), (err) => err.code === 'E_MATH_MODE_INVALID');
  assert.throws(
    () => S.normalizeMathIr({ kind: 'math', mode: 'function', domain: { x: [2, 1] } }),
    (err) => err.code === 'E_MATH_PARAM_RANGE',
  );
});

test('normalizeMathIr 补齐默认值并剥离结果字段', () => {
  const ir = S.normalizeMathIr({
    kind: 'math',
    mode: 'function',
    expr: ' x^2 ',
    result: { ok: true },
    diagram: { layers: [] },
    ambiguities: [{ question: '区间是否开？', options: ['开', '闭'] }],
  });
  assert.equal(ir.var, 'x');
  assert.equal(ir.expr, 'x^2');
  assert.deepEqual(ir.params.feature, ['drawn', 'properties', 'extrema', 'inflection', 'asymptote']);
  assert.equal(ir.figure.projection, '2d');
  assert.equal(Object.prototype.hasOwnProperty.call(ir, 'diagram'), false);
  assert.equal(ir.ambiguities.length, 1);
});

test('x^3-3x 识别极值、拐点与单调区间', () => {
  const result = solve('x^3-3*x');
  assert.equal(result.ok, true);
  const text = result.summary.join('；');
  assert.match(text, /极大值点 \(-1, 2\)/);
  assert.match(text, /极小值点 \(1, -2\)/);
  assert.match(text, /拐点：\(0, 0\)/);
  assert.match(text, /在 \[-10, -1\] 上单调递增/);
  assert.match(text, /在 \[-1, 1\] 上单调递减/);
  const ids = result.diagram.layers.map((layer) => layer.id);
  assert.ok(ids.includes('pt_ext_0'));
  assert.ok(ids.includes('pt_ext_1'));
  assert.ok(ids.includes('pt_inf_0'));
});

test('x^2 无拐点且单调性正确', () => {
  const result = solve('x^2');
  const text = result.summary.join('；');
  assert.match(text, /在 \[-10, 0\] 上单调递减/);
  assert.match(text, /在 \[0, 10\] 上单调递增/);
  assert.match(text, /无拐点/);
});

test('1/x 断线并识别垂直与水平渐近线', () => {
  const result = solve('1/x');
  assert.equal(result.ok, true);
  const curve = result.diagram.layers.find((layer) => layer.type === 'curve');
  assert.ok(curve.points.some((point) => point === null), '曲线应在 x=0 处断线');
  const labels = result.diagram.layers.filter((layer) => layer.type === 'segment').map((layer) => layer.label);
  assert.ok(labels.includes('x=0'));
  assert.ok(labels.includes('y=0'));
});

test('(x^2+1)/x 识别斜渐近线 y=x', () => {
  const result = solve('(x^2+1)/x');
  const labels = result.diagram.layers.filter((layer) => layer.type === 'segment').map((layer) => layer.label);
  assert.ok(labels.includes('y=x'));
  assert.equal(labels.filter((label) => label === 'y=x').length, 1);
  const text = result.summary.join('；');
  assert.match(text, /斜渐近线：y=x/);
});

test('sin(1/x) 标记近似并给出振荡警告，采样不超上限', () => {
  const result = solve('sin(1/x)');
  assert.equal(result.ok, true);
  assert.equal(result.approx, true);
  assert.ok(result.warnings.some((item) => item.includes('振荡')));
  const curve = result.diagram.layers.find((layer) => layer.type === 'curve');
  assert.ok(curve.points.length <= 2000, String(curve.points.length));
});

test('非法表达式返回可读错误而不是抛异常', () => {
  const result = solve('x^^2');
  assert.equal(result.ok, false);
  assert.equal(result.code, 'E_MATH_EXPR_PARSE');
  assert.equal(result.diagram, null);
  assert.deepEqual(result.steps, []);
});

test('region3d 等后续 mode 返回 E_MATH_FEATURE_OUT_OF_SCOPE', () => {
  const result = S.solveMath({ kind: 'math', mode: 'region3d' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'E_MATH_FEATURE_OUT_OF_SCOPE');
  assert.match(result.error, /M3/);
});

test('成功骨架字段齐全且 diagram 可校验', () => {
  const result = solve('x^3-3*x');
  for (const key of ['ok', 'mode', 'summary', 'steps', 'assumptions', 'ambiguities', 'warnings', 'diagram', 'digits', 'approx']) {
    assert.ok(Object.prototype.hasOwnProperty.call(result, key), key);
  }
  assert.equal(result.mathSchemaVersion, 1);
  assert.deepEqual(result.digits, { default: 4, axis: 3 });
  const checked = D.validateDiagram(result.diagram);
  assert.equal(checked.ok, true, checked.errors.join('；'));
});

test('相同 IR 的输出确定且可序列化', () => {
  const first = solve('x^3-3*x');
  const second = solve('x^3-3*x');
  assert.deepEqual(first, second);
  assert.doesNotThrow(() => JSON.stringify(first));
});

test('定义域缺省时自动推导并写入 assumptions', () => {
  const result = S.solveMath({ kind: 'math', mode: 'function', expr: 'sqrt(x)' });
  assert.equal(result.ok, true);
  assert.ok(result.assumptions.some((item) => item.includes('定义域')));
  const curve = result.diagram.layers.find((layer) => layer.type === 'curve');
  assert.ok(curve.points[0].x >= -1e-6);
});
test('derivative：x^2 在 x=1 的切线与法线', () => {
  const result = S.solveMath({
    kind: 'math',
    mode: 'derivative',
    expr: 'x^2',
    domain: { x: [-3, 3] },
    params: { apply: ['tangent', 'normal'] },
    targets: [{ x: 1 }],
  });
  assert.equal(result.ok, true);
  const labels = result.diagram.layers.filter((layer) => layer.type === 'segment').map((layer) => layer.label);
  assert.ok(labels.includes('切线 y=2x-1'), labels.join('；'));
  assert.ok(labels.includes('法线 y=-0.5x+1.5'), labels.join('；'));
  const text = result.summary.join('；');
  assert.match(text, /切线：y=2x-1/);
});

test('derivative：曲率圆半径计算', () => {
  const result = S.solveMath({
    kind: 'math',
    mode: 'derivative',
    expr: 'x^2',
    domain: { x: [-3, 3] },
    params: { apply: ['curvatureCircle'] },
    targets: [{ x: 1 }],
  });
  assert.equal(result.ok, true);
  const text = result.summary.join('；');
  assert.match(text, /曲率半径 R = 5\.59/);
  assert.ok(result.diagram.layers.some((layer) => layer.id === 'curve_curvature_0'));
});

test('limit：sin(x)/x 在 0 的极限为 1', () => {
  const result = S.solveMath({
    kind: 'math',
    mode: 'limit',
    expr: 'sin(x)/x',
    params: { approach: 0, side: 'both' },
  });
  assert.equal(result.ok, true);
  assert.equal(result.approx, true);
  assert.match(result.summary[0], /= 1$/);
});

test('limit：1/x 左右极限发散，整体极限不存在', () => {
  const result = S.solveMath({
    kind: 'math',
    mode: 'limit',
    expr: '1/x',
    params: { approach: 0, side: 'both' },
  });
  assert.equal(result.ok, true);
  const text = result.summary.join('；');
  assert.match(text, /不存在/);
  assert.match(text, /左极限 -∞/);
  assert.match(text, /右极限 \+∞/);
});

test('integral：∫_0^1 x^2 dx = 1/3 并填充面积', () => {
  const result = S.solveMath({
    kind: 'math',
    mode: 'integral',
    expr: 'x^2',
    domain: { x: [0, 1] },
    params: { integralKind: 'areaFill', lower: 0, upper: 1 },
  });
  assert.equal(result.ok, true);
  assert.match(result.summary[0], /0\.3333/);
  const region = result.diagram.layers.find((layer) => layer.id === 'region_area');
  assert.ok(region);
  assert.ok(region.points.length >= 3);
});

test('integral：变上限积分绘制 F(x)', () => {
  const result = S.solveMath({
    kind: 'math',
    mode: 'integral',
    expr: 'x',
    domain: { x: [0, 2] },
    params: { integralKind: 'accumulation', lower: 0, upper: 2 },
  });
  assert.equal(result.ok, true);
  assert.ok(result.diagram.layers.some((layer) => layer.id === 'curve_accumulation'));
  assert.match(result.summary.join('；'), /变上限函数/);
});

test('integral：反常积分收敛与发散', () => {
  const convergent = S.solveMath({
    kind: 'math',
    mode: 'integral',
    expr: '1/x^2',
    params: { integralKind: 'improper', lower: 1, upper: null },
  });
  assert.equal(convergent.ok, true);
  assert.match(convergent.summary[0], / = 1$/);

  const divergent = S.solveMath({
    kind: 'math',
    mode: 'integral',
    expr: '1/x',
    params: { integralKind: 'improper', lower: 1, upper: null },
  });
  assert.equal(divergent.ok, false);
  assert.equal(divergent.code, 'E_MATH_INTEGRAL_DIVERGE');
});

test('series：Σ1/n^2 部分和收敛', () => {
  const result = S.solveMath({
    kind: 'math',
    mode: 'series',
    params: { seriesKind: 'partialSum', generalTerm: '1/n^2', nRange: [1, 50] },
  });
  assert.equal(result.ok, true);
  assert.match(result.summary.join('；'), /呈收敛趋势/);
  const curve = result.diagram.layers.find((layer) => layer.id === 'curve_partial');
  assert.equal(curve.points.length, 50);
});

test('series：Σx^n/n 的收敛区间为 [-1,1)', () => {
  const result = S.solveMath({
    kind: 'math',
    mode: 'series',
    params: { seriesKind: 'intervalOfConvergence', generalTerm: 'x^n/n', nRange: [1, 200] },
  });
  assert.equal(result.ok, true);
  const text = result.summary.join('；');
  assert.match(text, /收敛半径 R ≈ 1/);
  assert.match(text, /收敛区间 \[-1, 1\)/);
});

test('ode：y\'=y 方向场与 RK4 积分曲线', () => {
  const field = S.solveMath({
    kind: 'math',
    mode: 'ode',
    expr: "y'=y",
    domain: { x: [-2, 2] },
    params: { odeKind: 'directionField', grid: { xSteps: 10, ySteps: 10 } },
  });
  assert.equal(field.ok, true);
  const vectors = field.diagram.layers.filter((layer) => layer.type === 'vector');
  assert.equal(vectors.length, 121);

  const curve = S.solveMath({
    kind: 'math',
    mode: 'ode',
    expr: "y'=y",
    params: { odeKind: 'integralCurve', initial: { x0: 0, y0: 1 }, xRange: [0, 2] },
  });
  assert.equal(curve.ok, true);
  const solution = curve.diagram.layers.find((layer) => layer.id === 'curve_solution');
  const last = solution.points[solution.points.length - 1];
  assert.ok(Math.abs(last.y - Math.exp(2)) < 0.05, String(last.y));
});
test('integral：弧长与旋转体体积', () => {
  const arc = S.solveMath({
    kind: 'math',
    mode: 'integral',
    expr: 'x^2',
    domain: { x: [0, 1] },
    params: { integralKind: 'arcLength', lower: 0, upper: 1 },
  });
  assert.equal(arc.ok, true);
  assert.match(arc.summary[0], /1\.479/);

  const solid = S.solveMath({
    kind: 'math',
    mode: 'integral',
    expr: 'x^2',
    domain: { x: [0, 1] },
    params: { integralKind: 'solidRevolution', lower: 0, upper: 1, axis: 'x' },
  });
  assert.equal(solid.ok, true);
  assert.match(solid.summary[0], /0\.6283/);
});