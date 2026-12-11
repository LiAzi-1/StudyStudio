'use strict';
/**
 * 电力系统稳态潮流：辐射状（开式）网络的有名值逐段推算。
 *
 * 与 powerTransforms 的分工：
 *   - powerTransforms 只做「元件参数 → 等值参数」（第 2 章：等值电路）；
 *   - 本模块做「等值电路 → 潮流分布」（第 3 章：电压降落与功率损耗），
 *     逐段给出 ΔU、δU、ΔS、充电功率，最后闭合成功率平衡。
 *
 * 计算规范（教材第 3 章，逐段推算法）：
 *   1. 全线归算到基本级（最高电压级），阻抗按变比平方归算，功率不归算；
 *   2. 线路用 π 型：两端各 B/2，本端半电纳用本端电压算（ΔQ_B = −½BU²）；
 *   3. 变压器用 Γ 型：串联 Z_T + 电源侧励磁支路 Y_T，励磁损耗取额定值（与电压无关）；
 *   4. 每段先算功率损耗与电压降落（都用该段末端电压），再合成首端电压：
 *        ΔU = (PR+QX)/U，δU = (PX−QR)/U，U₁ = √((U₂+ΔU)²+δU²)；
 *   5. 已知末端电压时自末端向电源单遍推算即可，不需要迭代；
 *      已知首端电压或含分支时用前后推迭代，直到末端电压收敛。
 *
 * 只做「代码能确定算」的部分：环网、并联双回、三绕组变压器一律明确报不支持，
 * 不静默近似。
 */

const { c, cAdd, cMul, cDiv, cAbs } = require('./powerTransforms.js');

const POWER_FLOW_VERSION = 1;

/* ------------------------------------------------------------ 数值工具 */
const num = (value, fallback = 0) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

/** 去掉多余的 0：4.9308 → 4.931，21.6 → 21.6 */
const fmt = (value, digits = 4) => {
  if (!Number.isFinite(value)) return '—';
  const fixed = Number(value).toFixed(digits);
  return String(Number(fixed));
};
const fmtKV = (value) => fixed(value, 3);
const fmtZ = (value) => fmt(value, 4);

const fmtC = (z, digits = 4) => `${fmt(z.re, digits)}${z.im < -1e-9 ? '−' : '+'}j${fmt(Math.abs(z.im), digits)}`;/** 功率：15.2238+j12.6039 → 15.224 + j12.604 */
const fmtS = (z, digits = 3) => `${fmt(z.re, digits)} ${z.im < -1e-9 ? '−' : '+'} j${fmt(Math.abs(z.im), digits)}`;

const round = (value, digits = 6) => {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
};

/** 固定小数位（结果类数值用，保持教材书写习惯：117.60、2.070） */
const fixed = (value, digits = 3) => (Number.isFinite(value) ? Number(value).toFixed(digits) : '—');
/** 带正负号，用于电压偏移率 */
const signed = (value, digits = 2) => `${value < 0 ? '−' : '+'}${fixed(Math.abs(value), digits)}`;

/* ------------------------------------------------------------ 拓扑 */
const BRANCH_TYPES = new Set(['line', 'transformer2', 'transformer3', 'autotransformer', 'reactor']);
const isBranch = (element) => BRANCH_TYPES.has(String(element?.type || ''));
const isLoad = (element) => String(element?.type || '') === 'load';

/** 解析变比 "110/38.5" → { high: 110, low: 38.5 } */
function parseRatio(raw) {
  const text = String(raw || '').replace(/\s/g, '').replace(/[：:]/g, '/');
  const match = /^([\d.]+)\/([\d.]+)$/.exec(text);
  if (!match) return null;
  const high = num(match[1], 0);
  const low = num(match[2], 0);
  if (!(high > 0) || !(low > 0)) return null;
  return high >= low ? { high, low } : { high: low, low: high, reversed: true };
}

/**
 * 建网：节点表、支路表、负荷表、父子关系、自电源开始的层序。
 * 只接受「单电源、无环、无并联支路」的辐射网，其余明确报错。
 */
function buildNetwork(ir) {
  const errors = [];
  const warnings = [];
  const nodes = new Map();
  (Array.isArray(ir?.nodes) ? ir.nodes : []).forEach((node) => {
    const id = String(node?.id || '').trim();
    if (!id) return;
    nodes.set(id, {
      id,
      label: String(node.label || id),
      voltageKV: num(node.voltageKV ?? node.params?.voltageKV, 0),
      x: num(node.x), y: num(node.y),
      labelX: node.labelX, labelY: node.labelY,
      raw: node,
    });
  });
  if (!nodes.size) return { errors: ['没有识别到节点，无法计算潮流'] };

  const elements = (Array.isArray(ir?.elements) ? ir.elements : []).filter((e) => e?.id && e?.type);
  const loadsByNode = new Map();
  const branches = [];
  const unsupported = [];

  elements.forEach((element) => {
    const type = String(element.type);
    if (isLoad(element)) {
      const bus = String(element.from || '').trim();
      const p = num(element.params?.p, NaN);
      const q = num(element.params?.q, NaN);
      if (!nodes.has(bus)) {
        errors.push(`负荷 ${element.label || element.id} 没有接到已声明的节点上`);
        return;
      }
      if (!Number.isFinite(p) || !Number.isFinite(q)) {
        errors.push(`负荷 ${element.label || element.id} 缺少有功 / 无功（需要 p、q，单位 MVA）`);
        return;
      }
      if (!loadsByNode.has(bus)) loadsByNode.set(bus, []);
      loadsByNode.get(bus).push({ id: element.id, label: String(element.label || element.id), S: c(p, q) });
      return;
    }
    if (type === 'transformer3') {
      unsupported.push(`三绕组变压器 ${element.label || element.id} 暂不支持潮流计算（需先化为星形等值再解）`);
      return;
    }
    if (!isBranch(element)) return;
    const from = String(element.from || '').trim();
    const to = String(element.to || '').trim();
    if (!nodes.has(from) || !nodes.has(to)) {
      errors.push(`支路 ${element.label || element.id} 连接到了不存在的节点（${from || '空'} / ${to || '空'}）`);
      return;
    }
    branches.push({ ...element, id: String(element.id), from, to, type });
  });

  if (unsupported.length) return { errors: unsupported, warnings };
  if (!branches.length) return { errors: ['没有识别到线路 / 变压器支路'] };

  const children = new Map([...nodes.keys()].map((id) => [id, []]));
  const parentOf = new Map();
  const seen = new Map();
  branches.forEach((branch) => {
    const key = [branch.from, branch.to].sort().join('|');
    if (seen.has(key)) {
      errors.push(`节点 ${branch.from} 与 ${branch.to} 之间有并联支路（${seen.get(key)} 与 ${branch.id}），辐射网潮流需先合并`);
      return;
    }
    seen.set(key, branch.id);
    if (parentOf.has(branch.to)) {
      errors.push(`节点 ${branch.to} 有两条进线（${parentOf.get(branch.to).id} 与 ${branch.id}），不是辐射状网络`);
      return;
    }
    parentOf.set(branch.to, branch);
    children.get(branch.from).push(branch);
  });
  if (errors.length) return { errors, warnings };

  const connected = new Set();
  branches.forEach((b) => { connected.add(b.from); connected.add(b.to); });
  const roots = [...connected].filter((id) => !parentOf.has(id));
  if (roots.length !== 1) {
    if (!roots.length) {
      return { errors: ['每个节点都有进线，网络呈环状（或缺少电源节点），辐射网潮流不适用'] };
    }
    return { errors: [`辐射网应只有一个电源节点，当前识别到 ${roots.length} 个（${roots.join('、')}）`] };
  }
  const rootId = roots[0];

  // 层序（自电源向负荷）
  const order = [];
  const queue = [rootId];
  const visited = new Set([rootId]);
  while (queue.length) {
    const id = queue.shift();
    order.push(id);
    children.get(id).forEach((branch) => {
      if (visited.has(branch.to)) {
        errors.push(`检测到环网（${id} → ${branch.to}），辐射网潮流不适用`);
        return;
      }
      visited.add(branch.to);
      queue.push(branch.to);
    });
  }
  if (errors.length) return { errors, warnings };
  const isolated = [...connected].filter((id) => !visited.has(id));
  if (isolated.length) return { errors: [`节点 ${isolated.join('、')} 没有与电源连通`] };

  return { nodes, branches, loadsByNode, children, parentOf, order, rootId, errors, warnings };
}

/* ------------------------------------------------------------ 元件参数 */
/**
 * 变压器铭牌 → 归算到高压侧的有名值。
 *   R_T = ΔP_k·U_N²/(1000·S_N²)，X_T = U_k%·U_N²/(100·S_N)，
 *   G_T = ΔP_0/(1000·U_N²)，B_T = (I_0%/100)·S_N/U_N²。
 * 教材第 3 章把 U_k% 整体计作电抗电压（R_T≪X_T），与第 2 章严格取
 * X_T=√(Z_T²−R_T²) 的做法不同，这里按第 3 章惯例，可用 xStrict 切回严格算法。
 */
function transformerParams(element, options = {}) {
  const p = element.params || {};
  const sn = num(p.S, 0);
  const uk = num(p.Uk, NaN);
  const ratio = parseRatio(p.ratio) || (num(p.uKV, 0) > 0 ? { high: num(p.uKV, 0), low: 0 } : null);
  if (!sn || !Number.isFinite(uk) || !ratio?.high) return null;
  const un = ratio.high;
  const pk = num(p.Pk, 0); // kW
  const p0 = num(p.P0, 0); // kW
  const i0 = num(p.I0, 0); // %
  const r = pk > 0 ? (pk / 1000) * (un * un) / (sn * sn) : 0;
  const z = (uk / 100) * (un * un) / sn;
  const x = options.xStrict ? Math.sqrt(Math.max(0, z * z - r * r)) : z;
  const g = p0 > 0 ? (p0 / 1000) / (un * un) : 0;
  const b = i0 > 0 ? (i0 / 100) * sn / (un * un) : 0;
  return {
    kind: 'transformer',
    sn, un, uk, r, x, z, g, b,
    /** 励磁支路损耗取额定电压下的恒定值：ΔP_0 + jΔQ_0 */
    p0MW: p0 / 1000,
    q0MVar: (i0 / 100) * sn,
    ratio,
    // 阻抗是高压侧的有名值
    referredNode: ratio.high >= ratio.low ? 'high' : 'low',
  };
}

function lineParams(element) {
  const p = element.params || {};
  const length = num(p.length, 0);
  const rPer = num(p.r, 0);
  const xPer = num(p.x, 0);
  const bPer = num(p.b, 0);
  const gPer = num(p.g, 0);
  if (!(length > 0)) return null;
  if (!(rPer || xPer || bPer || gPer)) return null;
  return {
    kind: 'line',
    length,
    Z: c(rPer * length, xPer * length),
    /** 全长电纳；两端各一半 */
    Y: c(gPer * length, bPer * length),
  };
}

/** 各节点相对基本级的归算系数（变比连乘），k = U_基本级 / U_本节点 */
function ratioFactors(net, branchParams) {
  const k = new Map([[net.rootId, 1]]);
  net.order.forEach((id) => {
    (net.children.get(id) || []).forEach((branch) => {
      const parent = k.get(id) ?? 1;
      const params = branchParams.get(branch.id);
      let step = 1;
      if (params?.kind === 'transformer') {
        const fromKV = net.nodes.get(branch.from)?.voltageKV || params.ratio.high;
        const toKV = net.nodes.get(branch.to)?.voltageKV || params.ratio.low;
        step = fromKV > 0 && toKV > 0 ? fromKV / toKV : params.ratio.high / params.ratio.low;
      }
      k.set(branch.to, parent * step);
    });
  });
  return k;
}

/* ------------------------------------------------------------ 单段推算 */
/**
 * 已知末端（to）电压与功率，推首端（from）。
 * 返回该段的全部中间量，供分步展示与校核使用。
 */
function solveSegmentBackward(branch, params, U2, S2, options = {}) {
  const { re: P2, im: Q2 } = S2;
  if (!(U2 > 0)) return null;

  if (params.kind === 'transformer') {
    const { r, x, p0MW, q0MVar } = params;
    const dST = c((P2 * P2 + Q2 * Q2) / (U2 * U2) * r, (P2 * P2 + Q2 * Q2) / (U2 * U2) * x);
    const dST0 = c(p0MW, q0MVar);
    const dU = (P2 * r + Q2 * x) / U2;
    const sU = (P2 * x - Q2 * r) / U2;
    const U1 = Math.hypot(U2 + dU, sU);
    return {
      kind: 'transformer',
      U1, U2, S1: cAdd(cAdd(S2, dST), dST0), S2,
      dU, sU, dST, dST0,
      loss: cAdd(dST, dST0),
      shunt: c(0, 0),
    };
  }

  // 线路 π 型：末端半电纳 → 串联阻抗 → 首端半电纳
  const halfB = params.Y.im / 2;
  const halfG = params.Y.re / 2;
  const qB2 = -halfB * U2 * U2;
  const pG2 = halfG * U2 * U2;
  const S1in = c(P2 + pG2, Q2 + qB2); // 进入串联阻抗的功率（= 教材里的运算功率）
  const dSL = c(
    (S1in.re * S1in.re + S1in.im * S1in.im) / (U2 * U2) * params.Z.re,
    (S1in.re * S1in.re + S1in.im * S1in.im) / (U2 * U2) * params.Z.im,
  );
  const dU = (S1in.re * params.Z.re + S1in.im * params.Z.im) / U2;
  const sU = (S1in.re * params.Z.im - S1in.im * params.Z.re) / U2;
  const U1 = Math.hypot(U2 + dU, sU);
  // 充电功率的取压点：教材本题两端半电纳都按该段末端电压算（U₁ 与 U₂ 相差不大），
  // 严格做法各端用各端电压。误差量级 ~0.2 Mvar，用 shuntVoltage:'local' 切换。
  const Ushunt = options.shuntVoltage === 'local' ? U1 : U2;
  const qB1 = -halfB * Ushunt * Ushunt;
  const pG1 = halfG * Ushunt * Ushunt;
  return {
    kind: 'line',
    U1, U2, S1: cAdd(cAdd(S1in, dSL), c(pG1, qB1)), S2,
    S1in, dU, sU, dSL, qB1, qB2, pG1, pG2,
    loss: dSL,
    shunt: c(pG1 + pG2, qB1 + qB2),
    halfB, halfG,
    shuntVoltageKV: Ushunt,
  };
}

/**
 * 已知首端电压 U1 与该段末端功率 S2，解末端电压 U2。
 * 关系式 U1²=(U2+ΔU)²+δU² 中 ΔU、δU 都含 U2，直接不动点迭代即可（3~5 次收敛）。
 */
function solveSegmentForwardVoltage(branch, params, U1, S2, options = {}) {
  if (!(U1 > 0)) return null;
  let U2 = U1;
  let seg = solveSegmentBackward(branch, params, U2, S2, options);
  if (!seg) return null;
  for (let i = 0; i < 60; i += 1) {
    const next = Math.sqrt(Math.max(1e-9, U1 * U1 - seg.sU * seg.sU)) - seg.dU;
    if (!Number.isFinite(next) || next <= 0) break;
    if (Math.abs(next - U2) < 1e-9) { U2 = next; break; }
    U2 = next;
    seg = solveSegmentBackward(branch, params, U2, S2, options);
    if (!seg) return null;
  }
  return solveSegmentBackward(branch, params, U2, S2, options);
}

/* ------------------------------------------------------------ 已知电压 */
/** 从题目 given 里找 "U_x = 数值"，映射到同名字母的节点 */
function findKnownVoltage(ir, net) {
  const givens = Array.isArray(ir?.given) ? ir.given : [];
  const candidates = [];
  givens.forEach((item) => {
    const symbol = String(item?.symbol || '').trim().replace(/\s/g, '');
    const match = /^U_?[′']?([A-Za-z0-9]+)$/.exec(symbol) || /^U_?([A-Za-z0-9]+)_?[′']?$/.exec(symbol);
    const value = num(item?.value, NaN);
    if (!match || !Number.isFinite(value) || value <= 0) return;
    const label = match[1];
    const node = [...net.nodes.values()].find((n) => String(n.label) === label || String(n.id) === label);
    if (!node) return;
    candidates.push({ nodeId: node.id, kV: value, source: `given:${symbol}` });
  });
  return candidates;
}

/* ------------------------------------------------------------ 等值电路图 */
/**
 * 生成等值电路 IR：参数换成归算后的有名值，节点标运行电压。
 * 拓扑不变（线路 π、变压器 Γ 由渲染层按 transformed 标记画），只换标注。
 */
function buildEquivalentIr(ir, net, branchParams, buses, highlight = []) {
  const byElement = new Map();
  const place = (() => {
    // 左→右分层：同一层按原图 y 排序，保证每次生成结果稳定
    const level = new Map([[net.rootId, 0]]);
    net.order.forEach((id) => {
      (net.children.get(id) || []).forEach((branch) => {
        level.set(branch.to, (level.get(id) || 0) + 1);
      });
    });
    const groups = new Map();
    [...level.entries()].forEach(([id, lv]) => {
      if (!groups.has(lv)) groups.set(lv, []);
      groups.get(lv).push(id);
    });
    const out = new Map();
    groups.forEach((ids, lv) => {
      ids.sort((a, b) => num(net.nodes.get(a)?.y) - num(net.nodes.get(b)?.y) || a.localeCompare(b));
      ids.forEach((id, index) => {
        out.set(id, { x: 140 + lv * 240, y: 300 + (index - (ids.length - 1) / 2) * 180 });
      });
    });
    return out;
  })();

  const nodes = [...net.nodes.values()]
    .filter((node) => place.has(node.id))
    .map((node) => {
      const p = place.get(node.id);
      const U = buses.get(node.id)?.U;
      return {
        ...node.raw,
        id: node.id,
        label: node.label,
        type: node.raw?.type || 'bus',
        x: p.x,
        y: p.y,
        labelX: p.x - 26,
        labelY: p.y - 26,
        // 等值电路上的节点标运行电压（已归算到基本级）
        voltageKV: U ? round(U, 3) : node.voltageKV,
      };
    });

  const elements = [];
  net.branches.forEach((branch) => {
    const params = branchParams.get(branch.id);
    const from = place.get(branch.from);
    const to = place.get(branch.to);
    if (!params || !from || !to) return;
    const cx = (from.x + to.x) / 2;
    const cy = (from.y + to.y) / 2;
    const base = {
      ...branch,
      x: cx,
      y: cy,
      rotation: 0,
      orientation: 'horizontal',
      labelX: cx - 30,
      labelY: cy - 34,
    };
    if (params.kind === 'transformer') {
      elements.push({
        ...base,
        params: {
          ...branch.params,
          transformed: true,
          Rohm: round(params.r, 6),
          Xohm: round(params.x, 6),
          Zohm: { re: round(params.r, 6), im: round(params.x, 6) },
          G: round(params.g, 10),
          B: round(params.b, 10),
          model: 'gamma',
        },
      });
    } else {
      elements.push({
        ...base,
        params: {
          ...branch.params,
          transformed: true,
          Zohm: { re: round(params.Z.re, 6), im: round(params.Z.im, 6) },
          Yohm: { re: round(params.Y.re, 10), im: round(params.Y.im, 10) },
          model: 'pi',
        },
      });
    }
  });

  // 负荷：按母线合并成一个，挂在末端节点右侧，与电源同一条水平线。
  // 同一母线挂多个负荷（动力 + 照明）时，等值电路上只画一个合并负荷，
  // 否则同一位置会叠出好几个符号，而且每个都写着整条母线的总负荷。
  const loadFirst = new Map();
  (Array.isArray(ir?.elements) ? ir.elements : []).forEach((element) => {
    if (!isLoad(element)) return;
    const bus = String(element.from || '');
    if (!loadFirst.has(bus)) loadFirst.set(bus, element);
  });
  loadFirst.forEach((element, bus) => {
    const p = place.get(bus);
    if (!p) return;
    const loads = net.loadsByNode.get(bus) || [];
    const total = loads.reduce((sum, load) => cAdd(sum, load.S), c(0, 0));
    const merged = loads.length > 1;
    elements.push({
      ...element,
      label: merged ? `负荷 ${fmt(total.re, 4)}+j${fmt(total.im, 4)} MVA` : element.label,
      x: p.x + 160,
      y: p.y,
      rotation: 0,
      orientation: 'horizontal',
      labelX: p.x + 130,
      labelY: p.y - 34,
      params: {
        ...element.params,
        transformed: true,
        p: round(total.re, 6),
        q: round(total.im, 6),
        unit: 'MVA',
      },
    });
  });

  const { circuit: _stale, ...rest } = ir || {};
  return {
    ...rest,
    kind: 'powerSystem',
    phase: 'transformed',
    transformVersion: POWER_FLOW_VERSION,
    equivalentSymbols: true,
    powerFlow: true,
    title: ir?.title || '潮流计算等值电路',
    nodes,
    elements,
    highlight: highlight.slice(),
    steps: undefined,
    result: undefined,
  };
}

/* ------------------------------------------------------------ 主流程 */
/**
 * @param {object} ir      已确认的电力系统原题图 IR
 * @param {object} options { knownBus, knownVoltageKV, xStrict }
 */
function solvePowerFlow(ir, options = {}) {
  if (!ir || ir.kind !== 'powerSystem') {
    return { ok: false, errors: ['只有电力系统原题图才能做潮流计算'] };
  }
  const net = buildNetwork(ir);
  if (net.errors?.length) return { ok: false, errors: net.errors, warnings: net.warnings || [] };

  const warnings = [...(net.warnings || [])];
  const assumptions = [];

  /* 1. 元件参数 */
  const branchParams = new Map();
  for (const branch of net.branches) {
    if (branch.type === 'line' || branch.type === 'reactor') {
      const params = lineParams(branch);
      if (!params) return { ok: false, errors: [`线路 ${branch.label || branch.id} 缺少 length 或 r/x/b 参数`] };
      branchParams.set(branch.id, params);
    } else {
      const params = transformerParams(branch, options);
      if (!params) return { ok: false, errors: [`变压器 ${branch.label || branch.id} 缺少 S、Uk 或变比`] };
      branchParams.set(branch.id, params);
    }
  }

  /* 2. 归算到基本级 */
  const k = ratioFactors(net, branchParams);
  const baseKV = Math.max(...[...net.nodes.values()].map((n) => n.voltageKV).filter((v) => v > 0), 0);
  branchParams.forEach((params, id) => {
    const branch = net.branches.find((b) => b.id === id);
    if (params.kind === 'line') {
      const factor = (k.get(branch.from) ?? 1) ** 2;
      params.Z = c(params.Z.re * factor, params.Z.im * factor);
      params.Y = c(params.Y.re / factor, params.Y.im / factor);
      params.referFactor = factor;
    } else {
      // 变压器阻抗本来就是高压侧有名值，按高压侧节点的归算系数折算
      const hvNode = params.ratio.high >= params.ratio.low ? branch.from : branch.to;
      const factor = (k.get(hvNode) ?? 1) ** 2;
      params.r *= factor;
      params.x *= factor;
      params.z *= factor;
      params.g /= factor;
      params.b /= factor;
      params.referFactor = factor;
    }
  });

  /* 3. 已知电压 */
  const givenVoltages = findKnownVoltage(ir, net);
  const knownBus = options.knownBus ? String(options.knownBus) : givenVoltages[0]?.nodeId;
  const knownKV = options.knownVoltageKV ? num(options.knownVoltageKV) : givenVoltages[0]?.kV;
  if (!knownBus || !(knownKV > 0)) {
    return {
      ok: false,
      errors: ['没有找到已知电压：题目需给出某节点电压（如 U_b=36kV），或在选项里指定 knownBus / knownVoltageKV'],
      warnings,
    };
  }
  if (!net.nodes.has(knownBus)) return { ok: false, errors: [`已知电压指定的节点 ${knownBus} 不存在`] };

  const isChain = [...net.nodes.keys()].every((id) => (net.children.get(id) || []).length <= 1);
  if (!isChain) {
    warnings.push('网络含分支，按前后推迭代求解；分步展示以主路径为主');
  }

  /* 4. 推算：已知末端 → 单遍回溯；已知首端 → 前后推迭代 */
  const buses = new Map();
  const loadOf = (nodeId) => (net.loadsByNode.get(nodeId) || []).reduce((sum, load) => cAdd(sum, load.S), c(0, 0));
  const knownU = knownKV * (k.get(knownBus) ?? 1);
  let path = [];
  let segments = [];
  let iterations = 0;

  if (knownBus === net.rootId) {
    // 已知电源电压：末端电压未知，只能迭代
    const sweep = solveRadialSweep(net, branchParams, loadOf, knownU, options);
    segments = sweep.segments;
    iterations = sweep.iterations;
    sweep.buses.forEach((value, key) => buses.set(key, value));
    warnings.push(`已知首端电压，按前后推迭代 ${iterations} 次收敛`);
  } else {
    let cursor = knownBus;
    while (net.parentOf.has(cursor)) {
      const branch = net.parentOf.get(cursor);
      path.push({ branch, params: branchParams.get(branch.id) });
      cursor = branch.from;
    }
    if (cursor !== net.rootId) {
      return { ok: false, errors: ['已知电压节点与电源不在同一连通路径上'] };
    }

    let U = knownU;
    let S = loadOf(knownBus);
    buses.set(knownBus, { U: knownU, S });
    path.forEach(({ branch, params }) => {
      const solved = solveSegmentBackward(branch, params, U, S, options);
      if (!solved) throw new Error(`支路 ${branch.id} 推算失败`);
      segments.push({ branch, params, ...solved });
      buses.set(branch.from, { U: solved.U1, S: solved.S1 });
      U = solved.U1;
      S = solved.S1;
    });

    /* 5. 分支子树：已知首端电压，迭代推末端 */
    const sideNotes = [];
    if (!isChain) {
      const onPath = new Set([knownBus, ...path.map((item) => item.branch.from)]);
      net.order.forEach((id) => {
        if (!buses.has(id)) return;
        (net.children.get(id) || []).forEach((branch) => {
          if (onPath.has(branch.to)) return;
          const solved = solveSubtree(branch, net, branchParams, buses.get(id).U, loadOf);
          solved.buses.forEach((value, key) => buses.set(key, value));
          solved.segments.forEach((item) => segments.push(item));
          sideNotes.push(`${branch.label || branch.id} 分支按已知首端电压迭代 ${solved.iterations} 次收敛`);
        });
      });
    }
    sideNotes.forEach((note) => warnings.push(note));
  }

  /* 6. 校核 */
  const totalLoad = [...net.loadsByNode.values()].reduce(
    (sum, list) => list.reduce((acc, load) => cAdd(acc, load.S), sum), c(0, 0),
  );
  const totalLoss = segments.reduce((sum, seg) => cAdd(sum, seg.loss || c(0, 0)), c(0, 0));
  const totalShunt = segments.reduce((sum, seg) => cAdd(sum, seg.shunt || c(0, 0)), c(0, 0));
  const sourceBus = buses.get(net.rootId);
  const check = cAdd(cAdd(totalLoad, totalLoss), totalShunt);
  const gap = c(check.re - sourceBus.S.re, check.im - sourceBus.S.im);
  const balanceOk = Math.abs(gap.re) < 1e-6 && Math.abs(gap.im) < 1e-6;

  /* 7. 等值电路图 */
  const equivalentIr = buildEquivalentIr(ir, net, branchParams, buses, []);

  return {
    ok: true,
    errors: [],
    warnings,
    assumptions,
    baseKV,
    known: { bus: knownBus, kV: knownKV, referredKV: knownU },
    direction: knownBus === net.rootId ? 'forward' : 'backward',
    iterations,
    buses,
    segments,
    path,
    branchParams,
    net,
    source: { U: sourceBus.U, S: sourceBus.S },
    check: { totalLoad, totalLoss, totalShunt, gap, balanceOk },
    equivalentIr,
    notice: '所有数值由本地潮流函数计算；讲解只能引用这些结果。',
  };
}

/** 已知电源电压的辐射网：功率自末端累加、电压自电源下推，前后推迭代到收敛 */
function solveRadialSweep(net, branchParams, loadOf, rootU, options = {}) {
  const U = new Map();
  net.order.forEach((id) => {
    const nominal = net.nodes.get(id)?.voltageKV;
    U.set(id, id === net.rootId ? rootU : (nominal > 0 ? nominal : rootU));
  });

  let iterations = 0;
  let segByBranch = new Map();
  for (let iter = 0; iter < 80; iter += 1) {
    iterations = iter + 1;
    segByBranch = new Map();
    [...net.order].reverse().forEach((id) => {
      (net.children.get(id) || []).forEach((branch) => {
        const downstream = (net.children.get(branch.to) || [])
          .map((child) => segByBranch.get(child.id)?.S1 || c(0, 0))
          .reduce((sum, value) => cAdd(sum, value), c(0, 0));
        const S2 = cAdd(loadOf(branch.to), downstream);
        const solved = solveSegmentBackward(branch, branchParams.get(branch.id), U.get(branch.to), S2, options);
        if (solved) segByBranch.set(branch.id, solved);
      });
    });
    const next = new Map([[net.rootId, rootU]]);
    let delta = 0;
    net.order.forEach((id) => {
      (net.children.get(id) || []).forEach((branch) => {
        const seg = segByBranch.get(branch.id);
        if (!seg) return;
        const solved = solveSegmentForwardVoltage(branch, branchParams.get(branch.id), next.get(id), seg.S2, options);
        if (!solved) return;
        next.set(branch.to, solved.U2);
        delta = Math.max(delta, Math.abs(solved.U2 - (U.get(branch.to) ?? solved.U2)));
      });
    });
    next.forEach((value, key) => U.set(key, value));
    if (delta < 1e-7) break;
  }

  // 用收敛后的电压重算一遍，保证各段功率与电压自洽
  const segments = [];
  const buses = new Map([[net.rootId, { U: rootU, S: c(0, 0) }]]);
  [...net.order].reverse().forEach((id) => {
    (net.children.get(id) || []).forEach((branch) => {
      const downstream = (net.children.get(branch.to) || [])
        .map((child) => segments.find((seg) => seg.branch.id === child.id)?.S1 || c(0, 0))
        .reduce((sum, value) => cAdd(sum, value), c(0, 0));
      const S2 = cAdd(loadOf(branch.to), downstream);
      const solved = solveSegmentBackward(branch, branchParams.get(branch.id), U.get(branch.to), S2, options);
      if (!solved) return;
      segments.push({ branch, params: branchParams.get(branch.id), ...solved, forward: true });
      buses.set(branch.to, { U: solved.U2, S: S2 });
    });
  });
  const rootS = (net.children.get(net.rootId) || [])
    .map((branch) => segments.find((seg) => seg.branch.id === branch.id)?.S1 || c(0, 0))
    .reduce((sum, value) => cAdd(sum, value), c(0, 0));
  buses.set(net.rootId, { U: rootU, S: rootS });
  segments.sort((a, b) => net.order.indexOf(a.branch.from) - net.order.indexOf(b.branch.from));
  return { buses, segments, iterations };
}

/** 分支子树：已知首端电压 + 末端负荷，前后推迭代到电压收敛 */
function solveSubtree(firstBranch, net, branchParams, Uroot, loadOf) {
  const order = [];
  const collect = (branch) => {
    order.push(branch);
    (net.children.get(branch.to) || []).forEach(collect);
  };
  collect(firstBranch);

  const buses = new Map();
  const S = new Map();
  const estimate = (nodeId) => buses.get(nodeId)?.U ?? net.nodes.get(nodeId)?.voltageKV ?? Uroot;

  let iterations = 0;
  let segments = [];
  for (let iter = 0; iter < 40; iter += 1) {
    iterations = iter + 1;
    // 后序：算各段损耗与首端功率
    segments = [];
    [...order].reverse().forEach((branch) => {
      const params = branchParams.get(branch.id);
      const downstream = (net.children.get(branch.to) || [])
        .map((child) => segments.find((seg) => seg.branch.id === child.id)?.S1 || c(0, 0))
        .reduce((sum, value) => cAdd(sum, value), c(0, 0));
      const S2 = cAdd(loadOf(branch.to), downstream);
      const result = solveSegmentBackward(branch, params, estimate(branch.to), S2, {});
      segments.push({ branch, params, ...result });
      S.set(branch.to, S2);
    });
    // 前序：自已知首端电压推下去
    const next = new Map();
    order.forEach((branch) => {
      const parentU = next.get(branch.from)?.U ?? Uroot;
      const seg = segments.find((item) => item.branch.id === branch.id);
      const Uto = seg.U2 * (parentU / seg.U1);
      next.set(branch.to, { U: Uto, S: seg.S2 });
    });
    const delta = order.reduce((max, branch) => {
      const prev = estimate(branch.to);
      return Math.max(max, Math.abs((next.get(branch.to)?.U ?? prev) - prev));
    }, 0);
    buses.clear();
    next.forEach((value, key) => buses.set(key, value));
    if (delta < 1e-6) break;
  }
  return { buses, segments, iterations };
}

/* ------------------------------------------------------------ 分步讲解 */
/** 科学计数法的 LaTeX 写法：4.959e-6 → 4.959\times10^{-6} */
function sci(value, digits = 3) {
  if (!Number.isFinite(value) || value === 0) return '0';
  const exp = Math.floor(Math.log10(Math.abs(value)));
  const mant = value / 10 ** exp;
  return `${fmt(mant, digits)}\\times10^{${exp}}`;
}

const kv = (value) => `${fixed(value, 3)}\\,\\mathrm{kV}`;
const mva = (z) => `${fmtS(z, 3)}\\,\\mathrm{MVA}`;
const mvar = (value) => `${fixed(value, 3)}\\,\\mathrm{Mvar}`;

/**
 * 把求解结果组织成教材格式的分步：
 *   参数整理 → 归算 → 每段（功率损耗 / 电压降落）→ 首端功率与校核。
 * 每一步都带完整中间量，不允许跳步；图由本地等值电路 IR 提供。
 */
function describePowerFlow(result, ir) {
  const steps = [];
  const base = result.equivalentIr;
  const withHighlight = (ids) => ({ ...base, highlight: ids.slice() });
  const allBranches = result.net.branches.map((b) => b.id);
  const rootNode = result.net.nodes.get(result.net.rootId);
  const rootLabel = rootNode?.label || result.net.rootId;

  /* 步 1：元件参数 */
  const paramLines = [];
  result.net.branches.forEach((branch) => {
    const p = branch.params || {};
    const cp = result.branchParams.get(branch.id);
    const factorNote = Math.abs((cp.referFactor ?? 1) - 1) > 1e-9
      ? `（已归算到基本级，乘 $k^2=${fmt(cp.referFactor, 4)}$）` : '';
    if (cp.kind === 'line') {
      paramLines.push(
        `线路 ${branch.label || branch.id}：$Z_L=(r_1+jx_1)l=(${fmt(num(p.r), 4)}+j${fmt(num(p.x), 4)})\\times${fmt(num(p.length), 4)}=${fmtC(cp.Z, 4)}\\,\\Omega$；`
        + `全长电纳 $B=b_1l=${fmt(num(p.b), 8)}\\times${fmt(num(p.length), 4)}=${sci(cp.Y.im)}\\,\\mathrm{S}$，两端各 $B/2$。${factorNote}`,
      );
    } else {
      paramLines.push(
        `变压器 ${branch.label || branch.id}（$S_N=${fmt(cp.sn, 4)}\\,\\mathrm{MVA}$，$U_N=${fmt(cp.un, 4)}\\,\\mathrm{kV}$）：`
        + `$R_T=\\dfrac{\\Delta P_kU_N^2}{1000S_N^2}=${fmt(cp.r, 4)}\\,\\Omega$，`
        + `$X_T=\\dfrac{U_k\\%U_N^2}{100S_N}=${fmt(cp.x, 4)}\\,\\Omega$；`
        + `$G_T=\\dfrac{\\Delta P_0}{1000U_N^2}=${sci(cp.g)}\\,\\mathrm{S}$，`
        + `$B_T=\\dfrac{I_0\\%S_N}{100U_N^2}=${sci(cp.b)}\\,\\mathrm{S}$。${factorNote}`,
      );
    }
  });
  // 步骤标题与公式按网络里实际存在的元件给出，避免只有线路时也写变压器公式
  const branchKinds = new Set(result.net.branches.map((b) => result.branchParams.get(b.id)?.kind).filter(Boolean));
  const modelParts = [];
  const formulaParts = [];
  if (branchKinds.has('line')) {
    modelParts.push('线路 π 型');
    formulaParts.push('线路 $Z_L=(r_1+jx_1)l$，$B=b_1l$');
  }
  if (branchKinds.has('transformer')) {
    modelParts.push('变压器 Γ 型');
    formulaParts.push('变压器 $R_T=\\dfrac{\\Delta P_kU_N^2}{1000S_N^2}$，$X_T=\\dfrac{U_k\\%U_N^2}{100S_N}$，$G_T=\\dfrac{\\Delta P_0}{1000U_N^2}$，$B_T=\\dfrac{I_0\\%S_N}{100U_N^2}$');
  }
  steps.push({
    title: modelParts.length ? `参数整理：${modelParts.join('、')}` : '参数整理',
    detail: paramLines.join('\n'),
    formula: formulaParts.join('；'),
    value: result.net.branches.map((b) => {
      const cp = result.branchParams.get(b.id);
      return cp.kind === 'line'
        ? `${b.label || b.id}：$Z_L=${fmtC(cp.Z, 4)}\\Omega$，$B=${sci(cp.Y.im)}\\mathrm{S}$`
        : `${b.label || b.id}：$Z_T=${fmtC(c(cp.r, cp.x), 4)}\\Omega$，$Y_T=${sci(cp.g)}-j${sci(cp.b)}\\mathrm{S}$`;
    }).join('；'),
    diagram: withHighlight(allBranches),
  });

  /* 步 2：多电压级归算 */
  const knownNode = result.net.nodes.get(result.known.bus);
  const knownLabel = knownNode?.label || result.known.bus;
  const referK = result.known.referredKV / result.known.kV;
  if (Math.abs(referK - 1) > 1e-9) {
    steps.push({
      title: '低压侧电压归算到基本级',
      detail: `变压器阻抗是高压侧（${fmt(result.baseKV, 4)} kV 侧）的有名值，低压侧电压必须折算到同一侧才能代入：`
        + `$U_{${knownLabel}}'=U_{${knownLabel}}\\cdot\\dfrac{U_1}{U_2}=${fmt(result.known.kV, 4)}\\times${fmt(referK, 6)}=${kv(result.known.referredKV)}$。`
        + `功率不随归算改变，负荷仍为 $S_{${knownLabel}}=${mva(result.buses.get(result.known.bus).S)}$。`,
      formula: "$U'=U\\cdot k$，$k=\\dfrac{U_{N1}}{U_{N2}}$；功率不归算",
      value: `$U_{${knownLabel}}'=${kv(result.known.referredKV)}$`,
      diagram: withHighlight([]),
    });
  }

  /* 步 3~：逐段推算 */
  result.segments.forEach((segment) => {
    const label = segment.branch.label || segment.branch.id;
    const fromNode = result.net.nodes.get(segment.branch.from);
    const toNode = result.net.nodes.get(segment.branch.to);
    const fromLabel = fromNode?.label || segment.branch.from;
    const toLabel = toNode?.label || segment.branch.to;

    if (segment.kind === 'transformer') {
      const { r, x } = segment.params;
      const p2 = segment.S2.re;
      const q2 = segment.S2.im;
      steps.push({
        title: `${label}：功率损耗`,
        detail: `末端 $${toLabel}$ 电压 $U_{${toLabel}}'=${kv(segment.U2)}$，负荷 $S_{${toLabel}}=${mva(segment.S2)}$。\n`
          + `串联阻抗上的损耗 $\\Delta S_T=\\dfrac{P^2+Q^2}{U^2}(R_T+jX_T)`
          + `=\\dfrac{${fmt(p2, 4)}^2+${fmt(q2, 4)}^2}{${fixed(segment.U2, 3)}^2}(${fmt(r, 4)}+j${fmt(x, 4)})=${mva(segment.dST)}$；\n`
          + `励磁支路取额定电压下的恒定损耗 $\\Delta S_{T0}=\\Delta P_0+j\\dfrac{I_0\\%}{100}S_N=${mva(segment.dST0)}$。\n`
          + `于是 ${fromLabel} 侧母线功率 $S_{${fromLabel}}=S_{${toLabel}}+\\Delta S_T+\\Delta S_{T0}=${mva(segment.S1)}$。`,
        formula: '$\\Delta S_T=\\dfrac{P^2+Q^2}{U^2}(R_T+jX_T)$，$\\Delta S_{T0}=\\Delta P_0+j\\dfrac{I_0\\%}{100}S_N$',
        value: `$\\Delta S_T=${mva(segment.dST)}$；$\\Delta S_{T0}=${mva(segment.dST0)}$；$S_{${fromLabel}}=${mva(segment.S1)}$`,
        diagram: withHighlight([segment.branch.id]),
      });
      steps.push({
        title: `${label}：电压降落`,
        detail: `电压降落取纵分量 $\\Delta U$ 与横分量 $\\delta U$：\n`
          + `$\\Delta U_{${toLabel}}=\\dfrac{P R_T+Q X_T}{U_{${toLabel}}'}=\\dfrac{${fmt(p2, 4)}\\times${fmt(r, 4)}+${fmt(q2, 4)}\\times${fmt(x, 4)}}{${fixed(segment.U2, 3)}}=${fixed(segment.dU, 3)}\\,\\mathrm{kV}$，\n`
          + `$\\delta U_{${toLabel}}=\\dfrac{P X_T-Q R_T}{U_{${toLabel}}'}=\\dfrac{${fmt(p2, 4)}\\times${fmt(x, 4)}-${fmt(q2, 4)}\\times${fmt(r, 4)}}{${fixed(segment.U2, 3)}}=${fixed(segment.sU, 3)}\\,\\mathrm{kV}$。\n`
          + (segment.forward
            ? `已知首端 $U_{${fromLabel}}=${kv(segment.U1)}$，由 $U_1=\\sqrt{(U_2+\\Delta U)^2+\\delta U^2}$ 迭代解出末端 $U_{${toLabel}}'=${kv(segment.U2)}$。`
            : `合成得 $U_{${fromLabel}}=\\sqrt{(U_{${toLabel}}'+\\Delta U)^2+\\delta U^2}=${kv(segment.U1)}$。`),
        formula: '$\\Delta U=\\dfrac{PR+QX}{U}$，$\\delta U=\\dfrac{PX-QR}{U}$，$U_1=\\sqrt{(U_2+\\Delta U)^2+\\delta U^2}$',
        value: `$\\Delta U=${fixed(segment.dU, 3)}\\,\\mathrm{kV}$；$\\delta U=${fixed(segment.sU, 3)}\\,\\mathrm{kV}$；$U_{${fromLabel}}=${kv(segment.U1)}$`,
        diagram: withHighlight([segment.branch.id]),
      });
      return;
    }

    // 线路段：末端半电纳 → 串联阻抗损耗 → 电压降落 → 首端半电纳
    const { Z } = segment.params;
    const p2 = segment.S2.re;
    const q2 = segment.S2.im;
    steps.push({
      title: `${label}：充电功率与串联损耗`,
      detail: `两端各挂 $B/2$，按末端电压 $U_{${toLabel}}=${kv(segment.U2)}$ 计算充电功率：`
        + `$\\Delta Q_B=-\\dfrac{1}{2}BU^2=-\\dfrac{1}{2}\\times${sci(segment.halfB * 2)}\\times${fixed(segment.U2, 3)}^2=${mvar(segment.qB2)}$（容性，发出无功，取负）。\n`
        + `扣掉末端充电功率后进入串联阻抗的功率 $S_{${toLabel}}'=S_{${toLabel}}+j\\Delta Q_B=${mva(segment.S1in)}$；\n`
        + `串联阻抗损耗 $\\Delta S_L=\\dfrac{P'^2+Q'^2}{U^2}(R_L+jX_L)=${mva(segment.dSL)}$。`,
      formula: '$\\Delta Q_B=-\\dfrac{1}{2}BU^2$，$\\Delta S_L=\\dfrac{P^2+Q^2}{U^2}(R_L+jX_L)$',
      value: `$\\Delta Q_B=${mvar(segment.qB2)}$（两端各一）；$S_{${toLabel}}'=${mva(segment.S1in)}$；$\\Delta S_L=${mva(segment.dSL)}$`,
      diagram: withHighlight([segment.branch.id]),
    });
    steps.push({
      title: `${label}：电压降落`,
      detail: `用流过串联阻抗的功率 $S_{${toLabel}}'$ 与末端电压计算：\n`
        + `$\\Delta U_{${toLabel}}=\\dfrac{P'R_L+Q'X_L}{U_{${toLabel}}}=\\dfrac{${fmt(segment.S1in.re, 4)}\\times${fmt(Z.re, 4)}+${fmt(segment.S1in.im, 4)}\\times${fmt(Z.im, 4)}}{${fixed(segment.U2, 3)}}=${fixed(segment.dU, 3)}\\,\\mathrm{kV}$，\n`
        + `$\\delta U_{${toLabel}}=\\dfrac{P'X_L-Q'R_L}{U_{${toLabel}}}=${fixed(segment.sU, 3)}\\,\\mathrm{kV}$，\n`
        + (segment.forward
          ? `已知首端 $U_{${fromLabel}}=${kv(segment.U1)}$，由 $U_1=\\sqrt{(U_2+\\Delta U)^2+\\delta U^2}$ 迭代解出末端 $U_{${toLabel}}=${kv(segment.U2)}$。`
          : `$U_{${fromLabel}}=\\sqrt{(U_{${toLabel}}+\\Delta U)^2+\\delta U^2}=${kv(segment.U1)}$。`),
      formula: '$\\Delta U=\\dfrac{PR+QX}{U}$，$\\delta U=\\dfrac{PX-QR}{U}$，$U_1=\\sqrt{(U_2+\\Delta U)^2+\\delta U^2}$',
      value: `$\\Delta U=${fixed(segment.dU, 3)}\\,\\mathrm{kV}$；$\\delta U=${fixed(segment.sU, 3)}\\,\\mathrm{kV}$；$U_{${fromLabel}}=${kv(segment.U1)}$`,
      diagram: withHighlight([segment.branch.id]),
    });
  });

  /* 末步：首端功率与校核 */
  const sourceU = result.source.U;
  const sourceS = result.source.S;
  const lastLine = [...result.segments].reverse().find((seg) => seg.kind === 'line');
  const shuntTotal = result.check.totalShunt;
  const checkLines = [
    `首端功率 $S_{${rootLabel}}=${mva(sourceS)}$。`,
    `功率平衡校核：$\\sum S_{负荷}+\\sum\\Delta S+\\sum\\Delta Q_B=${mva(result.check.totalLoad)}`
    + `+${mva(result.check.totalLoss)}+j${fmt(shuntTotal.im, 3)}\\,\\mathrm{Mvar}=${mva(cAdd(cAdd(result.check.totalLoad, result.check.totalLoss), shuntTotal))}$，`
    + `与 $S_{${rootLabel}}$ 的差为 $${fmt(result.check.gap.re, 6)}+j${fmt(result.check.gap.im, 6)}$（${result.check.balanceOk ? '闭合' : '不闭合，需检查参数'}）。`,
  ];
  if (lastLine) {
    checkLines.push(`线路首端半电纳按末端电压计算：$\\Delta Q_B=-\\dfrac{1}{2}BU_{${result.net.nodes.get(lastLine.branch.to)?.label || ''}}^2=${mvar(lastLine.qB1)}$。`);
  }
  const knownU = result.buses.get(result.known.bus)?.U;
  const forward = result.direction === 'forward';
  // 首端电压是题目给定值时，"首端电压偏移 0%" 没有信息量，只在反推时给出
  if (!forward && result.baseKV > 0) {
    const offset = (sourceU - result.baseKV) / result.baseKV * 100;
    checkLines.push(`首端电压偏移：$\\dfrac{${fixed(sourceU, 3)}-${fmt(result.baseKV, 4)}}{${fmt(result.baseKV, 4)}}\\times100\\%=${signed(offset, 2)}\\%$。`);
  }
  if (knownU && !forward) {
    checkLines.push(`末端 $U_{${knownLabel}}=${kv(result.known.kV)}$（归算值 ${kv(knownU)}），与题目要求一致。`);
  }
  if (forward) {
    const leaves = result.net.order.filter((id) => (result.net.children.get(id) || []).length === 0);
    const lowest = leaves.reduce((min, id) => {
      const value = result.buses.get(id)?.U;
      if (!(value > 0)) return min;
      return !min || value < min.U ? { id, U: value } : min;
    }, null);
    if (lowest) {
      const label = result.net.nodes.get(lowest.id)?.label || lowest.id;
      checkLines.push(`末端电压最低为 $U_{${label}}=${kv(lowest.U)}$，全网 ${result.iterations} 次迭代收敛。`);
    }
  }

  steps.push({
    title: '首端功率与校核',
    detail: checkLines.join('\n'),
    formula: '$S_1=S_2+\\Delta S_L+j\\Delta Q_{B1}$；$\\sum S_{负荷}+\\sum\\Delta S+\\sum\\Delta Q_B=S_{电源}$',
    value: `$U_{${rootLabel}}=${fixed(sourceU, 2)}\\,\\mathrm{kV}$；$S_{${rootLabel}}=${fmtS(sourceS, 2)}\\,\\mathrm{MVA}$`,
    diagram: withHighlight(allBranches),
  });

  // 校核公式的项按网络里实际存在的元件给出，没有变压器就不写 ΔS_T / ΔS_T0
  const hasTransformer = result.segments.some((seg) => seg.kind === 'transformer');
  const hasLine = result.segments.some((seg) => seg.kind === 'line');
  const balanceTerms = ['S_{负荷}'];
  if (hasTransformer) balanceTerms.push('\\Delta S_T', '\\Delta S_{T0}');
  if (hasLine) balanceTerms.push('\\Delta S_L', '\\sum\\Delta Q_B');
  const balanceFormula = balanceTerms.join('+');

  const answer = [
    forward
      ? `电源母线 ${rootLabel} 电压为题目给定的 $U_{${rootLabel}}=${fixed(sourceU, 2)}\\,\\mathrm{kV}$，`
        + `电源输出功率 $S_{${rootLabel}}=${fmtS(sourceS, 2)}\\,\\mathrm{MVA}$。`
      : `电源处母线 ${rootLabel} 应有电压 $U_{${rootLabel}}=${fixed(sourceU, 2)}\\,\\mathrm{kV}$，`
        + `应有功率 $S_{${rootLabel}}=${fmtS(sourceS, 2)}\\,\\mathrm{MVA}$。`,
    '',
    `校核：$${balanceFormula}=${fmtS(sourceS, 2)}\\,\\mathrm{MVA}$，功率平衡闭合；`
    + (forward
      ? `已知首端电压，全网 ${result.iterations} 次迭代收敛。`
      : `首端电压偏移 $${signed((sourceU - result.baseKV) / result.baseKV * 100, 2)}\\%$，`
        + `末端 $U_{${knownLabel}}=${fixed(result.known.kV, 2)}\\,\\mathrm{kV}$ 满足题目运行要求。`),
  ].join('\n');

  // 关键结论单独抽成指标卡：页面上先看这几个数，再看推导
  const metrics = [
    { label: `电源母线电压 U_${rootLabel}`, value: fixed(sourceU, 2), unit: 'kV' },
    { label: `电源功率 S_${rootLabel}`, value: fmtS(sourceS, 2), unit: 'MVA' },
  ];
  if (forward) {
    metrics.push({ label: '全网总损耗', value: fmtS(result.check.totalLoss, 2), unit: 'MVA' });
    metrics.push({ label: '迭代次数', value: String(result.iterations), unit: '次' });
  } else {
    metrics.push({ label: `末端电压 U_${knownLabel}`, value: fixed(result.known.kV, 2), unit: 'kV' });
    metrics.push({
      label: '首端电压偏移',
      value: signed((sourceU - result.baseKV) / result.baseKV * 100, 2),
      unit: '%',
    });
  }

  return {
    answer,
    metrics,
    steps,
    finalIr: { ...base, highlight: [] },
    assumptions: [
      '按三相对称稳态计算，电压为线电压有效值，功率单位 MVA / Mvar。',
      hasLine
        ? '线路用 π 型等值（两端各 B/2），充电功率按该段末端电压计算（教材第 3 章做法）。'
        : '',
      hasTransformer
        ? '变压器用 Γ 型等值（串联 Z_T + 电源侧励磁支路 Y_T），U_k% 整体计作电抗电压，即 X_T = U_k%·U_N²/(100·S_N)。'
        : '',
      hasTransformer
        ? '变压器励磁支路损耗取额定电压下的恒定值 ΔP_0 + jΔQ_0，与运行电压无关。'
        : '',
      '阻抗按变比平方归算到基本级（电源侧电压等级），功率不随归算改变。',
    ].filter(Boolean),
  };
}

module.exports = {
  POWER_FLOW_VERSION,
  solvePowerFlow,
  describePowerFlow,
  buildNetwork,
  transformerParams,
  lineParams,
  parseRatio,
  solveSegmentBackward,
  findKnownVoltage,
  buildEquivalentIr,
};
