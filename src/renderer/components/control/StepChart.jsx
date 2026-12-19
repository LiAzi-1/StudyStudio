import React from 'react';
import { makeScale, ticksFor, padBounds } from '../../utils/controlGeometry.js';
import { formatValue } from '../../utils/controlFormat.js';
import ControlChartFrame from './ControlChartFrame.jsx';

function buildCurve(t, y, xScale, yScale) {
  let path = '';
  let drawing = false;
  for (let i = 0; i < t.length; i += 1) {
    const value = Number(y[i]);
    if (!Number.isFinite(value)) {
      drawing = false;
      continue;
    }
    path += `${drawing ? 'L' : 'M'}${xScale(t[i]).toFixed(2)},${yScale(value).toFixed(2)} `;
    drawing = true;
  }
  return path.trim();
}

export default function StepChart({ diagram, width = 760, height = 400 }) {
  const t = Array.isArray(diagram?.t) ? diagram.t : [];
  const y = Array.isArray(diagram?.y) ? diagram.y : [];
  const metrics = diagram?.metrics || {};
  const tMax = t.length ? Math.max(...t) : 1;
  const finiteY = y.filter((value) => Number.isFinite(Number(value))).map(Number);
  const yMax = finiteY.length ? Math.max(...finiteY) : 1;
  const yMin = finiteY.length ? Math.min(...finiteY) : 0;
  const xScale = makeScale({ domain: [0, tMax], range: [56, width - 24], type: 'linear' });
  const yBounds = padBounds({ min: Math.min(0, yMin), max: Math.max(1, yMax), padding: 0.12 });
  const yScale = makeScale({
    domain: [yBounds.min, yBounds.max],
    range: [height - 34, 24],
    type: 'linear',
  });
  const yss = Number(metrics.y_ss);
  const hasYss = Number.isFinite(yss);
  const summary = [
    hasYss ? `y(∞) ≈ ${formatValue(yss)}` : 'y(∞) 不存在',
    metrics.overshootPct === null || metrics.overshootPct === undefined ? 'σ% 不适用' : `σ% ≈ ${formatValue(metrics.overshootPct, { digits: 3 })}%`,
    metrics.ts2 === null || metrics.ts2 === undefined ? 'ts(2%) 仿真不足' : `ts(2%) ≈ ${formatValue(metrics.ts2, { digits: 3 })} s`,
  ].join('；');
  const legend = [
    { label: '阶跃响应', color: 'var(--ctrl-curve-a)' },
    { label: '稳态值', color: 'var(--ctrl-axis)', dash: true },
    { label: '±2% 带', color: 'var(--ctrl-curve-c)', dash: true },
  ];
  return (
    <ControlChartFrame
      title="阶跃响应"
      width={width}
      height={height}
      label={`阶跃响应，${summary}`}
      approx={diagram?.delayApprox === 'pade1'}
      approxText="延迟按一阶 Padé 近似，虚线为近似曲线"
      legend={legend}
      footer={<div className="ctrl-legend" style={{ borderTop: 'none', paddingBottom: 8 }}>{summary}</div>}
    >
      <rect x={0} y={0} width={width} height={height} fill="transparent" />
      {ticksFor({ domain: [0, tMax], count: 5 }).map((tick) => (
        <line key={`gx-${tick.value}`} x1={xScale(tick.value)} x2={xScale(tick.value)} y1={20} y2={height - 30} stroke="var(--ctrl-grid)" strokeWidth="0.7" />
      ))}
      <line x1={56} x2={width - 24} y1={yScale(0)} y2={yScale(0)} stroke="var(--ctrl-axis)" strokeWidth="1" />
      {hasYss ? (
        <>
          <line x1={56} x2={width - 24} y1={yScale(yss)} y2={yScale(yss)} stroke="var(--ctrl-axis)" strokeWidth="1" strokeDasharray="5 4" />
          {diagram?.bands ? diagram.bands.map((band) => (
            <React.Fragment key={band.label}>
              <line x1={56} x2={width - 24} y1={yScale(yss * (1 + band.band))} y2={yScale(yss * (1 + band.band))} stroke="var(--ctrl-curve-c)" strokeWidth="0.8" strokeDasharray="3 3" />
              <line x1={56} x2={width - 24} y1={yScale(yss * (1 - band.band))} y2={yScale(yss * (1 - band.band))} stroke="var(--ctrl-curve-c)" strokeWidth="0.8" strokeDasharray="3 3" />
            </React.Fragment>
          )) : null}
        </>
      ) : null}
      <path d={buildCurve(t, y, xScale, yScale)} fill="none" stroke="var(--ctrl-curve-a)" strokeWidth="1.8" strokeDasharray={diagram?.delayApprox === 'pade1' ? '6 4' : undefined} />
      {metrics.tp !== null && metrics.tp !== undefined && hasYss ? (
        <g>
          <line x1={xScale(metrics.tp)} x2={xScale(metrics.tp)} y1={24} y2={height - 30} stroke="var(--ctrl-curve-b)" strokeWidth="0.9" strokeDasharray="3 3" />
          <text x={xScale(metrics.tp) + 4} y={30} fontSize="9" fill="var(--ctrl-curve-b)">tp = {formatValue(metrics.tp, { digits: 3 })} s</text>
        </g>
      ) : null}
      {metrics.ts2 !== null && metrics.ts2 !== undefined ? (
        <g>
          <line x1={xScale(metrics.ts2)} x2={xScale(metrics.ts2)} y1={24} y2={height - 30} stroke="var(--ctrl-marker)" strokeWidth="0.9" strokeDasharray="3 3" />
          <text x={xScale(metrics.ts2) + 4} y={height - 34} fontSize="9" fill="var(--ctrl-marker)">ts = {formatValue(metrics.ts2, { digits: 3 })} s</text>
        </g>
      ) : null}
      <text x={56} y={16} fontSize="9.5" fill="var(--ctrl-axis)">y(t)</text>
      <text x={width - 24} y={height - 6} fontSize="9.5" textAnchor="end" fill="var(--ctrl-axis)">t / s</text>
    </ControlChartFrame>
  );
}