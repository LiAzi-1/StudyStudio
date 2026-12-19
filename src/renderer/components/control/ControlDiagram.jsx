import React, { useEffect, useMemo, useRef, useState } from 'react';
import BlockCanvas from './BlockCanvas.jsx';
import BlockToolbar from './BlockToolbar.jsx';
import ControlParamForm from './ControlParamForm.jsx';
import ControlSummary from './ControlSummary.jsx';
import BodeChart from './BodeChart.jsx';
import NyquistChart from './NyquistChart.jsx';
import RootLocusChart from './RootLocusChart.jsx';
import StepChart from './StepChart.jsx';
import PoleZeroChart from './PoleZeroChart.jsx';
import ControlBlockSvg from './ControlBlockSvg.jsx';
import {
  irToGraph,
  createGraphHistory,
  commitGraphHistory,
  undoGraphHistory,
  redoGraphHistory,
  revertGraphToOriginal,
  graphToIr,
  applyGraphAction,
} from '../../utils/controlGraph.js';
import './controlTheme.css';

const MODE_LABELS = {
  block: '方框图',
  signalFlow: '信号流图',
  bode: '伯德图',
  nyquist: '奈奎斯特图',
  rootLocus: '根轨迹',
  step: '阶跃响应',
  poleZero: '零极点图',
};

// 共用同一 tf 的五个频域/时域图，可在同一道题内自由切换视图（本地重算，零 token）
const CHART_MODE_OPTIONS = [
  { value: 'bode', label: '伯德图' },
  { value: 'nyquist', label: '奈奎斯特图' },
  { value: 'rootLocus', label: '根轨迹' },
  { value: 'step', label: '阶跃响应' },
  { value: 'poleZero', label: '零极点图' },
];

const GRAPH_MODES = ['block', 'signalFlow'];

function signature(graph) {
  if (!graph) return '';
  return JSON.stringify({
    mode: graph.mode,
    nodes: (graph.nodes || [])
      .map((node) => `${node.id}:${node.type}:${node.x}:${node.y}:${node.gain || ''}:${(node.signs || []).join('')}:${node.inputs || ''}`)
      .sort(),
    edges: (graph.edges || []).map((edge) => `${edge.from}->${edge.to}:${edge.toPort}:${edge.id}:${edge.gain}`).sort(),
  });
}

export function ControlUnsupported({ mode }) {
  return (
    <div className="control-diagram">
      <div style={{ padding: 18, border: '1px dashed var(--line)', borderRadius: 10, fontSize: 12, color: 'var(--muted)' }}>
        暂不支持该图形类型{mode ? `：${mode}` : ''}。可用的图形类型：{Object.values(MODE_LABELS).join('、')}。
      </div>
    </div>
  );
}

function BlockPanel({ ir, result, compact, onIrChange, onSolve }) {
  const incoming = useMemo(() => irToGraph(ir), [ir]);
  const [history, setHistory] = useState(() => createGraphHistory(incoming));
  const [appliedSignature, setAppliedSignature] = useState(() => signature(incoming));
  const [editing, setEditing] = useState(!compact);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const ignoreRef = useRef('');
  const lastIncomingRef = useRef(signature(incoming));

  useEffect(() => {
    const nextSignature = signature(incoming);
    if (nextSignature === ignoreRef.current) {
      ignoreRef.current = '';
      lastIncomingRef.current = nextSignature;
      return;
    }
    // 只有父级 IR 真正变化（重新识别）才重置草稿；用户编辑不会改动 incoming
    if (nextSignature === lastIncomingRef.current) return;
    lastIncomingRef.current = nextSignature;
    setHistory(createGraphHistory(incoming));
    setAppliedSignature(nextSignature);
  }, [incoming]);

  const handleChange = (nextGraph) => {
    setHistory((current) => commitGraphHistory(current, nextGraph));
    setMessage('');
  };

  const apply = () => {
    const nextIr = graphToIr(history.present, {
      ...ir,
      kind: 'control',
      mode: history.present.mode,
    });
    const appliedNow = signature(history.present);
    ignoreRef.current = appliedNow;
    setAppliedSignature(appliedNow);
    setEditing(false);
    onIrChange?.(nextIr);
    if (onSolve) {
      setBusy(true);
      Promise.resolve(onSolve(nextIr)).finally(() => setBusy(false));
    }
  };

  const dirty = signature(history.present) !== appliedSignature;

  return (
    <div className="control-diagram" style={{ display: 'grid', gap: 8 }}>
      {!compact ? (
        <BlockToolbar
          editable={editing}
          canUndo={history.past.length > 0}
          canRedo={history.future.length > 0}
          dirty={dirty}
          busy={busy}
          onAdd={(type) => {
            const graph = history.present;
            const count = graph.nodes.length;
            handleChangeDirect({ type: 'addNode', nodeType: type, x: 120 + (count % 5) * 130, y: 140 + Math.floor(count / 5) * 90 });
          }}
          onUndo={() => setHistory((current) => undoGraphHistory(current))}
          onRedo={() => setHistory((current) => redoGraphHistory(current))}
          onApply={apply}
          onReedit={() => setEditing(true)}
          onRevert={() => {
            setHistory((current) => revertGraphToOriginal(current));
            setEditing(true);
          }}
          onFit={() => setMessage('可在画布右下角点「适应」重新居中')}
        />
      ) : null}
      <BlockCanvas
        graph={history.present}
        mode={history.present.mode}
        editable={editing && !compact}
        height={compact ? 260 : 480}
        onChange={handleChange}
        onInvalid={(error) => setMessage(error || '编辑未生效')}
      />
      {message ? <div style={{ fontSize: 11, color: 'var(--muted)' }}>{message}</div> : null}
      {!compact ? <ControlSummary result={result} cacheNote="结构编辑只改草稿，点击「应用修改并重算」后才作为计算输入。" /> : null}
      {/* 交互画布是 ReactFlow（DOM），直接截 SVG 只剩连线；这里额外渲染一份纯 SVG 供「存为笔记图片」导出 */}
      <div
        aria-hidden="true"
        style={{ position: 'fixed', left: -99999, top: 0, width: 1, height: 1, overflow: 'hidden', opacity: 0, pointerEvents: 'none' }}
      >
        <ControlBlockSvg graph={history.present} exportMain />
      </div>
    </div>
  );

  function handleChangeDirect(action) {
    const result = applyGraphAction(history.present, action, { gridSize: history.present.gridSize });
    if (result.ok) handleChange(result.graph);
    else setMessage(result.error || '操作未生效');
  }
}

function ChartPanel({ mode, ir, result, compact, onIrChange, onModeChange }) {
  const diagram = result?.diagram
    ? { ...result.diagram, approx: Boolean(result.approx) }
    : null;
  const chart = (() => {
    if (!diagram) {
      return (
        <div style={{ padding: 18, border: '1px dashed var(--line)', borderRadius: 10, fontSize: 12, color: 'var(--muted)' }}>
          还没有计算结果：先识别题目，或手工输入传递函数后点击「求解」。
        </div>
      );
    }
    if (mode === 'bode') return <BodeChart diagram={diagram} />;
    if (mode === 'nyquist') return <NyquistChart diagram={diagram} />;
    if (mode === 'rootLocus') return <RootLocusChart diagram={diagram} />;
    if (mode === 'step') return <StepChart diagram={diagram} />;
    return <PoleZeroChart diagram={diagram} />;
  })();
  return (
    <div className="control-diagram" style={{ display: 'grid', gap: 10 }}>
      {onModeChange ? (
        <div
          role="tablist"
          aria-label="切换图形类型"
          style={{ display: 'flex', flexWrap: 'wrap', gap: 4, padding: 4, border: '1px solid var(--line)', borderRadius: 10, background: 'var(--surface-soft)', width: 'fit-content' }}
        >
          {CHART_MODE_OPTIONS.map((option) => {
            const active = option.value === mode;
            return (
              <button
                key={option.value}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => { if (!active) onModeChange(option.value); }}
                style={{
                  padding: '5px 12px',
                  borderRadius: 8,
                  border: 'none',
                  cursor: active ? 'default' : 'pointer',
                  fontSize: 12,
                  fontWeight: active ? 600 : 400,
                  color: active ? '#fff' : 'var(--muted)',
                  background: active ? 'var(--accent)' : 'transparent',
                  transition: 'background 120ms, color 120ms',
                }}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      ) : null}
      {chart}
      {!compact ? (
        <>
          <ControlParamForm mode={mode} ir={ir} onChange={(nextIr) => onIrChange?.(nextIr)} />
          <ControlSummary
            result={result}
            onOverrideP={(current) => {
              const input = typeof window !== 'undefined' && typeof window.prompt === 'function'
                ? window.prompt('请输入开环右半平面极点数 P（非负整数）', String(current))
                : null;
              if (input === null) return;
              const parsed = Number(input);
              if (!Number.isInteger(parsed) || parsed < 0) {
                if (typeof window !== 'undefined' && typeof window.alert === 'function') window.alert('P 必须是非负整数');
                return;
              }
              onIrChange?.({ ...ir, pOverride: parsed });
            }}
          />
        </>
      ) : null}
    </div>
  );
}

export default function ControlDiagram({ ir, result, compact = false, editable = false, onIrChange, onSolve, onModeChange }) {
  if (!ir) {
    return <div style={{ padding: 20, fontSize: 12, color: 'var(--muted)' }}>还没有结构化结果：先识别题干或图片。</div>;
  }
  const mode = String(ir.mode || '');
  if (!MODE_LABELS[mode]) return <ControlUnsupported mode={mode} />;
  if (GRAPH_MODES.includes(mode)) {
    return <BlockPanel ir={ir} result={result} compact={compact} onIrChange={onIrChange} onSolve={onSolve} />;
  }
  return <ChartPanel mode={mode} ir={ir} result={result} compact={compact} onIrChange={onIrChange} onModeChange={onModeChange} />;
}