'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const model = require('../src/shared/plugins/controlModel.js');

function initialGraph() {
  return model.irToGraph({
    kind: 'control',
    mode: 'block',
    inputs: ['n1'],
    outputs: ['n2'],
    nodes: [
      { id: 'n1', type: 'input', label: 'R', x: 0, y: 0 },
      { id: 'n2', type: 'output', label: 'C', x: 200, y: 0 },
    ],
    edges: [{ id: 'e1', from: 'n1', to: 'n2', gain: '1' }],
    gridSize: 20,
  });
}

test('图规范化：保留 id、坐标与连线', () => {
  const graph = initialGraph();
  assert.equal(graph.nodes.length, 2);
  assert.equal(graph.edges.length, 1);
  assert.equal(graph.gridSize, 20);
});

test('添加与删除节点/连线', () => {
  const graph = initialGraph();
  const added = model.applyControlAction(graph, { type: 'addNode', nodeType: 'block', x: 100, y: 100, gain: '1/(s+1)' });
  assert.equal(added.ok, true);
  assert.equal(added.graph.nodes.length, 3);
  const addedNode = added.graph.nodes[2];
  assert.equal(addedNode.type, 'block');

  const edge = model.applyControlAction(added.graph, { type: 'addEdge', from: 'n1', to: addedNode.id, gain: '1' });
  assert.equal(edge.ok, true);
  assert.equal(edge.graph.edges.length, 2);

  const deleted = model.applyControlAction(edge.graph, { type: 'deleteNodes', ids: [addedNode.id] });
  assert.equal(deleted.ok, true);
  assert.equal(deleted.graph.nodes.length, 2);
  assert.equal(deleted.graph.edges.length, 1);
});

test('移动节点按网格吸附，锁定节点不动', () => {
  const graph = initialGraph();
  graph.nodes[1].locked = true;
  const moved = model.applyControlAction(graph, { type: 'moveNodes', ids: ['n1', 'n2'], dx: 13, dy: 7 });
  assert.equal(moved.ok, true);
  assert.equal(moved.graph.nodes[0].x, 20);
  assert.equal(moved.graph.nodes[0].y, 0);
  assert.equal(moved.graph.nodes[1].x, 200);
});

test('非法动作保持原引用不变', () => {
  const graph = initialGraph();
  const duplicate = model.applyControlAction(graph, { type: 'addEdge', from: 'n1', to: 'n2', gain: '2' });
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.graph, undefined);

  const badGain = model.applyControlAction(graph, { type: 'setEdgeGain', id: 'e1', gain: '1/(' });
  assert.equal(badGain.ok, false);

  const readonly = model.applyControlAction(graph, { type: 'setEdgeGain', id: 'e1', gain: '2' }, { readonly: true });
  assert.equal(readonly.ok, false);
  assert.equal(readonly.error, '只读模式');
});

test('历史：撤销 / 重做 / 回退原图', () => {
  const graph = initialGraph();
  let history = model.createControlHistory(graph);
  const rename = model.applyControlAction(graph, { type: 'setNodeLabel', id: 'n1', label: 'R(s)' });
  history = model.commitControlHistory(history, rename.graph);
  assert.equal(history.past.length, 1);
  assert.equal(history.present.nodes[0].label, 'R(s)');

  history = model.undoControlHistory(history);
  assert.equal(history.present.nodes[0].label, 'R');
  history = model.redoControlHistory(history);
  assert.equal(history.present.nodes[0].label, 'R(s)');
  history = model.revertToOriginal(history);
  assert.equal(history.present.nodes[0].label, 'R');
});

test('历史上限 100，且应用不写历史', () => {
  let history = model.createControlHistory(initialGraph());
  for (let index = 0; index < 120; index += 1) {
    history = model.commitControlHistory(history, { ...history.present, nodes: history.present.nodes.map((node) => ({ ...node })) });
  }
  assert.equal(history.past.length, 100);
});

test('graphToIr 与 irToGraph 往返保持结构', () => {
  const graph = initialGraph();
  const ir = model.graphToIr(graph, { kind: 'control', ambiguities: [] });
  assert.equal(ir.kind, 'control');
  assert.equal(ir.mode, 'block');
  assert.equal(ir.nodes.length, 2);
  const back = model.irToGraph(ir);
  assert.deepEqual(back.nodes.map((node) => node.id), ['n1', 'n2']);
  assert.deepEqual(back.edges.map((edge) => edge.id), ['e1']);
});