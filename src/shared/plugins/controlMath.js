'use strict';
/**
 * 控制系统数值原语：复数、多项式、求根、频响、状态空间、RK4、绕数与结果清洗。
 *
 * 所有函数都是纯函数、确定性（无随机数、无 Date.now），便于单元测试与缓存复现。
 */

const { LIMITS, TOL } = require('./controlConstants.js');

/* ------------------------------- 复数 ------------------------------- */

function c(re, im = 0) {
  return { re, im };
}

function cAdd(a, b) {
  return { re: a.re + b.re, im: a.im + b.im };
}

function cSub(a, b) {
  return { re: a.re - b.re, im: a.im - b.im };
}

function cMul(a, b) {
  return { re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re };
}

function cDiv(a, b) {
  const d = b.re * b.re + b.im * b.im;
  if (!Number.isFinite(d) || d === 0) return { re: 0, im: 0 };
  return { re: (a.re * b.re + a.im * b.im) / d, im: (a.im * b.re - a.re * b.im) / d };
}

function cAbs(a) {
  return Math.hypot(a.re, a.im);
}

function cArg(a) {
  return Math.atan2(a.im, a.re);
}

function cScale(a, k) {
  return { re: a.re * k, im: a.im * k };
}

function toComplex(value) {
  if (typeof value === 'number') return { re: value, im: 0 };
  if (value && Number.isFinite(value.re) && Number.isFinite(value.im)) {
    return { re: value.re, im: value.im };
  }
  return { re: 0, im: 0 };
}

/* ------------------------------ 多项式 ------------------------------ */

function polyTrim(poly) {
  const list = Array.isArray(poly) ? poly.slice() : [];
  if (!list.length) return [0];
  while (list.length > 1 && list[0] === 0) list.shift();
  return list;
}

function polyAdd(p, q) {
  const a = polyTrim(p);
  const b = polyTrim(q);
  const size = Math.max(a.length, b.length);
  const out = new Array(size).fill(0);
  for (let i = 0; i < size; i += 1) {
    out[i] = (a[a.length - size + i] || 0) + (b[b.length - size + i] || 0);
  }
  return polyTrim(out);
}

function polySub(p, q) {
  return polyAdd(p, polyTrim(q).map((coef) => -coef));
}

function polyScale(p, k) {
  return polyTrim(polyTrim(p).map((coef) => coef * k));
}

function polyMul(p, q) {
  const a = polyTrim(p);
  const b = polyTrim(q);
  if ((a.length === 1 && a[0] === 0) || (b.length === 1 && b[0] === 0)) return [0];
  const length = a.length + b.length - 1;
  if (length > LIMITS.maxPolyLen) {
    return null;
  }
  const out = new Array(length).fill(0);
  for (let i = 0; i < a.length; i += 1) {
    for (let j = 0; j < b.length; j += 1) out[i + j] += a[i] * b[j];
  }
  return polyTrim(out);
}

/** Horner 求值，支持实系数 + 复点。 */
function polyEval(poly, point) {
  const z = toComplex(point);
  let re = 0;
  let im = 0;
  const list = polyTrim(poly);
  for (let i = 0; i < list.length; i += 1) {
    const nextRe = re * z.re - im * z.im + list[i];
    const nextIm = re * z.im + im * z.re;
    re = nextRe;
    im = nextIm;
  }
  return { re, im };
}

function polyDerivative(poly) {
  const list = polyTrim(poly);
  const degree = list.length - 1;
  if (degree <= 0) return [0];
  return polyTrim(list.slice(0, degree).map((coef, index) => coef * (degree - index)));
}

function polyDivmod(p, q) {
  const divisor = polyTrim(q);
  let work = polyTrim(p);
  if (divisor.length === 1 && divisor[0] === 0) {
    return { ok: false, code: 'E_SINGULAR', quotient: [0], remainder: work };
  }
  if (work.length < divisor.length) {
    return { ok: true, quotient: [0], remainder: work };
  }
  const quotient = new Array(work.length - divisor.length + 1).fill(0);
  const lead = divisor[0];
  for (let i = 0; i < quotient.length; i += 1) {
    if (work[i] === 0) continue;
    const factor = work[i] / lead;
    quotient[i] = factor;
    for (let j = 0; j < divisor.length; j += 1) work[i + j] -= factor * divisor[j];
  }
  const remainder = polyTrim(work.slice(quotient.length));
  return { ok: true, quotient: polyTrim(quotient), remainder };
}

function monic(poly) {
  const list = polyTrim(poly);
  const leading = list[0];
  if (!Number.isFinite(leading) || Math.abs(leading) < TOL.identity) {
    return { ok: false, code: 'E_SINGULAR', poly: list, leading };
  }
  return { ok: true, poly: list.map((coef) => coef / leading), leading };
}

/* ------------------------------ 求根 ------------------------------ */

function normalizeAngleRad(value) {
  let angle = value;
  while (angle > Math.PI) angle -= 2 * Math.PI;
  while (angle <= -Math.PI) angle += 2 * Math.PI;
  return angle;
}

function clusterMultiplicity(roots) {
  const sorted = roots.slice().sort((a, b) => (a.re - b.re) || (a.im - b.im));
  const clusters = [];
  const scale = Math.max(1, ...sorted.map(cAbs));
  for (const root of sorted) {
    let target = null;
    for (const cluster of clusters) {
      const gap = cAbs(cSub(root, cluster.center)) / scale;
      if (gap < TOL.dupGap * 10) {
        target = cluster;
        break;
      }
    }
    if (target) {
      target.members.push(root);
      target.center = {
        re: target.center.re + (root.re - target.center.re) / target.members.length,
        im: target.center.im + (root.im - target.center.im) / target.members.length,
      };
    } else {
      clusters.push({ center: root, members: [root] });
    }
  }
  const out = [];
  for (const cluster of clusters) {
    for (const member of cluster.members) {
      out.push({ re: member.re, im: member.im, mult: cluster.members.length });
    }
  }
  return out.sort((a, b) => (a.re - b.re) || (a.im - b.im));
}

/**
 * Durand-Kerner + Aberth 修正求全部复根。
 * @param {number[]} poly 降幂系数
 * @param {{strict?:boolean}} options strict=true 时残差超限返回 ok:false（根轨迹 / 阶跃）
 */
function polyRoots(poly, options = {}) {
  const strict = Boolean(options.strict);
  const source = polyTrim(poly);
  if (source.length === 1) {
    return { ok: true, roots: [], degree: 0, maxResidual: 0, approx: false };
  }
  const degree = source.length - 1;
  if (degree > LIMITS.maxOrder) {
    return { ok: false, code: 'E_ORDER_LIMIT', roots: [], degree, maxResidual: null, approx: false };
  }
  const leading = source[0];
  if (!Number.isFinite(leading) || leading === 0) {
    return { ok: false, code: 'E_SINGULAR', roots: [], degree, maxResidual: null, approx: false };
  }
  if (source.some((coef) => !Number.isFinite(coef))) {
    return { ok: false, code: 'E_PARAM_RANGE', roots: [], degree, maxResidual: null, approx: false };
  }
  const a = source.map((coef) => coef / leading);
  if (degree === 1) {
    return {
      ok: true,
      roots: [{ re: -a[1], im: 0, mult: 1 }],
      degree,
      maxResidual: 0,
      approx: false,
    };
  }
  let alpha = 1;
  for (let k = 1; k <= degree; k += 1) {
    const value = Math.abs(a[k]);
    if (value > 0) alpha = Math.max(alpha, value ** (1 / k));
  }
  const scaled = a.map((coef, index) => coef * alpha ** -index);
  const derivative = polyDerivative(scaled);
  let roots = [];
  for (let k = 0; k < degree; k += 1) {
    const angle = (2 * Math.PI * k) / degree + 0.35;
    roots.push({ re: 0.4 * Math.cos(angle), im: 0.4 * Math.sin(angle) });
  }
  for (let iteration = 0; iteration < TOL.rootMaxIter; iteration += 1) {
    let maxDelta = 0;
    const updated = roots.slice();
    for (let k = 0; k < degree; k += 1) {
      const zk = roots[k];
      const pz = polyEval(scaled, zk);
      const dpz = polyEval(derivative, zk);
      let sum = { re: 0, im: 0 };
      for (let j = 0; j < degree; j += 1) {
        if (j === k) continue;
        const diff = cSub(zk, roots[j]);
        if (cAbs(diff) < 1e-14) continue;
        sum = cAdd(sum, cDiv({ re: 1, im: 0 }, diff));
      }
      const denom = cSub(dpz, cMul(pz, sum));
      let delta;
      if (cAbs(denom) < 1e-18) {
        let product = { re: 1, im: 0 };
        for (let j = 0; j < degree; j += 1) {
          if (j !== k) product = cMul(product, cSub(zk, roots[j]));
        }
        delta = cDiv(pz, product);
      } else {
        delta = cDiv(pz, denom);
      }
      updated[k] = cSub(zk, delta);
      maxDelta = Math.max(maxDelta, cAbs(delta));
    }
    roots = updated;
    const reference = Math.max(1, ...roots.map(cAbs));
    if (maxDelta <= TOL.rootConverge * reference) break;
  }
  const norm = Math.sqrt(a.reduce((sum, coef) => sum + coef * coef, 0)) || 1;
  let maxResidual = 0;
  const scaledRoots = roots.map((root) => {
    const s = { re: root.re * alpha, im: root.im * alpha };
    const residual = cAbs(polyEval(a, s)) / norm;
    maxResidual = Math.max(maxResidual, residual);
    const scale = Math.max(1, Math.abs(s.re));
    return {
      re: Math.abs(s.re) < TOL.identity * scale ? 0 : s.re,
      im: Math.abs(s.im) < TOL.identity * scale ? 0 : s.im,
    };
  });
  const withMultiplicity = clusterMultiplicity(scaledRoots);
  if (maxResidual > TOL.root) {
    if (strict) {
      return {
        ok: false,
        code: 'E_ROOT_FAIL',
        roots: withMultiplicity,
        degree,
        maxResidual,
        approx: false,
      };
    }
    return { ok: true, roots: withMultiplicity, degree, maxResidual, approx: true };
  }
  return { ok: true, roots: withMultiplicity, degree, maxResidual, approx: false };
}

function realRoots(poly) {
  const result = polyRoots(poly, { strict: false });
  if (!result.ok) return result;
  return {
    ...result,
    roots: result.roots.filter((root) => Math.abs(root.im) <= TOL.root * Math.max(1, Math.abs(root.re))),
  };
}

/* --------------------------- Padé 与相位 --------------------------- */

/** 一阶 Padé：e^{-τs} ≈ (1 − τs/2)/(1 + τs/2)，按降幂返回。 */
function padeFirst(tau) {
  const value = Number(tau);
  if (!Number.isFinite(value) || value < 0) {
    return { ok: false, code: 'E_DELAY_INVALID', error: '延迟时间必须是非负数' };
  }
  if (value === 0) return { ok: true, num: [1], den: [1], valid: true };
  return { ok: true, num: [-value / 2, 1], den: [value / 2, 1], valid: true };
}

/** 归一化到 (-180, 180]。 */
function wrapToPi180(degrees) {
  if (!Number.isFinite(degrees)) return degrees;
  let angle = degrees % 360;
  if (angle > 180) angle -= 360;
  if (angle <= -180) angle += 360;
  return angle;
}

/** 相位展开，保留主值与展开值。 */
function unwrapPhaseDeg(list) {
  const wrapped = [];
  const unwrapped = [];
  let previous = null;
  let acc = 0;
  (Array.isArray(list) ? list : []).forEach((raw) => {
    const value = Number(raw);
    if (!Number.isFinite(value)) {
      return;
    }
    const current = wrapToPi180(value);
    if (previous === null) {
      acc = current;
    } else {
      acc += wrapToPi180(current - previous);
    }
    previous = current;
    wrapped.push(current);
    unwrapped.push(acc);
  });
  return { unwrapped, wrapped };
}

function degToRad(degrees) {
  return (degrees * Math.PI) / 180;
}

function radToDeg(radians) {
  return (radians * 180) / Math.PI;
}

/* ------------------------------ 频响 ------------------------------ */

/**
 * 计算 G(jω)。
 * @returns {{omega:number, re:number, im:number, mag:number|null, magDb:number|null,
 *            phaseDeg:number|null, phaseWrappedDeg:number|null, singular:boolean, note?:string}}
 */
function evalTfAtJw(tf, omega) {
  const gain = Number(tf && tf.gain);
  const effectiveGain = Number.isFinite(gain) ? gain : 1;
  const delay = Number(tf && tf.delay) || 0;
  const num = polyTrim(tf && tf.num ? tf.num : [0]);
  const den = polyTrim(tf && tf.den ? tf.den : [0]);
  const z = { re: 0, im: omega };
  const n = polyEval(num, z);
  const d = polyEval(den, z);
  const dAbs = cAbs(d);
  if (dAbs <= 1e-300) {
    return {
      omega,
      re: null,
      im: null,
      mag: null,
      magDb: null,
      phaseDeg: null,
      phaseWrappedDeg: null,
      singular: true,
      note: `ω=${omega} 处为极点`,
    };
  }
  let value = cDiv(n, d);
  value = cScale(value, effectiveGain);
  if (delay) {
    const angle = -omega * delay;
    value = {
      re: value.re * Math.cos(angle) - value.im * Math.sin(angle),
      im: value.re * Math.sin(angle) + value.im * Math.cos(angle),
    };
  }
  if (!Number.isFinite(value.re) || !Number.isFinite(value.im)) {
    return {
      omega,
      re: null,
      im: null,
      mag: null,
      magDb: null,
      phaseDeg: null,
      phaseWrappedDeg: null,
      singular: true,
      note: `ω=${omega} 处数值溢出`,
    };
  }
  const mag = cAbs(value);
  const phaseDeg = radToDeg(cArg(value));
  return {
    omega,
    re: value.re,
    im: value.im,
    mag,
    magDb: mag > 0 ? 20 * Math.log10(mag) : null,
    phaseDeg,
    phaseWrappedDeg: wrapToPi180(phaseDeg),
    singular: false,
  };
}

function clipDb(value) {
  if (!Number.isFinite(value)) return null;
  return Math.max(-TOL.dbClip, Math.min(TOL.dbClip, value));
}

/* --------------------------- 状态空间与 RK4 --------------------------- */

function toStateSpace(numInput, denInput) {
  const num = polyTrim(numInput);
  const den = polyTrim(denInput);
  if (den.length === 1) {
    if (!Number.isFinite(den[0]) || Math.abs(den[0]) < TOL.identity) {
      return { ok: false, code: 'E_SINGULAR', error: '分母为零' };
    }
    return {
      ok: true,
      order: 0,
      A: [],
      B: [],
      C: [],
      D: num[0] / den[0],
      denMonic: [1],
      remainder: [0],
      warnings: [],
    };
  }
  if (!Number.isFinite(den[0]) || Math.abs(den[0]) < TOL.identity) {
    return { ok: false, code: 'E_SINGULAR', error: '分母首项为零' };
  }
  const denMonic = den.map((coef) => coef / den[0]);
  const numNormalized = num.map((coef) => coef / den[0]);
  const n = denMonic.length - 1;
  const warnings = [];
  let quotient = [0];
  let remainder = numNormalized;
  if (!(numNormalized.length === 1 && numNormalized[0] === 0) && numNormalized.length >= denMonic.length) {
    const div = polyDivmod(numNormalized, denMonic);
    quotient = div.quotient;
    remainder = div.remainder;
  }
  let D = quotient[quotient.length - 1] || 0;
  if (quotient.length > 1) {
    warnings.push('分子阶数高于分母，含理想微分，物理不可实现');
    D = quotient[quotient.length - 1];
  }
  let remainderTrimmed = polyTrim(remainder);
  if (remainderTrimmed.length > n) remainderTrimmed = remainderTrimmed.slice(remainderTrimmed.length - n);
  const padded = new Array(n).fill(0);
  for (let i = 0; i < remainderTrimmed.length; i += 1) {
    padded[n - remainderTrimmed.length + i] = remainderTrimmed[i];
  }
  const A = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let i = 0; i < n - 1; i += 1) A[i][i + 1] = 1;
  for (let j = 0; j < n; j += 1) A[n - 1][j] = -denMonic[n - j];
  const B = new Array(n).fill(0);
  B[n - 1] = 1;
  return {
    ok: true,
    order: n,
    A,
    B,
    C: padded.slice().reverse(),
    D,
    denMonic,
    remainder: remainderTrimmed,
    warnings,
  };
}

function matrixVector(A, x) {
  const out = new Array(A.length).fill(0);
  for (let i = 0; i < A.length; i += 1) {
    let sum = 0;
    for (let j = 0; j < A[i].length; j += 1) sum += A[i][j] * x[j];
    out[i] = sum;
  }
  return out;
}

function simulateStep(stateSpace, options = {}) {
  const T = Number(options.T);
  let dt = Number(options.dt);
  const u = Number.isFinite(Number(options.u)) ? Number(options.u) : 1;
  if (!Number.isFinite(T) || T <= 0) {
    return { ok: false, code: 'E_PARAM_RANGE', error: '仿真时长必须大于 0' };
  }
  if (!Number.isFinite(dt) || dt <= 0) {
    return { ok: false, code: 'E_PARAM_RANGE', error: '仿真步长必须大于 0' };
  }
  if (!stateSpace || !stateSpace.ok) {
    return { ok: false, code: 'E_SINGULAR', error: '状态空间不可用' };
  }
  const warnings = [];
  const poleResult = polyRoots(stateSpace.denMonic || [1], { strict: false });
  if (poleResult.ok && poleResult.roots.length) {
    const fast = Math.max(...poleResult.roots.map((root) => Math.abs(root.re)));
    if (fast > 0 && dt > 1 / fast / 10) {
      let guard = 0;
      while (dt > 1 / fast / 10 && guard < 6) {
        dt /= 2;
        guard += 1;
      }
      warnings.push('步长过大，已自动减小');
    }
  }
  let steps = Math.floor(T / dt) + 1;
  if (steps > LIMITS.maxStepSamples) {
    return {
      ok: false,
      code: 'E_SAMPLE_LIMIT',
      error: `仿真步数 ${steps} 超过上限 ${LIMITS.maxStepSamples}，请增大步长`,
    };
  }
  if (stateSpace.order === 0) {
    const t = [];
    const y = [];
    for (let i = 0; i < steps; i += 1) {
      t.push(i * dt);
      y.push(stateSpace.D * u);
    }
    return { ok: true, t, y, steps, dt, warnings, order: 0 };
  }
  const { A, B, C, D, order } = stateSpace;
  const output = (x) => {
    let sum = D * u;
    for (let i = 0; i < order; i += 1) sum += C[i] * x[i];
    return sum;
  };
  const derivative = (x) => {
    const out = matrixVector(A, x);
    for (let i = 0; i < order; i += 1) out[i] += B[i] * u;
    return out;
  };
  let x = new Array(order).fill(0);
  const t = [0];
  const y = [output(x)];
  let diverged = false;
  for (let i = 1; i < steps; i += 1) {
    const k1 = derivative(x);
    const x2 = x.map((value, index) => value + 0.5 * dt * k1[index]);
    const k2 = derivative(x2);
    const x3 = x.map((value, index) => value + 0.5 * dt * k2[index]);
    const k3 = derivative(x3);
    const x4 = x.map((value, index) => value + dt * k3[index]);
    const k4 = derivative(x4);
    x = x.map((value, index) => value + (dt / 6) * (k1[index] + 2 * k2[index] + 2 * k3[index] + k4[index]));
    if (x.some((value) => !Number.isFinite(value))) {
      diverged = true;
      break;
    }
    const value = output(x);
    if (!Number.isFinite(value) || Math.abs(value) > 1e6) {
      diverged = true;
      break;
    }
    t.push(i * dt);
    y.push(value);
  }
  if (diverged) warnings.push('系统不稳定或发散，曲线已截断；无稳态值');
  return { ok: true, t, y, steps: t.length, dt, warnings, order, diverged };
}

/* --------------------------- 绕数与清洗 --------------------------- */

function countWinding(points, center = { re: -1, im: 0 }) {
  const list = (Array.isArray(points) ? points : []).filter(
    (point) => point && Number.isFinite(point.re) && Number.isFinite(point.im),
  );
  if (list.length < 3) {
    return { N: 0, totalAngle: 0, uncertain: true, note: '曲线点不足，无法判定绕数' };
  }
  let total = 0;
  let previous = null;
  let first = null;
  for (const point of list) {
    const theta = Math.atan2(point.im - center.im, point.re - center.re);
    if (first === null) first = theta;
    if (previous !== null) total += normalizeAngleRad(theta - previous);
    previous = theta;
  }
  total += normalizeAngleRad(first - previous);
  const raw = -total / (2 * Math.PI);
  const N = Math.round(raw) || 0;
  return {
    N,
    totalAngle: total,
    uncertain: Math.abs(raw - N) > TOL.windingUncertain,
    raw,
  };
}

function finiteOrNull(value) {
  return Number.isFinite(value) ? value : null;
}

function roundSig(value, digits = 4) {
  if (!Number.isFinite(value)) return null;
  if (value === 0) return 0;
  const rounded = Number(value.toPrecision(digits));
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * 递归清洗：非有限 → null，-0 → 0，去控制字符，循环引用替换。
 * @returns {{value:any, invalidPaths:string[]}}
 */
function sanitizeDeep(input) {
  const invalidPaths = [];
  const seen = new WeakSet();
  function walk(value, path) {
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) {
        if (invalidPaths.length < 20) invalidPaths.push(path || '$');
        return null;
      }
      return Object.is(value, -0) ? 0 : value;
    }
    if (typeof value === 'string') {
      return value.replace(/[\u0000-\u001f]/g, '');
    }
    if (value === null || value === undefined) return null;
    if (typeof value !== 'object') return value;
    if (seen.has(value)) return '[circular]';
    seen.add(value);
    if (Array.isArray(value)) {
      const out = value.map((item, index) => walk(item, `${path}[${index}]`));
      seen.delete(value);
      return out;
    }
    const out = {};
    Object.keys(value).forEach((key) => {
      out[key] = walk(value[key], path ? `${path}.${key}` : key);
    });
    seen.delete(value);
    return out;
  }
  return { value: walk(input, ''), invalidPaths };
}

function trySerialize(value) {
  try {
    const text = JSON.stringify(value);
    return { ok: true, text, bytes: Buffer.byteLength(text, 'utf8') };
  } catch (err) {
    return { ok: false, code: 'E_RESULT_UNSERIALIZABLE', error: '结果无法序列化' };
  }
}

/* ------------------------------ 排序 ------------------------------ */

function sortRoots(roots) {
  return roots.slice().sort((a, b) => (a.re - b.re) || (a.im - b.im));
}

module.exports = {
  c,
  cAdd,
  cSub,
  cMul,
  cDiv,
  cAbs,
  cArg,
  cScale,
  toComplex,
  polyTrim,
  polyAdd,
  polySub,
  polyScale,
  polyMul,
  polyEval,
  polyDerivative,
  polyDivmod,
  monic,
  polyRoots,
  realRoots,
  padeFirst,
  wrapToPi180,
  unwrapPhaseDeg,
  degToRad,
  radToDeg,
  evalTfAtJw,
  clipDb,
  toStateSpace,
  simulateStep,
  countWinding,
  finiteOrNull,
  roundSig,
  sanitizeDeep,
  trySerialize,
  sortRoots,
};