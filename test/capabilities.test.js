'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const capabilities = require('../src/main/plugins/capabilities.js');

test('电路图插件能力：三种引擎且需确认原图', () => {
  const capability = capabilities.getCapability('circuit-diagram');
  assert.ok(capability);
  assert.deepEqual(capability.engines, ['circuit', 'one-line', 'powerSystem']);
  assert.equal(capability.requiresOriginalConfirm, true);
  assert.equal(capability.validateKind('powerSystem'), true);
  assert.equal(capability.validateKind('phasor'), false);
});

test('电机学插件能力：仅相量引擎、无需确认原图', () => {
  const capability = capabilities.getCapability('electrical-machines-diagram');
  assert.ok(capability);
  assert.deepEqual(capability.engines, ['phasor']);
  assert.equal(capability.requiresOriginalConfirm, false);
  assert.equal(capability.validateKind('phasor'), true);
});

test('自动控制插件能力：仅 control 引擎', () => {
  const capability = capabilities.getCapability('automation-diagram');
  assert.ok(capability);
  assert.deepEqual(capability.engines, ['control']);
  assert.equal(capability.requiresOriginalConfirm, false);
});

test('math-diagram 不纳入解题工作台', () => {
  assert.equal(capabilities.getCapability('math-diagram'), null);
  assert.equal(capabilities.isWorkbenchPlugin('math-diagram'), false);
});

test('未知 / 空 id 返回 null', () => {
  assert.equal(capabilities.getCapability(''), null);
  assert.equal(capabilities.getCapability(undefined), null);
  assert.equal(capabilities.getCapability('custom-plugin'), null);
});

test('listCapabilities 只保留工作台插件并规范化引擎', () => {
  const fakeIndex = {
    forSubject: () => ({
      success: true,
      plugins: [
        { id: 'circuit-diagram', name: '电路图绘制', engines: [{ id: 'circuit' }, { id: 'powerSystem' }] },
        { id: 'math-diagram', name: '数学', engines: [{ id: 'math' }] },
        { id: 'automation-diagram', name: '控制', engines: ['control'] },
        { id: 'electrical-machines-diagram', name: '空白', engines: [] },
      ],
    }),
  };
  const listed = capabilities.listCapabilities('sub-1', { plugins: fakeIndex });
  assert.deepEqual(listed.map((item) => item.id), ['circuit-diagram', 'automation-diagram']);
  const circuit = listed.find((item) => item.id === 'circuit-diagram');
  assert.deepEqual(circuit.engines, ['circuit', 'powerSystem']);
});

test('listCapabilities 在 forSubject 为空时回退 listPlugins', () => {
  const fakeIndex = {
    forSubject: () => ({ success: true, plugins: [] }),
    listPlugins: () => [
      { id: 'automation-diagram', name: '控制', engines: [{ id: 'control' }], enabled: true },
      { id: 'circuit-diagram', name: '电路', engines: [{ id: 'circuit' }], enabled: false },
    ],
  };
  const listed = capabilities.listCapabilities('sub-1', { plugins: fakeIndex });
  assert.deepEqual(listed.map((item) => item.id), ['automation-diagram']);
});
