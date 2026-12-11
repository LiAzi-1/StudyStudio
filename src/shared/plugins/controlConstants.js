'use strict';
/**
 * 自动控制原理绘图（control 引擎）的唯一常量来源。
 *
 * 约束：容差、上限、错误码只在这里定义，其他 control 模块只能 import，
 * 不得再写裸的 1e-6 / 1e-9 之类魔法数（REQ-CTRL-119 / REQ-CTRL-140 / REQ-CTRL-151）。
 */

const MODES = Object.freeze([
  'block',
  'signalFlow',
  'bode',
  'nyquist',
  'rootLocus',
  'step',
  'poleZero',
]);

const GRAPH_MODES = Object.freeze(['block', 'signalFlow']);

const MODE_LABELS = Object.freeze({
  block: '方框图',
  signalFlow: '信号流图',
  bode: '伯德图',
  nyquist: '奈奎斯特图',
  rootLocus: '根轨迹',
  step: '阶跃响应',
  poleZero: '零极点图',
});

const LIMITS = Object.freeze({
  maxOrder: 20,
  maxPolyLen: 41,
  maxBodePoints: 2000,
  minBodePoints: 100,
  maxRootLocusSamples: 1000,
  minRootLocusSamples: 50,
  maxStepSamples: 20000,
  maxNodes: 40,
  maxEdges: 200,
  maxPaths: 200,
  maxStepsShown: 12,
  maxSteps: 40,
  maxWarnings: 20,
  maxAmbiguities: 12,
  maxSummary: 12,
  maxAsk: 20,
  maxText: 300,
  maxLabel: 40,
  maxGainText: 64,
  maxCacheBytes: 512 * 1024,
});

const TOL = Object.freeze({
  root: 1e-6,
  identity: 1e-9,
  realZero: 1e-9,
  axisCross: 1e-6,
  cancelRel: 1e-6,
  dupGap: 1e-4,
  rootFailRatio: 0.2,
  rootMaxIter: 500,
  rootConverge: 1e-12,
  dbClip: 400,
  coefSpanWarn: 1e12,
  padeValidRatio: 0.1,
  windingUncertain: 0.05,
  crossingMergeRelative: 0.01,
  nearPoleRelative: 1e-4,
});

const CONTROL_ERRORS = Object.freeze({
  irInvalid: 'E_IR_INVALID',
  structInvalid: 'E_STRUCT_INVALID',
  algebraicLoop: 'E_ALGEBRAIC_LOOP',
  tooManyPaths: 'E_TOO_MANY_PATHS',
  singular: 'E_SINGULAR',
  rootFail: 'E_ROOT_FAIL',
  orderLimit: 'E_ORDER_LIMIT',
  sampleLimit: 'E_SAMPLE_LIMIT',
  paramRange: 'E_PARAM_RANGE',
  featureOutOfScope: 'E_FEATURE_OUT_OF_SCOPE',
  delayInvalid: 'E_DELAY_INVALID',
  noOutputPath: 'E_NO_OUTPUT_PATH',
  approxOnly: 'E_APPROX_ONLY',
  resultUnserializable: 'E_RESULT_UNSERIALIZABLE',
  cacheWrite: 'E_CACHE_WRITE',
  dataDirReadonly: 'E_DATA_DIR_READONLY',
  aiTimeout: 'E_AI_TIMEOUT',
  aiInvalid: 'E_AI_INVALID',
  notImplemented: 'E_NOT_IMPLEMENTED',
});

const ERROR_MESSAGES = Object.freeze({
  E_IR_INVALID: '题目结构不是控制系统图形，无法识别',
  E_STRUCT_INVALID: '方框图结构不完整',
  E_ALGEBRAIC_LOOP: '存在不含环节的代数环，无法化简',
  E_TOO_MANY_PATHS: '前向通路或回路超过上限，请手工化简',
  E_SINGULAR: '分母或反馈通道为零，计算奇异',
  E_ROOT_FAIL: '求根数值不稳，建议降阶或改用频域分析',
  E_ORDER_LIMIT: '多项式阶数超过上限，请先降阶',
  E_SAMPLE_LIMIT: '采样点数或仿真步数超过上限，请减小范围',
  E_PARAM_RANGE: '参数范围不合法，请检查频率、K 或时间设置',
  E_FEATURE_OUT_OF_SCOPE: '该设置超出本期支持范围',
  E_DELAY_INVALID: '延迟时间必须是非负数',
  E_NO_OUTPUT_PATH: '系统没有输出通道',
  E_APPROX_ONLY: '当前只能给出近似结果',
  E_RESULT_UNSERIALIZABLE: '结果无法序列化，请反馈诊断信息',
  E_CACHE_WRITE: '结果未能保存到缓存，不影响本次查看',
  E_DATA_DIR_READONLY: '插件数据目录不可写，参数配置无法保存',
  E_AI_TIMEOUT: 'AI 响应超时，请重试或手工输入',
  E_AI_INVALID: 'AI 返回的结果不是合法 JSON',
  E_NOT_IMPLEMENTED: '该图形类型尚未实现',
});

const DEFAULT_PARAMS = Object.freeze({
  block: Object.freeze({ gridSize: 20, snap: true }),
  signalFlow: Object.freeze({ gridSize: 20, snap: true }),
  bode: Object.freeze({
    omegaMin: 0.1,
    omegaMax: 100,
    points: 400,
    showAsymptote: false,
    showGrid: true,
    showZeroDb: true,
    showPhaseRef: true,
  }),
  nyquist: Object.freeze({
    omegaMin: 0,
    omegaMax: 1000,
    points: 400,
    showMirror: true,
    showCritical: true,
    showUnitCircle: true,
  }),
  rootLocus: Object.freeze({
    kMin: 0,
    kMax: 50,
    samples: 200,
    logScale: true,
    showGrid: true,
    dampingLines: false,
    critPoints: true,
  }),
  step: Object.freeze({
    T: 10,
    dt: 0.005,
    amplitude: 1,
    showBands: true,
    showSteady: true,
    showPeak: true,
  }),
  poleZero: Object.freeze({
    dampingLines: false,
    showCancel: true,
  }),
});

function isMode(value) {
  return MODES.includes(String(value || '').trim());
}

function messageFor(code, detail) {
  const base = ERROR_MESSAGES[code] || '计算失败';
  const extra = detail === undefined || detail === null ? '' : String(detail).trim();
  return extra ? `${base}：${extra}` : base;
}

/** 统一失败骨架：7 个键齐全，steps 一定为空数组（AC-014.2）。 */
function errorResult(code, mode = '', detail = '') {
  const message = messageFor(code, detail);
  return {
    ok: false,
    mode: String(mode || ''),
    code,
    error: message,
    errors: [message],
    approx: false,
    delayApprox: null,
    summary: [],
    steps: [],
    assumptions: [],
    ambiguities: [],
    warnings: [],
    diagram: null,
    digits: { default: 4, axis: 3 },
  };
}

function sanitizeError(err) {
  const code = (err && typeof err === 'object' && err.code) || CONTROL_ERRORS.singular;
  const message = (err && typeof err === 'object' && err.message) || String(err || '计算失败');
  return { code: String(code), message: String(message) };
}

module.exports = {
  MODES,
  GRAPH_MODES,
  MODE_LABELS,
  LIMITS,
  TOL,
  CONTROL_ERRORS,
  ERROR_MESSAGES,
  DEFAULT_PARAMS,
  isMode,
  messageFor,
  errorResult,
  sanitizeError,
};