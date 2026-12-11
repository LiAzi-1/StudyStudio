'use strict';
/**
 * 表达式的解析、安全求值与定义域推导。
 *
 * 安全策略：mathjs 只负责语法树，节点类型与函数名都走白名单，
 * 禁止赋值、属性访问、import、eval 与任意函数调用，避免注入。
 */

const math = require('mathjs');
const { LIMITS, TOL, MATH_ERRORS } = require('./mathConstants.js');

const ALLOWED_NODE_TYPES = new Set([
  'ConstantNode',
  'SymbolNode',
  'OperatorNode',
  'ParenthesisNode',
  'FunctionNode',
]);

const ALLOWED_OPERATORS = new Set([
  'add', 'subtract', 'multiply', 'divide', 'pow', 'mod', 'unaryMinus', 'unaryPlus',
]);

const ALLOWED_FUNCTIONS = new Set([
  'sin', 'cos', 'tan', 'asin', 'acos', 'atan',
  'sinh', 'cosh', 'tanh', 'exp', 'log', 'log10',
  'sqrt', 'cbrt', 'abs', 'sign', 'floor', 'ceil', 'round',
  'min', 'max', 'pow',
]);

const ALLOWED_CONSTANTS = new Set(['e', 'pi']);

function fail(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

function parseErrorDetail(err) {
  const raw = String((err && err.message) || err || '表达式解析失败');
  const charMatch = /char(?:acter)?\s*(\d+)/i.exec(raw);
  if (charMatch) return `第 ${charMatch[1]} 个字符附近：${raw}`;
  return raw;
}

function parseExpr(expr) {
  const text = String(expr === undefined || expr === null ? '' : expr).trim();
  if (!text) throw fail(MATH_ERRORS.exprParse, '表达式为空');
  try {
    return math.parse(text);
  } catch (err) {
    throw fail(MATH_ERRORS.exprParse, parseErrorDetail(err));
  }
}

function astDepth(node) {
  let max = 0;
  const walk = (current, depth) => {
    max = Math.max(max, depth);
    if (!current || typeof current !== 'object') return;
    if (typeof current.forEach === 'function') {
      current.forEach((child) => walk(child, depth + 1));
    }
  };
  walk(node, 1);
  return max;
}

/** 长度与语法树深度预算，超限直接拒绝，避免拖垮求值。 */
function checkExprBudget(expr) {
  const text = String(expr === undefined || expr === null ? '' : expr).trim();
  if (text.length > LIMITS.maxExprChars) {
    throw fail(MATH_ERRORS.paramRange, `表达式长度不能超过 ${LIMITS.maxExprChars} 字符`);
  }
  const node = parseExpr(text);
  const depth = astDepth(node);
  if (depth > LIMITS.maxAstDepth) {
    throw fail(MATH_ERRORS.paramRange, `表达式嵌套深度不能超过 ${LIMITS.maxAstDepth}`);
  }
  return { node, depth };
}

function assertSafeAst(node, allowedSymbols) {
  node.traverse((child) => {
    if (!ALLOWED_NODE_TYPES.has(child.type)) {
      throw fail(MATH_ERRORS.exprParse, `不支持的语法结构：${child.type}`);
    }
    if (child.type === 'SymbolNode') {
      if (!allowedSymbols.has(child.name)) {
        throw fail(MATH_ERRORS.exprParse, `不支持的符号：${child.name}`);
      }
      return;
    }
    if (child.type === 'FunctionNode') {
      const name = child.fn && child.fn.name;
      if (!ALLOWED_FUNCTIONS.has(name)) {
        throw fail(MATH_ERRORS.exprParse, `不支持的函数：${name || '未知'}`);
      }
      return;
    }
    if (child.type === 'OperatorNode' && !ALLOWED_OPERATORS.has(child.fn)) {
      throw fail(MATH_ERRORS.exprParse, `不支持的运算符：${child.fn}`);
    }
  });
  return node;
}

function exprSymbols(node) {
  const names = new Set();
  node.traverse((child) => {
    if (child.type === 'SymbolNode') names.add(child.name);
  });
  return names;
}

/** 解析 + 白名单校验 + 编译；extraVars 用于 ODE 的 y。 */
function compileExpr(expr, varName = 'x', options = {}) {
  const variable = String(varName || 'x').trim() || 'x';
  const extraVars = Array.isArray(options.extraVars) ? options.extraVars.map(String) : [];
  const { node } = checkExprBudget(expr);
  const allowed = new Set([variable, ...extraVars, ...ALLOWED_CONSTANTS, ...ALLOWED_FUNCTIONS]);
  assertSafeAst(node, allowed);
  const symbols = exprSymbols(node);
  if (extraVars.length === 0 && symbols.has('i')) {
    throw fail(MATH_ERRORS.complexResult, '表达式包含虚数单位 i，实函数图示不支持');
  }
  const compiled = node.compile();
  return {
    expr: String(expr).trim(),
    varName: variable,
    extraVars,
    node,
    compiled,
    symbols: Array.from(symbols),
  };
}

function toRealNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value && typeof value === 'object' && typeof value.re === 'number' && typeof value.im === 'number') {
    if (Math.abs(value.im) < 1e-12) return Number.isFinite(value.re) ? value.re : null;
    return null;
  }
  if (value && typeof value === 'object' && typeof value.valueOf === 'function') {
    const raw = value.valueOf();
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  }
  return null;
}

function evalAt(compiled, x) {
  try {
    const scope = { [compiled.varName]: Number(x) };
    for (const name of compiled.extraVars) {
      if (name !== compiled.varName) scope[name] = undefined;
    }
    return toRealNumber(compiled.compiled.evaluate(scope));
  } catch (_) {
    return null;
  }
}

function evalAtXY(compiled, x, y) {
  try {
    return toRealNumber(compiled.compiled.evaluate({ [compiled.varName]: Number(x), y: Number(y) }));
  } catch (_) {
    return null;
  }
}

function expandBoundary(compiled, from, toward, validInside) {
  const dir = toward < from ? -1 : 1;
  let inside = from;
  let outside = toward;
  for (let i = 0; i < 60; i += 1) {
    const mid = (inside + outside) / 2;
    const value = evalAt(compiled, mid);
    const valid = value !== null && Math.abs(value) <= LIMITS.yClip;
    if (valid === validInside) inside = mid;
    else outside = mid;
    if (Math.abs(outside - inside) < 1e-10) break;
  }
  return inside;
}

/**
 * 数值探测推导定义域：默认在 [-10,10] 扫描，返回最大有效区间与内部空洞。
 * 静态精确推导（分母/根号/对数约束）留给后续阶段，M1 先保证可用与可解释。
 */
function inferDomain(compiled, options = {}) {
  const range = Array.isArray(options.range) && options.range.length === 2
    ? [Number(options.range[0]), Number(options.range[1])]
    : [-10, 10];
  const [a, b] = range;
  if (!Number.isFinite(a) || !Number.isFinite(b) || a >= b) {
    throw fail(MATH_ERRORS.paramRange, '定义域推导范围不合法');
  }
  const samples = Math.max(201, Math.min(4001, Number(options.samples) || 2001));
  const xs = [];
  const valid = [];
  for (let i = 0; i < samples; i += 1) {
    const x = a + ((b - a) * i) / (samples - 1);
    const value = evalAt(compiled, x);
    xs.push(x);
    valid.push(value !== null && Math.abs(value) <= LIMITS.yClip);
  }
  const first = valid.indexOf(true);
  const last = valid.lastIndexOf(true);
  if (first < 0 || last < 0) {
    throw fail(MATH_ERRORS.domainEmpty, `在 [${a}, ${b}] 内没有实数取值`);
  }

  const gaps = [];
  for (let i = first; i <= last; i += 1) {
    if (valid[i]) continue;
    let end = i;
    while (end + 1 <= last && !valid[end + 1]) end += 1;
    gaps.push({
      from: xs[Math.max(first, i - 1)],
      to: xs[Math.min(last, end + 1)],
    });
    i = end;
  }

  const lo = xs[first] <= a + 1e-12 ? a : expandBoundary(compiled, xs[first], xs[first - 1], true);
  const hi = xs[last] >= b - 1e-12 ? b : expandBoundary(compiled, xs[last], xs[last + 1], true);
  if (Math.abs(hi - lo) < TOL.root) {
    throw fail(MATH_ERRORS.domainEmpty, '推导出的定义域长度接近 0');
  }

  return {
    domain: [lo, hi],
    gaps,
    assumptions: [`定义域由 [${a}, ${b}] 数值探测推导，边界可能有误差`],
  };
}

function derivativeExpr(expr, varName = 'x') {
  try {
    return math.derivative(String(expr), String(varName || 'x')).toString();
  } catch (_) {
    return null;
  }
}

function numericDerivative(compiled, x, options = {}) {
  const order = Number(options.order) || 1;
  const h = Number(options.h) || TOL.derivativeStep;
  const scale = Math.max(1, Math.abs(x));
  const step = h * scale;
  const left = evalAt(compiled, x - step);
  const right = evalAt(compiled, x + step);
  const center = evalAt(compiled, x);
  if (order === 1) {
    if (left === null || right === null) return null;
    return (right - left) / (2 * step);
  }
  if (left === null || center === null || right === null) return null;
  return (right - 2 * center + left) / (step * step);
}

module.exports = {
  ALLOWED_FUNCTIONS,
  parseExpr,
  checkExprBudget,
  compileExpr,
  evalAt,
  evalAtXY,
  inferDomain,
  derivativeExpr,
  numericDerivative,
};