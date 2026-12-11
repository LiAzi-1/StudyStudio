/**
 * 渲染层的方框图编辑模型（ESM 镜像）。
 *
 * 主进程与单元测试使用 src/shared/plugins/controlModel.js（CommonJS）；
 * 渲染层不能直接 import CommonJS 源码，这里提供等价的最小 ESM 实现：
 * 不可变编辑动作 + 撤销/重做历史 + IR 互转。
 */

const NODE_TYPES = ['input', 'output', 'block', 'sum', 'takeoff', 'node'];

function trimId(value) {
  return String(value === undefined || value === null ? '' : value).trim();
}

function normalizeGraph(ir) {
  const mode = ir && ir.mode === 'signalFlow' ? 'signalFlow' : 'block';
  const seen = new Set();
  const nodes = [];
  ((ir && ir.nodes) || []).slice(0, 60).forEach((raw) => {
    const id = trimId(raw && raw.id);
    if (!id || seen.has(id)) return;
    const type = NODE_TYPES.includes(raw.type) ? raw.type : 'block';
    seen.add(id);
    nodes.push({
      id,
      type,
      label: String(raw.label || '').slice(0, 40),
      x: Number.isFinite(Number(raw.x)) ? Number(raw.x) : 0,
      y: Number.isFinite(Number(raw.y)) ? Number(raw.y) : 0,
      gain: raw.gain === undefined || raw.gain === null ? undefined : String(raw.gain).slice(0, 64),
      signs: Array.isArray(raw.signs) ? raw.signs.map((sign) => (sign === '-' || sign === '−' ? '-' : '+')) : undefined,
      inputs: raw.inputs === undefined ? undefined : Math.max(1, Math.min(8, Math.round(Number(raw.inputs) || 2))),
      locked: Boolean(raw.locked),
    });
  });
  const edgeSeen = new Set();
  const edges = [];
  ((ir && ir.edges) || []).slice(0, 220).forEach((raw) => {
    const from = trimId(raw && raw.from);
    const to = trimId(raw && raw.to);
    if (!from || !to || !seen.has(from) || !seen.has(to)) return;
    let id = trimId(raw && raw.id);
    if (!id || edgeSeen.has(id)) id = `e_${edges.length + 1}`;
    edgeSeen.add(id);
    edges.push({
      id,
      from,
      to,
      fromPort: String((raw && raw.fromPort) || 'out'),
      toPort: String((raw && raw.toPort) || 'in'),
      gain: raw && raw.gain !== undefined && raw.gain !== null ? String(raw.gain).slice(0, 64) : '1',
    });
  });
  const pick = (list, type) => {
    const declared = Array.isArray(list) ? list.map(String).filter((id) => seen.has(id)) : [];
    return declared.length ? declared : nodes.filter((node) => node.type === type).map((node) => node.id);
  };
  return {
    mode,
    nodes,
    edges,
    inputs: pick(ir && ir.inputs, 'input'),
    outputs: pick(ir && ir.outputs, 'output'),
    gridSize: Math.max(5, Math.min(100, Math.round(Number((ir && ir.gridSize) || 20)))),
  };
}

function cloneGraph(graph) {
  return {
    ...graph,
    nodes: graph.nodes.map((node) => ({ ...node })),
    edges: graph.edges.map((edge) => ({ ...edge })),
    inputs: graph.inputs.slice(),
    outputs: graph.outputs.slice(),
  };
}

function snap(value, gridSize) {
  const size = Math.max(5, Math.min(100, Number(gridSize) || 20));
  return Math.round(Number(value) / size) * size;
}

function nextId(prefix, items) {
  const taken = new Set(items.map((item) => item.id));
  let index = items.length + 1;
  let id = `${prefix}${index}`;
  while (taken.has(id)) {
    index += 1;
    id = `${prefix}${index}`;
  }
  return id;
}

function fail(error) {
  return { ok: false, error };
}

export function applyGraphAction(graph, action, options = {}) {
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) return fail('图结构不可用');
  if (options.readonly) return fail('只读模式');
  const type = String((action && action.type) || '');
  const gridSize = graph.gridSize || 20;
  switch (type) {
    case 'moveNodes': {
      const ids = new Set(Array.isArray(action.ids) ? action.ids : []);
      if (!ids.size) return fail('没有要移动的节点');
      let changed = false;
      const nodes = graph.nodes.map((node) => {
        if (!ids.has(node.id) || node.locked) return node;
        changed = true;
        return {
          ...node,
          x: Math.max(0, Math.min(4000, snap(node.x + (Number(action.dx) || 0), gridSize))),
          y: Math.max(0, Math.min(4000, snap(node.y + (Number(action.dy) || 0), gridSize))),
        };
      });
      return changed ? { ok: true, graph: { ...graph, nodes } } : fail('节点已锁定或未移动');
    }
    case 'moveNodesTo': {
      const map = new Map((Array.isArray(action.positions) ? action.positions : []).map((item) => [item.id, item]));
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
      if (graph.nodes.length >= 40) return fail('节点上限 40');
      const nodeType = NODE_TYPES.includes(action.nodeType) ? action.nodeType : 'block';
      const id = nextId(nodeType === 'sum' ? 'sum' : nodeType === 'takeoff' ? 'tk' : nodeType === 'input' ? 'in' : nodeType === 'output' ? 'out' : 'blk', graph.nodes);
      const node = {
        id,
        type: nodeType,
        label: String(action.label || '').slice(0, 40),
        x: Math.max(0, Math.min(4000, snap(action.x, gridSize))),
        y: Math.max(0, Math.min(4000, snap(action.y, gridSize))),
        gain: nodeType === 'block' || nodeType === 'node' ? String(action.gain || '1').slice(0, 64) : undefined,
        signs: nodeType === 'sum' ? ['+', '+'] : undefined,
        inputs: nodeType === 'sum' ? 2 : undefined,
        locked: false,
      };
      if (nodeType === 'input') return { ok: true, graph: { ...graph, nodes: graph.nodes.concat(node), inputs: graph.inputs.concat(id) } };
      if (nodeType === 'output') return { ok: true, graph: { ...graph, nodes: graph.nodes.concat(node), outputs: graph.outputs.concat(id) } };
      return { ok: true, graph: { ...graph, nodes: graph.nodes.concat(node) } };
    }
    case 'deleteNodes': {
      const ids = new Set(Array.isArray(action.ids) ? action.ids : []);
      if (!ids.size) return fail('没有要删除的节点');
      return {
        ok: true,
        graph: {
          ...graph,
          nodes: graph.nodes.filter((node) => !ids.has(node.id)),
          edges: graph.edges.filter((edge) => !ids.has(edge.from) && !ids.has(edge.to)),
          inputs: graph.inputs.filter((id) => !ids.has(id)),
          outputs: graph.outputs.filter((id) => !ids.has(id)),
        },
      };
    }
    case 'addEdge': {
      if (graph.edges.length >= 200) return fail('连线上限 200');
      const from = trimId(action.from);
      const to = trimId(action.to);
      const ids = new Set(graph.nodes.map((node) => node.id));
      if (!ids.has(from) || !ids.has(to)) return fail('连线端点不存在');
      if (from === to && graph.mode !== 'signalFlow') return fail('方框图不支持自回路');
      if (graph.edges.some((edge) => edge.from === from && edge.to === to)) return fail('重复连线');
      return {
        ok: true,
        graph: {
          ...graph,
          edges: graph.edges.concat({
            id: nextId('e', graph.edges),
            from,
            to,
            fromPort: String(action.fromPort || 'out'),
            toPort: String(action.toPort || 'in'),
            gain: String(action.gain === undefined || action.gain === null ? '1' : action.gain).slice(0, 64),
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
      if (!graph.edges.some((edge) => edge.id === action.id)) return fail('连线不存在');
      return {
        ok: true,
        graph: {
          ...graph,
          edges: graph.edges.map((edge) => (edge.id === action.id ? { ...edge, gain: String(action.gain || '').slice(0, 64) } : edge)),
        },
      };
    }
    case 'setNodeGain': {
      const target = graph.nodes.find((node) => node.id === action.id);
      if (!target || (target.type !== 'block' && target.type !== 'node')) return fail('只有环节可以设置增益');
      return {
        ok: true,
        graph: {
          ...graph,
          nodes: graph.nodes.map((node) => (node.id === action.id ? { ...node, gain: String(action.gain || '').slice(0, 64) } : node)),
        },
      };
    }
    case 'setNodeLabel': {
      if (!graph.nodes.some((node) => node.id === action.id)) return fail('节点不存在');
      return {
        ok: true,
        graph: {
          ...graph,
          nodes: graph.nodes.map((node) => (node.id === action.id ? { ...node, label: String(action.label || '').slice(0, 40) } : node)),
        },
      };
    }
    case 'setSumSigns': {
      const target = graph.nodes.find((node) => node.id === action.id);
      if (!target || target.type !== 'sum') return fail('只有求和点可以设置极性');
      return {
        ok: true,
        graph: {
          ...graph,
          nodes: graph.nodes.map((node) => (node.id === action.id ? { ...node, signs: (action.signs || []).map((sign) => (sign === '-' ? '-' : '+')) } : node)),
        },
      };
    }
    default:
      return fail(`未知编辑动作：${type || '空'}`);
  }
}

export function createGraphHistory(graph) {
  const initial = cloneGraph(graph);
  return { past: [], present: initial, future: [], origin: initial };
}

export function commitGraphHistory(history, graph) {
  if (graph === history.present) return history;
  return {
    past: history.past.concat(history.present).slice(-100),
    present: graph,
    future: [],
    origin: history.origin,
  };
}

export function undoGraphHistory(history) {
  if (!history.past.length) return history;
  return {
    past: history.past.slice(0, -1),
    present: history.past[history.past.length - 1],
    future: [history.present].concat(history.future),
    origin: history.origin,
  };
}

export function redoGraphHistory(history) {
  if (!history.future.length) return history;
  const [present, ...rest] = history.future;
  return {
    past: history.past.concat(history.present).slice(-100),
    present,
    future: rest,
    origin: history.origin,
  };
}

export function revertGraphToOriginal(history) {
  if (history.present === history.origin) return history;
  return commitGraphHistory(history, history.origin);
}

export function graphToIr(graph, base = {}) {
  return {
    ...base,
    kind: 'control',
    mode: graph.mode,
    nodes: graph.nodes.map((node) => ({ ...node })),
    edges: graph.edges.map((edge) => ({ ...edge })),
    inputs: graph.inputs.slice(),
    outputs: graph.outputs.slice(),
    gridSize: graph.gridSize,
  };
}

export function irToGraph(ir) {
  return normalizeGraph(ir);
}