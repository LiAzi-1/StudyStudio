import React, { useState } from 'react';

/**
 * 无 AI 的手动绘图入口：输入函数表达式即可出图。
 * 与 AI 入口共用同一套 IR 与本地求解，不额外做数值处理。
 */

export default function MathManualInput({ defaults = {}, onSubmit, disabled = false }) {
  const [expr, setExpr] = useState(defaults.expr || 'sin(x)');
  const [varName, setVarName] = useState(defaults.var || 'x');
  const [xMin, setXMin] = useState(-10);
  const [xMax, setXMax] = useState(10);
  const [error, setError] = useState('');

  const submit = async (event) => {
    event.preventDefault();
    const text = String(expr || '').trim();
    const name = String(varName || 'x').trim() || 'x';
    const a = Number(xMin);
    const b = Number(xMax);
    if (!text) {
      setError('请输入函数表达式，例如 sin(x)');
      return;
    }
    if (!Number.isFinite(a) || !Number.isFinite(b) || a >= b) {
      setError('定义域要求左端点小于右端点');
      return;
    }
    setError('');
    const ir = {
      kind: 'math',
      mode: defaults.mode || 'function',
      var: name,
      expr: text,
      domain: { x: [a, b] },
      params: {},
      targets: [],
      figure: { projection: '2d' },
      ambiguities: [],
    };
    if (onSubmit) await onSubmit(ir);
  };

  return (
    <form className="math-manual" onSubmit={submit}>
      <div className="math-manual-grid">
        <label className="math-field math-field--wide">
          <span>函数表达式</span>
          <input
            type="text"
            value={expr}
            onChange={(event) => setExpr(event.target.value)}
            placeholder="例如 x^3-3*x 或 sin(x)/x"
            spellCheck={false}
            autoComplete="off"
          />
        </label>
        <label className="math-field">
          <span>自变量</span>
          <input
            type="text"
            value={varName}
            onChange={(event) => setVarName(event.target.value)}
            spellCheck={false}
            autoComplete="off"
          />
        </label>
        <label className="math-field">
          <span>左端点</span>
          <input type="number" value={xMin} onChange={(event) => setXMin(event.target.value)} step="any" />
        </label>
        <label className="math-field">
          <span>右端点</span>
          <input type="number" value={xMax} onChange={(event) => setXMax(event.target.value)} step="any" />
        </label>
      </div>
      {error ? <div className="math-manual-error">{error}</div> : null}
      <div className="math-manual-actions">
        <button type="submit" className="math-btn math-btn--primary" disabled={disabled}>绘制</button>
        <span className="math-muted">表达式使用 ^ * / + -、括号与 sin/cos/exp/log/sqrt 等函数</span>
      </div>
    </form>
  );
}