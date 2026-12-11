'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/shared/plugins/controlConstants.js');

test('7 个 mode 与中文标签一一对应', () => {
  assert.deepEqual(C.MODES, ['block', 'signalFlow', 'bode', 'nyquist', 'rootLocus', 'step', 'poleZero']);
  for (const mode of C.MODES) assert.equal(typeof C.MODE_LABELS[mode], 'string');
  assert.deepEqual(C.GRAPH_MODES, ['block', 'signalFlow']);
});

test('数值上限与容差集中在常量文件', () => {
  assert.equal(C.LIMITS.maxOrder, 20);
  assert.equal(C.LIMITS.maxPolyLen, 41);
  assert.equal(C.LIMITS.maxBodePoints, 2000);
  assert.equal(C.LIMITS.maxRootLocusSamples, 1000);
  assert.equal(C.LIMITS.maxStepSamples, 20000);
  assert.equal(C.LIMITS.maxNodes, 40);
  assert.equal(C.LIMITS.maxEdges, 200);
  assert.equal(C.TOL.root, 1e-6);
  assert.equal(C.TOL.identity, 1e-9);
  assert.equal(C.TOL.rootFailRatio, 0.2);
  assert.equal(C.LIMITS.maxCacheBytes, 512 * 1024);
});

test('错误码字面值稳定且不重复', () => {
  const codes = Object.values(C.CONTROL_ERRORS);
  assert.equal(new Set(codes).size, codes.length);
  for (const code of codes) {
    assert.match(code, /^E_[A-Z_]+$/);
    assert.equal(typeof C.ERROR_MESSAGES[code], 'string');
  }
  assert.equal(C.CONTROL_ERRORS.notImplemented, 'E_NOT_IMPLEMENTED');
});

test('失败骨架 7 个键齐全且 steps 为空数组', () => {
  const result = C.errorResult(C.CONTROL_ERRORS.paramRange, 'bode', 'ωmin 必须大于 0');
  assert.equal(result.ok, false);
  assert.equal(result.mode, 'bode');
  assert.equal(result.code, 'E_PARAM_RANGE');
  assert.match(result.error, /参数范围不合法/);
  assert.match(result.error, /ωmin 必须大于 0/);
  for (const key of ['summary', 'steps', 'assumptions', 'ambiguities', 'warnings']) {
    assert.deepEqual(result[key], []);
  }
  assert.equal(result.diagram, null);
  assert.deepEqual(result.errors, [result.error]);
});

test('sanitizeError 只暴露 code 与 message', () => {
  const error = new Error('boom');
  error.code = 'E_ROOT_FAIL';
  error.stack = 'secret stack';
  const info = C.sanitizeError(error);
  assert.deepEqual(info, { code: 'E_ROOT_FAIL', message: 'boom' });
});

test('isMode 只接受枚举值', () => {
  assert.equal(C.isMode('bode'), true);
  assert.equal(C.isMode(' bode '), true);
  assert.equal(C.isMode('bodee'), false);
  assert.equal(C.isMode(''), false);
});