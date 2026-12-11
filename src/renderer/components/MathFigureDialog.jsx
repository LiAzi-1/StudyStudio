import React, { useEffect, useRef, useState } from 'react';
import MathCanvas from './math/MathCanvas.jsx';
import AnalysisDiagram from './AnalysisDiagram.jsx';
import { svgToPngDataUrl } from '../utils/captureSvg.js';

/**
 * 讲义配图生成弹窗（半自动）：逐个展示 AI 给出的配图建议，用户可改函数表达式，
 * 实时预览 MathCanvas，确认后截取为 PNG 存入笔记资产并替换占位。
 *
 * onDone(items) / onClose(items)：items = [{ raw: 占位原文, markdown: '![图注](url)' }]
 */
export default function MathFigureDialog({ open, slots = [], noteId, onClose, onDone }) {
  const [index, setIndex] = useState(0);
  const [expr, setExpr] = useState('');
  const [caption, setCaption] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [collected, setCollected] = useState([]);
  const previewRef = useRef(null);

  const slot = slots[index] || null;

  useEffect(() => {
    if (!open) return;
    setIndex(0);
    setCollected([]);
  }, [open]);

  useEffect(() => {
    if (!open || !slot) return;
    setExpr(slot.ir.expr || '');
    setCaption(slot.ir.caption || '函数图像');
    setError('');
  }, [open, index, slot]);

  const [result, setResult] = useState(null);
  const kind = String(slot?.ir?.kind || 'math');

  useEffect(() => {
    if (!open || !slot) return undefined;
    if (kind !== 'math') {
      let alive = true;
      setResult(null);
      (async () => {
        try {
          const r = await window.openexam.note.solveFigure(slot.ir);
          if (alive) setResult(r || { error: '求解失败' });
        } catch (err) {
          if (alive) setResult({ error: err?.message || '求解失败' });
        }
      })();
      return () => { alive = false; };
    }
    if (!String(expr || '').trim()) {
      setResult({ error: '请输入函数表达式' });
      return undefined;
    }
    let alive = true;
    setResult(null);
    (async () => {
      try {
        const ir = { kind: 'math', mode: slot.ir.mode || 'function', var: slot.ir.var || 'x', expr, params: slot.ir.params || {} };
        const r = await window.openexam.note.solveFigure(ir);
        if (alive) setResult(r || { error: '求解失败' });
      } catch (err) {
        if (alive) setResult({ error: err?.message || '求解失败' });
      }
    })();
    return () => { alive = false; };
  }, [open, slot, expr, kind]);

  if (!open || !slot) return null;

  const insertCurrent = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (!result || !result.diagram) throw new Error(result?.error || '当前表达式无法绘制');
      const dataUrl = await svgToPngDataUrl(previewRef.current, { scale: 2 });
      const img = await window.openexam.note.addImage({ noteId, dataUrl, name: `${caption || '图'}.png` });
      if (!img?.success) throw new Error(img?.error || '保存图片失败');
      const nextCollected = [...collected, { raw: slot.raw, markdown: `![${caption || '图示'}](${img.url})` }];
      setCollected(nextCollected);
      if (index + 1 < slots.length) setIndex(index + 1);
      else onDone?.(nextCollected);
    } catch (err) {
      setError(err?.message || '生成失败');
    } finally {
      setBusy(false);
    }
  };

  const skip = () => {
    if (index + 1 < slots.length) setIndex(index + 1);
    else onDone?.(collected);
  };

  return (
    <div
      role="presentation"
      onClick={() => onClose?.(collected)}
      style={{ position: 'fixed', inset: 0, zIndex: 9997, background: 'rgba(10,12,18,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(event) => event.stopPropagation()}
        style={{ width: 760, maxWidth: '94vw', maxHeight: '90vh', background: 'var(--surface)', borderRadius: 14, boxShadow: '0 24px 70px rgba(0,0,0,0.35)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
      >
        <div style={{ display: 'flex', alignItems: 'center', padding: '12px 16px', borderBottom: '1px solid var(--line)' }}>
          <strong style={{ fontSize: 13 }}>生成讲义配图</strong>
          <span style={{ marginLeft: 8, fontSize: 11, color: 'var(--muted)' }}>第 {index + 1} / {slots.length} 处</span>
          <button type="button" onClick={() => onClose?.(collected)} style={{ marginLeft: 'auto', border: '1px solid var(--line)', background: 'var(--surface)', color: 'var(--text)', borderRadius: 8, padding: '4px 10px', fontSize: 12, cursor: 'pointer' }}>关闭</button>
        </div>
        <div style={{ display: 'flex', gap: 14, padding: 16, overflow: 'auto' }}>
          <div style={{ flex: '1 1 55%', minWidth: 0 }}>
            <div ref={previewRef} style={{ border: '1px solid var(--line)', borderRadius: 10, overflow: 'hidden', background: '#fff', padding: 6 }}>
              {result && result.diagram ? (
                kind === 'math' ? (
                  <MathCanvas diagram={result.diagram} viewport={result.diagram.viewport} height={300} />
                ) : (
                  <div style={{ height: 320, overflow: 'auto' }}>
                    <AnalysisDiagram ir={slot.ir} result={result} compact />
                  </div>
                )
              ) : (
                <div style={{ padding: 24, fontSize: 12, color: 'var(--muted)' }}>{result?.error || '没有可绘制的图像'}</div>
              )}
            </div>
          </div>
          <div style={{ flex: '1 1 45%', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {kind === 'math' ? (
              <>
                <label style={{ fontSize: 11, color: 'var(--muted)' }}>函数表达式（mathjs 语法）</label>
                <input
                  value={expr}
                  onChange={(event) => setExpr(event.target.value)}
                  placeholder="例如 x^3-3*x+1 或 sin(x)"
                  style={{ padding: '6px 8px', borderRadius: 7, border: '1px solid var(--line)', background: 'var(--surface-soft)', color: 'var(--text)', fontSize: 12 }}
                />
              </>
            ) : (
              <div style={{ fontSize: 11.5, color: 'var(--muted)', lineHeight: 1.7 }}>
                插件图（{kind}）由结构化 IR 渲染。这里只确认预览，不改参数；要调整请到分析工作台。
              </div>
            )}
            <label style={{ fontSize: 11, color: 'var(--muted)' }}>图注</label>
            <input
              value={caption}
              onChange={(event) => setCaption(event.target.value)}
              placeholder="一句话说明这张图"
              style={{ padding: '6px 8px', borderRadius: 7, border: '1px solid var(--line)', background: 'var(--surface-soft)', color: 'var(--text)', fontSize: 12 }}
            />
            <div style={{ fontSize: 10.5, color: 'var(--muted)', lineHeight: 1.6 }}>
              {kind === 'math'
                ? '支持 function / limit / derivative / integral / series / ode 等模式；出图后以 PNG 存入本篇笔记。'
                : '出图后以 PNG 存入本篇笔记；这是自绘示意图，图注请注明「自绘，非教材原图」。'}
            </div>
            {error ? <div style={{ color: 'var(--danger, #dc2626)', fontSize: 11.5 }}>{error}</div> : null}
            <div style={{ marginTop: 'auto', display: 'flex', gap: 8 }}>
              <button type="button" disabled={busy} onClick={insertCurrent} style={{ border: '1px solid var(--accent)', background: 'var(--accent)', color: '#fff', borderRadius: 8, padding: '7px 14px', fontSize: 12, fontWeight: 600, cursor: busy ? 'wait' : 'pointer' }}>
                {busy ? '生成中…' : index + 1 < slots.length ? '插入并下一处' : '插入并完成'}
              </button>
              <button type="button" disabled={busy} onClick={skip} style={{ border: '1px solid var(--line)', background: 'var(--surface)', color: 'var(--text)', borderRadius: 8, padding: '7px 12px', fontSize: 12, cursor: 'pointer' }}>跳过</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}