'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/shared/plugins/controlMath.js');

test('多项式加减乘与 Horner 求值', () => {
  assert.deepEqual(M.polyAdd([1, 2], [1, -2]), [2, 0]);
  assert.deepEqual(M.polyMul([1, 1], [1, -1]), [1, 0, -1]);
  assert.deepEqual(M.polyTrim([0, 1, 0, 1]), [1, 0, 1]);
  assert.deepEqual(M.polyEval([1, 3, 2], 1), { re: 6, im: 0 });
  const atJ = M.polyEval([1, 3, 2], { re: 0, im: 1 });
  assert.ok(Math.abs(atJ.re - 1) < 1e-12);
  assert.ok(Math.abs(atJ.im - 3) < 1e-12);
});

test('长除法与首一化', () => {
  const div = M.polyDivmod([1, 3, 2], [1, 1]);
  assert.deepEqual(div.quotient, [1, 2]);
  assert.deepEqual(div.remainder, [0]);
  const monic = M.monic([2, 4, 2]);
  assert.equal(monic.ok, true);
  assert.deepEqual(monic.poly, [1, 2, 1]);
  assert.equal(monic.leading, 2);
});

test('复根：二阶、四重根、纯虚根', () => {
  const quadratic = M.polyRoots([1, 3, 2]);
  assert.equal(quadratic.ok, true);
  assert.deepEqual(quadratic.roots.map((root) => Number(root.re.toFixed(9))), [-2, -1]);

  const repeated = M.polyRoots([1, 4, 6, 4, 1]);
  assert.equal(repeated.ok, true);
  assert.equal(repeated.roots.length, 4);
  repeated.roots.forEach((root) => assert.ok(Math.abs(root.re + 1) < 1e-3));
  assert.equal(repeated.roots[0].mult, 4);

  const imaginary = M.polyRoots([1, 0, 1]);
  assert.equal(imaginary.ok, true);
  assert.equal(imaginary.roots.length, 2);
  assert.ok(imaginary.roots.every((root) => Math.abs(root.re) < 1e-9));
});

test('求根双通道：重根系统两个通道都能返回全部 4 个根', () => {
  const strict = M.polyRoots([1, 0, 0, 0, 0], { strict: true });
  assert.equal(strict.ok, true);
  assert.equal(strict.roots.length, 4);
  assert.equal(strict.roots[0].mult, 4);
  const loose = M.polyRoots([1, 0, 0, 0, 0], { strict: false });
  assert.equal(loose.ok, true);
  assert.equal(loose.roots.length, 4);
  assert.equal(typeof loose.approx, 'boolean');
});

test('阶数超限返回 E_ORDER_LIMIT', () => {
  const poly = new Array(22).fill(0);
  poly[0] = 1;
  poly[21] = 1;
  const result = M.polyRoots(poly);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'E_ORDER_LIMIT');
});

test('频响：1/(s+1) 在 ω=1 处 -3dB、-45°', () => {
  const value = M.evalTfAtJw({ gain: 1, num: [1], den: [1, 1], delay: 0 }, 1);
  assert.ok(Math.abs(value.mag - Math.SQRT1_2) < 1e-12);
  assert.ok(Math.abs(value.magDb + 3.0103) < 1e-3);
  assert.ok(Math.abs(value.phaseDeg + 45) < 1e-9);
  assert.equal(value.singular, false);
});

test('频响：极点处标记奇异，不输出 Infinity', () => {
  const value = M.evalTfAtJw({ gain: 1, num: [1], den: [1, 0], delay: 0 }, 0);
  assert.equal(value.singular, true);
  assert.equal(value.magnitude === undefined || value.mag === null, true);
});

test('延迟精确叠加相位且幅值不变', () => {
  const plain = M.evalTfAtJw({ gain: 1, num: [1], den: [1, 1], delay: 0 }, 10);
  const delayed = M.evalTfAtJw({ gain: 1, num: [1], den: [1, 1], delay: 0.1 }, 10);
  assert.ok(Math.abs(delayed.mag - plain.mag) < 1e-12);
  const expected = -10 * 0.1 * 180 / Math.PI;
  const delta = M.wrapToPi180(delayed.phaseDeg - plain.phaseDeg);
  assert.ok(Math.abs(M.wrapToPi180(delta - expected)) < 1e-6);
});

test('状态空间：1/(s+1) 与 (s+3)/(s+2)', () => {
  const first = M.toStateSpace([1], [1, 1]);
  assert.equal(first.ok, true);
  assert.equal(first.order, 1);
  assert.deepEqual(first.A, [[-1]]);
  assert.deepEqual(first.B, [1]);
  assert.deepEqual(first.C, [1]);
  assert.equal(first.D, 0);

  const proper = M.toStateSpace([1, 3], [1, 2]);
  assert.equal(proper.D, 1);
  assert.deepEqual(proper.C, [1]);
  assert.deepEqual(proper.warnings, []);
});

test('RK4：一阶系统阶跃响应 t=1 约为 0.632', () => {
  const ss = M.toStateSpace([1], [1, 1]);
  const sim = M.simulateStep(ss, { T: 5, dt: 0.005, u: 1 });
  assert.equal(sim.ok, true);
  const index = Math.round(1 / 0.005);
  assert.ok(Math.abs(sim.y[index] - 0.6321205588) < 1e-4);
  assert.ok(Math.abs(sim.y[sim.y.length - 1] - 1) < 1e-2);
});

test('Padé 一阶与相位展开', () => {
  assert.deepEqual(M.padeFirst(0), { ok: true, num: [1], den: [1], valid: true });
  const pade = M.padeFirst(0.2);
  assert.deepEqual(pade.num, [-0.1, 1]);
  assert.deepEqual(pade.den, [0.1, 1]);
  assert.equal(M.padeFirst(-1).ok, false);

  const { unwrapped } = M.unwrapPhaseDeg([-170, 170, 150]);
  assert.ok(Math.abs(unwrapped[0] + 170) < 1e-9);
  assert.ok(Math.abs(unwrapped[1] + 190) < 1e-9);
  assert.ok(Math.abs(unwrapped[2] + 210) < 1e-9);
});

test('绕数：不包围临界点的闭合曲线为 0', () => {
  const points = [
    { re: 1, im: 0 },
    { re: 0, im: 1 },
    { re: -0.5, im: 0 },
    { re: 0, im: -1 },
  ];
  const result = M.countWinding(points, { re: -1, im: 0 });
  assert.equal(result.N, 0);
});

test('结果清洗：NaN 置 null、-0 归零、循环引用替换', () => {
  const cyclic = { a: NaN, b: -0, c: 'x\u0000y' };
  cyclic.self = cyclic;
  const { value, invalidPaths } = M.sanitizeDeep(cyclic);
  assert.equal(value.a, null);
  assert.equal(Object.is(value.b, 0), true);
  assert.equal(value.c, 'xy');
  assert.equal(value.self, '[circular]');
  assert.deepEqual(invalidPaths, ['a']);
});

test('roundSig 与确定性', () => {
  assert.equal(M.roundSig(1234.5678, 4), 1235);
  assert.equal(M.roundSig(0), 0);
  assert.equal(M.roundSig(NaN), null);
  const first = M.polyRoots([1, 3, 2]);
  const second = M.polyRoots([1, 3, 2]);
  assert.deepEqual(first, second);
});