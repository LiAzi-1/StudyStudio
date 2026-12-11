'use strict';
/**
 * 考研数学图示（math 引擎）的唯一常量来源。
 *
 * 约束：容差、上限、错误码只在这里定义，其他 math 模块只能 import，
 * 不得再写裸的 1e-6 / 1e-9 之类魔法数。
 */

const MODES = Object.freeze([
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

const M1_MODES = Object.freeze([
  'function',
  'limit',
  'derivative',
  'integral',
  'series',
  'ode',
]);

const MODE_LABELS = Object.freeze({
  function: '一元函数图像与性质',
  limit: '极限与连续',
  derivative: '导数应用',
  integral: '积分',
  series: '级数',
  ode: '微分方程',
  region2d: '二重积分区域',
  region3d: '三重积分区域',
  space: '空间解析几何',
  linear: '线性代数',
  probability: '概率统计',
});

const RESULT_FIELDS = Object.freeze([
  'result',
  'steps',
  'summary',
  'diagram',
  'analysis',
  'explanation',
  'roots',
  'extrema',
  'inflections',
  'asymptotes',
  'warnings',
]);

const LIMITS = Object.freeze({
  maxExprChars: 2000,
  maxAstDepth: 200,
  maxCurveSamples: 2000,
  maxTotalSamples: 8000,
  maxSampleDepth: 12,
  maxRootIter: 200,
  maxIntegralIntervals: 5000,
  maxIntegralEvals: 200000,
  maxSeriesTerms: 200,
  maxGridSteps: 40,
  maxTargets: 20,
  maxAmbiguityOptions: 6,
  maxQuestionChars: 200,
  maxOptionChars: 60,
  maxAboutChars: 60,
  yClip: 1e6,
  maxSummary: 12,
  maxSteps: 40,
  maxWarnings: 20,
  maxAmbiguities: 12,
});

const TOL = Object.freeze({
  root: 1e-8,
  flatness: 0.02,
  dupGap: 1e-4,
  integralAbs: 1e-8,
  integralRel: 1e-8,
  derivativeStep: 1e-5,
});

const DIGITS = Object.freeze({
  default: 4,
  axis: 3,
});

// math 自身的结果/缓存结构版本：IR 或 diagram 出现不兼容变更时递增。
const MATH_SCHEMA_VERSION = 1;

const MATH_ERRORS = Object.freeze({
  irInvalid: 'E_MATH_IR_INVALID',
  modeInvalid: 'E_MATH_MODE_INVALID',
  exprParse: 'E_MATH_EXPR_PARSE',
  domainEmpty: 'E_MATH_DOMAIN_EMPTY',
  sampleLimit: 'E_MATH_SAMPLE_LIMIT',
  oscillation: 'E_MATH_OSCILLATION',
  integralDiverge: 'E_MATH_INTEGRAL_DIVERGE',
  regionType: 'E_MATH_REGION_TYPE',
  complexResult: 'E_MATH_COMPLEX_RESULT',
  paramRange: 'E_MATH_PARAM_RANGE',
  featureOutOfScope: 'E_MATH_FEATURE_OUT_OF_SCOPE',
  resultUnserializable: 'E_MATH_RESULT_UNSERIALIZABLE',
  aiTimeout: 'E_MATH_AI_TIMEOUT',
  aiInvalid: 'E_MATH_AI_INVALID',
  cacheWrite: 'E_MATH_CACHE_WRITE',
  dataDirReadonly: 'E_MATH_DATA_DIR_READONLY',
  notImplemented: 'E_MATH_NOT_IMPLEMENTED',
});

const ERROR_MESSAGES = Object.freeze({
  E_MATH_IR_INVALID: '题目结构不是数学题，请切换插件',
  E_MATH_MODE_INVALID: '题型不在支持范围内',
  E_MATH_EXPR_PARSE: '表达式解析失败',
  E_MATH_DOMAIN_EMPTY: '表达式没有实数定义域',
  E_MATH_SAMPLE_LIMIT: '采样点数超过上限，已降采样',
  E_MATH_OSCILLATION: '函数在该区间高频振荡，只能给出近似图像',
  E_MATH_INTEGRAL_DIVERGE: '数值积分不收敛或发散',
  E_MATH_REGION_TYPE: '积分区域类型无法判定',
  E_MATH_COMPLEX_RESULT: '结果包含复数，已跳过非实数区段',
  E_MATH_PARAM_RANGE: '参数或范围不合法',
  E_MATH_FEATURE_OUT_OF_SCOPE: '本期未实现该题型',
  E_MATH_RESULT_UNSERIALIZABLE: '结果无法序列化，请反馈诊断信息',
  E_MATH_AI_TIMEOUT: 'AI 响应超时，请重试或手动输入',
  E_MATH_AI_INVALID: 'AI 返回的结果不是合法 JSON',
  E_MATH_CACHE_WRITE: '结果未能保存到缓存，不影响本次查看',
  E_MATH_DATA_DIR_READONLY: '插件数据目录不可写',
  E_MATH_NOT_IMPLEMENTED: '该图形类型尚未实现',
});

const DEFAULT_PARAMS = Object.freeze({
  function: Object.freeze({
    feature: Object.freeze(['drawn', 'properties', 'extrema', 'inflection', 'asymptote']),
    asymptote: true,
    samples: null,
  }),
  limit: Object.freeze({
    approach: null,
    side: 'both',
    compare: null,
  }),
  derivative: Object.freeze({
    apply: Object.freeze(['tangent']),
  }),
  integral: Object.freeze({
    integralKind: 'definite',
    lower: null,
    upper: null,
    axis: 'x',
  }),
  series: Object.freeze({
    seriesKind: 'partialSum',
    generalTerm: '',
    nRange: Object.freeze([1, 50]),
  }),
  ode: Object.freeze({
    odeKind: 'directionField',
    initial: null,
    grid: Object.freeze({ xSteps: 20, ySteps: 20 }),
    xRange: null,
  }),
  region2d: Object.freeze({}),
  region3d: Object.freeze({}),
  space: Object.freeze({}),
  linear: Object.freeze({}),
  probability: Object.freeze({}),
});

function isMode(value) {
  return MODES.includes(String(value || '').trim());
}

function isM1Mode(value) {
  return M1_MODES.includes(String(value || '').trim());
}

function messageFor(code, detail) {
  const base = ERROR_MESSAGES[code] || '计算失败';
  const extra = detail === undefined || detail === null ? '' : String(detail).trim();
  return extra ? `${base}：${extra}` : base;
}

/** 统一失败骨架：核心 7 键齐全，列表字段为空数组（对齐 control.errorResult）。 */
function errorResult(code, mode = '', detail = '') {
  const message = messageFor(code, detail);
  return {
    ok: false,
    mode: String(mode || ''),
    code,
    error: message,
    errors: [message],
    approx: false,
    summary: [],
    steps: [],
    assumptions: [],
    ambiguities: [],
    warnings: [],
    diagram: null,
    digits: { default: DIGITS.default, axis: DIGITS.axis },
  };
}

function sanitizeError(err) {
  const code = (err && typeof err === 'object' && err.code) || MATH_ERRORS.notImplemented;
  const message = (err && typeof err === 'object' && err.message) || String(err || '计算失败');
  return { code: String(code), message: String(message) };
}

module.exports = {
  MODES,
  M1_MODES,
  MODE_LABELS,
  RESULT_FIELDS,
  LIMITS,
  TOL,
  DIGITS,
  MATH_SCHEMA_VERSION,
  MATH_ERRORS,
  ERROR_MESSAGES,
  DEFAULT_PARAMS,
  isMode,
  isM1Mode,
  messageFor,
  errorResult,
  sanitizeError,
};