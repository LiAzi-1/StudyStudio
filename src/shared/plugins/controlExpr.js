'use strict';
/**
 * 控制系统的增益 / 传递函数表达式解析与有理函数运算。
 *
 * 支持写法：
 *   10、K、K₁、s、1/s、1/(s+1)、(s+1)/(s^2+3s+2)、2*s、K/(s(s+1))
 *   （乘号可省略：2s、3s^2）
 *
 * 返回的有理函数一律是降幂系数数组：{ num: number[], den: number[] }。
 * 未赋值的符号（如 K）默认按 1 参与计算，并在 unboundSymbols 中记录，供界面标注。
 */

const { LIMITS, TOL } = require('./controlConstants.js');

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function trimPoly(poly) {
  const list = Array.isArray(poly) ? poly.slice() : [];
  if (!list.length) return [0];
  while (list.length > 1 && list[0] === 0) list.shift();
  return list;
}

function polyLengthSafe(length) {
  return length <= LIMITS.maxPolyLen;
}

function polyMul(a, b) {
  const left = trimPoly(a);
  const right = trimPoly(b);
  if (left.length === 1 && left[0] === 0) return [0];
  if (right.length === 1 && right[0] === 0) return [0];
  const out = new Array(left.length + right.length - 1).fill(0);
  for (let i = 0; i < left.length; i += 1) {
    for (let j = 0; j < right.length; j += 1) {
      out[i + j] += left[i] * right[j];
    }
  }
  return trimPoly(out);
}

function polyAdd(a, b) {
  const left = trimPoly(a);
  const right = trimPoly(b);
  const size = Math.max(left.length, right.length);
  const out = new Array(size).fill(0);
  for (let i = 0; i < size; i += 1) {
    const l = left[left.length - size + i] ?? 0;
    const r = right[right.length - size + i] ?? 0;
    out[i] = l + r;
  }
  return trimPoly(out);
}

function polySub(a, b) {
  return polyAdd(a, polyScale(b, -1));
}

function polyScale(poly, factor) {
  return trimPoly(trimPoly(poly).map((coef) => coef * factor));
}

function isZeroPoly(poly) {
  const list = trimPoly(poly);
  return list.length === 1 && Math.abs(list[0]) < Number.EPSILON;
}

function normalizeRational(num, den) {
  return { num: trimPoly(num), den: trimPoly(den) };
}

function rationalAdd(a, b) {
  const num = polyAdd(polyMul(a.num, b.den), polyMul(b.num, a.den));
  const den = polyMul(a.den, b.den);
  return normalizeRational(num, den);
}

function rationalSub(a, b) {
  const num = polySub(polyMul(a.num, b.den), polyMul(b.num, a.den));
  const den = polyMul(a.den, b.den);
  return normalizeRational(num, den);
}

function rationalMul(a, b) {
  return normalizeRational(polyMul(a.num, b.num), polyMul(a.den, b.den));
}

function rationalDiv(a, b) {
  return normalizeRational(polyMul(a.num, b.den), polyMul(a.den, b.num));
}

class ParseError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function tokenize(text) {
  const source = String(text ?? '')
    .replace(/\s+/g, '')
    .replace(/[×·]/g, '*')
    .replace(/[÷]/g, '/')
    .replace(/[−–—]/g, '-')
    .replace(/[（]/g, '(')
    .replace(/[）]/g, ')');
  const tokens = [];
  let index = 0;
  while (index < source.length) {
    const ch = source[index];
    if (/[0-9.]/.test(ch)) {
      let value = ch;
      index += 1;
      while (index < source.length && /[0-9.]/.test(source[index])) {
        value += source[index];
        index += 1;
      }
      if (index < source.length && (source[index] === 'e' || source[index] === 'E')) {
        let exp = source[index];
        index += 1;
        if (source[index] === '+' || source[index] === '-') {
          exp += source[index];
          index += 1;
        }
        while (index < source.length && /[0-9]/.test(source[index])) {
          exp += source[index];
          index += 1;
        }
        value += exp;
      }
      const number = Number(value);
      if (!Number.isFinite(number)) throw new ParseError('E_PARAM_RANGE', `无法识别数值「${value}」`);
      tokens.push({ type: 'number', value: number });
      continue;
    }
    if (/[A-Za-z_\u4e00-\u9fa5]/.test(ch)) {
      let name = ch;
      index += 1;
      while (index < source.length && /[A-Za-z0-9_\u2080-\u209c\u4e00-\u9fa5]/.test(source[index])) {
        name += source[index];
        index += 1;
      }
      tokens.push({ type: 'ident', value: name });
      continue;
    }
    if ('+-*/^()'.includes(ch)) {
      tokens.push({ type: ch });
      index += 1;
      continue;
    }
    throw new ParseError('E_PARAM_RANGE', `无法识别的字符「${ch}」`);
  }
  return tokens;
}

function isImplicitMultiply(prev, next) {
  if (!prev || !next) return false;
  const leftValue = prev.type === 'number' || prev.type === 'ident' || prev.type === ')';
  const rightValue =
    next.type === 'number' || next.type === 'ident' || next.type === '(';
  return leftValue && rightValue;
}

function insertImplicitMultiply(tokens) {
  const out = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const current = tokens[i];
    if (i > 0 && isImplicitMultiply(tokens[i - 1], current)) out.push({ type: '*' });
    out.push(current);
  }
  return out;
}

function createParser(tokens, context) {
  let index = 0;

  const peek = () => tokens[index];
  const next = () => tokens[index++];
  const expect = (type) => {
    const token = tokens[index];
    if (!token || token.type !== type) {
      throw new ParseError('E_PARAM_RANGE', `表达式在「${type}」处不完整`);
    }
    index += 1;
    return token;
  };

  function parseExpression() {
    let left = parseTerm();
    while (peek() && (peek().type === '+' || peek().type === '-')) {
      const op = next().type;
      const right = parseTerm();
      left = op === '+' ? rationalAdd(left, right) : rationalSub(left, right);
    }
    return left;
  }

  function parseTerm() {
    let left = parseUnary();
    while (peek() && (peek().type === '*' || peek().type === '/')) {
      const op = next().type;
      const right = parseUnary();
      left = op === '*' ? rationalMul(left, right) : rationalDiv(left, right);
      if (!polyLengthSafe(left.num.length + left.den.length)) {
        throw new ParseError('E_ORDER_LIMIT', '表达式阶数过高');
      }
    }
    return left;
  }

  function parseUnary() {
    if (peek() && (peek().type === '+' || peek().type === '-')) {
      const sign = next().type;
      const value = parseUnary();
      return sign === '-' ? normalizeRational(polyScale(value.num, -1), value.den) : value;
    }
    return parsePower();
  }

  function parsePower() {
    const base = parsePrimary();
    if (peek() && peek().type === '^') {
      next();
      let sign = 1;
      if (peek() && peek().type === '-') {
        next();
        sign = -1;
      } else if (peek() && peek().type === '+') {
        next();
      }
      const exponentToken = expect('number');
      const exponent = Math.round(exponentToken.value) * sign;
      if (!Number.isInteger(exponent) || Math.abs(exponent) > 10) {
        throw new ParseError('E_ORDER_LIMIT', '幂次必须是 -10 到 10 的整数');
      }
      return powRational(base, exponent);
    }
    return base;
  }

  function parsePrimary() {
    const token = peek();
    if (!token) throw new ParseError('E_PARAM_RANGE', '表达式为空');
    if (token.type === '(') {
      next();
      const value = parseExpression();
      expect(')');
      return value;
    }
    if (token.type === 'number') {
      next();
      return { num: [token.value], den: [1] };
    }
    if (token.type === 'ident') {
      next();
      return resolveIdentifier(token.value);
    }
    throw new ParseError('E_PARAM_RANGE', `表达式在「${token.type}」处不合法`);
  }

  function resolveIdentifier(name) {
    const raw = String(name || '');
    if (raw === 's' || raw === 'S' || raw === 'p') {
      return { num: [1, 0], den: [1] };
    }
    if (raw === 'j' || raw === 'i') {
      return { num: [0, 1], den: [1] };
    }
    const symbols = context.symbols || {};
    const has = Object.prototype.hasOwnProperty.call(symbols, raw);
    const value = has ? Number(symbols[raw]) : 1;
    if (!isFiniteNumber(value)) {
      throw new ParseError('E_PARAM_RANGE', `符号「${raw}」的取值不是有限数`);
    }
    if (!has) context.unbound.add(raw);
    return { num: [value], den: [1] };
  }

  function powRational(base, exponent) {
    if (exponent === 0) return { num: [1], den: [1] };
    const positive = Math.abs(exponent);
    let result = { num: [1], den: [1] };
    for (let i = 0; i < positive; i += 1) {
      result = rationalMul(result, base);
    }
    return exponent > 0 ? result : rationalDiv({ num: [1], den: [1] }, result);
  }

  const value = parseExpression();
  if (index < tokens.length) {
    throw new ParseError('E_PARAM_RANGE', '表达式存在多余字符');
  }
  return value;
}

/**
 * 解析增益 / 传递函数表达式。
 * @returns {{ok:true, tf:{gain:number,num:number[],den:number[]}, unboundSymbols:string[]} |
 *          {ok:false, code:string, error:string}}
 */
function parseGain(text, options = {}) {
  const raw = text === undefined || text === null ? '1' : String(text).trim();
  if (!raw) return { ok: true, tf: { gain: 1, num: [1], den: [1] }, unboundSymbols: [] };
  if (raw.length > LIMITS.maxGainText) {
    return { ok: false, code: 'E_PARAM_RANGE', error: `增益表达式超过 ${LIMITS.maxGainText} 个字符` };
  }
  const unbound = new Set();
  try {
    const tokens = insertImplicitMultiply(tokenize(raw));
    const rational = createParser(tokens, { symbols: options.symbols || {}, unbound });
    if (isZeroPoly(rational.den)) {
      return { ok: false, code: 'E_SINGULAR', error: '表达式的分母为零' };
    }
    if (!polyLengthSafe(Math.max(rational.num.length, rational.den.length))) {
      return { ok: false, code: 'E_ORDER_LIMIT', error: '表达式阶数超过上限' };
    }
    return {
      ok: true,
      tf: { gain: 1, num: trimPoly(rational.num), den: trimPoly(rational.den) },
      unboundSymbols: Array.from(unbound),
    };
  } catch (err) {
    return {
      ok: false,
      code: err && err.code ? err.code : 'E_PARAM_RANGE',
      error: err && err.message ? err.message : '无法解析增益表达式',
    };
  }
}

/** 解析多项式文本或数组，返回 {ok, poly}。 */
function parsePolyExpr(text) {
  if (Array.isArray(text)) {
    const poly = text.map((item) => Number(item));
    if (poly.some((item) => !Number.isFinite(item))) {
      return { ok: false, code: 'E_PARAM_RANGE', error: '系数数组含非有限数' };
    }
    return { ok: true, poly: trimPoly(poly) };
  }
  const parsed = parseGain(text);
  if (!parsed.ok) return parsed;
  if (!(parsed.tf.den.length === 1 && Math.abs(parsed.tf.den[0] - 1) < TOL.identity)) {
    return { ok: false, code: 'E_PARAM_RANGE', error: '需要多项式而不是分式' };
  }
  return { ok: true, poly: parsed.tf.num };
}

/** 有理函数乘法，保持 num/den 降幂。 */
function tfMul(a, b) {
  return normalizeRational(polyMul(a.num, b.num), polyMul(a.den, b.den));
}

/** 有理函数加法。 */
function tfAdd(a, b) {
  return rationalAdd(a, b);
}

/** 有理函数减法。 */
function tfSub(a, b) {
  return rationalSub(a, b);
}

/** 有理函数除法。 */
function tfDiv(a, b) {
  return rationalDiv(a, b);
}

function tfScale(tf, factor) {
  return normalizeRational(polyScale(tf.num, factor), tf.den);
}

function tfNormalize(tf) {
  const num = trimPoly(tf.num);
  const den = trimPoly(tf.den);
  const lead = den[0];
  if (!isFiniteNumber(lead) || Math.abs(lead) < TOL.identity) {
    return { num, den, ok: false, reason: '分母首项为零' };
  }
  return {
    ok: true,
    num: num.map((coef) => coef / lead),
    den: den.map((coef) => coef / lead),
  };
}

function tfIsZero(tf) {
  return isZeroPoly(tf.num);
}

function formatCoef(value) {
  if (!Number.isFinite(value)) return '?';
  const rounded = Number(value.toPrecision(6));
  return String(rounded);
}

function formatPoly(poly) {
  const list = trimPoly(poly);
  const degree = list.length - 1;
  const parts = [];
  list.forEach((coef, index) => {
    if (Math.abs(coef) < Number.EPSILON) return;
    const power = degree - index;
    const sign = coef < 0 ? '-' : parts.length ? '+' : '';
    const abs = Math.abs(coef);
    const coefText = power > 0 && Math.abs(abs - 1) < TOL.identity ? '' : formatCoef(abs);
    const powerText = power === 0 ? '' : power === 1 ? 's' : `s^${power}`;
    parts.push(`${sign}${coefText}${powerText}`);
  });
  return parts.length ? parts.join('') : '0';
}

function tfToString(tf) {
  const num = trimPoly(tf.num);
  const den = trimPoly(tf.den);
  if (den.length === 1 && Math.abs(den[0] - 1) < TOL.identity) return formatPoly(num);
  return `(${formatPoly(num)})/(${formatPoly(den)})`;
}

module.exports = {
  trimPoly,
  polyAdd,
  polySub,
  polyMul,
  polyScale,
  isZeroPoly,
  normalizeRational,
  rationalAdd,
  rationalSub,
  rationalMul,
  rationalDiv,
  parseGain,
  parsePolyExpr,
  tfMul,
  tfAdd,
  tfSub,
  tfDiv,
  tfScale,
  tfNormalize,
  tfIsZero,
  tfToString,
  formatPoly,
};