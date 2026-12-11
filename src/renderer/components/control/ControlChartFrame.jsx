import React, { useCallback, useEffect, useRef, useState } from 'react';
import './controlTheme.css';

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

/**
 * 五类只读图共用的画布：滚轮缩放、拖动平移、适应/复位、放大浮层、图例与近似横幅。
 *
 * 缩放与平移放在同一个 state 里一次更新，避免在 setState updater 内再调用其它 setState。
 */
export default function ControlChartFrame({
  title,
  width = 760,
  height = 460,
  label,
  approx = false,
  approxText = '数值近似，仅供参考',
  legend = [],
  children,
  footer = null,
}) {
  const [view, setView] = useState({ zoom: 1, pan: { x: 0, y: 0 } });
  const [expanded, setExpanded] = useState(false);
  const [showLegend, setShowLegend] = useState(true);
  const dragRef = useRef(null);
  const canvasRef = useRef(null);

  const reset = useCallback(() => {
    setView({ zoom: 1, pan: { x: 0, y: 0 } });
  }, []);

  const zoomBy = useCallback((factor) => {
    setView((current) => {
      const nextZoom = clamp(current.zoom * factor, 0.25, 8);
      const ratio = nextZoom / current.zoom;
      return {
        zoom: nextZoom,
        pan: {
          x: current.pan.x * ratio + (width / 2) * (1 - ratio),
          y: current.pan.y * ratio + (height / 2) * (1 - ratio),
        },
      };
    });
  }, [width, height]);

  const onWheel = useCallback((event) => {
    event.preventDefault();
    zoomBy(Math.exp(-event.deltaY * 0.0015));
  }, [zoomBy]);

  const onPointerDown = useCallback((event) => {
    if (event.button !== 0) return;
    const rect = canvasRef.current?.getBoundingClientRect();
    dragRef.current = {
      x: event.clientX,
      y: event.clientY,
      pan: { ...view.pan },
      ratio: rect && rect.width ? width / rect.width : 1,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }, [view.pan, width]);

  const onPointerMove = useCallback((event) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = (event.clientX - drag.x) * drag.ratio;
    const dy = (event.clientY - drag.y) * drag.ratio;
    setView((current) => ({ ...current, pan: { x: drag.pan.x + dx, y: drag.pan.y + dy } }));
  }, []);

  const endDrag = useCallback(() => {
    dragRef.current = null;
  }, []);

  const onKeyDown = useCallback((event) => {
    if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      zoomBy(1.2);
    } else if (event.key === '-') {
      event.preventDefault();
      zoomBy(1 / 1.2);
    } else if (event.key === '0') {
      event.preventDefault();
      reset();
    } else if (event.key === 'f' || event.key === 'F') {
      event.preventDefault();
      reset();
    }
  }, [zoomBy, reset]);

  useEffect(() => {
    if (!expanded) return undefined;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onEsc = (event) => {
      if (event.key === 'Escape') setExpanded(false);
    };
    window.addEventListener('keydown', onEsc);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener('keydown', onEsc);
    };
  }, [expanded]);

  const renderCanvas = () => (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={label || `${title || '控制系统图形'}图`}
      style={{ display: 'block', width: '100%', height: 'auto' }}
    >
      <g transform={`translate(${view.pan.x} ${view.pan.y}) scale(${view.zoom})`}>{children}</g>
    </svg>
  );

  return (
    <div className="control-diagram">
      <div className="ctrl-chart-frame">
        <div className="ctrl-toolbar">
          <strong style={{ fontSize: 12, color: 'var(--text)' }}>{title}</strong>
          <span style={{ marginLeft: 'auto' }}>{Math.round(view.zoom * 100)}%</span>
          <button type="button" className="ctrl-btn" onClick={() => zoomBy(1.25)} aria-label="放大">+</button>
          <button type="button" className="ctrl-btn" onClick={() => zoomBy(1 / 1.25)} aria-label="缩小">−</button>
          <button type="button" className="ctrl-btn" onClick={reset}>适应</button>
          <button type="button" className="ctrl-btn" onClick={reset}>复位</button>
          <button type="button" className={`ctrl-btn${showLegend ? ' active' : ''}`} onClick={() => setShowLegend((value) => !value)}>
            图例
          </button>
          <button type="button" className="ctrl-btn" onClick={() => setExpanded(true)}>放大查看</button>
        </div>
        {approx ? (
          <div className="ctrl-approx-banner" role="status">
            <span aria-hidden="true">⚠</span>
            <span>{approxText}</span>
          </div>
        ) : null}
        <div
          ref={canvasRef}
          className="ctrl-canvas"
          tabIndex={0}
          onWheel={onWheel}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onDoubleClick={reset}
          onKeyDown={onKeyDown}
          style={{ outline: 'none' }}
        >
          {renderCanvas()}
        </div>
        {footer}
        {showLegend && legend.length ? (
          <div className="ctrl-legend">
            {legend.map((item) => (
              <span className="ctrl-legend-item" key={item.label}>
                <span
                  className="ctrl-legend-swatch"
                  style={{
                    background: item.color || 'var(--ctrl-curve-a)',
                    height: item.symbol ? 9 : 2,
                    width: item.symbol ? 9 : 18,
                    borderRadius: item.symbol ? '50%' : 1,
                    border: item.dash ? `1.5px dashed ${item.color || 'var(--ctrl-curve-a)'}` : undefined,
                  }}
                />
                <span>{item.label}</span>
              </span>
            ))}
          </div>
        ) : null}
      </div>
      {expanded ? (
        <div className="ctrl-overlay" role="dialog" aria-modal="true" aria-label={`放大查看：${title || '控制系统图形'}`} onClick={() => setExpanded(false)}>
          <div className="ctrl-overlay-panel" onClick={(event) => event.stopPropagation()}>
            <div style={{ padding: 10 }}>{renderCanvas()}</div>
          </div>
        </div>
      ) : null}
    </div>
  );
}