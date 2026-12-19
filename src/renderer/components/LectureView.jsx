import React, { useMemo, useRef, useState } from 'react';
import AnalysisDiagram, { PhasorDiagramViewer } from './AnalysisDiagram.jsx';
import AIMessageContent from './AIMessageContent.jsx';
import { MathText, MathFormula } from './MathText.jsx';
import { renderMathText } from './RichQuestionContent.jsx';
import { svgToPngDataUrl } from '../utils/captureSvg.js';

/**
 * 讲义模式：竖向文档流。
 *
 * 讲解正文里若带有 `[[fig:id]]` 锚点（由 plugins.explain 的 figures 指令生成），
 * 渲染时把对应已确认的图就地插入到该锚点所在行；没有锚点时按「分步计算」的
 * 步骤顺序逐条排布，每步文字后紧跟这一步的图，最后补最终图。
 *
 * 多小题：传 `cases`（每项含 label / ir / result / stepEntries / explanation）时，
 * 逐小题分节排布，每节内各自插入本小题的图与讲解；锚点 id 用 c0s0 / c0final 之类前缀避免串号。
 *
 * 该组件只做排版与展示，数值与图都来自上层已经算好的 ir / result，不改任何计算。
 */

const ANCHOR_TEST = /\[\[fig:[^\]]+\]\]/;
const ANCHOR_RE = /\[\[fig:([a-zA-Z0-9_-]+)\]\]/g;

/** 去掉讲义锚点，用于面板讲解 / 聊天记忆等纯文本场景 */
export function stripFigureAnchors(value) {
  return String(value || '')
    .replace(/\[\[fig:[^\]]+\]\]/g, '')
    .replace(/[ \t]+\n/g, '\n');
}

/**
 * 从端口等效结果合成「戴维南等效电路」图：a — R_eq — U_oc — b。
 * 仅当是电路题且结果给出了 uoc / req 时才合成；否则返回 null（不做错误示意）。
 */
function buildEquivalentCircuit(ir, result) {
  if (!ir || ir.kind !== 'circuit') return null;
  const port = result?.port;
  if (!port || !Number.isFinite(port.uoc) || !Number.isFinite(port.req)) return null;
  const labelOf = (id) => (ir.nodes || []).find((node) => node.id === id)?.label || id || '';
  return {
    kind: 'circuit',
    title: '戴维南等效电路',
    nodes: [
      { id: 'tA', label: labelOf(port.plus) || 'a' },
      { id: 'tM', label: '\u200B' },
      { id: 'tB', label: labelOf(port.minus) || 'b' },
    ],
    elements: [
      { id: 'Req', label: 'R_eq', type: 'resistor', value: port.req, unit: 'Ω', from: 'tA', to: 'tM' },
      { id: 'Uoc', label: 'U_oc', type: 'voltage_source', value: port.uoc, unit: 'V', from: 'tM', to: 'tB' },
    ],
    port: { plus: 'tA', minus: 'tB' },
  };
}

/** 为一道题（或一个小题）生成可插入讲义的图：步骤图 + 最终图。prefix 用于多小题避免锚点串号。 */
function buildFigures(ir, result, stepEntries, isPhasor, prefix = '') {
  const list = [];
  (Array.isArray(stepEntries) ? stepEntries : []).forEach(({ step, index }) => {
    if (step?.diagram) {
      list.push({
        anchorId: `${prefix}s${index}`,
        slot: `s${index}`,
        title: `第 ${index + 1} 步 · ${step.title || ''}`,
        ir: step.diagram,
        result: null,
      });
    }
  });
  if (ir) {
    // 有端口等效结果的电路题：画出真正的戴维南等效电路（U_oc 串联 R_eq），
    // 而不是把原网络原样当成「等效电路」——原网络只代表求解对象，不是等效结果。
    const equivalent = buildEquivalentCircuit(ir, result);
    if (equivalent) {
      list.push({
        anchorId: `${prefix}final`,
        slot: 'final',
        title: `戴维南等效电路（U_oc=${result.port.uoc}V，R_eq=${result.port.req}Ω）`,
        ir: equivalent,
        result: null,
      });
    } else {
      const finalTitle = isPhasor ? '最终相量图'
        : ir.kind === 'one-line' ? '最终接线图'
          : ir.kind === 'control' ? '最终结构图 / 曲线'
            : ir.kind === 'circuit' ? '原电路（求解结果）'
              : '最终等值电路';
      list.push({ anchorId: `${prefix}final`, slot: 'final', title: finalTitle, ir, result });
    }
  }
  return list;
}

function buildBlocks(explanation, byAnchor, bySlot, result) {
  const text = String(explanation || '');
  const blocks = [];
  if (ANCHOR_TEST.test(text)) {
    const used = new Set();
    let anyFigure = false;
    let cursor = 0;
    let match;
    ANCHOR_RE.lastIndex = 0;
    while ((match = ANCHOR_RE.exec(text)) !== null) {
      const before = text.slice(cursor, match.index);
      if (before.trim()) blocks.push({ type: 'text', value: before });
      const fig = byAnchor[match[1]];
      if (fig && !used.has(match[1])) {
        blocks.push({ type: 'figure', fig });
        used.add(match[1]);
        anyFigure = true;
      }
      cursor = match.index + match[0].length;
    }
    const tail = text.slice(cursor);
    if (tail.trim()) blocks.push({ type: 'text', value: tail });
    if (anyFigure) {
      const leftovers = Object.values(byAnchor).filter((fig) => !used.has(fig.anchorId));
      if (leftovers.length) {
        blocks.push({ type: 'caption', value: '其余图示' });
        leftovers.forEach((fig) => blocks.push({ type: 'figure', fig }));
      }
      return blocks;
    }
    // 有锚点但都没匹配到可用图 → 落到下面的步骤顺序兜底
  }

  const intro = stripFigureAnchors(text);
  if (intro.trim()) blocks.push({ type: 'text', value: intro });
  const steps = Array.isArray(result?.steps) ? result.steps : [];
  steps.forEach((step, index) => {
    blocks.push({ type: 'step', step, index });
    const fig = bySlot[`s${index}`];
    if (fig) blocks.push({ type: 'figure', fig });
  });
  if (bySlot.final) blocks.push({ type: 'figure', fig: bySlot.final });
  return blocks;
}

function FigureBlock({ fig, onExport }) {
  const boxRef = useRef(null);
  const isPhasor = fig.ir?.kind === 'phasor';
  return (
    <figure data-fig-anchor={fig.anchorId} style={{ margin: '6px 0 2px', border: '1px solid var(--line)', borderRadius: 12, background: 'var(--surface)', overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderBottom: '1px solid var(--line)', background: 'var(--surface-soft)' }}>
        <span style={{ fontSize: 12, fontWeight: 700 }}>{fig.title}</span>
        {onExport ? (
          <button
            type="button"
            style={{ marginLeft: 'auto', padding: '3px 9px', fontSize: 10.5, fontWeight: 600, borderRadius: 7, border: '1px solid var(--line)', background: 'var(--surface)', color: 'var(--text)', cursor: 'pointer' }}
            onClick={async () => {
              try {
                const dataUrl = await svgToPngDataUrl(boxRef.current, { scale: 2 });
                onExport(dataUrl, fig.title);
              } catch { /* 导出失败静默，不影响阅读 */ }
            }}
          >存为笔记图片</button>
        ) : null}
      </div>
      <div ref={boxRef} style={{ background: 'var(--surface-soft)', padding: 6, display: 'flex', justifyContent: 'center' }}>
        {/* 图占位收窄（图表 SVG 宽 100% 自适应，缩容器宽度即整体变小），把版面留给正文 */}
        <div style={{ width: '100%', maxWidth: 640 }}>
          {isPhasor
            ? <PhasorDiagramViewer ir={fig.ir} result={fig.result} height={440} />
            : <AnalysisDiagram ir={fig.ir} result={fig.result} />}
        </div>
      </div>
    </figure>
  );
}

/** 单个段落：hover 时在右侧浮现「追问这段 / 补图」，把这段原文交给上层去聊天里继续问 */
function ParagraphRow({ text, onAskParagraph }) {
  const [hover, setHover] = useState(false);
  return (
    <div
      style={{ position: 'relative' }}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <div style={{ fontSize: 15, lineHeight: 2.02 }}>
        <AIMessageContent content={stripFigureAnchors(text)} />
      </div>
      {onAskParagraph ? (
        <div
          style={{
            position: 'absolute', top: -4, right: 0, display: 'flex', gap: 6,
            opacity: hover ? 1 : 0, transition: 'opacity 120ms', pointerEvents: hover ? 'auto' : 'none',
          }}
        >
          <button
            type="button"
            onClick={() => onAskParagraph(text, 'ask')}
            style={{ padding: '3px 9px', fontSize: 11, fontWeight: 600, borderRadius: 999, border: '1px solid var(--line)', background: 'var(--surface)', color: 'var(--text)', cursor: 'pointer', boxShadow: '0 1px 4px rgba(0,0,0,.06)' }}
          >追问这段</button>
          <button
            type="button"
            onClick={() => onAskParagraph(text, 'figure')}
            style={{ padding: '3px 9px', fontSize: 11, fontWeight: 600, borderRadius: 999, border: '1px solid var(--accent)', background: 'var(--accent-soft-bg, var(--surface))', color: 'var(--accent)', cursor: 'pointer', boxShadow: '0 1px 4px rgba(0,0,0,.06)' }}
          >补图</button>
        </div>
      ) : null}
    </div>
  );
}

/** 一段讲解：按空行切成小段，每段都能单独追问 / 补图 */
function TextBlock({ value, onAskParagraph }) {
  const paragraphs = String(value || '').split(/\n{2,}/).map((part) => part.trim()).filter(Boolean);
  if (!paragraphs.length) return null;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {paragraphs.map((part, index) => (
        <ParagraphRow key={index} text={part} onAskParagraph={onAskParagraph} />
      ))}
    </div>
  );
}

function renderBlock(block, key, onExport, onAskParagraph) {
  if (block.type === 'text') {
    return (
      <div key={key}>
        <TextBlock value={block.value} onAskParagraph={onAskParagraph} />
      </div>
    );
  }
  if (block.type === 'caption') {
    return <div key={key} style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--muted)' }}>{block.value}</div>;
  }
  if (block.type === 'figure') {
    return <FigureBlock key={key} fig={block.fig} onExport={onExport} />;
  }
  if (block.type === 'step') {
    const { step, index } = block;
    return (
      <div key={key} style={{ borderLeft: '3px solid var(--accent)', paddingLeft: 12 }}>
        <div style={{ fontSize: 12, fontWeight: 800, color: 'var(--accent)' }}>第 {index + 1} 步</div>
        <div style={{ fontSize: 15.5, fontWeight: 700, margin: '2px 0 4px' }}>{step.title}</div>
        {step.detail ? <div style={{ fontSize: 14.5, lineHeight: 1.92 }}><MathText text={step.detail} /></div> : null}
        {step.formula ? <div style={{ fontSize: 13.5, color: 'var(--muted)', marginTop: 3 }}>依据：<MathFormula text={step.formula} /></div> : null}
        {step.value ? <div style={{ fontSize: 14.5, fontWeight: 600, marginTop: 3 }}><MathText text={step.value} /></div> : null}
      </div>
    );
  }
  return null;
}

/** 单个小题（或单题）的正文：图 + 讲解，按锚点或步骤顺序排布 */
function CaseSection({ data, onExportFigure, onAskParagraph }) {
  const { ir, result, stepEntries, isPhasor, explanation, figPrefix } = data;
  const figures = useMemo(
    () => buildFigures(ir, result, stepEntries, isPhasor, figPrefix || ''),
    [ir, result, stepEntries, isPhasor, figPrefix],
  );
  const byAnchor = useMemo(() => Object.fromEntries(figures.map((fig) => [fig.anchorId, fig])), [figures]);
  const bySlot = useMemo(() => Object.fromEntries(figures.map((fig) => [fig.slot, fig])), [figures]);
  const blocks = useMemo(() => buildBlocks(explanation, byAnchor, bySlot, result), [explanation, byAnchor, bySlot, result]);
  if (!blocks.length) {
    return (
      <div style={{ fontSize: 12, color: 'var(--muted)' }}>
        点上方「生成图文讲义」，让 AI 把每张图和讲解按顺序排成一份讲义。
      </div>
    );
  }
  return <>{blocks.map((block, index) => renderBlock(block, index, onExportFigure, onAskParagraph))}</>;
}

export default function LectureView({
  ir,
  result,
  stepEntries = [],
  explanation = '',
  isPhasor = false,
  pluginName = '',
  text = '',
  images = [],
  busy = false,
  error = '',
  cases = null,
  onGenerate,
  onExportFigure,
  onExportFigures,
  onZoomImage,
  onSaveNote,
  onAskParagraph,
}) {
  const multi = Array.isArray(cases) && cases.length > 1;
  // 统一成「小节」列表：多小题各一节，单题就一节。
  const sections = useMemo(() => (
    multi
      ? cases.map((item, index) => ({
        label: item.label || `(${index + 1})`,
        ir: item.ir,
        result: item.result,
        stepEntries: item.stepEntries || [],
        isPhasor: Boolean(item.isPhasor),
        explanation: item.explanation || '',
        figPrefix: `c${index}`,
      }))
      : [{
        label: '',
        ir,
        result,
        stepEntries,
        isPhasor,
        explanation,
        figPrefix: '',
      }]
  ), [multi, cases, ir, result, stepEntries, isPhasor, explanation]);

  const anyResult = sections.some((section) => section.result?.ok);
  const hasExplanation = sections.some((section) => String(section.explanation || '').trim());

  const docRef = useRef(null);
  // 把整份讲义按「讲义的展示顺序」拼成 parts：文字块与图片交替，顺序与讲义一致。
  // 之后由外层弹窗选定/新建笔记，把图逐张存资产、文字按顺序一并写入。
  const buildNoteParts = async () => {
    const parts = [];
    const pushText = (v) => { const t = String(v || '').trim(); if (t) parts.push({ kind: 'text', value: t }); };
    pushText(`# ${pluginName || '解题讲义'}`);
    if (text) pushText(`**题目**\n\n${text}`);
    for (const section of sections) {
      if (multi) pushText(`## 小题 ${section.label}`);
      let figs = [];
      try { figs = buildFigures(section.ir, section.result, section.stepEntries, section.isPhasor, section.figPrefix || ''); } catch { figs = []; }
      const byAnchor = Object.fromEntries(figs.map((f) => [f.anchorId, f]));
      const bySlot = Object.fromEntries(figs.map((f) => [f.slot, f]));
      const blocks = buildBlocks(section.explanation, byAnchor, bySlot, section.result);
      for (const block of blocks) {
        if (block.type === 'text') {
          pushText(stripFigureAnchors(block.value));
        } else if (block.type === 'step') {
          const s = block.step || {};
          const lines = [`**第 ${block.index + 1} 步 · ${s.title || ''}**`];
          if (s.detail) lines.push(stripFigureAnchors(String(s.detail)));
          if (s.formula) lines.push(`依据：${s.formula}`);
          if (s.value) lines.push(String(s.value));
          pushText(lines.join('\n\n'));
        } else if (block.type === 'figure') {
          const el = docRef.current && docRef.current.querySelector(`figure[data-fig-anchor="${block.fig.anchorId}"]`);
          if (el) {
            try {
              // eslint-disable-next-line no-await-in-loop
              const dataUrl = await svgToPngDataUrl(el, { scale: 2 });
              parts.push({ kind: 'figure', dataUrl, title: block.fig.title });
            } catch { /* 单图失败跳过，不影响其它 */ }
          }
        }
      }
    }
    return parts;
  };
  const saveLectureToNote = async () => {
    if (!onExportFigures || !docRef.current) return;
    const parts = await buildNoteParts();
    if (parts.length) onExportFigures(parts);
  };

  return (
    <div ref={docRef} className="lecture-doc" style={{ display: 'flex', flexDirection: 'column', gap: 18, maxWidth: 920, margin: '0 auto', padding: '6px 4px 48px' }}>
      <header style={{ borderBottom: '2px solid var(--accent)', paddingBottom: 10 }}>
        <div style={{ fontSize: 11, letterSpacing: 2, color: 'var(--accent)', fontWeight: 800 }}>解题讲义</div>
        <h1 style={{ margin: '5px 0 0', fontSize: 22 }}>{pluginName || '学科分析'}</h1>
      </header>

      {text ? (
        <section>
          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)', marginBottom: 6 }}>题目</div>
          <div className="analysis-question-text" dangerouslySetInnerHTML={{ __html: renderMathText(text) }} />
          {images.length ? (
            <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
              {images.map((image, index) => (
                <img
                  key={`${index}-${image.dataUrl?.slice(-8)}`}
                  src={image.dataUrl}
                  alt={`题目附图 ${index + 1}`}
                  onClick={() => onZoomImage && onZoomImage({ url: image.dataUrl, alt: `题目附图 ${index + 1}` })}
                  style={{ maxWidth: images.length > 1 ? '46%' : '100%', maxHeight: 240, objectFit: 'contain', border: '1px solid var(--line)', borderRadius: 8, cursor: 'zoom-in', background: 'var(--surface-soft)' }}
                />
              ))}
            </div>
          ) : null}
        </section>
      ) : null}

      <section style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)' }}>解题过程</span>
          {multi ? <span style={{ fontSize: 11, color: 'var(--muted)' }}>共 {sections.length} 个小题，按小题分节</span> : null}
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
            {(onExportFigures || onSaveNote) ? (
              <button
                type="button"
                onClick={onExportFigures ? saveLectureToNote : onSaveNote}
                disabled={onExportFigures ? !anyResult : !hasExplanation}
                title={onExportFigures ? '把讲义正文和所有插图按顺序一并记入笔记' : '把这份讲义记入答疑笔记'}
                style={{ padding: '6px 12px', fontSize: 12, fontWeight: 600, borderRadius: 8, border: '1px solid var(--line)', background: 'var(--surface)', color: 'var(--text)', cursor: (onExportFigures ? anyResult : hasExplanation) ? 'pointer' : 'default', opacity: (onExportFigures ? anyResult : hasExplanation) ? 1 : 0.5 }}
              >记入笔记…</button>
            ) : null}
            <button
              type="button"
              onClick={onGenerate}
              disabled={busy || !anyResult}
              style={{ padding: '6px 12px', fontSize: 12, fontWeight: 600, borderRadius: 8, border: '1px solid var(--accent)', background: 'var(--accent)', color: '#fff', cursor: busy || !anyResult ? 'default' : 'pointer', opacity: busy || !anyResult ? 0.55 : 1 }}
            >{busy ? '生成中…' : (hasExplanation ? '重新生成讲义' : '生成图文讲义')}</button>
          </div>
        </div>

        {error ? <div style={{ fontSize: 12, color: 'var(--danger)' }}>{error}</div> : null}

        {!anyResult ? (
          <div style={{ fontSize: 12.5, color: 'var(--muted)', lineHeight: 1.9 }}>
            还没有计算结果。切到「面板」里识别并求解后，这里会自动排成讲义。
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 28 }}>
            {sections.map((section, index) => (
              <div key={index} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {multi ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, borderLeft: '4px solid var(--accent)', paddingLeft: 10, paddingTop: 2, paddingBottom: 2 }}>
                    <span style={{ fontSize: 17, fontWeight: 800 }}>小题 {section.label}</span>
                  </div>
                ) : null}
                {section.result?.ok ? (
                  <CaseSection data={section} onExportFigure={onExportFigure} onAskParagraph={onAskParagraph} />
                ) : (
                  <div style={{ fontSize: 12.5, color: 'var(--danger)' }}>
                    该小题没有算出结果{section.result?.error ? `：${section.result.error}` : '，请回面板检查输入。'}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
