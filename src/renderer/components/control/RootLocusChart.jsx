import React from 'react';
import { makeEqualScales, padBounds } from '../../utils/controlGeometry.js';
import { formatValue } from '../../utils/controlFormat.js';
import ControlChartFrame from './ControlChartFrame.jsx';

const BRANCH_COLORS = [
  'var(--ctrl-curve-a)',
  'var(--ctrl-curve-b)',
  'var(--ctrl-curve-c)',
  'var(--ctrl-marker)',
  '#7c3aed',
  '#0891b2',
];

function branchPath(points, x, y) {
  let path = '';
  let drawing = false;
  points.forEach((point) => {
    if (!point || point.re === null || point.im === null || point.failed) {
      drawing = false;
      return;
    }
    path += `${drawing ? 'L' : 'M'}${x(point.re).toFixed(2)},${y(point.im).toFixed(2)} `;
    drawing = true;
  });
  return path.trim();
}

export default function RootLocusChart({ diagram, width = 540, height = 460 }) {
  const branches = Array.isArray(diagram?.branches) ? diagram.branches : [];
  const poles = Array.isArray(diagram?.openLoopPoles) ? diagram.openLoopPoles : [];
  const zeros = Array.isArray(diagram?.openLoopZeros) ? diagram.openLoopZeros : [];
  const crossings = Array.isArray(diagram?.axisCrossings) ? diagram.axisCrossings : [];
  const allPoints = [];
  branches.forEach((branch) => {
    (branch.points || []).forEach((point) => {
      if (point && point.re !== null && point.im !== null) allPoints.push({ re: point.re, im: point.im });
    });
  });
  allPoints.push({ re: 0, im: 0 });
  poles.concat(zeros).forEach((root) => allPoints.push(root));
  let minX = 0;
  let maxX = 0;
  let minY = 0;
  let maxY = 0;
  allPoints.forEach((point) => {
    minX = Math.min(minX, point.re);
    maxX = Math.max(maxX, point.re);
    minY = Math.min(minY, point.im);
    maxY = Math.max(maxY, point.im);
  });
  const { x, y } = makeEqualScales({
    xDomain: padBounds({ min: minX, max: maxX, padding: 0.15 }),
    yDomain: padBounds({ min: minY, max: maxY, padding: 0.15 }),
    box: { left: 40, top: 24, width: width - 64, height: height - 52 },
  });
  const criticalGain = diagram?.criticalGain;
  const summary = criticalGain === null || criticalGain === undefined
    ? '当前 K 范围内未穿越虚轴'
    : `临界增益 Kc ≈ ${formatValue(criticalGain)}`;
  const legend = [
    { label: '根轨迹分支', color: 'var(--ctrl-curve-a)' },
    { label: '开环极点', color: 'var(--ctrl-curve-b)', symbol: true },
    { label: '开环零点', color: 'var(--ctrl-curve-c)', symbol: true },
    { label: '虚轴穿越', color: 'var(--ctrl-marker)', symbol: true },
  ];
  return (
    <ControlChartFrame
      title="根轨迹"
      width={width}
      height={height}
      label={`根轨迹，${summary}`}
      approx={diagram?.delayApprox === 'pade1'}
      approxText="延迟按一阶 Padé 近似，虚线为近似轨迹"
      legend={legend}
      footer={<div className="ctrl-legend" style={{ borderTop: 'none', paddingBottom: 8 }}>{summary}</div>}
    >
      <rect x={0} y={0} width={width} height={height} fill="transparent" />
      <line x1={40} x2={width - 24} y1={y(0)} y2={y(0)} stroke="var(--ctrl-axis)" strokeWidth="1" />
      <line x1={x(0)} x2={x(0)} y1={24} y2={height - 28} stroke="var(--ctrl-marker)" strokeWidth="1" strokeDasharray="4 3" />
      <text x={width - 24} y={y(0) - 5} fontSize="9" textAnchor="end" fill="var(--ctrl-axis)">Re</text>
      <text x={x(0) + 6} y={32} fontSize="9" fill="var(--ctrl-axis)">Im</text>
      {branches.map((branch, index) => (
        <path
          key={`branch-${branch.index ?? index}`}
          d={branchPath(branch.points || [], x, y)}
          fill="none"
          stroke={BRANCH_COLORS[index % BRANCH_COLORS.length]}
          strokeWidth="1.8"
          strokeDasharray={diagram?.delayApprox === 'pade1' ? '6 4' : undefined}
        />
      ))}
      {poles.map((pole, index) => (
        <circle key={`pole-${index}`} cx={x(pole.re)} cy={y(pole.im)} r={4.2} fill="none" stroke="var(--ctrl-curve-b)" strokeWidth="1.6" />
      ))}
      {zeros.map((zero, index) => (
        <g key={`zero-${index}`} stroke="var(--ctrl-curve-c)" strokeWidth="1.6">
          <line x1={x(zero.re) - 3.5} y1={y(zero.im) - 3.5} x2={x(zero.re) + 3.5} y2={y(zero.im) + 3.5} />
          <line x1={x(zero.re) - 3.5} y1={y(zero.im) + 3.5} x2={x(zero.re) + 3.5} y2={y(zero.im) - 3.5} />
        </g>
      ))}
      {crossings.slice(0, 4).map((crossing, index) => (
        <g key={`cross-${index}`}>
          <rect x={x(0) - 4} y={y(crossing.im) - 4} width={8} height={8} fill="var(--ctrl-marker)" transform={`rotate(45 ${x(0)} ${y(crossing.im)})`} />
          <text x={x(0) + 8} y={y(crossing.im) - 6} fontSize="9" fill="var(--ctrl-marker)">Kc≈{formatValue(crossing.K, { digits: 3 })}</text>
        </g>
      ))}
      <text x={40} y={16} fontSize="9.5" fill="var(--ctrl-axis)">
        K ∈ [{formatValue(diagram?.kMin ?? 0)} , {formatValue(diagram?.kMax ?? 0)}]
      </text>
    </ControlChartFrame>
  );
}