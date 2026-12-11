'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const E = require('../src/shared/plugins/mathExpr.js');

test('解析并求值一元表达式', () => {
  const compiled = E.compileExpr('x^2+sin(x)', 'x');
  assert.equal(E.evalAt(compiled, 0), 0);
  assert.ok(Math.abs(E.evalAt(compiled, 1) - (1 + Math.sin(1))) < 1e-12);
});

test('支持自定义自变量与省略乘号', () => {
  const compiled = E.compileExpr('2t+1', 't');
  assert.equal(E.evalAt(compiled, 3), 7);
  assert.equal(compiled.varName, 't');
});

test('非法表达式返回 E_MATH_EXPR_PARSE 且带位置', () => {
  assert.throws(() => E.compileExpr('x^^2', 'x'), (err) => err.code === 'E_MATH_EXPR_PARSE');
  assert.throws(() => E.compileExpr('', 'x'), (err) => err.code === 'E_MATH_EXPR_PARSE');
});

test('超长与超深表达式返回 E_MATH_PARAM_RANGE', () => {
  assert.throws(() => E.compileExpr('1+'.repeat(1200) + 'x', 'x'), (err) => err.code === 'E_MATH_PARAM_RANGE');
  const deep = `${'(x'.repeat(250)}${')'.repeat(250)}`;
  assert.throws(() => E.compileExpr(deep, 'x'), (err) => err.code === 'E_MATH_PARAM_RANGE');
});

test('防注入：属性访问、import 与白名单外函数被拒绝', () => {
  assert.throws(() => E.compileExpr('x.constructor', 'x'), (err) => err.code === 'E_MATH_EXPR_PARSE');
  assert.throws(() => E.compileExpr('import("fs")', 'x'), (err) => err.code === 'E_MATH_EXPR_PARSE');
  assert.throws(() => E.compileExpr('eval("1+1")', 'x'), (err) => err.code === 'E_MATH_EXPR_PARSE');
  assert.throws(() => E.compileExpr('x!', 'x'), (err) => err.code === 'E_MATH_EXPR_PARSE');
});

test('sqrt(x) 推导出 x>=0 的定义域', () => {
  const compiled = E.compileExpr('sqrt(x)', 'x');
  const inferred = E.inferDomain(compiled);
  assert.ok(inferred.domain[0] >= -1e-9, String(inferred.domain[0]));
  assert.ok(inferred.domain[1] > 9);
});

test('1/x 推导出含 0 的内部空洞', () => {
  const compiled = E.compileExpr('1/x', 'x');
  const inferred = E.inferDomain(compiled);
  assert.ok(inferred.gaps.length >= 1);
  const mid = (inferred.gaps[0].from + inferred.gaps[0].to) / 2;
  assert.ok(Math.abs(mid) < 1e-6, String(mid));
});

test('无实数定义域返回 E_MATH_DOMAIN_EMPTY', () => {
  const compiled = E.compileExpr('sqrt(-1-x^2)', 'x');
  assert.equal(E.evalAt(compiled, 0), null);
  assert.throws(() => E.inferDomain(compiled), (err) => err.code === 'E_MATH_DOMAIN_EMPTY');
});

test('符号求导与数值差分', () => {
  assert.match(E.derivativeExpr('x^3-3*x', 'x'), /x\s*\^\s*2/);
  const compiled = E.compileExpr('x^3-3*x', 'x');
  assert.ok(Math.abs(E.numericDerivative(compiled, 1, { order: 1 }) - 0) < 1e-3);
  assert.ok(Math.abs(E.numericDerivative(compiled, 2, { order: 2 }) - 12) < 1e-2);
});

test('复数结果不计入实函数', () => {
  const compiled = E.compileExpr('sqrt(-1)', 'x');
  assert.equal(E.evalAt(compiled, 0), null);
});

test('弧度制：sin(pi/2)=1', () => {
  const compiled = E.compileExpr('sin(pi/2)', 'x');
  assert.equal(E.evalAt(compiled, 0), 1);
});