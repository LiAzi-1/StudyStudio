import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ElectricalSymbol, { equivalentValue, shuntMagnitude } from './ElectricalSymbol.jsx';
import { EDA_COLOR } from '../utils/powerTheme.js';
import {
  createEmptyCircuit,
  normalizeCircuit,
  validateCircuit,
  applyAction,
  createHistory,
  commitHistory,
  undoHistory,
  redoHistory,
  serializeCircuit,
  deserializeCircuit,
  circuitFromPowerIr,
  powerIrFromCircuit,
  portAbsolute,
  portMapOf,
  wirePoints,
} from '../../shared/circuit/index.mjs';

/**
 * AI 生成电路图 + 用户受限调整编辑器。
 *
 * 只编辑 AI 已经生成好的完整图：不提供元件库、不提供从空白画布自由建图。
 * 所有编辑都经过 shared/circuit/model.js 的白名单动作，非法操作返回原状态。
 */

const { accent: ACCENT, wire: WIRE, label: MUTED, surface: SURFACE, bus: BUS, warn: WARN } = EDA_COLOR;
const NODE_KINDS = new Set(['junction', 'bus', 'port']);
const num = (value, fallback = 0) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

function boundsOf(circuit) {
  const comps = circuit.components || [];
  if (!comps.length) return { minX: 0, minY: 0, maxX: 800, maxY: 500 };
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  comps.forEach((c) => {
    const x = Number(c.position?.x) || 0;
    const y = Number(c.position?.y) || 0;
    const vertical = (c.rotation || 0) % 180 === 90;
    // 符号按 132×60 画，母线 / 节点是小圆点或短线，取景时要算进符号本身的尺寸
    const halfW = NODE_KINDS.has(c.type) ? 40 : (vertical ? 34 : 70);
    const halfH = NODE_KINDS.has(c.type) ? 18 : (vertical ? 70 : 34);
    minX = Math.min(minX, x - halfW); maxX = Math.max(maxX, x + halfW);
    minY = Math.min(minY, y - halfH); maxY = Math.max(maxY, y + halfH);
  });
  return { minX, minY, maxX, maxY };
}

function fitView(circuit) {
  const b = boundsOf(circuit);
  // 按内容真实宽高取景：原理图通常很宽很扁，用固定 2:1 会在上下留出大片空白。
  // 纵向留白只需容纳标注（元件名 + 参数在导线上下各约 40~70px），
  // 所以下限取 190 而不是 300，否则一条水平支路会被塞进一个 300 高的空框里。
  const w = Math.max(600, (b.maxX - b.minX) + 110);
  const h = Math.max(190, (b.maxY - b.minY) + 150);
  return { x: (b.minX + b.maxX) / 2 - w / 2, y: (b.minY + b.maxY) / 2 - h / 2, w, h };
}

/** 点到线段的距离（线段都是水平或竖直，直接用矩形距离） */
function distanceToSegment(p, a, b) {
  const minX = Math.min(a.x, b.x); const maxX = Math.max(a.x, b.x);
  const minY = Math.min(a.y, b.y); const maxY = Math.max(a.y, b.y);
  const dx = Math.max(minX - p.x, 0, p.x - maxX);
  const dy = Math.max(minY - p.y, 0, p.y - maxY);
  return Math.hypot(dx, dy);
}

const polyPoints = (points) => points.map((p) => `${p.x},${p.y}`).join(' ');

function ComponentGlyph({ component, selected, dimmed, highlight = false }) {
  // highlight 只改颜色（这一步讲的是哪个元件），selected 才加虚线框
  const accent = selected || highlight;
  const type = String(component.type || '');
  const rotation = component.rotation || 0;
  if (NODE_KINDS.has(type)) {
    if (type === 'bus') {
      return (
        <g>
          <line x1={-36} y1={0} x2={36} y2={0} stroke={BUS} strokeWidth={7} strokeLinecap="round" />
          <circle r={4} fill={SURFACE} stroke={accent ? ACCENT : BUS} strokeWidth={2} />
        </g>
      );
    }
    if (type === 'port') {
      return <line x1={-22} y1={0} x2={22} y2={0} stroke={accent ? ACCENT : WIRE} strokeWidth={2.6} />;
    }
    return <circle r={6.2} fill={accent ? ACCENT : WIRE} stroke={SURFACE} strokeWidth={2.4} />;
  }
  return (
    <g opacity={dimmed ? 0.6 : 1}>
      <svg x={-66} y={-30} width={132} height={60} viewBox="0 0 88 40" style={{ overflow: 'visible' }}>
        <ElectricalSymbol
          element={{ type, label: component.label, params: component.properties || {} }}
          rotation={0}
          counterRotate={rotation}
          highlighted={accent}
        />
      </svg>
    </g>
  );
}

function FieldRow({ label, children }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11, color: 'var(--muted)' }}>
      {label}
      {children}
    </label>
  );
}

export default function CircuitEditor({ ir, editable = true, onChange, height = 560, highlight = [] }) {
  const sourceCircuit = useMemo(() => {
    if (ir?.circuit) {
      // 旧缓存可能存在端口复用，规范化时会自动补齐端口并保留折点。
      try { return normalizeCircuit(ir.circuit).circuit; } catch { return ir.circuit; }
    }
    try { return circuitFromPowerIr(ir); } catch { return createEmptyCircuit(); }
  }, [ir?.circuit, ir?.nodes, ir?.elements, ir?.gridSize]);

  const [history, setHistory] = useState(() => createHistory(sourceCircuit));
  const historyRef = useRef(history);
  const emittedRef = useRef(null);
  const circuit = history.present;
  useEffect(() => { historyRef.current = history; }, [history]);

  // 外部（AI 再生成 / 缓存载入）换图时重置历史；自己提交产生的引用不重置。
  useEffect(() => {
    if (sourceCircuit === emittedRef.current) return;
    emittedRef.current = null;
    setHistory(createHistory(sourceCircuit));
  }, [sourceCircuit]);

  const [selection, setSelection] = useState({ components: [], wires: [] });
  const [view, setView] = useState(() => fitView(sourceCircuit));
  // 分步讲解时把「这一步讲哪个元件」在图上点出来
  const highlightSet = useMemo(() => new Set((highlight || []).map((id) => String(id))), [highlight]);
  // 只读模式下换图（比如切到「第 N 步」）要重新取景：
  // 分步图与最终图可能用不同的坐标系，沿用旧 viewBox 会把图整个甩出画面。
  // 可编辑时不重取景，否则用户每拖一下元件画面就跳回默认位置。
  useEffect(() => {
    if (editable) return;
    setView(fitView(sourceCircuit));
  }, [sourceCircuit, editable]);
  const [settings, setSettings] = useState({ snap: true, align: true, showGrid: true, showPorts: false });
  const [expanded, setExpanded] = useState(false);
  const [notice, setNotice] = useState('');
  const [drag, setDrag] = useState(null);
  const [marquee, setMarquee] = useState(null);
  const [guides, setGuides] = useState([]);
  const dragRef = useRef(null);
  const svgRef = useRef(null);
  const fileRef = useRef(null);
  const clipboardRef = useRef(null);

  const wrapRef = useRef(null);
  const [boxSize, setBoxSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (r?.width) setBoxSize({ w: Math.round(r.width), h: Math.round(r.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // 文字不随缩放变小：按当前缩放比反向放大字号，屏幕上始终是 12~13px
  const viewScale = (boxSize.w && boxSize.h)
    ? Math.min(boxSize.w / view.w, boxSize.h / view.h) || 1
    : 1;
  const fs = useCallback((px) => px / viewScale, [viewScale]);
  // 原理图通常很宽很扁：按内容宽高比决定画布高度，容器里就不会上下各留一大片空白
  // 这里的最小高度要和 fitView 保持一致，否则取景框比画布"方"，图又被缩小一圈
  const contentAspect = useMemo(() => {
    const b = boundsOf(sourceCircuit);
    const w = Math.max(600, (b.maxX - b.minX) + 160);
    const h = Math.max(190, (b.maxY - b.minY) + 150);
    return w / h;
  }, [sourceCircuit]);
  // 画布高度 = 内容按比例缩放后的高度 + 工具栏高度：
  // 少算工具栏会让 viewBox 比容器更"方"，取景被迫按高度缩，图就显小。
  const TOOLBAR_H = 56;
  const boxHeight = expanded
    ? '100%'
    : Math.max(220, Math.min(height, Math.round((boxSize.w || 720) / contentAspect) + TOOLBAR_H));

  const validation = useMemo(() => validateCircuit(circuit), [circuit]);
  const portMap = useMemo(() => portMapOf(circuit), [circuit]);
  const ownerOf = useMemo(() => {
    const m = new Map();
    (circuit.components || []).forEach((c) => (c.ports || []).forEach((p) => m.set(String(p), String(c.id))));
    return m;
  }, [circuit]);

  const emit = useCallback((next) => {
    emittedRef.current = next;
    if (!onChange) return;
    onChange({ ...(ir || {}), ...powerIrFromCircuit(next, ir || {}) });
  }, [ir, onChange]);

  const commit = useCallback((next) => {
    setHistory((prev) => commitHistory(prev, next));
    emit(next);
  }, [emit]);

  const dispatch = useCallback((action, opts = {}) => {
    const result = applyAction(historyRef.current.present, action, {
      snapToGrid: settings.snap,
      align: settings.align,
      ...opts,
    });
    if (!result.ok) {
      setNotice(result.error || '操作被拒绝');
      return null;
    }
    setNotice('');
    commit(result.circuit);
    return result;
  }, [commit, settings.snap, settings.align]);

  const toWorld = useCallback((event) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    const scale = Math.min(rect.width / view.w, rect.height / view.h);
    const ox = (rect.width - view.w * scale) / 2;
    const oy = (rect.height - view.h * scale) / 2;
    return {
      x: view.x + (event.clientX - rect.left - ox) / scale,
      y: view.y + (event.clientY - rect.top - oy) / scale,
    };
  }, [view]);

  const beginDrag = useCallback((event, payload, capture = true) => {
    if (!editable) return;
    event.stopPropagation();
    dragRef.current = { ...payload, origin: historyRef.current.present };
    setDrag(payload.kind);
    if (capture) event.currentTarget?.setPointerCapture?.(event.pointerId);
  }, [editable]);

  const onComponentDown = useCallback((event, id) => {
    if (!editable) return;
    const already = selection.components.includes(id);
    const ids = already ? selection.components : [id];
    setSelection({ components: ids, wires: [] });
    const positions = {};
    historyRef.current.present.components.forEach((c) => {
      if (ids.includes(String(c.id))) positions[c.id] = { ...c.position };
    });
    beginDrag(event, { kind: 'components', start: toWorld(event), positions });
  }, [editable, selection.components, beginDrag, toWorld]);

  const onWaypointDown = useCallback((event, wireId, index) => {
    beginDrag(event, { kind: 'waypoint', wireId, index, start: toWorld(event) });
  }, [beginDrag, toWorld]);

  const onEndpointDown = useCallback((event, wireId, end) => {
    if (!editable || circuit.wires.find((w) => String(w.id) === String(wireId))?.locked) return;
    beginDrag(event, { kind: 'reconnect', wireId, end }, false);
  }, [editable, circuit.wires, beginDrag]);

  const onPointerMove = useCallback((event) => {
    const d = dragRef.current;
    if (!d) return;
    if (d.kind === 'pan') {
      const rect = svgRef.current?.getBoundingClientRect();
      if (!rect) return;
      const scale = Math.min(rect.width / d.view.w, rect.height / d.view.h);
      setView({ ...d.view, x: d.view.x - (event.clientX - d.clientX) / scale, y: d.view.y - (event.clientY - d.clientY) / scale });
      return;
    }
    if (d.kind === 'marquee') {
      d.current = toWorld(event);
      setMarquee({ start: d.start, current: d.current });
      return;
    }
    if (!editable) return;
    const opts = { snapToGrid: settings.snap && !event.altKey, align: settings.align && !event.altKey };
    if (d.kind === 'components') {
      const p = toWorld(event);
      const positions = {};
      Object.entries(d.positions).forEach(([id, origin]) => {
        positions[id] = { x: origin.x + p.x - d.start.x, y: origin.y + p.y - d.start.y };
      });
      const result = applyAction(d.origin, { type: 'moveComponentsTo', positions }, opts);
      if (result.ok) {
        setHistory((prev) => ({ ...prev, present: result.circuit }));
        const anchor = result.circuit.components.find((c) => String(c.id) === Object.keys(positions)[0]);
        if (anchor && settings.align && !event.altKey) {
          const lines = [];
          result.circuit.components.forEach((other) => {
            if (String(other.id) === String(anchor.id)) return;
            if (Math.abs(num(other.position?.x) - num(anchor.position?.x)) < 2) lines.push({ axis: 'x', value: num(anchor.position.x) });
            if (Math.abs(num(other.position?.y) - num(anchor.position?.y)) < 2) lines.push({ axis: 'y', value: num(anchor.position.y) });
          });
          setGuides(lines.slice(0, 6));
        } else setGuides([]);
      } else setNotice(result.error);
      return;
    }
    if (d.kind === 'segment') {
      const wire = (d.origin.wires || []).find((w) => String(w.id) === String(d.wireId));
      if (!wire) return;
      const pts = wirePoints(d.origin, wire);
      const a = pts[d.index]; const b = pts[d.index + 1];
      if (!a || !b) return;
      const p = toWorld(event);
      const horizontal = Math.abs(a.y - b.y) <= 0.75;
      const delta = horizontal ? { y: p.y - d.start.y } : { x: p.x - d.start.x };
      const result = applyAction(d.origin, {
        type: 'moveSegment', wireId: d.wireId, index: d.index, delta,
      }, opts);
      if (result.ok) setHistory((prev) => ({ ...prev, present: result.circuit }));
      else setNotice(result.error);
      return;
    }
    if (d.kind === 'waypoint') {
      const result = applyAction(d.origin, {
        type: 'moveWaypoint', wireId: d.wireId, index: d.index, point: toWorld(event),
      }, opts);
      if (result.ok) setHistory((prev) => ({ ...prev, present: result.circuit }));
      return;
    }
  }, [editable, settings.snap, settings.align, toWorld]);

  const onPointerUp = useCallback((event) => {
    const d = dragRef.current;
    dragRef.current = null;
    setDrag(null);
    setGuides([]);
    if (!d) return;
    if (d.kind === 'reconnect') return; // 由目标端口的 onPortUp 处理
    if (d.kind === 'components' || d.kind === 'waypoint' || d.kind === 'segment') {
      const final = historyRef.current.present;
      // 只是点了一下没拖动：不写历史，避免双击时攒出一堆空撤销步
      if (final === d.origin) return;
      setHistory((prev) => ({ ...prev, past: [...prev.past, d.origin], present: final, future: [] }));
      emit(final);
      return;
    }
    if (d.kind === 'marquee') {
      const a = d.start; const b = d.current || a;
      const x1 = Math.min(a.x, b.x); const x2 = Math.max(a.x, b.x);
      const y1 = Math.min(a.y, b.y); const y2 = Math.max(a.y, b.y);
      const ids = circuit.components.filter((c) => {
        const p = c.position;
        return p.x >= x1 && p.x <= x2 && p.y >= y1 && p.y <= y2;
      }).map((c) => String(c.id));
      setSelection({ components: ids, wires: [] });
      setMarquee(null);
    }
    void event;
  }, [circuit.components, emit]);

  const onBackgroundDown = useCallback((event) => {
    setSelection({ components: [], wires: [] });
    if (event.shiftKey) {
      const p = toWorld(event);
      dragRef.current = { kind: 'marquee', start: p, current: p };
      setMarquee({ start: p, current: p });
      setDrag('marquee');
    } else {
      dragRef.current = { kind: 'pan', clientX: event.clientX, clientY: event.clientY, view: { ...view } };
      setDrag('pan');
    }
    event.currentTarget?.setPointerCapture?.(event.pointerId);
  }, [toWorld, view]);

  const onPortUp = useCallback((event, portId) => {
    const d = dragRef.current;
    if (!d || d.kind !== 'reconnect') return;
    event.stopPropagation();
    dragRef.current = null;
    setDrag(null);
    const direction = portMap.get(String(portId))?.direction;
    const patch = d.end === 'source'
      ? { wireId: d.wireId, sourcePortId: portId }
      : { wireId: d.wireId, targetPortId: portId };
    // 方向校验由模型完成；这里先做一次直观拦截，给出更明确的提示。
    if ((d.end === 'source' && direction !== 'out') || (d.end === 'target' && direction !== 'in')) {
      setNotice(d.end === 'source' ? '起点必须是输出端口（out）' : '终点必须是输入端口（in）');
      return;
    }
    dispatch({ type: 'reconnectWire', ...patch });
  }, [dragRef, portMap, dispatch]);

  // 滚轮缩放必须挂在原生非 passive 监听上：React 的 onWheel 在根节点是 passive，
  // preventDefault 无效，于是缩放的同时页面也跟着上下滚。
  const zoomAt = useCallback((clientX, clientY, factor) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;
    setView((v) => {
      const scale = Math.min(rect.width / v.w, rect.height / v.h) || 1;
      const ox = (rect.width - v.w * scale) / 2;
      const oy = (rect.height - v.h * scale) / 2;
      const ax = v.x + (clientX - rect.left - ox) / scale;
      const ay = v.y + (clientY - rect.top - oy) / scale;
      const w = Math.min(6000, Math.max(140, v.w * factor));
      const h = Math.min(4000, Math.max(90, v.h * factor));
      const fx = w / v.w; const fy = h / v.h;
      return { x: ax - (ax - v.x) * fx, y: ay - (ay - v.y) * fy, w, h };
    });
  }, []);

  useEffect(() => {
    const el = svgRef.current;
    if (!el) return undefined;
    const handler = (event) => {
      event.preventDefault();
      event.stopPropagation();
      const factor = event.deltaY > 0 ? 1.12 : 1 / 1.12;
      zoomAt(event.clientX, event.clientY, factor);
    };
    el.addEventListener('wheel', handler, { passive: false });
    return () => el.removeEventListener('wheel', handler);
  }, [zoomAt]);

  /* ---------------- 连线编辑：整段平移 / 加折点 / 删折点 ---------------- */

  // 返回鼠标位置最近的那一段（0 表示端口引出段）
  const segmentIndexAt = useCallback((wire, world) => {
    const pts = wirePoints(circuit, wire);
    let best = null;
    for (let i = 0; i < pts.length - 1; i += 1) {
      const d = distanceToSegment(world, pts[i], pts[i + 1]);
      if (!best || d < best.distance) best = { index: i, distance: d };
    }
    return best && best.distance <= 14 ? best.index : null;
  }, [circuit]);

  const onWireDown = useCallback((event, wire) => {
    event.stopPropagation();
    setSelection({ components: [], wires: [String(wire.id)] });
    if (!editable || wire.locked) return;
    const world = toWorld(event);
    const index = segmentIndexAt(wire, world);
    if (index == null) { setNotice('请把鼠标对准连线再双击（离得太远）'); return; }
    beginDrag(event, { kind: 'segment', wireId: wire.id, index, start: world });
  }, [editable, toWorld, segmentIndexAt, beginDrag]);

  // 双击连线：在双击处插一个折点（自动落在导线所在的那条线上）
  const onWireDoubleClick = useCallback((event, wire) => {
    if (!editable || wire.locked) return;
    event.stopPropagation();
    const world = toWorld(event);
    const index = segmentIndexAt(wire, world);
    if (index == null) { setNotice('请把鼠标对准连线再双击（离得太远）'); return; }
    const pts = wirePoints(circuit, wire);
    const a = pts[index]; const b = pts[index + 1];
    const horizontal = Math.abs(a.y - b.y) <= 0.75;
    const point = horizontal
      ? { x: Math.min(Math.max(world.x, Math.min(a.x, b.x)), Math.max(a.x, b.x)), y: a.y }
      : { x: a.x, y: Math.min(Math.max(world.y, Math.min(a.y, b.y)), Math.max(a.y, b.y)) };
    if (index < 0) { setNotice('这里没有可加折点的线段'); return; }
    // 插入点已经投影到导线上，不能再吸到网格，否则会偏离原线产生斜段
    dispatch({ type: 'addWaypoint', wireId: wire.id, index, point }, { snapToGrid: false });
  }, [editable, toWorld, segmentIndexAt, circuit, dispatch]);

  const onWaypointDoubleClick = useCallback((event, wireId, index) => {
    if (!editable) return;
    event.stopPropagation();
    dispatch({ type: 'removeWaypoint', wireId, index });
  }, [editable, dispatch]);

  const undo = useCallback(() => {
    setHistory((prev) => {
      const next = undoHistory(prev);
      if (next !== prev) emit(next.present);
      return next;
    });
  }, [emit]);
  const redo = useCallback(() => {
    setHistory((prev) => {
      const next = redoHistory(prev);
      if (next !== prev) emit(next.present);
      return next;
    });
  }, [emit]);

  const removeSelected = useCallback(() => {
    if (!editable) return;
    const componentIds = selection.components;
    const wireIds = selection.wires;
    if (!componentIds.length && !wireIds.length) return;
    dispatch({ type: 'deleteSelection', componentIds, wireIds });
    setSelection({ components: [], wires: [] });
  }, [editable, selection, dispatch]);

  const copySelected = useCallback(() => {
    const ids = selection.components;
    if (!ids.length) return;
    clipboardRef.current = { ids };
    setNotice(`已复制 ${ids.length} 个元件`);
  }, [selection]);

  const paste = useCallback(() => {
    if (!editable || !clipboardRef.current) return;
    const result = dispatch({ type: 'duplicateSelection', ids: clipboardRef.current.ids });
    if (result) setSelection({ components: result.newIds || [], wires: [] });
  }, [editable, dispatch]);

  const rotateSelected = useCallback((delta = 90) => {
    if (!editable || selection.components.length !== 1) return;
    dispatch({ type: 'rotateComponent', id: selection.components[0], delta });
  }, [editable, selection, dispatch]);

  const toggleLock = useCallback(() => {
    if (!editable) return;
    if (selection.components.length) dispatch({ type: 'setLocked', kind: 'component', ids: selection.components, locked: true });
    else if (selection.wires.length) dispatch({ type: 'setLocked', kind: 'wire', ids: selection.wires, locked: true });
  }, [editable, selection, dispatch]);

  const unlockSelected = useCallback(() => {
    if (!editable) return;
    if (selection.components.length) dispatch({ type: 'setLocked', kind: 'component', ids: selection.components, locked: false });
    else if (selection.wires.length) dispatch({ type: 'setLocked', kind: 'wire', ids: selection.wires, locked: false });
  }, [editable, selection, dispatch]);

  useEffect(() => {
    const onKey = (event) => {
      const tag = String(event.target?.tagName || '');
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) || event.target?.isContentEditable) return;
      const mod = event.ctrlKey || event.metaKey;
      if (mod && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) redo(); else undo();
      } else if (mod && event.key.toLowerCase() === 'y') {
        event.preventDefault(); redo();
      } else if (mod && event.key.toLowerCase() === 'c') {
        event.preventDefault(); copySelected();
      } else if (mod && event.key.toLowerCase() === 'v') {
        event.preventDefault(); paste();
      } else if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault(); removeSelected();
      } else if (event.key.toLowerCase() === 'r') {
        event.preventDefault(); rotateSelected(event.shiftKey ? -90 : 90);
      } else if (event.key === 'Escape') {
        if (expanded) setExpanded(false);
        else setSelection({ components: [], wires: [] });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo, copySelected, paste, removeSelected, rotateSelected, expanded]);

  const exportJson = useCallback(() => {
    const text = serializeCircuit(circuit);
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url; a.download = 'circuit-edited.json'; a.click();
    URL.revokeObjectURL(url);
  }, [circuit]);

  const importJson = useCallback((event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const loaded = deserializeCircuit(String(reader.result || ''));
      if (!loaded.ok) { setNotice(loaded.error); return; }
      setNotice(loaded.warnings.join('；') || '导入成功');
      commit(loaded.circuit);
      setSelection({ components: [], wires: [] });
      setView(fitView(loaded.circuit));
    };
    reader.readAsText(file);
    event.target.value = '';
  }, [commit]);

  const selectedComponent = selection.components.length === 1
    ? circuit.components.find((c) => String(c.id) === String(selection.components[0])) : null;
  const selectedWire = selection.wires.length === 1
    ? circuit.wires.find((w) => String(w.id) === String(selection.wires[0])) : null;

  const updateLabel = (label) => {
    if (!selectedComponent) return;
    dispatch({ type: 'setComponent', id: selectedComponent.id, label });
  };
  const updateProperties = (text) => {
    if (!selectedComponent) return;
    try {
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('参数必须是 JSON 对象');
      dispatch({ type: 'setComponent', id: selectedComponent.id, properties: parsed });
    } catch (error) {
      setNotice(`参数格式错误：${error.message}`);
    }
  };

  const btn = (disabled = false, active = false) => ({
    border: `1px solid ${active ? ACCENT : 'var(--line)'}`,
    background: active ? ACCENT : 'var(--surface)',
    color: active ? '#fff' : 'var(--text)',
    borderRadius: 6, padding: '2px 8px', fontSize: 10.5, cursor: disabled ? 'not-allowed' : 'pointer',
    opacity: disabled ? 0.45 : 1,
  });

  const grid = circuit.gridSize || 20;
  const gridPattern = settings.showGrid ? (
    <defs>
      <pattern id="circuit-grid" width={grid} height={grid} patternUnits="userSpaceOnUse">
        <circle cx={0.5} cy={0.5} r={0.8} fill={MUTED} opacity={0.35} />
      </pattern>
    </defs>
  ) : null;

  return (
    <div ref={wrapRef} style={expanded ? {
      position: 'fixed', inset: 10, zIndex: 90, display: 'flex', flexDirection: 'column',
      background: 'var(--surface)', borderRadius: 12, boxShadow: '0 24px 80px rgba(15,23,42,.35)',
      border: '1px solid var(--line)', overflow: 'hidden',
    } : { position: 'relative', display: 'flex', flexDirection: 'column', height: boxHeight }}>
      <div style={{
        display: 'flex', alignItems: 'center', gap: 5, padding: '5px 8px', flexWrap: 'wrap',
        borderBottom: '1px solid var(--line)', fontSize: 10.5, color: 'var(--muted)',
      }}>
        <strong style={{ fontSize: 11.5, color: 'var(--text)' }}>{editable ? '电路图编辑器' : '等值电路图'}</strong>
        <span>· {circuit.components.length} 元件 / {circuit.wires.length} 连线</span>
        {validation.dangling?.length ? (
          <span
            style={{ color: WARN, fontWeight: 700, cursor: 'help' }}
            title={validation.dangling.map((d) => `${d.label} 有一侧端口未接线`).join('\n')}
          >
            ⚠ {validation.dangling.length} 处未接线
          </span>
        ) : null}
        <span style={{ opacity: 0.75 }}>
          {editable
            ? '· 拖元件移动 · 拖连线中段平移 · 双击连线加折点 · 双击折点删除 · Shift+框选 · Alt 禁用吸附'
            : '· 滚轮缩放，拖动空白处平移'}
        </span>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {editable ? (
            <>
              <button type="button" style={btn(selection.components.length !== 1)} onClick={() => rotateSelected(90)} title="R：顺时针 90°">旋转90°</button>
              <button type="button" style={btn(!selection.components.length && !selection.wires.length)} onClick={removeSelected} title="Delete">删除</button>
              <button type="button" style={btn()} onClick={copySelected} title="Ctrl+C">复制</button>
              <button type="button" style={btn(!clipboardRef.current)} onClick={paste} title="Ctrl+V">粘贴</button>
              <button type="button" style={btn(!history.past.length)} onClick={undo} title="Ctrl+Z">撤销</button>
              <button type="button" style={btn(!history.future.length)} onClick={redo} title="Ctrl+Y">重做</button>
              <button type="button" style={btn(!selection.components.length && !selection.wires.length)} onClick={toggleLock} title="锁定所选，禁止移动/删除">锁定</button>
              <button type="button" style={btn(!selection.components.length && !selection.wires.length)} onClick={unlockSelected}>解锁</button>
              <button type="button" style={btn(false, settings.snap)} onClick={() => setSettings((s) => ({ ...s, snap: !s.snap }))}>网格吸附</button>
              <button type="button" style={btn(false, settings.align)} onClick={() => setSettings((s) => ({ ...s, align: !s.align }))}>智能对齐</button>
              <button type="button" style={btn(false, settings.showPorts)} onClick={() => setSettings((s) => ({ ...s, showPorts: !s.showPorts }))}>端口</button>
            </>
          ) : null}
          <button type="button" style={btn(false, settings.showGrid)} onClick={() => setSettings((s) => ({ ...s, showGrid: !s.showGrid }))}>网格</button>
          <button type="button" style={btn()} onClick={() => setView(fitView(circuit))}>适应窗口</button>
          <button type="button" style={btn(false, expanded)} onClick={() => setExpanded((v) => !v)}>{expanded ? '退出全屏' : '全屏查看'}</button>
          <button type="button" style={btn()} onClick={exportJson}>导出 JSON</button>
          {editable ? (
            <button type="button" style={btn(false)} onClick={() => fileRef.current?.click()}>导入 JSON</button>
          ) : null}
          <input ref={fileRef} type="file" accept="application/json,.json" onChange={importJson} style={{ display: 'none' }} />
        </div>
      </div>

      <div style={{ flex: 1, minHeight: 260, background: 'var(--surface-soft, #f8fafc)', position: 'relative', overflow: 'hidden', overscrollBehavior: 'contain' }}>
        <svg
          ref={svgRef}
          viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
          preserveAspectRatio="xMidYMid meet"
          onPointerDown={onBackgroundDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          style={{ width: '100%', height: '100%', cursor: drag === 'pan' ? 'grabbing' : (drag === 'marquee' ? 'crosshair' : 'default'), touchAction: 'none' }}
        >
          {gridPattern ? <rect x={view.x} y={view.y} width={view.w} height={view.h} fill="url(#circuit-grid)" /> : null}

          {circuit.wires.map((wire) => {
            const points = wirePoints(circuit, wire);
            if (!points.length) return null;
            const illegal = validation.illegalWireIds.includes(String(wire.id));
            const selected = selection.wires.includes(String(wire.id));
            return (
              <g
                key={wire.id}
                onPointerDown={(e) => onWireDown(e, wire)}
                onDoubleClick={(e) => onWireDoubleClick(e, wire)}
                style={{ cursor: editable && !wire.locked ? 'move' : 'pointer' }}
              >
                {/* 加宽的透明命中区：细线也好抓 */}
                <polyline
                  points={polyPoints(points)}
                  fill="none" stroke="transparent" strokeWidth={16}
                  strokeLinejoin="round" strokeLinecap="round"
                  style={{ pointerEvents: 'stroke' }}
                />
                <polyline
                  points={polyPoints(points)}
                  fill="none"
                  stroke={illegal ? WARN : (selected ? ACCENT : WIRE)}
                  strokeWidth={illegal ? 2.8 : (selected ? 2.6 : 2)}
                  strokeDasharray={illegal ? '6 4' : undefined}
                  strokeLinejoin="round"
                  pointerEvents="none"
                />
                {selected && editable && !wire.locked ? (
                  <g>
                    {(wire.waypoints || []).map((p, index) => (
                      <circle
                        key={`${wire.id}-wp-${index}`}
                        cx={p.x} cy={p.y} r={6}
                        fill={SURFACE} stroke={ACCENT} strokeWidth={1.6}
                        style={{ cursor: 'move' }}
                        onPointerDown={(e) => onWaypointDown(e, wire.id, index)}
                        onDoubleClick={(e) => onWaypointDoubleClick(e, wire.id, index)}
                      >
                        <title>拖动调整拐点，双击删除</title>
                      </circle>
                    ))}
                    <circle cx={points[0].x} cy={points[0].y} r={5} fill={ACCENT} stroke={SURFACE} strokeWidth={1.5}
                      onPointerDown={(e) => onEndpointDown(e, wire.id, 'source')} style={{ cursor: 'crosshair' }} />
                    <circle cx={points[points.length - 1].x} cy={points[points.length - 1].y} r={5} fill={ACCENT} stroke={SURFACE} strokeWidth={1.5}
                      onPointerDown={(e) => onEndpointDown(e, wire.id, 'target')} style={{ cursor: 'crosshair' }} />
                  </g>
                ) : null}
              </g>
            );
          })}

          {circuit.components.map((component) => {
            const p = component.position || { x: 0, y: 0 };
            const selected = selection.components.includes(String(component.id));
            const isNode = NODE_KINDS.has(component.type);
            const props = component.properties || {};
            const rawLabel = String(component.label || component.id || '');
            // 变换后的图按教材画成等值电路：发电机 = 电压源 + 串联电抗，
            // 变压器 = Z_T（精确模型再挂 Y_T），线路 = Z_L（有电纳时两端 Y/2）。
            // 标签只写「名称 + 等值参数」，铭牌留在原图里。
            const puText = equivalentValue({ type: component.type, params: props });
            // 画布上只留「名称 + 最关键一个参数」，完整铭牌看下方表格 / 属性面板，
            // 否则一排元件标签会连成一片互相压住
            const labelParts = rawLabel.split(' · ');
            const elementName = props.transformed
              ? labelParts[0]
              : labelParts.slice(0, 2).join(' · ');
            const valueText = props.transformed ? puText : '';
            const elementLabel = [elementName, valueText].filter(Boolean).join(' ');
            // 一行写「Z_L=21.6+j32.96Ω，Y/2=j1.104×10⁻⁴S」会横跨两百多像素，
            // 相邻元件的标签必然叠在一起；按逗号拆行，每行只留一个参数。
            const valueLines = valueText ? valueText.split(/[，,]\s*/).filter(Boolean) : [];
            // 有对地导纳支路时，接地符号要占掉元件下方 16px，标签整体下移让开
            const labelDrop = (props.transformed && shuntMagnitude(props) > 1e-9) ? 46 : 34;
            return (
              <g key={component.id}>
                <g
                  transform={`translate(${p.x} ${p.y}) rotate(${component.rotation || 0})`}
                  onPointerDown={(e) => onComponentDown(e, String(component.id))}
                  style={{ cursor: component.locked ? 'not-allowed' : 'grab' }}
                >
                  {selected ? (
                    <rect x={-70} y={-38} width={140} height={76} rx={6} fill="none" stroke={ACCENT} strokeWidth={1.2} strokeDasharray="4 3" />
                  ) : null}
                  <ComponentGlyph
                    component={component}
                    selected={selected}
                    highlight={highlightSet.has(String(component.id))}
                    dimmed={component.locked}
                  />
                  {(settings.showPorts || selected) ? (component.ports || []).map((pid) => {
                    const port = portMap.get(String(pid));
                    if (!port) return null;
                    return (
                      <circle
                        key={pid}
                        cx={port.relativePos.x} cy={port.relativePos.y} r={selected ? 5 : 2.4}
                        fill={port.direction === 'out' ? ACCENT : SURFACE}
                        stroke={ACCENT} strokeWidth={1.2} opacity={selected ? 1 : 0.45}
                        onPointerUp={(e) => onPortUp(e, String(pid))}
                        style={{ cursor: 'crosshair' }}
                      />
                    );
                  }) : null}
                </g>
                {/* 标签不跟随旋转，竖放元件的文字仍保持水平可读 */}
                {isNode ? (
                  <text x={p.x} y={p.y - fs(component.type === 'bus' ? 22 : 17)} textAnchor="middle" fontSize={fs(13)} fontWeight={600}
                    fill={selected ? ACCENT : MUTED} stroke="var(--surface, #fff)" strokeWidth={fs(3.6)} paintOrder="stroke" pointerEvents="none">
                    {component.label || component.id}
                    {component.properties?.voltageKV && !/kV/i.test(String(component.label || ''))
                      ? ` ${component.properties.voltageKV}kV` : ''}
                  </text>
                ) : elementLabel ? (
                  (component.rotation || 0) % 180 === 90 ? (
                    // 竖放元件：名称 + 数值分两行放右侧，避免压在竖直导线上、也避免横向撞到相邻支路
                    <text x={p.x + fs(40)} y={p.y - (valueLines.length ? fs(4) : 0)} textAnchor="start" fontSize={fs(12)} fontWeight={600}
                      fill={selected ? ACCENT : MUTED} stroke="var(--surface, #fff)" strokeWidth={fs(3.4)} paintOrder="stroke" pointerEvents="none">
                      <tspan x={p.x + fs(40)}>{elementName}</tspan>
                      {valueLines.map((line, index) => <tspan key={index} x={p.x + fs(40)} dy={fs(13)}>{line}</tspan>)}
                    </text>
                  ) : valueLines.length ? (
                    // 横放元件：名称与数值放到导线下方，把导线上方留给母线 / 节点标注
                    <text x={p.x} y={p.y + fs(labelDrop)} textAnchor="middle" fontSize={fs(12)} fontWeight={600}
                      fill={selected ? ACCENT : MUTED} stroke="var(--surface, #fff)" strokeWidth={fs(3.4)} paintOrder="stroke" pointerEvents="none">
                      <tspan x={p.x}>{elementName}</tspan>
                      {valueLines.map((line, index) => <tspan key={index} x={p.x} dy={fs(13)}>{line}</tspan>)}
                    </text>
                  ) : (
                    // 原图（未变换）：元件名放符号下方，上方整条留给母线 / 节点标注
                    <text x={p.x} y={p.y + fs(30)} textAnchor="middle" fontSize={fs(13)} fontWeight={600}
                      fill={selected ? ACCENT : MUTED} stroke="var(--surface, #fff)" strokeWidth={fs(3.6)} paintOrder="stroke" pointerEvents="none">
                      {elementName}
                    </text>
                  )
                ) : null}
              </g>
            );
          })}

          {guides.map((g, i) => (g.axis === 'x' ? (
            <line key={`guide-${i}`} x1={g.value} y1={view.y} x2={g.value} y2={view.y + view.h}
              stroke={ACCENT} strokeWidth={0.8} strokeDasharray="5 5" opacity={0.55} pointerEvents="none" />
          ) : (
            <line key={`guide-${i}`} x1={view.x} y1={g.value} x2={view.x + view.w} y2={g.value}
              stroke={ACCENT} strokeWidth={0.8} strokeDasharray="5 5" opacity={0.55} pointerEvents="none" />
          )))}

          {marquee ? (() => {
            const a = marquee.start; const b = marquee.current;
            return (
              <rect
                x={Math.min(a.x, b.x)} y={Math.min(a.y, b.y)}
                width={Math.abs(b.x - a.x)} height={Math.abs(b.y - a.y)}
                fill={`${ACCENT}18`} stroke={ACCENT} strokeDasharray="4 3" pointerEvents="none"
              />
            );
          })() : null}
        </svg>

        {notice ? (
          <div style={{ position: 'absolute', left: 10, bottom: 10, maxWidth: '70%', padding: '5px 9px', borderRadius: 6, background: `${WARN}1f`, border: `1px solid ${WARN}`, color: 'var(--text)', fontSize: 10.5 }}>
            {notice}
            <button type="button" onClick={() => setNotice('')} style={{ marginLeft: 8, border: 'none', background: 'transparent', color: 'var(--muted)', cursor: 'pointer' }}>×</button>
          </div>
        ) : null}

        {(selectedComponent || selectedWire) && editable ? (
          <div style={{
            position: 'absolute', top: 8, right: 8, width: 226, maxHeight: 'calc(100% - 20px)', overflow: 'auto',
            padding: 10, border: '1px solid var(--line)', borderRadius: 8, background: 'var(--surface)',
            boxShadow: '0 8px 24px rgba(15,23,42,.14)', display: 'flex', flexDirection: 'column', gap: 8,
          }}>
            <div style={{ fontSize: 11.5, fontWeight: 700 }}>
              {selectedComponent ? `元件：${selectedComponent.label || selectedComponent.id}` : `连线：${selectedWire.id}`}
              <button type="button" onClick={() => setSelection({ components: [], wires: [] })} style={{ float: 'right', border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--muted)' }}>×</button>
            </div>
            {selectedComponent ? (
              <>
                <FieldRow label="标签">
                  <input key={`l-${selectedComponent.id}`} defaultValue={selectedComponent.label}
                    onBlur={(e) => updateLabel(e.target.value)}
                    style={{ border: '1px solid var(--line)', borderRadius: 5, padding: '3px 5px', background: 'var(--surface-soft)', color: 'var(--text)', fontSize: 11 }} />
                </FieldRow>
                <FieldRow label="参数（JSON 对象）">
                  <textarea key={`p-${selectedComponent.id}`} defaultValue={JSON.stringify(selectedComponent.properties || {}, null, 2)}
                    rows={6} onBlur={(e) => updateProperties(e.target.value)}
                    style={{ border: '1px solid var(--line)', borderRadius: 5, padding: '3px 5px', background: 'var(--surface-soft)', color: 'var(--text)', fontSize: 10, fontFamily: 'monospace', resize: 'vertical' }} />
                </FieldRow>
                <div style={{ fontSize: 10, color: 'var(--muted)' }}>
                  位置 ({Math.round(selectedComponent.position.x)}, {Math.round(selectedComponent.position.y)}) · 旋转 {selectedComponent.rotation || 0}°
                </div>
                <label style={{ display: 'flex', gap: 5, alignItems: 'center', fontSize: 11 }}>
                  <input type="checkbox" checked={Boolean(selectedComponent.locked)}
                    onChange={(e) => dispatch({ type: 'setLocked', kind: 'component', ids: [selectedComponent.id], locked: e.target.checked })} />
                  锁定（禁止移动 / 删除 / 改参数）
                </label>
              </>
            ) : (
              <>
                <div style={{ fontSize: 10.5, color: 'var(--muted)', lineHeight: 1.6 }}>
                  {ownerOf.get(String(selectedWire.sourcePortId)) || '?'} → {ownerOf.get(String(selectedWire.targetPortId)) || '?'}
                  <br />折点 {selectedWire.waypoints?.length || 0} 个 · 双击连线加折点、双击折点删除、拖中段整段平移
                </div>
                <label style={{ display: 'flex', gap: 5, alignItems: 'center', fontSize: 11 }}>
                  <input type="checkbox" checked={Boolean(selectedWire.manual)}
                    onChange={(e) => dispatch({ type: 'setWireManual', wireId: selectedWire.id, manual: e.target.checked })} />
                  手动折点（移动元件时保留折点）
                </label>
                <label style={{ display: 'flex', gap: 5, alignItems: 'center', fontSize: 11 }}>
                  <input type="checkbox" checked={Boolean(selectedWire.locked)}
                    onChange={(e) => dispatch({ type: 'setLocked', kind: 'wire', ids: [selectedWire.id], locked: e.target.checked })} />
                  锁定连线
                </label>
                <button type="button" style={btn(!selectedWire.waypoints?.length)} onClick={() => dispatch({ type: 'setWireManual', wireId: selectedWire.id, manual: false })}>
                  恢复自动布线（清空折点）
                </button>
              </>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
