import React, { lazy, useMemo, Suspense } from 'react';
import CircuitEditor from './CircuitEditor.jsx';
import { PowerSystemMini } from './ElectricalSymbol.jsx';
import ControlDiagram from './control/ControlDiagram.jsx';

const MathDiagram = lazy(() => import('./math/MathDiagram.jsx'));

/**
 * 学科分析简图（纯 SVG，由 IR 直接绘制）。
 *
 * 这里只负责「把结构化中间结果画出来」，不参与任何计算：
 *   - 电路：节点 + 元件符号 + 端口；
 *   - 单线图：母线 + 线路 / 变压器 + 负荷。
 * 图上的数值来自求解结果，没有结果时只显示元件标称值。
 */

import { useCallback, useEffect, useRef, useState } from 'react';

const WIDTH = 520;
const HEIGHT = 340;

/**
 * 当全部节点都给了有限的 x/y 时，按给定坐标等比铺满画布——等效电路这类有明确结构
 * 的图（变压器 T 型、Π 型等）才能画成可读的原理图；环形自动排布会把串联/并联关系打乱。
 * 坐标单位任意，内部统一缩放到视口内并居中，保持长宽比例。
 * 任何一个节点缺坐标就返回 null，回退到原来的环形/网格排布。
 */
function explicitPositions(list) {
  if (!list.length) return null;
  const pts = list.map((node) => ({ x: Number(node.x), y: Number(node.y) }));
  if (pts.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return null;
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const pad = 56;
  const availW = WIDTH - pad * 2;
  const availH = HEIGHT - pad * 2;
  const dataW = maxX - minX;
  const dataH = maxY - minY;
  const scaleW = dataW > 0 ? availW / dataW : Infinity;
  const scaleH = dataH > 0 ? availH / dataH : Infinity;
  const s = Number.isFinite(Math.min(scaleW, scaleH)) ? Math.min(scaleW, scaleH) : 1;
  const offX = (WIDTH - dataW * s) / 2 - minX * s;
  const offY = (HEIGHT - dataH * s) / 2 - minY * s;
  const map = new Map();
  list.forEach((node, index) => {
    map.set(node.id, { x: Math.round(pts[index].x * s + offX), y: Math.round(pts[index].y * s + offY) });
  });
  return map;
}

function nodePositions(nodes) {
  const map = new Map();
  const list = nodes.filter((node, index) => nodes.findIndex((item) => item.id === node.id) === index);
  const explicit = explicitPositions(list);
  if (explicit) return explicit;
  if (list.length <= 8) {
    const radius = list.length <= 2 ? 0 : Math.min(140, 60 + list.length * 11);
    list.forEach((node, index) => {
      const angle = (Math.PI * 2 * index) / Math.max(1, list.length) - Math.PI / 2;
      map.set(node.id, {
        x: Math.round(WIDTH / 2 + radius * Math.cos(angle)),
        y: Math.round(HEIGHT / 2 + radius * Math.sin(angle)),
      });
    });
  } else {
    const columns = Math.ceil(Math.sqrt(list.length));
    list.forEach((node, index) => {
      const col = index % columns;
      const row = Math.floor(index / columns);
      map.set(node.id, {
        x: Math.round(60 + col * (400 / Math.max(1, columns - 1))),
        y: Math.round(55 + row * 66),
      });
    });
  }
  return map;
}

function buildPositions(nodes, syntheticNodes = []) {
  const map = nodePositions(nodes);
  (syntheticNodes || []).forEach((item) => {
    const anchors = (item.anchors || []).map((id) => map.get(id)).filter(Boolean);
    if (!anchors.length) return;
    map.set(item.id, {
      x: Math.round(anchors.reduce((sum, point) => sum + point.x, 0) / anchors.length),
      y: Math.round(anchors.reduce((sum, point) => sum + point.y, 0) / anchors.length),
    });
  });
  return map;
}

function edgeGeometry(from, to) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy) || 1;
  return {
    dx,
    dy,
    length,
    ux: dx / length,
    uy: dy / length,
    mid: { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 },
    angle: (Math.atan2(dy, dx) * 180) / Math.PI,
  };
}

function valueText(element) {
  if (element.value === undefined || element.value === null || element.value === '') return '';
  return `${element.value}${element.unit || ''}`;
}

function ElementSymbol({ element, from, to, highlighted }) {
  const geo = edgeGeometry(from, to);
  const { mid, angle } = geo;
  const label = element.label || element.id;
  const text = valueText(element);
  const stroke = highlighted ? 'var(--accent, #2563eb)' : 'var(--text, #0f172a)';

  return (
    <g>
      <line
        x1={from.x}
        y1={from.y}
        x2={to.x}
        y2={to.y}
        stroke={highlighted ? 'var(--accent, #2563eb)' : 'var(--line-strong, #94a3b8)'}
        strokeWidth={highlighted ? 2.6 : 1.6}
      />
      <g transform={`translate(${mid.x} ${mid.y}) rotate(${angle > 90 || angle < -90 ? angle + 180 : angle})`}>
        {element.type === 'resistor' && (
          <rect x="-16" y="-7" width="32" height="14" fill="var(--surface, #fff)" stroke={stroke} strokeWidth={highlighted ? 2.2 : 1.4} rx="2" />
        )}
        {(element.type === 'voltage_source' || element.type === 'current_source') && (
          <>
            <circle r="12" fill="var(--surface, #fff)" stroke={stroke} strokeWidth={highlighted ? 2.2 : 1.4} />
            {element.type === 'voltage_source' ? (
              <text x="0" y="4" textAnchor="middle" fontSize="12" fill={stroke}>±</text>
            ) : (
              <path d="M -5 0 L 5 0 M 2 -3 L 5 0 L 2 3" stroke={stroke} strokeWidth="1.2" fill="none" />
            )}
          </>
        )}
        {element.type === 'capacitor' && (
          <>
            <line x1="-4" y1="-9" x2="-4" y2="9" stroke={stroke} strokeWidth="2" />
            <line x1="4" y1="-9" x2="4" y2="9" stroke={stroke} strokeWidth="2" />
          </>
        )}
        {element.type === 'inductor' && (
          <path d="M -14 0 q 4 -8 8 0 q 4 -8 8 0 q 4 -8 8 0" fill="none" stroke={stroke} strokeWidth="1.4" />
        )}
        {element.type === 'switch' && (
          <>
            <circle cx="-10" cy="0" r="2.2" fill={stroke} />
            <circle cx="10" cy="0" r="2.2" fill={stroke} />
            <line x1="-10" y1="0" x2="8" y2={element.state === 'open' ? -10 : 0} stroke={stroke} strokeWidth="1.4" />
          </>
        )}
        {element.type === 'ammeter' && <text x="0" y="4" textAnchor="middle" fontSize="12" fill={stroke}>A</text>}
        <text x="0" y="-14" textAnchor="middle" fontSize="10.5" fill={highlighted ? 'var(--accent, #2563eb)' : 'var(--text, #334155)'}>{label}</text>
        {text ? <text x="0" y="24" textAnchor="middle" fontSize="10" fill="var(--muted, #64748b)">{text}</text> : null}
      </g>
    </g>
  );
}

function CircuitView({ ir, result }) {
  const nodes = Array.isArray(ir?.nodes) ? ir.nodes : [];
  const elements = Array.isArray(ir?.elements) ? ir.elements : [];
  const positions = useMemo(() => buildPositions(nodes, ir?.syntheticNodes), [nodes, ir?.syntheticNodes]);
  const highlight = useMemo(() => new Set(ir?.highlight || []), [ir?.highlight]);
  const usedNodes = useMemo(() => new Set(elements.flatMap((element) => [element?.from, element?.to])), [elements]);
  const voltageByNode = useMemo(() => {
    const map = new Map();
    (result?.nodeVoltages || []).forEach((item) => map.set(item.node, item.voltage));
    return map;
  }, [result]);
  const port = ir?.port || null;

  return (
    <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} style={{ width: '100%', height: 'auto', display: 'block' }} role="img" aria-label="电路简图">
      {elements.map((element, index) => {
        const from = positions.get(String(element?.from || ''));
        const to = positions.get(String(element?.to || ''));
        if (!from || !to) {
          return (
            <text key={`bad-${index}`} x={12} y={20 + index * 14} fontSize="10" fill="var(--danger, #dc2626)">
              元件 {element?.id || index + 1} 连接不完整，未画出
            </text>
          );
        }
        if (element.type === 'wire') {
          return (
            <line
              key={element.id || index}
              x1={from.x}
              y1={from.y}
              x2={to.x}
              y2={to.y}
              stroke={highlight.has(element.id) ? 'var(--accent, #2563eb)' : 'var(--line-strong, #94a3b8)'}
              strokeWidth={highlight.has(element.id) ? 2.4 : 1.6}
            />
          );
        }
        return <ElementSymbol key={element.id || index} element={element} from={from} to={to} highlighted={highlight.has(element.id)} />;
      })}
      {nodes.map((node) => {
        if (!usedNodes.has(node.id)) return null;
        const point = positions.get(node.id);
        if (!point) return null;
        const voltage = voltageByNode.get(node.id);
        const isPlus = port && port.plus === node.id;
        const isMinus = port && port.minus === node.id;
        return (
          <g key={node.id}>
            <circle cx={point.x} cy={point.y} r={4.5} fill={isPlus || isMinus ? 'var(--accent, #2563eb)' : 'var(--text, #0f172a)'} />
            <text x={point.x} y={point.y - 9} textAnchor="middle" fontSize="11" fontWeight={isPlus || isMinus ? 700 : 500} fill="var(--text, #0f172a)">
              {node.label || node.id}
              {isPlus ? ' +' : isMinus ? ' −' : ''}
            </text>
            {Number.isFinite(voltage) ? (
              <text x={point.x} y={point.y + 17} textAnchor="middle" fontSize="9.5" fill="var(--muted, #64748b)">
                {voltage} V
              </text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}

function OneLineView({ ir, result }) {
  const buses = Array.isArray(ir?.buses) ? ir.buses : [];
  const branches = Array.isArray(ir?.branches) ? ir.branches : [];
  const loads = Array.isArray(ir?.loads) ? ir.loads : [];

  const layout = useMemo(() => {
    const adjacency = new Map(buses.map((bus) => [bus.id, []]));
    branches.forEach((branch) => {
      if (adjacency.has(branch.from) && adjacency.has(branch.to)) {
        adjacency.get(branch.from).push(branch.to);
        adjacency.get(branch.to).push(branch.from);
      }
    });
    const root = buses.find((bus) => (ir?.sources || []).some((source) => String(source?.bus) === bus.id))?.id || buses[0]?.id;
    const depth = new Map();
    if (root) {
      depth.set(root, 0);
      const queue = [root];
      while (queue.length) {
        const node = queue.shift();
        (adjacency.get(node) || []).forEach((next) => {
          if (!depth.has(next)) {
            depth.set(next, (depth.get(node) || 0) + 1);
            queue.push(next);
          }
        });
      }
    }
    const byDepth = new Map();
    buses.forEach((bus) => {
      const level = depth.get(bus.id) ?? 0;
      if (!byDepth.has(level)) byDepth.set(level, []);
      byDepth.get(level).push(bus.id);
    });
    const tallest = Math.max(1, ...[...byDepth.values()].map((list) => list.length));
    const width = Math.max(WIDTH, 140 + Math.max(0, ...[...byDepth.keys()]) * 220);
    const height = Math.max(HEIGHT, 100 + tallest * 80);
    const positions = new Map();
    [...byDepth.entries()].forEach(([level, ids]) => {
      ids.forEach((id, index) => {
        positions.set(id, {
          x: 110 + level * 220,
          y: 80 + index * 80 + (tallest - ids.length) * 40,
        });
      });
    });
    return { width, height, positions };
  }, [buses, branches, ir]);

  const voltageByBus = useMemo(() => {
    const map = new Map();
    (result?.buses || []).forEach((item) => map.set(item.id, item.voltage));
    return map;
  }, [result]);
  const currentByBranch = useMemo(() => {
    const map = new Map();
    (result?.branches || []).forEach((item) => map.set(item.id, item.current));
    return map;
  }, [result]);

  return (
    <svg viewBox={`0 0 ${layout.width} ${layout.height}`} style={{ width: '100%', height: 'auto', display: 'block' }} role="img" aria-label="单线图">
      {branches.map((branch, index) => {
        const from = layout.positions.get(branch.from);
        const to = layout.positions.get(branch.to);
        if (!from || !to) return null;
        const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
        const current = currentByBranch.get(branch.id);
        return (
          <g key={branch.id || index}>
            <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} stroke="var(--line-strong, #94a3b8)" strokeWidth="2" />
            {branch.type === 'transformer' ? (
              <>
                <circle cx={mid.x - 7} cy={mid.y} r="7" fill="none" stroke="var(--text, #0f172a)" strokeWidth="1.6" />
                <circle cx={mid.x + 7} cy={mid.y} r="7" fill="none" stroke="var(--text, #0f172a)" strokeWidth="1.6" />
              </>
            ) : null}
            <text x={mid.x} y={mid.y - 10} textAnchor="middle" fontSize="10" fill="var(--muted, #64748b)">
              {branch.label || branch.id}
              {branch.type === 'transformer' && branch.ratio ? ` ${branch.ratio}` : ''}
              {Number.isFinite(current) ? ` · ${current}A` : ''}
            </text>
          </g>
        );
      })}
      {buses.map((bus) => {
        const point = layout.positions.get(bus.id);
        if (!point) return null;
        const voltage = voltageByBus.get(bus.id);
        return (
          <g key={bus.id}>
            <line x1={point.x - 46} y1={point.y} x2={point.x + 46} y2={point.y} stroke="var(--text, #0f172a)" strokeWidth="5" strokeLinecap="round" />
            <text x={point.x} y={point.y - 10} textAnchor="middle" fontSize="10.5" fontWeight={600} fill="var(--text, #0f172a)">{bus.label || bus.id}</text>
            <text x={point.x} y={point.y + 18} textAnchor="middle" fontSize="9.5" fill="var(--muted, #64748b)">
              {Number.isFinite(voltage) ? `${voltage} kV` : (bus.voltage ? `${bus.voltage}${bus.unit || 'kV'}` : '')}
            </text>
          </g>
        );
      })}
      {loads.map((load, index) => {
        const point = layout.positions.get(load.bus);
        if (!point) return null;
        return (
          <g key={load.id || index} transform={`translate(${point.x + 30} ${point.y + 30})`}>
            <line x1="0" y1="0" x2="0" y2="18" stroke="var(--text, #0f172a)" strokeWidth="1.4" />
            <path d="M -5 18 L 5 18 L 0 27 Z" fill="var(--text, #0f172a)" />
            <text x="8" y="24" fontSize="9.5" fill="var(--muted, #64748b)">
              {load.label || load.id} {load.p}{load.unit || 'kW'}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function PhasorView({ ir, result, compact = false }) {
  const width = 560;
  const height = 470;
  const origin = { x: 248, y: 188 };
  const radius = 148;
  const normalized = Boolean(result?.normalized || ir?.normalized);
  const plotTop = 24;
  const plotBottom = origin.y + radius + 16;
  const contentBottom = height - 106;
  const guides = Array.isArray(ir?.guides) && ir.guides.length
    ? ir.guides
    : (Array.isArray(result?.guides) ? result.guides : []);
  const phasors = (result?.phasors?.length ? result.phasors : (Array.isArray(ir?.phasors) ? ir.phasors : []))
    .map((item) => {
      const magnitude = Number(item.magnitude);
      const angle = Number(item.angle);
      return {
        ...item,
        magnitude: Number.isFinite(magnitude) ? magnitude : 0,
        angle: Number.isFinite(angle) ? angle : 0,
      };
    })
    .filter((item) => item.magnitude > 0);
  const reference = result?.reference || ir?.reference || { label: '参考相量', angle: 0 };
  // 教材风格可选能力（全部 opt-in，缺省保持原有带坐标轴/图注的样式，不影响定性图与同步机图）：
  //   showAxes=false   隐藏横纵坐标轴、箭头、0°/+90°/O 文字与虚线参考轴；
  //   fitContent=true  按实际绘制内容裁剪 viewBox，去掉大片留白、贴合竖长版面；
  //   showCaption=false 不把数值图注画进 SVG（改由图外「图示说明」承担）；
  //   points           构造点（A/B/C 等）字母标注；angleArcs 显式角度弧（φ₁/φ₂）。
  const showAxes = ir?.showAxes !== false;
  const fitContent = ir?.fitContent === true;
  const showCaption = ir?.showCaption !== false;
  const pointList = Array.isArray(ir?.points)
    ? ir.points.filter((p) => Number.isFinite(Number(p.real)) && Number.isFinite(Number(p.imag)))
    : [];
  const arcSpecs = Array.isArray(ir?.angleArcs) ? ir.angleArcs : null;

  const radiansOf = (angle) => (angle * Math.PI) / 180;
  // 每条相量都换算成「起点 + 向量终点」的直角坐标，jİX_s 这类首尾相接的相量才画得对
  let segments = phasors.map((item) => {
    const start = item.start && Number.isFinite(Number(item.start.real)) && Number.isFinite(Number(item.start.imag))
      ? { real: Number(item.start.real), imag: Number(item.start.imag) }
      : { real: 0, imag: 0 };
    const vector = { real: item.magnitude * Math.cos(radiansOf(item.angle)), imag: item.magnitude * Math.sin(radiansOf(item.angle)) };
    return {
      ...item,
      start,
      end: { real: start.real + vector.real, imag: start.imag + vector.imag },
      vector,
    };
  });

  // 给定数值模式：电压(如 220V)与电流(如 5A)量级可能相差几十倍，同一条坐标轴会把小的那条压成一个点，
  // 图里根本看不见。这里对「电压」「电流」分别按各自最大幅值缩放到同一显示长度——只改长度、不改角度，
  // 真实的幅值与相位在下方图注与图外说明里逐条标出，保证每条相量都看得见、读得出。
  const quantityMax = { voltage: 0, current: 0 };
  if (!normalized) {
    segments.forEach((item) => {
      quantityMax[item.quantity] = Math.max(quantityMax[item.quantity] || 0, Math.hypot(item.end.real, item.end.imag));
    });
    const globalMax = Math.max(1e-9, quantityMax.voltage || 0, quantityMax.current || 0);
    segments = segments.map((item) => {
      const own = quantityMax[item.quantity] || 0;
      const factor = own > 1e-9 ? globalMax / own : 1;
      if (factor === 1) return item;
      return {
        ...item,
        start: { real: item.start.real * factor, imag: item.start.imag * factor },
        end: { real: item.end.real * factor, imag: item.end.imag * factor },
        vector: { real: item.vector.real * factor, imag: item.vector.imag * factor },
      };
    });
  }

  const extents = [1];
  segments.forEach((item) => {
    extents.push(Math.hypot(item.start.real, item.start.imag), Math.hypot(item.end.real, item.end.imag));
  });
  guides.forEach((guide) => {
    if (guide.type === 'vline') extents.push(Math.abs(Number(guide.x) || 0));
    else if (guide.type === 'hline') extents.push(Math.abs(Number(guide.y) || 0));
    else if (guide.type === 'circle') {
      const cx = Number(guide.cx) || 0;
      const cy = Number(guide.cy) || 0;
      const r = Number(guide.r) || 0;
      extents.push(Math.hypot(cx, cy) + r);
    }
  });
  const maxExtent = Math.max(...extents.filter((value) => Number.isFinite(value)), 1);
  const scale = radius / maxExtent;

  const toPoint = (real, imag) => ({
    x: origin.x + real * scale,
    y: origin.y - imag * scale,
  });

  if (!segments.length) {
    return <div style={{ padding: 20, fontSize: 12, color: 'var(--muted)' }}>还没有相量数据：先识别题目或手动补一个相量。</div>;
  }

  const refPoint = toPoint(Math.cos(radiansOf(reference.angle || 0)) * maxExtent, Math.sin(radiansOf(reference.angle || 0)) * maxExtent);

  // AI 答疑补充的相量用紫色虚线单独区分；调节前的虚线相量仍不标名称
  const colorOf = (item) => {
    if (item.source === 'assistant') return '#7c3aed';
    return item.quantity === 'current' ? '#ea580c' : 'var(--accent, #2563eb)';
  };

  // 首尾相接的相量：头部与另一条的起点重合。这类位置要腾空，否则箭头 / 标签会压住直角顶点
  const pixelSegments = segments.map((item) => ({
    item,
    start: toPoint(item.start.real, item.start.imag),
    end: toPoint(item.end.real, item.end.imag),
  }));
  // 构造点（A/B/C…）的像素位置，供顶点字母标注与内容裁剪使用
  const pointPixels = pointList.map((p) => ({
    ...toPoint(Number(p.real), Number(p.imag)),
    label: p.label,
    dx: Number.isFinite(Number(p.dx)) ? Number(p.dx) : 7,
    dy: Number.isFinite(Number(p.dy)) ? Number(p.dy) : -6,
  }));
  const jointHeadIndexes = new Set();
  pixelSegments.forEach((a, indexA) => {
    pixelSegments.forEach((b, indexB) => {
      if (indexA === indexB) return;
      if (Math.hypot(a.end.x - b.start.x, a.end.y - b.start.y) <= 2.5) jointHeadIndexes.add(indexA);
    });
  });

  // 正交辅助：首尾相接的电压相量与某条电流相量方向成 90° 时，
  // 在共用顶点补一条平行于电流相量的短虚线和直角标记，让 90° 直接可见（不改线段几何）
  const rightAngleAids = [];
  pixelSegments.forEach((a, indexA) => {
    if (a.item.dashed) return;
    if (Math.hypot(a.item.start.real, a.item.start.imag) < 1e-6) return;
    const aLen = Math.hypot(a.end.x - a.start.x, a.end.y - a.start.y) || 1;
    const aUx = (a.end.x - a.start.x) / aLen;
    const aUy = (a.end.y - a.start.y) / aLen;
    pixelSegments.some((b, indexB) => {
      if (indexA === indexB || b.item.dashed) return false;
      const bLen = Math.hypot(b.end.x - b.start.x, b.end.y - b.start.y) || 1;
      const bUx = (b.end.x - b.start.x) / bLen;
      const bUy = (b.end.y - b.start.y) / bLen;
      const dot = aUx * bUx + aUy * bUy;
      if (Math.abs(dot) > 0.01) return false;
      if (rightAngleAids.some((aid) => Math.hypot(aid.x - a.start.x, aid.y - a.start.y) < 6)) return true;
      const rayLength = compact ? 15 : 24;
      const mark = compact ? 6 : 9;
      const p1 = { x: a.start.x + bUx * mark, y: a.start.y + bUy * mark };
      const p2 = { x: p1.x + aUx * mark, y: p1.y + aUy * mark };
      const p3 = { x: a.start.x + aUx * mark, y: a.start.y + aUy * mark };
      rightAngleAids.push({
        x: a.start.x,
        y: a.start.y,
        rayEnd: { x: a.start.x + bUx * rayLength, y: a.start.y + bUy * rayLength },
        color: colorOf(b.item),
        points: `${p1.x},${p1.y} ${p2.x},${p2.y} ${p3.x},${p3.y}`,
      });
      return true;
    });
  });

  // 角度标注：在「参考轴」与相量之间画圆弧，标出功率因数角 φ（U 与 I 的夹角）与功角 θ（U 与 Ė₀ 的夹角）。
  // 圆弧从 reference.angle 起算（而不是固定的 0°），这样即使像变压器相量图那样把 U̇₁ 竖直画、
  // Φm 水平画，φ 仍是「U 与 I 的夹角」，不会被错标成相对水平轴的角。
  const refAngleDeg = Number(reference.angle) || 0;
  const angleMarks = [];
  segments.forEach((item) => {
    if (item.dashed) return;
    if (Math.hypot(item.start.real, item.start.imag) > 1e-6) return; // 只标从原点出发的相量
    if (!(item.magnitude > 0) || !Number.isFinite(item.angle)) return;
    let delta = item.angle - refAngleDeg;
    while (delta > 180) delta -= 360;
    while (delta <= -180) delta += 360;
    const absRel = Math.abs(delta);
    if (absRel < 6 || absRel > 174) return;
    const isCurrent = item.quantity === 'current';
    const isE0 = /[EĖ]/.test(item.label || '');
    if (!isCurrent && !isE0) return;
    const head = toPoint(item.end.real, item.end.imag);
    const segLen = Math.hypot(head.x - origin.x, head.y - origin.y) || 1;
    const arcR = Math.max(28, Math.min(segLen * 0.46, radius * 0.5));
    const a0 = radiansOf(refAngleDeg);
    const a1 = radiansOf(item.angle);
    const p0 = { x: origin.x + arcR * Math.cos(a0), y: origin.y - arcR * Math.sin(a0) };
    const p1 = { x: origin.x + arcR * Math.cos(a1), y: origin.y - arcR * Math.sin(a1) };
    const sweep = delta > 0 ? 0 : 1;
    const midA = (a0 + a1) / 2;
    const labelR = arcR + 14;
    angleMarks.push({
      key: `${item.id || item.label}-${Math.round(item.angle)}`,
      d: `M ${p0.x} ${p0.y} A ${arcR} ${arcR} 0 0 ${sweep} ${p1.x} ${p1.y}`,
      color: colorOf(item),
      labelX: origin.x + labelR * Math.cos(midA),
      labelY: origin.y - labelR * Math.sin(midA),
      text: `${isCurrent ? 'φ' : 'θ'}=${Math.round(absRel)}°`,
    });
  });

  // 显式角度弧（教材式 φ₁/φ₂）：优先用数据里给的 angleArcs，此时跳过上面的自动 φ/θ 标注。
  // 每条弧可由 fromId/toId（引用相量 id）或 fromAngle/toAngle（直接给角度）确定两端方向。
  const explicitArcs = [];
  if (arcSpecs) {
    angleMarks.length = 0;
    const byId = new Map(segments.map((s) => [s.id, s]));
    arcSpecs.forEach((spec) => {
      const fromSeg = spec.fromId ? byId.get(spec.fromId) : null;
      const toSeg = spec.toId ? byId.get(spec.toId) : null;
      const fromAngle = fromSeg ? Number(fromSeg.angle) : Number(spec.fromAngle);
      const toAngle = toSeg ? Number(toSeg.angle) : Number(spec.toAngle);
      if (!Number.isFinite(fromAngle) || !Number.isFinite(toAngle)) return;
      let delta = toAngle - fromAngle;
      while (delta > 180) delta -= 360;
      while (delta <= -180) delta += 360;
      const arcR = Number(spec.radius) > 0 ? Number(spec.radius) : 42;
      const a0 = radiansOf(fromAngle);
      const a1 = radiansOf(toAngle);
      const p0 = { x: origin.x + arcR * Math.cos(a0), y: origin.y - arcR * Math.sin(a0) };
      const p1 = { x: origin.x + arcR * Math.cos(a1), y: origin.y - arcR * Math.sin(a1) };
      const sweep = delta > 0 ? 0 : 1;
      const midA = a0 + radiansOf(delta) / 2;
      const labelR = arcR + 13;
      const labelPt = { x: origin.x + labelR * Math.cos(midA), y: origin.y - labelR * Math.sin(midA) };
      explicitArcs.push({
        key: `${spec.fromId || spec.fromAngle}-${spec.toId || spec.toAngle}`,
        d: `M ${p0.x} ${p0.y} A ${arcR} ${arcR} 0 0 ${sweep} ${p1.x} ${p1.y}`,
        color: spec.color || 'var(--muted, #64748b)',
        labelX: labelPt.x,
        labelY: labelPt.y,
        text: spec.label || '',
        pts: [p0, p1, labelPt],
      });
    });
  }

  // 标签避让：先给每个箭头找候选位置，放不下就换位，并用引线指回箭头
  const labelFont = compact ? 8.4 : 9.6;
  const occupied = [];
  // 轨迹编号徽标参与避让，避免相量名称压到编号上
  const guideBadges = compact ? [] : guides.map((guide, index) => {
    if (guide.type === 'vline') return { index, x: toPoint(Number(guide.x) || 0, 0).x, y: 36 };
    if (guide.type === 'hline') return { index, x: width - 32, y: toPoint(0, Number(guide.y) || 0).y };
    if (guide.type === 'circle') {
      const cx = Number(guide.cx) || 0;
      const cy = Number(guide.cy) || 0;
      const r = (Number(guide.r) || 0) * scale;
      const center = toPoint(cx, cy);
      return { index, x: center.x + r * 0.72, y: center.y - r * 0.72 };
    }
    return null;
  }).filter(Boolean);
  guideBadges.forEach((badge) => {
    occupied.push({ left: badge.x - 9, top: badge.y - 9, right: badge.x + 9, bottom: badge.y + 9 });
  });
  // 坐标轴两端的短标记也纳入避让
  if (showAxes) {
    occupied.push({ left: width - 34, top: origin.y - 18, right: width - 4, bottom: origin.y - 2 });
    occupied.push({ left: origin.x + 2, top: 14, right: origin.x + 42, bottom: 30 });
    occupied.push({ left: origin.x - 16, top: origin.y + 4, right: origin.x - 2, bottom: origin.y + 17 });
  }
  // 箭杆本身也作为避让障碍：沿每条相量每隔约 12px 放一个小方块，
  // 避免相量名称压在箭头上（首尾相接处尤其明显，如 Ė₀ 与 jİX_s）。
  pixelSegments.forEach(({ start, end }) => {
    const len = Math.hypot(end.x - start.x, end.y - start.y) || 1;
    const steps = Math.max(1, Math.round(len / 12));
    for (let k = 0; k <= steps; k += 1) {
      const px = start.x + (end.x - start.x) * (k / steps);
      const py = start.y + (end.y - start.y) * (k / steps);
      occupied.push({ left: px - 4, top: py - 4, right: px + 4, bottom: py + 4 });
    }
  });
  // 构造点字母（A/B/C…）与显式角度弧标签也作为障碍，避免相量名称压到它们
  pointPixels.forEach((p) => {
    occupied.push({ left: p.x + p.dx - 2, top: p.y + p.dy - 10, right: p.x + p.dx + 12, bottom: p.y + p.dy + 5 });
  });
  explicitArcs.forEach((arc) => {
    if (arc.text) occupied.push({ left: arc.labelX - 12, top: arc.labelY - 10, right: arc.labelX + 12, bottom: arc.labelY + 6 });
  });
  const overlaps = (a, b) => !(a.right + 2 < b.left || a.left - 2 > b.right || a.bottom + 2 < b.top || a.top - 2 > b.bottom);
  const candidates = [
    { dx: 10, dy: -4, anchor: 'start' },
    { dx: 10, dy: 14, anchor: 'start' },
    { dx: -10, dy: -4, anchor: 'end' },
    { dx: -10, dy: 14, anchor: 'end' },
    { dx: 24, dy: -20, anchor: 'start' },
    { dx: -24, dy: 22, anchor: 'end' },
    { dx: 0, dy: -14, anchor: 'middle' },
    { dx: 0, dy: 20, anchor: 'middle' },
  ];
  // 首尾相接的相量标签优先放到杆身中点上方 / 下方，给直角顶点让位
  const jointCandidates = [
    { at: 'mid', dx: 0, dy: -9, anchor: 'middle' },
    { at: 'mid', dx: 0, dy: 16, anchor: 'middle' },
    { at: 'mid', dx: 0, dy: -20, anchor: 'middle' },
  ];
  const labelLayout = segments.map((item, index) => ({ item, index }))
    .filter(({ item }) => Boolean(item.label))
    .map(({ item, index }) => {
    const head = toPoint(item.end.real, item.end.imag);
    const tail = toPoint(item.start.real, item.start.imag);
    const middle = { x: (head.x + tail.x) / 2, y: (head.y + tail.y) / 2 };
    // 图内只放相量名称；幅值、角度与含义统一放到图外的「图示说明」
    const text = item.label;
    const boxWidth = Math.min(width - 44, Math.max(24, text.length * labelFont * 0.58 + 8));
    const boxHeight = labelFont + 4;
    let chosen = null;
    const itemCandidates = jointHeadIndexes.has(index) ? [...jointCandidates, ...candidates] : candidates;
    for (const candidate of itemCandidates) {
      const anchorAt = candidate.at === 'mid' ? middle : head;
      const boxLeft = candidate.anchor === 'start'
        ? anchorAt.x + candidate.dx
        : candidate.anchor === 'end'
          ? anchorAt.x + candidate.dx - boxWidth
          : anchorAt.x + candidate.dx - boxWidth / 2;
      const baseline = anchorAt.y + candidate.dy;
      if (boxLeft < 2 || boxLeft + boxWidth > width - 2 || baseline - boxHeight < 14 || baseline > contentBottom) continue;
      const box = { left: boxLeft, top: baseline - boxHeight + 3, right: boxLeft + boxWidth, bottom: baseline + 3 };
      if (occupied.some((used) => overlaps(box, used))) continue;
      const textX = candidate.anchor === 'start' ? boxLeft : candidate.anchor === 'end' ? boxLeft + boxWidth : boxLeft + boxWidth / 2;
      chosen = { ...candidate, boxLeft, textX, baseline, box };
      break;
    }
    if (!chosen) {
      const candidate = candidates[candidates.length - 1];
      let boxLeft = head.x + candidate.dx - boxWidth / 2;
      boxLeft = Math.max(2, Math.min(width - 2 - boxWidth, boxLeft));
      const baseline = Math.max(20, Math.min(contentBottom, head.y + candidate.dy));
      const box = { left: boxLeft, top: baseline - boxHeight + 3, right: boxLeft + boxWidth, bottom: baseline + 3 };
      chosen = { ...candidate, boxLeft, textX: boxLeft + boxWidth / 2, baseline, box };
    }
    occupied.push(chosen.box);
    const color = colorOf(item);
    const towardX = Math.max(chosen.box.left, Math.min(head.x, chosen.box.right));
    const towardY = Math.max(chosen.box.top, Math.min(head.y, chosen.box.bottom));
    // 只在标签确实远离箭头时才画引线；贴着标签的引线容易被看成相量的延续方向
    const leader = Math.hypot(towardX - head.x, towardY - head.y) > 18;
    return { item, head, text, color, chosen, leader, towardX, towardY };
  });
  // 图注：把关键数值与说明直接画进 SVG 内，保证「存为笔记图片」导出的 PNG 也带着信息，不再只有光秃秃的箭头。
  const rawCaption = [];
  if (normalized) {
    rawCaption.push({ kind: 'note', text: '归一化示意值：U 基准 = 1，只表达相对大小与相位，不代表题目数值。' });
  } else if (quantityMax.voltage > 0 && quantityMax.current > 0) {
    rawCaption.push({ kind: 'note', text: '电压、电流各自按最大幅值等比缩放显示（只改长度、不改角度），实际数值见下。' });
  }
  if (phasors.some((p) => p.dashed)) {
    rawCaption.push({ kind: 'note', text: '虚线为调节前（下标₁），实线为调节后（下标₂）；虚线直角标记表示电压相量与电流相量方向垂直。' });
  }
  const phasorText = phasors.map((p) => `${p.label}=${p.magnitude}${p.unit || ''}∠${p.angle}°`).join('  ');
  if (phasorText) rawCaption.push({ kind: 'value', text: `相量：${phasorText}` });
  guides.filter((g) => g?.label).forEach((g, i) => {
    rawCaption.push({ kind: 'guide', text: `${GUIDE_ORDINALS[i] || `${i + 1}.`} ${g.label}` });
  });
  // 按字符宽度粗略折行（中文按 1、西文按 0.55 计），避免图注整行溢出 SVG 宽度
  const wrapCaption = (text, maxUnits) => {
    const lines = [];
    let current = '';
    let units = 0;
    for (const ch of text) {
      const w = ch.charCodeAt(0) > 255 ? 1 : 0.55;
      if (units + w > maxUnits && current) { lines.push(current); current = ''; units = 0; }
      current += ch;
      units += w;
    }
    if (current) lines.push(current);
    return lines.length ? lines : [''];
  };
  const captionTop = height - 100;
  const captionLineH = compact ? 11 : 12.5;
  const captionFont = compact ? 8 : 9;
  const captionMaxRows = Math.max(1, Math.floor((height - 8 - captionTop) / captionLineH));
  const captionRows = [];
  rawCaption.forEach((row) => {
    wrapCaption(row.text, compact ? 48 : 62).forEach((line) => captionRows.push({ ...row, line }));
  });
  const captionShown = showCaption ? captionRows.slice(0, captionMaxRows) : [];

  // 内容外接框：showAxes=false 且 fitContent 时按实际绘制内容裁剪 viewBox，去掉大片留白，贴合教材的竖长版面。
  const boxPts = [];
  pixelSegments.forEach(({ start, end }) => { boxPts.push(start, end); });
  pointPixels.forEach((p) => boxPts.push({ x: p.x, y: p.y }));
  explicitArcs.forEach((arc) => arc.pts.forEach((p) => boxPts.push(p)));
  labelLayout.forEach(({ chosen }) => {
    boxPts.push({ x: chosen.box.left, y: chosen.box.top }, { x: chosen.box.right, y: chosen.box.bottom });
  });
  guides.forEach((guide) => {
    if (guide.type === 'vline') { const x = toPoint(Number(guide.x) || 0, 0).x; boxPts.push({ x, y: plotTop }, { x, y: plotBottom }); }
    else if (guide.type === 'hline') { const y = toPoint(0, Number(guide.y) || 0).y; boxPts.push({ x: 30, y }, { x: width - 20, y }); }
    else if (guide.type === 'circle') {
      const c = toPoint(Number(guide.cx) || 0, Number(guide.cy) || 0);
      const rr = (Number(guide.r) || 0) * scale;
      boxPts.push({ x: c.x - rr, y: c.y - rr }, { x: c.x + rr, y: c.y + rr });
    }
  });
  const finitePts = boxPts.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  let viewBoxStr = `0 0 ${width} ${height}`;
  if (fitContent && finitePts.length) {
    const pad = 16;
    let minX = Math.min(...finitePts.map((p) => p.x)) - pad;
    let maxX = Math.max(...finitePts.map((p) => p.x)) + pad;
    let minY = Math.min(...finitePts.map((p) => p.y)) - pad;
    let maxY = Math.max(...finitePts.map((p) => p.y)) + pad;
    const minAspect = 0.62; // 防止竖长图在窄容器里被拉得过高
    const bw = maxX - minX;
    const bh = maxY - minY;
    if (bh > 0 && bw / bh < minAspect) {
      const tw = bh * minAspect;
      const cx = (minX + maxX) / 2;
      minX = cx - tw / 2;
      maxX = cx + tw / 2;
    }
    viewBoxStr = `${minX.toFixed(1)} ${minY.toFixed(1)} ${(maxX - minX).toFixed(1)} ${(maxY - minY).toFixed(1)}`;
  }

  return (
    <svg viewBox={viewBoxStr} shapeRendering="geometricPrecision" style={{ width: '100%', height: 'auto', display: 'block' }} role="img" aria-label="相量图">
      {/* 坐标轴（教材干净矢量图模式 showAxes=false 时整块不画） */}
      {showAxes ? (
        <g>
          <line x1={30} y1={origin.y} x2={width - 20} y2={origin.y} stroke="var(--line-strong, #94a3b8)" strokeWidth="1.2" />
          <line x1={origin.x} y1={plotBottom} x2={origin.x} y2={plotTop} stroke="var(--line-strong, #94a3b8)" strokeWidth="1.2" />
          <polygon points={`${width - 20},${origin.y} ${width - 30},${origin.y - 4} ${width - 30},${origin.y + 4}`} fill="var(--line-strong, #94a3b8)" />
          <polygon points={`${origin.x},20 ${origin.x - 4},30 ${origin.x + 4},30`} fill="var(--line-strong, #94a3b8)" />
          <text x={width - 24} y={origin.y - 8} fontSize="8.5" textAnchor="end" fill="var(--muted, #64748b)">{compact ? '' : '0°'}</text>
          <text x={origin.x + 8} y={26} fontSize="8.5" fill="var(--muted, #64748b)">{compact ? '' : '+90°'}</text>
          <text x={origin.x - 8} y={origin.y + 14} fontSize="9" textAnchor="end" fill="var(--muted, #64748b)">O</text>
          {/* 参考轴（U̇ 方向），不再重复文字标签 */}
          <line x1={origin.x} y1={origin.y} x2={refPoint.x} y2={refPoint.y} stroke="var(--muted, #64748b)" strokeWidth="1" strokeDasharray="5 4" />
        </g>
      ) : null}

      {/* 端点轨迹：图内只画线 + 编号，文字说明移到图外 */}
      {guides.map((guide, index) => {
        const stroke = 'var(--accent, #2563eb)';
        if (guide.type === 'vline') {
          const x = toPoint(Number(guide.x) || 0, 0).x;
          return <line key={`guide-${index}`} x1={x} y1={plotTop} x2={x} y2={plotBottom} stroke={stroke} strokeWidth="1" strokeDasharray="6 4" opacity="0.55" />;
        }
        if (guide.type === 'hline') {
          const y = toPoint(0, Number(guide.y) || 0).y;
          return <line key={`guide-${index}`} x1={30} y1={y} x2={width - 20} y2={y} stroke={stroke} strokeWidth="1" strokeDasharray="6 4" opacity="0.55" />;
        }
        if (guide.type === 'circle') {
          const center = toPoint(Number(guide.cx) || 0, Number(guide.cy) || 0);
          const r = (Number(guide.r) || 0) * scale;
          return <circle key={`guide-${index}`} cx={center.x} cy={center.y} r={r} fill="none" stroke={stroke} strokeWidth="1" strokeDasharray="6 4" opacity="0.55" />;
        }
        return null;
      })}
      {guideBadges.map((badge) => (
        <g key={`badge-${badge.index}`}>
          <circle cx={badge.x} cy={badge.y} r="8" fill="var(--surface, #fff)" stroke="var(--accent, #2563eb)" strokeWidth="1" opacity="0.92" />
          <text x={badge.x} y={badge.y + 0.5} fontSize="9" fontWeight={700} textAnchor="middle" fill="var(--accent, #2563eb)">
            {String(badge.index + 1)}
          </text>
        </g>
      ))}

      {/* 正交辅助：共用顶点处补一条平行于对应电流相量的短虚线 + 直角标记 */}
      {rightAngleAids.map((aid, index) => (
        <g key={`right-angle-${index}`}>
          <line
            x1={aid.x}
            y1={aid.y}
            x2={aid.rayEnd.x}
            y2={aid.rayEnd.y}
            stroke={aid.color}
            strokeWidth="1"
            strokeDasharray="3 3"
            opacity="0.5"
          />
          <polyline
            points={aid.points}
            fill="none"
            stroke="var(--muted, #64748b)"
            strokeWidth="0.9"
            opacity="0.75"
          />
        </g>
      ))}

      {/* 角度圆弧：φ 为功率因数角、θ 为功角 */}
      {angleMarks.map((mark) => (
        <g key={`angle-${mark.key}`}>
          <path d={mark.d} fill="none" stroke={mark.color} strokeWidth="1" opacity="0.7" />
          <text x={mark.labelX} y={mark.labelY} fontSize={compact ? 8 : 9.5} fontWeight={700} textAnchor="middle" fill={mark.color} opacity="0.92">{mark.text}</text>
        </g>
      ))}

      {segments.map((item, index) => {
        const start = toPoint(item.start.real, item.start.imag);
        const head = toPoint(item.end.real, item.end.imag);
        const color = colorOf(item);
        const dx = head.x - start.x;
        const dy = head.y - start.y;
        const length = Math.hypot(dx, dy) || 1;
        const ux = dx / length;
        const uy = dy / length;
        const base = { x: head.x - ux * 8, y: head.y - uy * 8 };
        const normal = { x: -uy * 4, y: ux * 4 };
        const dashed = Boolean(item.dashed);
        return (
          <g key={item.id || index} opacity={dashed ? (item.source === 'assistant' ? 0.85 : 0.45) : 1}>
            <line
              x1={start.x}
              y1={start.y}
              x2={head.x}
              y2={head.y}
              stroke={color}
              strokeWidth={dashed ? 1.4 : 2}
              strokeDasharray={dashed ? '5 4' : undefined}
            />
            <polygon points={`${head.x},${head.y} ${base.x + normal.x},${base.y + normal.y} ${base.x - normal.x},${base.y - normal.y}`} fill={color} />
          </g>
        );
      })}

      {/* 显式角度弧（φ₁/φ₂） */}
      {explicitArcs.map((arc) => (
        <g key={`arc-${arc.key}`}>
          <path d={arc.d} fill="none" stroke={arc.color} strokeWidth="1" opacity="0.85" />
          <text x={arc.labelX} y={arc.labelY} fontSize={compact ? 9 : 10.5} fontWeight={700} textAnchor="middle" fill={arc.color}>{arc.text}</text>
        </g>
      ))}

      {/* 构造点字母标注（A/B/C…） */}
      {pointPixels.map((p, index) => (
        <g key={`point-${index}`}>
          <circle cx={p.x} cy={p.y} r="1.7" fill="var(--text, #0f172a)" />
          <text x={p.x + p.dx} y={p.y + p.dy} fontSize={compact ? 9 : 11} fontWeight={700} fill="var(--text, #0f172a)">{p.label}</text>
        </g>
      ))}

      {labelLayout.map(({ item, head, text, color, chosen, leader, towardX, towardY }, index) => (
        <g key={`label-${item.id || index}`} opacity={item.dashed ? (item.source === 'assistant' ? 0.9 : 0.6) : 1}>
          {leader ? (
            <line x1={head.x} y1={head.y} x2={towardX} y2={towardY} stroke={color} strokeWidth="0.8" opacity="0.45" />
          ) : null}
          <text
            x={chosen.textX}
            y={chosen.baseline}
            fontSize={labelFont}
            fontWeight={600}
            fill={color}
            textAnchor={chosen.anchor}
          >
            {text}
          </text>
        </g>
      ))}
      {/* 图注（画进 SVG 内，导出 PNG 也带数值与说明） */}
      {captionShown.map((row, index) => (
        <text
          key={`cap-${index}`}
          x={16}
          y={captionTop + index * captionLineH}
          fontSize={captionFont}
          fill={row.kind === 'value' ? 'var(--text, #334155)' : 'var(--muted, #64748b)'}
          fontWeight={row.kind === 'guide' ? 600 : 400}
        >{row.line}</text>
      ))}
    </svg>
  );
}

/* ------------------------------------------------ 相量图外的文字说明 */

const GUIDE_ORDINALS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩'];
const PHASOR_BASE_WIDTH = 640;
const PHASOR_BASE_HEIGHT = 537;

/** 图外说明：轨迹编号、相量幅值/角度、颜色与坐标轴含义 */
export function PhasorFigureLegend({ ir, result }) {
  const guides = (Array.isArray(ir?.guides) && ir.guides.length ? ir.guides : (result?.guides || []))
    .filter((guide) => guide?.label);
  const phasors = (result?.phasors?.length ? result.phasors : (ir?.phasors || []))
    .filter((item) => Number(item?.magnitude) > 0);
  if (!guides.length && !phasors.length) return null;
  const illustrative = Boolean(ir?.normalized || result?.normalized);
  const hasHeadToTail = phasors.some((item) => item?.start
    && (Math.abs(Number(item.start.real)) > 1e-9 || Math.abs(Number(item.start.imag)) > 1e-9));
  const muted = { fontSize: 10.5, color: 'var(--muted)', lineHeight: 1.7 };
  return (
    <div style={{ marginTop: 8, padding: '8px 10px', borderRadius: 8, border: '1px dashed var(--line)', background: 'var(--surface)', display: 'grid', gap: 6 }}>
      <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--muted)', letterSpacing: '0.04em' }}>图示说明</div>
      {guides.length ? (
        <div>
          <div style={{ fontSize: 10.5, fontWeight: 700, marginBottom: 2 }}>端点轨迹</div>
          {guides.map((guide, index) => (
            <div key={index} style={muted}>
              <span style={{ color: 'var(--accent)', fontWeight: 700 }}>{GUIDE_ORDINALS[index] || `${index + 1}.`}</span>
              {' '}
              {guide.label}{guide.source === 'assistant' ? '（AI 补充）' : ''}
            </div>
          ))}
        </div>
      ) : null}
      {phasors.length ? (
        <div>
          <div style={{ fontSize: 10.5, fontWeight: 700, marginBottom: 2 }}>
            相量{illustrative ? '（归一化示意值）' : ''}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 14px' }}>
            {phasors.map((item, index) => (
              <span key={item.id || index} style={{ fontSize: 10.5, color: item.source === 'assistant' ? '#7c3aed' : item.quantity === 'current' ? '#c2410c' : 'var(--accent)' }}>
                {item.label}
                {' = '}
                {item.magnitude}{item.unit || ''} ∠{item.angle}°
                {item.source === 'assistant' ? '（AI 补充，示意）' : ''}
              </span>
            ))}
          </div>
        </div>
      ) : null}
      <div style={muted}>
        横轴为实轴（0°），纵轴为虚轴（+90°）；虚线为参考轴、调节前相量或 AI 补充关系，紫色为 AI 答疑补充，蓝色为电压、橙色为电流。{hasHeadToTail ? '首尾相接处的直角标记表示该电压相量与对应电流相量方向垂直（示意）。' : ''}
      </div>
    </div>
  );
}

/* ------------------------------------------------------ 可缩放相量图查看器 */

function clampZoom(value) {
  return Math.max(0.45, Math.min(5, value));
}

function PhasorCanvas({ ir, result, height = 480, onExpand, onClose }) {
  const boxRef = useRef(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const zoomRef = useRef(1);
  const panRef = useRef({ x: 0, y: 0 });
  const dragRef = useRef(null);

  useEffect(() => { zoomRef.current = zoom; }, [zoom]);
  useEffect(() => { panRef.current = pan; }, [pan]);

  const fit = useCallback(() => {
    const el = boxRef.current;
    if (!el) return;
    const width = el.clientWidth;
    const heightPx = el.clientHeight;
    if (!width || !heightPx) return;
    const next = clampZoom(Math.min((width - 16) / PHASOR_BASE_WIDTH, (heightPx - 16) / PHASOR_BASE_HEIGHT));
    panRef.current = {
      x: (width - PHASOR_BASE_WIDTH * next) / 2,
      y: (heightPx - PHASOR_BASE_HEIGHT * next) / 2,
    };
    zoomRef.current = next;
    setZoom(next);
    setPan(panRef.current);
  }, []);

  // 只有图数据语义变化（新题 / 新步骤）才重置视图；父组件重渲染产生新对象时不打断用户缩放。
  const viewSignature = useMemo(() => {
    try {
      return `${JSON.stringify(ir || {})}|${JSON.stringify(result?.phasors || result?.guides || null)}`;
    } catch {
      return '';
    }
  }, [ir, result]);
  const viewSignatureRef = useRef('');
  useEffect(() => {
    if (viewSignatureRef.current === viewSignature) return;
    viewSignatureRef.current = viewSignature;
    fit();
  }, [fit, viewSignature]);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return undefined;
    const handleWheel = (event) => {
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      const cx = event.clientX - rect.left;
      const cy = event.clientY - rect.top;
      const prev = zoomRef.current;
      const next = clampZoom(prev * (event.deltaY < 0 ? 1.12 : 1 / 1.12));
      if (next === prev) return;
      zoomRef.current = next;
      const current = panRef.current;
      const nextPan = {
        x: cx - (cx - current.x) * (next / prev),
        y: cy - (cy - current.y) * (next / prev),
      };
      panRef.current = nextPan;
      setZoom(next);
      setPan(nextPan);
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, []);

  const actualSize = () => {
    const el = boxRef.current;
    if (!el) return;
    const width = el.clientWidth;
    const heightPx = el.clientHeight;
    zoomRef.current = 1;
    const nextPan = {
      x: (width - PHASOR_BASE_WIDTH) / 2,
      y: (heightPx - PHASOR_BASE_HEIGHT) / 2,
    };
    panRef.current = nextPan;
    setZoom(1);
    setPan(nextPan);
  };

  const startDrag = (event) => {
    if (event.button !== 0) return;
    if (event.target?.closest?.('button')) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragRef.current = { startX: event.clientX, startY: event.clientY, pan: panRef.current };
    event.currentTarget.style.cursor = 'grabbing';
  };
  const moveDrag = (event) => {
    if (!dragRef.current) return;
    const nextPan = {
      x: dragRef.current.pan.x + event.clientX - dragRef.current.startX,
      y: dragRef.current.pan.y + event.clientY - dragRef.current.startY,
    };
    panRef.current = nextPan;
    setPan(nextPan);
  };
  const endDrag = (event) => {
    dragRef.current = null;
    try { event.currentTarget.releasePointerCapture?.(event.pointerId); } catch { /* 已释放 */ }
    event.currentTarget.style.cursor = 'grab';
  };

  const toolStyle = {
    border: '1px solid var(--line)',
    background: 'var(--surface)',
    color: 'var(--text)',
    borderRadius: 7,
    padding: '3px 9px',
    fontSize: 10.5,
    cursor: 'pointer',
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: typeof height === 'number' ? height : height }}>      <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 8px', borderBottom: '1px solid var(--line)', flexWrap: 'wrap' }}>
        <button type="button" style={toolStyle} onClick={fit}>适应窗口</button>
        <button type="button" style={toolStyle} onClick={actualSize}>原始大小</button>
        <button type="button" style={toolStyle} onClick={fit}>复位</button>
        <span style={{ fontSize: 10.5, color: 'var(--muted)', minWidth: 38, textAlign: 'center' }}>{Math.round(zoom * 100)}%</span>
        <span style={{ fontSize: 10, color: 'var(--muted)' }}>滚轮缩放 · 拖动平移</span>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
          {onExpand ? <button type="button" style={toolStyle} onClick={onExpand}>放大查看</button> : null}
          {onClose ? <button type="button" style={toolStyle} onClick={onClose}>关闭</button> : null}
        </div>
      </div>
      <div
        ref={boxRef}
        style={{ position: 'relative', flex: 1, minHeight: 220, overflow: 'hidden', background: 'var(--surface-soft)', cursor: 'grab', touchAction: 'none' }}
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDoubleClick={fit}
      >
        <div style={{ position: 'absolute', left: 0, top: 0, width: PHASOR_BASE_WIDTH, height: PHASOR_BASE_HEIGHT, transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, transformOrigin: '0 0', willChange: 'transform' }}>
          <AnalysisDiagram ir={ir} result={result} />
        </div>
      </div>
    </div>
  );
}

/** 主图查看器：内嵌可缩放画布 + 放大浮层 */
export function PhasorDiagramViewer({ ir, result, height = 560 }) {
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (!expanded) return undefined;
    const handleKey = (event) => { if (event.key === 'Escape') setExpanded(false); };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [expanded]);
  return (
    <>
      <PhasorCanvas ir={ir} result={result} height={height} onExpand={() => setExpanded(true)} />
      {expanded ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="放大查看相量图"
          style={{ position: 'fixed', inset: 0, zIndex: 2000, background: 'rgba(15, 23, 42, 0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}
          onClick={() => setExpanded(false)}
        >
          <div
            style={{ width: '92vw', height: '88vh', background: 'var(--surface)', borderRadius: 14, boxShadow: '0 24px 70px rgba(0,0,0,0.35)', overflow: 'hidden' }}
            onClick={(event) => event.stopPropagation()}
          >
            <PhasorCanvas ir={ir} result={result} height="calc(88vh - 2px)" onClose={() => setExpanded(false)} />
          </div>
        </div>
      ) : null}
    </>
  );
}

export default function AnalysisDiagram({ ir, result, compact = false, onIrChange, editable = false, onSolve, onModeChange }) {
  if (!ir) {
    return <div style={{ padding: 20, fontSize: 12, color: 'var(--muted)' }}>还没有结构化结果：先识别题干或图片。</div>;
  }
  if (ir.kind === 'control') {
    return (
      <ControlDiagram
        ir={ir}
        result={result}
        compact={compact}
        editable={editable}
        onIrChange={onIrChange}
        onSolve={onSolve}
        onModeChange={onModeChange}
      />
    );
  }
  if (ir.kind === 'math') {
    return (
      <Suspense fallback={<div style={{ padding: 20, fontSize: 12, color: 'var(--muted)' }}>正在加载数学图示…</div>}>
        <MathDiagram
          ir={ir}
          result={result}
          compact={compact}
          editable={editable}
          onIrChange={onIrChange}
          onSolve={onSolve}
        />
      </Suspense>
    );
  }
  if (ir.kind === 'powerSystem') {
    if (compact) return <PowerSystemMini ir={ir} height={150} showLabels={false} />;
    // 两阶段都用同一个编辑器渲染：原题图可编辑，变换结果只读。
    // 变换结果走老画布会换一套排线，看起来像两张不同的图，用户会以为图变了。
    if (onIrChange) {
      return <CircuitEditor ir={ir} editable={Boolean(editable) && ir.phase !== 'transformed'} onChange={onIrChange} height={560} highlight={ir.highlight || []} />;
    }
    // 只读展示（讲义插图等）：也用纯 SVG 的电路编辑器渲染，而不是 ReactFlow 画布，
    // 否则「存为笔记图片」拿到的是 DOM 画布、导出的图会缺元件/连线。
    return <CircuitEditor ir={ir} editable={false} height={560} highlight={ir.highlight || []} />;
  }
  if (ir.kind === 'phasor') return <PhasorView ir={ir} result={result} compact={compact} />;
  if (ir.kind === 'one-line') return <OneLineView ir={ir} result={result} />;
  return <CircuitView ir={ir} result={result} />;
}
