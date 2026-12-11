import React from 'react';
import { makeEqualScales, padBounds } from '../../utils/controlGeometry.js';
import { formatValue } from '../../utils/controlFormat.js';
import ControlChartFrame from './ControlChartFrame.jsx';

export default function PoleZeroChart({ diagram, width = 500, height = 500 }) {
  const poles = Array.isArray(diagram?.poles) ? diagram.poles : [];
  const zeros = Array.isArray(diagram?.zeros) ? diagram.zeros : [];
  const cancellations = Array.isArray(diagram?.cancellations) ? diagram.cancellations : [];
  let minX = 0;
  let maxX = 0;
  let minY = 0;
  let maxY = 0;
  poles.concat(zeros).forEach((root) => {
    minX = Math.min(minX, root.re);
    maxX = Math.max(maxX, root.re);
    minY = Math.min(minY, root.im);
    maxY = Math.max(maxY, root.im);
  });
  const { x, y } = makeEqualScales({
    xDomain: padBounds({ min: minX, max: maxX, padding: 0.18 }),
    yDomain: padBounds({ min: minY, max: maxY, padding: 0.18 }),
    box: { left: 40, top: 24, width: width - 64, height: height - 52 },
  });
  const stable = poles.every((pole) => pole.re < 0);
  const summary = `${poles.length} 个极点 / ${zeros.length} 个零点；${stable ? '左半平面，系统稳定' : '存在右半平面极点'}`;
  const legend = [
    { label: '极点 ○', color: 'var(--ctrl-curve-b)', symbol: true },
    { label: '零点 ×', color: 'var(--ctrl-curve-c)', symbol: true },
    { label: '零极点对消', color: 'var(--ctrl-approx)', symbol: true },
  ];
  return (
    <ControlChartFrame
      title="零极点图"
      width={width}
      height={height}
      label={`零极点图，${summary}`}
      approx={Boolean(diagram?.approx)}
      approxText="部分根残差超限，数值近似"
      legend={legend}
      footer={<div className="ctrl-legend" style={{ borderTop: 'none', paddingBottom: 8 }}>{summary}</div>}
    >
      <rect x={0} y={0} width={width} height={height} fill="transparent" />
      <line x1={40} x2={width - 24} y1={y(0)} y2={y(0)} stroke="var(--ctrl-axis)" strokeWidth="1" />
      <line x1={x(0)} x2={x(0)} y1={24} y2={height - 28} stroke="var(--ctrl-axis)" strokeWidth="1" />
      <text x={width - 24} y={y(0) - 5} fontSize="9" textAnchor="end" fill="var(--ctrl-axis)">Re</text>
      <text x={x(0) + 6} y={32} fontSize="9" fill="var(--ctrl-axis)">Im</text>
      {poles.map((pole, index) => (
        <g key={`p-${index}`}>
          <circle cx={x(pole.re)} cy={y(pole.im)} r={4.6} fill="none" stroke="var(--ctrl-curve-b)" strokeWidth="1.7" />
          {pole.mult > 1 ? <text x={x(pole.re) + 6} y={y(pole.im) - 4} fontSize="8.5" fill="var(--ctrl-curve-b)">×{pole.mult}</text> : null}
        </g>
      ))}
      {zeros.map((zero, index) => (
        <g key={`z-${index}`} stroke="var(--ctrl-curve-c)" strokeWidth="1.7">
          <line x1={x(zero.re) - 4} y1={y(zero.im) - 4} x2={x(zero.re) + 4} y2={y(zero.im) + 4} />
          <line x1={x(zero.re) - 4} y1={y(zero.im) + 4} x2={x(zero.re) + 4} y2={y(zero.im) - 4} />
        </g>
      ))}
      {cancellations.slice(0, 6).map((pair, index) => (
        <text key={`c-${index}`} x={x(pair.zero.re) + 7} y={y(pair.zero.im) - 7} fontSize="8.5" fill="var(--ctrl-approx)">对消</text>
      ))}
      <text x={40} y={16} fontSize="9.5" fill="var(--ctrl-axis)">
        {stable ? '全部极点 Re < 0' : `右半平面极点 ${poles.filter((pole) => pole.re > 0).length} 个`}
      </text>
      <text x={width - 24} y={height - 8} fontSize="9.5" textAnchor="end" fill="var(--text)">
        {cancellations.length ? `零极点对消 ${cancellations.length} 处，默认不约分` : `最大极点实部 ${formatValue(Math.max(...poles.map((pole) => pole.re), 0), { digits: 3 })}`}
      </text>
    </ControlChartFrame>
  );
}