'use strict';

/**
 * 电力系统等值电路的确定性排版。
 *
 * 为什么不直接信模型给的坐标：模型给 x/y 时经常把母线竖起来、把元件放到导线外、
 * 或者把环网拉成一条歪斜的长线，排线算法再努力也救不回来。
 * 所以这里只信「拓扑」（from/to），坐标全部由代码算：
 *
 * 1. 广度优先分层：电源在最左，负荷在最右；
 * 2. 每个节点挑一条「脊线」子支路，把 y 与它对齐 —— 主干因此是一条直线；
 * 3. 其余分支按 ROW 往下挂，环网自然收成一个矩形（上边=脊线，右边=环网联络线）；
 * 4. 元件骑在「离开起点的那一段」上，方向与导线一致，导线因此是直的或单折；
 * 5. 最后整体吸附到网格并平移到原点附近。
 */

const GRID = 20;
// 5：单端元件（负荷）改为挂到所在母线右侧，旧的缓存图需要重排一次
const LAYOUT_VERSION = 5;
const COL = 200;
const ROW = 210;
const ELEM_HALF = 66;
const OFFSET = ELEM_HALF + 40; // 元件中心离起点的距离
const NODE_TYPES = new Set(['junction', 'bus', 'port']);

const num = (value, fallback = 0) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};
const key = (value) => String(value ?? '');
const snap = (value) => Math.round(num(value) / GRID) * GRID;

function buildGraph(nodes, elements) {
  const byId = new Map(nodes.map((n) => [key(n.id), n]));
  const children = new Map();
  const parents = new Map();
  nodes.forEach((n) => { children.set(key(n.id), []); parents.set(key(n.id), []); });
  const valid = [];
  elements.forEach((e) => {
    const from = key(e.from);
    const to = key(e.to);
    if (!byId.has(from) || !byId.has(to) || from === to) return;
    const list = children.get(from);
    if (list.includes(to)) return; // 同一对节点之间只画一根（并联支路合并）
    list.push(to);
    parents.get(to).push(from);
    valid.push(e);
  });
  return { byId, children, parents, valid };
}

/** 广度优先分层；没有入边的节点（电源 / 孤立母线）作为第 0 层 */
function assignLevels(nodes, graph) {
  const level = new Map();
  const roots = nodes.filter((n) => (graph.parents.get(key(n.id)) || []).length === 0);
  const queue = [];
  const push = (id) => {
    if (level.has(id)) return;
    level.set(id, 0);
    queue.push(id);
  };
  (roots.length ? roots : nodes).forEach((n) => push(key(n.id)));
  while (queue.length) {
    const id = queue.shift();
    const base = level.get(id);
    (graph.children.get(id) || []).forEach((to) => {
      if (level.has(to)) return;
      level.set(to, base + 1);
      queue.push(to);
    });
  }
  // 完全没有连线的节点也要有位置，挂在最后一层右侧
  const maxLevel = Math.max(0, ...level.values());
  nodes.forEach((n) => { if (!level.has(key(n.id))) level.set(key(n.id), maxLevel); });
  return level;
}

/** 子树规模：用来挑「脊线」，大支路走直线，小支路往下挂 */
function computeSubtree(nodes, graph, level) {
  const order = nodes.slice().sort((a, b) => level.get(key(b.id)) - level.get(key(a.id)));
  const size = new Map(nodes.map((n) => [key(n.id), 1]));
  order.forEach((n) => {
    const id = key(n.id);
    const next = (graph.children.get(id) || []).filter((c) => level.get(c) === level.get(id) + 1);
    let total = 1;
    next.forEach((c) => { total += size.get(c) || 1; });
    size.set(id, total);
  });
  return size;
}

function assignPositions(nodes, graph, level, size) {
  const groups = new Map();
  nodes.forEach((n) => {
    const l = level.get(key(n.id));
    if (!groups.has(l)) groups.set(l, []);
    groups.get(l).push(n);
  });
  const levels = [...groups.keys()].sort((a, b) => a - b);
  const yOf = new Map();
  const spineOf = new Map(); // parentId -> spineChildId
  const siblingIndex = new Map(); // childId -> 在父节点分支里的序号（0 = 脊线）

  groups.forEach((group, l) => {
    group.sort((a, b) => {
      const sa = size.get(key(a.id)) || 1;
      const sb = size.get(key(b.id)) || 1;
      return sb - sa || key(a.id).localeCompare(key(b.id));
    });
    group.forEach((n) => {
      const id = key(n.id);
      const ps = (graph.parents.get(id) || []).filter((p) => level.get(p) === l - 1);
      ps.sort((a, b) => (size.get(b) || 1) - (size.get(a) || 1));
      if (!ps.length) { siblingIndex.set(id, 0); return; }
      const parent = ps[0];
      const list = (graph.children.get(parent) || [])
        .filter((c) => level.get(c) === l)
        .sort((a, b) => (size.get(b) || 1) - (size.get(a) || 1) || key(a).localeCompare(key(b)));
      const idx = Math.max(0, list.indexOf(id));
      if (idx === 0) spineOf.set(parent, id);
      siblingIndex.set(id, idx);
    });
  });

  levels.forEach((l) => {
    const group = groups.get(l);
    const desired = group.map((n) => {
      const id = key(n.id);
      const ps = (graph.parents.get(id) || []).filter((p) => yOf.has(p));
      if (!ps.length) return null;
      ps.sort((a, b) => (size.get(b) || 1) - (size.get(a) || 1));
      const parent = ps[0];
      const base = yOf.get(parent);
      const idx = siblingIndex.get(id) || 0;
      return base + idx * ROW;
    });
    const order = group.map((n, i) => ({ n, d: desired[i] }))
      .sort((a, b) => (a.d === null ? 1 : b.d === null ? -1 : a.d - b.d));
    let prev = null;
    order.forEach((item) => {
      let y = item.d;
      if (y === null) y = prev === null ? 0 : prev + ROW;
      if (prev !== null && y < prev + ROW) y = prev + ROW;
      yOf.set(key(item.n.id), y);
      prev = y;
    });
  });

  const minY = Math.min(...[...yOf.values()]);
  nodes.forEach((n) => {
    const id = key(n.id);
    n.x = snap(level.get(id) * COL);
    n.y = snap((yOf.get(id) || 0) - minY);
  });
  return spineOf;
}

/** 元件骑在导线上：同一行横放居中，同一列竖放居中，斜接的先竖后横 / 先横后竖 */
function placeElements(nodes, elements) {
  const byId = new Map(nodes.map((n) => [key(n.id), n]));
  const placed = [];
  elements.forEach((e) => {
    const a = byId.get(key(e.from));
    const b = byId.get(key(e.to));
    if (!a || !b) return;
    const dx = num(b.x) - num(a.x);
    const dy = num(b.y) - num(a.y);
    if (Math.abs(dy) < GRID * 1.5) {
      e.orientation = 'horizontal';
      e.rotation = 0;
      e.x = snap((num(a.x) + num(b.x)) / 2);
      e.y = snap(a.y);
    } else if (Math.abs(dx) < GRID * 1.5) {
      e.orientation = 'vertical';
      e.rotation = 90;
      e.x = snap(a.x);
      e.y = snap((num(a.y) + num(b.y)) / 2);
    } else if (Math.abs(dy) >= Math.abs(dx) * 0.6) {
      e.orientation = 'vertical';
      e.rotation = 90;
      e.x = snap(a.x);
      e.y = snap(num(a.y) + Math.sign(dy) * OFFSET);
    } else {
      e.orientation = 'horizontal';
      e.rotation = 0;
      e.x = snap(num(a.x) + Math.sign(dx) * OFFSET);
      e.y = snap(a.y);
    }
    // 同一个节点朝同一方向出去的多条支路会重叠：沿垂直方向错开
    let guard = 0;
    while (placed.some((p) => Math.abs(p.x - e.x) < 100 && Math.abs(p.y - e.y) < 100) && guard < 8) {
      if (e.rotation === 90) e.x = snap(e.x + (guard % 2 ? -60 : 60) * Math.ceil((guard + 1) / 2));
      else e.y = snap(e.y + (guard % 2 ? -60 : 60) * Math.ceil((guard + 1) / 2));
      guard += 1;
    }
    placed.push({ x: e.x, y: e.y });
  });
  // 负荷这类只有一端（to 为空）的元件不进图，端点补不齐就会被留在旧坐标上，
  // 于是从母线拉出一条横穿整张图的长线。统一挂到所在节点的右侧一小段。
  // 若右侧已经被某条支路的元件占了，就改挂到节点下方（教材里负荷也常画在母线下方）。
  elements.forEach((e) => {
    const a = byId.get(key(e.from));
    if (!a || byId.has(key(e.to))) return;
    e.rotation = 0;
    e.orientation = 'horizontal';
    e.x = snap(num(a.x) + OFFSET);
    e.y = snap(num(a.y));
    let guard = 0;
    while (placed.some((p) => Math.abs(p.x - e.x) < 100 && Math.abs(p.y - e.y) < 100) && guard < 4) {
      e.x = snap(num(a.x));
      e.y = snap(num(a.y) + (guard + 1) * (ROW / 2));
      e.rotation = 90;
      e.orientation = 'vertical';
      guard += 1;
    }
    placed.push({ x: e.x, y: e.y });
  });
}

/**
 * 排版一个电力系统 IR（nodes + elements）。
 * @param {object} ir 老 IR，至少包含 nodes / elements
 * @param {object} [options] { gridSize }
 * @returns {object} 新的 IR（nodes / elements 坐标已重算，其余字段原样保留）
 */
function layoutPowerIr(ir, options = {}) {
  const nodes = (Array.isArray(ir?.nodes) ? ir.nodes : []).map((n) => ({ ...n }));
  const elements = (Array.isArray(ir?.elements) ? ir.elements : []).map((e) => ({ ...e }));
  // 旧 circuit 是按旧坐标画的，重排后必须由调用方用 circuitFromPowerIr 重新投影；
  // 这里直接丢掉，避免下游拿到一份坐标与 nodes/elements 不一致的图。
  const { circuit: _stale, ...rest } = ir || {};
  if (!nodes.length) return { ...rest, nodes, elements, layoutVersion: LAYOUT_VERSION };
  const graph = buildGraph(nodes, elements);
  const level = assignLevels(nodes, graph);
  const size = computeSubtree(nodes, graph, level);
  assignPositions(nodes, graph, level, size);
  placeElements(nodes, elements);
  // 母线 / 节点永远横放：竖着的母线在原理图里没有意义
  nodes.forEach((n) => { n.rotation = 0; });
  return {
    ...rest,
    nodes,
    elements,
    gridSize: options.gridSize ?? ir?.gridSize,
    layoutVersion: LAYOUT_VERSION,
    autoLayout: true,
  };
}

const layoutApi = {
  LAYOUT_VERSION,
  GRID,
  COL,
  ROW,
  layoutPowerIr,
  layoutPowerGraph: layoutPowerIr,
  NODE_TYPES,
};

// 同时兼容主进程 / 测试的 require 与渲染端 Vite 的 ESM 引入：
// Vite dev 不会把源码里的 .cjs 转成 ESM，因此这里额外挂到 globalThis，
// 由 index.mjs 以副作用方式引入后读取，避免 dev 白屏。
if (typeof module !== "undefined" && module.exports) {
  module.exports = layoutApi;
}
if (typeof globalThis !== "undefined") {
  globalThis.__STUDYSTUDIO_CIRCUIT_LAYOUT__ = layoutApi;
}
