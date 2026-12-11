import React from 'react';
import './controlTheme.css';

const DIM = {
  input: { w: 88, h: 34 },
  output: { w: 88, h: 34 },
  block: { w: 104, h: 48 },
  sum: { w: 40, h: 40 },
  takeoff: { w: 14, h: 14 },
  node: { w: 46, h: 46 },
};

function dimOf(type) {
  return DIM[type] || DIM.block;
}

/**
 * 方框图 / 信号流图的静态 SVG 版本。
 *
 * BlockCanvas 用 ReactFlow 渲染，节点是 DOM div，直接把画布里的 SVG 序列化成图片
 * 只会拿到连线或背景点——「存进笔记的图是空的/缺框」就是这么来的。这里按同一份
 * graph 数据（节点坐标 + 连线关系）用纯 SVG 重绘一份，供展示与笔记导出使用。
 */
export default function ControlBlockSvg({ graph, exportMain = false }) {
  const nodes = graph && Array.isArray(graph.nodes) ? graph.nodes : [];
  const edges = graph && Array.isArray(graph.edges) ? graph.edges : [];

  const pos = new Map();
  nodes.forEach((node) => {
    const { w, h } = dimOf(node.type);
    pos.set(node.id, { x: Number(node.x) || 0, y: Number(node.y) || 0, w, h });
  });

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  pos.forEach((p) => {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + p.w);
    maxY = Math.max(maxY, p.y + p.h);
  });
  if (!nodes.length) {
    minX = 0; minY = 0; maxX = 420; maxY = 220;
  }
  const pad = 36;
  const vbX = minX - pad;
  const vbY = minY - pad;
  const vbW = Math.max(120, maxX - minX + pad * 2);
  const vbH = Math.max(90, maxY - minY + pad * 2);

  const renderEdge = (edge) => {
    const s = pos.get(edge.from);
    const t = pos.get(edge.to);
    if (!s || !t) return null;
    const x1 = s.x + s.w;
    const y1 = s.y + s.h / 2;
    const x2 = t.x;
    const y2 = t.y + t.h / 2;
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const size = 7;
    const a1 = `${x2 - size * Math.cos(angle - 0.4)},${y2 - size * Math.sin(angle - 0.4)}`;
    const a2 = `${x2 - size * Math.cos(angle + 0.4)},${y2 - size * Math.sin(angle + 0.4)}`;
    const label = edge.gain && edge.gain !== '1' ? edge.gain : '';
    return (
      <g key={edge.id || `${edge.from}-${edge.to}`}>
        <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="var(--ctrl-axis)" strokeWidth={1.4} />
        <polygon points={`${x2},${y2} ${a1} ${a2}`} fill="var(--ctrl-axis)" />
        {label ? (
          <text x={(x1 + x2) / 2} y={(y1 + y2) / 2 - 5} textAnchor="middle" fontSize={10} fill="var(--muted)">{label}</text>
        ) : null}
      </g>
    );
  };

  const renderNode = (node) => {
    const p = pos.get(node.id);
    if (!p) return null;
    const { x, y, w, h } = p;
    const cx = x + w / 2;
    const cy = y + h / 2;
    if (node.type === 'sum') {
      return (
        <g key={node.id}>
          <circle cx={cx} cy={cy} r={Math.min(w, h) / 2} fill="var(--surface)" stroke="var(--line)" strokeWidth={1.5} />
          <text x={cx} y={cy + 4} textAnchor="middle" fontSize={11} fill="var(--text)">{(node.signs || ['+', '+']).join('')}</text>
        </g>
      );
    }
    if (node.type === 'takeoff') {
      return <circle key={node.id} cx={cx} cy={cy} r={5} fill="var(--text)" />;
    }
    if (node.type === 'node') {
      return (
        <g key={node.id}>
          <circle cx={cx} cy={cy} r={Math.min(w, h) / 2} fill="var(--surface)" stroke="var(--line)" strokeWidth={1.5} />
          <text x={cx} y={cy + 4} textAnchor="middle" fontSize={11} fill="var(--text)">{node.label || node.id}</text>
        </g>
      );
    }
    const dashed = node.type === 'input' || node.type === 'output';
    const gainText = node.gain !== undefined && node.gain !== null && node.gain !== '' ? String(node.gain).slice(0, 16) : '';
    return (
      <g key={node.id}>
        <rect
          x={x} y={y} width={w} height={h} rx={dashed ? 6 : 4}
          fill="var(--surface)" stroke="var(--line)" strokeWidth={1.5}
          strokeDasharray={dashed ? '4 3' : undefined}
        />
        {node.type === 'block' ? (
          <>
            <text x={cx} y={y + h / 2 - 2} textAnchor="middle" fontSize={11.5} fontWeight={600} fill="var(--text)">{node.label || node.id}</text>
            {gainText ? (
              <text x={cx} y={y + h / 2 + 13} textAnchor="middle" fontSize={9.5} fill="var(--muted)">{gainText}</text>
            ) : null}
          </>
        ) : (
          <text x={cx} y={cy + 4} textAnchor="middle" fontSize={11.5} fontWeight={600} fill="var(--text)">{node.label || node.id}</text>
        )}
      </g>
    );
  };

  return (
    <svg
      {...(exportMain ? { 'data-export-main': '1' } : {})}
      width={Math.round(vbW)}
      height={Math.round(vbH)}
      viewBox={`${vbX} ${vbY} ${vbW} ${vbH}`}
      role="img"
      aria-label="方框图"
      style={{ display: 'block', fontFamily: 'inherit' }}
    >
      <rect x={vbX} y={vbY} width={vbW} height={vbH} fill="#ffffff" />
      {edges.map(renderEdge)}
      {nodes.map(renderNode)}
    </svg>
  );
}
