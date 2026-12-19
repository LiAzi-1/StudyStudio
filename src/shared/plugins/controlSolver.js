'use strict';
/**
 * control 引擎的统一求解入口：7 个 mode 的分派、参数校验、结果装配与清洗。
 *
 * 数值全部本地计算；AI 不参与任何数值。
 */

const {
  MODES,
  LIMITS,
  TOL,
  CONTROL_ERRORS,
  DEFAULT_PARAMS,
  errorResult,
} = require('./controlConstants.js');
const {
  polyAdd,
  polyMul,
  polyTrim,
  polyRoots,
  realRoots,
  evalTfAtJw,
  clipDb,
  toStateSpace,
  simulateStep,
  wrapToPi180,
  unwrapPhaseDeg,
  countWinding,
  sanitizeDeep,
  roundSig,
  sortRoots,
  padeFirst,
  cAbs,
} = require('./controlMath.js');
const { parseGain, tfMul, tfToString } = require('./controlExpr.js');
const { normalizeControlGraph, solveBlock } = require('./controlBlockSolver.js');

const FORBIDDEN_IR_FIELDS = [
  'result',
  'steps',
  'summary',
  'diagram',
  'bodePoints',
  'roots',
  'margins',
  'metrics',
  'poles',
  'zeros',
  'branches',
  'winding',
  'criticalGain',
];

function clampText(value, max) {
  return String(value === undefined || value === null ? '' : value).slice(0, max);
}

function normalizeAmbiguities(raw) {
  if (!Array.isArray(raw)) return { list: [], warning: 'ambiguities 不是数组，已按空数组处理' };
  const list = raw
    .slice(0, LIMITS.maxAmbiguities)
    .map((item) => ({
      question: clampText(item && item.question, 200),
      options: Array.isArray(item && item.options) ? item.options.slice(0, 6).map((opt) => clampText(opt, 60)) : [],
      about: clampText(item && item.about, 60),
    }))
    .filter((item) => item.question);
  return { list, warning: '' };
}

/**
 * 形状层规范化：由 host 的 normalizeIr 调用。
 * 失败抛错（由 extract 转成 E_IR_INVALID）；不校验计算可行性。
 */
function normalizeControlIr(ir) {
  if (!ir || typeof ir !== 'object' || ir.kind !== 'control') {
    const error = new Error('不是控制系统图形');
    error.code = CONTROL_ERRORS.irInvalid;
    throw error;
  }
  const mode = String(ir.mode || '').trim();
  if (!MODES.includes(mode)) {
    const error = new Error(`mode 必须是 ${MODES.join(' / ')} 之一`);
    error.code = CONTROL_ERRORS.irInvalid;
    throw error;
  }
  const next = { ...ir };
  next.__stripped = [];
  FORBIDDEN_IR_FIELDS.forEach((field) => {
    if (Object.prototype.hasOwnProperty.call(next, field)) {
      delete next[field];
      next.__stripped.push(field);
    }
  });
  const ambiguity = normalizeAmbiguities(ir.ambiguities);
  next.ambiguities = ambiguity.list;
  next.__warnings = [];
  if (ambiguity.warning) next.__warnings.push(ambiguity.warning);
  next.title = clampText(ir.title, 120);
  next.ask = Array.isArray(ir.ask)
    ? ir.ask.slice(0, LIMITS.maxAsk).map((item) => clampText(item, LIMITS.maxText)).filter(Boolean)
    : [];
  next.params = {
    ...(DEFAULT_PARAMS[mode] || {}),
    ...(ir.params && typeof ir.params === 'object' ? ir.params : {}),
  };
  if (mode === 'block' || mode === 'signalFlow') {
    const graph = normalizeControlGraph({ ...ir, mode });
    [...graph.warnings, ...(next.__warnings || [])].forEach((warning) => {
      if (!next.__warnings.includes(warning)) next.__warnings.push(warning);
    });
    next.nodes = graph.nodes;
    next.edges = graph.edges;
    next.inputs = graph.inputs;
    next.outputs = graph.outputs;
    next.gridSize = graph.gridSize;
  } else if (ir.tf && typeof ir.tf === 'object') {
    next.tf = { ...ir.tf };
  }
  next.range = ir.range && typeof ir.range === 'object' ? { ...ir.range } : {};
  next.display = ir.display && typeof ir.display === 'object' ? { ...ir.display } : {};
  return next;
}

function emptyResult(mode) {
  return {
    ok: false,
    mode: String(mode || ''),
    code: CONTROL_ERRORS.singular,
    error: '',
    errors: [],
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

function finalizeResult(result) {
  const sanitized = sanitizeDeep(result);
  const next = sanitized.value || result;
  if (sanitized.invalidPaths.length) {
    next.warnings = Array.isArray(next.warnings) ? next.warnings.slice() : [];
    next.warnings.push(`结果中有 ${sanitized.invalidPaths.length} 处非有限值已置为 null`);
  }
  next.digits = next.digits || { default: 4, axis: 3 };
  next.approx = Boolean(next.approx);
  next.delayApprox = next.delayApprox || null;
  ['summary', 'steps', 'assumptions', 'ambiguities', 'warnings'].forEach((key) => {
    if (!Array.isArray(next[key])) next[key] = [];
  });
  if (next.summary.length > LIMITS.maxSummary) next.summary = next.summary.slice(0, LIMITS.maxSummary);
  if (next.warnings.length > LIMITS.maxWarnings) next.warnings = next.warnings.slice(0, LIMITS.maxWarnings);
  if (next.steps.length > LIMITS.maxSteps) next.steps = next.steps.slice(0, LIMITS.maxSteps);
  return next;
}

/* ------------------------------ 传递函数 ------------------------------ */

function normalizeTf(raw, defaults = {}) {
  const tf = raw && typeof raw === 'object' ? raw : {};
  const numRaw = Array.isArray(tf.num) ? tf.num : defaults.num || [1];
  const denRaw = Array.isArray(tf.den) ? tf.den : defaults.den || [1, 1];
  const num = numRaw.map((item) => Number(item));
  const den = denRaw.map((item) => Number(item));
  if (!num.length || !den.length) {
    return { ok: false, code: CONTROL_ERRORS.irInvalid, error: '传递函数系数为空' };
  }
  if (num.some((item) => !Number.isFinite(item)) || den.some((item) => !Number.isFinite(item))) {
    return { ok: false, code: CONTROL_ERRORS.paramRange, error: '传递函数系数必须是有限数' };
  }
  if (num.length > LIMITS.maxOrder + 1 || den.length > LIMITS.maxOrder + 1) {
    return { ok: false, code: CONTROL_ERRORS.orderLimit, error: `阶数超过上限 ${LIMITS.maxOrder}` };
  }
  const gainRaw = Number(tf.gain);
  const gain = Number.isFinite(gainRaw) ? gainRaw : 1;
  const delayRaw = Number(tf.delay === undefined || tf.delay === null ? 0 : tf.delay);
  if (!Number.isFinite(delayRaw) || delayRaw < 0) {
    return { ok: false, code: CONTROL_ERRORS.delayInvalid, error: '延迟时间必须是非负数' };
  }
  const denTrim = polyTrim(den);
  if (denTrim.length === 1 && Math.abs(denTrim[0]) < TOL.identity) {
    return { ok: false, code: CONTROL_ERRORS.singular, error: '分母为零' };
  }
  return {
    ok: true,
    tf: {
      gain,
      num: polyTrim(num),
      den: denTrim,
      delay: delayRaw,
      feedback: tf.feedback === 'positive' ? 'positive' : 'negative',
      closedLoop: tf.closedLoop !== false,
    },
  };
}

function tfIsZero(tf) {
  return tf.num.length === 1 && Math.abs(tf.num[0]) < TOL.identity;
}

function alignPoly(poly, length) {
  const list = polyTrim(poly);
  if (list.length >= length) return list;
  return new Array(length - list.length).fill(0).concat(list);
}


function applyDelayPreciseWarnings(tf) {
  return tf.delay > 0 ? [`含延迟 τ=${tf.delay} s，相位按 −ωτ 精确叠加`] : [];
}

/* ------------------------------ Bode ------------------------------ */

/** 降幂系数多项式里位于原点的根个数（末尾连续 0 系数，即 s 的因式数） */
function countOriginRoots(poly) {
  const arr = Array.isArray(poly) ? poly : [];
  let n = 0;
  for (let i = arr.length - 1; i >= 0; i -= 1) {
    if (Math.abs(Number(arr[i]) || 0) < 1e-12) n += 1;
    else break;
  }
  return n;
}

/**
 * 按转折频率（极点/零点模长）自动选伯德图频率窗口，贴合教材习惯（如 10⁻³~10¹）。
 * 有积分环节时低频多留两个十倍频，保证 −20/−40 dB/dec 区段画得全；跨度至少 2 个十倍频。
 */
function autoBodeRange(tf) {
  const corners = [];
  const collect = (poly) => {
    const res = polyRoots(poly, { strict: false });
    (res && Array.isArray(res.roots) ? res.roots : []).forEach((root) => {
      const mag = Math.hypot(Number(root.re) || 0, Number(root.im) || 0);
      if (Number.isFinite(mag) && mag > 1e-9) corners.push(mag);
    });
  };
  collect(tf.den);
  collect(tf.num);
  const type = Math.abs(countOriginRoots(tf.den) - countOriginRoots(tf.num));
  let omegaMin;
  let omegaMax;
  if (corners.length) {
    const minCorner = Math.min(...corners);
    const maxCorner = Math.max(...corners);
    omegaMin = minCorner / (type > 0 ? 100 : 10);
    omegaMax = maxCorner * 10;
  } else {
    omegaMin = DEFAULT_PARAMS.bode.omegaMin;
    omegaMax = DEFAULT_PARAMS.bode.omegaMax;
  }
  if (!(omegaMax / omegaMin >= 100)) {
    const geo = Math.sqrt(omegaMin * omegaMax);
    omegaMin = Math.min(omegaMin, geo / 10);
    omegaMax = Math.max(omegaMax, geo * 10);
  }
  // 对齐到整十倍频，与教材一致
  omegaMin = 10 ** Math.floor(Math.log10(omegaMin));
  omegaMax = 10 ** Math.ceil(Math.log10(omegaMax));
  return { omegaMin: roundSig(omegaMin, 6), omegaMax: roundSig(omegaMax, 6) };
}

/** 生成「一步步能追溯」的伯德图解题步骤（只引用已算出的量，不改数） */
function buildBodeSteps({ tf, margins, omegaC, omegaG, omegaMin, omegaMax }) {
  const marks = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨'];
  const steps = [];
  const order = Math.max(0, tf.den.length - 1);
  const denOrigin = countOriginRoots(tf.den);
  const numOrigin = countOriginRoots(tf.num);
  const type = denOrigin - numOrigin;
  steps.push({
    title: '写出开环传递函数',
    value: tfToString(tf),
    detail: `分子系数 [${tf.num.join(', ')}]，分母系数 [${tf.den.join(', ')}]，增益 K=${tf.gain}，系统阶次 n=${order}。`,
  });

  const corners = [];
  const pushCorners = (poly, kind) => {
    (polyRoots(poly, { strict: false }).roots || []).forEach((root) => {
      const mag = Math.hypot(root.re, root.im);
      if (mag > 1e-9) corners.push({ omega: mag, kind, complex: Math.abs(root.im) > 1e-6 });
    });
  };
  pushCorners(tf.den, '极点');
  pushCorners(tf.num, '零点');
  corners.sort((a, b) => a.omega - b.omega);
  const uniq = [];
  corners.forEach((c) => {
    if (!uniq.some((u) => Math.abs(u.omega - c.omega) < 1e-6 * Math.max(1, c.omega))) uniq.push(c);
  });

  if (type !== 0) {
    steps.push({
      title: '低频段与积分环节',
      value: `低频渐近线斜率 ${-20 * type} dB/dec`,
      detail: `分母有 ${denOrigin} 个原点极点、分子有 ${numOrigin} 个原点零点，净积分环节 ${type} 个，所以 ω→0 时幅频是一条斜率 ${-20 * type} dB/dec 的直线，相位从 ${-90 * type}° 附近起步。`,
    });
  }

  steps.push({
    title: '转折频率与分段斜率',
    value: uniq.length ? `${uniq.map((c) => c.omega.toPrecision(3)).join(' / ')} rad/s` : '无',
    detail: uniq.length
      ? `各转折频率：${uniq.map((c) => `${c.kind}${c.complex ? '（二阶）' : ''} ${c.omega.toPrecision(3)}`).join('，')}。每遇到一阶极点斜率 −20 dB/dec、一阶零点 +20 dB/dec，二阶环节 −40 dB/dec；据此逐段画出对数幅频特性。`
      : '没有有限转折频率，幅频是一条直线。',
  });

  if (omegaC.length) {
    const pmPhase = roundSig(wrapToPi180(Number(margins.PM) - 180), 3);
    steps.push({
      title: '求幅值穿越频率 ωc',
      value: `ωc = ${omegaC[0].omega} rad/s`,
      detail: `令 20lg|G(jω)| = 0 dB，解得穿越频率 ωc = ${omegaC[0].omega} rad/s，此时相位 ∠G(jωc) ≈ ${pmPhase}°。`,
      formula: '|G(jωc)| = 1（0 dB）',
    });
    steps.push({
      title: '计算相位裕度 PM',
      value: `PM = ${margins.PM}°`,
      detail: `PM = 180° + ∠G(jωc) = 180° + (${pmPhase}°) = ${margins.PM}°。${Number(margins.PM) > 0 ? '相位裕度为正。' : '相位裕度非正。'}`,
      formula: 'PM = 180° + ∠G(jωc)',
    });
  } else {
    steps.push({ title: '幅值穿越频率', value: '不存在', detail: `在 ${omegaMin}~${omegaMax} 内幅频没有穿过 0 dB，无法用 PM 判稳。` });
  }

  if (omegaG.length) {
    steps.push({
      title: '求相位穿越频率 ωg 与增益裕度 GM',
      value: `ωg = ${omegaG[0].omega} rad/s，GM = ${margins.GM} dB`,
      detail: `令 ∠G(jω) = −180° 解得 ωg = ${omegaG[0].omega} rad/s，此处 20lg|G(jωg)| = ${omegaG[0].magnitudeDb} dB，所以 GM = −20lg|G(jωg)| = ${margins.GM} dB。`,
      formula: 'GM = −20lg|G(jωg)|',
    });
  } else {
    steps.push({ title: '增益裕度', value: '不存在', detail: '相位曲线没有穿越 −180°（或只在 ω→0 处等于 −180°），GM 视为无穷大。' });
  }

  steps.push({
    title: '判稳结论',
    value: margins.stability === 'stable' ? '闭环稳定' : margins.stability === 'unstable' ? '闭环不稳定' : margins.stability === 'marginal' ? '临界稳定' : '无法判定',
    detail: `稳定判据：PM>0 且 GM>0 时闭环稳定。本题 PM=${margins.PM === null ? '—' : `${margins.PM}°`}，GM=${margins.GM === null ? '—' : `${margins.GM} dB`}。`,
  });

  // 统一按顺序编号，避免系统无积分环节时跳号
  return steps.map((step, index) => ({ ...step, title: `${marks[index] || `(${index + 1})`} ${step.title}` }));
}

function interpolateLogOmega(omegaA, omegaB, t) {
  const la = Math.log10(omegaA);
  const lb = Math.log10(omegaB);
  return 10 ** (la + t * (lb - la));
}

function findZeroCrossings(omegas, values) {
  const crossings = [];
  for (let i = 0; i < values.length - 1; i += 1) {
    const a = values[i];
    const b = values[i + 1];
    if (a === null || b === null) continue;
    if (a === 0 || a * b < 0) {
      const t = a === 0 ? 0 : a / (a - b);
      crossings.push({ index: i, t, omega: interpolateLogOmega(omegas[i], omegas[i + 1], t) });
    }
  }
  return crossings;
}

function interpolateValue(values, crossing) {
  const a = values[crossing.index];
  const b = values[crossing.index + 1];
  if (a === null || b === null) return null;
  return a + crossing.t * (b - a);
}

function mergeCrossings(list) {
  const merged = [];
  for (const item of list) {
    const near = merged.find(
      (existing) =>
        Math.abs(existing.omega - item.omega) / Math.max(1, existing.omega) < TOL.crossingMergeRelative,
    );
    if (!near) merged.push(item);
  }
  return merged;
}

function solveBode(ir) {
  const tfResult = normalizeTf(ir.tf);
  if (!tfResult.ok) return errorResult(tfResult.code, 'bode', tfResult.error);
  const tf = tfResult.tf;
  if (tfIsZero(tf)) return errorResult(CONTROL_ERRORS.noOutputPath, 'bode', '分子为零');
  // 频率范围：用户显式指定（ir.range，或 ir.params 里明确偏离默认值）时尊重用户；
  // 否则按转折频率自动取窗，避免积分系统低频段被 0.1~100 的默认窗截掉。
  const rangeIn = ir.range || {};
  const paramsIn = ir.params || {};
  const def = DEFAULT_PARAMS.bode;
  const hasVal = (v) => v !== undefined && v !== null && v !== '';
  const diffDefault = (v, d) => hasVal(v) && Number.isFinite(Number(v)) && Number(v) !== Number(d);
  const explicitMin = (hasVal(rangeIn.omegaMin) && Number.isFinite(Number(rangeIn.omegaMin))) || diffDefault(paramsIn.omegaMin, def.omegaMin);
  const explicitMax = (hasVal(rangeIn.omegaMax) && Number.isFinite(Number(rangeIn.omegaMax))) || diffDefault(paramsIn.omegaMax, def.omegaMax);
  const autoRange = autoBodeRange(tf);
  const baseParams = { ...def };
  if (!explicitMin) baseParams.omegaMin = autoRange.omegaMin;
  if (!explicitMax) baseParams.omegaMax = autoRange.omegaMax;
  const params = { ...baseParams, ...paramsIn, ...rangeIn };
  const omegaMin = Number(params.omegaMin);
  const omegaMax = Number(params.omegaMax);
  const points = Math.round(Number(params.points));
  if (!Number.isFinite(omegaMin) || omegaMin <= 0 || !Number.isFinite(omegaMax) || omegaMax <= omegaMin) {
    return errorResult(CONTROL_ERRORS.paramRange, 'bode', '频率范围需满足 0 < ωmin < ωmax');
  }
  if (!Number.isFinite(points) || points < LIMITS.minBodePoints || points > LIMITS.maxBodePoints) {
    return errorResult(CONTROL_ERRORS.sampleLimit, 'bode', `采样点数需在 ${LIMITS.minBodePoints}–${LIMITS.maxBodePoints} 之间`);
  }
  const omegas = [];
  for (let i = 0; i < points; i += 1) {
    const ratio = i / (points - 1);
    omegas.push(omegaMin * (omegaMax / omegaMin) ** ratio);
  }
  const samples = omegas.map((omega) => evalTfAtJw(tf, omega));
  const phaseUnwrap = unwrapPhaseDeg(samples.map((item) => (item.phaseDeg === null ? 0 : item.phaseDeg)));
  // 相位分支对齐教材：让起始相位落在 −90°×(原点极点−原点零点) 附近（积分系统从 −180° 起画，
  // 一路画到 −450°/−360°，而不是被折回成 +180°→−83°）。只调整显示分支，不改变裕度判定。
  const originType = countOriginRoots(tf.den) - countOriginRoots(tf.num);
  const branchTarget = -90 * originType;
  const phaseShift = phaseUnwrap.unwrapped.length
    ? Math.round((branchTarget - phaseUnwrap.unwrapped[0]) / 360) * 360
    : 0;
  const pointsOut = samples.map((item, index) => ({
    omega: roundSig(item.omega, 6),
    re: item.singular ? null : roundSig(item.re, 6),
    im: item.singular ? null : roundSig(item.im, 6),
    magnitude: item.mag === null ? null : roundSig(item.mag, 6),
    magnitudeDb: item.magDb === null ? null : roundSig(clipDb(item.magDb), 3),
    phaseDeg: item.singular ? null : roundSig((phaseUnwrap.unwrapped[index] ?? item.phaseDeg) + phaseShift, 3),
    phaseWrappedDeg: item.singular ? null : roundSig(phaseUnwrap.wrapped[index] ?? item.phaseWrappedDeg, 3),
    singular: item.singular,
  }));
  const magDbValues = pointsOut.map((item) => item.magnitudeDb);
  const magnitudeCrossings = mergeCrossings(findZeroCrossings(omegas, magDbValues));
  const phaseValues = pointsOut.map((item) => (item.phaseDeg === null ? null : wrapToPi180(item.phaseDeg + 180)));
  const phaseCrossings = mergeCrossings(findZeroCrossings(omegas, phaseValues));
  const omegaC = magnitudeCrossings.slice(0, 5).map((crossing) => ({
    omega: roundSig(crossing.omega, 6),
    magnitudeDb: 0,
    phaseDeg: roundSig(interpolateValue(pointsOut.map((item) => item.phaseDeg), crossing) ?? 0, 3),
    interpolated: true,
  }));
  const omegaG = phaseCrossings.slice(0, 5).map((crossing) => ({
    omega: roundSig(crossing.omega, 6),
    magnitudeDb: roundSig(clipDb(interpolateValue(magDbValues, crossing) ?? 0), 3),
    phaseDeg: -180,
    interpolated: true,
  }));
  const warnings = applyDelayPreciseWarnings(tf);
  if (samples.some((item) => item.singular)) warnings.push('存在奇异点（极点在扫频范围内），曲线在该点断开');
  const margins = { PM: null, GM: null, PMdeg: null, GMdb: null, stability: 'none', note: '' };
  if (omegaC.length) {
    const phase = omegaC[0].phaseDeg;
    const PM = roundSig(wrapToPi180(180 + phase), 3);
    margins.PM = PM;
    margins.PMdeg = PM;
    margins.omegaC = omegaC[0].omega;
  }
  if (omegaG.length) {
    const GM = roundSig(-omegaG[0].magnitudeDb, 3);
    margins.GM = GM;
    margins.GMdb = GM;
    margins.omegaG = omegaG[0].omega;
  }
  if (margins.PM === null && margins.GM === null) {
    margins.stability = 'none';
    margins.note = '不存在穿越频率，无法给出裕度';
  } else if (
    (margins.PM === null || margins.PM > 0) &&
    (margins.GM === null || margins.GM > 0) &&
    (margins.PM !== null || margins.GM !== null)
  ) {
    margins.stability = margins.PM === 0 || margins.GM === 0 ? 'marginal' : 'stable';
  } else {
    margins.stability = 'unstable';
  }
  const summary = [];
  summary.push(
    margins.PM === null ? '相位裕度：不存在（无 0dB 穿越）' : `相位裕度 PM = ${margins.PM}°`,
  );
  summary.push(
    margins.GM === null ? '增益裕度：不存在（相位未穿越 −180°）' : `增益裕度 GM = ${margins.GM} dB`,
  );
  summary.push(
    margins.stability === 'stable'
      ? '结论：闭环稳定'
      : margins.stability === 'unstable'
        ? '结论：闭环不稳定'
        : margins.stability === 'marginal'
          ? '结论：临界稳定'
          : '结论：无法判定',
  );
  const steps = buildBodeSteps({ tf, margins, omegaC, omegaG, omegaMin, omegaMax });
  return finalizeResult({
    ok: true,
    mode: 'bode',
    approx: false,
    delayApprox: null,
    summary,
    steps,
    assumptions: tf.delay ? ['延迟按 −ωτ 精确叠加相位，幅值不变'] : [],
    ambiguities: Array.isArray(ir.ambiguities) ? ir.ambiguities : [],
    warnings,
    transferFunction: { num: tf.num, den: tf.den, display: tfToString(tf), improper: tf.num.length >= tf.den.length },
    margins,
    diagram: {
      points: pointsOut,
      omegaC,
      omegaG,
      margins,
      range: { omegaMin, omegaMax, points },
      delay: tf.delay,
      showAsymptote: Boolean((ir.display && ir.display.showAsymptote) || params.showAsymptote),
    },
    order: Math.max(0, tf.den.length - 1),
  });
}

/* ------------------------------ Nyquist ------------------------------ */

function solveNyquist(ir) {
  const tfResult = normalizeTf(ir.tf);
  if (!tfResult.ok) return errorResult(tfResult.code, 'nyquist', tfResult.error);
  const tf = tfResult.tf;
  if (tfIsZero(tf)) return errorResult(CONTROL_ERRORS.noOutputPath, 'nyquist', '分子为零');
  const params = { ...DEFAULT_PARAMS.nyquist, ...(ir.params || {}), ...(ir.range || {}) };
  const warnings = applyDelayPreciseWarnings(tf);
  let omegaMin = Number(params.omegaMin);
  const omegaMax = Number(params.omegaMax);
  const points = Math.round(Number(params.points));
  if (!Number.isFinite(omegaMin) || omegaMin < 0 || !Number.isFinite(omegaMax) || omegaMax <= omegaMin) {
    return errorResult(CONTROL_ERRORS.paramRange, 'nyquist', '频率范围需满足 0 ≤ ωmin < ωmax');
  }
  if (!Number.isFinite(points) || points < LIMITS.minBodePoints || points > LIMITS.maxBodePoints) {
    return errorResult(CONTROL_ERRORS.sampleLimit, 'nyquist', `采样点数需在 ${LIMITS.minBodePoints}–${LIMITS.maxBodePoints} 之间`);
  }
  const denRoots = polyRoots(tf.den, { strict: false });
  if (!denRoots.ok) {
    const code = denRoots.code || CONTROL_ERRORS.rootFail;
    return errorResult(code, 'nyquist', '开环极点求根失败，无法统计 P');
  }
  const axisPoles = [];
  let P = 0;
  for (const root of denRoots.roots) {
    if (Math.abs(root.re) < TOL.realZero) {
      axisPoles.push({ omega: roundSig(root.im, 4), multiplicity: root.mult || 1 });
    } else if (root.re > 0) {
      P += 1;
    }
  }
  if (axisPoles.length) warnings.push('含虚轴极点，曲线按绕行处理；虚轴极点不计入 P');
  if (omegaMin === 0 && axisPoles.length) {
    omegaMin = Math.max(1e-6, omegaMax * 1e-6);
    warnings.push(`ω=0 处存在极点，起算频率改为 ${omegaMin}`);
  }
  if (omegaMin === 0) omegaMin = Math.max(1e-6, omegaMax * 1e-6);
  const omegas = [];
  for (let i = 0; i < points; i += 1) {
    omegas.push(omegaMin * (omegaMax / omegaMin) ** (i / (points - 1)));
  }
  const samples = omegas.map((omega) => evalTfAtJw(tf, omega));
  const positive = samples.map((item) => ({
    omega: roundSig(item.omega, 6),
    re: item.singular ? null : roundSig(item.re, 6),
    im: item.singular ? null : roundSig(item.im, 6),
    mag: item.mag === null ? null : roundSig(item.mag, 6),
    phaseDeg: item.phaseDeg === null ? null : roundSig(item.phaseDeg, 3),
    singular: item.singular,
  }));
  const mirrored = positive
    .slice()
    .reverse()
    .map((item) => ({
      ...item,
      omega: item.omega === null ? null : -item.omega,
      im: item.im === null ? null : -item.im,
      phaseDeg: item.phaseDeg === null ? null : -item.phaseDeg,
      mirrored: true,
    }));
  const closed = positive
    .concat(mirrored)
    .filter((item) => item.re !== null && item.im !== null)
    .map((item) => ({ re: item.re, im: item.im }));
  const winding = countWinding(closed);
  let pValue = P;
  let pSource = 'auto';
  const overrideRaw = ir.pOverride;
  if (overrideRaw !== null && overrideRaw !== undefined && overrideRaw !== '') {
    const override = Number(overrideRaw);
    if (!Number.isInteger(override) || override < 0) {
      return errorResult(CONTROL_ERRORS.paramRange, 'nyquist', 'P 必须是非负整数');
    }
    pValue = override;
    pSource = 'manual';
  }
  const criticalPass = positive.some(
    (item) => item.re !== null && item.im !== null && Math.hypot(item.re + 1, item.im) < 1e-3,
  );
  const Z = pValue + winding.N;
  const stability = criticalPass
    ? 'marginal'
    : Z === 0
      ? 'stable'
      : Z > 0
        ? 'unstable'
        : 'undetermined';
  const unitCircleCrossings = [];
  for (let i = 0; i < positive.length - 1; i += 1) {
    const a = positive[i].mag;
    const b = positive[i + 1].mag;
    if (a === null || b === null) continue;
    if ((a - 1) * (b - 1) <= 0) {
      unitCircleCrossings.push({
        omega: roundSig(positive[i].omega, 6),
        re: roundSig(positive[i].re, 6),
        im: roundSig(positive[i].im, 6),
      });
    }
  }
  const negativeAxisCrossings = [];
  const realAxisCrossings = [];
  const imagAxisCrossings = [];
  for (let i = 0; i < positive.length - 1; i += 1) {
    const a = positive[i];
    const b = positive[i + 1];
    if (a.im === null || b.im === null || a.re === null || b.re === null) continue;
    // 实轴交点：Im 变号（曲线穿过实轴，交点虚部为 0）
    if (a.im !== 0 && a.im * b.im < 0) {
      const t = a.im / (a.im - b.im);
      const re = a.re + t * (b.re - a.re);
      const point = { omega: roundSig(a.omega, 6), re: roundSig(re, 6), im: 0 };
      realAxisCrossings.push(point);
      if (re < 0) negativeAxisCrossings.push({ omega: point.omega, re: point.re });
    }
    // 虚轴交点：Re 变号（曲线穿过虚轴，交点实部为 0）
    if (a.re !== 0 && a.re * b.re < 0) {
      const t = a.re / (a.re - b.re);
      const im = a.im + t * (b.im - a.im);
      imagAxisCrossings.push({ omega: roundSig(a.omega, 6), re: 0, im: roundSig(im, 6) });
    }
  }
  const summary = [
    `开环右半平面极点 P = ${pValue}（${pSource === 'manual' ? '人工指定' : '自动统计'}）`,
    `绕数 N = ${winding.N}${winding.uncertain ? '（不确定）' : ''}`,
    `Z = P + N = ${Z}，结论：${stability === 'stable' ? '闭环稳定' : stability === 'unstable' ? '闭环不稳定' : stability === 'marginal' ? '临界稳定（曲线穿过临界点）' : '无法判定'}`,
  ];
  if (winding.uncertain) warnings.push('绕数接近半整数，结果不确定，请增加采样点或手工核对');
  const steps = [
    { title: '读取传递函数', value: tfToString(tf), detail: `阶数 ${Math.max(0, tf.den.length - 1)}` },
    { title: '开环极点统计', value: `P = ${pValue}`, detail: pSource === 'manual' ? '用户手工指定' : '仅统计实部大于 0 的极点' },
    { title: '绘制奈奎斯特曲线', value: `${points} 点`, detail: '正频率段 + 镜像段' },
    { title: '计算绕数', value: `N = ${winding.N}`, detail: '相对临界点 (-1, j0) 的角度累积' },
    { title: '稳定性判据', value: `Z = ${Z}`, formula: 'Z = P + N' },
  ];
  return finalizeResult({
    ok: true,
    mode: 'nyquist',
    approx: denRoots.approx,
    delayApprox: null,
    summary,
    steps,
    assumptions: pSource === 'manual' ? ['P 由用户手工指定'] : [],
    ambiguities: Array.isArray(ir.ambiguities) ? ir.ambiguities : [],
    warnings,
    transferFunction: { num: tf.num, den: tf.den, display: tfToString(tf), improper: tf.num.length >= tf.den.length },
    winding: { N: winding.N, uncertain: winding.uncertain, totalAngle: roundSig(winding.totalAngle, 6) },
    P: { value: pValue, source: pSource },
    Z,
    stability,
    diagram: {
      positive,
      mirrored,
      showMirror: (ir.display && ir.display.showMirror !== undefined) ? Boolean(ir.display.showMirror) : true,
      showCritical: true,
      showUnitCircle: true,
      criticalPoint: { re: -1, im: 0 },
      unitCircleCrossings,
      negativeAxisCrossings,
      realAxisCrossings,
      imagAxisCrossings,
      axisPoles,
      winding: { N: winding.N, uncertain: winding.uncertain },
      criticalPass,
      stability,
    },
    order: Math.max(0, tf.den.length - 1),
  });
}

/* ------------------------------ Root Locus ------------------------------ */

function sampleGains(kMin, kMax, samples, logScale) {
  const out = [];
  if (samples <= 1) return [kMin];
  for (let i = 0; i < samples; i += 1) {
    const t = i / (samples - 1);
    if (logScale && kMin === 0) {
      const beta = 50;
      out.push((kMax * (Math.exp(t * Math.log(1 + beta)) - 1)) / beta);
    } else if (logScale && kMin > 0) {
      out.push(kMin * (kMax / kMin) ** t);
    } else {
      out.push(kMin + (kMax - kMin) * t);
    }
  }
  out[0] = kMin;
  out[out.length - 1] = kMax;
  return out;
}

function charPolyForK(tf, k) {
  const length = Math.max(tf.num.length, tf.den.length);
  const num = alignPoly(tf.num, length);
  const den = alignPoly(tf.den, length);
  const scale = k * tf.gain * (tf.feedback === 'positive' ? -1 : 1);
  return polyAdd(den, num.map((coef) => coef * scale));
}

function matchRoots(previous, current) {
  const n = Math.min(previous.length, current.length);
  const usedRows = new Set();
  const usedCols = new Set();
  const pairs = [];
  const candidates = [];
  for (let i = 0; i < previous.length; i += 1) {
    for (let j = 0; j < current.length; j += 1) {
      candidates.push({
        i,
        j,
        distance: Math.hypot(previous[i].re - current[j].re, previous[i].im - current[j].im),
      });
    }
  }
  candidates.sort((a, b) => a.distance - b.distance);
  for (const candidate of candidates) {
    if (usedRows.has(candidate.i) || usedCols.has(candidate.j)) continue;
    usedRows.add(candidate.i);
    usedCols.add(candidate.j);
    pairs.push(candidate);
    if (pairs.length === n) break;
  }
  const mapping = new Array(previous.length).fill(-1);
  pairs.forEach((pair) => {
    mapping[pair.i] = pair.j;
  });
  return mapping;
}

function solveRootLocus(ir) {
  const tfResult = normalizeTf(ir.tf);
  if (!tfResult.ok) return errorResult(tfResult.code, 'rootLocus', tfResult.error);
  let tf = tfResult.tf;
  if (tfIsZero(tf)) return errorResult(CONTROL_ERRORS.noOutputPath, 'rootLocus', '分子为零');
  const params = { ...DEFAULT_PARAMS.rootLocus, ...(ir.params || {}), ...(ir.range || {}) };
  const kMin = Number(params.kMin);
  const kMax = Number(params.kMax);
  const samples = Math.round(Number(params.samples));
  if (!Number.isFinite(kMin) || kMin < 0) {
    return errorResult(CONTROL_ERRORS.featureOutOfScope, 'rootLocus', '本期只支持 K ≥ 0');
  }
  if (!Number.isFinite(kMax) || kMax <= kMin) {
    return errorResult(CONTROL_ERRORS.paramRange, 'rootLocus', 'K 上限必须大于下限');
  }
  if (!Number.isFinite(samples) || samples < LIMITS.minRootLocusSamples || samples > LIMITS.maxRootLocusSamples) {
    return errorResult(CONTROL_ERRORS.sampleLimit, 'rootLocus', `采样数需在 ${LIMITS.minRootLocusSamples}–${LIMITS.maxRootLocusSamples} 之间`);
  }
  const warnings = [];
  let delayApprox = null;
  if (tf.delay > 0) {
    const pade = padeFirst(tf.delay);
    const product = tfMul({ num: tf.num, den: tf.den }, { num: pade.num, den: pade.den });
    tf = { ...tf, num: product.num, den: product.den, delay: 0 };
    delayApprox = 'pade1';
    warnings.push('延迟按一阶 Padé 近似，图中近似曲线为虚线');
  }
  const order = Math.max(tf.num.length, tf.den.length) - 1;
  if (order > LIMITS.maxOrder) return errorResult(CONTROL_ERRORS.orderLimit, 'rootLocus', `阶数 ${order} 超过上限`);
  if (samples > 500 && order > 12) warnings.push('高阶 + 高采样，计算可能较慢');
  const gains = sampleGains(kMin, kMax, samples, params.logScale !== false);
  const openLoopPolesResult = polyRoots(tf.den, { strict: false });
  const openLoopZerosResult = polyRoots(tf.num, { strict: false });
  const openLoopPoles = openLoopPolesResult.ok ? openLoopPolesResult.roots : [];
  const openLoopZeros = openLoopZerosResult.ok ? openLoopZerosResult.roots : [];
  let branchCount = Math.max(1, tf.den.length - 1, tf.num.length - 1);
  // 每条分支各自记住“上一个根”，逐步跟随最近的当前根。
  // 不能把“排序后的下标”当作分支号：复根在上下半平面的排序会抖动，那样会让同一条分支在 +j / −j 之间来回跳，
  // 画出来就变成一坨填充的“叶子”而不是两条光滑对称的分支。
  let branchLast = sortRoots(openLoopPoles.slice());
  if (!branchLast.length) {
    const first = polyRoots(charPolyForK(tf, kMin), { strict: false });
    branchLast = first.ok ? sortRoots(first.roots.slice()) : [];
  }
  branchCount = branchLast.length || branchCount;
  const branches = [];
  for (let i = 0; i < branchCount; i += 1) {
    branches.push({ index: i, startPole: branchLast[i] || null, points: [], breaks: [] });
  }
  let failed = 0;
  const axisCrossings = [];
  const breakaways = [];
  gains.forEach((k, step) => {
    const poly = charPolyForK(tf, k);
    const result = polyRoots(poly, { strict: true });
    if (!result.ok) {
      failed += 1;
      branches.forEach((branch) => {
        if (!branch.points.length) branch.points.push({ K: roundSig(k, 6), re: null, im: null, failed: true });
      });
      return;
    }
    const roots = result.roots;
    if (!branchLast.length) {
      branchLast = sortRoots(roots.slice());
      if (step === 0) {
        branchLast.forEach((root, index) => {
          if (branches[index]) branches[index].points.push({ K: 0, re: roundSig(root.re, 6), im: roundSig(root.im, 6) });
        });
      }
      return;
    }
    // mapping[branchIndex] = 该分支本步匹配到的当前根下标（分支顺序 = branchLast 顺序，稳定）
    const mapping = matchRoots(branchLast, roots);
    mapping.forEach((rootIndex, branchIndex) => {
      if (rootIndex < 0 || !branches[branchIndex]) return;
      const root = roots[rootIndex];
      const previous = branches[branchIndex].points[branches[branchIndex].points.length - 1];
      if (previous && previous.re !== null && previous.im !== null && previous.K > 0 && k > 0) {
        if ((previous.re < 0 && root.re > 0) || (previous.re > 0 && root.re < 0)) {
          const denom = previous.re - root.re;
          const t = Math.abs(denom) < TOL.identity ? 0 : previous.re / denom;
          const kc = previous.K + t * (k - previous.K);
          axisCrossings.push({
            K: roundSig(kc, 6),
            re: 0,
            im: roundSig(root.im, 6),
          });
        }
        if (Math.abs(previous.im) > TOL.dupGap && Math.abs(root.im) < TOL.dupGap) {
          breakaways.push({ K: roundSig(k, 6), re: roundSig(root.re, 6), im: 0, type: 'split' });
        }
      }
      branches[branchIndex].points.push({
        K: roundSig(k, 6),
        re: roundSig(root.re, 6),
        im: roundSig(root.im, 6),
      });
      branchLast[branchIndex] = { re: root.re, im: root.im };
    });
  });
  const failRatio = samples ? failed / samples : 0;
  if (failRatio > TOL.rootFailRatio) {
    return errorResult(
      CONTROL_ERRORS.rootFail,
      'rootLocus',
      `失败采样率 ${(failRatio * 100).toFixed(1)}%，建议降阶或改用频域分析`,
    );
  }
  if (failed) warnings.push(`${failed}/${samples} 个采样点求根失败，已断开`);
  const uniqueCrossings = [];
  axisCrossings.forEach((item) => {
    if (!uniqueCrossings.some((existing) => Math.abs(existing.K - item.K) / Math.max(1, item.K) < 0.02)) {
      uniqueCrossings.push(item);
    }
  });
  uniqueCrossings.sort((a, b) => a.K - b.K);
  const criticalGain = uniqueCrossings.length ? uniqueCrossings[0].K : null;
  const summary = [
    `开环极点 ${openLoopPoles.length} 个，开环零点 ${openLoopZeros.length} 个`,
    criticalGain === null
      ? `在 K ∈ [${kMin}, ${kMax}] 内未穿越虚轴${openLoopPoles.some((root) => root.re > 0) ? '（开环已不稳定）' : '（闭环稳定）'}`
      : `临界增益 Kc ≈ ${criticalGain}，K > Kc 时闭环不稳定`,
    delayApprox ? '延迟按一阶 Padé 近似' : '不含延迟',
  ];
  const steps = [
    { title: '开环极点与零点', value: `${openLoopPoles.length} / ${openLoopZeros.length}`, detail: 'K=0 时的根为开环极点' },
    { title: '扫描增益 K', value: `${samples} 点`, detail: `从 ${kMin} 到 ${kMax}` },
    { title: '逐点求特征方程根', value: `失败 ${failed} 点`, formula: 'D(s) + K·G(s)N(s) = 0' },
    { title: '虚轴穿越', value: criticalGain === null ? '无' : `Kc ≈ ${criticalGain}`, detail: 'Re 变号处线性插值' },
  ];
  return finalizeResult({
    ok: true,
    mode: 'rootLocus',
    approx: false,
    delayApprox,
    summary,
    steps,
    assumptions: delayApprox ? ['延迟按一阶 Padé 近似，近似曲线以虚线绘制'] : [],
    ambiguities: Array.isArray(ir.ambiguities) ? ir.ambiguities : [],
    warnings,
    transferFunction: { num: tf.num, den: tf.den, display: tfToString(tf), improper: tf.num.length >= tf.den.length },
    branches,
    breakaways,
    axisCrossings: uniqueCrossings,
    criticalGain,
    openLoopPoles,
    openLoopZeros,
    diagram: {
      branches,
      breakaways,
      axisCrossings: uniqueCrossings,
      criticalGain,
      openLoopPoles,
      openLoopZeros,
      delayApprox,
      kMin,
      kMax,
      samples,
      selectedK: ir.selectedK === null || ir.selectedK === undefined ? null : Number(ir.selectedK),
    },
    order,
  });
}

/* ------------------------------ Step ------------------------------ */

function stepMetrics(t, y, amplitude) {
  const n = y.length;
  if (!n) {
    return { y_ss: null, overshootPct: null, tp: null, ts2: null, ts5: null, e_ss: null, undershootPct: null, note: '无有效采样' };
  }
  const tailCount = Math.max(5, Math.floor(n / 20));
  const tail = y.slice(Math.max(0, n - tailCount)).filter((value) => Number.isFinite(value));
  const yss = tail.length ? tail.reduce((sum, value) => sum + value, 0) / tail.length : null;
  if (yss === null || Math.abs(yss) > 1e6) {
    return { y_ss: null, overshootPct: null, tp: null, ts2: null, ts5: null, e_ss: null, undershootPct: null, note: '系统不稳定或发散，无稳态值' };
  }
  let maxIndex = 0;
  let minIndex = 0;
  for (let i = 0; i < n; i += 1) {
    if (y[i] > y[maxIndex]) maxIndex = i;
    if (y[i] < y[minIndex]) minIndex = i;
  }
  const overshootRaw = Math.abs(yss) < TOL.identity ? null : ((y[maxIndex] - yss) / yss) * 100;
  const overshoot = overshootRaw === null || Math.abs(overshootRaw) < 0.05 ? (overshootRaw === null ? null : 0) : overshootRaw;
  const undershootRaw =
    Math.abs(yss) < TOL.identity || minIndex === 0
      ? null
      : ((y[minIndex] - yss) / yss) * 100;
  const undershoot = undershootRaw === null || Math.abs(undershootRaw) < 0.05 ? (undershootRaw === null ? null : 0) : undershootRaw;
  const peakTime = maxIndex > 0 ? t[maxIndex] : null;
  function settle(band) {
    if (Math.abs(yss) < TOL.identity) {
      for (let i = n - 1; i >= 0; i -= 1) {
        if (Math.abs(y[i]) > band * TOL.identity) return i + 1 < n ? t[i + 1] : t[i];
      }
      return t[0];
    }
    for (let i = n - 1; i >= 0; i -= 1) {
      if (Math.abs(y[i] - yss) > band * Math.abs(yss)) return i + 1 < n ? t[i + 1] : t[i];
    }
    return null;
  }
  return {
    y_ss: roundSig(yss, 6),
    overshootPct: overshoot === null ? null : roundSig(overshoot, 3),
    undershootPct: undershoot === null ? null : roundSig(undershoot, 3),
    tp: peakTime === null ? null : roundSig(peakTime, 4),
    ts2: settle(0.02),
    ts5: settle(0.05),
    e_ss: roundSig(amplitude - yss, 6),
    note: '',
  };
}

function solveStep(ir) {
  const tfResult = normalizeTf(ir.tf);
  if (!tfResult.ok) return errorResult(tfResult.code, 'step', tfResult.error);
  let tf = tfResult.tf;
  if (tfIsZero(tf)) return errorResult(CONTROL_ERRORS.noOutputPath, 'step', '分子为零');
  const params = { ...DEFAULT_PARAMS.step, ...(ir.params || {}), ...(ir.range || {}) };
  const T = Number(params.T);
  let dt = Number(params.dt);
  const amplitude = Number(params.amplitude);
  if (!Number.isFinite(T) || T <= 0) return errorResult(CONTROL_ERRORS.paramRange, 'step', '仿真时长必须大于 0');
  if (!Number.isFinite(dt) || dt <= 0) dt = T / 2000;
  if (!Number.isFinite(amplitude) || amplitude < 0) return errorResult(CONTROL_ERRORS.paramRange, 'step', '阶跃幅值不能为负');
  if (Math.round(T / dt) > LIMITS.maxStepSamples) {
    dt = T / LIMITS.maxStepSamples;
  }
  const warnings = [];
  let delayApprox = null;
  if (tf.delay > 0) {
    const pade = padeFirst(tf.delay);
    const product = tfMul({ num: tf.num, den: tf.den }, { num: pade.num, den: pade.den });
    tf = { ...tf, num: product.num, den: product.den };
    delayApprox = 'pade1';
    warnings.push('延迟按一阶 Padé 近似，曲线以虚线绘制');
    if (tf.delay > T * TOL.padeValidRatio) warnings.push('延迟较大，Padé 近似可能失效');
    tf.delay = 0;
  }
  if (!tf.closedLoop) {
    const open = { num: tf.num, den: tf.den };
    const denominator =
      tf.feedback === 'positive'
        ? polyAdd(open.den, open.num.map((coef) => -coef))
        : polyAdd(open.den, open.num);
    tf = { ...tf, num: open.num, den: denominator || denClosed };
  }
  const stateSpace = toStateSpace(tf.num, tf.den);
  if (!stateSpace.ok) return errorResult(stateSpace.code || CONTROL_ERRORS.singular, 'step', stateSpace.error);
  warnings.push(...(stateSpace.warnings || []));
  const polesResult = polyRoots(tf.den, { strict: false });
  const unstable = polesResult.ok
    && polesResult.roots.some((root) => root.re >= -TOL.realZero);
  if (unstable) warnings.push('系统不稳定或临界稳定（含右半平面/虚轴极点），无稳态值');
  if (tf.num.length >= tf.den.length) {
    warnings.push('分子阶数不低于分母，含直接传递项（可能含理想微分），阶跃响应在 t=0 处有跳变');
  }
  const simulation = simulateStep(stateSpace, { T, dt, u: amplitude });
  if (!simulation.ok) return errorResult(simulation.code, 'step', simulation.error);
  warnings.push(...(simulation.warnings || []));
  const metrics = stepMetrics(simulation.t, simulation.y, amplitude);
  if (simulation.diverged || unstable) {
    metrics.y_ss = null;
    metrics.overshootPct = null;
    metrics.undershootPct = null;
    metrics.tp = null;
    metrics.ts2 = null;
    metrics.ts5 = null;
    metrics.e_ss = null;
    metrics.note = '系统不稳定或临界稳定，无稳态值';
  }
  const summary = [
    metrics.y_ss === null ? '稳态值：不存在（系统不稳定）' : `稳态值 y(∞) ≈ ${metrics.y_ss}`,
    metrics.overshootPct === null ? '超调量：不适用' : `超调量 σ% ≈ ${metrics.overshootPct}%`,
    metrics.tp === null ? '峰值时间：无峰值' : `峰值时间 tp ≈ ${metrics.tp} s`,
    `调节时间 ts(2%) ≈ ${metrics.ts2 === null ? '仿真时间不足' : `${metrics.ts2} s`}`,
    metrics.e_ss === null ? '稳态误差：不适用' : `稳态误差 e_ss ≈ ${metrics.e_ss}`,
  ];
  const steps = [
    { title: '传递函数转状态空间', value: `${stateSpace.order} 阶`, formula: 'ẋ = Ax + Bu, y = Cx + Du' },
    { title: 'RK4 数值积分', value: `${simulation.steps} 步`, detail: `T = ${T} s，dt = ${roundSig(simulation.dt, 6)} s` },
    { title: '时域指标', value: `σ% = ${metrics.overshootPct === null ? '—' : metrics.overshootPct}%，tp = ${metrics.tp === null ? '—' : metrics.tp} s`, detail: '稳态值取末段均值' },
  ];
  const bands = [
    { band: 0.02, label: '±2%' },
    { band: 0.05, label: '±5%' },
  ];
  return finalizeResult({
    ok: true,
    mode: 'step',
    approx: false,
    delayApprox,
    summary,
    steps,
    assumptions: delayApprox ? ['延迟按一阶 Padé 近似，近似曲线以虚线绘制'] : [],
    ambiguities: Array.isArray(ir.ambiguities) ? ir.ambiguities : [],
    warnings,
    transferFunction: { num: tf.num, den: tf.den, display: tfToString(tf), improper: tf.num.length >= tf.den.length },
    metrics,
    timeSeries: { t: simulation.t.map((value) => roundSig(value, 6)), y: simulation.y.map((value) => roundSig(value, 6)) },
    diagram: {
      t: simulation.t.map((value) => roundSig(value, 6)),
      y: simulation.y.map((value) => roundSig(value, 6)),
      metrics,
      bands,
      amplitude,
      delayApprox,
      delay: tfResult.tf.delay,
    },
    order: stateSpace.order,
  });
}

/* ------------------------------ Pole-Zero ------------------------------ */

function findCancellations(zeros, poles) {
  const out = [];
  zeros.forEach((zero) => {
    poles.forEach((pole) => {
      const scale = Math.max(1, cAbs(zero), cAbs(pole));
      const gap = Math.hypot(zero.re - pole.re, zero.im - pole.im) / scale;
      if (gap < TOL.cancelRel) {
        out.push({
          zero: { re: roundSig(zero.re, 6), im: roundSig(zero.im, 6) },
          pole: { re: roundSig(pole.re, 6), im: roundSig(pole.im, 6) },
          approximate: gap > TOL.identity,
        });
      }
    });
  });
  return out;
}

function solvePoleZero(ir) {
  const tfResult = normalizeTf(ir.tf);
  if (!tfResult.ok) return errorResult(tfResult.code, 'poleZero', tfResult.error);
  const tf = tfResult.tf;
  if (tfIsZero(tf)) return errorResult(CONTROL_ERRORS.noOutputPath, 'poleZero', '分子为零');
  const warnings = [];
  if (tf.delay > 0) warnings.push('含延迟，图中仅显示有理部分的零极点');
  const zerosResult = polyRoots(tf.num, { strict: false });
  if (!zerosResult.ok) return errorResult(zerosResult.code || CONTROL_ERRORS.rootFail, 'poleZero', '零点求根失败');
  const polesResult = polyRoots(tf.den, { strict: false });
  if (!polesResult.ok) return errorResult(polesResult.code || CONTROL_ERRORS.rootFail, 'poleZero', '极点求根失败');
  const zeros = zerosResult.roots;
  const poles = polesResult.roots;
  const cancellations = findCancellations(zeros, poles);
  const approx = Boolean(zerosResult.approx || polesResult.approx);
  if (approx) warnings.push('部分根残差超限，结果为数值近似');
  if (cancellations.length) warnings.push(`检测到 ${cancellations.length} 处零极点对消`);
  const stable = poles.every((pole) => pole.re < TOL.realZero);
  const summary = [
    `零点 ${zeros.length} 个，极点 ${poles.length} 个`,
    stable ? '全部极点位于左半平面，系统稳定' : '存在右半平面极点，系统不稳定',
    cancellations.length ? `零极点对消 ${cancellations.length} 处（默认不约分）` : '无零极点对消',
  ];
  const steps = [
    { title: '读取传递函数', value: tfToString(tf), detail: `阶数 ${Math.max(0, tf.den.length - 1)}` },
    { title: '零点求根', value: `${zeros.length} 个`, detail: zeros.map((zero) => `${roundSig(zero.re, 4)}${zero.im >= 0 ? '+' : ''}${roundSig(zero.im, 4)}j`).join('，') || '无' },
    { title: '极点求根', value: `${poles.length} 个`, detail: poles.map((pole) => `${roundSig(pole.re, 4)}${pole.im >= 0 ? '+' : ''}${roundSig(pole.im, 4)}j`).join('，') || '无' },
    { title: '稳定性', value: stable ? '稳定' : '不稳定', detail: '按极点实部判定' },
  ];
  return finalizeResult({
    ok: true,
    mode: 'poleZero',
    approx,
    delayApprox: null,
    summary,
    steps,
    assumptions: tf.delay ? ['延迟无法用有限零极点表示，图中只显示有理部分'] : [],
    ambiguities: Array.isArray(ir.ambiguities) ? ir.ambiguities : [],
    warnings,
    transferFunction: { num: tf.num, den: tf.den, display: tfToString(tf), improper: tf.num.length >= tf.den.length },
    zeros,
    poles,
    cancellations,
    stable,
    diagram: {
      zeros,
      poles,
      cancellations,
      range: (ir.display && ir.display.range) || null,
      dampingLines: Boolean(ir.display && ir.display.dampingLines),
      showCancel: true,
      stable,
    },
    order: Math.max(0, tf.den.length - 1),
  });
}

/* ------------------------------ 分派 ------------------------------ */

const SOLVERS = {
  block: solveBlock,
  signalFlow: solveBlock,
  bode: solveBode,
  nyquist: solveNyquist,
  rootLocus: solveRootLocus,
  step: solveStep,
  poleZero: solvePoleZero,
};

function solveControl(ir, options = {}) {
  const mode = ir && ir.mode;
  if (!ir || ir.kind !== 'control' || !MODES.includes(mode)) {
    return errorResult(CONTROL_ERRORS.irInvalid, mode || '', `mode 必须是 ${MODES.join(' / ')} 之一`);
  }
  const solver = SOLVERS[mode];
  if (!solver) return errorResult(CONTROL_ERRORS.irInvalid, mode, '暂不支持该图形类型');
  const prepared = ir.__warnings && ir.__warnings.length ? { ...ir } : ir;
  try {
    const result = solver(prepared, options);
    if (result && result.ok) return finalizeResult(result);
    if (!result || typeof result !== 'object') {
      return errorResult(CONTROL_ERRORS.singular, mode, '求解器没有返回结果');
    }
    return finalizeResult(result);
  } catch (err) {
    const code = err && err.code ? err.code : CONTROL_ERRORS.singular;
    const detail = err && err.message ? err.message : '求解失败';
    return errorResult(code, mode, detail);
  }
}

module.exports = {
  FORBIDDEN_IR_FIELDS,
  normalizeControlIr,
  emptyResult,
  finalizeResult,
  solveControl,
  solveBlock,
  solveBode,
  solveNyquist,
  solveRootLocus,
  solveStep,
  solvePoleZero,
  stepMetrics,
  charPolyForK,
  sampleGains,
};