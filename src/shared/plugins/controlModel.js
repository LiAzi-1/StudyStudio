'use strict';
/**
 * 方框图 / 信号流图的不可变编辑模型与撤销历史。
 *
 * 约定：
 *   - 所有动作走 applyControlAction，失败时返回原 graph 引用（调用方据此判断“未变化”）；
 *   - 历史结构 { past, present, future, origin }，past 上限 100；
 *   - 「应用修改并重算」不写历史，past 跨应用保留（REQ-CTRL-101 / REQ-CTRL-103）。
 */

const { LIMITS, CONTROL_ERRORS } = require('./controlConstants.js');
const { parseGain } = require('./controlExpr.js');
const { normalizeControlGraph } = require('./controlBlockSolver.js');

function cloneNode(node) {
  return { ...node };
}

function cloneEdge(edge) {
  return { ...edge };
}

function cloneGraph(graph) {
  return {
    ...graph,
    nodes: graph.nodes.map(cloneNode),
    edges: graph.edges.map(cloneEdge),
    inputs: graph.inputs.slice(),
    outputs: graph.outputs.slice(),
  };
}

function fail(error) {
  return { ok: false, error };
}

function snap(value, gridSize) {
  const size = Math.max(5, Math.min(100, Number(gridSize) || 20));
  return Math.round(Number(value) / size) * size;
}

function nextNodeId(graph, type) {
  const prefix = type === 'sum' ? 'sum' : type === 'takeoff' ? 'tk' : type === 'output' ? 'out' : type === 'input' ? 'in' : 'blk';
  let index = graph.nodes.length + 1;
  let id = `${prefix}${index}`;
  const taken = new Set(graph.nodes.map((node) => node.id));
  while (taken.has(id)) {
    index += 1;
    id = `${prefix}${index}`;
  }
  return id;
}

function nextEdgeId(graph) {
  let index = graph.edges.length + 1;
  let id = `e${index}`;
  const taken = new Set(graph.edges.map((edge) => edge.id));
  while (taken.has(id)) {
    index += 1;
    id = `e${index}`;
  }
  return id;
}

/**
 * 执行一次编辑动作。
 * @param {object} graph
 * @param {{type:string}} action
 * @param {{readonly?:boolean, gridSize?:number, symbols?:object}} options
 */
function applyControlAction(graph, action, options = {}) {
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    return fail('图结构不可用');
  }
  if (options.readonly) return fail('只读模式');
  const type = String((action && action.type) || '');
  const gridSize = options.gridSize || graph.gridSize || 20;
  const symbols = options.symbols || {};

  switch (type) {
    case 'moveNodes': {
      const ids = Array.isArray(action.ids) ? action.ids : [];
      const dx = Number(action.dx) || 0;
      const dy = Number(action.dy) || 0;
      if (!ids.length) return fail('没有要移动的节点');
      const targets = new Set(ids);
      let changed = false;
      const nodes = graph.nodes.map((node) => {
        if (!targets.has(node.id) || node.locked) return node;
        changed = true;
        return {
          ...node,
          x: Math.max(0, Math.min(4000, snap(node.x + dx, gridSize))),
          y: Math.max(0, Math.min(4000, snap(node.y + dy, gridSize))),
        };
      });
      return changed ? { ok: true, graph: { ...graph, nodes } } : fail('节点已锁定或未移动');
    }
    case 'moveNodesTo': {
      const positions = Array.isArray(action.positions) ? action.positions : [];
      if (!positions.length) return fail('没有目标位置');
      const map = new Map(positions.map((item) => [item.id, item]));
      const nodes = graph.nodes.map((node) => {
        const target = map.get(node.id);
        if (!target || node.locked) return node;
        return {
          ...node,
          x: Math.max(0, Math.min(4000, snap(target.x, gridSize))),
          y: Math.max(0, Math.min(4000, snap(target.y, gridSize))),
        };
      });
      return { ok: true, graph: { ...graph, nodes } };
    }
    case 'addNode': {
      if (graph.nodes.length >= LIMITS.maxNodes) return fail(`节点上限 ${LIMITS.maxNodes}`);
      const nodeType = ['input', 'output', 'block', 'sum', 'takeoff', 'node'].includes(action.nodeType)
        ? action.nodeType
        : 'block';
      const id = nextNodeId(graph, nodeType);
      const node = {
        id,
        type: nodeType,
        label: String(action.label || '').slice(0, LIMITS.maxLabel),
        x: Math.max(0, Math.min(4000, snap(action.x, gridSize))),
        y: Math.max(0, Math.min(4000, snap(action.y, gridSize))),
        gain: nodeType === 'block' || nodeType === 'node' ? String(action.gain || '1').slice(0, LIMITS.maxGainText) : undefined,
        signs: nodeType === 'sum' ? (Array.isArray(action.signs) ? action.signs : ['+', '+']) : undefined,
        inputs: nodeType === 'sum' ? Math.max(1, Math.min(8, Number(action.inputs) || 2)) : undefined,
        locked: false,
      };
      if (nodeType === 'input') return { ok: true, graph: { ...graph, nodes: graph.nodes.concat(node), inputs: graph.inputs.concat(id) } };
      if (nodeType === 'output') return { ok: true, graph: { ...graph, nodes: graph.nodes.concat(node), outputs: graph.outputs.concat(id) } };
      return { ok: true, graph: { ...graph, nodes: graph.nodes.concat(node) } };
    }
    case 'deleteNodes': {
      const ids = new Set(Array.isArray(action.ids) ? action.ids : []);
      if (!ids.size) return fail('没有要删除的节点');
      const nodes = graph.nodes.filter((node) => !ids.has(node.id));
      const edges = graph.edges.filter((edge) => !ids.has(edge.from) && !ids.has(edge.to));
      return {
        ok: true,
        graph: {
          ...graph,
          nodes,
          edges,
          inputs: graph.inputs.filter((id) => !ids.has(id)),
          outputs: graph.outputs.filter((id) => !ids.has(id)),
        },
      };
    }
    case 'addEdge': {
      if (graph.edges.length >= LIMITS.maxEdges) return fail(`连线上限 ${LIMITS.maxEdges}`);
      const from = String(action.from || '');
      const to = String(action.to || '');
      const ids = new Set(graph.nodes.map((node) => node.id));
      if (!ids.has(from) || !ids.has(to)) return fail('连线端点不存在');
      if (from === to && graph.mode !== 'signalFlow') return fail('方框图不支持自回路');
      if (graph.edges.some((edge) => edge.from === from && edge.to === to && edge.toPort === (action.toPort || 'in'))) {
        return fail('重复连线');
      }
      const gain = String(action.gain === undefined || action.gain === null ? '1' : action.gain).slice(0, LIMITS.maxGainText);
      const parsed = parseGain(gain, { symbols });
      if (!parsed.ok) return fail(`增益无法解析：${parsed.error}`);
      return {
        ok: true,
        graph: {
          ...graph,
          edges: graph.edges.concat({
            id: nextEdgeId(graph),
            from,
            to,
            fromPort: String(action.fromPort || 'out'),
            toPort: String(action.toPort || 'in'),
            gain,
          }),
        },
      };
    }
    case 'deleteEdges': {
      const ids = new Set(Array.isArray(action.ids) ? action.ids : []);
      if (!ids.size) return fail('没有要删除的连线');
      return { ok: true, graph: { ...graph, edges: graph.edges.filter((edge) => !ids.has(edge.id)) } };
    }
    case 'setEdgeGain': {
      const target = graph.edges.find((edge) => edge.id === action.id);
      if (!target) return fail('连线不存在');
      const gain = String(action.gain === undefined || action.gain === null ? '' : action.gain).slice(0, LIMITS.maxGainText);
      const parsed = parseGain(gain, { symbols });
      if (!parsed.ok) return fail(`增益无法解析：${parsed.error}`);
      return {
        ok: true,
        graph: { ...graph, edges: graph.edges.map((edge) => (edge.id === action.id ? { ...edge, gain } : edge)) },
      };
    }
    case 'setNodeGain': {
      const target = graph.nodes.find((node) => node.id === action.id);
      if (!target) return fail('节点不存在');
      if (target.type !== 'block' && target.type !== 'node') return fail('只有环节可以设置增益');
      const gain = String(action.gain === undefined || action.gain === null ? '' : action.gain).slice(0, LIMITS.maxGainText);
      const parsed = parseGain(gain, { symbols });
      if (!parsed.ok) return fail(`增益无法解析：${parsed.error}`);
      return {
        ok: true,
        graph: { ...graph, nodes: graph.nodes.map((node) => (node.id === action.id ? { ...node, gain } : node)) },
      };
    }
    case 'setSumSigns': {
      const target = graph.nodes.find((node) => node.id === action.id);
      if (!target || target.type !== 'sum') return fail('只有求和点可以设置极性');
      const expected = Math.max(1, Math.min(8, Number(target.inputs) || 2));
      const signs = (Array.isArray(action.signs) ? action.signs : [])
        .slice(0, expected)
        .map((sign) => (sign === '-' || sign === '−' ? '-' : '+'));
      if (signs.length !== expected) return fail(`极性个数必须等于输入端口数 ${expected}`);
      return {
        ok: true,
        graph: { ...graph, nodes: graph.nodes.map((node) => (node.id === action.id ? { ...node, signs } : node)) },
      };
    }
    case 'setNodeLabel': {
      const target = graph.nodes.find((node) => node.id === action.id);
      if (!target) return fail('节点不存在');
      return {
        ok: true,
        graph: {
          ...graph,
          nodes: graph.nodes.map((node) =>
            node.id === action.id ? { ...node, label: String(action.label || '').slice(0, LIMITS.maxLabel) } : node,
          ),
        },
      };
    }
    default:
      return fail(`未知编辑动作：${type || '空'}`);
  }
}

function createControlHistory(graph) {
  const initial = cloneGraph(graph);
  return { past: [], present: initial, future: [], origin: initial };
}

function commitControlHistory(history, graph) {
  if (!history) return createControlHistory(graph);
  if (graph === history.present) return history;
  const past = history.past.concat(history.present);
  return {
    past: past.slice(-100),
    present: graph,
    future: [],
    origin: history.origin,
  };
}

function undoControlHistory(history) {
  if (!history || !history.past.length) return history;
  const past = history.past.slice(0, -1);
  const present = history.past[history.past.length - 1];
  return {
    past,
    present,
    future: [history.present].concat(history.future),
    origin: history.origin,
  };
}

function redoControlHistory(history) {
  if (!history || !history.future.length) return history;
  const [present, ...rest] = history.future;
  return {
    past: history.past.concat(history.present).slice(-100),
    present,
    future: rest,
    origin: history.origin,
  };
}

function revertToOriginal(history) {
  if (!history) return history;
  if (history.present === history.origin) return history;
  return commitControlHistory(history, history.origin);
}

function graphToIr(graph, base = {}) {
  return {
    ...base,
    kind: 'control',
    mode: graph.mode,
    nodes: graph.nodes.map(cloneNode),
    edges: graph.edges.map(cloneEdge),
    inputs: graph.inputs.slice(),
    outputs: graph.outputs.slice(),
    gridSize: graph.gridSize,
  };
}

function irToGraph(ir) {
  return normalizeControlGraph(ir);
}

module.exports = {
  applyControlAction,
  createControlHistory,
  commitControlHistory,
  undoControlHistory,
  redoControlHistory,
  revertToOriginal,
  graphToIr,
  irToGraph,
  cloneGraph,
  snap,
};