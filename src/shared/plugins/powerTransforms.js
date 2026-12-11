'use strict';
/**
 * 电力系统稳态等量变换（纯函数，不依赖 Electron / React）。
 *
 * 三块能力：
 *   1) baseConversion   有名值 ↔ 标幺值（基准值选择）
 *   2) transformerPi    多电压级归算 + 两/三绕组变压器 π 型等值（精确 / 近似）
 *   3) linePi           线路 π 型等值（短 / 中 / 长线修正系数）
 *
 * 调用方必须在用户确认「原题电路图」之后才调用 transform()，原件不会被修改。
 */

/* --------------------------------------------------------- 复数小工具 */
const c = (re = 0, im = 0) => ({ re, im });
const cAdd = (a, b) => c(a.re + b.re, a.im + b.im);
const cSub = (a, b) => c(a.re - b.re, a.im - b.im);
const cScale = (a, k) => c(a.re * k, a.im * k);
const cMul = (a, b) => c(a.re * b.re - a.im * b.im, a.re * b.im + a.im * b.re);
const cDiv = (a, b) => {
  const d = b.re * b.re + b.im * b.im;
  if (!d) return c(0, 0);
  return c((a.re * b.re + a.im * b.im) / d, (a.im * b.re - a.re * b.im) / d);
};
const cAbs = (a) => Math.hypot(a.re, a.im);
const cSqrt = (a) => {
  const r = cAbs(a);
  const sign = a.im < 0 ? -1 : 1;
  return c(Math.sqrt(Math.max(0, (r + a.re) / 2)), sign * Math.sqrt(Math.max(0, (r - a.re) / 2)));
};
const cExp = (a) => {
  const e = Math.exp(a.re);
  return c(e * Math.cos(a.im), e * Math.sin(a.im));
};
const cSinh = (a) => cScale(cSub(cExp(a), cExp(cScale(a, -1))), 0.5);
const cCosh = (a) => cScale(cAdd(cExp(a), cExp(cScale(a, -1))), 0.5);
const cTanh = (a) => cDiv(cSinh(a), cCosh(a));

const num = (value, fallback = 0) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};
const fmt = (value, digits = 4) => (Number.isFinite(value) ? String(Number(value.toFixed(digits))) : '—');
const fmtC = (z, digits = 4) => `${fmt(z.re, digits)}${z.im < -1e-9 ? '−' : '+'}j${fmt(Math.abs(z.im), digits)}`;

/* --------------------------------------------------------- 基准电压 */
// 我国标准电压等级的平均额定电压（kV）
const AVERAGE_KV = {
  0.38: 0.4, 3: 3.15, 6: 6.3, 10: 10.5, 35: 37, 60: 63,
  110: 115, 220: 230, 330: 345, 500: 525, 750: 787,
};

function averageVoltage(kv) {
  const n = num(kv, 0);
  if (n <= 0) return n;
  // 10.5kV 这类已经是平均额定电压，避免再乘 1.05
  if (Object.values(AVERAGE_KV).some((v) => Math.abs(v - n) < 1e-6)) return n;
  return AVERAGE_KV[n] || n * 1.05;
}

function collectLevels(ir) {
  const levels = new Set();
  const baseList = ir?.bases?.uKV;
  if (Array.isArray(baseList)) baseList.forEach((v) => num(v, 0) > 0 && levels.add(num(v)));
  (Array.isArray(ir?.nodes) ? ir.nodes : []).forEach((n) => num(n?.voltageKV, 0) > 0 && levels.add(num(n.voltageKV)));
  (Array.isArray(ir?.elements) ? ir.elements : []).forEach((e) => num(e?.params?.uKV, 0) > 0 && levels.add(num(e.params.uKV)));
  if (!levels.size) [10.5, 35, 110, 220].forEach((v) => levels.add(v));
  return Array.from(levels).sort((a, b) => a - b);
}

function buildBases(ir, options = {}) {
  const S = num(options.SB, num(ir?.bases?.S, 100)) || 100;
  const mode = options.mode === 'exact' ? 'exact' : 'approx';
  const levels = collectLevels(ir);
  const byKV = {};
  levels.forEach((kv) => {
    const U = mode === 'exact' ? kv : averageVoltage(kv);
    byKV[String(kv)] = { U, Z: (U * U) / S };
  });
  return { S, mode, levels, byKV };
}

function baseFor(bases, kv) {
  const key = String(num(kv, 0));
  if (bases.byKV[key]) return { kv: num(key), ...bases.byKV[key] };
  // 兼容 10 / 10.5、35 / 37 这类同级的两种写法
  const fallback = Object.keys(bases.byKV).find((k) => Math.abs(num(k) - num(kv)) < 8);
  if (fallback) return { kv: num(fallback), ...bases.byKV[fallback] };
  const U = bases.mode === 'exact' ? num(kv, 1) : averageVoltage(kv);
  return { kv: num(kv), U, Z: (U * U) / bases.S };
}

/* --------------------------------------------------------- 分步工具 */
function deepClone(value) {
  if (value === null || typeof value !== 'object') return value;
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch {
      // 含不可克隆对象时回退到递归拷贝
    }
  }
  if (Array.isArray(value)) return value.map((item) => deepClone(item));
  const out = {};
  Object.keys(value).forEach((key) => {
    out[key] = deepClone(value[key]);
  });
  return out;
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

/** 参数摘要：同参数稳定，用于断言分步快照未被后续改写 */
function paramDigest(value) {
  let text = '';
  try {
    text = stableStringify(value || []);
  } catch {
    text = '';
  }
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash * 31 + text.charCodeAt(index)) | 0;
  }
  return `${(hash >>> 0).toString(16)}-${text.length.toString(16)}`;
}

function snapshot(ir, highlight, label) {
  // 快照沿用原图坐标，但元件参数已经换成标幺值；
  // circuit 是旧参数的投影，必须丢掉让渲染层按新参数重新生成。
  const { circuit: _stale, ...rest } = ir || {};
  return {
    ...deepClone(rest),
    phase: 'transformed',
    transformVersion: TRANSFORM_VERSION,
    equivalentSymbols: true,
    title: label,
    highlight: Array.isArray(highlight) ? highlight.slice() : [],
    // 冻结这一步的元件参数：transformed 是同一个数组被逐个改写，
    // 不深拷贝的话等最后一步算完，前面每一步的缩略图都会变成"全部变换完成"，
    // 嵌套的 Zpu / Zohm 也会继续共享引用。
    elements: deepClone(ir?.elements || []),
    paramDigest: paramDigest(ir?.elements || []),
    steps: undefined,
    result: undefined,
  };
}

function makeStep(title, detail, formula, value, diagram) {
  return { title, detail, formula, value, diagram };
}

/* --------------------------------------------------------- 1. 标幺值换算 */
function baseConversion(ir, options = {}) {
  const bases = buildBases(ir, options);
  const lines = bases.levels.map((kv) => {
    const b = bases.byKV[String(kv)];
    return `${fmt(kv, 2)} kV 级：U_B=${fmt(b.U, 2)} kV，Z_B=U_B²/S_B=${fmt(b.Z, 4)} Ω`;
  });
  const step = makeStep(
    '选择基准值',
    `功率基准 S_B=${fmt(bases.S, 2)} MVA（${bases.mode === 'exact' ? '精确计算按各级额定电压' : '近似计算按平均额定电压'}）。\n${lines.join('\n')}`,
    'Z_B = U_B² / S_B，  Z_pu = Z_Ω / Z_B = Z_Ω·S_B / U_B²，  S_pu = S / S_B',
    `Z_B = U_B²/${fmt(bases.S, 2)}`,
    snapshot(ir, [], '基准值'),
  );
  return { bases, steps: [step] };
}

/* --------------------------------------------------------- 2. 发电机换算 */
function generatorConversion(element, bases) {
  const p = element.params || {};
  const xd = num(p.Xd, NaN);
  if (!Number.isFinite(xd)) return null;
  const sn = num(p.S, 0) || bases.S;
  const un = num(p.U, 10.5);
  const b = baseFor(bases, un);
  // 教材 2.6.3：近似计算时「所用到的电压均采用平均额定电压」，
  // 有名值与基准值必须用同一个电压，否则会算成 0.15×U_N²/(S_N·U_av²) 这种半精确值。
  const uCalc = bases.mode === 'exact' ? un : b.U;
  const xOhm = (xd * uCalc * uCalc) / sn;
  const xPu = (xd * bases.S * uCalc * uCalc) / (sn * b.U * b.U);
  return {
    xOhm,
    xPu,
    value: `X_d″ = ${fmt(xd, 3)}（自身基准 ${fmt(sn, 2)} MVA / ${fmt(un, 2)} kV）→ ${fmt(xPu, 5)} pu`,
    formula: 'X_pu(new) = X_pu(old)·(S_B/S_N)·(U_N/U_B)²',
    params: { XdOhm: xOhm, XdPu: xPu, baseKV: un, E: 1 },
  };
}

/* --------------------------------------------------------- 3. 变压器 π 型 */
function parseRatio(ratio, fallbackHigh = 0) {
  const raw = ratio;
  const text = String(ratio || '').replace(/\s/g, '');
  const match = /^([\d.]+)\/([\d.]+)$/.exec(text);
  if (!match) return { high: fallbackHigh, low: 0, descending: false, raw };
  const first = num(match[1], fallbackHigh);
  const second = num(match[2], 0);
  return { high: first, low: second, descending: first >= second, raw };
}

/**
 * 变比方向校验：斜杠前的数值默认当作高压侧；
 * 若实际写成「低压/高压」（斜杠前 < 斜杠后），提示并按真实高压侧修正基准。
 */
function validateRatio(element, bases) {
  const p = element?.params || {};
  const ratio = parseRatio(p.ratio, num(p.uKV, 0));
  const warnings = [];
  let high = ratio.high;
  let low = ratio.low;
  let direction = 'normal';
  if (high > 0 && low > high) {
    direction = 'reversed';
    const temp = high;
    high = low;
    low = temp;
  }
  if (!(high > 0)) {
    warnings.push('变压器变比无法识别，已按元件电压等级或缺省 220 kV 计算');
    high = num(p.uKV, 220);
  } else if (direction === 'reversed') {
    warnings.push(`变比「${ratio.raw}」按低压/高压书写，已按高压侧 ${fmt(high, 2)} kV 修正基准`);
  }
  return {
    ratio: { high, low: low > 0 ? low : 0, direction },
    direction,
    warnings,
  };
}

function transformerPi(element, bases, mode = bases.mode) {
  const p = element.params || {};
  const sn = num(p.S, 0);
  const uk = num(p.Uk, NaN);
  if (!sn || !Number.isFinite(uk)) return null;
  const ratioCheck = validateRatio(element, bases);
  const ratio = ratioCheck.ratio;
  const un = ratio.high || num(p.uKV, 220);
  const b = baseFor(bases, un);
  // 教材例 2-6：X_T = U_k%·U_av²/(100·S_N)，近似计算里分子分母都用平均额定电压。
  const uCalc = mode === 'exact' ? un : b.U;

  const zOhm = (uk / 100) * (uCalc * uCalc) / sn;
  const pk = num(p.Pk, 0); // kW
  const rOhm = pk > 0 ? (pk / 1000) * (uCalc * uCalc) / (sn * sn) : 0;
  const xOhm = Math.sqrt(Math.max(0, zOhm * zOhm - rOhm * rOhm));
  const zPu = cDiv(c(rOhm, xOhm), c(b.Z, 0));

  // 励磁支路（精确模型保留；近似模型按题设忽略）
  const p0 = num(p.P0, 0); // kW
  const i0 = num(p.I0, 0); // %
  const gPu = mode === 'exact' && p0 ? p0 / 1000 / bases.S : 0;
  const bPu = mode === 'exact' && i0 ? (i0 / 100) * sn / bases.S : 0;

  const value = `Z_T = ${fmt(zOhm, 4)} Ω（R≈${fmt(rOhm, 4)}, X≈${fmt(xOhm, 4)}）→ ${fmtC(zPu, 5)} pu；`
    + `Y_T = ${fmt(gPu, 6)} − j${fmt(bPu, 6)} pu（${mode === 'exact' ? '精确模型保留励磁支路' : '近似模型忽略励磁支路'}）`;
  return {
    zOhm, rOhm, xOhm, zPu, gPu, bPu,
    ratio: ratio.low ? `${fmt(ratio.high, 2)}/${fmt(ratio.low, 2)}` : '',
    ratioDirection: ratioCheck.direction,
    warnings: ratioCheck.warnings,
    value,
    formula: 'Z_T = (U_k%/100)·U_N²/S_N；  Z_T,pu = Z_T·S_B/U_B²；  G_T = P_0/S_B，B_T = (I_0%/100)·S_N/S_B',
    params: { Zohm: zOhm, Rohm: rOhm, Xohm: xOhm, Zpu: { re: zPu.re, im: zPu.im }, Gpu: gPu, Bpu: bPu, model: mode },
  };
}

function transformer3Pi(element, bases) {
  const p = element.params || {};
  const uk = [num(p.Uk12, NaN), num(p.Uk13, NaN), num(p.Uk23, NaN)];
  if (uk.some((v) => !Number.isFinite(v))) return null;
  const un = num(p.uKV, 220);
  const sn = num(p.S, 0) || bases.S;
  const s12 = num(p.S12, sn);
  const s13 = num(p.S13, sn);
  const s23 = num(p.S23, sn);
  const b = baseFor(bases, un);
  const uCalc = bases.mode === 'exact' ? un : b.U;
  const zPair = [
    (uk[0] / 100) * (uCalc * uCalc) / (s12 || sn),
    (uk[1] / 100) * (uCalc * uCalc) / (s13 || sn),
    (uk[2] / 100) * (uCalc * uCalc) / (s23 || sn),
  ];
  const z = [
    0.5 * (zPair[0] + zPair[1] - zPair[2]),
    0.5 * (zPair[0] + zPair[2] - zPair[1]),
    0.5 * (zPair[1] + zPair[2] - zPair[0]),
  ];
  const zPu = z.map((v) => v / b.Z);
  const warnings = [];
  const negativeIndex = z.findIndex((v) => v <= 0);
  if (negativeIndex >= 0) {
    warnings.push(
      `三绕组短路电压组合不满足三角不等式：Z${negativeIndex + 1}=${fmt(z[negativeIndex], 4)} Ω ≤ 0（非物理阻抗）。`
      + `请核对 Uk12=${fmt(num(p.Uk12, 0), 3)}%、Uk13=${fmt(num(p.Uk13, 0), 3)}%、Uk23=${fmt(num(p.Uk23, 0), 3)}% 与各侧容量；`
      + `Z12=${fmt(zPair[0], 4)} Ω、Z13=${fmt(zPair[1], 4)} Ω、Z23=${fmt(zPair[2], 4)} Ω。`,
    );
  }
  return {
    zOhm: z,
    zPu,
    zPair,
    warnings,
    value: `三绕组星形等值：Z₁=${fmt(z[0], 4)} Ω，Z₂=${fmt(z[1], 4)} Ω，Z₃=${fmt(z[2], 4)} Ω；标幺 ${zPu.map((v) => fmt(v, 5)).join(' / ')}`,
    formula: 'Z₁=(Z₁₂+Z₁₃−Z₂₃)/2，Z₂=(Z₁₂+Z₂₃−Z₁₃)/2，Z₃=(Z₁₃+Z₂₃−Z₁₂)/2',
    params: { Z1ohm: z[0], Z2ohm: z[1], Z3ohm: z[2], Z1pu: zPu[0], Z2pu: zPu[1], Z3pu: zPu[2], model: 'star' },
  };
}

/* --------------------------------------------------------- 4. 线路 π 型 */
function linePi(element, bases) {
  const p = element.params || {};
  const lengthRaw = p.length;
  const l = Number(lengthRaw);
  if (!Number.isFinite(l) || l <= 0) {
    return { invalid: true, errors: [`线路长度必须为正数（当前：${lengthRaw ?? '空'}）`] };
  }
  const rPer = num(p.r, 0);
  const xPer = num(p.x, 0);
  const bPer = num(p.b, 0);
  const gPer = num(p.g, 0);
  const zPer = c(rPer, xPer); // Ω/km
  const yPer = c(gPer, bPer); // S/km
  const z = cScale(zPer, l);
  const y = cScale(yPer, l);
  let kind = 'short';
  let kZ = c(1, 0);
  let kY = c(1, 0);
  let zFinal = z;
  let yFinal = c(0, 0);
  const warnings = [];

  if (l >= 80 && l <= 300) {
    kind = 'medium';
    yFinal = y;
  } else if (l > 300) {
    kind = 'long';
    if (cAbs(yPer) > 1e-12) {
      const gamma = cSqrt(cMul(zPer, yPer));
      const gl = cScale(gamma, l);
      if (cAbs(gl) > 1e-12) {
        kZ = cDiv(cSinh(gl), gl);
        kY = cDiv(cTanh(cScale(gl, 0.5)), cScale(gl, 0.5));
        zFinal = cMul(z, kZ);
        yFinal = cMul(y, kY);
      }
    } else {
      warnings.push('长线路缺少电纳 b，无法计算分布参数修正系数，已按 k_Z = k_Y = 1 处理');
    }
    const finite = (value) => Number.isFinite(value.re) && Number.isFinite(value.im);
    if (!finite(kZ) || !finite(kY) || !finite(zFinal) || !finite(yFinal) || kZ.re < 0 || kY.re < 0) {
      kZ = c(1, 0);
      kY = c(1, 0);
      zFinal = z;
      yFinal = y;
      warnings.push('长线路修正系数计算结果异常（非有限或为负），已回退为 k_Z = k_Y = 1');
    }
  }

  const b = baseFor(bases, p.uKV);
  const zPu = cDiv(zFinal, c(b.Z, 0));
  const yPu = cMul(yFinal, c(b.Z, 0));
  const kindLabel = { short: '短线路（忽略电纳）', medium: '中距离线路 π 型', long: '长线路 π 型（分布参数修正）' }[kind];
  const correction = kind === 'long'
    ? `；k_Z=${fmtC(kZ, 4)}，k_Y=${fmtC(kY, 4)}`
    : '';
  return {
    kind,
    zOhm: zFinal,
    yOhm: yFinal,
    zPu,
    yPu,
    warnings,
    value: `${kindLabel}：Z=${fmtC(zFinal, 4)} Ω → ${fmtC(zPu, 5)} pu，Y=${fmtC(yFinal, 6)} S → ${fmtC(yPu, 6)} pu${correction}`,
    formula: kind === 'long'
      ? 'γ=√((r+jx)(g+jb))，k_Z=sinh(γl)/(γl)，k_Y=tanh(γl/2)/(γl/2)，Z′=k_Z·Z，Y′=k_Y·Y'
      : 'Z=(r+jx)l，Y=(g+jb)l，Z_pu=Z·S_B/U_B²，Y_pu=Y·U_B²/S_B',
    params: {
      Zohm: { re: zFinal.re, im: zFinal.im },
      Yohm: { re: yFinal.re, im: yFinal.im },
      Zpu: { re: zPu.re, im: zPu.im },
      Ypu: { re: yPu.re, im: yPu.im },
      model: kind,
      kZ: { re: kZ.re, im: kZ.im },
      kY: { re: kY.re, im: kY.im },
    },
  };
}

/* --------------------------------------------------------- 主入口 */
// 2：近似计算统一按平均额定电压（X_T=U_k%·U_av²/(100·S_N)）；
//    等值图改用等值电路符号（电压源+电抗 / Z_T+Y_T / Z_L+Y/2），旧缓存必须失效。
const TRANSFORM_VERSION = 2;

function transform(ir, options = {}) {
  if (!ir || ir.kind !== 'powerSystem') {
    return { ok: false, errors: ['只有 powerSystem 原题图才能做等量变换'] };
  }
  const { bases, steps } = baseConversion(ir, options);
  const assumptions = [
    `功率基准 S_B=${fmt(bases.S, 2)} MVA；${bases.mode === 'exact' ? '精确计算按额定电压并保留变压器变比' : '近似计算按平均额定电压，变比归入基准'}`,
  ];
  const elements = Array.isArray(ir.elements) ? ir.elements : [];
  const transformed = elements.map((element) => ({ ...element, params: { ...(element.params || {}) } }));
  const changed = [];
  const warnings = [];
  const errors = [];

  transformed.forEach((element) => {
    const type = String(element.type || '');
    let out = null;
    if (type === 'generator') out = generatorConversion(element, bases);
    else if (type === 'transformer2' || type === 'autotransformer') out = transformerPi(element, bases);
    else if (type === 'transformer3') out = transformer3Pi(element, bases);
    else if (type === 'line') out = linePi(element, bases);
    if (out?.invalid) {
      errors.push(`${element.label || element.id}：${(out.errors || []).join('；')}`);
      return;
    }
    if (!out) return;
    (out.warnings || []).forEach((message) => {
      warnings.push(`${element.label || element.id}：${message}`);
    });
    element.params = { ...element.params, ...out.params, transformed: true };
    changed.push(element.id);
    steps.push(makeStep(
      `${element.label || element.id} · ${type}`,
      out.value,
      out.formula,
      out.value,
      snapshot({ ...ir, elements: transformed }, [element.id], `${element.label || element.id} 等值`),
    ));
  });

  if (!changed.length) assumptions.push('没有识别到可做等量变换的元件参数，请先在画布上校对元件并补齐参数。');
  // 参数方向/长线路修正等问题要让用户看到，复用现有 assumptions 展示通道。
  warnings.forEach((message) => assumptions.push(message));
  const { circuit: _staleCircuit, ...irRest } = ir || {};
  const transformedIr = {
    ...irRest,
    kind: 'powerSystem',
    phase: 'transformed',
    transformVersion: TRANSFORM_VERSION,
    // 渲染层据此把原图符号换成等值电路符号；旧缓存没有这个标记，载入时作废重算。
    equivalentSymbols: true,
    parentId: ir.id || options.originalId || null,
    bases: { ...ir.bases, S: bases.S },
    mode: bases.mode,
    elements: transformed,
    highlight: changed,
    steps: undefined,
  };
  return {
    ok: true,
    transformedIr,
    summary: [
      `基准功率 S_B = ${fmt(bases.S, 2)} MVA`,
      `计算方式：${bases.mode === 'exact' ? '精确计算' : '近似计算'}`,
      `已完成 ${changed.length} 个元件的等量变换`,
      `各级基准：${bases.levels.map((kv) => `${fmt(kv, 1)}kV→${fmt(bases.byKV[String(kv)].Z, 3)}Ω`).join('，')}`,
    ],
    steps,
    assumptions,
    warnings,
    errors,
    notice: '所有数值由本地代码计算；AI 讲解只能引用这些结果。',
    base: { S: bases.S, mode: bases.mode, levels: bases.levels, byKV: bases.byKV },
  };
}

module.exports = {
  TRANSFORM_VERSION,
  transform,
  baseConversion,
  generatorConversion,
  transformerPi,
  transformer3Pi,
  linePi,
  parseRatio,
  validateRatio,
  paramDigest,
  buildBases,
  baseFor,
  averageVoltage,
  collectLevels,
  c, cAdd, cSub, cMul, cDiv, cSqrt, cSinh, cCosh, cTanh,
};
