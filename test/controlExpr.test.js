'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseGain, parsePolyExpr, tfMul, tfAdd, tfToString, trimPoly } = require('../src/shared/plugins/controlExpr.js');

test('解析常数与简单分式', () => {
  const constant = parseGain('10');
  assert.equal(constant.ok, true);
  assert.deepEqual(constant.tf.num, [10]);
  assert.deepEqual(constant.tf.den, [1]);

  const firstOrder = parseGain('10/(s+1)');
  assert.equal(firstOrder.ok, true);
  assert.deepEqual(firstOrder.tf.num, [10]);
  assert.deepEqual(firstOrder.tf.den, [1, 1]);
});

test('省略乘号也能解析', () => {
  assert.deepEqual(parseGain('2s').tf.num, [2, 0]);
  assert.deepEqual(parseGain('3s^2').tf.num, [3, 0, 0]);
  assert.deepEqual(parseGain('s(s+1)').tf.num, [1, 1, 0]);
});

test('未赋值符号按 1 计算并记录', () => {
  const parsed = parseGain('K/s');
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.tf.num, [1]);
  assert.deepEqual(parsed.tf.den, [1, 0]);
  assert.deepEqual(parsed.unboundSymbols, ['K']);

  const given = parseGain('K/(s+1)', { symbols: { K: 10 } });
  assert.deepEqual(given.tf.num, [10]);
  assert.deepEqual(given.unboundSymbols, []);
});

test('复杂有理式按降幂返回并保持未约分结构', () => {
  const parsed = parseGain('(s+1)/(s^2+3s+2)');
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.tf.num, [1, 1]);
  assert.deepEqual(parsed.tf.den, [1, 3, 2]);
});

test('非法表达式返回可读错误而不是抛异常', () => {
  assert.equal(parseGain('1/(').ok, false);
  assert.equal(parseGain('1/0').ok, false);
  assert.equal(parseGain('x'.repeat(80)).ok, false);
});

test('有理函数乘法与加法', () => {
  const a = { num: [1], den: [1, 1] };
  const b = { num: [1, 0], den: [1] };
  const product = tfMul(a, b);
  assert.deepEqual(product.num, [1, 0]);
  assert.deepEqual(product.den, [1, 1]);
  const sum = tfAdd(a, { num: [1, 1], den: [1, 1] });
  assert.deepEqual(sum.num, [1, 3, 2]);
  assert.deepEqual(sum.den, [1, 2, 1]);
});

test('多项式文本与数组解析', () => {
  assert.deepEqual(parsePolyExpr([1, 3, 2]).poly, [1, 3, 2]);
  assert.deepEqual(parsePolyExpr('s^2+3s+2').poly, [1, 3, 2]);
  assert.equal(parsePolyExpr('1/(s+1)').ok, false);
});

test('传递函数转字符串与零多项式', () => {
  assert.equal(tfToString({ num: [1], den: [1, 2] }), '(1)/(s+2)');
  assert.equal(tfToString({ num: [1, 1], den: [1] }), 's+1');
  assert.deepEqual(trimPoly([0, 0, 1]), [1]);
  assert.deepEqual(trimPoly([0]), [0]);
});