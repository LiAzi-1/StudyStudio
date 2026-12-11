import React from 'react';
import { makeEqualScales, padBounds, extentOf } from '../../utils/controlGeometry.js';
import { formatValue } from '../../utils/controlFormat.js';
import ControlChartFrame from './ControlChartFrame.jsx';

function polyline(points, x, y) {
  let path = '';
  let drawing = false;
  points.forEach((point) => {
    if (!point || point.re === null || point.im === null) {
      drawing = false;
      return;
    }
    path += `${drawing ? 'L' : 'M'}${x(point.re).toFixed(2)},${y(point.im).toFixed(2)} `;
    drawing = true;
  });
  return path.trim();
}

export default function NyquistChart({ diagram, width = 500, height = 500 }) {
  const positive = Array.isArray(diagram?.positive) ? diagram.positive : [];
  const mirrored = Array.isArray(diagram?.mirrored) ? diagram.mirrored : [];
  const showMirror = diagram?.showMirror !== false;
  const ext = extentOf(positive.concat(showMirror ? mirrored : []), { x: 're', y: 'im' });
  const minX = Math.min(ext.minX, -1.2);
  const maxX = Math.max(ext.maxX, 0.2);
  const minY = Math.min(ext.minY, -1.2);
  const maxY = Math.max(ext.maxY, 1.2);
  const { x, y } = makeEqualScales({
    xDomain: padBounds({ min: minX, max: maxX, padding: 0.12 }),
    yDomain: padBounds({ min: minY, max: maxY, padding: 0.12 }),
    box: { left: 40, top: 24, width: width - 64, height: height - 52 },
  });
  const unit = Math.abs(x(1) - x(0));
  const winding = diagram?.winding || {};
  const stabilityText = diagram?.stability === 'stable' ? '闭环稳定' : diagram?.stability === 'unstable' ? '闭环不稳定' : '无法判定';
  const summary = `N = ${winding.N ?? '—'}；结论：${stabilityText}`;
  const legend = [
    { label: '正频率段', color: 'var(--ctrl-curve-a)' },
    { label: '镜像段', color: 'var(--ctrl-curve-b)', dash: true },
    { label: '临界点 (-1, j0)', color: 'var(--ctrl-marker)', symbol: true },
  ];
  const axisPoles = Array.isArray(diagram?.axisPoles) ? diagram.axisPoles : [];

  return (
    <ControlChartFrame
      title="奈奎斯特图"
      width={width}
      height={height}
      label={`奈奎斯特图，${summary}`}
      approx={Boolean(diagram?.approx)}
      approxText="数值近似，仅供参考"
      legend={legend}
      footer={<div className="ctrl-legend" style={{ borderTop: 'none', paddingBottom: 8 }}>{summary}</div>}
    >
      <rect x={0} y={0} width={width} height={height} fill="transparent" />
      <line x1={40} x2={width - 24} y1={y(0)} y2={y(0)} stroke="var(--ctrl-axis)" strokeWidth="1" />
      <line x1={x(0)} x2={x(0)} y1={24} y2={height - 28} stroke="var(--ctrl-axis)" strokeWidth="1" />
      <text x={width - 24} y={y(0) - 5} fontSize="9" textAnchor="end" fill="var(--ctrl-axis)">Re</text>
      <text x={x(0) + 6} y={32} fontSize="9" fill="var(--ctrl-axis)">Im</text>
      {diagram?.showUnitCircle !== false ? (
        <circle cx={x(0)} cy={y(0)} r={unit} fill="none" stroke="var(--ctrl-grid)" strokeWidth="0.8" strokeDasharray="3 3" />
      ) : null}
      <path d={polyline(positive, x, y)} fill="none" stroke="var(--ctrl-curve-a)" strokeWidth="1.8" />
      {showMirror ? (
        <path d={polyline(mirrored, x, y)} fill="none" stroke="var(--ctrl-curve-b)" strokeWidth="1.4" strokeDasharray="6 4" />
      ) : null}
      <rect x={x(-1) - 4} y={y(0) - 4} width={8} height={8} fill="var(--ctrl-marker)" />
      <text x={x(-1) + 8} y={y(0) - 8} fontSize="10" fill="var(--ctrl-marker)">(-1, j0)</text>
      {Array.isArray(diagram?.unitCircleCrossings) ? diagram.unitCircleCrossings.slice(0, 4).map((point, index) => (
        <circle key={`uc-${index}`} cx={x(point.re)} cy={y(point.im)} r={2.6} fill="var(--ctrl-curve-c)" />
      )) : null}
      {Array.isArray(diagram?.negativeAxisCrossings) ? diagram.negativeAxisCrossings.slice(0, 3).map((point, index) => (
        <text key={`na-${index}`} x={x(point.re)} y={y(0) + 14} fontSize="9" textAnchor="middle" fill="var(--ctrl-curve-c)">
          {formatValue(point.re, { digits: 3 })}
        </text>
      )) : null}
      {axisPoles.length ? (
        <text x={40} y={16} fontSize="9.5" fill="var(--ctrl-approx)">含虚轴极点：{axisPoles.map((pole) => (Math.abs(pole.omega) < 1e-9 ? 's=0（积分）' : `±j${formatValue(Math.abs(pole.omega), { digits: 3 })}`)).join('，')}</text>
      ) : null}
      {Array.isArray(diagram?.detours) ? diagram.detours.slice(0, 2).map((detour, index) => (
        <text key={`dt-${index}`} x={x(detour.re || 0)} y={y(detour.im || 0) - 6} fontSize="9" fill="var(--ctrl-axis)">绕行半径→0</text>
      )) : null}
      <text x={width - 24} y={height - 8} fontSize="9.5" textAnchor="end" fill="var(--text)">
        临界点 (-1, j0)
      </text>
    </ControlChartFrame>
  );
}