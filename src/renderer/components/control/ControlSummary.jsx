import React, { useState } from 'react';
import { copyTextForResult } from '../../utils/controlFormat.js';

export default function ControlSummary({ result, cacheNote, onOverrideP }) {
  const [copied, setCopied] = useState(false);
  const summary = Array.isArray(result?.summary) ? result.summary : [];
  const warnings = Array.isArray(result?.warnings) ? result.warnings : [];
  const steps = Array.isArray(result?.steps) ? result.steps.slice(0, 12) : [];
  const meta = {
    mode: result?.mode || '',
    order: result?.order,
    approx: Boolean(result?.approx),
    delayApprox: result?.delayApprox || '',
  };

  const copy = async () => {
    const text = copyTextForResult(result);
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="control-diagram" style={{ display: 'grid', gap: 8 }}>
      {result?.approx ? (
        <div className="ctrl-approx-banner" role="status" style={{ borderRadius: 8, border: '1px solid var(--line)' }}>
          <span aria-hidden="true">⚠</span>
          <span>数值近似，仅供参考（频域图对根误差不敏感，结论以标注为准）</span>
        </div>
      ) : null}
      {cacheNote ? (
        <div style={{ fontSize: 11, color: 'var(--muted)' }}>{cacheNote}</div>
      ) : null}
      {summary.length ? (
        <div className="ctrl-summary">
          {summary.map((item, index) => (
            <div className="ctrl-summary-item" key={`${index}-${item.slice(0, 8)}`}>
              <span className="ctrl-summary-dot">•</span>
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>{item}</span>
            </div>
          ))}
        </div>
      ) : (
        <div style={{ fontSize: 12, color: 'var(--muted)' }}>还没有计算结果：先识别题目或手工输入后点「求解」。</div>
      )}
      {warnings.length ? (
        <details style={{ fontSize: 11, color: 'var(--muted)' }}>
          <summary>警告与诊断（{warnings.length}）</summary>
          <ul style={{ margin: '4px 0 0 16px', padding: 0 }}>
            {warnings.map((item, index) => <li key={index}>{item}</li>)}
          </ul>
        </details>
      ) : null}
      {steps.length ? (
        <details style={{ fontSize: 11, color: 'var(--muted)' }} open>
          <summary>分步结果</summary>
          <ol style={{ margin: '4px 0 0 16px', padding: 0, display: 'grid', gap: 3 }}>
            {steps.map((step, index) => (
              <li key={index}>
                <strong style={{ color: 'var(--text)' }}>{step.title}</strong>
                {step.value ? `：${step.value}` : ''}
                {step.formula ? <span style={{ marginLeft: 6, color: 'var(--muted)' }}>{step.formula}</span> : null}
              </li>
            ))}
          </ol>
        </details>
      ) : null}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="button" className="ctrl-btn" onClick={copy} disabled={!result}>
          {copied ? '已复制' : '复制结果'}
        </button>
        {result?.P && result.P.source === 'auto' && typeof onOverrideP === 'function' ? (
          <button type="button" className="ctrl-btn" onClick={() => onOverrideP(result.P.value)}>
            手工修正 P（当前 {result.P.value}）
          </button>
        ) : null}
        <span style={{ fontSize: 10.5, color: 'var(--muted)' }}>
          {meta.mode ? `mode=${meta.mode}` : ''}
          {meta.order !== undefined ? `，阶数 ${meta.order}` : ''}
          {meta.delayApprox ? '，延迟按一阶 Padé 近似' : ''}
        </span>
      </div>
    </div>
  );
}