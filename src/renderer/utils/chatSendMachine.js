'use strict';
/**
 * AI 发送链路纯函数状态机（无 React / Electron 依赖，可直接单测）。
 *
 * 阶段：validating → creating_session → saving_images → saving_message
 *      → writing_context → streaming（慢响应进入 streaming_slow）
 *      → done / failed / cancelled
 * 组件只负责把事件转发给 reduce()，避免任一 IPC 失败把界面永久卡在「生成中」。
 */

const PHASES = {
  IDLE: 'idle',
  VALIDATING: 'validating',
  CREATING_SESSION: 'creating_session',
  SAVING_IMAGES: 'saving_images',
  SAVING_MESSAGE: 'saving_message',
  WRITING_CONTEXT: 'writing_context',
  STREAMING: 'streaming',
  STREAMING_SLOW: 'streaming_slow',
  DONE: 'done',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
};

const BUSY_PHASES = new Set([
  PHASES.VALIDATING,
  PHASES.CREATING_SESSION,
  PHASES.SAVING_IMAGES,
  PHASES.SAVING_MESSAGE,
  PHASES.WRITING_CONTEXT,
  PHASES.STREAMING,
  PHASES.STREAMING_SLOW,
]);

function normalizeError(error) {
  if (!error) return { code: 'unknown', message: '未知错误', hint: '请稍后重试' };
  if (typeof error === 'string') return { code: 'unknown', message: error, hint: '请稍后重试' };
  return {
    code: error.code || 'unknown',
    message: error.message || String(error),
    hint: error.hint || '请检查网络与模型配置后重试',
  };
}

function createInitialState(overrides = {}) {
  return {
    phase: PHASES.IDLE,
    error: null,
    warnings: [],
    draft: '',
    images: [],
    partialText: '',
    contextWriteFailed: false,
    requestId: null,
    ...overrides,
  };
}

function isBusy(phase) {
  return BUSY_PHASES.has(phase);
}

/**
 * @param {object} state
 * @param {string|{type:string}} event
 * @returns {{state: object, effects: Array}}
 */
function reduce(state, event) {
  const current = state || createInitialState();
  const type = typeof event === 'string' ? event : event?.type;
  const effects = [];

  switch (type) {
    case 'START':
      return {
        state: {
          ...current,
          phase: PHASES.VALIDATING,
          error: null,
          warnings: [],
          partialText: '',
          contextWriteFailed: false,
          requestId: (typeof event === 'object' && event.requestId) || current.requestId,
        },
        effects,
      };
    case 'VALIDATED':
      return { state: { ...current, phase: PHASES.CREATING_SESSION }, effects };
    case 'SESSION_CREATED':
      return { state: { ...current, phase: PHASES.SAVING_IMAGES }, effects };
    case 'IMAGES_SAVED':
      return { state: { ...current, phase: PHASES.SAVING_MESSAGE }, effects };
    case 'IMAGE_WARN':
      return {
        state: {
          ...current,
          warnings: [...current.warnings, { type: 'image', message: (typeof event === 'object' && event.message) || '图片未保存，本轮仅发送文字' }],
        },
        effects,
      };
    case 'MESSAGE_SAVED':
      return { state: { ...current, phase: PHASES.WRITING_CONTEXT }, effects };
    case 'CONTEXT_WRITTEN':
      return { state: { ...current, phase: PHASES.STREAMING }, effects };
    case 'CONTEXT_WARN':
      return {
        state: {
          ...current,
          phase: PHASES.STREAMING,
          contextWriteFailed: true,
          warnings: [...current.warnings, { type: 'context', message: (typeof event === 'object' && event.message) || '会话上下文写入失败，本轮回答可能缺少上下文' }],
        },
        effects,
      };
    case 'DELTA':
      return {
        state: {
          ...current,
          phase: current.phase === PHASES.STREAMING_SLOW ? PHASES.STREAMING_SLOW : PHASES.STREAMING,
          partialText: `${current.partialText || ''}${(typeof event === 'object' && event.text) || ''}`,
        },
        effects,
      };
    case 'SLOW':
      return { state: { ...current, phase: PHASES.STREAMING_SLOW }, effects };
    case 'DONE': {
      if (!String(current.partialText || '').trim()) {
        return {
          state: {
            ...current,
            phase: PHASES.FAILED,
            error: { code: 'empty_reply', message: '模型没有返回任何内容', hint: '请重试或换一个模型' },
          },
          effects,
        };
      }
      effects.push({ type: 'persist_message' });
      return { state: { ...current, phase: PHASES.DONE }, effects };
    }
    case 'ERROR':
      return {
        state: { ...current, phase: PHASES.FAILED, error: normalizeError(event?.error) },
        effects,
      };
    case 'CANCEL':
      effects.push({ type: 'cancel_stream' });
      if (String(current.partialText || '').trim()) effects.push({ type: 'persist_partial' });
      return { state: { ...current, phase: PHASES.CANCELLED }, effects };
    case 'RESET':
      return { state: createInitialState({ draft: current.draft, images: current.images }), effects };
    default:
      return { state: current, effects };
  }
}

/** 流式事件适配：delta / error / cancelled / done / slow */
function applyStreamEvent(state, event) {
  const type = String(event?.type || '').toLowerCase();
  if (type === 'delta' || type === 'text') return reduce(state, { type: 'DELTA', text: event.text || event.delta || '' });
  if (type === 'error') return reduce(state, { type: 'ERROR', error: event.error || event.message });
  if (type === 'cancelled' || type === 'canceled') return reduce(state, { type: 'CANCEL' });
  if (type === 'done') return reduce(state, { type: 'DONE' });
  if (type === 'slow') return reduce(state, { type: 'SLOW' });
  return reduce(state, event);
}

module.exports = {
  PHASES,
  createInitialState,
  isBusy,
  reduce,
  applyStreamEvent,
};