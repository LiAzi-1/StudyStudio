'use strict';
/**
 * 考研数学图示（math 引擎）的求解入口。
 *
 * 分层：形状层 normalizeMathIr → mode 分派 → 纯数值计算 → diagram 装配。
 * 所有容差与上限来自 mathConstants.js，不使用随机数，保证确定性。
 */

const {
  MODES,
  M1_MODES,
  RESULT_FIELDS,
  LIMITS,
  TOL,
  DIGITS,
  MATH_SCHEMA_VERSION,
  MATH_ERRORS,
  DEFAULT_PARAMS,
  isMode,
  errorResult,
  sanitizeError,
} = require('./mathConstants.js');
const {
  compileExpr,
  evalAt,
  evalAtXY,
  inferDomain,
  derivativeExpr,
  numericDerivative,
} = require('./mathExpr.js');
const { buildDiagram } = require('./mathDiagram.js');


const VAR_PATTERN = /^[a-zA-Z_]\w*$/;
const RESERVED_VARS = new Set(['e', 'pi', 'i']);

function fail(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

function stripResultFields(ir) {
  const output = {};
  for (const key of Object.keys(ir)) {
    if (!RESULT_FIELDS.includes(key)) output[key] = ir[key];
  }
  return output;
}

function normalizeDomain(domain) {
  if (domain === undefined || domain === null) return null;
  if (typeof domain !== 'object' || Array.isArray(domain)) {
    throw fail(MATH_ERRORS.paramRange, '定义域必须是 {x:[a,b]}');
  }
  const range = domain.x;
  if (!Array.isArray(range) || range.length !== 2) {
    throw fail(MATH_ERRORS.paramRange, '定义域 x 必须是长度为 2 的区间');
  }
  const a = Number(range[0]);
  const b = Number(range[1]);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a >= b) {
    throw fail(MATH_ERRORS.paramRange, '定义域要求 a < b 且为有限实数');
  }
  return { x: [a, b] };
}

function normalizeTargets(targets) {
  if (!Array.isArray(targets)) return [];
  const output = [];
  for (const item of targets) {
    if (output.length >= LIMITS.maxTargets) break;
    if (!item || typeof item !== 'object') continue;
    const x = Number(item.x);
    if (!Number.isFinite(x)) continue;
    const entry = { x };
    if (item.label !== undefined && item.label !== null) {
      entry.label = String(item.label).slice(0, LIMITS.maxAboutChars);
    }
    output.push(entry);
  }
  return output;
}

function normalizeAmbiguities(list) {
  if (!Array.isArray(list)) return [];
  const output = [];
  for (const item of list) {
    if (output.length >= LIMITS.maxAmbiguities) break;
    if (!item || typeof item !== 'object') continue;
    const question = String(item.question === undefined || item.question === null ? '' : item.question)
      .trim()
      .slice(0, LIMITS.maxQuestionChars);
    if (!question) continue;
    const options = Array.isArray(item.options)
      ? item.options
        .slice(0, LIMITS.maxAmbiguityOptions)
        .map((option) => String(option === undefined || option === null ? '' : option)
          .trim()
          .slice(0, LIMITS.maxOptionChars))
        .filter(Boolean)
      : [];
    const entry = { question };
    if (options.length) entry.options = options;
    if (item.about !== undefined && item.about !== null) {
      entry.about = String(item.about).slice(0, LIMITS.maxAboutChars);
    }
    output.push(entry);
  }
  return output;
}

/** 形状层规范化：补默认值、剥离结果字段、校验 kind/mode，纯函数。 */
function normalizeMathIr(ir) {
  if (!ir || typeof ir !== 'object' || Array.isArray(ir)) {
    throw fail(MATH_ERRORS.irInvalid, 'IR 必须是对象');
  }
  if (String(ir.kind || '').trim() !== 'math') {
    throw fail(MATH_ERRORS.irInvalid, 'IR.kind 必须是 math');
  }
  const mode = String(ir.mode || '').trim();
  if (!isMode(mode)) {
    throw fail(MATH_ERRORS.modeInvalid, `mode 必须是 ${MODES.join(' / ')} 之一`);
  }

  const source = stripResultFields(ir);
  const varName = String(source.var === undefined || source.var === null ? 'x' : source.var).trim();
  if (!VAR_PATTERN.test(varName) || RESERVED_VARS.has(varName)) {
    throw fail(MATH_ERRORS.paramRange, '自变量名必须是合法标识符且不能是 e/pi/i');
  }

  const expr = String(source.expr === undefined || source.expr === null ? '' : source.expr).trim();
  if (expr.length > LIMITS.maxExprChars) {
    throw fail(MATH_ERRORS.paramRange, `表达式长度不能超过 ${LIMITS.maxExprChars} 字符`);
  }

  const params = {
    ...(DEFAULT_PARAMS[mode] || {}),
    ...((source.params && typeof source.params === 'object' && !Array.isArray(source.params))
      ? source.params
      : {}),
  };

  const figure = (source.figure && typeof source.figure === 'object' && !Array.isArray(source.figure))
    ? { ...source.figure }
    : {};
  if (!figure.projection) figure.projection = '2d';

  return {
    kind: 'math',
    mode,
    var: varName,
    expr,
    domain: normalizeDomain(source.domain),
    params,
    targets: normalizeTargets(source.targets),
    figure,
    ambiguities: normalizeAmbiguities(source.ambiguities),
  };
}

function roundSig(value, sig = 6) {
  if (!Number.isFinite(value)) return null;
  if (value === 0) return 0;
  return Number(value.toPrecision(sig));
}

function fmt(value, digits = DIGITS.default) {
  if (!Number.isFinite(value)) return '—';
  if (value === 0) return '0';
  return String(Number(value.toPrecision(digits)));
}

function dedupeSorted(values, gap = TOL.dupGap) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const output = [];
  for (const value of sorted) {
    const last = output[output.length - 1];
    if (last === undefined || Math.abs(value - last) > gap * Math.max(1, Math.abs(value))) {
      output.push(value);
    }
  }
  return output;
}

function bisectRoot(fn, a, b) {
  let left = a;
  let right = b;
  let fa = fn(left);
  let fb = fn(right);
  if (fa === null || fb === null || !Number.isFinite(fa) || !Number.isFinite(fb)) return null;
  if (fa === 0) return left;
  if (fb === 0) return right;
  if (fa * fb > 0) return null;
  for (let i = 0; i < LIMITS.maxRootIter; i += 1) {
    const mid = (left + right) / 2;
    const fm = fn(mid);
    if (fm === null || !Number.isFinite(fm)) return mid;
    if (Math.abs(fm) < TOL.root || (right - left) / 2 < TOL.root) return mid;
    if (fa * fm <= 0) {
      right = mid;
      fb = fm;
    } else {
      left = mid;
      fa = fm;
    }
  }
  return (left + right) / 2;
}

function findRoots(fn, xs) {
  const roots = [];
  for (let i = 0; i + 1 < xs.length; i += 1) {
    const a = xs[i];
    const b = xs[i + 1];
    const fa = fn(a);
    const fb = fn(b);
    if (fa === null || fb === null) continue;
    if (Math.abs(fa) < TOL.root) {
      roots.push(a);
      continue;
    }
    if (fa * fb < 0) {
      const root = bisectRoot(fn, a, b);
      if (root !== null) roots.push(root);
    }
  }
  const last = xs[xs.length - 1];
  const fLast = fn(last);
  if (fLast !== null && Math.abs(fLast) < TOL.root) roots.push(last);
  return dedupeSorted(roots);
}

function rapidOscillation(evalFn, a, b, gaps = []) {
  const centers = gaps.map((gap) => (gap.from + gap.to) / 2).filter(Number.isFinite);
  const probes = centers.length
    ? centers.flatMap((center) => [[Math.max(a, center - 0.5), center], [center, Math.min(b, center + 0.5)]])
    : [[a, Math.min(b, a + 0.5)], [Math.max(a, b - 0.5), b]];
  for (const [from, to] of probes) {
    if (!(to > from)) continue;
    const n = 200;
    let changes = 0;
    let lastSign = 0;
    for (let i = 0; i <= n; i += 1) {
      const x = from + ((to - from) * i) / n;
      const y = evalFn(x);
      if (y === null) continue;
      const sign = Math.sign(y);
      if (sign !== 0 && lastSign !== 0 && sign !== lastSign) changes += 1;
      if (sign !== 0) lastSign = sign;
    }
    if (changes > 8) return true;
  }
  return false;
}

/** 采样：初始均匀 + 自适应二分，断线用 null，检测高频振荡。 */
function sampleCurve(compiled, a, b, gaps = []) {
  const cache = new Map();
  const evalFn = (x) => {
    const key = Number(x);
    if (cache.has(key)) return cache.get(key);
    const value = evalAt(compiled, key);
    cache.set(key, value);
    return value;
  };

  const n0 = Math.min(200, LIMITS.maxCurveSamples - 1);
  let xs = [];
  for (let i = 0; i <= n0; i += 1) xs.push(a + ((b - a) * i) / n0);

  for (let depth = 0; depth < LIMITS.maxSampleDepth; depth += 1) {
    if (xs.length >= LIMITS.maxCurveSamples) break;
    const next = [];
    let added = false;
    for (let i = 0; i < xs.length; i += 1) {
      next.push(xs[i]);
      if (i + 1 >= xs.length) continue;
      if (next.length + (xs.length - i - 1) >= LIMITS.maxCurveSamples) continue;
      const xa = xs[i];
      const xb = xs[i + 1];
      const ya = evalFn(xa);
      const yb = evalFn(xb);
      if (ya === null || yb === null) continue;
      if (Math.abs(ya) > 1e4 || Math.abs(yb) > 1e4) continue;
      const xm = (xa + xb) / 2;
      const ym = evalFn(xm);
      if (ym === null) continue;
      const curvature = Math.abs(ya - 2 * ym + yb);
      const scale = 1 + Math.abs(ya) + Math.abs(yb);
      if (curvature > TOL.flatness * scale && curvature > 1e-9) {
        next.push(xm);
        added = true;
      }
    }
    xs = next;
    if (!added) break;
  }

  xs = Array.from(new Set(xs)).sort((left, right) => left - right);

  const points = [];
  const plottedX = [];
  const warnings = [];
  let signChanges = 0;
  let lastSign = 0;
  for (const x of xs) {
    const raw = evalFn(x);
    let y = raw;
    if (y === null || Math.abs(y) > LIMITS.yClip) y = null;
    if (y !== null && signChanges !== undefined) {
      const sign = Math.sign(y);
      if (sign !== 0 && lastSign !== 0 && sign !== lastSign) signChanges += 1;
      if (sign !== 0) lastSign = sign;
    }
    if (y === null && points.length && points[points.length - 1] !== null) points.push(null);
    if (y !== null) {
      const prev = points.length ? points[points.length - 1] : null;
      if (prev && Math.abs(prev.y) > 1e5 && Math.abs(y) > 1e5 && prev.y * y < 0) {
        points.push(null);
      }
      points.push({ x: roundSig(x), y: roundSig(y) });
      plottedX.push(x);
    }
  }

  const oscillation = signChanges > 50 || rapidOscillation(evalFn, a, b, gaps);
  if (oscillation) {
    warnings.push('函数在该区间高频振荡，图像为近似采样');
  }
  if (xs.length >= LIMITS.maxCurveSamples) {
    warnings.push(`采样点达到上限 ${LIMITS.maxCurveSamples}，陡变区可能不完整`);
  }

  return {
    points,
    xs: plottedX,
    oscillation,
    warnings,
    evalFn,
    sampleCount: xs.length,
  };
}

function derivativeFns(compiled, ir, warnings) {
  const d1Expr = derivativeExpr(ir.expr, ir.var);
  let d1 = null;
  if (d1Expr) {
    try {
      d1 = compileExpr(d1Expr, ir.var);
    } catch (_) {
      d1 = null;
    }
  }
  const d2Expr = d1 ? derivativeExpr(d1.expr, ir.var) : null;
  let d2 = null;
  if (d2Expr) {
    try {
      d2 = compileExpr(d2Expr, ir.var);
    } catch (_) {
      d2 = null;
    }
  }
  let approx = false;
  if (!d1) {
    warnings.push('符号求导失败，已改用数值差分近似');
    approx = true;
  }
  if (!d2) {
    warnings.push('二阶导数改用数值差分近似');
    approx = true;
  }
  const d1Fn = d1 ? (x) => evalAt(d1, x) : (x) => numericDerivative(compiled, x, { order: 1 });
  const d2Fn = d2 ? (x) => evalAt(d2, x) : (x) => numericDerivative(compiled, x, { order: 2 });
  return {
    d1Expr: d1 ? d1.expr : '（数值求导）',
    d2Expr: d2 ? d2.expr : '（数值二阶导）',
    d1Fn,
    d2Fn,
    approx,
  };
}

function intervalsByRoots(fn, domain, roots, gaps = []) {
  const gapPoints = gaps
    .map((gap) => (gap.from + gap.to) / 2)
    .filter((value) => value > domain[0] && value < domain[1]);
  const bounds = dedupeSorted([domain[0], ...roots, ...gapPoints, domain[1]], 1e-9);
  const segments = [];
  for (let i = 0; i + 1 < bounds.length; i += 1) {
    const from = bounds[i];
    const to = bounds[i + 1];
    const mid = (from + to) / 2;
    if (gaps.some((gap) => mid >= gap.from && mid <= gap.to)) continue;
    const value = fn(mid);
    if (value === null || !Number.isFinite(value) || Math.abs(value) < TOL.root) continue;
    segments.push({ from, to, sign: Math.sign(value) });
  }
  return segments;
}

function collectExtrema(fn, d1Fn, domain, xs) {
  const roots = findRoots(d1Fn, xs);
  const extrema = [];
  for (const root of roots) {
    const eps = Math.max(1e-5, Math.abs(root) * 1e-6);
    const left = d1Fn(root - eps);
    const right = d1Fn(root + eps);
    if (left === null || right === null) continue;
    if (left > 0 && right < 0) extrema.push({ x: root, y: fn(root), type: 'max' });
    else if (left < 0 && right > 0) extrema.push({ x: root, y: fn(root), type: 'min' });
  }
  return extrema.filter((item) => item.y !== null && Number.isFinite(item.y));
}

function collectInflections(fn, d2Fn, xs) {
  const roots = findRoots(d2Fn, xs);
  const inflections = [];
  for (const root of roots) {
    const eps = Math.max(1e-5, Math.abs(root) * 1e-6);
    const left = d2Fn(root - eps);
    const right = d2Fn(root + eps);
    if (left === null || right === null) continue;
    if (left * right < 0) {
      const y = fn(root);
      if (y !== null && Number.isFinite(y)) inflections.push({ x: root, y });
    }
  }
  return inflections;
}

function probeLimit(compiled, point, direction) {
  const epsilons = [1e-3, 1e-5, 1e-7, 1e-9];
  const values = epsilons.map((eps) => evalAt(compiled, point + direction * eps));
  if (values.some((value) => value === null)) return false;
  const magnitudes = values.map((value) => Math.abs(value));
  const growing = magnitudes.every((value, index) => index === 0 || value >= magnitudes[index - 1] * 0.999);
  return growing && Math.max(...magnitudes) > 1e3;
}

function detectAsymptotes(compiled, domain, gaps) {
  const verticals = [];
  const candidates = gaps
    .map((gap) => (gap.from + gap.to) / 2)
    .filter(Number.isFinite);
  for (const candidate of dedupeSorted(candidates, 1e-3)) {
    if (probeLimit(compiled, candidate, 1) || probeLimit(compiled, candidate, -1)) {
      verticals.push(candidate);
    }
  }
  if (probeLimit(compiled, domain[0], 1)) verticals.push(domain[0]);
  if (probeLimit(compiled, domain[1], -1)) verticals.push(domain[1]);

  const horizontals = [];
  const obliques = [];
  for (const direction of [-1, 1]) {
    const probes = [1e3, 1e4, 1e5, 1e6]
      .map((magnitude) => evalAt(compiled, direction * magnitude))
      .filter((value) => value !== null);
    if (probes.length < 3) continue;
    const last = probes[probes.length - 1];
    const prev = probes[probes.length - 2];
    if (Number.isFinite(last) && Math.abs(last - prev) < 1e-3 * (1 + Math.abs(last))) {
      const level = Math.abs(last) < 1e-4 ? 0 : roundSig(last);
      if (!horizontals.some((item) => Math.abs(item - level) < 1e-4)) horizontals.push(level);
      continue;
    }
    const x1 = direction * 1e6;
    const x0 = direction * 1e5;
    const y1 = evalAt(compiled, x1);
    const y0 = evalAt(compiled, x0);
    if (y1 === null || y0 === null) continue;
    const k = (y1 - y0) / (x1 - x0);
    let b = y1 - k * x1;
    if (!Number.isFinite(k) || !Number.isFinite(b) || Math.abs(k) < 1e-6) continue;
    if (Math.abs(k) > 1e4 || Math.abs(b) > 1e6) continue;
    if (Math.abs(b) < 1e-4) b = 0;
    const expected = k * x0 + b;
    if (Math.abs(y0 - expected) > 1e-2 * (1 + Math.abs(expected))) continue;
    const kk = roundSig(k);
    const bb = b === 0 ? 0 : roundSig(b);
    if (!obliques.some((item) => Math.abs(item.k - kk) < 1e-4 && Math.abs(item.b - bb) < 1e-4)) {
      obliques.push({ k: kk, b: bb });
    }
  }
  return { verticals: dedupeSorted(verticals, 1e-3), horizontals, obliques };
}

function niceTicks(min, max, count = 6) {
  if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max) return [];
  const span = max - min;
  const rough = span / Math.max(1, count);
  const power = 10 ** Math.floor(Math.log10(rough));
  const ratio = rough / power;
  const factor = ratio <= 1 ? 1 : ratio <= 2 ? 2 : ratio <= 5 ? 5 : 10;
  const step = factor * power;
  const start = Math.ceil(min / step) * step;
  const ticks = [];
  for (let value = start; value <= max + step * 0.5; value += step) {
    ticks.push(Math.abs(value) < step * 1e-6 ? 0 : Number(value.toPrecision(6)));
  }
  return ticks;
}

function chooseViewport(domain, points) {
  const ys = points
    .filter((point) => point && Number.isFinite(point.y))
    .map((point) => point.y)
    .sort((a, b) => a - b);
  let yMin = -1;
  let yMax = 1;
  if (ys.length) {
    const low = ys[Math.floor(ys.length * 0.02)];
    const high = ys[Math.floor(ys.length * 0.98)];
    const span = high - low;
    const pad = Math.max(span * 0.12, 1);
    yMin = low - pad;
    yMax = high + pad;
    if (yMax - yMin < 2) {
      const center = (yMin + yMax) / 2;
      yMin = center - 1;
      yMax = center + 1;
    }
  }
  return {
    xMin: roundSig(domain[0]),
    xMax: roundSig(domain[1]),
    yMin: roundSig(yMin),
    yMax: roundSig(yMax),
    aspect: 'auto',
  };
}

function asymptoteLabel(k, b) {
  const kPart = k === 1 ? 'x' : k === -1 ? '-x' : `${fmt(k)}x`;
  if (b === 0) return `y=${kPart}`;
  return `y=${kPart}${b > 0 ? '+' : '-'}${fmt(Math.abs(b))}`;
}

function buildFunctionDiagram(context) {
  const { ir, points, domain, extrema, inflections, asymptotes, viewport } = context;
  const layers = [{
    id: 'curve_main',
    type: 'curve',
    points,
    label: `y=${ir.expr}`,
    style: { stroke: 'curve-a' },
  }];

  for (let i = 0; i < extrema.length; i += 1) {
    const item = extrema[i];
    layers.push({
      id: `pt_ext_${i}`,
      type: 'point',
      x: roundSig(item.x),
      y: roundSig(item.y),
      shape: 'circle',
      label: `${item.type === 'max' ? '极大' : '极小'}\\left(${fmt(item.x)},\\,${fmt(item.y)}\\right)`,
      style: { stroke: item.type === 'max' ? 'point-max' : 'point-min' },
    });
  }
  for (let i = 0; i < inflections.length; i += 1) {
    const item = inflections[i];
    layers.push({
      id: `pt_inf_${i}`,
      type: 'point',
      x: roundSig(item.x),
      y: roundSig(item.y),
      shape: 'triangle',
      label: `拐点\\left(${fmt(item.x)},\\,${fmt(item.y)}\\right)`,
      style: { stroke: 'point-inflection' },
    });
  }

  asymptotes.verticals.forEach((x, index) => {
    layers.push({
      id: `asym_v_${index}`,
      type: 'segment',
      x1: roundSig(x),
      y1: viewport.yMin,
      x2: roundSig(x),
      y2: viewport.yMax,
      dashed: true,
      label: `x=${fmt(x)}`,
      style: { stroke: 'asymptote' },
    });
  });
  asymptotes.horizontals.forEach((y, index) => {
    layers.push({
      id: `asym_h_${index}`,
      type: 'segment',
      x1: viewport.xMin,
      y1: roundSig(y),
      x2: viewport.xMax,
      y2: roundSig(y),
      dashed: true,
      label: `y=${fmt(y)}`,
      style: { stroke: 'asymptote' },
    });
  });
  asymptotes.obliques.forEach((item, index) => {
    layers.push({
      id: `asym_o_${index}`,
      type: 'segment',
      x1: viewport.xMin,
      y1: roundSig(item.k * viewport.xMin + item.b),
      x2: viewport.xMax,
      y2: roundSig(item.k * viewport.xMax + item.b),
      dashed: true,
      label: asymptoteLabel(item.k, item.b),
      style: { stroke: 'asymptote' },
    });
  });

  return buildDiagram({
    viewport,
    axes: {
      grid: true,
      xLabel: ir.var,
      yLabel: 'y',
      ticks: {
        x: niceTicks(viewport.xMin, viewport.xMax),
        y: niceTicks(viewport.yMin, viewport.yMax),
      },
    },
    layers,
  }, { source: 'solve' });
}

function solveFunction(ir) {
  if (!ir.expr) {
    return errorResult(MATH_ERRORS.paramRange, ir.mode, 'function 模式需要 expr');
  }
  const compiled = compileExpr(ir.expr, ir.var);
  const assumptions = [];
  let domainRange;
  let gaps = [];
  if (ir.domain) {
    domainRange = ir.domain.x;
  } else {
    const inferred = inferDomain(compiled);
    domainRange = inferred.domain;
    gaps = inferred.gaps;
    assumptions.push(...inferred.assumptions);
  }
  const [a, b] = domainRange;
  if (!Number.isFinite(a) || !Number.isFinite(b) || a >= b) {
    return errorResult(MATH_ERRORS.paramRange, ir.mode, '定义域区间非法');
  }
  if (!gaps.length) {
    try {
      gaps = inferDomain(compiled, { range: [a, b] }).gaps;
    } catch (_) {
      gaps = [];
    }
  }

  const sample = sampleCurve(compiled, a, b, gaps);
  if (!sample.points.some((point) => point !== null)) {
    return errorResult(MATH_ERRORS.domainEmpty, ir.mode, '定义域内没有可绘制的实数点');
  }

  const warnings = [...sample.warnings];
  const features = derivativeFns(compiled, ir, warnings);
  let extrema = collectExtrema(sample.evalFn, features.d1Fn, domainRange, sample.xs);
  let inflections = collectInflections(sample.evalFn, features.d2Fn, sample.xs);
  if (sample.oscillation) {
    const centers = gaps.map((gap) => (gap.from + gap.to) / 2);
    const nearGap = (x) => centers.some((center) => Math.abs(x - center) < 0.5);
    extrema = extrema.filter((item) => !nearGap(item.x));
    inflections = inflections.filter((item) => !nearGap(item.x));
    warnings.push('靠近奇点的振荡区段性质（极值/拐点/单调）仅供参考');
  }
  const monotonic = intervalsByRoots(features.d1Fn, domainRange, findRoots(features.d1Fn, sample.xs), gaps);
  const concavity = intervalsByRoots(features.d2Fn, domainRange, findRoots(features.d2Fn, sample.xs), gaps);
  const asymptotes = detectAsymptotes(compiled, domainRange, gaps);
  const viewport = chooseViewport(domainRange, sample.points);
  const diagram = buildFunctionDiagram({
    ir, points: sample.points, domain: domainRange, extrema, inflections, asymptotes, viewport,
  });

  const summary = [`定义域：[${fmt(a)}, ${fmt(b)}]`];
  if (monotonic.length) {
    summary.push(monotonic.map((item) => `在 [${fmt(item.from)}, ${fmt(item.to)}] 上单调${item.sign > 0 ? '递增' : '递减'}`).join('；'));
  }
  if (extrema.length) {
    summary.push(extrema.map((item) => `${item.type === 'max' ? '极大值' : '极小值'}点 (${fmt(item.x)}, ${fmt(item.y)})`).join('；'));
  } else {
    summary.push('未发现极值点');
  }
  if (inflections.length) {
    summary.push(`拐点：${inflections.map((item) => `(${fmt(item.x)}, ${fmt(item.y)})`).join('、')}`);
  } else {
    summary.push('无拐点');
  }
  if (concavity.length) {
    summary.push(concavity.map((item) => `在 [${fmt(item.from)}, ${fmt(item.to)}] 上${item.sign > 0 ? '凹' : '凸'}`).join('；'));
  }
  if (asymptotes.verticals.length) summary.push(`垂直渐近线：${asymptotes.verticals.map((x) => `x=${fmt(x)}`).join('、')}`);
  if (asymptotes.horizontals.length) summary.push(`水平渐近线：${asymptotes.horizontals.map((y) => `y=${fmt(y)}`).join('、')}`);
  if (asymptotes.obliques.length) {
    summary.push(`斜渐近线：${asymptotes.obliques.map((item) => asymptoteLabel(item.k, item.b)).join('、')}`);
  }
  if (sample.oscillation) assumptions.push('高频振荡区段只保证近似形态');

  const steps = [
    `一阶导数：f'(${ir.var}) = ${features.d1Expr}`,
    `二阶导数：f''(${ir.var}) = ${features.d2Expr}`,
    `极值点：${extrema.length ? extrema.map((item) => `x=${fmt(item.x)}`).join('、') : '无'}`,
    `拐点：${inflections.length ? inflections.map((item) => `x=${fmt(item.x)}`).join('、') : '无'}`,
  ];

  return finalizeResult({
    ok: true,
    mode: ir.mode,
    summary,
    steps,
    assumptions,
    ambiguities: ir.ambiguities,
    warnings,
    diagram,
    digits: { default: DIGITS.default, axis: DIGITS.axis },
    approx: features.approx || sample.oscillation,
    mathSchemaVersion: MATH_SCHEMA_VERSION,
  });
}

function finalizeResult(result) {
  const output = { ...result };
  output.summary = Array.isArray(output.summary) ? output.summary.slice(0, LIMITS.maxSummary) : [];
  output.steps = Array.isArray(output.steps) ? output.steps.slice(0, LIMITS.maxSteps) : [];
  output.warnings = Array.isArray(output.warnings) ? output.warnings.slice(0, LIMITS.maxWarnings) : [];
  output.assumptions = Array.isArray(output.assumptions) ? output.assumptions.slice(0, LIMITS.maxWarnings) : [];
  output.ambiguities = Array.isArray(output.ambiguities) ? output.ambiguities.slice(0, LIMITS.maxAmbiguities) : [];
  return output;
}

function lineEquation(k, b) {
  const kPart = k === 1 ? 'x' : k === -1 ? '-x' : `${fmt(k)}x`;
  if (Math.abs(b) < 1e-10) return `y=${kPart}`;
  return `y=${kPart}${b > 0 ? '+' : '-'}${fmt(Math.abs(b))}`;
}

function resolveDomain(compiled, ir) {
  if (ir.domain) return { domain: ir.domain.x, gaps: [], assumptions: [] };
  const inferred = inferDomain(compiled);
  return { domain: inferred.domain, gaps: inferred.gaps, assumptions: inferred.assumptions };
}

function solveDerivative(ir) {
  if (!ir.expr) return errorResult(MATH_ERRORS.paramRange, ir.mode, 'derivative 模式需要 expr');
  const compiled = compileExpr(ir.expr, ir.var);
  const info = resolveDomain(compiled, ir);
  const [a, b] = info.domain;
  const sample = sampleCurve(compiled, a, b, info.gaps);
  const warnings = [...sample.warnings];
  const features = derivativeFns(compiled, ir, warnings);
  const apply = Array.isArray(ir.params.apply) && ir.params.apply.length
    ? ir.params.apply
    : ['tangent'];
  const targets = ir.targets.length ? ir.targets : [{ x: (a + b) / 2 }];
  const span = Math.max((b - a) * 0.15, 1e-3);

  const layers = [{
    id: 'curve_main',
    type: 'curve',
    points: sample.points,
    label: `y=${ir.expr}`,
    style: { stroke: 'curve-a' },
  }];
  const summary = [];
  const steps = [];
  let approx = features.approx;

  for (let index = 0; index < targets.length; index += 1) {
    const x0 = targets[index].x;
    const y0 = evalAt(compiled, x0);
    const d1 = features.d1Fn(x0);
    const d2 = features.d2Fn(x0);
    if (y0 === null || d1 === null) {
      warnings.push(`切点 x=${fmt(x0)} 不在定义域或不可导，已跳过`);
      continue;
    }
    layers.push({
      id: `pt_target_${index}`,
      type: 'point',
      x: roundSig(x0),
      y: roundSig(y0),
      shape: 'circle',
      label: `\\left(${fmt(x0)},\\,${fmt(y0)}\\right)`,
      style: { stroke: 'point-max' },
    });
    summary.push(`切点 (${fmt(x0)}, ${fmt(y0)})`);

    if (apply.includes('tangent')) {
      const b0 = y0 - d1 * x0;
      layers.push({
        id: `seg_tangent_${index}`,
        type: 'segment',
        x1: roundSig(x0 - span),
        y1: roundSig(y0 - d1 * span),
        x2: roundSig(x0 + span),
        y2: roundSig(y0 + d1 * span),
        dashed: false,
        label: `切线 ${lineEquation(d1, b0)}`,
        style: { stroke: 'curve-b' },
      });
      summary.push(`切线：${lineEquation(d1, b0)}`);
      steps.push(`f'(${fmt(x0)}) = ${fmt(d1)}，切线 ${lineEquation(d1, b0)}`);
    }

    if (apply.includes('normal')) {
      if (Math.abs(d1) < 1e-8) {
        layers.push({
          id: `seg_normal_${index}`,
          type: 'segment',
          x1: roundSig(x0),
          y1: roundSig(y0 - span),
          x2: roundSig(x0),
          y2: roundSig(y0 + span),
          dashed: true,
          label: '法线 x=' + fmt(x0),
          style: { stroke: 'point-min' },
        });
        summary.push(`法线：x=${fmt(x0)}`);
      } else {
        const kn = -1 / d1;
        const bn = y0 - kn * x0;
        layers.push({
          id: `seg_normal_${index}`,
          type: 'segment',
          x1: roundSig(x0 - span),
          y1: roundSig(y0 - kn * span),
          x2: roundSig(x0 + span),
          y2: roundSig(y0 + kn * span),
          dashed: true,
          label: `法线 ${lineEquation(kn, bn)}`,
          style: { stroke: 'point-min' },
        });
        summary.push(`法线：${lineEquation(kn, bn)}`);
      }
    }

    if (apply.includes('curvatureCircle')) {
      if (d2 === null || Math.abs(d2) < 1e-10) {
        warnings.push(`x=${fmt(x0)} 处曲率为 0，曲率圆不存在`);
      } else {
        const radius = ((1 + d1 * d1) ** 1.5) / Math.abs(d2);
        const cx = x0 - (d1 * (1 + d1 * d1)) / d2;
        const cy = y0 + (1 + d1 * d1) / d2;
        const circle = [];
        for (let i = 0; i <= 64; i += 1) {
          const angle = (Math.PI * 2 * i) / 64;
          circle.push({
            x: roundSig(cx + radius * Math.cos(angle)),
            y: roundSig(cy + radius * Math.sin(angle)),
          });
        }
        layers.push({
          id: `curve_curvature_${index}`,
          type: 'curve',
          points: circle,
          closed: true,
          label: `曲率圆 R=${fmt(radius)}`,
          style: { stroke: 'point-inflection' },
        });
        layers.push({
          id: `pt_curv_center_${index}`,
          type: 'point',
          x: roundSig(cx),
          y: roundSig(cy),
          shape: 'square',
          label: `曲率中心\\left(${fmt(cx)},\\,${fmt(cy)}\\right)`,
          style: { stroke: 'point-inflection' },
        });
        summary.push(`曲率半径 R = ${fmt(radius)}`);
        steps.push(`曲率半径 R = (1+f'^2)^{3/2}/|f''| = ${fmt(radius)}`);
      }
    }
  }

  if (apply.includes('extremaMark') || apply.includes('inflectionMark')) {
    const extrema = collectExtrema(sample.evalFn, features.d1Fn, info.domain, sample.xs);
    const inflections = collectInflections(sample.evalFn, features.d2Fn, sample.xs);
    if (apply.includes('extremaMark')) {
      extrema.forEach((item, index) => {
        layers.push({
          id: `pt_mark_ext_${index}`,
          type: 'point',
          x: roundSig(item.x),
          y: roundSig(item.y),
          shape: 'circle',
          label: `${item.type === 'max' ? '极大' : '极小'}\\left(${fmt(item.x)},\\,${fmt(item.y)}\\right)`,
          style: { stroke: 'point-max' },
        });
      });
    }
    if (apply.includes('inflectionMark')) {
      inflections.forEach((item, index) => {
        layers.push({
          id: `pt_mark_inf_${index}`,
          type: 'point',
          x: roundSig(item.x),
          y: roundSig(item.y),
          shape: 'triangle',
          label: `拐点\\left(${fmt(item.x)},\\,${fmt(item.y)}\\right)`,
          style: { stroke: 'point-inflection' },
        });
      });
    }
  }

  const viewport = chooseViewport(info.domain, sample.points);
  const diagram = buildDiagram({
    viewport,
    axes: {
      grid: true,
      xLabel: ir.var,
      yLabel: 'y',
      ticks: { x: niceTicks(viewport.xMin, viewport.xMax), y: niceTicks(viewport.yMin, viewport.yMax) },
    },
    layers,
  }, { source: 'solve' });

  return finalizeResult({
    ok: true,
    mode: ir.mode,
    summary,
    steps,
    assumptions: info.assumptions,
    ambiguities: ir.ambiguities,
    warnings,
    diagram,
    digits: { default: DIGITS.default, axis: DIGITS.axis },
    approx,
    mathSchemaVersion: MATH_SCHEMA_VERSION,
  });
}

function probeFiniteLimit(fn, x0, side) {
  const stepSizes = [1e-1, 1e-2, 1e-3, 1e-4, 1e-5, 1e-6, 1e-7, 1e-8, 1e-9];
  const values = stepSizes
    .map((step) => fn(x0 + (side === 'left' ? -step : step)))
    .filter((value) => value !== null && !Number.isNaN(value));
  if (!values.length) return { status: 'none' };
  const last = values[values.length - 1];
  const prev = values.length > 1 ? values[values.length - 2] : last;
  if (Math.abs(last) > 1e6 && Math.abs(last) >= Math.abs(values[0]) * 0.999) {
    return { status: last > 0 ? '+inf' : '-inf' };
  }
  if (Math.abs(last - prev) < 1e-4 * (1 + Math.abs(last))) {
    return { status: 'finite', value: Math.abs(last) < 1e-12 ? 0 : last };
  }
  return { status: 'none' };
}

function probeInfiniteLimit(fn, direction) {
  const magnitudes = [1e2, 1e3, 1e4, 1e5, 1e6, 1e7];
  const values = magnitudes
    .map((magnitude) => fn(direction * magnitude))
    .filter((value) => value !== null && !Number.isNaN(value));
  if (!values.length) return { status: 'none' };
  const last = values[values.length - 1];
  const prev = values[values.length - 2];
  if (values.length > 1 && Math.abs(last - prev) < 1e-4 * (1 + Math.abs(last))) {
    return { status: 'finite', value: Math.abs(last) < 1e-12 ? 0 : last };
  }
  if (Math.abs(last) > 1e6) return { status: last > 0 ? '+inf' : '-inf' };
  return { status: 'none' };
}

function limitText(value) {
  if (value.status === 'finite') return fmt(value.value);
  if (value.status === '+inf') return '+∞';
  if (value.status === '-inf') return '-∞';
  return '不存在';
}

function solveLimit(ir) {
  if (!ir.expr) return errorResult(MATH_ERRORS.paramRange, ir.mode, 'limit 模式需要 expr');
  const compiled = compileExpr(ir.expr, ir.var);
  const approach = ir.params.approach;
  if (approach === undefined || approach === null || approach === '') {
    return errorResult(MATH_ERRORS.paramRange, ir.mode, 'limit 模式需要 params.approach');
  }
  const side = ['left', 'right', 'both'].includes(ir.params.side) ? ir.params.side : 'both';
  const approachText = String(approach).trim();
  const infinite = ['inf', '+inf', '-inf', '∞', '+∞', '-∞'].includes(approachText);
  const warnings = [];
  let resultValue = { status: 'none' };
  let x0 = 0;

  if (infinite) {
    const direction = /^-/.test(approachText) ? -1 : 1;
    resultValue = probeInfiniteLimit((x) => evalAt(compiled, x), direction);
  } else {
    x0 = Number(approach);
    if (!Number.isFinite(x0)) {
      return errorResult(MATH_ERRORS.paramRange, ir.mode, '趋近点必须是实数或 ±inf');
    }
    const left = probeFiniteLimit((x) => evalAt(compiled, x), x0, 'left');
    const right = probeFiniteLimit((x) => evalAt(compiled, x), x0, 'right');
    if (side === 'left') resultValue = left;
    else if (side === 'right') resultValue = right;
    else if (left.status === 'finite' && right.status === 'finite' && Math.abs(left.value - right.value) < 1e-4 * (1 + Math.abs(left.value))) {
      resultValue = left;
    } else if (left.status === right.status && (left.status === '+inf' || left.status === '-inf')) {
      resultValue = left;
    } else {
      resultValue = { status: 'none', left, right };
    }
  }

  const domainInfo = ir.domain ? { domain: ir.domain.x, gaps: [] } : (() => {
    try {
      const inferred = inferDomain(compiled);
      return { domain: inferred.domain, gaps: inferred.gaps };
    } catch (_) {
      const center = infinite ? 0 : x0;
      return { domain: [center - 5, center + 5], gaps: [] };
    }
  })();
  const sample = sampleCurve(compiled, domainInfo.domain[0], domainInfo.domain[1], domainInfo.gaps);
  const viewport = chooseViewport(domainInfo.domain, sample.points);
  const layers = [{
    id: 'curve_main',
    type: 'curve',
    points: sample.points,
    label: `y=${ir.expr}`,
    style: { stroke: 'curve-a' },
  }];
  if (!infinite && Number.isFinite(x0)) {
    layers.push({
      id: 'seg_approach',
      type: 'segment',
      x1: roundSig(x0),
      y1: viewport.yMin,
      x2: roundSig(x0),
      y2: viewport.yMax,
      dashed: true,
      label: `${ir.var}=${fmt(x0)}`,
      style: { stroke: 'asymptote' },
    });
  }
  if (resultValue.status === 'finite') {
    layers.push({
      id: 'seg_limit',
      type: 'segment',
      x1: viewport.xMin,
      y1: roundSig(resultValue.value),
      x2: viewport.xMax,
      y2: roundSig(resultValue.value),
      dashed: true,
      label: `y=${fmt(resultValue.value)}`,
      style: { stroke: 'point-min' },
    });
    if (!infinite) {
      layers.push({
        id: 'pt_limit',
        type: 'point',
        x: roundSig(x0),
        y: roundSig(resultValue.value),
        shape: 'circle',
        label: `${fmt(resultValue.value)}`,
        style: { stroke: 'point-min' },
      });
    }
  }

  const arrow = infinite ? (approachText.startsWith('-') ? '-∞' : '+∞') : fmt(x0);
  const sideText = side === 'left' ? '⁻' : side === 'right' ? '⁺' : '';
  const summary = [`lim(${ir.var}→${arrow}) ${ir.expr} = ${limitText(resultValue)}`];
  if (resultValue.status === 'none' && resultValue.left && resultValue.right) {
    summary.push(`左极限 ${limitText(resultValue.left)}，右极限 ${limitText(resultValue.right)}，故极限不存在`);
  }
  const steps = [`数值逼近：从${side === 'left' ? '左侧' : side === 'right' ? '右侧' : '两侧'}逐步靠近 ${arrow}`];
  if (ir.params.compare && ir.params.compare.f && ir.params.compare.g) {
    const fCompiled = compileExpr(ir.params.compare.f, ir.var);
    const gCompiled = compileExpr(ir.params.compare.g, ir.var);
    const ratio = (x) => {
      const fv = evalAt(fCompiled, x);
      const gv = evalAt(gCompiled, x);
      return fv === null || gv === null || gv === 0 ? null : fv / gv;
    };
    const compareValue = infinite ? probeInfiniteLimit(ratio, 1) : probeFiniteLimit(ratio, x0, 'right');
    summary.push(`无穷小比较：f/g → ${limitText(compareValue)}`);
  }
  const diagram = buildDiagram({
    viewport,
    axes: {
      grid: true,
      xLabel: ir.var,
      yLabel: 'y',
      ticks: { x: niceTicks(viewport.xMin, viewport.xMax), y: niceTicks(viewport.yMin, viewport.yMax) },
    },
    layers,
  }, { source: 'solve' });

  return finalizeResult({
    ok: true,
    mode: ir.mode,
    summary,
    steps,
    assumptions: ['极限由数值逼近得到，结果为近似值'],
    ambiguities: ir.ambiguities,
    warnings,
    diagram,
    digits: { default: DIGITS.default, axis: DIGITS.axis },
    approx: true,
    mathSchemaVersion: MATH_SCHEMA_VERSION,
  });
}

function adaptiveSimpson(fn, a, b, eps, limit) {
  let evaluations = 0;
  const budget = limit || LIMITS.maxIntegralEvals;
  const evalFn = (x) => {
    evaluations += 1;
    return evalAtFromFn(fn, x);
  };
  const simpson = (left, right, fl, fm, fr) => ((right - left) / 6) * (fl + 4 * fm + fr);
  const recurse = (left, right, fl, fm, fr, whole, epsilon, depth) => {
    const middle = (left + right) / 2;
    const leftMiddle = (left + middle) / 2;
    const rightMiddle = (middle + right) / 2;
    const fLeftMiddle = evalFn(leftMiddle);
    const fRightMiddle = evalFn(rightMiddle);
    if (evaluations > budget) return { value: whole, converged: false };
    const leftPart = simpson(left, middle, fl, fLeftMiddle, fm);
    const rightPart = simpson(middle, right, fm, fRightMiddle, fr);
    const delta = leftPart + rightPart - whole;
    if (depth <= 0 || Math.abs(delta) <= 15 * epsilon) {
      return { value: leftPart + rightPart + delta / 15, converged: true };
    }
    const leftResult = recurse(left, middle, fl, fLeftMiddle, fm, leftPart, epsilon / 2, depth - 1);
    const rightResult = recurse(middle, right, fm, fRightMiddle, fr, rightPart, epsilon / 2, depth - 1);
    return {
      value: leftResult.value + rightResult.value,
      converged: leftResult.converged && rightResult.converged,
    };
  };
  const fa = evalFn(a);
  const fb = evalFn(b);
  const fm = evalFn((a + b) / 2);
  if (fa === null || fb === null || fm === null) return { value: NaN, converged: false, evaluations };
  const whole = simpson(a, b, fa, fm, fb);
  const result = recurse(a, b, fa, fm, fb, whole, eps, 24);
  return { ...result, evaluations };
}

function evalAtFromFn(fn, x) {
  try {
    const value = fn(x);
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  } catch (_) {
    return null;
  }
}

function integrateFinite(compiled, a, b) {
  const fn = (x) => evalAt(compiled, x);
  return adaptiveSimpson(fn, a, b, TOL.integralAbs + TOL.integralRel, LIMITS.maxIntegralEvals);
}

function integrateImproper(compiled, a, b) {
  const fn = (x) => evalAt(compiled, x);
  const split = [];
  if (!Number.isFinite(a) && !Number.isFinite(b)) {
    split.push({ from: a, to: 0, direction: -1 }, { from: 0, to: b, direction: 1 });
  } else {
    split.push({ from: a, to: b, direction: Number.isFinite(b) ? 0 : 1 });
  }
  let total = 0;
  for (const segment of split) {
    if (segment.direction === 0) {
      const result = adaptiveSimpson(fn, segment.from, segment.to, TOL.integralAbs + TOL.integralRel, LIMITS.maxIntegralEvals);
      if (!result.converged || !Number.isFinite(result.value)) return { ok: false };
      total += result.value;
      continue;
    }
    const caps = [1e2, 1e3, 1e4, 1e5, 1e6];
    const values = [];
    for (const cap of caps) {
      const from = segment.direction > 0 ? segment.from : segment.to;
      const to = segment.direction > 0 ? from + cap : from - cap;
      const lo = Math.min(from, to);
      const hi = Math.max(from, to);
      const result = adaptiveSimpson(fn, lo, hi, TOL.integralAbs + TOL.integralRel, LIMITS.maxIntegralEvals);
      if (!Number.isFinite(result.value)) return { ok: false };
      values.push(result.value);
    }
    const last = values[values.length - 1];
    const prev = values[values.length - 2];
    if (Math.abs(last - prev) > 1e-3 * (1 + Math.abs(last))) return { ok: false, diverge: true };
    total += last;
  }
  return { ok: true, value: total };
}

function buildAreaRegion(compiled, a, b) {
  const points = [];
  const n = 200;
  for (let i = 0; i <= n; i += 1) {
    const x = a + ((b - a) * i) / n;
    const y = evalAt(compiled, x);
    if (y === null || Math.abs(y) > LIMITS.yClip) continue;
    points.push({ x: roundSig(x), y: roundSig(y) });
  }
  if (points.length < 2) return null;
  const polygon = [
    ...points,
    { x: points[points.length - 1].x, y: 0 },
    { x: points[0].x, y: 0 },
  ];
  return polygon;
}

function solveIntegral(ir) {
  if (!ir.expr && ir.params.integralKind !== 'region2d') {
    return errorResult(MATH_ERRORS.paramRange, ir.mode, 'integral 模式需要 expr');
  }
  const compiled = compileExpr(ir.expr, ir.var);
  const kind = ir.params.integralKind || 'definite';
  if (kind === 'region2d') return outOfScope('region2d', 'M2');
  const lower = ir.params.lower === undefined || ir.params.lower === null ? null : Number(ir.params.lower);
  const upper = ir.params.upper === undefined || ir.params.upper === null ? null : Number(ir.params.upper);
  const warnings = [];
  let value = null;
  let ok = true;
  let approx = true;

  if (kind === 'definite' || kind === 'areaFill' || kind === 'arcLength' || kind === 'solidRevolution') {
    if (lower === null || upper === null || !Number.isFinite(lower) || !Number.isFinite(upper) || lower >= upper) {
      return errorResult(MATH_ERRORS.paramRange, ir.mode, '积分上下限必须是有限实数且下限小于上限');
    }
  }

  if (kind === 'definite' || kind === 'areaFill') {
    const result = integrateFinite(compiled, lower, upper);
    if (!result.converged) warnings.push('积分未在容差内收敛，结果为近似值');
    value = result.value;
    approx = !result.converged;
  } else if (kind === 'improper') {
    const a = lower === null ? -Infinity : lower;
    const b = upper === null ? Infinity : upper;
    if (!Number.isFinite(a) && !Number.isFinite(b) && a === -Infinity && b === Infinity) {
      // 两端无穷：拆分在中点 0
    }
    const result = integrateImproper(compiled, a, b);
    if (!result.ok) {
      return errorResult(MATH_ERRORS.integralDiverge, ir.mode, '反常积分发散或无法判定');
    }
    value = result.value;
  } else if (kind === 'arcLength') {
    const d1Expr = derivativeExpr(ir.expr, ir.var);
    if (!d1Expr) return errorResult(MATH_ERRORS.notImplemented, ir.mode, '弧长需要可解析的导数');
    const d1 = compileExpr(d1Expr, ir.var);
    const integrand = {
      compiled: {
        evaluate: (scope) => {
          const x = scope[ir.var];
          const d = evalAt(d1, x);
          return d === null ? NaN : Math.sqrt(1 + d * d);
        },
      },
      varName: ir.var,
      extraVars: [],
    };
    const result = integrateFinite(integrand, lower, upper);
    value = result.value;
    approx = !result.converged;
  } else if (kind === 'solidRevolution') {
    const axis = ir.params.axis === 'y' ? 'y' : 'x';
    const integrand = {
      compiled: {
        evaluate: (scope) => {
          const x = scope[ir.var];
          const y = evalAt(compiled, x);
          if (y === null) return NaN;
          return axis === 'x' ? Math.PI * y * y : 2 * Math.PI * Math.abs(x * y);
        },
      },
      varName: ir.var,
      extraVars: [],
    };
    const result = integrateFinite(integrand, lower, upper);
    value = result.value;
    approx = !result.converged;
  } else if (kind === 'accumulation') {
    if (lower === null || !Number.isFinite(lower) || upper === null || !Number.isFinite(upper) || lower >= upper) {
      return errorResult(MATH_ERRORS.paramRange, ir.mode, '变上限积分需要有限的积分下限与右端点');
    }
    const n = 200;
    const points = [];
    let accumulator = 0;
    let prevX = lower;
    let prevY = evalAt(compiled, lower);
    points.push({ x: roundSig(lower), y: 0 });
    for (let i = 1; i <= n; i += 1) {
      const x = lower + ((upper - lower) * i) / n;
      const y = evalAt(compiled, x);
      if (y !== null && prevY !== null) accumulator += ((prevY + y) / 2) * (x - prevX);
      prevX = x;
      prevY = y;
      points.push({ x: roundSig(x), y: roundSig(accumulator) });
    }
    value = accumulator;
  } else {
    return errorResult(MATH_ERRORS.paramRange, ir.mode, `不支持的积分类型：${kind}`);
  }

  if (!Number.isFinite(value)) {
    return errorResult(MATH_ERRORS.integralDiverge, ir.mode, '积分结果不是有限数');
  }

  const domain = [Number.isFinite(lower) ? lower : -10, Number.isFinite(upper) ? upper : 10];
  const sample = sampleCurve(compiled, domain[0], domain[1]);
  const viewport = chooseViewport(domain, sample.points);
  const layers = [{
    id: 'curve_main',
    type: 'curve',
    points: sample.points,
    label: `y=${ir.expr}`,
    style: { stroke: 'curve-a' },
  }];

  if (kind === 'areaFill') {
    const polygon = buildAreaRegion(compiled, lower, upper);
    if (polygon) {
      layers.push({
        id: 'region_area',
        type: 'region',
        points: polygon,
        fill: 'var(--math-region-fill, rgba(37,99,235,0.14))',
        label: `面积 ${fmt(value)}`,
      });
    }
  }
  if (kind === 'accumulation') {
    const accumulation = [];
    let accumulator = 0;
    const n = 120;
    let prevX = lower;
    let prevY = evalAt(compiled, lower);
    for (let i = 1; i <= n; i += 1) {
      const x = lower + ((upper - lower) * i) / n;
      const y = evalAt(compiled, x);
      if (y !== null && prevY !== null) accumulator += ((prevY + y) / 2) * (x - prevX);
      prevX = x;
      prevY = y;
      accumulation.push({ x: roundSig(x), y: roundSig(accumulator) });
    }
    layers.push({
      id: 'curve_accumulation',
      type: 'curve',
      points: accumulation,
      label: `F(${ir.var})`,
      style: { stroke: 'curve-b' },
    });
  }

  const kindLabel = {
    definite: '定积分',
    areaFill: '面积',
    accumulation: '变上限积分',
    solidRevolution: '旋转体体积',
    arcLength: '弧长',
    improper: '反常积分',
  }[kind] || '积分';
  const formula = kind === 'definite' || kind === 'areaFill'
    ? `∫_${fmt(lower)}^${fmt(upper)} ${ir.expr} d${ir.var}`
    : kind === 'arcLength'
      ? `∫_${fmt(lower)}^${fmt(upper)} √(1+f'^2) d${ir.var}`
      : kind === 'solidRevolution'
        ? `绕 ${ir.params.axis === 'y' ? 'y' : 'x'} 轴旋转体积`
        : `${kindLabel}`;
  const summary = [`${formula} = ${fmt(value)}`];
  if (kind === 'accumulation') summary.push(`变上限函数 F(${ir.var}) = ${fmt(value)}（右端点）`);

  const diagram = buildDiagram({
    viewport,
    axes: {
      grid: true,
      xLabel: ir.var,
      yLabel: kind === 'accumulation' ? `F(${ir.var})` : 'y',
      ticks: { x: niceTicks(viewport.xMin, viewport.xMax), y: niceTicks(viewport.yMin, viewport.yMax) },
    },
    layers,
  }, { source: 'solve' });

  return finalizeResult({
    ok,
    mode: ir.mode,
    summary,
    steps: [`${kindLabel}由自适应 Simpson 数值计算，误差容限 ${TOL.integralAbs}`],
    assumptions: [],
    ambiguities: ir.ambiguities,
    warnings,
    diagram,
    digits: { default: DIGITS.default, axis: DIGITS.axis },
    approx,
    mathSchemaVersion: MATH_SCHEMA_VERSION,
  });
}

function evalSeriesTerm(term, n, xValue) {
  try {
    const raw = term.compiled.evaluate({ n: Number(n), x: Number(xValue) });
    return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
  } catch (_) {
    return null;
  }
}

function seriesPartial(term, xValue, nMax) {
  const partial = [];
  let sum = 0;
  for (let n = 1; n <= nMax; n += 1) {
    const value = evalSeriesTerm(term, n, xValue);
    if (value === null) break;
    sum += value;
    partial.push(sum);
  }
  return partial;
}

function seriesConvergesAt(term, xValue, nMax) {
  const partial = seriesPartial(term, xValue, nMax);
  if (partial.length < 10) return null;
  const last = partial[partial.length - 1];
  const prev = partial[Math.max(0, partial.length - 51)];
  return Math.abs(last - prev) < 1e-2 * (1 + Math.abs(last));
}

function solveSeries(ir) {
  const termText = String(ir.params.generalTerm || ir.expr || '').trim();
  if (!termText) return errorResult(MATH_ERRORS.paramRange, ir.mode, 'series 模式需要通项 generalTerm');
  let term;
  try {
    term = compileExpr(termText, 'n', { extraVars: ['x'] });
  } catch (err) {
    const info = sanitizeError(err);
    return errorResult(info.code, ir.mode, info.message);
  }
  const kind = ['partialSum', 'intervalOfConvergence', 'powerSeriesRadius'].includes(ir.params.seriesKind)
    ? ir.params.seriesKind
    : 'partialSum';
  const range = Array.isArray(ir.params.nRange) ? ir.params.nRange : [1, 50];
  const nMax = Math.max(2, Math.min(LIMITS.maxSeriesTerms, Number(range[1]) || 50));
  const warnings = [];
  const summary = [];
  const steps = [];

  const partial = seriesPartial(term, 1, nMax);
  if (!partial.length) {
    return errorResult(MATH_ERRORS.domainEmpty, ir.mode, '通项在给定范围内没有有限取值');
  }
  const last = partial[partial.length - 1];
  const tail = partial[Math.floor(partial.length / 2)];
  const converged = Math.abs(last - tail) < 1e-2 * (1 + Math.abs(last));
  summary.push(`部分和 S_${partial.length} ≈ ${fmt(last)}`);
  summary.push(converged ? '部分和呈收敛趋势' : '未观察到收敛趋势');
  steps.push(`逐项累加 ${partial.length} 项，通项 a_n = ${termText}`);

  let radius = null;
  let intervalText = '';
  if (kind === 'powerSeriesRadius' || kind === 'intervalOfConvergence') {
    const ratios = [];
    for (let n = 10; n <= Math.min(400, nMax - 1); n += 10) {
      const an = evalSeriesTerm(term, n, 1);
      const an1 = evalSeriesTerm(term, n + 1, 1);
      if (an === null || an1 === null || an1 === 0) continue;
      const ratio = Math.abs(an / an1);
      if (Number.isFinite(ratio)) ratios.push(ratio);
    }
    if (ratios.length) {
      radius = ratios[ratios.length - 1];
      const radiusDisplay = roundSig(radius, 2);
      summary.push(`收敛半径 R ≈ ${fmt(radiusDisplay)}`);
      if (kind === 'intervalOfConvergence') {
        const right = seriesConvergesAt(term, radius, nMax);
        const left = seriesConvergesAt(term, -radius, nMax);
        const rightText = right === null ? '端点待定' : right ? '收敛' : '发散';
        const leftText = left === null ? '端点待定' : left ? '收敛' : '发散';
        intervalText = `${left === true ? '[' : '('}${fmt(-radiusDisplay)}, ${fmt(radiusDisplay)}${right === true ? ']' : ')'}`;
        summary.push(`收敛区间 ${intervalText}（x=-R ${leftText}，x=R ${rightText}）`);
        if (left === null || right === null) {
          warnings.push('端点收敛性无法可靠判定，需进一步用解析判据确认');
        }
      }
    } else {
      warnings.push('无法从数值比值估计收敛半径，需进一步判定');
    }
  }

  const points = partial.map((value, index) => ({ x: index + 1, y: roundSig(value) }));
  const yValues = points.map((point) => point.y);
  const yMin = Math.min(...yValues);
  const yMax = Math.max(...yValues);
  const pad = Math.max((yMax - yMin) * 0.15, 1);
  const viewport = {
    xMin: 1,
    xMax: Math.max(2, points.length),
    yMin: roundSig(yMin - pad),
    yMax: roundSig(yMax + pad),
    aspect: 'auto',
  };
  const layers = [{
    id: 'curve_partial',
    type: 'curve',
    points,
    label: `S_n（n=1..${points.length}）`,
    style: { stroke: 'curve-a' },
  }];
  if (converged) {
    layers.push({
      id: 'seg_limit',
      type: 'segment',
      x1: viewport.xMin,
      y1: roundSig(last),
      x2: viewport.xMax,
      y2: roundSig(last),
      dashed: true,
      label: `S≈${fmt(last)}`,
      style: { stroke: 'point-min' },
    });
  }
  const diagram = buildDiagram({
    viewport,
    axes: {
      grid: true,
      xLabel: 'n',
      yLabel: 'S_n',
      ticks: { x: niceTicks(viewport.xMin, viewport.xMax), y: niceTicks(viewport.yMin, viewport.yMax) },
    },
    layers,
  }, { source: 'solve' });

  return finalizeResult({
    ok: true,
    mode: ir.mode,
    summary,
    steps,
    assumptions: ['级数部分和由有限项数值累加得到，收敛性为趋势判断'],
    ambiguities: ir.ambiguities,
    warnings,
    diagram,
    digits: { default: DIGITS.default, axis: DIGITS.axis },
    approx: true,
    mathSchemaVersion: MATH_SCHEMA_VERSION,
  });
}

function solveOde(ir) {
  const raw = String(ir.expr || '').trim();
  if (!raw) return errorResult(MATH_ERRORS.paramRange, ir.mode, 'ode 模式需要 y\'=f(x,y) 形式的表达式');
  const rhs = raw.includes('=') ? raw.split('=').slice(1).join('=').trim() : raw;
  let compiled;
  try {
    compiled = compileExpr(rhs, 'x', { extraVars: ['y'] });
  } catch (err) {
    const info = sanitizeError(err);
    return errorResult(info.code, ir.mode, info.message);
  }
  const kind = ir.params.odeKind === 'integralCurve' ? 'integralCurve' : 'directionField';
  const xRange = Array.isArray(ir.params.xRange) && ir.params.xRange.length === 2
    ? ir.params.xRange.map(Number)
    : (ir.domain ? ir.domain.x : [-3, 3]);
  if (!Number.isFinite(xRange[0]) || !Number.isFinite(xRange[1]) || xRange[0] >= xRange[1]) {
    return errorResult(MATH_ERRORS.paramRange, ir.mode, 'ODE 求解区间不合法');
  }
  const yRange = Array.isArray(ir.params.yRange) && ir.params.yRange.length === 2
    ? ir.params.yRange.map(Number)
    : [-3, 3];
  const grid = ir.params.grid && typeof ir.params.grid === 'object' ? ir.params.grid : {};
  const xSteps = Math.max(2, Math.min(LIMITS.maxGridSteps, Number(grid.xSteps) || 20));
  const ySteps = Math.max(2, Math.min(LIMITS.maxGridSteps, Number(grid.ySteps) || 20));
  const warnings = [];
  const summary = [];
  const steps = [];
  const layers = [];

  if (kind === 'directionField') {
    const length = Math.min((xRange[1] - xRange[0]) / xSteps, (yRange[1] - yRange[0]) / ySteps) * 0.35;
    for (let i = 0; i <= xSteps; i += 1) {
      const x = xRange[0] + ((xRange[1] - xRange[0]) * i) / xSteps;
      for (let j = 0; j <= ySteps; j += 1) {
        const y = yRange[0] + ((yRange[1] - yRange[0]) * j) / ySteps;
        const slope = evalAtXY(compiled, x, y);
        if (slope === null) continue;
        const angle = Math.atan(slope);
        layers.push({
          id: `vec_${i}_${j}`,
          type: 'vector',
          x: roundSig(x - (length * Math.cos(angle)) / 2),
          y: roundSig(y - (length * Math.sin(angle)) / 2),
          dx: roundSig(length * Math.cos(angle)),
          dy: roundSig(length * Math.sin(angle)),
          style: { stroke: 'curve-a' },
        });
      }
    }
    summary.push(`方向场：在 [${fmt(xRange[0])}, ${fmt(xRange[1])}] × [${fmt(yRange[0])}, ${fmt(yRange[1])}] 上按 ${xSteps}×${ySteps} 网格绘制`);
    steps.push(`每点斜率 m = f(x,y)，箭头方向 θ = atan(m)`);
  } else {
    const initial = ir.params.initial && Number.isFinite(Number(ir.params.initial.x0)) && Number.isFinite(Number(ir.params.initial.y0))
      ? { x0: Number(ir.params.initial.x0), y0: Number(ir.params.initial.y0) }
      : { x0: Math.max(xRange[0], Math.min(0, xRange[1])), y0: 1 };
    const start = Math.max(initial.x0, xRange[0]);
    if (start >= xRange[1]) {
      return errorResult(MATH_ERRORS.paramRange, ir.mode, '初值点必须在求解区间内');
    }
    const count = 200;
    const h = (xRange[1] - start) / count;
    let x = start;
    let y = initial.y0;
    const points = [{ x: roundSig(x), y: roundSig(y) }];
    for (let i = 0; i < count; i += 1) {
      const k1 = evalAtXY(compiled, x, y);
      const k2 = k1 === null ? null : evalAtXY(compiled, x + h / 2, y + (h / 2) * k1);
      const k3 = k2 === null ? null : evalAtXY(compiled, x + h / 2, y + (h / 2) * k2);
      const k4 = k3 === null ? null : evalAtXY(compiled, x + h, y + h * k3);
      if (k1 === null || k2 === null || k3 === null || k4 === null) {
        warnings.push('积分曲线在部分区间接断');
        break;
      }
      y += (h / 6) * (k1 + 2 * k2 + 2 * k3 + k4);
      x += h;
      if (!Number.isFinite(y) || Math.abs(y) > LIMITS.yClip) {
        warnings.push('积分曲线发散，已截断');
        break;
      }
      points.push({ x: roundSig(x), y: roundSig(y) });
    }
    if (points.length > 1) {
      layers.push({
        id: 'curve_solution',
        type: 'curve',
        points,
        label: `y'=${rhs}`,
        style: { stroke: 'curve-b' },
      });
    }
    layers.push({
      id: 'pt_initial',
      type: 'point',
      x: roundSig(initial.x0),
      y: roundSig(initial.y0),
      shape: 'circle',
      label: `\\left(${fmt(initial.x0)},\\,${fmt(initial.y0)}\\right)`,
      style: { stroke: 'point-max' },
    });
    summary.push(`RK4 数值解 y'=${rhs}，初值 (${fmt(initial.x0)}, ${fmt(initial.y0)})`);
    steps.push(`RK4 步数 ${count}，步长 ${fmt(h)}`);
  }

  const viewport = {
    xMin: roundSig(xRange[0]),
    xMax: roundSig(xRange[1]),
    yMin: roundSig(yRange[0]),
    yMax: roundSig(yRange[1]),
    aspect: 'auto',
  };
  const diagram = buildDiagram({
    viewport,
    axes: {
      grid: true,
      xLabel: 'x',
      yLabel: 'y',
      ticks: { x: niceTicks(viewport.xMin, viewport.xMax), y: niceTicks(viewport.yMin, viewport.yMax) },
    },
    layers,
  }, { source: 'solve' });

  return finalizeResult({
    ok: true,
    mode: ir.mode,
    summary,
    steps,
    assumptions: [`求解区间 x ∈ [${fmt(xRange[0])}, ${fmt(xRange[1])}]`],
    ambiguities: ir.ambiguities,
    warnings,
    diagram,
    digits: { default: DIGITS.default, axis: DIGITS.axis },
    approx: true,
    mathSchemaVersion: MATH_SCHEMA_VERSION,
  });
}

function outOfScope(mode, stage) {
  return errorResult(MATH_ERRORS.featureOutOfScope, mode, `「${mode}」计划在 ${stage} 阶段提供`);
}

/** 求解入口：形状规范化 + mode 分派；产品 M2–M4 未实现 mode 返回越界说明。 */
function solveMath(ir, options = {}) {
  let normalized;
  try {
    normalized = normalizeMathIr(ir);
  } catch (err) {
    const info = sanitizeError(err);
    return errorResult(info.code, ir && ir.mode, info.message);
  }
  if (normalized.figure.projection !== '2d') {
    return errorResult(MATH_ERRORS.featureOutOfScope, normalized.mode, '本期仅支持 2D 图示');
  }
  const handlers = {
    function: solveFunction,
    derivative: solveDerivative,
    limit: solveLimit,
    integral: solveIntegral,
    series: solveSeries,
    ode: solveOde,
  };
  const handler = handlers[normalized.mode];
  if (!handler) {
    const stage = normalized.mode === 'region2d' ? 'M2'
      : ['region3d', 'space'].includes(normalized.mode) ? 'M3' : 'M4';
    return outOfScope(normalized.mode, stage);
  }
  try {
    void options;
    return handler(normalized);
  } catch (err) {
    const info = sanitizeError(err);
    return errorResult(info.code, normalized.mode, info.message);
  }
}

module.exports = {
  MATH_SCHEMA_VERSION,
  normalizeMathIr,
  solveMath,
};