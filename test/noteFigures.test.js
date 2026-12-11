'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { solveNoteFigure, PLUGIN_KINDS } = require('../src/main/noteFigures.js');

test('笔记配图：math 走数学引擎并保留 kind', () => {
  let received = null;
  const result = solveNoteFigure(
    { kind: 'math', mode: 'function', expr: 'sin(x)' },
    { mathEngine: { solve: (ir) => { received = ir; return { ok: true, kind: 'math', diagram: { curves: [] } }; } } },
  );
  assert.equal(result.ok, true);
  assert.equal(result.kind, 'math');
  assert.equal(received.kind, 'math');
  assert.equal(received.expr, 'sin(x)');
});

test('笔记配图：control 走插件引擎，IR 带 kind', () => {
  let payload = null;
  const result = solveNoteFigure(
    { kind: 'control', mode: 'bode', openLoop: { num: [1], den: [1, 1] } },
    {
      analysisPlugins: {
        solve: (input) => {
          payload = input;
          return { success: true, result: { ok: true, kind: 'control', diagram: { mode: 'bode' } } };
        },
      },
    },
  );
  assert.equal(result.ok, true);
  assert.equal(result.kind, 'control');
  assert.equal(payload.ir.kind, 'control');
  assert.equal(payload.ir.mode, 'bode');
});

test('笔记配图：插件求解失败原样返回错误', () => {
  const result = solveNoteFigure(
    { kind: 'circuit' },
    { analysisPlugins: { solve: () => ({ success: false, error: '缺少节点' }) } },
  );
  assert.equal(result.ok, false);
  assert.match(result.error, /缺少节点/);
});

test('笔记配图：未知类型直接拒绝', () => {
  const result = solveNoteFigure({ kind: 'unknown' }, { analysisPlugins: { solve: () => assert.fail('不应调用') } });
  assert.equal(result.ok, false);
  assert.match(result.error, /不支持的图示类型/);
});

test('笔记配图：电力系统图不在笔记里隐式还原', () => {
  assert.ok(PLUGIN_KINDS.has('powerSystem'));
  const result = solveNoteFigure({ kind: 'powerSystem' });
  assert.equal(result.ok, false);
  assert.match(result.error, /分析工作台/);
});