import React from 'react';
import { makeScale, ticksFor, padBounds } from '../../utils/controlGeometry.js';
import { formatValue, formatDeg } from '../../utils/controlFormat.js';
import ControlChartFrame from './ControlChartFrame.jsx';

function buildPath(points, xScale, yScale, key) {
  let path = '';
  let drawing = false;
  points.forEach((point) => {
    const value = point[key];
    if (value === null || value === undefined || !Number.isFinite(Number(value))) {
      drawing = false;
      return;
    }
    const command = drawing ? 'L' : 'M';
    path += `${command}${xScale(point.omega).toFixed(2)},${yScale(Number(value)).toFixed(2)} `;
    drawing = true;
  });
  return path.trim();
}

export default function BodeChart({ diagram, width = 760, height = 460 }) {
  const points = Array.isArray(diagram?.points) ? diagram.points : [];
  const range = diagram?.range || {};
  const omegaMin = Number(range.omegaMin) || (points[0] && points[0].omega) || 0.1;
  const omegaMax = Number(range.omegaMax) || (points[points.length - 1] && points[points.length - 1].omega) || 100;
  const dbValues = points.map((point) => point.magnitudeDb).filter((value) => Number.isFinite(Number(value))).map(Number);
  const maxAbs = Math.max(20, ...dbValues.map((value) => Math.abs(value)));
  const dbDomain = [-maxAbs * 1.1, maxAbs * 1.1];
  const phaseValues = points.map((point) => point.phaseDeg).filter((value) => Number.isFinite(Number(value))).map(Number);
  const phaseDomain = [
    Math.min(-270, ...phaseValues) - 10,
    Math.max(90, ...phaseValues) + 10,
  ];
  const xScale = makeScale({ domain: [omegaMin, omegaMax], range: [64, width - 24], type: 'log' });
  const yDb = makeScale({ domain: dbDomain, range: [height / 2 - 26, 24] });
  const yPhase = makeScale({ domain: phaseDomain, range: [height - 28, height / 2 + 22] });
  const dbTicks = ticksFor({ domain: dbDomain, count: 5 });
  const phaseTicks = ticksFor({ domain: phaseDomain, count: 5 });
  const omegaTicks = ticksFor({ domain: [omegaMin, omegaMax], type: 'log' });
  const margins = diagram?.margins || {};
  const omegaC = Array.isArray(diagram?.omegaC) ? diagram.omegaC : [];
  const omegaG = Array.isArray(diagram?.omegaG) ? diagram.omegaG : [];

  const legend = [
    { label: '幅频 / dB', color: 'var(--ctrl-curve-a)' },
    { label: '相频 / °', color: 'var(--ctrl-curve-b)' },
    { label: '0dB 参考', color: 'var(--ctrl-axis)', dash: true },
    { label: '−180° 参考', color: 'var(--ctrl-axis)', dash: true },
  ];

  const summary = [
    margins.PM === null || margins.PM === undefined ? 'PM 不存在' : `PM = ${formatDeg(margins.PM)}`,
    margins.GM === null || margins.GM === undefined ? 'GM 不存在' : `GM = ${formatValue(margins.GM, { unit: 'dB', digits: 3 })}`,
  ].join('；');

  return (
    <ControlChartFrame
      title="伯德图"
      width={width}
      height={height}
      label={`伯德图，${summary}`}
      approx={Boolean(diagram?.approx)}
      approxText="数值近似，仅供参考"
      legend={legend}
      footer={<div className="ctrl-legend" style={{ borderTop: 'none', paddingBottom: 8 }}>{summary}</div>}
    >
      <rect x={0} y={0} width={width} height={height} fill="transparent" />
      {omegaTicks.map((tick) => (
        <line key={`vg-${tick.value}`} x1={xScale(tick.value)} x2={xScale(tick.value)} y1={18} y2={height - 18} stroke="var(--ctrl-grid)" strokeWidth="0.7" />
      ))}
      <text x={64} y={16} fontSize="10" fill="var(--ctrl-axis)">幅值 / dB</text>
      <text x={64} y={height / 2 + 16} fontSize="10" fill="var(--ctrl-axis)">相位 / °</text>
      <text x={width - 24} y={height - 6} fontSize="10" textAnchor="end" fill="var(--ctrl-axis)">ω / rad·s⁻¹</text>
      {dbTicks.map((tick) => (
        <g key={`db-${tick.value}`}>
          <line x1={60} x2={width - 20} y1={yDb(tick.value)} y2={yDb(tick.value)} stroke="var(--ctrl-grid)" strokeWidth="0.7" />
          <text x={56} y={yDb(tick.value)} fontSize="9" textAnchor="end" dominantBaseline="middle" fill="var(--ctrl-axis)">{tick.label}</text>
        </g>
      ))}
      {phaseTicks.map((tick) => (
        <g key={`ph-${tick.value}`}>
          <line x1={60} x2={width - 20} y1={yPhase(tick.value)} y2={yPhase(tick.value)} stroke="var(--ctrl-grid)" strokeWidth="0.7" />
          <text x={56} y={yPhase(tick.value)} fontSize="9" textAnchor="end" dominantBaseline="middle" fill="var(--ctrl-axis)">{tick.label}</text>
        </g>
      ))}
      <line x1={60} x2={width - 20} y1={yDb(0)} y2={yDb(0)} stroke="var(--ctrl-axis)" strokeWidth="1" strokeDasharray="5 4" />
      <line x1={60} x2={width - 20} y1={yPhase(-180)} y2={yPhase(-180)} stroke="var(--ctrl-axis)" strokeWidth="1" strokeDasharray="5 4" />
      {omegaTicks.map((tick) => (
        <text key={`wt-${tick.value}`} x={xScale(tick.value)} y={height - 10} fontSize="9" textAnchor="middle" fill="var(--ctrl-axis)">{tick.label}</text>
      ))}
      <path d={buildPath(points, xScale, yDb, 'magnitudeDb')} fill="none" stroke="var(--ctrl-curve-a)" strokeWidth="1.8" />
      <path d={buildPath(points, xScale, yPhase, 'phaseDeg')} fill="none" stroke="var(--ctrl-curve-b)" strokeWidth="1.8" />
      {omegaC.map((crossing, index) => (
        <line key={`wc-${index}`} x1={xScale(crossing.omega)} x2={xScale(crossing.omega)} y1={20} y2={height - 24} stroke="var(--ctrl-curve-c)" strokeWidth="1" strokeDasharray="3 3" />
      ))}
      {omegaG.map((crossing, index) => (
        <line key={`wg-${index}`} x1={xScale(crossing.omega)} x2={xScale(crossing.omega)} y1={20} y2={height - 24} stroke="var(--ctrl-marker)" strokeWidth="1" strokeDasharray="3 3" />
      ))}
      {omegaC[0] ? (
        <g>
          <rect x={width - 168} y={26} width={158} height={34} rx={6} fill="var(--surface)" stroke="var(--line)" strokeWidth="0.8" />
          <text x={width - 158} y={40} fontSize="9.5" fill="var(--text)">ωc = {formatValue(omegaC[0].omega)} rad/s</text>
          <text x={width - 158} y={53} fontSize="9.5" fill="var(--text)">PM = {formatDeg(margins.PM)}</text>
        </g>
      ) : null}
      {omegaG[0] ? (
        <g>
          <rect x={width - 168} y={64} width={158} height={24} rx={6} fill="var(--surface)" stroke="var(--line)" strokeWidth="0.8" />
          <text x={width - 158} y={80} fontSize="9.5" fill="var(--text)">ωg = {formatValue(omegaG[0].omega)}，GM = {formatValue(margins.GM, { unit: 'dB', digits: 3 })}</text>
        </g>
      ) : null}
      {diagram?.delay ? (
        <text x={width - 24} y={height / 2 - 34} fontSize="9.5" textAnchor="end" fill="var(--ctrl-approx)">含延迟 τ = {formatValue(diagram.delay)} s</text>
      ) : null}
    </ControlChartFrame>
  );
}