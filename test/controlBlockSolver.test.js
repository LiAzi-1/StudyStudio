'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { solveBlock, applyMason, detectAlgebraicLoop, normalizeControlGraph } = require('../src/shared/plugins/controlBlockSolver.js');

function graphIr(overrides = {}) {
  return {
    kind: 'control',
    mode: 'block',
    inputs: ['n1'],
    outputs: ['n4'],
    nodes: [
      { id: 'n1', type: 'input', label: 'R(s)', x: 80, y: 120 },
      { id: 'n2', type: 'block', label: 'G1', gain: '1/(s+1)', x: 200, y: 120 },
      { id: 'n3', type: 'takeoff', x: 320, y: 120 },
      { id: 'n4', type: 'output', label: 'C(s)', x: 420, y: 120 },
      { id: 'n5', type: 'sum', signs: ['+', '-'], inputs: 2, x: 140, y: 120 },
    ],
    edges: [
      { id: 'e1', from: 'n1', to: 'n2', gain: '1' },
      { id: 'e2', from: 'n2', to: 'n3', gain: '1' },
      { id: 'e3', from: 'n3', to: 'n4', gain: '1' },
      { id: 'e4', from: 'n3', to: 'n5', gain: '1' },
      { id: 'e5', from: 'n5', to: 'n2', gain: '-1' },
    ],
    ambiguities: [],
    ...overrides,
  };
}

test('串联环节：路径增益相乘', () => {
  const ir = {
    kind: 'control',
    mode: 'block',
    inputs: ['n1'],
    outputs: ['n3'],
    nodes: [
      { id: 'n1', type: 'input' },
      { id: 'n2', type: 'block', gain: '2' },
      { id: 'n3', type: 'output' },
    ],
    edges: [
      { id: 'e1', from: 'n1', to: 'n2', gain: '1' },
      { id: 'e2', from: 'n2', to: 'n3', gain: '1' },
    ],
    ambiguities: [],
  };
  const result = solveBlock(ir);
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.transferFunction.num, [2]);
  assert.deepEqual(result.transferFunction.den, [1]);
});

test('负反馈闭环：G=1/(s+1) 化简为 1/(s+2)', () => {
  const result = solveBlock(graphIr());
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.transferFunction.num, [1]);
  assert.deepEqual(result.transferFunction.den, [1, 2]);
  assert.equal(result.steps.length, 5);
  assert.equal(result.diagram.paths.length, 1);
  assert.equal(result.diagram.loops.length, 1);
});

test('梅森公式：前向通路与独立回路计数', () => {
  const mason = applyMason(graphIr());
  assert.equal(mason.ok, true);
  assert.equal(mason.paths.length, 1);
  assert.equal(mason.loops.length, 1);
});

test('代数环（无环节的环）被拒绝', () => {
  const ir = {
    kind: 'control',
    mode: 'block',
    inputs: ['n1'],
    outputs: ['n2'],
    nodes: [
      { id: 'n1', type: 'input' },
      { id: 'n2', type: 'output' },
      { id: 'n3', type: 'sum' },
    ],
    edges: [
      { id: 'e1', from: 'n1', to: 'n3', gain: '1' },
      { id: 'e2', from: 'n3', to: 'n2', gain: '1' },
      { id: 'e3', from: 'n2', to: 'n3', gain: '1' },
    ],
    ambiguities: [],
  };
  const direct = detectAlgebraicLoop(normalizeControlGraph(ir));
  assert.equal(direct.ok, false);
  const result = solveBlock(ir);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'E_ALGEBRAIC_LOOP');
});

test('没有前向通路返回 E_NO_OUTPUT_PATH', () => {
  const ir = {
    kind: 'control',
    mode: 'block',
    inputs: ['n1'],
    outputs: ['n2'],
    nodes: [{ id: 'n1', type: 'input' }, { id: 'n2', type: 'output' }],
    edges: [],
    ambiguities: [],
  };
  const result = solveBlock(ir);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'E_NO_OUTPUT_PATH');
});

test('信号流图共用同一套图算法', () => {
  const ir = graphIr({ mode: 'signalFlow' });
  const result = solveBlock(ir);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.mode, 'signalFlow');
});

test('结构校验：悬空连线与非法增益被拒绝', () => {
  const ir = graphIr();
  ir.edges.push({ id: 'bad', from: 'n1', to: 'ghost', gain: '1' });
  const result = solveBlock(ir);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'E_STRUCT_INVALID');
});