import React, { useEffect, useMemo, useState } from 'react';
import MathCanvas from './MathCanvas.jsx';
import MathManualInput from './MathManualInput.jsx';
import './mathTheme.css';

/**
 * 数学图示主组件：把 solve 结果转成可校对、可编辑的 2D 图。
 *
 * - result.diagram 存在时渲染画布与结果摘要；
 * - 无图或求解失败时提供手动输入入口（不依赖 AI）；
 * - compact 只渲染画布，供分步缩略图复用。
 */

function ResetIcon() {
  return <span aria-hidden="true">↺</span>;
}

export default function MathDiagram({
  ir,
  result,
  compact = false,
  editable = false,
  onIrChange,
  onSolve,
}) {
  const diagram = result && result.diagram ? result.diagram : null;
  const [view, setView] = useState(() => (diagram ? { ...diagram.viewport } : null));
  const [visibleIds, setVisibleIds] = useState(() => new Set(diagram ? diagram.objects.map((object) => object.id) : []));

  useEffect(() => {
    if (!diagram) {
      setView(null);
      setVisibleIds(new Set());
      return;
    }
    setView({ ...diagram.viewport });
    setVisibleIds(new Set(diagram.objects.map((object) => object.id)));
  }, [diagram]);

  const objects = useMemo(() => (diagram && Array.isArray(diagram.objects) ? diagram.objects : []), [diagram]);

  const toggleObject = (id) => {
    setVisibleIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleManualSubmit = async (nextIr) => {
    if (onIrChange) onIrChange(nextIr);
    if (onSolve) await onSolve(nextIr);
  };

  if (compact) {
    const activeView = view || diagram.viewport;
    return (
      <div className="math-diagram math-diagram--compact">
        <MathCanvas diagram={diagram} viewport={activeView} onViewportChange={null} height={220} />
      </div>
    );
  }

  if (!diagram) {
    return (
      <div className="math-diagram math-diagram--empty">
        <div className="math-empty-state">
          <div className="math-empty-title">还没有可绘制的函数</div>
          <p className="math-empty-desc">
            {result && result.error ? result.error : '可以先识别题干，也可以直接输入函数表达式出图。'}
          </p>
          <MathManualInput
            defaults={{ mode: 'function', var: (ir && ir.var) || 'x', expr: (ir && ir.expr) || 'sin(x)' }}
            onSubmit={handleManualSubmit}
            disabled={!onSolve}
          />
        </div>
      </div>
    );
  }

  const activeView = view || diagram.viewport;
  return (
    <div className="math-diagram">
      <div className="math-toolbar">
        <div className="math-toolbar-group">
          <button type="button" className="math-btn" onClick={() => setView({ ...diagram.viewport })} title="恢复默认视窗">
            <ResetIcon /> 重置
          </button>
          <span className="math-viewport-text">
            x ∈ [{Number(activeView.xMin.toPrecision(3))}, {Number(activeView.xMax.toPrecision(3))}]
            {' · '}
            y ∈ [{Number(activeView.yMin.toPrecision(3))}, {Number(activeView.yMax.toPrecision(3))}]
          </span>
        </div>
        <span className="math-hint">滚轮缩放 · 拖动平移</span>
      </div>

      <div className="math-canvas-wrap">
        <MathCanvas
          diagram={diagram}
          viewport={activeView}
          onViewportChange={setView}
          visibleLayers={visibleIds}
          height={420}
        />
      </div>

      <div className="math-panels">
        <div className="math-object-panel">
          <div className="math-panel-title">图层</div>
          {objects.length ? objects.map((object) => (
            <label key={object.id} className="math-object-row">
              <input
                type="checkbox"
                checked={visibleIds.has(object.id)}
                onChange={() => toggleObject(object.id)}
              />
              <span className={`math-object-kind math-object-kind--${object.kind}`}>{object.kind}</span>
              <span className="math-object-label">{object.label || object.id}</span>
            </label>
          )) : <div className="math-muted">无图层</div>}
        </div>

        <div className="math-summary-panel">
          <div className="math-panel-title">
            结果
            {result.approx ? <span className="math-badge">近似</span> : null}
            {result.digits ? <span className="math-muted">保留 {result.digits.default} 位有效数字</span> : null}
          </div>
          {result.summary && result.summary.length ? (
            <ul className="math-summary-list">
              {result.summary.map((item, index) => <li key={index}>{item}</li>)}
            </ul>
          ) : <div className="math-muted">暂无结论</div>}
          {result.steps && result.steps.length ? (
            <details className="math-steps">
              <summary>计算步骤（{result.steps.length}）</summary>
              <ol>
                {result.steps.map((item, index) => <li key={index}>{item}</li>)}
              </ol>
            </details>
          ) : null}
          {result.warnings && result.warnings.length ? (
            <div className="math-warnings">
              {result.warnings.map((item, index) => <div key={index}>⚠ {item}</div>)}
            </div>
          ) : null}
          {result.assumptions && result.assumptions.length ? (
            <div className="math-assumptions">
              {result.assumptions.map((item, index) => <div key={index}>假设：{item}</div>)}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}