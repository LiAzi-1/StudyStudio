import React from 'react';
import { makeEqualScales, ticksFor } from '../../utils/controlGeometry.js';
import { formatValue } from '../../utils/controlFormat.js';
import ControlChartFrame from './ControlChartFrame.jsx';

function isFinitePoint(point) {
  return Boolean(point)
    && point.re !== null && point.im !== null
    && Number.isFinite(Number(point.re)) && Number.isFinite(Number(point.im));
}

function polyline(points, x, y) {
  let path = '';
  let drawing = false;
  points.forEach((point) => {
    if (!isFinitePoint(point)) {
      drawing = false;
      return;
    }
    path += `${drawing ? 'L' : 'M'}${x(Number(point.re)).toFixed(2)},${y(Number(point.im)).toFixed(2)} `;
    drawing = true;
  });
  return path.trim();
}

/**
 * 求一个「刚好框住整条曲线」的等比例坐标窗：
 * - 只有含积分环节(s=0 极点)的系统，ω→0 处幅值才发散，需要剔除这段低频尾巴，否则曲线会被压成一条线；
 * - 无积分环节的系统(如 I 型以下/0 型)整条曲线幅值有限，全部保留，保证默认视图就能完整显示、不用手动缩小；
 * - 始终保留临界点 (-1,j0)、原点，以及实轴/虚轴交点，保证交点可见。
 */
function robustDomain(positive, crossings, axisPoles, showMirror) {
  const list = (positive || []).filter(isFinitePoint).map((point) => ({ re: Number(point.re), im: Number(point.im) }));
  const cross = (crossings || []).filter(isFinitePoint).map((point) => ({ re: Number(point.re), im: Number(point.im) }));
  if (!list.length) return { xDomain: { min: -1.2, max: 0.2 }, yDomain: { min: -1.2, max: 1.2 } };

  const hasIntegrator = (axisPoles || []).some((pole) => Math.abs(Number(pole.omega)) < 1e-9);
  let ref = list;
  if (hasIntegrator) {
    const mags = list.map((point) => Math.hypot(point.re, point.im)).sort((a, b) => a - b);
    const median = mags[Math.floor(mags.length / 2)] || 1;
    const cap = median * 8;
    let start = 0;
    while (start < list.length - 1 && Math.hypot(list[start].re, list[start].im) > cap) start += 1;
    if (start < list.length) ref = list.slice(start);
  }

  const xs = ref.map((point) => point.re).concat([-1, 0]).concat(cross.map((point) => point.re));
  let yVals = ref.map((point) => point.im).concat([0]).concat(cross.map((point) => point.im));
  if (showMirror) {
    // 镜像段 Im 取负，对称包络一并纳入，保证半屏不空、曲线完整可见
    yVals = yVals.concat(ref.map((point) => -point.im)).concat(cross.map((point) => -point.im));
  }
  let minX = Math.min(...xs);
  let maxX = Math.max(...xs);
  let minY = Math.min(...yVals);
  let maxY = Math.max(...yVals);

  const ensureSpan = (lo, hi, minSpan) => {
    if (hi - lo >= minSpan) return [lo, hi];
    const center = (lo + hi) / 2;
    return [center - minSpan / 2, center + minSpan / 2];
  };
  [minX, maxX] = ensureSpan(minX, maxX, 0.6);
  [minY, maxY] = ensureSpan(minY, maxY, 0.6);
  const pad = (lo, hi) => {
    const span = hi - lo;
    return [lo - span * 0.08, hi + span * 0.08];
  };
  [minX, maxX] = pad(minX, maxX);
  [minY, maxY] = pad(minY, maxY);
  return { xDomain: { min: minX, max: maxX }, yDomain: { min: minY, max: maxY } };
}

export default function NyquistChart({ diagram, width = 500, height = 500 }) {
  const positive = Array.isArray(diagram?.positive) ? diagram.positive : [];
  const mirrored = Array.isArray(diagram?.mirrored) ? diagram.mirrored : [];
  const showMirror = diagram?.showMirror !== false;
  const realAxisCrossings = Array.isArray(diagram?.realAxisCrossings) ? diagram.realAxisCrossings : [];
  const imagAxisCrossings = Array.isArray(diagram?.imagAxisCrossings) ? diagram.imagAxisCrossings : [];
  const axisPoles = Array.isArray(diagram?.axisPoles) ? diagram.axisPoles : [];
  const combined = positive.concat(showMirror ? mirrored : []);
  const domain = robustDomain(positive, realAxisCrossings.concat(imagAxisCrossings), axisPoles, showMirror);
  const { x, y } = makeEqualScales({
    xDomain: domain.xDomain,
    yDomain: domain.yDomain,
    box: { left: 40, top: 24, width: width - 64, height: height - 52 },
  });
  const unit = Math.abs(x(1) - x(0));
  const xTicks = ticksFor({ domain: [domain.xDomain.min, domain.xDomain.max], count: 5 });
  const yTicks = ticksFor({ domain: [domain.yDomain.min, domain.yDomain.max], count: 5 });
  const winding = diagram?.winding || {};
  const stabilityText = diagram?.stability === 'stable' ? '闭环稳定' : diagram?.stability === 'unstable' ? '闭环不稳定' : '无法判定';
  const summary = `N = ${winding.N ?? '—'}；结论：${stabilityText}`;
  const legend = [
    { label: '正频率段', color: 'var(--ctrl-curve-a)' },
    { label: '镜像段', color: 'var(--ctrl-curve-b)', dash: true },
    { label: '临界点 (-1, j0)', color: 'var(--ctrl-marker)', symbol: true },
    { label: '轴交点', color: 'var(--ctrl-curve-c)', symbol: true },
  ];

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
      {xTicks.map((tick) => (
        <line key={`vg-${tick.value}`} x1={x(tick.value)} x2={x(tick.value)} y1={24} y2={height - 28} stroke="var(--ctrl-grid)" strokeWidth="0.7" />
      ))}
      {yTicks.map((tick) => (
        <line key={`hg-${tick.value}`} x1={40} x2={width - 24} y1={y(tick.value)} y2={y(tick.value)} stroke="var(--ctrl-grid)" strokeWidth="0.7" />
      ))}
      <line x1={40} x2={width - 24} y1={y(0)} y2={y(0)} stroke="var(--ctrl-axis)" strokeWidth="1" />
      <line x1={x(0)} x2={x(0)} y1={24} y2={height - 28} stroke="var(--ctrl-axis)" strokeWidth="1" />
      {xTicks.map((tick) => (
        <text key={`xt-${tick.value}`} x={x(tick.value)} y={height - 12} fontSize="9" textAnchor="middle" fill="var(--ctrl-axis)">{tick.label}</text>
      ))}
      {yTicks.map((tick) => (
        <text key={`yt-${tick.value}`} x={36} y={y(tick.value)} fontSize="9" textAnchor="end" dominantBaseline="middle" fill="var(--ctrl-axis)">{tick.label}</text>
      ))}
      <text x={width - 24} y={y(0) - 5} fontSize="9" textAnchor="end" fill="var(--ctrl-axis)">Re</text>
      <text x={x(0) + 6} y={32} fontSize="9" fill="var(--ctrl-axis)">Im</text>
      {diagram?.showUnitCircle !== false ? (
        <circle cx={x(0)} cy={y(0)} r={unit} fill="none" stroke="var(--ctrl-grid)" strokeWidth="0.8" strokeDasharray="3 3" />
      ) : null}
      <path d={polyline(positive, x, y)} fill="none" stroke="var(--ctrl-curve-a)" strokeWidth="1.8" />
      {showMirror ? (
        <path d={polyline(mirrored, x, y)} fill="none" stroke="var(--ctrl-curve-b)" strokeWidth="1.4" strokeDasharray="6 4" />
      ) : null}
      {/* 实轴交点（Im=0，曲线穿过实轴处） */}
      {realAxisCrossings.slice(0, 4).map((point, index) => (
        <g key={`ra-${index}`}>
          <circle cx={x(point.re)} cy={y(0)} r={3} fill="var(--ctrl-curve-c)" stroke="var(--surface)" strokeWidth="1" />
          <text x={x(point.re)} y={y(0) + 16} fontSize="9" textAnchor="middle" fill="var(--ctrl-curve-c)">
            实轴 {formatValue(point.re, { digits: 3 })}
          </text>
        </g>
      ))}
      {/* 虚轴交点（Re=0，曲线穿过虚轴处） */}
      {imagAxisCrossings.slice(0, 4).map((point, index) => (
        <g key={`ia-${index}`}>
          <circle cx={x(0)} cy={y(point.im)} r={3} fill="var(--ctrl-curve-c)" stroke="var(--surface)" strokeWidth="1" />
          <text x={x(0) + 7} y={y(point.im) + 3} fontSize="9" textAnchor="start" fill="var(--ctrl-curve-c)">
            虚轴 j{formatValue(point.im, { digits: 3 })}
          </text>
        </g>
      ))}
      <rect x={x(-1) - 4} y={y(0) - 4} width={8} height={8} fill="var(--ctrl-marker)" />
      <text x={x(-1) + 8} y={y(0) - 8} fontSize="10" fill="var(--ctrl-marker)">(-1, j0)</text>
      {Array.isArray(diagram?.unitCircleCrossings) ? diagram.unitCircleCrossings.slice(0, 4).map((point, index) => (
        <circle key={`uc-${index}`} cx={x(point.re)} cy={y(point.im)} r={2.4} fill="none" stroke="var(--ctrl-curve-c)" strokeWidth="1" />
      )) : null}
      {axisPoles.length ? (
        <text x={40} y={16} fontSize="9.5" fill="var(--ctrl-approx)">含虚轴极点：{axisPoles.map((pole) => (Math.abs(pole.omega) < 1e-9 ? 's=0（积分）' : `±j${formatValue(Math.abs(pole.omega), { digits: 3 })}`)).join('，')}</text>
      ) : null}
      <text x={width - 24} y={height - 8} fontSize="9.5" textAnchor="end" fill="var(--text)">
        临界点 (-1, j0)
      </text>
    </ControlChartFrame>
  );
}
