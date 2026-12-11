'use strict';
/**
 * 方框图 / 信号流图的结构校验、化简与梅森增益公式。
 *
 * 图模型（与 IR 同构）：
 *   nodes: [{ id, type, label, x, y, gain?, signs?, locked? }]
 *   edges: [{ id, from, to, fromPort, toPort, gain }]
 *   inputs / outputs: string[]
 *
 * 计算口径：边上的 gain 是唯一权威增益（求和点的极性由边 gain 的正负体现，
 * sum.signs 只影响显示）；结果传递函数为多项式分式，降幂。
 */

const {
  LIMITS,
  TOL,
  CONTROL_ERRORS,
  errorResult,
} = require('./controlConstants.js');
const { parseGain, tfMul, tfToString } = require('./controlExpr.js');
const { polyAdd, polyTrim, polyMul, polyDivmod, monic } = require('./controlMath.js');

const NODE_TYPES = Object.freeze(['input', 'output', 'block', 'sum', 'takeoff', 'node']);

function toNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clampCoordinate(value) {
  return Math.max(0, Math.min(4000, toNumber(value, 0)));
}

function normalizeControlGraph(ir = {}) {
  const warnings = [];
  const mode = ir.mode === 'signalFlow' ? 'signalFlow' : 'block';
  const rawNodes = Array.isArray(ir.nodes) ? ir.nodes.slice(0, LIMITS.maxNodes + 20) : [];
  const rawEdges = Array.isArray(ir.edges) ? ir.edges.slice(0, LIMITS.maxEdges + 20) : [];
  const seen = new Set();
  const nodes = [];
  for (const raw of rawNodes) {
    const id = String((raw && raw.id) || '').trim();
    if (!id || seen.has(id)) {
      warnings.push(`节点 id「${id || '空'}」重复或缺失，已忽略`);
      continue;
    }
    const type = NODE_TYPES.includes(raw.type) ? raw.type : 'block';
    if (!NODE_TYPES.includes(raw.type)) warnings.push(`节点 ${id} 类型未知，按 block 处理`);
    seen.add(id);
    nodes.push({
      id,
      type,
      label: String(raw.label || '').slice(0, LIMITS.maxLabel),
      x: clampCoordinate(raw.x),
      y: clampCoordinate(raw.y),
      gain: raw.gain === undefined || raw.gain === null ? undefined : String(raw.gain).slice(0, LIMITS.maxGainText),
      signs: Array.isArray(raw.signs) ? raw.signs.map((sign) => (sign === '-' || sign === '−' ? '-' : '+')) : undefined,
      inputs: raw.inputs === undefined ? undefined : Math.max(1, Math.min(8, Math.round(toNumber(raw.inputs, 2)))),
      locked: Boolean(raw.locked),
    });
  }
  const edgeSeen = new Set();
  const edges = [];
  for (const raw of rawEdges) {
    const from = String((raw && raw.from) || '').trim();
    const to = String((raw && raw.to) || '').trim();
    if (!from || !to || !seen.has(from) || !seen.has(to)) {
      warnings.push(`连线 ${raw && raw.id ? raw.id : '?'} 端点不存在，已忽略`);
      continue;
    }
    let id = String((raw && raw.id) || '').trim();
    if (!id || edgeSeen.has(id)) {
      id = `e_${edges.length + 1}`;
      while (edgeSeen.has(id)) id = `e_${edges.length + 1}_${edgeSeen.size}`;
    }
    edgeSeen.add(id);
    edges.push({
      id,
      from,
      to,
      fromPort: String((raw && raw.fromPort) || 'out'),
      toPort: String((raw && raw.toPort) || 'in'),
      gain: String((raw && raw.gain) === undefined || (raw && raw.gain) === null ? '1' : raw.gain).slice(0, LIMITS.maxGainText),
    });
  }
  const pick = (list, type) => {
    const declared = Array.isArray(list) ? list.map(String) : [];
    const valid = declared.filter((id) => nodes.some((node) => node.id === id));
    if (valid.length) return valid;
    return nodes.filter((node) => node.type === type).map((node) => node.id);
  };
  return {
    mode,
    nodes,
    edges,
    inputs: pick(ir.inputs, 'input'),
    outputs: pick(ir.outputs, 'output'),
    gridSize: Math.max(5, Math.min(100, Math.round(toNumber(ir.gridSize, 20)))),
    warnings,
  };
}

function validateStructure(ir) {
  const graph = normalizeControlGraph(ir);
  const errors = [];
  const rawNodes = new Set(
    (Array.isArray(ir.nodes) ? ir.nodes : []).map((node) => String((node && node.id) || '').trim()),
  );
  (Array.isArray(ir.edges) ? ir.edges : []).forEach((edge) => {
    const from = String((edge && edge.from) || '').trim();
    const to = String((edge && edge.to) || '').trim();
    if (!rawNodes.has(from) || !rawNodes.has(to)) {
      errors.push(`连线 ${edge && edge.id ? edge.id : '?'} 指向不存在的节点`);
    }
  });
  if (graph.nodes.length > LIMITS.maxNodes) errors.push(`节点数超过上限 ${LIMITS.maxNodes}`);
  if (graph.edges.length > LIMITS.maxEdges) errors.push(`连线数超过上限 ${LIMITS.maxEdges}`);
  if (!graph.inputs.length) errors.push('缺少输入节点（R(s)）');
  if (!graph.outputs.length) errors.push('缺少输出节点（C(s)）');
  if (graph.mode === 'signalFlow' && graph.inputs.length > 1) {
    graph.warnings.push('信号流图按教材约定只用第一个输入节点');
  }
  if (graph.mode === 'signalFlow' && graph.outputs.length > 1) {
    graph.warnings.push('信号流图按教材约定只用第一个输出节点');
  }
  const ids = new Set(graph.nodes.map((node) => node.id));
  graph.edges.forEach((edge) => {
    if (!ids.has(edge.from) || !ids.has(edge.to)) errors.push(`连线 ${edge.id} 端点不存在`);
    const parsed = parseGain(edge.gain, { symbols: ir.symbols || {} });
    if (!parsed.ok) errors.push(`连线 ${edge.id} 增益「${edge.gain}」无法解析：${parsed.error}`);
  });
  graph.nodes.forEach((node) => {
    if (node.type !== 'block' && node.type !== 'node') return;
    const parsed = parseGain(node.gain || '1', { symbols: ir.symbols || {} });
    if (!parsed.ok) errors.push(`环节 ${node.id} 增益「${node.gain}」无法解析：${parsed.error}`);
  });
  return { ok: errors.length === 0, errors, graph, warnings: graph.warnings };
}

function adjacency(graph) {
  const map = new Map();
  graph.nodes.forEach((node) => map.set(node.id, []));
  graph.edges.forEach((edge) => {
    if (map.has(edge.from)) map.get(edge.from).push(edge);
  });
  return map;
}

function detectAlgebraicLoop(graph) {
  const passive = new Set(
    graph.nodes.filter((node) => node.type !== 'block' && node.type !== 'node').map((node) => node.id),
  );
  const map = new Map();
  graph.edges.forEach((edge) => {
    if (!passive.has(edge.from) || !passive.has(edge.to)) return;
    if (!map.has(edge.from)) map.set(edge.from, []);
    map.get(edge.from).push(edge.to);
  });
  const state = new Map();
  const stack = [];
  let found = null;
  function visit(node) {
    if (found) return;
    state.set(node, 1);
    stack.push(node);
    for (const next of map.get(node) || []) {
      if (found) break;
      if (state.get(next) === 1) {
        found = stack.slice(stack.indexOf(next)).concat(next);
        break;
      }
      if (!state.has(next)) visit(next);
    }
    stack.pop();
    state.set(node, 2);
  }
  for (const node of passive) {
    if (found) break;
    if (!state.has(node)) visit(node);
  }
  return { ok: !found, cycle: found };
}

function edgeGain(edge, symbols) {
  const parsed = parseGain(edge.gain || '1', { symbols });
  return parsed.ok ? { num: parsed.tf.num, den: parsed.tf.den } : { num: [0], den: [1] };
}

function multiplyChain(edges, symbols, nodeGains, nodeIds) {
  let result = { num: [1], den: [1] };
  for (const edge of edges) {
    result = tfMul(result, edgeGain(edge, symbols));
  }
  for (const id of nodeIds || []) {
    const gain = nodeGains && nodeGains.get(id);
    if (gain) result = tfMul(result, gain);
  }
  return result;
}

function enumerateForwardPaths(graph, limit) {
  const map = adjacency(graph);
  const starts = graph.inputs.length ? graph.inputs : graph.nodes.filter((node) => node.type === 'input').map((node) => node.id);
  const outputs = new Set(graph.outputs.length ? graph.outputs : graph.nodes.filter((node) => node.type === 'output').map((node) => node.id));
  const paths = [];
  let overflow = false;
  function dfs(nodeId, visited, edgeStack) {
    if (overflow) return;
    if (outputs.has(nodeId)) {
      paths.push({ nodes: Array.from(visited), edges: edgeStack.slice() });
      if (paths.length >= limit) overflow = true;
      return;
    }
    for (const edge of map.get(nodeId) || []) {
      if (visited.has(edge.to)) continue;
      if (paths.length >= limit) {
        overflow = true;
        return;
      }
      visited.add(edge.to);
      edgeStack.push(edge);
      dfs(edge.to, visited, edgeStack);
      edgeStack.pop();
      visited.delete(edge.to);
    }
  }
  for (const start of starts) {
    if (overflow) break;
    dfs(start, new Set([start]), []);
  }
  return { paths, overflow };
}

function enumerateLoops(graph, limit) {
  const map = adjacency(graph);
  const loops = [];
  let overflow = false;
  const nodeOrder = new Map(graph.nodes.map((node, index) => [node.id, index]));
  function dfs(start, nodeId, visited, edgeStack) {
    if (overflow) return;
    for (const edge of map.get(nodeId) || []) {
      const next = edge.to;
      if (next === start) {
        loops.push({ nodes: Array.from(visited), edges: edgeStack.concat(edge) });
        if (loops.length >= limit) overflow = true;
        continue;
      }
      if (visited.has(next)) continue;
      if ((nodeOrder.get(next) || 0) < (nodeOrder.get(start) || 0)) continue;
      visited.add(next);
      edgeStack.push(edge);
      dfs(start, next, visited, edgeStack);
      edgeStack.pop();
      visited.delete(next);
    }
  }
  for (const node of graph.nodes) {
    if (overflow) break;
    dfs(node.id, node.id, new Set([node.id]), []);
  }
  return { loops, overflow };
}

function loopSet(loop) {
  return new Set(loop.nodes);
}

function disjoint(a, b) {
  for (const id of a) if (b.has(id)) return false;
  return true;
}

/**
 * 精确约去分子分母的公因式（欧几里得算法）。
 * 只在余式相对可忽略时约分，避免把“接近但不相等”的零极点误删。
 */
function cancelCommonFactors(num, den, tol = 1e-8) {
  const sourceNum = polyTrim(num);
  const sourceDen = polyTrim(den);
  const scale = Math.max(1, ...sourceNum.map(Math.abs), ...sourceDen.map(Math.abs));
  let a = sourceNum;
  let b = sourceDen;
  let guard = 0;
  while (b.length > 1 && guard < 20) {
    guard += 1;
    const div = polyDivmod(a, b);
    if (!div.ok) break;
    const remainder = polyTrim(div.remainder);
    const remainderMax = Math.max(...remainder.map(Math.abs));
    if (remainderMax / scale < tol) {
      const gcdMonic = monic(b);
      if (!gcdMonic.ok) break;
      if (gcdMonic.poly.length <= 1) break;
      const numDiv = polyDivmod(sourceNum, gcdMonic.poly);
      const denDiv = polyDivmod(sourceDen, gcdMonic.poly);
      if (numDiv.ok && denDiv.ok) {
        return {
          num: polyTrim(numDiv.quotient),
          den: polyTrim(denDiv.quotient),
          cancelled: true,
          gcd: gcdMonic.poly,
        };
      }
      break;
    }
    a = b;
    b = remainder;
  }
  return { num: sourceNum, den: sourceDen, cancelled: false, gcd: [1] };
}

/**
 * 梅森增益公式化简。
 * @returns {{ok:boolean, tf?:{num:number[],den:number[]}, paths?:any[], loops?:any[], delta?:any[],
 *            overflow?:boolean, errors?:string[], warnings?:string[]}}
 */
function applyMason(ir) {
  const validation = validateStructure(ir);
  if (!validation.ok) {
    return { ok: false, errors: validation.errors, warnings: validation.warnings };
  }
  const graph = validation.graph;
  const algebraic = detectAlgebraicLoop(graph);
  if (!algebraic.ok) {
    return {
      ok: false,
      errors: ['存在不含环节的代数环，无法化简'],
      warnings: validation.warnings,
      code: CONTROL_ERRORS.algebraicLoop,
    };
  }
  const symbols = ir.symbols || {};
  const nodeGains = new Map();
  graph.nodes.forEach((node) => {
    if (node.type !== 'block' && node.type !== 'node') return;
    const parsed = parseGain(node.gain || '1', { symbols });
    if (parsed.ok) nodeGains.set(node.id, { num: parsed.tf.num, den: parsed.tf.den });
  });
  const forward = enumerateForwardPaths(graph, LIMITS.maxPaths);
  if (forward.overflow) {
    return { ok: false, code: CONTROL_ERRORS.tooManyPaths, errors: [`前向通路超过 ${LIMITS.maxPaths} 条`], warnings: validation.warnings };
  }
  if (!forward.paths.length) {
    return { ok: false, code: CONTROL_ERRORS.noOutputPath, errors: ['没有从输入到输出的前向通路'], warnings: validation.warnings };
  }
  const loopResult = enumerateLoops(graph, LIMITS.maxPaths);
  if (loopResult.overflow) {
    return { ok: false, code: CONTROL_ERRORS.tooManyPaths, errors: [`回路超过 ${LIMITS.maxPaths} 条`], warnings: validation.warnings };
  }
  const pathGains = forward.paths.map((path) => multiplyChain(path.edges, symbols, nodeGains, path.nodes));
  const loopGains = loopResult.loops.map((loop) => multiplyChain(loop.edges, symbols, nodeGains, loop.nodes));
  const loopSets = loopResult.loops.map(loopSet);
  let overflow = false;
  const safeMul = (a, b) => {
    const out = polyMul(a, b);
    if (!out) {
      overflow = true;
      return [0];
    }
    return out;
  };
  const rfAdd = (a, b) => ({
    num: polyAdd(safeMul(a.num, b.den), safeMul(b.num, a.den)),
    den: safeMul(a.den, b.den),
  });
  const rfSub = (a, b) => rfAdd(a, { num: b.num.map((coef) => -coef), den: b.den });
  const rfMul = (a, b) => ({ num: safeMul(a.num, b.num), den: safeMul(a.den, b.den) });

  const pairGains = [];
  for (let i = 0; i < loopSets.length; i += 1) {
    for (let j = i + 1; j < loopSets.length; j += 1) {
      if (!disjoint(loopSets[i], loopSets[j])) continue;
      if (pairGains.length >= LIMITS.maxPaths) {
        overflow = true;
        break;
      }
      pairGains.push({ i, j, gain: rfMul(loopGains[i], loopGains[j]) });
    }
  }
  const tripleGains = [];
  for (let i = 0; i < loopSets.length; i += 1) {
    for (let j = i + 1; j < loopSets.length; j += 1) {
      if (!disjoint(loopSets[i], loopSets[j])) continue;
      for (let k = j + 1; k < loopSets.length; k += 1) {
        if (tripleGains.length >= LIMITS.maxPaths) {
          overflow = true;
          break;
        }
        if (disjoint(loopSets[i], loopSets[k]) && disjoint(loopSets[j], loopSets[k])) {
          tripleGains.push({ i, j, k, gain: rfMul(rfMul(loopGains[i], loopGains[j]), loopGains[k]) });
        }
      }
    }
  }
  if (overflow) {
    return {
      ok: false,
      code: CONTROL_ERRORS.tooManyPaths,
      errors: ['回路组合过多，请手工化简'],
      warnings: validation.warnings,
    };
  }
  // Δ = 1 − ΣL + ΣLL − ΣLLL（全程按有理函数通分，不能只取分子）
  let delta = { num: [1], den: [1] };
  loopGains.forEach((gain) => {
    delta = rfSub(delta, gain);
  });
  pairGains.forEach((pair) => {
    delta = rfAdd(delta, pair.gain);
  });
  tripleGains.forEach((triple) => {
    delta = rfSub(delta, triple.gain);
  });
  let numerator = { num: [0], den: [1] };
  forward.paths.forEach((path, index) => {
    const pathNodes = new Set(path.nodes);
    let cofactor = { num: [1], den: [1] };
    loopResult.loops.forEach((loop, loopIndex) => {
      if (!disjoint(pathNodes, loopSets[loopIndex])) return;
      cofactor = rfSub(cofactor, loopGains[loopIndex]);
    });
    pairGains.forEach((pair) => {
      if (!disjoint(pathNodes, loopSets[pair.i]) || !disjoint(pathNodes, loopSets[pair.j])) return;
      cofactor = rfAdd(cofactor, pair.gain);
    });
    tripleGains.forEach((triple) => {
      if (
        !disjoint(pathNodes, loopSets[triple.i]) ||
        !disjoint(pathNodes, loopSets[triple.j]) ||
        !disjoint(pathNodes, loopSets[triple.k])
      ) return;
      cofactor = rfSub(cofactor, triple.gain);
    });
    numerator = rfAdd(numerator, rfMul(pathGains[index], cofactor));
  });
  if (overflow) {
    return {
      ok: false,
      code: CONTROL_ERRORS.tooManyPaths,
      errors: ['回路组合过多，请手工化简'],
      warnings: validation.warnings,
    };
  }
  const tfNum = safeMul(numerator.num, delta.den);
  const tfDen = safeMul(numerator.den, delta.num);
  if (overflow) {
    return {
      ok: false,
      code: CONTROL_ERRORS.tooManyPaths,
      errors: ['化简结果阶数过高，请手工化简'],
      warnings: validation.warnings,
    };
  }
  if (!tfDen.some((coef) => Math.abs(coef) > TOL.identity)) {
    return { ok: false, code: CONTROL_ERRORS.singular, errors: ['反馈分母为零'], warnings: validation.warnings };
  }
  const reduced = cancelCommonFactors(tfNum, tfDen);
  if (reduced.cancelled) validation.warnings.push('分子分母已约去公因式');
  return {
    ok: true,
    graph,
    tf: { num: reduced.num, den: reduced.den },
    paths: forward.paths,
    pathGains,
    loops: loopResult.loops,
    loopGains,
    pairs: pairGains.length,
    triples: tripleGains.length,
    delta,
    warnings: validation.warnings,
  };
}

function buildIntermediateDiagram(stage) {
  if (!stage || !stage.graph) return null;
  return { ...stage.graph, stage: stage.stage || '' };
}

function formatLoop(loop, index) {
  return `L${index + 1}: ${loop.nodes.join(' → ')} → ${loop.nodes[0]}`;
}

function formatPath(path, index) {
  return `P${index + 1}: ${path.nodes.join(' → ')}`;
}

/** 结构类求解入口：返回统一结果骨架。 */
function solveBlock(ir) {
  const mode = ir && ir.mode === 'signalFlow' ? 'signalFlow' : 'block';
  const mason = applyMason(ir);
  const base = {
    ok: true,
    mode,
    approx: false,
    delayApprox: null,
    assumptions: [],
    ambiguities: Array.isArray(ir && ir.ambiguities) ? ir.ambiguities : [],
    warnings: [],
    digits: { default: 4, axis: 3 },
  };
  if (!mason.ok) {
    const result = errorResult(mason.code || CONTROL_ERRORS.structInvalid, mode, (mason.errors || []).join('；'));
    result.errors = mason.errors || result.errors;
    result.warnings = mason.warnings || [];
    return result;
  }
  const { tf } = mason;
  const improper = tf.num.length >= tf.den.length;
  const assumptions = [];
  if (ir && ir.symbols && Object.keys(ir.symbols).length) {
    assumptions.push('符号增益已按给定值代入');
  }
  const unbound = new Set();
  (mason.graph.edges || []).forEach((edge) => {
    const parsed = parseGain(edge.gain, { symbols: (ir && ir.symbols) || {} });
    (parsed.unboundSymbols || []).forEach((name) => unbound.add(name));
  });
  (mason.graph.nodes || []).forEach((node) => {
    if (!node.gain) return;
    const parsed = parseGain(node.gain, { symbols: (ir && ir.symbols) || {} });
    (parsed.unboundSymbols || []).forEach((name) => unbound.add(name));
  });
  if (unbound.size) {
    assumptions.push(`含未赋值符号增益 ${Array.from(unbound).join('、')}，按 1 参与计算`);
  }
  if (improper) assumptions.push('分子阶数不低于分母，含直接传递项');
  const steps = [
    {
      title: '读取结构',
      detail: `${mason.graph.nodes.length} 个节点、${mason.graph.edges.length} 条连线`,
      value: mode === 'signalFlow' ? '信号流图' : '方框图',
    },
    {
      title: '前向通路',
      detail: mason.paths.map((path, index) => formatPath(path, index)).join('；') || '无',
      value: `${mason.paths.length} 条`,
    },
    {
      title: '独立回路',
      detail: mason.loops.length ? mason.loops.map((loop, index) => formatLoop(loop, index)).join('；') : '无回路',
      value: `${mason.loops.length} 个`,
    },
    {
      title: '梅森增益公式',
      detail: mason.loops.length ? 'Δ = 1 − ΣL + ΣLL − ΣLLL' : 'Δ = 1（无回路）',
      value: `不接触回路：${mason.pairs} 对 / ${mason.triples} 组`,
    },
    {
      title: '总传递函数',
      detail: '所有数值由本地化简得到',
      formula: 'G(s) = ΣPkΔk / Δ',
      value: tfToString(tf),
    },
  ];
  return {
    ...base,
    assumptions,
    summary: [
      `总传递函数 G(s) = ${tfToString(tf)}`,
      `前向通路 ${mason.paths.length} 条，独立回路 ${mason.loops.length} 个`,
      improper ? '分子阶数不低于分母，含直接传递项' : '真有理传递函数',
    ],
    steps,
    diagram: {
      graph: mason.graph,
      paths: mason.paths.map((path, index) => ({ nodes: path.nodes, gain: tfToString(mason.pathGains[index]) })),
      loops: mason.loops.map((loop, index) => ({ nodes: loop.nodes, gain: tfToString(mason.loopGains[index]) })),
      intermediate: mason.loops.map((loop, index) => buildIntermediateDiagram({ graph: mason.graph, stage: formatLoop(loop, index) })),
    },
    transferFunction: {
      num: tf.num,
      den: tf.den,
      improper,
      display: tfToString(tf),
    },
    order: Math.max(0, tf.den.length - 1),
    warnings: mason.warnings || [],
  };
}

function simplifyBlock(ir) {
  return applyMason(ir);
}

function reduceToSingle(ir) {
  return applyMason(ir);
}

module.exports = {
  NODE_TYPES,
  normalizeControlGraph,
  validateStructure,
  detectAlgebraicLoop,
  enumerateForwardPaths,
  enumerateLoops,
  applyMason,
  simplifyBlock,
  reduceToSingle,
  buildIntermediateDiagram,
  solveBlock,
};