'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  PHASES,
  createInitialState,
  isBusy,
  reduce,
  applyStreamEvent,
} = require('../src/renderer/utils/chatSendMachine.js');

function advanceTo(phase) {
  let result = { state: createInitialState({ draft: '问题', images: ['a.png'] }), effects: [] };
  const steps = [
    'START', 'VALIDATED', 'SESSION_CREATED', 'IMAGES_SAVED', 'MESSAGE_SAVED', 'CONTEXT_WRITTEN',
  ];
  steps.forEach((event) => { result = reduce(result.state, event); });
  return result.state;
}

test('DEF-012 正常链路按六阶段推进到 streaming', () => {
  let { state } = reduce(createInitialState({ draft: '问题' }), 'START');
  assert.equal(state.phase, PHASES.VALIDATING);
  ['VALIDATED', 'SESSION_CREATED', 'IMAGES_SAVED', 'MESSAGE_SAVED', 'CONTEXT_WRITTEN'].forEach((event) => {
    state = reduce(state, event).state;
  });
  assert.equal(state.phase, PHASES.STREAMING);
  assert.equal(isBusy(state.phase), true);
});

test('DEF-012 每个阶段注入失败都落到 failed 且保留草稿与图片', () => {
  const phases = [
    PHASES.VALIDATING,
    PHASES.CREATING_SESSION,
    PHASES.SAVING_IMAGES,
    PHASES.SAVING_MESSAGE,
    PHASES.WRITING_CONTEXT,
    PHASES.STREAMING,
  ];
  phases.forEach((phase) => {
    const base = createInitialState({ draft: '草稿内容', images: ['img-1.png'], phase });
    const { state } = reduce(base, { type: 'ERROR', error: { code: 'E_TEST', message: `${phase} 失败` } });
    assert.equal(state.phase, PHASES.FAILED, phase);
    assert.equal(state.draft, '草稿内容');
    assert.deepEqual(state.images, ['img-1.png']);
    assert.equal(state.error.code, 'E_TEST');
    assert.equal(isBusy(state.phase), false);
  });
});

test('DEF-012 空回答转为 failed(empty_reply)', () => {
  const state = advanceTo(PHASES.STREAMING);
  const result = reduce(state, 'DONE');
  assert.equal(result.state.phase, PHASES.FAILED);
  assert.equal(result.state.error.code, 'empty_reply');
});

test('流式增量累积，取消保留已生成文本', () => {
  let state = advanceTo(PHASES.STREAMING);
  state = applyStreamEvent(state, { type: 'delta', text: '第一段' }).state;
  state = applyStreamEvent(state, { type: 'delta', text: '第二段' }).state;
  assert.equal(state.partialText, '第一段第二段');

  const cancelled = reduce(state, 'CANCEL');
  assert.equal(cancelled.state.phase, PHASES.CANCELLED);
  assert.equal(cancelled.state.partialText, '第一段第二段');
  assert.ok(cancelled.effects.some((effect) => effect.type === 'cancel_stream'));
  assert.ok(cancelled.effects.some((effect) => effect.type === 'persist_partial'));
});

test('慢响应进入 streaming_slow 后继续接收增量', () => {
  let state = advanceTo(PHASES.STREAMING);
  state = reduce(state, 'SLOW').state;
  assert.equal(state.phase, PHASES.STREAMING_SLOW);
  state = applyStreamEvent(state, { type: 'delta', text: '慢响应内容' }).state;
  assert.equal(state.phase, PHASES.STREAMING_SLOW);
  assert.equal(state.partialText, '慢响应内容');
});

test('图片/上下文失败只告警，链路继续', () => {
  let state = reduce(createInitialState({ draft: '问题', images: [] }), 'START').state;
  state = reduce(state, { type: 'IMAGE_WARN', message: '图片未保存，本轮仅发送文字' }).state;
  assert.equal(state.warnings.length, 1);
  assert.equal(state.phase, PHASES.VALIDATING);

  state = reduce(state, { type: 'CONTEXT_WARN', message: '上下文写入失败' }).state;
  assert.equal(state.contextWriteFailed, true);
  assert.equal(state.phase, PHASES.STREAMING);
});