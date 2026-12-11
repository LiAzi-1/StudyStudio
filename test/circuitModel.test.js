'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const model = require('../src/shared/circuit/model.cjs');

function fixture() {
  return {
    version: 1,
    gridSize: 20,
    components: [
      { id: 'G1', type: 'generator', label: 'G', position: { x: 100, y: 200 }, rotation: 0, ports: ['G1:in', 'G1:out'], properties: { S: 60 } },
      { id: 'T1', type: 'transformer2', label: 'T1', position: { x: 300, y: 200 }, rotation: 0, ports: ['T1:in', 'T1:out'], properties: { Uk: 12.5 } },
      { id: 'LD1', type: 'load', label: '负荷', position: { x: 500, y: 200 }, rotation: 0, ports: ['LD1:in', 'LD1:out'], properties: { P: 50 } },
    ],
    ports: [
      { id: 'G1:in', direction: 'in', index: 0, relativePos: { x: -44, y: 0 } },
      { id: 'G1:out', direction: 'out', index: 1, relativePos: { x: 44, y: 0 } },
      { id: 'T1:in', direction: 'in', index: 0, relativePos: { x: -44, y: 0 } },
      { id: 'T1:out', direction: 'out', index: 1, relativePos: { x: 44, y: 0 } },
      { id: 'LD1:in', direction: 'in', index: 0, relativePos: { x: -44, y: 0 } },
      { id: 'LD1:out', direction: 'out', index: 1, relativePos: { x: 44, y: 0 } },
    ],
    wires: [
      { id: 'W1', sourcePortId: 'G1:out', targetPortId: 'T1:in', waypoints: [], manual: false },
      { id: 'W2', sourcePortId: 'T1:out', targetPortId: 'LD1:in', waypoints: [], manual: false, locked: true },
    ],
  };
}

test('规范化保留稳定 id / manual / locked / gridSize，不重新编号', () => {
  const input = fixture();
  const { circuit, warnings } = model.normalizeCircuit(input);
  assert.deepEqual(circuit.components.map((c) => c.id), ['G1', 'T1', 'LD1']);
  assert.deepEqual(circuit.ports.map((p) => p.id), input.ports.map((p) => p.id));
  assert.deepEqual(circuit.wires.map((w) => w.id), ['W1', 'W2']);
  assert.equal(circuit.wires[0].manual, false);
  assert.equal(circuit.wires[1].locked, true);
  assert.equal(circuit.gridSize, 20);
  assert.deepEqual(warnings, []);
});

test('加载即完整图：校验通过，所有端口都有绑定且导线正交', () => {
  const { circuit } = model.normalizeCircuit(fixture());
  const result = model.validateCircuit(circuit);
  assert.equal(result.ok, true, result.errors.join('；'));
  assert.equal(circuit.wires.length, 2);
  circuit.wires.forEach((w) => {
    assert.ok(model.portAbsolute(circuit, w.sourcePortId));
    assert.ok(model.portAbsolute(circuit, w.targetPortId));
    assert.equal(model.isOrthogonal(model.wirePoints(circuit, w)), true);
  });
});

test('移动元件后导线正交跟随，无悬空端点', () => {
  const { circuit } = model.normalizeCircuit(fixture());
  const result = model.applyAction(circuit, { type: 'moveComponents', ids: ['T1'], dx: 40, dy: 80 }, { snapToGrid: true });
  assert.equal(result.ok, true, result.error);
  const moved = result.circuit;
  assert.deepEqual(moved.components.find((c) => c.id === 'T1').position, { x: 340, y: 280 });
  assert.equal(moved.components.find((c) => c.id === 'T1').id, 'T1');
  assert.equal(model.validateCircuit(moved).ok, true);
  moved.wires.forEach((w) => {
    assert.equal(model.isOrthogonal(model.wirePoints(moved, w)), true);
  });
});

test('manual 连线保留用户折点，只更新首尾段；自动线不保留', () => {
  const { circuit } = model.normalizeCircuit(fixture());
  const added = model.applyAction(circuit, { type: 'addWaypoint', wireId: 'W1', index: 1, point: { x: 300, y: 280 } }, { snapToGrid: false });
  assert.equal(added.ok, true);
  const manual = model.applyAction(added.circuit, { type: 'setWireManual', wireId: 'W1', manual: true });
  assert.equal(manual.ok, true);
  const corner = manual.circuit.wires[0].waypoints[1];
  assert.deepEqual(corner, { x: 300, y: 280 });

  const moved = model.applyAction(manual.circuit, { type: 'moveComponents', ids: ['T1'], dx: 20, dy: 20 }, { snapToGrid: true });
  assert.equal(moved.ok, true);
  const after = moved.circuit.wires[0].waypoints;
  assert.deepEqual(after[1], corner, '用户折点必须保持不动');
  assert.notDeepEqual(after[after.length - 1], manual.circuit.wires[0].waypoints[manual.circuit.wires[0].waypoints.length - 1], '末段要跟随端口');
  assert.equal(moved.circuit.wires[0].manual, true);
});

test('吸附优先级：端口吸附高于网格吸附', () => {
  const { circuit } = model.normalizeCircuit(fixture());
  // T1 的 in 端口距 G1 的 out 端口 10px（小于阈值 15），应精确贴合而不是落到网格 20 的整数倍
  const result = model.applyAction(circuit, {
    type: 'moveComponentsTo',
    positions: { T1: { x: 242, y: 201 } },
  }, { snapToGrid: true, align: false });
  assert.equal(result.ok, true);
  const movedT1 = result.circuit.components.find((c) => c.id === 'T1');
  const g1Out = model.portAbsolute(result.circuit, 'G1:out');
  const t1In = model.portAbsolute(result.circuit, 'T1:in');
  assert.deepEqual(t1In, g1Out);
  assert.notEqual(movedT1.position.x % 20, 0, '端口吸附优先，不应被网格拉回 20 的整数倍');
});

test('非法连接被拒绝，原状态不变', () => {
  const { circuit } = model.normalizeCircuit(fixture());
  const before = JSON.stringify(circuit);
  // in → in 非法
  const r1 = model.applyAction(circuit, { type: 'reconnectWire', wireId: 'W1', sourcePortId: 'G1:in', targetPortId: 'T1:in' });
  assert.equal(r1.ok, false);
  assert.equal(r1.circuit, circuit, '必须返回原对象引用');
  // 已占用输入端口非法
  const r2 = model.applyAction(circuit, { type: 'reconnectWire', wireId: 'W1', sourcePortId: 'G1:out', targetPortId: 'LD1:in' });
  assert.equal(r2.ok, false);
  // 自环非法
  const r3 = model.applyAction(circuit, { type: 'reconnectWire', wireId: 'W1', sourcePortId: 'G1:out', targetPortId: 'G1:in' });
  assert.equal(r3.ok, false);
  assert.equal(JSON.stringify(circuit), before);
});

test('每一步编辑可撤销重做，回到完全相同的电路', () => {
  const { circuit } = model.normalizeCircuit(fixture());
  let history = model.createHistory(circuit);
  const a = model.applyAction(history.present, { type: 'moveComponents', ids: ['T1'], dx: 20, dy: 0 });
  history = model.commitHistory(history, a.circuit);
  const b = model.applyAction(history.present, { type: 'rotateComponent', id: 'T1', delta: 90 });
  history = model.commitHistory(history, b.circuit);
  assert.equal(history.present.components[1].rotation, 90);
  history = model.undoHistory(history);
  assert.equal(history.present.components[1].rotation, 0);
  history = model.undoHistory(history);
  assert.deepEqual(history.present, circuit);
  history = model.redoHistory(history);
  assert.deepEqual(history.present.components[1].position, { x: 320, y: 200 });
  history = model.redoHistory(history);
  assert.equal(history.present.components[1].rotation, 90);
});

test('AI 再生成按 id 合并：用户移动 / 属性 / 手动折点 / 锁定都保留', () => {
  const { circuit: original } = model.normalizeCircuit(fixture());
  const moved = model.applyAction(original, { type: 'moveComponents', ids: ['T1'], dx: 40, dy: 0 }, { snapToGrid: true }).circuit;
  const renamed = model.applyAction(moved, { type: 'setComponent', id: 'G1', label: '发电机-改' }).circuit;
  const manual = model.applyAction(renamed, { type: 'moveWaypoint', wireId: 'W1', index: 1, point: { x: 280, y: 160 } }, { snapToGrid: false }).circuit;
  const userCircuit = model.applyAction(manual, { type: 'setLocked', kind: 'component', ids: ['T1'], locked: true }).circuit;
  const patch = model.diffCircuit(original, userCircuit);

  // 模拟 AI 再次生成：位置和标签回到原始值，还新增了一台设备
  const aiAgain = JSON.parse(JSON.stringify(fixture()));
  aiAgain.components.push({ id: 'C1', type: 'capacitor', label: 'C1', position: { x: 700, y: 200 }, rotation: 0, ports: ['C1:in', 'C1:out'], properties: {} });
  aiAgain.ports.push(
    { id: 'C1:in', direction: 'in', index: 0, relativePos: { x: -44, y: 0 } },
    { id: 'C1:out', direction: 'out', index: 1, relativePos: { x: 44, y: 0 } }
  );

  const merged = model.mergeRegeneration({ aiCircuit: aiAgain, patch, previousCircuit: userCircuit });
  assert.equal(merged.ok, true);
  const m = merged.circuit;
  assert.deepEqual(m.components.find((c) => c.id === 'T1').position, { x: 340, y: 200 });
  assert.equal(m.components.find((c) => c.id === 'T1').locked, true);
  assert.equal(m.components.find((c) => c.id === 'G1').label, '发电机-改');
  assert.equal(m.wires.find((w) => w.id === 'W1').manual, true);
  assert.deepEqual(m.wires.find((w) => w.id === 'W1').waypoints[1], { x: 280, y: 160 });
  assert.ok(m.components.some((c) => c.id === 'C1'), 'AI 新生成的元件要加入');
});

test('用户删除与 AI 再生成冲突时显式报告，不静默替换', () => {
  const { circuit: original } = model.normalizeCircuit(fixture());
  const deleted = model.applyAction(original, { type: 'deleteSelection', componentIds: ['LD1'], wireIds: [] }).circuit;
  const patch = model.diffCircuit(original, deleted);
  const merged = model.mergeRegeneration({ aiCircuit: fixture(), patch, previousCircuit: deleted });
  assert.equal(merged.ok, true);
  assert.equal(merged.conflicts.some((c) => c.id === 'LD1'), true);
});

test('导出再导入：坐标、折点、manual/locked 完全一致', () => {
  const { circuit } = model.normalizeCircuit(fixture());
  const moved = model.applyAction(circuit, { type: 'moveComponents', ids: ['T1'], dx: 20, dy: 20 }, { snapToGrid: false }).circuit;
  const manual = model.applyAction(moved, { type: 'moveWaypoint', wireId: 'W1', index: 1, point: { x: 275, y: 185 } }, { snapToGrid: false }).circuit;
  const locked = model.applyAction(manual, { type: 'setLocked', kind: 'wire', ids: ['W1'], locked: true }).circuit;
  const text = model.serializeCircuit(locked);
  const loaded = model.deserializeCircuit(text);
  assert.equal(loaded.ok, true, loaded.error);
  assert.deepEqual(loaded.circuit, locked);
});

test('旧 powerSystem IR 能无损转成权威电路再转回去', () => {
  const old = {
    kind: 'powerSystem',
    nodes: [{ id: 'N1', label: '母线', x: 100, y: 200 }, { id: 'N2', label: '负荷端', x: 400, y: 200 }],
    elements: [{ id: 'L1', type: 'line', label: 'L1', from: 'N1', to: 'N2', x: 250, y: 200, params: { length: 180 }, rotation: 0 }],
    ask: ['作等值电路'],
  };
  const circuit = model.circuitFromPowerIr(old);
  assert.equal(model.validateCircuit(circuit).ok, true, model.validateCircuit(circuit).errors.join('；'));
  assert.equal(circuit.components.length, 3);
  assert.equal(circuit.wires.length, 2);
  const back = model.powerIrFromCircuit(circuit, old);
  assert.equal(back.elements[0].id, 'L1');
  assert.equal(back.elements[0].from, 'N1');
  assert.equal(back.elements[0].to, 'N2');
  assert.equal(back.ask[0], '作等值电路');
  assert.equal(back.circuit.wires.length, 2);
});

test('JSON 修复：截断、LaTeX 反斜杠、尾逗号都能解析', () => {
  const plugins = require('../src/main/plugins/index.js');
  const truncated = '{"kind":"powerSolution","answer":"Z=0.1361 pu","steps":[{"title":"基准","value":"S_B=100"';
  const a = plugins.parseIr(truncated);
  assert.equal(a.kind, 'powerSolution');
  assert.equal(a.steps[0].title, '基准');

  const latex = '{"answer":"公式 \\\\( X=\\\\frac{U^2}{S} \\\\) 尾逗号","steps":[1,],}';
  const b = plugins.parseIr(latex);
  assert.equal(b.steps.length, 1);
  assert.ok(String(b.answer).includes('frac'));
});

test('拓扑排版：坐标与模型给的位置无关，重排幂等且元件不重叠', () => {
  const layout = require('../src/shared/circuit/layout.cjs');
  const ir = {
    nodes: [
      { id: 'A', x: 999, y: 999 }, { id: 'B', x: 3, y: -50 }, { id: 'C', x: 120, y: 900 },
      { id: 'D', x: 40, y: 41 }, { id: 'E', x: 700, y: 12 },
    ],
    elements: [
      { id: 'e1', type: 'line', from: 'A', to: 'B', x: 5, y: 5 },
      { id: 'e2', type: 'line', from: 'B', to: 'C', x: 5, y: 5 },
      { id: 'e3', type: 'line', from: 'B', to: 'D', x: 5, y: 5 },
      { id: 'e4', type: 'line', from: 'C', to: 'E', x: 5, y: 5 },
      { id: 'e5', type: 'line', from: 'D', to: 'E', x: 5, y: 5 },
    ],
  };
  const once = layout.layoutPowerIr(ir);
  // 主干一条直线：A-B-C 的 y 相同
  const n = (o, id) => o.nodes.find((x) => x.id === id);
  assert.equal(n(once, 'A').y, n(once, 'B').y);
  assert.equal(n(once, 'B').y, n(once, 'C').y);
  // 分支 D 挂在 B 下方
  assert.ok(n(once, 'D').y > n(once, 'B').y);
  // 元件骑在导线上：横放元件与起点同 y，竖放元件与起点同 x
  once.elements.forEach((e) => {
    const a = n(once, e.from);
    if (e.rotation === 90) assert.equal(e.x, a.x, `${e.id} 未骑在竖线上`);
    else assert.equal(e.y, a.y, `${e.id} 未骑在横线上`);
  });
  // 元件之间不重叠
  for (let i = 0; i < once.elements.length; i += 1) {
    for (let j = i + 1; j < once.elements.length; j += 1) {
      const a = once.elements[i]; const b = once.elements[j];
      const far = Math.abs(a.x - b.x) >= 100 || Math.abs(a.y - b.y) >= 100;
      assert.ok(far, `${a.id} 与 ${b.id} 重叠`);
    }
  }
  // 幂等：再排一次结果完全一致
  const twice = layout.layoutPowerIr(once);
  assert.deepEqual(twice.nodes, once.nodes);
  assert.deepEqual(twice.elements, once.elements);
});

test('连线可调整：拖动中段整段平移，保持正交并转为手动线', () => {
  const { circuit } = model.normalizeCircuit(fixture());
  const before = model.wirePoints(circuit, circuit.wires[0]);
  // 中间那一段（s1→t1）整体下移 60
  const moved = model.applyAction(circuit, {
    type: 'moveSegment', wireId: 'W1', index: 1, delta: { y: 60 },
  }, { snapToGrid: true });
  assert.equal(moved.ok, true, moved.error);
  const wire = moved.circuit.wires[0];
  assert.equal(wire.manual, true, '拖动后应转为手动线');
  const pts = model.wirePoints(moved.circuit, wire);
  assert.equal(model.isOrthogonal(pts), true, '平移后必须仍然全正交');
  assert.ok(pts.some((p) => Math.abs(p.y - 260) < 0.5), '中段应落在新的 y=260 上');
  // 首末端点必须仍然贴在端口上
  assert.deepEqual(pts[0], before[0]);
  assert.deepEqual(pts[pts.length - 1], before[before.length - 1]);
  // 端口引出段不允许整体平移
  const stub = model.applyAction(circuit, { type: 'moveSegment', wireId: 'W1', index: 0, delta: { y: 40 } });
  assert.equal(stub.ok, false);
});

test('连线可调整：双击加折点、拖折点自动补拐点、双击删折点，全程正交', () => {
  const { circuit } = model.normalizeCircuit(fixture());
  const added = model.applyAction(circuit, {
    type: 'addWaypoint', wireId: 'W1', index: 1, point: { x: 200, y: 200 },
  }, { snapToGrid: false });
  assert.equal(added.ok, true, added.error);
  assert.equal(added.circuit.wires[0].waypoints.length, 3);

  // 把折点拖离原线：应自动补直角拐点，而不是留下斜线
  const dragged = model.applyAction(added.circuit, {
    type: 'moveWaypoint', wireId: 'W1', index: 1, point: { x: 200, y: 300 },
  }, { snapToGrid: false });
  assert.equal(dragged.ok, true, dragged.error);
  const pts = model.wirePoints(dragged.circuit, dragged.circuit.wires[0]);
  assert.equal(model.isOrthogonal(pts), true, `拖动折点后出现斜线：${JSON.stringify(pts)}`);
  assert.ok(pts.some((p) => p.x === 200 && p.y === 300), '被拖动的折点必须保留在目标位置');
  assert.equal(model.validateCircuit(dragged.circuit).ok, true);

  // 双击删除该折点后仍然正交
  const removed = model.applyAction(dragged.circuit, { type: 'removeWaypoint', wireId: 'W1', index: 1 });
  assert.equal(removed.ok, true, removed.error);
  const after = model.wirePoints(removed.circuit, removed.circuit.wires[0]);
  assert.equal(model.isOrthogonal(after), true, `删折点后出现斜线：${JSON.stringify(after)}`);
});

test('元件一侧连线丢失时：投影回 IR 不丢端点，校验报出未接线端口', () => {
  const { circuit } = model.normalizeCircuit(fixture());
  const baseIr = {
    elements: [
      { id: 'G1', from: 'nA', to: 'nB' },
      { id: 'T1', from: 'nB', to: 'nC' },
      { id: 'LD1', from: 'nC', to: 'nD' },
    ],
  };
  // 删掉 T1 出线，模拟历史缓存里"只剩一半连接"的坏数据
  const broken = { ...circuit, wires: circuit.wires.filter((w) => w.id !== 'W1') };
  const dangling = model.validateCircuit(broken).dangling;
  assert.ok(dangling.some((d) => d.componentId === 'T1'), '应报出 T1 未接线');

  const ir = model.powerIrFromCircuit(broken, baseIr);
  const t1 = ir.elements.find((e) => e.id === 'T1');
  // 节点仍然存在，因此沿用上一版端点，不能被写成空串
  assert.ok(t1.from && t1.to, `端点被写成空串：${JSON.stringify(t1)}`);
});

test('单端元件（负荷）排版：挂在所在母线右侧，不留在模型给的旧坐标上', () => {
  const layout = require('../src/shared/circuit/layout.cjs');
  const ir = {
    nodes: [
      { id: 'A', x: 0, y: 0 },
      { id: 'a', x: 200, y: 0 },
      { id: 'b', x: 400, y: 0 },
    ],
    elements: [
      { id: 'L1', type: 'line', from: 'A', to: 'a' },
      { id: 'T1', type: 'transformer2', from: 'a', to: 'b' },
      // 模型给负荷的坐标往往离得很远（教材原图里负荷画在下方）
      { id: 'LD1', type: 'load', from: 'b', to: '', x: 920, y: 300 },
    ],
  };
  const out = layout.layoutPowerIr(ir);
  const bus = out.nodes.find((n) => n.id === 'b');
  const load = out.elements.find((e) => e.id === 'LD1');
  assert.equal(load.y, bus.y, '负荷应与母线同高，导线才是水平的一段');
  assert.ok(load.x > bus.x, '负荷应挂在母线右侧');
  assert.ok(load.x - bus.x <= 200, `负荷离母线太远：${load.x - bus.x}`);
});

test('校验：负荷只有一个端口接线不算未接线', () => {
  const { circuit } = model.normalizeCircuit(fixture());
  const withLoad = {
    ...circuit,
    components: [
      ...circuit.components,
      { id: 'LD9', type: 'load', label: '负荷', position: { x: 900, y: 300 }, rotation: 0, ports: ['LD9:in', 'LD9:out'], properties: { p: 15, q: 11.25 } },
    ],
    ports: [
      ...circuit.ports,
      { id: 'LD9:in', direction: 'in', index: 0, relativePos: { x: -66, y: 0 } },
      { id: 'LD9:out', direction: 'out', index: 0, relativePos: { x: 66, y: 0 } },
    ],
  };
  const result = model.validateCircuit(withLoad);
  assert.ok(!result.dangling.some((d) => d.componentId === 'LD9'), '负荷不应被报成未接线');
  assert.ok(!result.errors.some((e) => e.includes('LD9')), `负荷不该产生错误：${result.errors.join('；')}`);
});
