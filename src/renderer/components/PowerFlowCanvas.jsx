import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ReactFlow,
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import ElectricalSymbol, { PortStub, shortParams } from './ElectricalSymbol.jsx';
import { GRID, layoutPowerIr, tidyPowerIr, elementRotation } from '../utils/powerLayout.js';
import { DEFAULT_EDA, EDA_COLOR, loadEda, saveEda } from '../utils/powerTheme.js';

/**
 * 电力系统原理图画布（EDA 风格）。
 * - 所有元件端点与 Handle 精确重合，导线直接接端点，不留空隙；
 * - 节点画成带白边的实心圆点，母线画成粗横线，端口画成横/竖短线；
 * - 标注是独立可拖动对象，拖动时虚线牵引回它描述的对象；
 * - 导线走正交折线，可配置网格吸附、圆角、线宽、显示标注；
 * - 元件可横放 / 竖放，拖动元件或标注、拖端点改连接均回写 IR。
 */

const num = (value, fallback = 0) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const { accent: ACCENT, label: MUTED, surface: SURFACE, grid: GRID_COLOR } = EDA_COLOR;

const hiddenHandle = { width: 9, height: 9, background: 'transparent', border: 'none', opacity: 0 };
const centerHandle = { ...hiddenHandle, left: '50%', top: '50%', transform: 'translate(-50%, -50%)' };
const leftHandle = { ...hiddenHandle, left: 0, top: '50%', transform: 'translate(-50%, -50%)' };
const rightHandle = { ...hiddenHandle, left: '100%', top: '50%', transform: 'translate(-50%, -50%)' };
const topHandle = { ...hiddenHandle, left: '50%', top: 0, transform: 'translate(-50%, -50%)' };
const bottomHandle = { ...hiddenHandle, left: '50%', top: '100%', transform: 'translate(-50%, -50%)' };

function JunctionNode({ data, selected }) {
  const node = data?.node || {};
  const isPort = Boolean(data?.port) || Boolean(node.port);
  if (isPort) {
    const vertical = (data?.orientation || node.orientation) === 'vertical';
    return (
      <div style={{ width: vertical ? 12 : 40, height: vertical ? 40 : 12, position: 'relative' }}>
        <PortStub vertical={vertical} highlighted={selected} />
        <Handle type="target" id="t" position={Position.Left} style={centerHandle} />
        <Handle type="source" id="s" position={Position.Right} style={centerHandle} />
      </div>
    );
  }
  if (node.type === 'bus') {
    return (
      <div style={{ width: 36, height: 12, position: 'relative', display: 'grid', placeItems: 'center' }}>
        <div style={{ width: 32, height: 4, borderRadius: 2, background: EDA_COLOR.bus }} />
        <div style={{ position: 'absolute', width: 7, height: 7, borderRadius: '50%', background: SURFACE, border: `1.5px solid ${EDA_COLOR.bus}` }} />
        <Handle type="target" id="t" position={Position.Left} style={centerHandle} />
        <Handle type="source" id="s" position={Position.Right} style={centerHandle} />
      </div>
    );
  }
  return (
    <div style={{ width: 14, height: 14, position: 'relative', display: 'grid', placeItems: 'center' }}>
      <div style={{
        width: 9,
        height: 9,
        borderRadius: '50%',
        background: selected ? ACCENT : EDA_COLOR.junction,
        boxShadow: `0 0 0 2px ${SURFACE}${selected ? `, 0 0 0 4px ${ACCENT}44` : ''}`,
      }} />
      <Handle type="target" id="t" position={Position.Left} style={centerHandle} />
      <Handle type="source" id="s" position={Position.Right} style={centerHandle} />
    </div>
  );
}

function ElementNode({ data, selected, id }) {
  const element = data?.element || {};
  const highlighted = Boolean(data?.highlighted || selected);
  const ref = useRef(null);
  const dragRef = useRef(false);
  const angle = Number.isFinite(Number(data?.rotation)) ? Number(data.rotation) : 0;
  const rad = angle * Math.PI / 180;
  const cos = Math.cos(rad); const sin = Math.sin(rad);
  // 元件中心在节点盒内固定为 (44,20)；把手柄放在旋转后的端点上
  const fromStyle = { ...hiddenHandle, left: 44 - 44 * cos, top: 20 - 44 * sin, transform: 'translate(-50%, -50%)' };
  const toStyle = { ...hiddenHandle, left: 44 + 44 * cos, top: 20 + 44 * sin, transform: 'translate(-50%, -50%)' };

  const startRotate = useCallback((event) => {
    event.preventDefault();
    event.stopPropagation();
    dragRef.current = true;
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }, []);
  const moveRotate = useCallback((event) => {
    if (!dragRef.current || !ref.current || !data?.onRotate) return;
    const box = ref.current.getBoundingClientRect();
    const cx = box.left + box.width / 2;
    const cy = box.top + box.height / 2;
    let deg = Math.atan2(event.clientY - cy, event.clientX - cx) * 180 / Math.PI;
    if (!event.shiftKey) deg = Math.round(deg / 15) * 15;
    data.onRotate(id, ((deg % 360) + 360) % 360);
  }, [data, id]);
  const endRotate = useCallback((event) => {
    if (!dragRef.current) return;
    dragRef.current = false;
    event?.currentTarget?.releasePointerCapture?.(event.pointerId);
  }, []);

  return (
    <div ref={ref} style={{ width: 88, height: 40, position: 'relative', cursor: 'grab' }} title={data?.title || ''}>
      <ElectricalSymbol element={element} highlighted={highlighted} lowConfidence={data?.lowConfidence} rotation={angle} />
      <Handle type="target" id="from" position={Position.Left} style={fromStyle} />
      <Handle type="source" id="to" position={Position.Right} style={toStyle} />
      <Handle type="target" id="center" position={Position.Top} style={centerHandle} />
      {data?.rotatable !== false && data?.onRotate ? (
        <div
          className="nodrag nopan"
          role="button"
          tabIndex={-1}
          title="拖动旋转元件（按住 Shift 自由角度）"
          onPointerDown={startRotate}
          onPointerMove={moveRotate}
          onPointerUp={endRotate}
          onPointerCancel={endRotate}
          style={{
            position: 'absolute', left: 44, top: -16, width: 15, height: 15,
            marginLeft: -7.5, borderRadius: '50%', border: `1.5px solid ${ACCENT}`,
            background: SURFACE, color: ACCENT, fontSize: 9, lineHeight: '12px',
            textAlign: 'center', cursor: 'grab', zIndex: 5, userSelect: 'none',
          }}
        >↻</div>
      ) : null}
      {highlighted && data?.onRotate ? (
        <div style={{ position: 'absolute', left: -20, top: 12, display: 'flex', flexDirection: 'column', gap: 2 }}>
          <button type="button" className="nodrag nopan" title="逆时针 15°" onClick={() => data.onRotate(id, (angle + 345) % 360)} style={{ border: `1px solid ${ACCENT}`, background: SURFACE, color: ACCENT, borderRadius: 4, fontSize: 9, width: 17, height: 16, cursor: 'pointer', padding: 0 }}>↺</button>
          <button type="button" className="nodrag nopan" title="顺时针 15°" onClick={() => data.onRotate(id, (angle + 15) % 360)} style={{ border: `1px solid ${ACCENT}`, background: SURFACE, color: ACCENT, borderRadius: 4, fontSize: 9, width: 17, height: 16, cursor: 'pointer', padding: 0 }}>↻</button>
        </div>
      ) : null}
    </div>
  );
}

function InfoLabelNode({ data, selected }) {
  return (
    <div style={{
      fontSize: 10.5,
      lineHeight: 1.25,
      color: selected ? ACCENT : EDA_COLOR.label,
      background: `${SURFACE}ee`,
      padding: '1px 4px',
      borderRadius: 3,
      whiteSpace: 'nowrap',
      cursor: 'grab',
      border: selected ? `1px solid ${ACCENT}` : '1px solid transparent',
    }}>
      {data?.text || ''}
      <Handle type="source" id="anchor" position={Position.Left} style={centerHandle} />
    </div>
  );
}

const nodeTypes = { junctionNode: JunctionNode, elementNode: ElementNode, infoLabel: InfoLabelNode };
const wireStyle = (on, width) => ({ stroke: on ? ACCENT : EDA_COLOR.wire, strokeWidth: on ? width + 0.8 : width });
const leaderStyle = { stroke: MUTED, strokeWidth: 0.9, strokeDasharray: '4 4' };

/**
 * IR 坐标表示连接点中心，React Flow 的节点坐标表示左上角。
 * 二者必须换算，否则 Handle 会与元件端点差半个节点，导线看起来"接不准"。
 */
function junctionSize(node, port, orientation) {
  if (port) return orientation === 'vertical' ? { w: 12, h: 40 } : { w: 40, h: 12 };
  if (node.type === 'bus') return { w: 36, h: 12 };
  return { w: 14, h: 14 };
}

/* ------------------------------- 显示设置面板 ------------------------------- */
function ToggleRow({ label, checked, onChange }) {
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--text)', cursor: 'pointer' }}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} style={{ accentColor: 'var(--accent)' }} />
      {label}
    </label>
  );
}

function SettingsPanel({ settings, onChange, onClose }) {
  const set = (patch) => onChange({ ...settings, ...patch });
  return (
    <div style={{
      position: 'absolute', top: 34, right: 8, zIndex: 20,
      width: 218, padding: 12, border: '1px solid var(--line)', borderRadius: 10,
      background: 'var(--surface)', boxShadow: '0 8px 28px rgba(15,23,42,.16)',
      display: 'flex', flexDirection: 'column', gap: 9,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', marginBottom: 2 }}>
        <strong style={{ fontSize: 12 }}>图设置</strong>
        <button type="button" onClick={onClose} style={{ marginLeft: 'auto', border: 'none', background: 'transparent', color: 'var(--muted)', cursor: 'pointer', fontSize: 15, lineHeight: 1 }}>×</button>
      </div>
      <ToggleRow label="显示网格" checked={settings.showGrid} onChange={(v) => set({ showGrid: v })} />
      <ToggleRow label="吸附到网格" checked={settings.snap} onChange={(v) => set({ snap: v })} />
      <ToggleRow label="走线圆角" checked={settings.roundWire} onChange={(v) => set({ roundWire: v })} />
      <ToggleRow label="显示标注" checked={settings.showLabels} onChange={(v) => set({ showLabels: v })} />
      <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--text)' }}>
        网格
        <select value={settings.gridSize} onChange={(e) => set({ gridSize: Number(e.target.value) })} style={{ marginLeft: 'auto', border: '1px solid var(--line)', borderRadius: 5, background: 'var(--surface-soft)', color: 'var(--text)', fontSize: 11, padding: '2px 4px' }}>
          {[10, 20, 40].map((v) => <option key={v} value={v}>{v} px</option>)}
        </select>
      </label>
      <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--text)' }}>
        导线宽
        <select value={settings.wireWidth} onChange={(e) => set({ wireWidth: Number(e.target.value) })} style={{ marginLeft: 'auto', border: '1px solid var(--line)', borderRadius: 5, background: 'var(--surface-soft)', color: 'var(--text)', fontSize: 11, padding: '2px 4px' }}>
          {[1, 1.6, 2, 2.6].map((v) => <option key={v} value={v}>{v} px</option>)}
        </select>
      </label>
      <button type="button" onClick={() => onChange({ ...DEFAULT_EDA })} style={{ alignSelf: 'flex-start', border: '1px solid var(--line)', background: 'var(--surface-soft)', color: 'var(--muted)', borderRadius: 6, padding: '3px 9px', fontSize: 10.5, cursor: 'pointer' }}>
        恢复默认
      </button>
    </div>
  );
}

function CanvasInner({ ir, editable = true, onChange, height = 520 }) {
  const nodes = Array.isArray(ir?.nodes) ? ir.nodes : [];
  const elements = Array.isArray(ir?.elements) ? ir.elements : [];
  const highlight = useMemo(() => new Set(ir?.highlight || []), [ir?.highlight]);
  const nodeIds = useMemo(() => new Set(nodes.map((n) => String(n.id))), [nodes]);
  const [settings, setSettings] = useState(() => loadEda());
  const [panelOpen, setPanelOpen] = useState(false);
  const flowRef = useRef(null);

  const updateSettings = useCallback((next) => {
    setSettings(next);
    saveEda(next);
  }, []);

  // 只接一根线的端点自动画成端口短线，方向取连线相对节点的主方向。
  const nodeGeometry = useMemo(() => {
    const map = new Map();
    nodes.forEach((n) => map.set(String(n.id), { degree: 0, links: [] }));
    elements.forEach((e) => {
      ['from', 'to'].forEach((side) => {
        const id = String(e?.[side] || '');
        const entry = map.get(id);
        if (!entry) return;
        entry.degree += 1;
        entry.links.push({ x: num(e.x), y: num(e.y), vertical: e.orientation === 'vertical' });
      });
    });
    return map;
  }, [nodes, elements]);

  const infoOf = useCallback((item, isNode) => {
    const text = String(item.label || item.id || '');
    const extra = isNode && item.type === 'bus' && item.voltageKV
      ? `${item.voltageKV} kV` : shortParams(item);
    return extra ? `${text} · ${extra}` : text;
  }, []);

  const rotateElement = useCallback((id, angle) => {
    if (!editable || !onChange) return;
    onChange({
      ...ir,
      elements: (ir.elements || []).map((item) => String(item.id) === id
        ? { ...item, rotation: Math.round(angle) % 360, orientation: Math.abs(Math.round(angle) % 180) === 90 ? 'vertical' : 'horizontal', edited: true }
        : item),
    });
  }, [editable, ir, onChange]);

  const initialNodes = useMemo(() => {
    const base = [
      ...nodes.map((node) => {
        const geometry = nodeGeometry.get(String(node.id));
        const links = geometry?.links || [];
        const vertical = links.length > 0 && links.every((p) => p.vertical
          || Math.abs(p.y - num(node.y)) > Math.abs(p.x - num(node.x)));
        const port = Boolean(node.port) || (geometry?.degree ?? 0) <= 1;
        const orientation = node.orientation || (vertical ? 'vertical' : 'horizontal');
        const { w, h } = junctionSize(node, port, orientation);
        return {
          id: `n:${node.id}`,
          type: 'junctionNode',
          position: { x: num(node.x) - w / 2, y: num(node.y) - h / 2 },
          data: { node, port, orientation },
          draggable: editable,
        };
      }),
      ...elements.map((element) => ({
        id: `e:${element.id}`,
        type: 'elementNode',
        position: { x: num(element.x) - 44, y: num(element.y) - 20 },
        data: {
          element,
          rotation: elementRotation(element),
          highlighted: highlight.has(element.id),
          lowConfidence: num(element.confidence, 1) < 0.7,
          title: `${element.label || element.id}：${infoOf(element, false)}`,
          rotatable: editable,
          onRotate: rotateElement,
        },
        draggable: editable,
      })),
    ];
    if (!settings.showLabels) return base;
    return base.concat(
      nodes.filter((n) => infoOf(n, true)).map((node) => ({
        id: `l:n:${node.id}`,
        type: 'infoLabel',
        position: { x: num(node.labelX, num(node.x) + 16), y: num(node.labelY, num(node.y) - 22) },
        data: { text: infoOf(node, true) },
        draggable: editable,
        selectable: false,
      })),
      elements.filter((e) => infoOf(e, false)).map((element) => ({
        id: `l:e:${element.id}`,
        type: 'infoLabel',
        position: { x: num(element.labelX, num(element.x) - 28), y: num(element.labelY, num(element.y) - 32) },
        data: { text: infoOf(element, false) },
        draggable: editable,
        selectable: false,
      })),
    );
  }, [nodes, elements, highlight, editable, settings.showLabels, infoOf, nodeGeometry, rotateElement]);

  const initialEdges = useMemo(() => {
    const pathOptions = { borderRadius: settings.roundWire ? 5 : 0, offset: 16 };
    const wires = elements.flatMap((element) => {
      const id = String(element.id || '');
      const from = String(element.from || '');
      const to = String(element.to || '');
      const vertical = element.orientation === 'vertical';
      const style = wireStyle(highlight.has(id), settings.wireWidth);
      const list = [];
      if (nodeIds.has(from)) {
        list.push({
          id: `w:${id}:from`,
          source: `n:${from}`, sourceHandle: 's',
          target: `e:${id}`, targetHandle: 'from',
          type: 'smoothstep', pathOptions, style, selectable: false,
        });
      }
      if (nodeIds.has(to)) {
        list.push({
          id: `w:${id}:to`,
          source: `e:${id}`, sourceHandle: 'to',
          target: `n:${to}`, targetHandle: 't',
          type: 'smoothstep', pathOptions, style, selectable: false,
        });
      }
      void vertical;
      return list;
    });
    if (!settings.showLabels) return wires;
    const leaders = [];
    nodes.filter((n) => infoOf(n, true)).forEach((node) => {
      leaders.push({
        id: `d:n:${node.id}`,
        source: `l:n:${node.id}`, sourceHandle: 'anchor',
        target: `n:${node.id}`, targetHandle: 't',
        type: 'straight', style: leaderStyle, selectable: false, deletable: false, focusable: false,
      });
    });
    elements.filter((e) => infoOf(e, false)).forEach((element) => {
      leaders.push({
        id: `d:e:${element.id}`,
        source: `l:e:${element.id}`, sourceHandle: 'anchor',
        target: `e:${element.id}`, targetHandle: 'center',
        type: 'straight', style: leaderStyle, selectable: false, deletable: false, focusable: false,
      });
    });
    return wires.concat(leaders);
  }, [elements, nodeIds, nodes, highlight, settings.showLabels, settings.roundWire, settings.wireWidth, infoOf]);

  const [flowNodes, setFlowNodes, onNodesChange] = useNodesState(initialNodes);
  const [flowEdges, setFlowEdges, onEdgesChange] = useEdgesState(initialEdges);

  useEffect(() => { setFlowNodes(initialNodes); }, [initialNodes, setFlowNodes]);
  useEffect(() => { setFlowEdges(initialEdges); }, [initialEdges, setFlowEdges]);

  const onNodeDragStop = useCallback((_event, node) => {
    if (!editable || !onChange || !node?.id) return;
    const x = Math.round(node.position.x);
    const y = Math.round(node.position.y);
    if (node.id.startsWith('l:')) {
      const rest = node.id.slice(2);
      const cut = rest.indexOf(':');
      const kind = rest.slice(0, cut);
      const id = rest.slice(cut + 1);
      if (kind === 'n') {
        onChange({ ...ir, nodes: (ir.nodes || []).map((item) => String(item.id) === id ? { ...item, labelX: x, labelY: y } : item) });
      } else if (kind === 'e') {
        onChange({ ...ir, elements: (ir.elements || []).map((item) => String(item.id) === id ? { ...item, labelX: x, labelY: y } : item) });
      }
      return;
    }
    const prefix = node.id.slice(0, 1);
    const id = node.id.slice(2);
    if (prefix === 'e') {
      onChange({
        ...ir,
        elements: (ir.elements || []).map((item) => String(item.id) === id
          ? { ...item, x: x + 44, y: y + 20, edited: true }
          : item),
      });
    } else if (prefix === 'n') {
      const target = (ir.nodes || []).find((item) => String(item.id) === id);
      const geometry = nodeGeometry.get(id);
      const links = geometry?.links || [];
      const vertical = target?.orientation === 'vertical'
        || (links.length > 0 && links.every((p) => p.vertical
          || Math.abs(p.y - num(target?.y)) > Math.abs(p.x - num(target?.x))));
      const { w, h } = junctionSize(target || {}, Boolean(target?.port) || (geometry?.degree ?? 0) <= 1, vertical ? 'vertical' : 'horizontal');
      onChange({
        ...ir,
        nodes: (ir.nodes || []).map((item) => String(item.id) === id
          ? { ...item, x: x + w / 2, y: y + h / 2 }
          : item),
      });
    }
  }, [editable, ir, onChange, nodeGeometry]);

  const onConnect = useCallback((connection) => {
    if (!editable || !onChange) return;
    const source = String(connection?.source || '');
    const target = String(connection?.target || '');
    let patch = null;
    if (source.startsWith('n:') && target.startsWith('e:') && connection.targetHandle === 'from') {
      patch = { id: target.slice(2), field: 'from', value: source.slice(2) };
    } else if (source.startsWith('e:') && connection.sourceHandle === 'from' && target.startsWith('n:')) {
      patch = { id: source.slice(2), field: 'from', value: target.slice(2) };
    } else if (source.startsWith('e:') && connection.sourceHandle === 'to' && target.startsWith('n:')) {
      patch = { id: source.slice(2), field: 'to', value: target.slice(2) };
    } else if (source.startsWith('n:') && target.startsWith('e:') && connection.targetHandle === 'to') {
      patch = { id: target.slice(2), field: 'to', value: source.slice(2) };
    }
    if (!patch) return;
    onChange({
      ...ir,
      elements: (ir.elements || []).map((item) => String(item.id) === patch.id
        ? { ...item, [patch.field]: patch.value, edited: true }
        : item),
    });
  }, [editable, ir, onChange]);

  const tidy = useCallback(() => {
    if (!editable || !onChange) return;
    onChange(tidyPowerIr(ir));
    window.setTimeout(() => flowRef.current?.fitView?.({ padding: 0.16 }), 60);
  }, [editable, ir, onChange]);

  const autoLayout = useCallback(() => {
    if (!editable || !onChange) return;
    onChange(layoutPowerIr(ir));
    window.setTimeout(() => flowRef.current?.fitView?.({ padding: 0.16 }), 60);
  }, [editable, ir, onChange]);

  const fit = useCallback(() => flowRef.current?.fitView?.({ padding: 0.16, duration: 250 }), []);
  const btn = {
    border: '1px solid var(--line)', background: 'var(--surface)', color: 'var(--text)',
    borderRadius: 6, padding: '2px 7px', fontSize: 10.5, cursor: 'pointer',
  };

  return (
    <div style={{ position: 'relative', display: 'flex', flexDirection: 'column', height: typeof height === 'number' ? height : height }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 8px', borderBottom: '1px solid var(--line)', flexWrap: 'wrap', fontSize: 10.5, color: 'var(--muted)' }}>
        <strong style={{ color: 'var(--text)', fontSize: 11.5 }}>{ir?.phase === 'transformed' ? '等量变换结果' : '原题电路图'}</strong>
        <span>滚轮缩放 · 拖空白平移{editable ? ' · 拖元件/标注改位置 · 拖端点改连接' : '（只读）'}</span>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
          <button type="button" onClick={fit} style={btn}>适应窗口</button>
          <button type="button" onClick={() => setPanelOpen((v) => !v)} style={{ ...btn, borderColor: panelOpen ? 'var(--accent)' : 'var(--line)' }}>图设置</button>
          {editable && onChange ? (
            <>
              <button type="button" onClick={tidy} style={{ ...btn, borderColor: 'var(--accent)', background: 'var(--accent)', color: '#fff' }}>整理摆位</button>
              <button type="button" onClick={autoLayout} style={btn} title="按电源→负荷重新分层，适合节点布局混乱时">重新分层</button>
            </>
          ) : null}
        </div>
      </div>
      <div style={{ flex: 1, minHeight: 260, background: 'var(--surface-soft, #f8fafc)' }}>
        <ReactFlow
          nodes={flowNodes}
          edges={flowEdges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onNodeDragStop={onNodeDragStop}
          onConnect={onConnect}
          onInit={(instance) => { flowRef.current = instance; }}
          fitView
          fitViewOptions={{ padding: 0.18 }}
          snapToGrid={settings.snap}
          snapGrid={[settings.gridSize, settings.gridSize]}
          minZoom={0.2}
          maxZoom={2.5}
          nodesDraggable={editable}
          nodesConnectable={editable}
          elementsSelectable
          deleteKeyCode={null}
          proOptions={{ hideAttribution: true }}
        >
          {settings.showGrid ? <Background variant={BackgroundVariant.Dots} color={GRID_COLOR} gap={settings.gridSize} size={1.2} /> : null}
          <Controls showInteractive={false} position="bottom-left" />
          <MiniMap pannable zoomable position="bottom-right" nodeColor={() => ACCENT} maskColor="rgba(148,163,184,.16)" />
        </ReactFlow>
      </div>
      {panelOpen ? <SettingsPanel settings={settings} onChange={updateSettings} onClose={() => setPanelOpen(false)} /> : null}
    </div>
  );
}

export default function PowerFlowCanvas(props) {
  return (
    <ReactFlowProvider>
      <CanvasInner {...props} />
    </ReactFlowProvider>
  );
}
