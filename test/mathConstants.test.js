'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const C = require('../src/shared/plugins/mathConstants.js');

test('MODES 为 11 个、M1_MODES 为前 6 个', () => {
  assert.equal(C.MODES.length, 11);
  assert.deepEqual(C.MODES, [
    'function',
    'limit',
    'derivative',
    'integral',
    'series',
    'ode',
    'region2d',
    'region3d',
    'space',
    'linear',
    'probability',
  ]);
  assert.equal(C.M1_MODES.length, 6);
  assert.deepEqual(C.M1_MODES, ['function', 'limit', 'derivative', 'integral', 'series', 'ode']);
  assert.equal(C.isMode('function'), true);
  assert.equal(C.isMode('unknown'), false);
  assert.equal(C.isM1Mode('region2d'), false);
});

test('LIMITS / TOL / DIGITS 关键值', () => {
  assert.equal(C.LIMITS.maxExprChars, 2000);
  assert.equal(C.LIMITS.maxAstDepth, 200);
  assert.equal(C.LIMITS.maxCurveSamples, 2000);
  assert.equal(C.LIMITS.maxTotalSamples, 8000);
  assert.equal(C.LIMITS.maxSampleDepth, 12);
  assert.equal(C.LIMITS.maxIntegralIntervals, 5000);
  assert.equal(C.LIMITS.maxSeriesTerms, 200);
  assert.equal(C.LIMITS.maxGridSteps, 40);
  assert.equal(C.LIMITS.yClip, 1e6);
  assert.equal(C.TOL.root, 1e-8);
  assert.equal(C.TOL.flatness, 0.02);
  assert.equal(C.TOL.derivativeStep, 1e-5);
  assert.deepEqual(C.DIGITS, { default: 4, axis: 3 });
});

test('MATH_ERRORS 全部 E_MATH_ 前缀且不重复', () => {
  const codes = Object.values(C.MATH_ERRORS);
  assert.equal(codes.length, 17);
  for (const code of codes) assert.match(code, /^E_MATH_[A-Z_]+$/);
  assert.equal(new Set(codes).size, codes.length);
  for (const code of codes) {
    assert.equal(typeof C.ERROR_MESSAGES[code], 'string');
    assert.ok(C.ERROR_MESSAGES[code].length > 0, code);
  }
});

test('errorResult 返回核心 7 键骨架且列表为空', () => {
  const result = C.errorResult(C.MATH_ERRORS.exprParse, 'function', '第 3 个字符附近');
  assert.equal(result.ok, false);
  assert.equal(result.mode, 'function');
  assert.equal(result.code, 'E_MATH_EXPR_PARSE');
  assert.equal(result.diagram, null);
  assert.equal(result.approx, false);
  assert.deepEqual(result.summary, []);
  assert.deepEqual(result.steps, []);
  assert.deepEqual(result.assumptions, []);
  assert.deepEqual(result.ambiguities, []);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.digits, { default: 4, axis: 3 });
  assert.equal(result.errors.length, 1);
  assert.match(result.error, /表达式解析失败/);
});

test('messageFor 使用中文模板并可附加细节', () => {
  assert.equal(C.messageFor(C.MATH_ERRORS.domainEmpty), '表达式没有实数定义域');
  assert.equal(C.messageFor(C.MATH_ERRORS.domainEmpty, 'x<-1'), '表达式没有实数定义域：x<-1');
  assert.equal(C.messageFor('E_MATH_UNKNOWN'), '计算失败');
});

test('DEFAULT_PARAMS 覆盖 11 个 mode 且不共享可变引用', () => {
  for (const mode of C.MODES) {
    assert.equal(typeof C.DEFAULT_PARAMS[mode], 'object');
  }
  assert.deepEqual(C.DEFAULT_PARAMS.function.feature, ['drawn', 'properties', 'extrema', 'inflection', 'asymptote']);
  assert.equal(C.DEFAULT_PARAMS.function.asymptote, true);
  assert.deepEqual(C.DEFAULT_PARAMS.limit.side, 'both');
  assert.deepEqual(C.DEFAULT_PARAMS.integral.axis, 'x');
  assert.deepEqual(C.DEFAULT_PARAMS.series.nRange, [1, 50]);
  assert.deepEqual(C.DEFAULT_PARAMS.ode.grid, { xSteps: 20, ySteps: 20 });
  assert.equal(Object.isFrozen(C.DEFAULT_PARAMS.function), true);
});

test('sanitizeError 提取 code 与 message 并兜底', () => {
  const err = new Error('解析失败');
  err.code = 'E_MATH_EXPR_PARSE';
  assert.deepEqual(C.sanitizeError(err), { code: 'E_MATH_EXPR_PARSE', message: '解析失败' });
  assert.deepEqual(C.sanitizeError('boom'), { code: 'E_MATH_NOT_IMPLEMENTED', message: 'boom' });
});