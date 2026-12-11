import React, { useMemo, useRef, useState } from 'react';
import { MathFormula } from '../MathText.jsx';
import { makeScale, ticksFor } from '../../utils/controlGeometry.js';
import './mathTheme.css';

/**
 * 数学图示画布（纯 SVG）。
 *
 * 只消费 diagram 协议：viewport / axes / layers / objects，不做任何数值计算。
 * 曲线遇到 null 断线；标签走 KaTeX，失败由 MathFormula 回退纯文本。
 */

const WIDTH = 720;
const HEIGHT = 420;
const PAD = { left: 52, right: 20, top: 18, bottom: 38 };

const STROKE_TOKENS = {
  'curve-a': 'var(--math-curve-a, #2563eb)',
  'curve-b': 'var(--math-curve-b, #d97706)',
  'point-max': 'var(--math-point-max, #dc2626)',
  'point-min': 'var(--math-point-min, #059669)',
  'point-inflection': 'var(--math-point-inflection, #7c3aed)',
  asymptote: 'var(--math-asymptote, #94a3b8)',
  axis: 'var(--math-axis, #64748b)',
  grid: 'var(--math-grid, #e2e8f0)',
};

function strokeOf(style, fallback) {
  const token = style && style.stroke;
  return STROKE_TOKENS[token] || token || fallback;
}

function clampViewport(viewport) {
  const xSpan = viewport.xMax - viewport.xMin;
  const ySpan = viewport.yMax - viewport.yMin;
  const xMin = Number.isFinite(viewport.xMin) ? viewport.xMin : -10;
  const xMax = Number.isFinite(viewport.xMax) ? viewport.xMax : 10;
  const yMin = Number.isFinite(viewport.yMin) ? viewport.yMin : -10;
  const yMax = Number.isFinite(viewport.yMax) ? viewport.yMax : 10;
  if (xMin >= xMax || yMin >= yMax) return { xMin: -10, xMax: 10, yMin: -10, yMax: 10 };
  if (!Number.isFinite(xSpan) || !Number.isFinite(ySpan)) return { xMin, xMax, yMin, yMax };
  return { xMin, xMax, yMin, yMax };
}

function curvePaths(points, toX, toY) {
  const paths = [];
  let current = [];
  for (const point of points) {
    if (point === null) {
      if (current.length > 1) paths.push(current.join(' '));
      current = [];
      continue;
    }
    current.push(`${current.length ? 'L' : 'M'}${toX(point.x).toFixed(2)},${toY(point.y).toFixed(2)}`);
  }
  if (current.length > 1) paths.push(current.join(' '));
  return paths;
}

function pointShape(layer, px, py, color) {
  const shape = layer.shape || 'circle';
  if (shape === 'square') {
    return <rect x={px - 5} y={py - 5} width={10} height={10} fill="var(--math-bg, #fff)" stroke={color} strokeWidth={2} />;
  }
  if (shape === 'triangle') {
    return <polygon points={`${px},${py - 6} ${px + 6},${py + 5} ${px - 6},${py + 5}`} fill="var(--math-bg, #fff)" stroke={color} strokeWidth={2} />;
  }
  return <circle cx={px} cy={py} r={5} fill="var(--math-bg, #fff)" stroke={color} strokeWidth={2} />;
}

function LabelBox({ x, y, text, anchor = 'start', color }) {
  if (!text) return null;
  return (
    <foreignObject x={x} y={y} width={220} height={30} style={{ overflow: 'visible', pointerEvents: 'none' }}>
      <div
        xmlns="http://www.w3.org/1999/xhtml"
        style={{
          display: 'inline-block',
          transform: anchor === 'middle' ? 'translateX(-50%)' : 'none',
          fontSize: 11.5,
          lineHeight: '15px',
          color: color || 'var(--math-label, #334155)',
          background: 'var(--math-label-bg, rgba(255,255,255,0.78))',
          borderRadius: 4,
          padding: '1px 3px',
          whiteSpace: 'nowrap',
        }}
      >
        <MathFormula text={text} />
      </div>
    </foreignObject>
  );
}

export default function MathCanvas({
  diagram,
  viewport,
  onViewportChange,
  visibleLayers,
  height = HEIGHT,
}) {
  const svgRef = useRef(null);
  const dragRef = useRef(null);
  const [hover, setHover] = useState(null);
  const view = clampViewport(viewport || (diagram && diagram.viewport) || {});
  const layers = (diagram && Array.isArray(diagram.layers) ? diagram.layers : [])
    .filter((layer) => !visibleLayers || visibleLayers.has(layer.id));

  const scales = useMemo(() => {
    const toX = makeScale({
      domain: [view.xMin, view.xMax],
      range: [PAD.left, WIDTH - PAD.right],
    });
    const toY = makeScale({
      domain: [view.yMin, view.yMax],
      range: [height - PAD.bottom, PAD.top],
    });
    return { toX, toY };
  }, [view.xMin, view.xMax, view.yMin, view.yMax, height]);

  const xTicks = useMemo(() => {
    const configured = diagram && diagram.axes && diagram.axes.ticks && diagram.axes.ticks.x;
    if (Array.isArray(configured) && configured.length) return configured;
    return ticksFor({ domain: [view.xMin, view.xMax], count: 6 }).map((tick) => tick.value);
  }, [diagram, view.xMin, view.xMax]);

  const yTicks = useMemo(() => {
    const configured = diagram && diagram.axes && diagram.axes.ticks && diagram.axes.ticks.y;
    if (Array.isArray(configured) && configured.length) return configured;
    return ticksFor({ domain: [view.yMin, view.yMax], count: 5 }).map((tick) => tick.value);
  }, [diagram, view.yMin, view.yMax]);

  const { toX, toY } = scales;
  const yZero = toY(0);
  const xZero = toX(0);

  const zoomAt = (clientX, factor) => {
    if (!onViewportChange || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const ratio = rect.width ? (clientX - rect.left) / rect.width : 0.5;
    const anchorX = view.xMin + ratio * (view.xMax - view.xMin);
    const xMin = anchorX - (anchorX - view.xMin) * factor;
    const xMax = anchorX + (view.xMax - anchorX) * factor;
    const centerY = (view.yMin + view.yMax) / 2;
    const yMin = centerY - (centerY - view.yMin) * factor;
    const yMax = centerY + (view.yMax - centerY) * factor;
    if ((xMax - xMin) < 1e-6 || (yMax - yMin) < 1e-6) return;
    onViewportChange({ ...view, xMin, xMax, yMin, yMax });
  };

  const handleWheel = (event) => {
    event.preventDefault();
    zoomAt(event.clientX, event.deltaY > 0 ? 1.12 : 0.89);
  };

  const handlePointerDown = (event) => {
    if (!onViewportChange) return;
    dragRef.current = { clientX: event.clientX, clientY: event.clientY, view };
    if (svgRef.current && svgRef.current.setPointerCapture) svgRef.current.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event) => {
    const drag = dragRef.current;
    if (!drag) return;
    const rect = svgRef.current.getBoundingClientRect();
    const dx = ((event.clientX - drag.clientX) / Math.max(1, rect.width)) * (drag.view.xMax - drag.view.xMin);
    const dy = ((event.clientY - drag.clientY) / Math.max(1, rect.height)) * (drag.view.yMax - drag.view.yMin);
    onViewportChange({
      ...drag.view,
      xMin: drag.view.xMin - dx,
      xMax: drag.view.xMax - dx,
      yMin: drag.view.yMin + dy,
      yMax: drag.view.yMax + dy,
    });
  };

  const handlePointerUp = () => {
    dragRef.current = null;
    if (hover) setHover(null);
  };

  if (!diagram) {
    return (
      <div className="math-canvas-empty" style={{ height }}>
        暂无可绘制内容
      </div>
    );
  }

  return (
    <div className="math-canvas" style={{ height }}>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${WIDTH} ${height}`}
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label="数学函数图示"
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerUp}
        style={{ touchAction: 'none', cursor: onViewportChange ? 'grab' : 'default' }}
      >
        <rect x={0} y={0} width={WIDTH} height={height} fill="var(--math-bg, #ffffff)" />

        {diagram.axes && diagram.axes.grid ? (
          <g>
            {xTicks.map((tick) => (
              <line key={`gx-${tick}`} x1={toX(tick)} y1={PAD.top} x2={toX(tick)} y2={height - PAD.bottom} stroke={STROKE_TOKENS.grid} strokeWidth={1} />
            ))}
            {yTicks.map((tick) => (
              <line key={`gy-${tick}`} x1={PAD.left} y1={toY(tick)} x2={WIDTH - PAD.right} y2={toY(tick)} stroke={STROKE_TOKENS.grid} strokeWidth={1} />
            ))}
          </g>
        ) : null}

        <g>
          <line x1={PAD.left} y1={yZero} x2={WIDTH - PAD.right} y2={yZero} stroke={STROKE_TOKENS.axis} strokeWidth={1.2} />
          <line x1={xZero} y1={PAD.top} x2={xZero} y2={height - PAD.bottom} stroke={STROKE_TOKENS.axis} strokeWidth={1.2} />
          {xTicks.map((tick) => (
            <g key={`tx-${tick}`}>
              <line x1={toX(tick)} y1={yZero - 4} x2={toX(tick)} y2={yZero + 4} stroke={STROKE_TOKENS.axis} />
              <text x={toX(tick)} y={height - PAD.bottom + 16} textAnchor="middle" fontSize={10.5} fill="var(--math-axis-label, #475569)">
                {Number(tick.toPrecision(3))}
              </text>
            </g>
          ))}
          {yTicks.map((tick) => (
            <g key={`ty-${tick}`}>
              <line x1={xZero - 4} y1={toY(tick)} x2={xZero + 4} y2={toY(tick)} stroke={STROKE_TOKENS.axis} />
              <text x={PAD.left - 8} y={toY(tick) + 3.5} textAnchor="end" fontSize={10.5} fill="var(--math-axis-label, #475569)">
                {Number(tick.toPrecision(3))}
              </text>
            </g>
          ))}
          <text x={WIDTH - PAD.right} y={yZero - 7} textAnchor="end" fontSize={11} fill="var(--math-axis-label, #475569)">
            {(diagram.axes && diagram.axes.xLabel) || 'x'}
          </text>
          <text x={xZero + 7} y={PAD.top + 2} fontSize={11} fill="var(--math-axis-label, #475569)">
            {(diagram.axes && diagram.axes.yLabel) || 'y'}
          </text>
        </g>

        <g>
          {layers.map((layer) => {
            const color = strokeOf(layer.style, STROKE_TOKENS['curve-a']);
            if (layer.type === 'curve') {
              const paths = curvePaths(layer.points || [], toX, toY);
              return (
                <g key={layer.id}>
                  {paths.map((path, index) => (
                    <path
                      key={`${layer.id}-${index}`}
                      d={path}
                      fill="none"
                      stroke={color}
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeDasharray={layer.dashed ? '6 4' : undefined}
                    />
                  ))}
                  {layer.label ? (
                    <LabelBox x={WIDTH - PAD.right - 4} y={PAD.top + 2} text={layer.label} anchor="middle" color={color} />
                  ) : null}
                </g>
              );
            }
            if (layer.type === 'segment') {
              return (
                <g key={layer.id}>
                  <line
                    x1={toX(layer.x1)} y1={toY(layer.y1)} x2={toX(layer.x2)} y2={toY(layer.y2)}
                    stroke={color} strokeWidth={1.4} strokeDasharray={layer.dashed ? '6 4' : undefined}
                  />
                  {layer.label ? <LabelBox x={(toX(layer.x1) + toX(layer.x2)) / 2 + 4} y={(toY(layer.y1) + toY(layer.y2)) / 2 - 16} text={layer.label} color={color} /> : null}
                </g>
              );
            }
            if (layer.type === 'point') {
              const px = toX(layer.x);
              const py = toY(layer.y);
              return (
                <g key={layer.id}>
                  {pointShape(layer, px, py, color)}
                  {layer.label ? <LabelBox x={px + 9} y={py - 18} text={layer.label} color={color} /> : null}
                </g>
              );
            }
            if (layer.type === 'region') {
              const points = (layer.points || []).filter(Boolean).map((point) => `${toX(point.x).toFixed(2)},${toY(point.y).toFixed(2)}`).join(' ');
              return (
                <polygon
                  key={layer.id}
                  points={points}
                  fill={layer.fill || 'var(--math-region-fill, rgba(37,99,235,0.14))'}
                  stroke={color}
                  strokeWidth={1}
                />
              );
            }
            if (layer.type === 'vector') {
              const px = toX(layer.x);
              const py = toY(layer.y);
              const qx = toX(layer.x + layer.dx);
              const qy = toY(layer.y + layer.dy);
              const angle = Math.atan2(qy - py, qx - px);
              const head = 7;
              const left = `${qx - head * Math.cos(angle - 0.4)},${qy - head * Math.sin(angle - 0.4)}`;
              const right = `${qx - head * Math.cos(angle + 0.4)},${qy - head * Math.sin(angle + 0.4)}`;
              return (
                <g key={layer.id}>
                  <line x1={px} y1={py} x2={qx} y2={qy} stroke={color} strokeWidth={1.4} />
                  <polygon points={`${qx},${qy} ${left} ${right}`} fill={color} />
                </g>
              );
            }
            if (layer.type === 'text') {
              return <LabelBox key={layer.id} x={toX(layer.x)} y={toY(layer.y)} text={layer.content} anchor="middle" color={color} />;
            }
            return null;
          })}
        </g>
      </svg>
    </div>
  );
}

export { WIDTH, HEIGHT, PAD };