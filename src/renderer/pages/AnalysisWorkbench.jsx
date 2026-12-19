import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AnalysisDiagram, { PhasorDiagramViewer, PhasorFigureLegend } from '../components/AnalysisDiagram.jsx';
import AIMessageContent from '../components/AIMessageContent.jsx';
import { MathText, MathFormula } from '../components/MathText.jsx';
import { renderMathText } from '../components/RichQuestionContent.jsx';
import { getAISettings } from '../store/aiSettings.js';
import { readFileAsBase64, MAX_ASSISTANT_IMAGES } from '../utils/imageInput.js';
import { svgToPngDataUrl } from '../utils/captureSvg.js';
import FigureNoteDialog from '../components/FigureNoteDialog.jsx';
import LectureView, { stripFigureAnchors } from '../components/LectureView.jsx';
import Button from '../components/ui/Button.jsx';

import {
  circuitFromPowerIr,
  normalizeCircuit,
  powerIrFromCircuit,
  diffCircuit,
  mergeRegeneration,
  layoutPowerIr,
  LAYOUT_VERSION,
} from '../../shared/circuit/index.mjs';

/**
 * 学科分析工作台。
 *
 * 流程（与插件机制一致）：
 *   题干/图片 → 模型只做结构化抽取 → 代码校验并画图 → 用户核对/修改 →
 *   代码确定性计算 → 模型只做讲解。
 * 所有数值都来自 `plugins:solve` 的返回，界面不自己算。
 */

const CARD = {
  border: '1px solid var(--line)',
  borderRadius: 12,
  background: 'var(--surface)',
  padding: 14,
};

const INPUT = {
  width: '100%',
  padding: '6px 8px',
  borderRadius: 7,
  border: '1px solid var(--line)',
  background: 'var(--surface-soft)',
  color: 'var(--text)',
  fontSize: 12,
  boxSizing: 'border-box',
};

const ELEMENT_TYPES = [
  { id: 'resistor', label: '电阻' },
  { id: 'voltage_source', label: '电压源' },
  { id: 'current_source', label: '电流源' },
  { id: 'switch', label: '开关' },
  { id: 'capacitor', label: '电容' },
  { id: 'inductor', label: '电感' },
  { id: 'wire', label: '导线' },
];

const POWER_ELEMENT_TYPES = [
  { id: 'generator', label: '发电机' },
  { id: 'transformer2', label: '双绕组变压器' },
  { id: 'transformer3', label: '三绕组变压器' },
  { id: 'autotransformer', label: '自耦变压器' },
  { id: 'line', label: '输电线路' },
  { id: 'load', label: '负荷' },
  { id: 'reactor', label: '电抗器' },
  { id: 'capacitor', label: '电容器' },
];

const POWER_PARAM_FIELDS = {
  generator: [['S', 'S(MVA)'], ['U', 'U(kV)'], ['Xd', 'Xd″']],
  transformer2: [['S', 'S(MVA)'], ['Uk', 'Uk%'], ['ratio', '变比'], ['P0', 'P0(kW)'], ['I0', 'I0%'], ['Pk', 'Pk(kW)']],
  autotransformer: [['S', 'S(MVA)'], ['Uk', 'Uk%'], ['ratio', '变比'], ['P0', 'P0(kW)'], ['I0', 'I0%']],
  transformer3: [['S', 'S(MVA)'], ['uKV', '电压(kV)'], ['Uk12', 'Uk12%'], ['Uk13', 'Uk13%'], ['Uk23', 'Uk23%']],
  line: [['length', '长度(km)'], ['r', 'r(Ω/km)'], ['x', 'x(Ω/km)'], ['b', 'b(S/km)'], ['uKV', '电压(kV)']],
  load: [['P', 'P(MW)'], ['Q', 'Q(Mvar)']],
  reactor: [['X', 'X(Ω)'], ['uKV', '电压(kV)']],
  capacitor: [['B', 'B(S)'], ['uKV', '电压(kV)']],
};

function uniqueId(prefix, list) {
  let index = list.length + 1;
  const ids = new Set((list || []).map((item) => String(item?.id || '')));
  while (ids.has(`${prefix}${index}`)) index += 1;
  return `${prefix}${index}`;
}

function currentSettings() {
  try {
    return getAISettings();
  } catch {
    return {};
  }
}

/** 数据库里的 meta 是 JSON 字符串，渲染前统一成对象 */
function normalizeChatRow(row) {
  if (!row) return null;
  let meta = row.meta;
  if (typeof meta === 'string') {
    try { meta = JSON.parse(meta); } catch { meta = null; }
  }
  return { ...row, content: String(row.content || ''), meta: meta || null };
}

/** 把工作台结果压成一份可回灌 AI 会话的分析记忆 */
function buildAnalysisMemory({ pluginId, pluginName, text, subjectId, questionId, result, explanation = '' }) {
  const steps = (Array.isArray(result?.steps) ? result.steps : [])
    .map((step) => ({
      title: String(step?.title || '').slice(0, 80),
      detail: String(step?.detail || '').slice(0, 600),
      formula: String(step?.formula || '').slice(0, 400),
      value: String(step?.value || '').slice(0, 400),
    }))
    .filter((step) => step.title || step.detail || step.formula || step.value)
    .slice(0, 12);
  const phasors = (Array.isArray(result?.phasors) ? result.phasors : [])
    .map((item) => ({
      label: String(item?.label || '').slice(0, 30),
      magnitude: Number(item?.magnitude),
      unit: String(item?.unit || '').slice(0, 10),
      angle: Number(item?.angle),
    }))
    .filter((item) => item.label && Number.isFinite(item.magnitude))
    .slice(0, 16);
  return {
    pluginId: String(pluginId || ''),
    pluginName: String(pluginName || '').slice(0, 40),
    subjectId: String(subjectId || ''),
    questionId: String(questionId || ''),
    question: String(text || '').trim().slice(0, 4000),
    qualitative: Boolean(result?.qualitative),
    scenarioLabel: String(result?.scenarioLabel || '').slice(0, 120),
    summary: (Array.isArray(result?.summary) ? result.summary : []).map((line) => String(line).slice(0, 300)).slice(0, 12),
    notice: String(result?.notice || '').slice(0, 400),
    explanation: stripFigureAnchors(String(explanation || '')).slice(0, 16000),
    solution: result?.powerSolution ? {
      answer: String(result.powerSolution.answer || '').slice(0, 6000),
      finalIr: result.powerSolution.finalIr || null,
    } : null,
    guides: (Array.isArray(result?.guides) ? result.guides : []).map((guide) => String(guide?.label || '').trim()).filter(Boolean).slice(0, 8),
    steps,
    phasors,
  };
}

/**
 * 把「用户此刻看到的这张图」压成一段文字，随答疑请求送进模型。
 * 图是插件算出来的，模型看不到画面，只能靠这份摘要对齐「这一步 / 这个数」。
 */
function describeDiagram(ir, result, activeEntry) {
  if (!ir || typeof ir !== 'object') return '';
  const lines = [];
  const bases = ir.bases || {};
  if (bases.S) lines.push(`基准容量 S_B = ${bases.S} MVA`);
  const levels = Array.isArray(bases.uKV) ? bases.uKV.filter((v) => Number(v) > 0) : [];
  if (levels.length) lines.push(`电压级：${levels.join(' / ')} kV`);

  if (activeEntry?.step) {
    const step = activeEntry.step;
    lines.push(`当前显示：第 ${activeEntry.index + 1} 步 · ${step.title || ''}（大图已切到这一步）`);
    if (step.value) lines.push(`这一步的结论：${String(step.value).slice(0, 200)}`);
  } else {
    lines.push('当前显示：等效变换后的最终图');
  }

  const nodes = Array.isArray(ir.nodes) ? ir.nodes : [];
  if (nodes.length) {
    lines.push(`节点（${nodes.length} 个）：${nodes
      .map((node) => `${node.label || node.id}${node.voltageKV ? `(${node.voltageKV}kV)` : ''}`)
      .slice(0, 24)
      .join('、')}`);
  }

  const elements = Array.isArray(ir.elements) ? ir.elements : [];
  if (elements.length) {
    lines.push(`元件（${elements.length} 个）：`);
    elements.slice(0, 20).forEach((element) => {
      const params = element?.params && typeof element.params === 'object'
        ? Object.entries(element.params)
          .filter(([, value]) => value !== null && value !== undefined && value !== '' && typeof value !== 'object')
          .slice(0, 6)
          .map(([key, value]) => `${key}=${String(value).slice(0, 24)}`)
          .join(', ')
        : '';
      const label = element?.label ? ` ${element.label}` : '';
      lines.push(`- ${element?.type || 'element'}${label}${element?.from ? ` ${element.from}→${element.to}` : ''}${params ? ` [${params}]` : ''}`);
    });
  }

  if (result?.powerSolution?.answer) {
    lines.push(`已给出的答案（摘要）：${String(result.powerSolution.answer).replace(/\s+/g, ' ').slice(0, 300)}`);
  }
  return lines.join('\n').slice(0, 3500);
}

/**
 * 把一道题（或一个小题）里可插入讲义的图，按 LectureView 的锚点命名约定交给 explain。
 * prefix 为空是单题（s0 / final）；多小题用 c0 / c1 之类前缀，避免各小题锚点串号。
 */
function figureRefs(ir, result, prefix = '') {
  const figures = [];
  (Array.isArray(result?.steps) ? result.steps : []).forEach((step, index) => {
    if (step?.diagram) figures.push({ id: `${prefix}s${index}`, title: `第 ${index + 1} 步图：${step.title || ''}` });
  });
  figures.push({ id: `${prefix}final`, title: ir?.kind === 'phasor' ? '最终相量图' : '最终等值电路' });
  return figures;
}

/** 读取上次停留的视图偏好（按会话+题目），返回 'lecture' | 'panel' | '' */
function readStoredAnalysisView(key) {
  if (!key) return '';
  try {
    const saved = JSON.parse(localStorage.getItem(key) || 'null');
    const mode = saved?.viewMode;
    return mode === 'lecture' || mode === 'panel' ? mode : '';
  } catch { return ''; }
}

/** 题干+图片的稳定指纹，用于「没有 questionId 的临时题」也能生成稳定的缓存键 */
function seedFingerprint(seed) {
  const text = String(seed?.text || '');
  const imgs = (Array.isArray(seed?.images) ? seed.images : [])
    .map((im) => String(im?.base64 || im?.dataUrl || '').slice(-64))
    .join('|');
  const str = `${text}\u0001${imgs}`;
  let h = 5381;
  for (let i = 0; i < str.length; i += 1) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/**
 * 解析缓存键：优先用题目 id；没有 questionId 的临时题（如从答疑直接打开的独立工作台），
 * 用「会话 id + 题干/图片指纹」合成稳定键，这样重开同一条对话里的同一道题能命中缓存、
 * 不再重新识图，也不会丢掉上次生成的图文讲义。
 */
function resolveCacheId(seed) {
  const qid = String(seed?.questionId || '').trim();
  if (qid) return qid;
  const sid = String(seed?.sessionId || '').trim();
  if (!sid) return '';
  const hasText = Boolean(String(seed?.text || '').trim());
  const hasImgs = (Array.isArray(seed?.images) ? seed.images : []).length > 0;
  if (!hasText && !hasImgs) return '';
  return `sess:${sid}:${seedFingerprint(seed)}`;
}

export default function AnalysisWorkbench({ pluginId, seed, onBack, onOpenSettings, onAskInChat, backLabel = '← 返回', chatDefaultOpen = null, classification = null, onReclassify = null }) {
  const [plugin, setPlugin] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [text, setText] = useState(seed?.text || '');
  // 从答疑带入的图只有 base64/mimeType，这里补出 dataUrl，否则题目卡片显示不出图
  const [images, setImages] = useState(() => (Array.isArray(seed?.images) ? seed.images : []).map((image) => ({
    ...image,
    dataUrl: image?.dataUrl
      || (image?.base64 ? `data:${image.mimeType || 'image/png'};base64,${image.base64}` : ''),
  })));
  const [zoomImage, setZoomImage] = useState(null);
  const [figureDraft, setFigureDraft] = useState(null);
  const [ir, setIr] = useState(null);
  const [result, setResult] = useState(null);
  const [activeStep, setActiveStep] = useState(null);
  const [syncState, setSyncState] = useState('');
  const [explanation, setExplanation] = useState('');
  const [explainError, setExplainError] = useState('');
  // 多小题：逐题求解的结果与各自的讲义（与单题 result / explanation 并存，单题时为空）
  const [caseResults, setCaseResults] = useState(null);
  const [caseExplanations, setCaseExplanations] = useState(null);
  // 视图：面板（结构化分区） / 讲义（竖向图文文档流）。
  // 初始进面板（识别/歧义/电力系统还原都要在这里做）；求解成功后再自动切到讲义。
  const [viewMode, setViewMode] = useState('panel');
  // 是否用户手动切换过视图：只有用户点过才写记忆，避免一进来就把默认值写进去
  const viewTouchedRef = useRef(false);
  // 停留界面记忆：记住上次所在视图（面板/讲义），按「会话+题目」区分，重开时恢复
  const uiMemoryKey = useMemo(() => {
    const sid = String(seed?.sessionId || '').trim();
    const qid = String(seed?.questionId || '').trim();
    return (sid || qid) ? `openexam_analysis_ui:${sid}:${qid}` : '';
  }, [seed?.sessionId, seed?.questionId]);
  // 缓存键：有 questionId 用它；临时题用「会话+题干指纹」合成，重开也能命中缓存
  const cacheId = useMemo(() => resolveCacheId(seed), [seed]);
  useEffect(() => {
    if (!uiMemoryKey) return;
    const stored = readStoredAnalysisView(uiMemoryKey);
    if (stored) setViewMode(stored);
  }, [uiMemoryKey]);
  useEffect(() => {
    if (!uiMemoryKey || !viewTouchedRef.current) return;
    try {
      const prev = JSON.parse(localStorage.getItem(uiMemoryKey) || '{}') || {};
      localStorage.setItem(uiMemoryKey, JSON.stringify({ ...prev, viewMode }));
    } catch { /* 存不了就忽略 */ }
  }, [viewMode, uiMemoryKey]);
  const [error, setError] = useState('');
  const [warning, setWarning] = useState('');
  const [raw, setRaw] = useState('');
  const [busy, setBusy] = useState('');
  const [dirty, setDirty] = useState(false);
  // 电力系统两阶段流程：restore（还原原图）→ locked（用户确认）→ transformed（等量变换）
  const [phase, setPhase] = useState('restore');
  const [originalIr, setOriginalIr] = useState(null);
  const [transformOptions, setTransformOptions] = useState({ SB: 100, mode: 'approx', representation: 'single' });
  const [clarify, setClarify] = useState({});
  const [extraClarify, setExtraClarify] = useState('');
  const [mergeConflicts, setMergeConflicts] = useState([]);
  const [cacheNote, setCacheNote] = useState('');
  // 定性题滑块：当前倍数与对应求解结果（不覆盖主结果，避免换步/缓存被滑块污染）
  const [sweepValue, setSweepValue] = useState(null);
  const [sweepResult, setSweepResult] = useState(null);
  const [assistHistory, setAssistHistory] = useState([]);
  const [assistBusy, setAssistBusy] = useState(false);
  const [assistError, setAssistError] = useState('');
  // 与 AI 助教共享同一会话的答疑：直接读写 seed.sessionId 的消息流
  const [sessionId, setSessionId] = useState(String(seed?.sessionId || ''));
  const [chatMessages, setChatMessages] = useState([]);
  const [chatInput, setChatInput] = useState('');
  const [chatStream, setChatStream] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const [chatError, setChatError] = useState('');
  // 答案正文可能很长：默认只露出前几行，避免把下面的计算步骤顶出屏幕
  const [answerOpen, setAnswerOpen] = useState(true);
  const [chatWide, setChatWide] = useState(() => {
    try { return localStorage.getItem('openexam_analysis_chat_wide') === '1'; } catch { return false; }
  });
  // 答疑做成右下角浮窗：展开时也不铺满解题区，最小化只留一个按钮
  const [chatOpen, setChatOpen] = useState(() => {
    // 独立分析窗口里答疑默认收起：那边主打看图，提问交给主窗口的 AI 助教
    if (chatDefaultOpen === false) return false;
    if (chatDefaultOpen === true) return true;
    try {
      const saved = localStorage.getItem('openexam_analysis_chat_open');
      if (saved != null) return saved !== '0';
    } catch { /* 忽略 */ }
    // 窗口太窄时默认收起，先保证电路图和步骤完整可见
    return typeof window !== 'undefined' ? window.innerWidth >= 1240 : true;
  });
  useEffect(() => {
    // 独立窗口的偏好不写回全局，免得把主窗口内嵌版也带成「收起」
    if (chatDefaultOpen !== null) return;
    try {
      localStorage.setItem('openexam_analysis_chat_open', chatOpen ? '1' : '0');
      localStorage.setItem('openexam_analysis_chat_wide', chatWide ? '1' : '0');
    } catch { /* 忽略 */ }
  }, [chatOpen, chatWide, chatDefaultOpen]);
  const chatReqRef = useRef('');
  const chatStreamRef = useRef('');
  const chatSessionRef = useRef(String(seed?.sessionId || ''));
  const chatListRef = useRef(null);
  const chatStickRef = useRef(true);
  // 每次渲染刷新「当前看到的图」摘要，答疑时随手取用（避免 useCallback 依赖整张 IR）
  const diagramContextRef = useRef('');
  // AI 答疑补充到图上的相量 / 轨迹
  const [aiOverlay, setAiOverlay] = useState(null);
  // 跨插件视图：本学科其它「已启用的解题工作台插件」
  const [switchPlugins, setSwitchPlugins] = useState([]);
  const fileRef = useRef(null);
  const autoRan = useRef(false);
  const textRef = useRef(text);
  const explanationRef = useRef('');
  const originalIrRef = useRef(null);
  const irRef = useRef(null);
  const aiBaseCircuitRef = useRef(null);
  const pluginNameRef = useRef('');
  const sweepTimer = useRef(null);
  const sweepReq = useRef(0);
  const diagramCardRef = useRef(null);

  useEffect(() => { textRef.current = text; }, [text]);
  useEffect(() => { explanationRef.current = explanation; }, [explanation]);
  useEffect(() => { originalIrRef.current = originalIr; }, [originalIr]);
  useEffect(() => { irRef.current = ir; }, [ir]);
  useEffect(() => { pluginNameRef.current = plugin?.name || ''; }, [plugin?.name]);
  useEffect(() => { setActiveStep(null); }, [result]);
  // 全新结果（含缓存载入）把滑块复位到额定点，并清掉上一张图上的答疑补充
  useEffect(() => {
    setSweepResult(null);
    setSweepValue(result?.slider ? Number(result.slider.value ?? 1) : null);
    setAiOverlay(null);
    setAssistHistory([]);
  }, [result]);
  useEffect(() => () => { if (sweepTimer.current) clearTimeout(sweepTimer.current); }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const detail = await window.openexam.plugins.detail(pluginId);
        if (!alive) return;
        if (!detail?.success) {
          setLoadError(detail?.error || '插件不存在');
          return;
        }
        setPlugin(detail.plugin);
      } catch (err) {
        if (alive) setLoadError(err?.message || String(err));
      }
    })();
    return () => { alive = false; };
  }, [pluginId]);

  // 跨插件视图：列出本学科其它「已启用的解题工作台插件」，用于同一道题换插件再看一遍
  useEffect(() => {
    let alive = true;
    (async () => {
      const subjectId = String(seed?.subjectId || '').trim();
      const api = window.openexam?.plugins;
      if (!subjectId || !api?.forSubject) { setSwitchPlugins([]); return; }
      try {
        const res = await api.forSubject(subjectId);
        const list = (res?.plugins || [])
          .filter((p) => {
            const modes = Array.isArray(p?.entry?.modes) ? p.entry.modes : [(p?.kind || 'analysis') === 'practice' ? 'tab' : 'workbench'];
            return modes.includes('workbench') && (p?.engines || []).length && p?.enabled !== false;
          })
          .map((p) => ({ id: p.id, name: p.name || p.id }));
        if (alive) setSwitchPlugins(list);
      } catch {
        if (alive) setSwitchPlugins([]);
      }
    })();
    return () => { alive = false; };
  }, [seed?.subjectId]);

  // 可选视图插件：当前插件 + 本学科其它工作台插件 + 判题候选（去重）
  const viewPluginOptions = useMemo(() => {
    const map = new Map();
    const push = (id, name) => {
      const key = String(id || '').trim();
      if (key && !map.has(key)) map.set(key, name || key);
    };
    push(pluginId, plugin?.name);
    (switchPlugins || []).forEach((item) => push(item.id, item.name));
    (Array.isArray(classification?.candidates) ? classification.candidates : []).forEach((candidate) => push(candidate.pluginId, candidate.name));
    return Array.from(map, ([id, name]) => ({ id, name }));
  }, [pluginId, plugin?.name, switchPlugins, classification]);

  /** 求解成功后立即把结果并入发起会话；不依赖后续渲染或用户继续聊天 */
  const persistSessionAnalysis = useCallback((resultValue, irValue, explanationValue = explanationRef.current) => {
    const sessionId = String(seed?.sessionId || '').trim();
    if (!sessionId || !resultValue?.ok) {
      setSyncState('');
      return;
    }
    const save = window.openexam?.aiChat?.saveSessionAnalysis;
    if (!save) {
      setSyncState('');
      return;
    }
    setSyncState('syncing');
    const analysis = buildAnalysisMemory({
      pluginId,
      pluginName: pluginNameRef.current,
      text: textRef.current,
      subjectId: seed?.subjectId,
      questionId: seed?.questionId,
      result: resultValue,
      explanation: explanationValue,
    });
    Promise.resolve(save({ sessionId, analysis }))
      .then((res) => setSyncState(res?.success ? 'ok' : 'error'))
      .catch(() => setSyncState('error'));
  }, [pluginId, seed]);

  /**
   * 题目级记忆：识别成功就写入缓存，不等用户求解。
   * 这样同一道题重开工作台时直接还原原图 / 变换结果 / 讲解，一分 token 都不再花。
   */
  const writeQuestionCache = useCallback((irValue, resultValue, explanationValue = explanationRef.current, skipSession = false) => {
    const questionId = cacheId;
    if (!questionId || !irValue) return;
    const analysis = buildAnalysisMemory({
      pluginId,
      pluginName: pluginNameRef.current,
      text: textRef.current,
      subjectId: seed?.subjectId,
      questionId,
      result: resultValue,
      explanation: explanationValue,
    });
    if (resultValue?.mathSchemaVersion) analysis.mathSchemaVersion = resultValue.mathSchemaVersion;
    Promise.resolve(window.openexam?.analysis?.saveCache?.({
      questionId,
      pluginId,
      subjectId: seed?.subjectId || '',
      sessionId: seed?.sessionId || '',
      analysis,
      ir: irValue.kind === 'powerSystem' && irValue.phase === 'original' ? irValue : (originalIrRef.current || irValue),
      result: resultValue,
    })).catch(() => {});
    if (!skipSession && resultValue?.ok) persistSessionAnalysis(resultValue, irValue, explanationValue);
  }, [pluginId, seed, persistSessionAnalysis, cacheId]);

  /**
   * 多小题缓存：只存 IR + 各小题讲义（轻量、体积小），不存带图点的整份结果。
   * 重开时用 IR 本地重算（免费、免 token）即可重建图表；讲解从缓存直接还原。
   * explanations 传 null 表示保留缓存里已有的讲解（识别/重算时不要清掉上次生成过的）。
   */
  const writeMultiCaseCache = useCallback(async (irValue, explanations) => {
    const questionId = cacheId;
    if (!questionId || !irValue) return;
    const cases = Array.isArray(irValue.cases) ? irValue.cases : [];
    if (cases.length < 2) return;
    let caseExplanations = Array.isArray(explanations) ? explanations.map((item) => String(item || '')) : null;
    if (caseExplanations === null) {
      try {
        const cached = await window.openexam?.analysis?.getCache?.({ questionId, pluginId });
        const prev = cached?.cache?.analysis?.caseExplanations;
        caseExplanations = Array.isArray(prev) ? prev.map((item) => String(item || '')) : [];
      } catch { caseExplanations = []; }
    }
    const caseLabels = cases.map((item, index) => String(item?.label || `(${index + 1})`));
    const analysis = {
      pluginId,
      pluginName: pluginNameRef.current,
      subjectId: seed?.subjectId || '',
      questionId,
      question: String(textRef.current || '').slice(0, 4000),
      multiCase: true,
      caseLabels,
      caseExplanations,
    };
    Promise.resolve(window.openexam?.analysis?.saveCache?.({
      questionId,
      pluginId,
      subjectId: seed?.subjectId || '',
      sessionId: seed?.sessionId || '',
      analysis,
      ir: irValue,
      result: { ok: true, multiCase: true, caseLabels },
    })).catch(() => {});
  }, [pluginId, seed, cacheId]);

  const solve = useCallback(async (nextIr, options = {}) => {
    if (!nextIr) return null;
    setBusy('solve');
    setError('');
    try {
      const cases = Array.isArray(nextIr.cases) ? nextIr.cases : [];
      if (cases.length > 1) {
        // 多小题：逐个用各自的 tf / mode 求解，讲义按小题分节汇总。
        const solved = [];
        for (let i = 0; i < cases.length; i += 1) {
          const current = cases[i];
          const caseIr = { ...nextIr, mode: current.mode || nextIr.mode, tf: current.tf, cases: undefined };
          // eslint-disable-next-line no-await-in-loop
          const res = await window.openexam.plugins.solve({ pluginId, ir: caseIr, ignoreAmbiguities: Boolean(options.ignoreAmbiguities) });
          solved.push({
            label: current.label || `(${i + 1})`,
            ir: caseIr,
            result: res?.success ? res.result : null,
            error: res?.success ? '' : (res?.error || '计算失败'),
          });
        }
        setCaseResults(solved);
        setCaseExplanations(null);
        if (!solved.some((item) => item.result?.ok)) setError(solved[0]?.error || '计算失败');
        const firstOk = solved.find((item) => item.result?.ok) || solved[0];
        setResult(firstOk?.result || null);
        setDirty(false);
        // 多小题结果结构特殊，这里不直接写缓存；由 extract / explain 调 writeMultiCaseCache 存「IR + 讲解」的轻量缓存。
        return firstOk?.result || null;
      }
      setCaseResults(null);
      setCaseExplanations(null);
      const res = await window.openexam.plugins.solve({ pluginId, ir: nextIr, ignoreAmbiguities: Boolean(options.ignoreAmbiguities) });
      if (!res?.success) {
        setError(res?.error || '计算失败');
        setResult(null);
        return null;
      }
      setResult(res.result);
      setDirty(false);
      // 求解成功即绑定会话 + 按题目落缓存：
      // 即使用户不再回对话继续聊天，这道题也已经记录；同一道题再打开时直接复用
      // viewOnly（同插件视图切换）只重算当前视图，不改写缓存 / 不重复同步会话。
      if (res.result?.ok && !options.viewOnly) writeQuestionCache(nextIr, res.result);
      if (options.explain) {
        // 不做自动讲解：讲解是一次额外模型调用，由用户决定
      }
      return res.result;
    } finally {
      setBusy('');
    }
  }, [writeQuestionCache, pluginId]);

  const extract = useCallback(async (clarifyText = '') => {
    const merged = [text, clarifyText].filter(Boolean).join('\n\n');
    setBusy('extract');
    setError('');
    setWarning('');
    setRaw('');
    setExplanation('');
    setExplainError('');
    try {
      const res = await window.openexam.plugins.extract({
        pluginId,
        text: merged,
        images: images.map(({ base64, mimeType }) => ({ base64, mimeType })),
        settings: currentSettings(),
      });
      if (!res?.success) {
        setError(res?.error || '识别失败');
        setRaw(res?.raw || '');
        return;
      }
      setWarning(res.warning || '');
      setRaw(res.raw || '');
      setResult(null);
      setDirty(false);

      let nextIr = res.ir;
      const aiCircuit = nextIr?.circuit
        ? normalizeCircuit(nextIr.circuit).circuit
        : (nextIr?.kind === 'powerSystem' ? circuitFromPowerIr(nextIr) : null);
      if (nextIr?.kind === 'powerSystem' && aiCircuit) {
        // AI 再生成：绝不整图静默替换。以稳定 id 为键把用户调整做成补丁合进去。
        const previousCircuit = irRef.current?.circuit
          || (irRef.current?.kind === 'powerSystem' ? circuitFromPowerIr(irRef.current) : null);
        if (aiBaseCircuitRef.current && previousCircuit) {
          const patch = diffCircuit(aiBaseCircuitRef.current, previousCircuit);
          const merged = mergeRegeneration({ aiCircuit, patch, previousCircuit });
          if (merged.ok) {
            nextIr = powerIrFromCircuit(merged.circuit, nextIr);
            setMergeConflicts(merged.conflicts || []);
            if (merged.conflicts?.length) {
              setWarning((prev) => [prev, `AI 再生成与您的修改冲突 ${merged.conflicts.length} 处（${merged.conflicts.map((c) => c.id).join('、')}），已保留您的版本，请在下方确认。`].filter(Boolean).join(' '));
            }
          }
        } else {
          setMergeConflicts([]);
        }
        aiBaseCircuitRef.current = aiCircuit;
      }
      setIr(nextIr);

      // 识别一成功就落盘：重开这道题时直接读原图，不再消耗一次读图 token。
      if (nextIr?.kind === 'powerSystem') {
        writeQuestionCache(nextIr, { ok: true, phase: 'original', summary: [], steps: [] });
      }
      if (nextIr?.kind === 'powerSystem') {
        // 首轮只还原原题图：不调用 solve，也不做任何等量变换
        setOriginalIr(nextIr);
        setPhase('restore');
        if (Array.isArray(nextIr.ambiguities) && nextIr.ambiguities.length) {
          setWarning((prev) => [prev, `已识别 ${nextIr.elements?.length || 0} 个元件；有 ${nextIr.ambiguities.length} 处读图歧义，请在画布与表格中核对后再确认原图。`].filter(Boolean).join(' '));
        }
        return;
      }
      setPhase('transformed');
      const solvedResult = await solve(nextIr, { ignoreAmbiguities: false });
      // 求解成功即默认打开讲义视图（更符合「拿来看懂这道题」的诉求）；
      // 有歧义算不出结果时仍留在面板，方便先处理问题。
      // 求解成功即默认打开讲义视图（更符合「拿来看懂这道题」的诉求）；
      // 多小题的图只在讲义里展示（面板只有汇总），所以多小题一律切讲义；有歧义算不出结果时仍留面板。
      const multiNow = Array.isArray(nextIr?.cases) && nextIr.cases.length > 1;
      if (solvedResult?.ok && (multiNow || !readStoredAnalysisView(uiMemoryKey))) setViewMode('lecture');
      // 多小题：落轻量缓存（IR + 各小题讲义），下次重开不必重新识图、也不必重新花 token
      if (Array.isArray(nextIr?.cases) && nextIr.cases.length > 1) writeMultiCaseCache(nextIr, null);
    } finally {
      setBusy('');
    }
  }, [pluginId, text, images, solve, writeQuestionCache, writeMultiCaseCache, uiMemoryKey]);

  /** 画布 / 表格改图后回写 IR（只在还原阶段可编辑） */
  const handleIrChange = useCallback((next) => {
    if (!next) return;
    if (next.kind !== 'control' && phase !== 'restore') return;
    setIr(next);
    setDirty(true);
    if (next.kind === 'powerSystem') {
      writeQuestionCache({ ...next, phase: 'original' }, { ok: true, phase: 'original', summary: [], steps: [] }, undefined, true);
    }
  }, [phase, writeQuestionCache]);

  /**
   * 同插件视图切换：控制类五个频域/时域图（伯德/奈氏/根轨迹/阶跃/零极点）共用同一 tf，
   * 切换只需改 ir.mode 并本地重算，零 token。只改当前视图、不改写缓存，
   * 保证缓存里「识别时的模式 + 结果」始终一致，避免重开时图与模式对不上。
   */
  const switchControlMode = useCallback((nextMode) => {
    if (!ir || ir.kind !== 'control' || !ir.tf || !nextMode) return;
    if (String(nextMode) === String(ir.mode)) return;
    const nextIr = { ...ir, mode: nextMode };
    setIr(nextIr);
    solve(nextIr, { viewOnly: true });
  }, [ir, solve]);

  /** 用户确认原题图无误：锁定原件，之后才能做等量变换 */
  const confirmOriginal = useCallback(() => {
    if (!ir || ir.kind !== 'powerSystem') return;
    const locked = { ...ir, phase: 'locked' };
    setOriginalIr(ir);
    setIr(locked);
    setPhase('locked');
    setDirty(false);
    setError('');
    writeQuestionCache({ ...locked, phase: 'original' }, { ok: true, phase: 'original', summary: [], steps: [] }, undefined, true);
  }, [ir, writeQuestionCache]);

  const backToRestore = useCallback(() => {
    if (!originalIr) return;
    setIr({ ...originalIr, phase: 'original' });
    setPhase('restore');
    setResult(null);
    setError('');
  }, [originalIr]);

  /** 确认后执行等量变换：数值全部来自主进程的纯函数 */
  const runTransform = useCallback(async () => {
    if (!ir || ir.kind !== 'powerSystem') return;
    setBusy('transform');
    setError('');
    try {
      const res = await window.openexam.plugins.transform({
        pluginId,
        ir: { ...ir, phase: 'locked' },
        options: transformOptions,
      });
      if (!res?.success) {
        setError(res?.error || '等量变换失败');
        return;
      }
      const out = res.result;
      setIr(out.transformedIr);
      setResult(out);
      setPhase('transformed');
      setDirty(false);
      writeQuestionCache(originalIr || ir, out);
    } finally {
      setBusy('');
    }
  }, [ir, pluginId, transformOptions, writeQuestionCache, originalIr]);

  /** 用户确认原图后：AI 按题目要求做等效变换并解题（本地数值作为约束） */
  const runPowerSolution = useCallback(async () => {
    if (!ir || ir.kind !== 'powerSystem') return;
    setBusy('solution');
    setError('');
    try {
      const res = await window.openexam.plugins.solvePower({
        pluginId,
        ir: { ...ir, phase: 'locked' },
        question: text,
        options: transformOptions,
        settings: currentSettings(),
      });
      if (!res?.success) {
        setError(res?.error || 'AI 解题失败');
        return;
      }
      const out = res.result;
      setIr(out.transformedIr || ir);
      setResult(out);
      setPhase('transformed');
      setDirty(false);
      writeQuestionCache(originalIr || ir, out);
    } finally {
      setBusy('');
    }
  }, [ir, pluginId, text, transformOptions, writeQuestionCache, originalIr]);

  // 从答疑带入题目时自动跑一次；同一道题已经分析过则直接载入缓存，不再读题
  useEffect(() => {
    if (autoRan.current) return;
    if (!plugin) return;
    if (!(seed?.text || (seed?.images || []).length)) return;
    autoRan.current = true;
    const questionId = cacheId;
    if (!questionId) {
      extract();
      return undefined;
    }
    let alive = true;
    (async () => {
      try {
        const cached = await window.openexam?.analysis?.getCache?.({ questionId, pluginId });
        // 旧版电路题缓存（circuit/one-line）不能复用：它绕过了新的「先还原原图、确认后再变换」流程。
        const supportsPower = pluginId === 'electrical-analysis'
          || pluginId === 'circuit-diagram'
          || Boolean(plugin?.engines?.includes?.('powerSystem'));
        const reusable = cached?.success && cached.cache?.result?.ok && cached.cache?.ir
          && (!supportsPower || cached.cache.ir?.kind === 'powerSystem');
        if (alive && reusable) {
          const cache = cached.cache;
          const currentVersion = Number(cached.currentAnalysisVersion);
          const expectedMathSchemaVersion = Number(plugin?.dataSchemaVersion || 0);
          const mathStale = pluginId === 'math-diagram' && expectedMathSchemaVersion > 0
            && Number(cache.result?.mathSchemaVersion ?? 0) !== expectedMathSchemaVersion;
          const cacheStale = (Number.isFinite(currentVersion)
            && Number(cache.analysisVersion ?? 0) !== currentVersion) || mathStale;
          // 只完成识别、还没确认变换的题：直接还原原图，让用户接着校对，不重新读图。
          const onlyOriginal = cache.result?.phase === 'original';
          // 旧缓存里坐标是模型给的错值（母线竖放、元件飘在导线外），
          // 载入时按拓扑重排一遍；新缓存（layoutVersion=2）已经排好，保持用户手动调整。
          const migrate = (raw) => {
            if (raw?.kind !== 'powerSystem') return raw;
            if (raw.layoutVersion === LAYOUT_VERSION) {
              // 已按新规则排过：原图保留用户拖过的位置与手动折点；
              // 变换图的元件参数变了，电路投影必须重算。
              return (raw.phase === 'transformed' || !raw.circuit)
                ? { ...raw, circuit: circuitFromPowerIr(raw) }
                : raw;
            }
            const laid = layoutPowerIr(raw);
            return { ...laid, circuit: circuitFromPowerIr(laid) };
          };
          const cachedOriginal = migrate(cache.ir);
          const transformed = cache.result?.transformedIr;
          // 等值电路算法升级（近似计算按平均额定电压、元件改用等值电路符号）后，
          // 旧缓存的变换图参数已不可用：退回原图状态，让用户用「仅本地基准换算」
          // 一键刷新，不必重新识图、也不必重新花 token 解题。
          const staleTransform = !onlyOriginal && Boolean(transformed)
            && !transformed.equivalentSymbols;
          const keepOriginalOnly = onlyOriginal || staleTransform;
          const cachedIr = keepOriginalOnly ? cachedOriginal : (migrate(transformed) || cachedOriginal);
          // 相量 / 控制 / 电路等非电力系统缓存：算法版本升级后，直接用原识别 IR 在本机免费重算，
          // 避免打开时仍显示旧版本的图（用户会误以为没修好）。重算不重新识图、不花模型 token。
          if (cacheStale && !keepOriginalOnly && cachedIr && cachedIr.kind !== 'powerSystem') {
            setIr(cachedIr);
            setOriginalIr(null);
            setDirty(false);
            await solve(cachedIr);
            setExplanation(String(cache.analysis?.explanation || ''));
            setCacheNote('计算规则已更新：已用原识别结果在本机重新计算（未重新识图、未花模型 token）。');
            if (!readStoredAnalysisView(uiMemoryKey)) setViewMode('lecture');
            return;
          }
          setIr(cachedIr);
          if (cachedOriginal?.kind === 'powerSystem') {
            aiBaseCircuitRef.current = cachedOriginal.circuit
              ? normalizeCircuit(cachedOriginal.circuit).circuit
              : circuitFromPowerIr(cachedOriginal);
          }
          // 多小题缓存：只存了 IR + 各小题讲解；这里用 IR 本地重算还原图表（免费），讲解直接恢复。
          // 这样重开既不重新识图、也不再花 token，且能直接看到上次生成过的图文讲义。
          if (cache.result?.multiCase) {
            setDirty(false);
            await solve(cachedIr);
            setCaseExplanations(Array.isArray(cache.analysis?.caseExplanations) ? cache.analysis.caseExplanations : null);
            setExplanation('');
            setCacheNote(`已载入这道题上次的分析（本地重算，未重新识图、未花模型 token）。`);
            setViewMode('lecture');
            return;
          }
          setResult(keepOriginalOnly ? null : cache.result);
          setOriginalIr(cachedOriginal?.kind === 'powerSystem' ? cachedOriginal : null);
          setPhase(keepOriginalOnly ? (onlyOriginal ? 'restore' : 'locked') : 'transformed');
          setDirty(false);
          if (cacheStale && !keepOriginalOnly) setDirty(true);
          setExplanation(String(cache.analysis?.explanation || ''));
          setCacheNote(onlyOriginal
            ? `已载入这道题上次识别的原图（${String(cache.updatedAt || '').slice(0, 19)}），没有重新读图，可直接校对并确认。`
            : staleTransform
              ? `等值电路算法已更新（近似计算改按平均额定电压，发电机/变压器改用等值电路符号），旧等值图已作废。原图已载入，点「仅本地基准换算」即可刷新，不需要重新识图。`
              : cacheStale
                ? `已载入这道题上次的分析（${String(cache.updatedAt || '').slice(0, 19)}），但计算规则已更新，请点「重新计算」刷新结果。`
                : `已载入这道题上次的分析（${String(cache.updatedAt || '').slice(0, 19)}），没有重新读题，也没有重新求解。`);
          if (!keepOriginalOnly) persistSessionAnalysis(cache.result, cache.ir, cache.analysis?.explanation || '');
          // 非电力系统的缓存分析直接以讲义呈现（用户没手动选过视图记忆时）
          if (!keepOriginalOnly && cachedIr?.kind !== 'powerSystem' && cache.result?.ok && !readStoredAnalysisView(uiMemoryKey)) setViewMode('lecture');
          return;
        }
      } catch { /* 缓存不可用就按正常流程识别 */ }
      if (alive) await extract();
    })();
    return () => { alive = false; };
  }, [plugin, seed, extract, persistSessionAnalysis, pluginId, solve, uiMemoryKey, cacheId]);

  const addImages = useCallback(async (files) => {
    const list = Array.from(files || []).slice(0, MAX_ASSISTANT_IMAGES);
    const next = [];
    for (const file of list) {
      try {
        const { base64, mimeType } = await readFileAsBase64(file);
        if (base64) next.push({ base64, mimeType, dataUrl: `data:${mimeType};base64,${base64}` });
      } catch (err) {
        setWarning(err?.message || String(err));
      }
    }
    if (next.length) setImages((prev) => [...prev, ...next].slice(0, MAX_ASSISTANT_IMAGES));
  }, []);

  const explain = useCallback(async (options = {}) => {
    if (!ir || !result) return;
    setBusy('explain');
    setExplainError('');
    try {
      // 多小题：逐个小题单独生成讲义，前端按小题分节汇总
      const multi = Array.isArray(caseResults) && caseResults.length > 1;
      if (multi) {
        const texts = [];
        for (let i = 0; i < caseResults.length; i += 1) {
          const item = caseResults[i];
          if (!item?.result?.ok) { texts.push(''); continue; }
          const figures = options.withFigures ? figureRefs(item.ir, item.result, `c${i}`) : [];
          const caseQuestion = `${text}\n\n【本题共 ${caseResults.length} 个小题，现在讲解第 ${i + 1} 小题 ${item.label}】`;
          // eslint-disable-next-line no-await-in-loop
          const res = await window.openexam.plugins.explain({
            pluginId,
            ir: item.ir,
            result: item.result,
            question: caseQuestion,
            settings: currentSettings(),
            figures,
            subjectId: seed?.subjectId || '',
          });
          texts.push(res?.success ? (res.text || '') : '');
        }
        setCaseExplanations(texts);
        if (!texts.some(Boolean)) setExplainError('讲解生成失败');
        else writeMultiCaseCache(ir, texts);
        return;
      }
      // 讲义模式：把可用的步骤图 / 最终图交给模型，让它用 [[fig:id]] 锚点按讲解顺序插图
      const figures = options.withFigures ? figureRefs(ir, result, '') : [];
      const res = await window.openexam.plugins.explain({
        pluginId,
        ir,
        result,
        question: text,
        settings: currentSettings(),
        figures,
        subjectId: seed?.subjectId || '',
      });
      if (!res?.success) {
        setExplainError(res?.error || '讲解生成失败');
        return;
      }
      const textOut = res.text || '';
      setExplanation(textOut);
      writeQuestionCache(originalIr || ir, result, textOut);
    } finally {
      setBusy('');
    }
  }, [pluginId, ir, result, text, writeQuestionCache, originalIr, caseResults, writeMultiCaseCache, seed?.subjectId]);

  /** 拖动滑块：用当前倍数重算一张示意相量图（不覆盖主结果与会话缓存） */
  const runSweep = useCallback((value) => {
    if (!ir || !result?.qualitative || !result?.slider) return;
    const request = ++sweepReq.current;
    window.openexam.plugins.solve({ pluginId, ir, ignoreAmbiguities: true, sweep: value })
      .then((res) => {
        if (request !== sweepReq.current) return;
        if (res?.success && res.result?.ok) setSweepResult(res.result);
      })
      .catch(() => {});
  }, [ir, pluginId, result]);

  const handleSweepChange = useCallback((next) => {
    const value = Number(next);
    if (!Number.isFinite(value)) return;
    setSweepValue(value);
    if (sweepTimer.current) clearTimeout(sweepTimer.current);
    sweepTimer.current = setTimeout(() => runSweep(value), 40);
  }, [runSweep]);

  /** 图上补充：走插件答疑，回答里的相量 / 轨迹画到图上，同时写进共享会话 */
  const askAssist = useCallback(async (override) => {
    const message = String(override ?? chatInput).trim();
    if (!message || assistBusy || !ir || !result) return;
    setAssistBusy(true);
    setAssistError('');
    const history = assistHistory.map(({ role, content }) => ({ role, content }));
    setAssistHistory((prev) => [...prev, { role: 'user', content: message }]);
    setChatInput('');
    // 这条问答也要留在 AI 会话里，否则用户回答疑页看不到这次追问
    const sid = chatSessionRef.current || sessionId;
    if (sid) {
      window.openexam.db.addAIChatMessage({ sessionId: sid, role: 'user', content: message })
        .then((row) => { if (row) setChatMessages((prev) => [...prev, normalizeChatRow(row)]); })
        .catch(() => {});
    }
    try {
      const res = await window.openexam.plugins.assist({
        pluginId,
        question: textRef.current,
        message,
        history,
        ir,
        result,
        settings: currentSettings(),
      });
      if (!res?.success) {
        setAssistError(res?.error || '答疑失败');
        return;
      }
      const additions = res.additions || { phasors: [], guides: [], notes: [] };
      setAssistHistory((prev) => [...prev, { role: 'assistant', content: res.answer || '', additions }]);
      if (sid && res.answer) {
        window.openexam.db.addAIChatMessage({
          sessionId: sid,
          role: 'assistant',
          content: String(res.answer || ''),
          meta: { via: 'analysis-assist' },
        }).then((row) => { if (row) setChatMessages((prev) => [...prev, normalizeChatRow(row)]); }).catch(() => {});
      }
      if (additions.phasors.length || additions.guides.length || additions.notes.length) {
        setAiOverlay((prev) => {
          const base = prev || { phasors: [], guides: [], notes: [] };
          return {
            phasors: [...base.phasors, ...additions.phasors].slice(-10),
            guides: [...base.guides, ...additions.guides].slice(-6),
            notes: [...base.notes, ...additions.notes].slice(-6),
          };
        });
      }
    } catch (err) {
      setAssistError(err?.message || String(err));
    } finally {
      setAssistBusy(false);
    }
  }, [assistBusy, assistHistory, chatInput, ir, pluginId, result, sessionId]);

  /* ------------------------------------------------ 共享会话答疑（与 AI 页同源） */

  const loadChatMessages = useCallback(async (id) => {
    if (!id) { setChatMessages([]); return; }
    try {
      const rows = await window.openexam?.db?.getAIChatMessages?.(id, 200);
      setChatMessages(Array.isArray(rows) ? rows.map(normalizeChatRow).filter(Boolean) : []);
    } catch (error) {
      setChatError(error?.message || String(error));
    }
  }, []);

  useEffect(() => {
    const id = String(seed?.sessionId || '').trim();
    if (!id) return;
    chatSessionRef.current = id;
    setSessionId(id);
    loadChatMessages(id);
  }, [seed?.sessionId, loadChatMessages]);

  // 只有用户本来就贴着底部时才自动跟随，避免打断向上翻阅
  useEffect(() => {
    const el = chatListRef.current;
    if (!el || !chatStickRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [chatMessages, chatStream, chatWide, chatOpen]);

  useEffect(() => {
    const off = window.openexam?.aiChat?.onEvent?.((payload) => {
      if (!payload || payload.requestId !== chatReqRef.current) return;
      if (payload.type === 'delta') {
        const next = chatStreamRef.current + String(payload.delta || '');
        chatStreamRef.current = next;
        setChatStream(next);
        return;
      }
      if (payload.type === 'error') {
        setChatBusy(false);
        setChatError(payload.error || 'AI 请求失败');
        chatReqRef.current = '';
        chatStreamRef.current = '';
        setChatStream('');
        return;
      }
      if (payload.type === 'cancelled') {
        const partial = String(chatStreamRef.current || '').trim();
        setChatBusy(false);
        chatReqRef.current = '';
        chatStreamRef.current = '';
        setChatStream('');
        if (partial) {
          window.openexam.db.addAIChatMessage({
            sessionId: chatSessionRef.current,
            role: 'assistant',
            content: partial,
            meta: { interrupted: true },
          }).then((row) => { if (row) setChatMessages((prev) => [...prev, normalizeChatRow(row)]); }).catch(() => {});
        }
        return;
      }
      if (payload.type !== 'done') return;
      const content = String(payload.content || '').trim();
      const sid = chatSessionRef.current;
      setChatBusy(false);
      chatReqRef.current = '';
      chatStreamRef.current = '';
      setChatStream('');
      if (!sid || !content) return;
      window.openexam.db.addAIChatMessage({
        sessionId: sid,
        role: 'assistant',
        content,
        meta: { citations: payload.citations || [], model: payload.model || '' },
      }).then((row) => { if (row) setChatMessages((prev) => [...prev, normalizeChatRow(row)]); }).catch(() => {});
      if (payload.warning) setChatError(String(payload.warning));
    });
    return () => off?.();
  }, []);

  /**
   * 答疑直接写进 AI 助教的会话：用户回到「AI 答疑」页能看到这段对话，
   * 那边问过的内容这里也能读到，两边共用同一份记忆。
   */
  const askChat = useCallback(async (override) => {
    const message = String(override ?? chatInput).trim();
    if (!message || chatBusy) return;
    setChatError('');
    setChatBusy(true);
    try {
      let sid = chatSessionRef.current || sessionId;
      if (!sid) {
        const session = await window.openexam.db.createAIChatSession({
          title: message.replace(/\s+/g, ' ').slice(0, 24) || '学科分析',
          subjectId: seed?.subjectId || null,
        });
        sid = session.id;
        chatSessionRef.current = sid;
        setSessionId(sid);
      }
      const saved = await window.openexam.db.addAIChatMessage({ sessionId: sid, role: 'user', content: message });
      const history = [...chatMessages, saved]
        .filter((item) => item && (item.role === 'user' || item.role === 'assistant') && String(item.content || '').trim())
        .slice(-20)
        .map((item) => ({ role: item.role, content: String(item.content || '') }));
      if (saved) setChatMessages((prev) => [...prev, normalizeChatRow(saved)]);
      setChatInput('');

      const requestId = `analysis_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      chatReqRef.current = requestId;
      chatStreamRef.current = '';
      setChatStream('');
      const res = await window.openexam.aiChat.chatStreamStart({
        requestId,
        sessionId: sid,
        settings: currentSettings(),
        messages: history,
        subjectId: seed?.subjectId || null,
        // 让模型知道用户正在分析窗口里看哪张图、哪一步
        diagramContext: diagramContextRef.current || '',
      });
      if (!res?.success) {
        setChatBusy(false);
        setChatError(res?.error || '发送失败');
        chatReqRef.current = '';
      }
    } catch (error) {
      setChatBusy(false);
      setChatError(error?.message || String(error));
      chatReqRef.current = '';
    }
  }, [chatBusy, chatInput, chatMessages, sessionId, seed?.subjectId]);

  /** 切换分步图：缩略图和步骤列表共用，切完把上方大图滚进视野 */
  const selectStep = (index) => {
    setActiveStep((prev) => (prev === index ? null : index));
    const root = pageRef.current;
    const el = diagramCardRef.current;
    if (!root || !el) return;
    const rootTop = root.getBoundingClientRect().top;
    const navH = document.querySelector('.analysis-nav')?.getBoundingClientRect().height || 0;
    // 图被滚到上面看不见了才拉回来，已经看得见就别动，免得每次点击都跳一下
    if (el.getBoundingClientRect().top >= rootTop + navH + 4) return;
    const top = el.getBoundingClientRect().top - rootTop + root.scrollTop - navH - 12;
    try {
      root.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    } catch {
      root.scrollTop = Math.max(0, top);
    }
  };

  const updateIr = (updater) => {    setIr((prev) => {
      if (!prev) return prev;
      const next = typeof updater === 'function' ? updater(prev) : updater;
      return next;
    });
    setDirty(true);
  };

  const updateElement = (index, patch) => updateIr((prev) => ({
    ...prev,
    elements: (prev.elements || []).map((element, i) => (i === index ? { ...element, ...patch } : element)),
  }));

  const removeElement = (index) => updateIr((prev) => ({
    ...prev,
    elements: (prev.elements || []).filter((_, i) => i !== index),
  }));

  // 电力系统专用编辑：参数放在 params 里，数值字段自动转数字
  const updatePowerElement = (index, patch) => updateIr((prev) => ({
    ...prev,
    elements: (prev.elements || []).map((item, i) => (i === index ? { ...item, ...patch, edited: true } : item)),
  }));
  const updatePowerParam = (index, key, raw) => {
    const value = String(raw).trim();
    const parsed = value === '' ? '' : (/^-?\d+(\.\d+)?$/.test(value) ? Number(value) : value);
    updateIr((prev) => ({
      ...prev,
      elements: (prev.elements || []).map((item, i) => (i === index
        ? { ...item, params: { ...(item.params || {}), [key]: parsed }, edited: true }
        : item)),
    }));
  };
  const updatePowerNode = (index, patch) => updateIr((prev) => ({
    ...prev,
    nodes: (prev.nodes || []).map((item, i) => (i === index ? { ...item, ...patch } : item)),
  }));
  const addPowerElement = () => updateIr((prev) => {
    const elements = Array.isArray(prev.elements) ? prev.elements : [];
    return {
      ...prev,
      elements: [...elements, {
        id: uniqueId('E', elements), label: '', type: 'line',
        from: (prev.nodes || [])[0]?.id || '', to: (prev.nodes || [])[1]?.id || '',
        params: { length: 0, x: 0, uKV: 220 }, x: 200, y: 160, confidence: 1, edited: true,
      }],
    };
  });

  const addNode = (prefix = 'n') => updateIr((prev) => {
    const nodes = Array.isArray(prev.nodes) ? prev.nodes : [];
    return { ...prev, nodes: [...nodes, { id: uniqueId(prefix, nodes), label: '' }] };
  });

  const addElement = () => updateIr((prev) => {
    let nodes = Array.isArray(prev.nodes) ? prev.nodes : [];
    if (nodes.length < 2) {
      nodes = nodes.slice();
      while (nodes.length < 2) nodes.push({ id: uniqueId('n', nodes), label: '' });
    }
    const elements = Array.isArray(prev.elements) ? prev.elements : [];
    return {
      ...prev,
      nodes,
      elements: [...elements, {
        id: uniqueId('E', elements),
        label: '',
        type: 'resistor',
        from: nodes[0].id,
        to: nodes[1].id,
        value: 1,
        unit: 'Ω',
      }],
    };
  });

  const updateBus = (index, patch) => updateIr((prev) => ({
    ...prev,
    buses: (prev.buses || []).map((bus, i) => (i === index ? { ...bus, ...patch } : bus)),
  }));
  const updateBranch = (index, patch) => updateIr((prev) => ({
    ...prev,
    branches: (prev.branches || []).map((branch, i) => (i === index ? { ...branch, ...patch } : branch)),
  }));
  const updateLoad = (index, patch) => updateIr((prev) => ({
    ...prev,
    loads: (prev.loads || []).map((load, i) => (i === index ? { ...load, ...patch } : load)),
  }));
  const updatePhasor = (index, patch) => updateIr((prev) => ({
    ...prev,
    phasors: (prev.phasors || []).map((item, i) => (i === index ? { ...item, ...patch } : item)),
  }));
  const addPhasor = () => updateIr((prev) => {
    const list = Array.isArray(prev.phasors) ? prev.phasors : [];
    return {
      ...prev,
      phasors: [...list, {
        id: uniqueId('P', list), label: '', quantity: 'voltage',
        magnitude: 100, unit: 'V', angle: 0,
      }],
    };
  });
  const addBus = () => updateIr((prev) => {
    const buses = Array.isArray(prev.buses) ? prev.buses : [];
    return { ...prev, buses: [...buses, { id: uniqueId('B', buses), label: '', voltage: 0, unit: 'kV' }] };
  });
  const addBranch = () => updateIr((prev) => {
    const buses = Array.isArray(prev.buses) ? prev.buses : [];
    if (buses.length < 2) return prev;
    const branches = Array.isArray(prev.branches) ? prev.branches : [];
    return {
      ...prev,
      branches: [...branches, {
        id: uniqueId('L', branches), label: '', type: 'line',
        from: buses[0].id, to: buses[1].id, r: 0.1, x: 0.1, unit: 'Ω',
      }],
    };
  });
  const addLoad = () => updateIr((prev) => {
    const buses = Array.isArray(prev.buses) ? prev.buses : [];
    if (!buses.length) return prev;
    const loads = Array.isArray(prev.loads) ? prev.loads : [];
    return { ...prev, loads: [...loads, { id: uniqueId('LD', loads), label: '', bus: buses[0].id, p: 100, unit: 'kW', pf: 0.9 }] };
  });

  const ambiguityList = useMemo(() => {
    const fromIr = Array.isArray(ir?.ambiguities) ? ir.ambiguities : [];
    const fromResult = Array.isArray(result?.ambiguities) ? result.ambiguities : [];
    const merged = [...fromIr, ...fromResult];
    const seen = new Set();
    return merged.filter((item) => {
      const key = String(item?.question || '');
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [ir, result]);

  const clarificationText = useMemo(() => {
    const parts = Object.entries(clarify).map(([question, choice]) => `关于「${question}」：${choice}`);
    if (extraClarify.trim()) parts.push(extraClarify.trim());
    return parts.length ? `【读图澄清】\n${parts.join('\n')}` : '';
  }, [clarify, extraClarify]);

  const nodes = Array.isArray(ir?.nodes) ? ir.nodes : [];
  const isOneLine = ir?.kind === 'one-line';
  const isPhasor = ir?.kind === 'phasor';
  const isPower = ir?.kind === 'powerSystem';
  const isQualitative = Boolean(ir?.mode === 'qualitative' || ir?.qualitative || result?.qualitative);
  // 多小题：逐题求解后，每节自带 ir / result / 步骤图 / 讲解
  const isMultiCase = Array.isArray(caseResults) && caseResults.length > 1;
  const caseSections = useMemo(() => (
    isMultiCase
      ? caseResults.map((item, index) => ({
        label: item.label,
        ir: item.ir,
        result: item.result,
        isPhasor: item.ir?.kind === 'phasor',
        stepEntries: (item.result?.steps || [])
          .map((step, i) => ({ step, index: i }))
          .filter(({ step }) => step?.diagram),
        explanation: caseExplanations?.[index] || '',
      }))
      : null
  ), [isMultiCase, caseResults, caseExplanations]);
  // 讲义「记入笔记」：把当前讲义正文整理后，经答疑会话交给笔记流程（先说明写哪里再写）
  const saveLectureNote = useCallback(() => {
    if (!onAskInChat) return;
    const name = plugin?.name || pluginId;
    const lectureText = isMultiCase
      ? caseSections.map((sectionItem) => `【小题 ${sectionItem.label}】\n${stripFigureAnchors(sectionItem.explanation || '')}`).join('\n\n')
      : stripFigureAnchors(explanation || '');
    const body = String(lectureText || '').trim() || '（讲义正文为空，请先在工作台生成图文讲义）';
    const prompt = `把这次「${name}」的解题讲义记入答疑笔记。写之前先说明：写到哪个科目的哪篇笔记（新建还是追加）、用什么标题、正文会写哪些内容；等我确认后再写入，不要直接写。\n\n【讲义内容】\n${body}`;
    onAskInChat(prompt);
  }, [onAskInChat, plugin, pluginId, isMultiCase, caseSections, explanation]);
  // 讲义段落级追问 / 补图：把这一段原文交给 AI 助教在对话里继续问，复用答疑与教材上下文
  const askLectureParagraph = useCallback((paragraph, mode) => {
    if (!onAskInChat) return;
    const body = stripFigureAnchors(String(paragraph || '')).trim().slice(0, 800);
    if (!body) return;
    const name = plugin?.name || pluginId;
    const prompt = mode === 'figure'
      ? `这是「${name}」讲义里的一段，我想给它补一张图来帮助理解：\n\n「${body}」\n\n请结合本学科教材，指出这里适合配什么图（优先给教材原图），并说明图里要表达的关键关系；如果确实不适合配图，也直接讲清楚。`
      : `针对「${name}」讲义里的这一段，我还想再听你讲细一点：\n\n「${body}」\n\n请结合上下文把这段讲透（概念、为什么、易错点）。`;
    onAskInChat(prompt);
  }, [onAskInChat, plugin, pluginId]);
  const stepEntries = useMemo(() => (result?.steps || [])
    .map((step, index) => ({ step, index }))
    .filter(({ step }) => step?.diagram), [result]);
  // 分步图下方只显示「当前这一步」：上一步 / 下一步按有图的步骤走，跳过纯文字步骤
  const activePos = stepEntries.findIndex((entry) => entry.index === activeStep);
  const prevEntry = activePos > 0
    ? stepEntries[activePos - 1]
    : (activePos === -1 ? stepEntries[stepEntries.length - 1] : null);
  const nextEntry = activePos >= 0 && activePos < stepEntries.length - 1
    ? stepEntries[activePos + 1]
    : (activePos === -1 ? stepEntries[0] : null);
  // 旧缓存里写的是「AI 解题结果」，那块已合并进「计算结果」；指向别处的提示也一并去掉
  const summaryLines = (Array.isArray(result?.summary) ? result.summary : [])
    .map((line) => String(line).replace('「AI 解题结果」', '「计算结果」'))
    .filter((line) => !line.includes('最终答案见下方'));
  const activeEntry = activeStep == null ? null : stepEntries.find(({ index }) => index === activeStep) || null;
  const slider = isQualitative && result?.slider ? result.slider : null;
  const sweepActive = !activeEntry
    && Boolean(slider)
    && Number.isFinite(Number(sweepValue))
    && Boolean(sweepResult);
  const baseDisplayResult = activeEntry ? null : (sweepActive ? sweepResult : result);
  const displayResult = useMemo(() => {
    if (!baseDisplayResult || !aiOverlay) return baseDisplayResult;
    return {
      ...baseDisplayResult,
      phasors: [...(baseDisplayResult.phasors || []), ...(aiOverlay.phasors || [])],
      guides: [...(baseDisplayResult.guides || []), ...(aiOverlay.guides || [])],
    };
  }, [baseDisplayResult, aiOverlay]);
  const displayIr = useMemo(() => {
    if (activeEntry) return activeEntry.step.diagram;
    if (!aiOverlay && !sweepActive) return ir;
    // 主图优先用 result.guides；清掉 ir 里的旧轨迹，保证滑块结果 / AI 补充的轨迹能显示出来
    return { ...ir, guides: [], phasors: [...(ir?.phasors || []), ...(aiOverlay?.phasors || [])] };
  }, [activeEntry, aiOverlay, ir, sweepActive]);
  const shownMetrics = (sweepActive ? sweepResult?.metrics : result?.metrics) || [];
  // 答疑带着「用户当前看的那张图」一起发：独立窗口里 AI 才能对齐「这一步」
  diagramContextRef.current = describeDiagram(displayIr, result, activeEntry);

  /* ---------------- 文档式布局：锚点导航与步骤键盘切换 ---------------- */
  const pageRef = useRef(null);
  const navLockRef = useRef(0);
  const [activeSection, setActiveSection] = useState('sec-question');
  const [questionOpen, setQuestionOpen] = useState(false);

  const navItems = useMemo(() => {
    const items = [];
    if (text || images.length) items.push({ id: 'sec-question', label: '题目' });
    if (ir) items.push({ id: 'sec-diagram', label: isPhasor ? '相量图' : isOneLine ? '接线图' : '等值电路' });
    if (stepEntries.length) items.push({ id: 'sec-steps', label: '分步计算' });
    if (result) items.push({ id: 'sec-result', label: '计算结果' });
    if (result?.ok) items.push({ id: 'sec-explain', label: '讲解' });
    if (ir) items.push({ id: 'sec-edit', label: '结构化数据' });
    return items;
  }, [text, images.length, ir, result, stepEntries.length, isPhasor, isOneLine]);

  const jumpTo = useCallback((id) => {
    const root = pageRef.current;
    const el = document.getElementById(id);
    if (!root || !el) return;
    // 只滚自己的容器：scrollIntoView 会连带把整个文档一起滚，粘性导航就跟着跑掉了
    const navH = document.querySelector('.analysis-nav')?.getBoundingClientRect().height || 0;
    const top = el.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop - navH - 12;
    try {
      root.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    } catch {
      root.scrollTop = Math.max(0, top);
    }
    // 平滑滚动期间不要再让滚动监听改高亮，否则刚点完就被改回上一节
    navLockRef.current = Date.now() + 900;
    setActiveSection(id);
  }, []);

  useEffect(() => {
    const root = pageRef.current;
    if (!root || !navItems.length) return undefined;
    const onScroll = () => {
      if (Date.now() < navLockRef.current) return;
      const base = root.getBoundingClientRect().top;
      // 阈值取视口三成：刚滚到分区标题附近就点亮，不必等它顶到最上面
      const line = base + Math.min(320, (root.clientHeight || 800) * 0.32);
      let current = navItems[0].id;
      navItems.forEach((item) => {
        const el = document.getElementById(item.id);
        if (el && el.getBoundingClientRect().top <= line) current = item.id;
      });
      setActiveSection((prev) => (prev === current ? prev : current));
    };
    root.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    return () => root.removeEventListener('scroll', onScroll);
  }, [navItems]);

  // ← → 切换步骤：输入框里不拦截，避免影响打字和光标移动
  useEffect(() => {
    if (!stepEntries.length) return undefined;
    const onKey = (event) => {
      const target = event.target;
      const tag = String(target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return;
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const pos = stepEntries.findIndex((entry) => entry.index === activeStep);
      if (event.key === 'ArrowRight') {
        const next = pos === -1 ? stepEntries[0] : stepEntries[Math.min(pos + 1, stepEntries.length - 1)];
        if (next) setActiveStep(next.index);
      } else if (pos > 0) {
        setActiveStep(stepEntries[pos - 1].index);
      } else if (pos === 0) {
        setActiveStep(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stepEntries, activeStep]);

  const busyText = busy === 'extract' ? '识别中…'
    : busy === 'solution' ? '解题中…'
      : busy === 'transform' ? '换算中…'
        : busy === 'solve' ? '计算中…'
          : busy === 'explain' ? '生成讲解中…' : '';

  const answerText = String(result?.answer || result?.powerSolution?.answer || '').trim();

  if (loadError) {
    return (
      <section className="main-panel module-page" style={{ padding: 24 }}>
        <div style={{ ...CARD, color: 'var(--danger)' }}>{loadError}</div>
      </section>
    );
  }

  // 单栏文档式布局：相量图与其它图一样，放在「图」区块，不再单独塞进右栏
  const showDiagramInTop = false;
  const diagramCardNode = ir ? (
              <div id="sec-diagram" className="analysis-section" ref={diagramCardRef}>
                <div className="analysis-card-head">
                  <span className="analysis-card-title">
                    {activeEntry ? `第 ${activeEntry.index + 1} 步 · ${activeEntry.step.title}` : (isQualitative ? '相量图' : isPhasor ? '相量图' : '等值电路图')}
                  </span>
                  <span className="analysis-card-hint">
                    {activeEntry
                      ? '正在看该步对应的图'
                      : isQualitative ? '定性相量轨迹（示意）' : isPhasor ? '电压 / 电流相量' : isOneLine ? '母线 + 支路 + 负荷' : '元件 + 连接'}
                    {activeEntry ? '' : ` · 共 ${isQualitative ? ((sweepActive ? sweepResult : result)?.phasors || ir.phasors || []).length : isPhasor ? (ir.phasors || []).length : ((ir.elements || []).length || (ir.buses || []).length)} 个`}
                  </span>
                  <div className="analysis-card-actions">
                    <Button
                      variant="secondary"
                      disabled={!ir}
                      title="把当前图存成图片并插入到某篇笔记"
                      onClick={async () => {
                        try {
                          const dataUrl = await svgToPngDataUrl(diagramCardRef.current, { scale: 2 });
                          setFigureDraft({ dataUrl, title: activeEntry ? `第${activeEntry.index + 1}步图` : (isPhasor ? '相量图' : '分析图') });
                        } catch (err) {
                          setWarning(err?.message || '导出图失败');
                        }
                      }}
                    >存为笔记图片</Button>
                    {activeEntry ? (
                      <Button variant="secondary" onClick={() => selectStep(null)}>回到最终图</Button>
                    ) : null}
                  </div>
                </div>

                {/* 控制条：电源基准 / 计算口径 / 主操作，单独一行，避免挤在标题旁 */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
                  {isPower ? (
                    phase === 'restore' ? (
                      <>
                        <span className="analysis-card-hint" style={{ flex: '1 1 260px' }}>
                          首轮只还原题目原图：请对照原题检查元件、参数、位置与连线。图中 ⚠ 表示识别置信度较低；确认无误后再进入等量变换。
                        </span>
                        <Button variant="primary" disabled={busy === 'extract'} onClick={confirmOriginal}>
                          确认原图正确
                        </Button>
                      </>
                    ) : (
                      <>
                        {phase === 'transformed' ? (
                          // 已归算完就只报口径，不再摆一排禁用的下拉框占地方
                          <span
                            className="analysis-card-hint"
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 10px', border: '1px solid var(--line)', borderRadius: 999, background: 'var(--surface-soft)' }}
                          >
                            已按 S_B={transformOptions.SB} MVA · {transformOptions.mode === 'exact' ? '精确计算' : '近似计算'} · {transformOptions.representation === 'multi' ? '多电压级 Π 形' : '单一电压级'} 归算
                          </span>
                        ) : (
                          <>
                            <label style={{ fontSize: 10.5, color: 'var(--muted)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                              基准容量 S_B
                              <input
                                type="number"
                                min="1"
                                step="10"
                                value={transformOptions.SB}
                                onChange={(event) => setTransformOptions((prev) => ({ ...prev, SB: Number(event.target.value) || 100 }))}
                                style={{ ...INPUT, width: 74, padding: '3px 6px' }}
                              />
                              <span>MVA</span>
                            </label>
                            <select
                              value={transformOptions.mode}
                              onChange={(event) => setTransformOptions((prev) => ({ ...prev, mode: event.target.value }))}
                              style={{ ...INPUT, width: 104, padding: '3px 6px' }}
                              title="近似计算忽略电压降落对功率损耗的影响；精确计算按实际电压迭代"
                            >
                              <option value="approx">近似计算</option>
                              <option value="exact">精确计算</option>
                            </select>
                            <select
                              value={transformOptions.representation || 'single'}
                              onChange={(event) => setTransformOptions((prev) => ({ ...prev, representation: event.target.value }))}
                              style={{ ...INPUT, width: 148, padding: '3px 6px' }}
                              title="归算到单一电压级（Γ形）或保留多电压级（变压器Π形）"
                            >
                              <option value="single">归算到单一电压级</option>
                              <option value="multi">多电压级 Π 形</option>
                            </select>
                          </>
                        )}
                        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                          {phase === 'locked' ? (
                            <>
                              <Button variant="secondary" onClick={backToRestore}>返回修改原图</Button>
                              <Button variant="secondary" disabled={busy === 'transform' || busy === 'solution'} onClick={runTransform}>
                                {busy === 'transform' ? '换算中…' : '仅本地基准换算'}
                              </Button>
                              <Button variant="primary" disabled={busy === 'transform' || busy === 'solution'} onClick={runPowerSolution}>
                                {busy === 'solution' ? '解题中…' : '按题目等效变换解题'}
                              </Button>
                            </>
                          ) : (
                            <>
                              <Button variant="secondary" onClick={backToRestore}>回到原图</Button>
                              <Button variant="primary" disabled={busy === 'solution'} onClick={runPowerSolution}>
                                {busy === 'solution' ? '解题中…' : '重新解题'}
                              </Button>
                            </>
                          )}
                        </div>
                      </>
                    )
                  ) : (
                    <>
                      <span className="analysis-card-hint" style={{ flex: '1 1 240px' }}>
                        图由本机按结构化结果绘制，可直接在图上拖动元件修正位置。
                      </span>
                      <Button variant="primary" style={{ opacity: busy === 'solve' ? 0.6 : 1 }} disabled={busy === 'solve'} onClick={() => solve(ir)}>
                        {busy === 'solve' ? '计算中…' : dirty ? '重新计算（有修改）' : '重新计算'}
                      </Button>
                    </>
                  )}
                </div>
                {isPhasor ? (
                  <div style={{ border: '1px solid var(--line)', borderRadius: 10, background: 'var(--surface-soft)', overflow: 'hidden', width: '100%', ...(showDiagramInTop ? { flex: '1 1 auto', minHeight: 260, display: 'flex', flexDirection: 'column' } : {}) }}>
                    <PhasorDiagramViewer ir={displayIr} result={displayResult} height={showDiagramInTop ? '100%' : 560} />
                  </div>
                ) : (
                  <div style={{ border: '1px solid var(--line)', borderRadius: 10, background: 'var(--surface-soft)', overflow: 'hidden', width: '100%' }}>
                    <AnalysisDiagram ir={displayIr} result={displayResult} onIrChange={handleIrChange} onSolve={solve} onModeChange={switchControlMode} editable={isPower && phase === 'restore' && !activeStep} />
                  </div>
                )}
                {isPhasor ? <PhasorFigureLegend ir={displayIr} result={displayResult} /> : null}
                {aiOverlay?.notes?.length ? (
                  <div style={{ marginTop: 6, fontSize: 10.5, color: 'var(--muted)', lineHeight: 1.7 }}>
                    <strong style={{ color: 'var(--accent)' }}>AI 补充标注：</strong>
                    {aiOverlay.notes.map((note, index) => <span key={index}> {note}{index < aiOverlay.notes.length - 1 ? '；' : ''}</span>)}
                  </div>
                ) : null}
                {slider && !activeEntry ? (
                  <div style={{ marginTop: 10, padding: '10px 12px', borderRadius: 10, border: '1px solid var(--line)', background: 'var(--surface-soft)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
                      <strong style={{ fontSize: 12 }}>拖动查看变化 · {slider.label}</strong>
                      <span style={{ fontSize: 11, color: 'var(--muted)' }}>
                        当前 ×{Number(sweepValue ?? slider.value ?? 1).toFixed(2)} {slider.unit || ''}
                      </span>
                      <Button
                        variant="secondary"
                        style={{ marginLeft: 'auto', padding: '3px 9px', fontSize: 11 }}
                        onClick={() => handleSweepChange(slider.value ?? 1)}
                      >回到默认点</Button>
                    </div>
                    <input
                      type="range"
                      min={slider.min}
                      max={slider.max}
                      step={slider.step}
                      value={Number(sweepValue ?? slider.value ?? 1)}
                      onChange={(event) => handleSweepChange(event.target.value)}
                      style={{ width: '100%', accentColor: 'var(--accent)' }}
                    />
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
                      {shownMetrics.map((metric) => (
                        <span
                          key={metric.key}
                          style={{ fontSize: 10.5, padding: '2px 7px', borderRadius: 999, border: '1px solid var(--line)', background: 'var(--surface)', color: 'var(--text)' }}
                        >
                          {metric.label} {metric.value}{metric.unit ? ` ${metric.unit}` : ''}
                        </span>
                      ))}
                    </div>
                    <div style={{ marginTop: 6, fontSize: 10.5, color: 'var(--muted)', lineHeight: 1.6 }}>
                      数值为归一化相对值（U 基准 = 1）；拖动只改变图上相量，不改写已保存的分析结论。
                    </div>
                  </div>
                ) : null}
                {result?.needsClarification ? (
                  <div style={{ marginTop: 8, fontSize: 11.5, color: 'var(--warning, #b45309)' }}>
                    还有 {result.ambiguities?.length || 0} 个歧义未确认，确认后才会计算。
                  </div>
                ) : null}
              </div>
  ) : null;

  const inputPanel = (
    <>
      <textarea
        value={text}
        onChange={(event) => setText(event.target.value)}
        rows={ir ? 4 : 7}
        placeholder="贴入题干文字；也可以只上传题目图片 / 手写图照片。"
        style={{ ...INPUT, resize: 'vertical', lineHeight: 1.7, fontSize: 12.5 }}
      />
      <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <Button variant="secondary" onClick={() => fileRef.current?.click()}>＋ 图片</Button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          multiple
          style={{ display: 'none' }}
          onChange={async (event) => { await addImages(event.target.files); event.target.value = ''; }}
        />
        <Button
          variant="primary"
          style={{ marginLeft: 'auto', opacity: busy === 'extract' ? 0.6 : 1 }}
          disabled={busy === 'extract'}
          onClick={() => extract(clarificationText)}
        >
          {busy === 'extract' ? '识别中…' : '识别并画简图'}
        </Button>
      </div>
      {images.length ? (
        <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
          {images.map((image, index) => (
            <div key={`${index}-${image.dataUrl?.slice(-10)}`} style={{ position: 'relative' }}>
              <img
                src={image.dataUrl}
                alt={`题目附图 ${index + 1}`}
                onClick={() => setZoomImage({ url: image.dataUrl, alt: `题目附图 ${index + 1}` })}
                title="点击看大图"
                style={{ width: 84, height: 84, objectFit: 'cover', borderRadius: 7, border: '1px solid var(--line)', cursor: 'zoom-in' }}
              />
              <button
                type="button"
                onClick={() => setImages((prev) => prev.filter((_, i) => i !== index))}
                style={{ position: 'absolute', top: -6, right: -6, width: 17, height: 17, borderRadius: 9, border: 'none', background: 'var(--danger)', color: '#fff', cursor: 'pointer', fontSize: 10, lineHeight: '17px', padding: 0 }}
              >×</button>
            </div>
          ))}
        </div>
      ) : null}
      <textarea
        value={extraClarify}
        onChange={(event) => setExtraClarify(event.target.value)}
        rows={2}
        placeholder="补充说明（可选）：比如「右边那个电阻是 5Ω」「开关是断开的」"
        style={{ ...INPUT, marginTop: 8, resize: 'vertical', lineHeight: 1.7 }}
      />
    </>
  );


  return (
    <section ref={pageRef} className="main-panel module-page analysis-page">
      <div className="analysis-page-inner">
        <header className="analysis-header">
          {onBack ? <Button variant="secondary" style={{ flexShrink: 0 }} onClick={onBack}>{backLabel}</Button> : null}
          <div style={{ minWidth: 0, flex: '1 1 320px' }}>
            <div className="analysis-header-title">
              <h2>{plugin?.name || pluginId}</h2>
              <span className="analysis-tag">{plugin?.builtin ? '内置插件' : '第三方插件'}</span>
              <span style={{ fontSize: 11, color: 'var(--muted)' }}>v{plugin?.version || '—'}</span>
              {classification?.pluginId ? (
                <span className="analysis-tag" style={{ background: 'var(--surface-soft)', color: 'var(--text)' }}>
                  AI 判定{typeof classification.confidence === 'number' ? ` · ${Math.round(classification.confidence * 100)}%` : ''}
                </span>
              ) : null}
              {busyText ? (
                <span className="analysis-tag" style={{ background: 'var(--surface-soft)', color: 'var(--muted)' }}>{busyText}</span>
              ) : null}
            </div>
            <p className="analysis-header-desc">{plugin?.description || ''}</p>
          </div>
          <div className="analysis-header-actions">
            {ir ? (
              <div role="tablist" aria-label="视图切换" style={{ display: 'inline-flex', border: '1px solid var(--line)', borderRadius: 8, overflow: 'hidden', flexShrink: 0 }}>
                {[['panel', '面板'], ['lecture', '讲义']].map(([value, label]) => {
                  const active = viewMode === value;
                  return (
                    <button
                      key={value}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => { viewTouchedRef.current = true; setViewMode(value); }}
                      style={{
                        border: 'none',
                        padding: '6px 13px',
                        fontSize: 12,
                        fontWeight: 600,
                        cursor: 'pointer',
                        background: active ? 'var(--accent)' : 'var(--surface)',
                        color: active ? '#fff' : 'var(--text)',
                      }}
                    >{label}</button>
                  );
                })}
              </div>
            ) : null}
            {onReclassify && viewPluginOptions.length > 1 ? (
              <label
                title="同一道题换另一个插件再看一遍（会重新识别这道题；每个插件的分析结果分别缓存）"
                style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--muted)' }}
              >
                换插件看
                <select
                  value={pluginId || ''}
                  onChange={(event) => {
                    const id = event.target.value;
                    if (id && id !== pluginId) onReclassify(id);
                  }}
                  style={{ padding: '5px 8px', borderRadius: 8, border: '1px solid var(--line)', background: 'var(--surface)', color: 'var(--text)', fontSize: 12, fontFamily: 'inherit' }}
                >
                  {viewPluginOptions.map((option) => (
                    <option key={option.id} value={option.id}>{option.name}</option>
                  ))}
                </select>
              </label>
            ) : null}
            {onAskInChat && seed?.sessionId ? (
              <Button variant="secondary" onClick={() => onAskInChat('')}>回到 AI 答疑</Button>
            ) : null}
            {onOpenSettings ? <Button variant="secondary" onClick={() => onOpenSettings('plugins')}>插件管理</Button> : null}
          </div>
        </header>

        {viewMode === 'panel' && ir && navItems.length ? (
          <nav className="analysis-nav" aria-label="页面分区">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                className={activeSection === item.id ? 'is-active' : ''}
                onClick={() => jumpTo(item.id)}
              >{item.label}</button>
            ))}
            <span className="analysis-nav-count">
              {stepEntries.length ? `${stepEntries.length} 步` : ''}
              {stepEntries.length && answerText ? ' · ' : ''}
              {answerText ? '已出结果' : ''}
            </span>
          </nav>
        ) : null}

        {viewMode === 'lecture' && ir ? (
          <LectureView
            ir={ir}
            result={result}
            stepEntries={stepEntries}
            explanation={explanation}
            isPhasor={isPhasor}
            cases={isMultiCase ? caseSections : null}
            pluginName={plugin?.name || pluginId}
            text={text}
            images={images}
            busy={busy === 'explain'}
            error={explainError}
            onGenerate={() => explain({ withFigures: true })}
            onExportFigure={(dataUrl, title) => setFigureDraft({ dataUrl, title })}
            onExportFigures={(parts) => setFigureDraft({ parts })}
            onZoomImage={(image) => setZoomImage(image)}
            onSaveNote={(onAskInChat && seed?.sessionId) ? saveLectureNote : undefined}
            onAskParagraph={(onAskInChat && seed?.sessionId) ? askLectureParagraph : undefined}
          />
        ) : isMultiCase ? (
          <div className="analysis-section" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="analysis-card-head">
              <span className="analysis-card-title">本题共 {caseSections.length} 个小题</span>
              <span className="analysis-card-hint">已按小题分别求解；切到「讲义」可看分节图文讲解</span>
              <Button variant="primary" style={{ marginLeft: 'auto' }} onClick={() => { viewTouchedRef.current = true; setViewMode('lecture'); }}>查看讲义</Button>
            </div>
            {caseSections.map((section, index) => (
              <div key={index} style={{ border: '1px solid var(--line)', borderRadius: 10, padding: 12, background: 'var(--surface)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                  <span style={{ fontSize: 14, fontWeight: 800 }}>小题 {section.label}</span>
                  {section.result?.ok
                    ? <span style={{ fontSize: 11, color: 'var(--ok, #16a34a)', fontWeight: 600 }}>已求解</span>
                    : <span style={{ fontSize: 11, color: 'var(--danger)' }}>未求出结果</span>}
                </div>
                {section.result?.ok ? (
                  <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, lineHeight: 1.75 }}>
                    {(section.result.summary || []).slice(0, 6).map((line, i) => (
                      <li key={i}>{String(line).replace('「AI 解题结果」', '「计算结果」')}</li>
                    ))}
                  </ul>
                ) : (
                  <div style={{ fontSize: 12, color: 'var(--danger)' }}>{section.result?.error || '该小题未算出结果，请回面板检查输入。'}</div>
                )}
              </div>
            ))}
          </div>
        ) : (
        <>

        {error ? (
          <div className="analysis-section" style={{ borderColor: 'var(--danger)', color: 'var(--danger)', fontSize: 12, lineHeight: 1.7 }}>
            {error}
            {raw ? (
              <details style={{ marginTop: 8 }}>
                <summary style={{ cursor: 'pointer', fontSize: 11 }}>查看模型原始输出</summary>
                <pre style={{ whiteSpace: 'pre-wrap', fontSize: 10.5, maxHeight: 220, overflow: 'auto' }}>{raw}</pre>
              </details>
            ) : null}
          </div>
        ) : null}

        {warning ? (
          <div className="analysis-section" style={{ fontSize: 11.5, color: 'var(--muted)' }}>{warning}</div>
        ) : null}

        {/* 题目输入：有结果后收进折叠区，把版面让给图、步骤和答案 */}
        {ir ? (
          <details className="analysis-section analysis-collapse" id="sec-input">
            <summary>
              题目输入与重新识别
              <span className="analysis-card-hint">改题干、换图或补充说明后重新识别</span>
            </summary>
            <div className="analysis-collapse-body">{inputPanel}</div>
          </details>
        ) : (
          <div className="analysis-section" id="sec-input">
            <div className="analysis-card-head">
              <span className="analysis-card-title">题目输入</span>
              <span className="analysis-card-hint">模型只负责读题 / 读图并转成结构化结果，计算与画图由本机代码完成</span>
            </div>
            {inputPanel}
          </div>
        )}

        {ambiguityList.length ? (
          <div className="analysis-section" style={{ borderColor: 'var(--warning, #d97706)' }}>
            <div className="analysis-card-head">
              <span className="analysis-card-title" style={{ color: 'var(--warning, #b45309)' }}>读图有歧义，请先确认</span>
              <span className="analysis-card-hint">选好或填写实际情况后重新识别，避免按错图算</span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {ambiguityList.map((item, index) => (
                <div key={`${item.question}-${index}`}>
                  <div style={{ fontSize: 11.5, lineHeight: 1.6 }}>{item.question}</div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 5 }}>
                    {(item.options || []).map((option) => {
                      const active = clarify[item.question] === option;
                      return (
                        <Button
                          key={option}
                          variant="secondary"
                          onClick={() => setClarify((prev) => ({ ...prev, [item.question]: option }))}
                          style={{
                            padding: '4px 9px',
                            fontSize: 11,
                            ...(active ? { background: 'var(--accent)', color: '#fff', borderColor: 'var(--accent)' } : {}),
                          }}
                        >{option}</Button>
                      );
                    })}
                    <input
                      value={clarify[item.question] && !(item.options || []).includes(clarify[item.question]) ? clarify[item.question] : ''}
                      onChange={(event) => setClarify((prev) => ({ ...prev, [item.question]: event.target.value }))}
                      placeholder="或填写实际情况"
                      style={{ ...INPUT, width: 150, padding: '3px 7px', fontSize: 11 }}
                    />
                  </div>
                </div>
              ))}
              <Button
                variant="primary"
                style={{ alignSelf: 'flex-start', opacity: busy === 'extract' ? 0.6 : 1 }}
                disabled={busy === 'extract'}
                onClick={() => extract(clarificationText)}
              >带着澄清重新识别</Button>
            </div>
          </div>
        ) : null}

        {cacheNote ? (
          <div className="analysis-section" style={{ borderColor: 'var(--accent)', fontSize: 11.5, lineHeight: 1.7 }}>
            <div style={{ fontWeight: 700, marginBottom: 2 }}>复用上次分析</div>
            <div style={{ color: 'var(--muted)' }}>{cacheNote}</div>
          </div>
        ) : null}

        {/* 题目原文：默认收起长题干，留出更多空间给图与步骤 */}
        {(text || images.length) ? (
          <div className="analysis-section" id="sec-question">
            <div className="analysis-card-head">
              <span className="analysis-card-title">题目</span>
              <span className="analysis-card-hint">
                {images.length ? `附 ${images.length} 张图 · 点图看大图` : '可直接对照识别结果'}
              </span>
              <div className="analysis-card-actions">
                {text && text.length > 220 ? (
                  <Button
                    variant="secondary"
                    style={{ padding: '3px 9px', fontSize: 10.5 }}
                    onClick={() => setQuestionOpen((prev) => !prev)}
                  >{questionOpen ? '收起题干' : '展开题干'}</Button>
                ) : null}
                {images.length ? (
                  <Button
                    variant="secondary"
                    style={{ padding: '3px 9px', fontSize: 10.5 }}
                    onClick={() => setZoomImage({ url: images[0]?.dataUrl, alt: '题目附图' })}
                  >放大看图</Button>
                ) : null}
              </div>
            </div>
            {text ? (
              <div
                className={`analysis-question-text${questionOpen ? '' : ' is-collapsed'}`}
                dangerouslySetInnerHTML={{ __html: renderMathText(text) }}
              />
            ) : (
              <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>只有图片，没有文字题干。</div>
            )}
            {images.length ? (
              <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                {images.map((image, index) => (
                  <button
                    key={`${index}-${image.dataUrl?.slice(-10)}`}
                    type="button"
                    onClick={() => setZoomImage({ url: image.dataUrl, alt: `题目附图 ${index + 1}` })}
                    title="点击看大图"
                    style={{ padding: 0, border: '1px solid var(--line)', borderRadius: 8, overflow: 'hidden', background: 'var(--surface-soft)', cursor: 'zoom-in', maxWidth: images.length > 1 ? '46%' : '100%', flex: '0 1 auto' }}
                  >
                    <img src={image.dataUrl} alt={`题目附图 ${index + 1}`} style={{ display: 'block', width: '100%', maxHeight: 280, objectFit: 'contain' }} />
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        {!ir ? (
          <div className="analysis-section" style={{ minHeight: 220, display: 'grid', placeItems: 'center', color: 'var(--muted)', fontSize: 12 }}>
            还没有结构化结果。贴入题干或上传图片后点「识别并画简图」。
          </div>
        ) : (
          <>
            {diagramCardNode}

            {mergeConflicts.length ? (
              <div className="analysis-section" style={{ borderColor: 'var(--warning, #d97706)', background: 'rgba(217,119,6,.07)', fontSize: 11.5 }}>
                <div style={{ fontWeight: 700, marginBottom: 6 }}>AI 再生成冲突：已保留您的修改</div>
                {mergeConflicts.map((c, i) => (
                  <div key={`${c.kind}-${c.id}-${i}`} style={{ lineHeight: 1.7 }}>
                    · {c.kind === 'components' ? '元件' : '连线'} {c.id}：{c.reason}
                  </div>
                ))}
                <div style={{ marginTop: 7, display: 'flex', gap: 7 }}>
                  <Button variant="secondary" onClick={() => setMergeConflicts([])}>知道了，保留我的版本</Button>
                </div>
              </div>
            ) : null}

            {stepEntries.length ? (
              <div className="analysis-section" id="sec-steps">
                <div className="analysis-card-head">
                  <span className="analysis-card-title">{isQualitative ? '分步相量图' : '分步计算'}</span>
                  <span className="analysis-card-hint">
                    共 {stepEntries.length} 步
                    {activeEntry ? ` · 当前第 ${activeEntry.index + 1} 步` : ' · 当前看最终图'}
                    {' · '}键盘 ← → 可切换
                  </span>
                  <div className="analysis-card-actions">
                    {activeEntry ? (
                      <>
                        <Button
                          variant="secondary"
                          style={{ padding: '4px 10px', fontSize: 11, opacity: prevEntry ? 1 : 0.45 }}
                          disabled={!prevEntry}
                          onClick={() => prevEntry && selectStep(prevEntry.index)}
                        >‹ 上一步</Button>
                        <Button
                          variant="secondary"
                          style={{ padding: '4px 10px', fontSize: 11, opacity: nextEntry ? 1 : 0.45 }}
                          disabled={!nextEntry}
                          onClick={() => nextEntry && selectStep(nextEntry.index)}
                        >下一步 ›</Button>
                        <Button variant="secondary" style={{ padding: '4px 10px', fontSize: 11 }} onClick={() => selectStep(null)}>最终图</Button>
                      </>
                    ) : (
                      <Button
                        variant="primary"
                        style={{ padding: '4px 10px', fontSize: 11 }}
                        onClick={() => nextEntry && selectStep(nextEntry.index)}
                      >从第 1 步开始 ›</Button>
                    )}
                  </div>
                </div>

                <div className="analysis-steps">
                  {stepEntries.map(({ step, index }) => {
                    const selected = activeStep === index;
                    // 卡片里只放这一步的第一个结论公式，长串留给下方详情，避免挤成一团
                    const firstSegment = String(step.value || '').split(/[；;]/)[0].trim();
                    const shortValue = (firstSegment.match(/\$[^$]+\$/) || [firstSegment])[0];
                    return (
                      <button
                        key={index}
                        type="button"
                        className={`analysis-step${selected ? ' is-active' : ''}`}
                        onClick={() => selectStep(index)}
                        title={step.title}
                      >
                        <span className="analysis-step-index">STEP {String(index + 1).padStart(2, '0')}</span>
                        <span className="analysis-step-title">{step.title}</span>
                        {shortValue ? (
                          <span className="analysis-step-value"><MathText text={shortValue} /></span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>

                <div className="analysis-step-detail">
                  {activeEntry ? (
                    <>
                      {activeEntry.step.detail ? <div><MathText text={activeEntry.step.detail} /></div> : null}
                      {activeEntry.step.formula ? (
                        <div className="analysis-formula">依据：<MathFormula text={activeEntry.step.formula} /></div>
                      ) : null}
                      {activeEntry.step.value ? (
                        <div className="analysis-step-value-line"><MathText text={activeEntry.step.value} /></div>
                      ) : null}
                    </>
                  ) : (
                    <span style={{ color: 'var(--muted)', fontSize: 11.5 }}>
                      现在显示的是最终图。点上面任一步，看这一步怎么化简、怎么算。
                    </span>
                  )}
                </div>

                <details style={{ marginTop: 10 }}>
                  <summary style={{ cursor: 'pointer', fontSize: 11, color: 'var(--muted)' }}>
                    展开全部 {result.steps.length} 步的文字
                  </summary>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
                    {result.steps.map((step, index) => {
                      const hasDiagram = Boolean(step.diagram);
                      const selected = activeStep === index;
                      return (
                        <div
                          key={index}
                          role={hasDiagram ? 'button' : undefined}
                          tabIndex={hasDiagram ? 0 : undefined}
                          onClick={hasDiagram ? () => selectStep(index) : undefined}
                          onKeyDown={hasDiagram ? (event) => {
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault();
                              selectStep(index);
                            }
                          } : undefined}
                          style={{
                            border: `1px solid ${selected ? 'var(--accent)' : 'var(--line)'}`,
                            borderRadius: 8,
                            padding: '8px 10px',
                            background: selected ? 'var(--accent-soft-bg)' : 'var(--surface-soft)',
                            cursor: hasDiagram ? 'pointer' : 'default',
                            fontSize: 11.5,
                            lineHeight: 1.85,
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
                            <span style={{ fontSize: 10.5, fontWeight: 700, color: selected ? 'var(--accent)' : 'var(--muted)', flex: '0 0 auto' }}>
                              第 {index + 1} 步
                            </span>
                            <span style={{ fontWeight: 700 }}>{step.title}</span>
                            {hasDiagram ? (
                              <span style={{ marginLeft: 'auto', fontSize: 10, color: selected ? 'var(--accent)' : 'var(--muted)' }}>
                                {selected ? '已在上方看图' : '看图 ›'}
                              </span>
                            ) : null}
                          </div>
                          {step.detail ? <div style={{ marginTop: 2 }}><MathText text={step.detail} /></div> : null}
                          {step.formula ? (
                            <div style={{ marginTop: 2, color: 'var(--muted)' }}>依据：<MathFormula text={step.formula} /></div>
                          ) : null}
                          {step.value ? (
                            <div style={{ marginTop: 2, fontWeight: 600 }}><MathText text={step.value} /></div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                </details>
              </div>
            ) : null}

              {/* 计算结果 */}
              {result ? (
                <div className="analysis-section" id="sec-result">
                  <div className="analysis-card-head">
                    <span className="analysis-card-title">计算结果</span>
                    {result.ok ? <span style={{ fontSize: 10.5, color: 'var(--ai-success, #16a34a)', fontWeight: 600 }}>已完成</span> : null}
                    <span className="analysis-card-hint">
                      数值由本机代码算出；每一步的推导在上方「分步计算」里
                    </span>
                  </div>

                  {Array.isArray(result.errors) && result.errors.length ? (
                    <div style={{ fontSize: 11.5, color: 'var(--danger)', lineHeight: 1.7, marginBottom: 8 }}>
                      {result.errors.map((item, index) => <div key={index}>· {item}</div>)}
                    </div>
                  ) : null}

                  {result.unverified ? (
                    <div style={{ border: '1px solid var(--warning, #d97706)', background: '#fffbeb', color: '#92400e', borderRadius: 8, padding: '7px 10px', fontSize: 11.5, lineHeight: 1.7, marginBottom: 10 }}>
                      {result.notice || '交流求解尚未接入，本结果未做数值验算。'}
                    </div>
                  ) : null}

                  {result.qualitative ? (
                    <div style={{ border: '1px solid var(--accent)', background: 'var(--accent-soft-bg)', color: 'var(--text)', borderRadius: 8, padding: '7px 10px', fontSize: 11.5, lineHeight: 1.7, marginBottom: 10 }}>
                      {result.notice || '定性题：图中数值为归一化示意值，只表达相对关系与端点轨迹。'}
                    </div>
                  ) : null}

                  {Array.isArray(result.metrics) && result.metrics.length ? (
                    <div className="analysis-metrics">
                      {result.metrics.map((metric) => (
                        <div key={metric.label} className="analysis-metric">
                          <div className="analysis-metric-label">{metric.label}</div>
                          <div className="analysis-metric-value">
                            {metric.value}
                            {metric.unit ? (
                              <span style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--muted)', marginLeft: 3 }}>{metric.unit}</span>
                            ) : null}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {answerText ? (
                    <div className="analysis-answer" style={{ marginBottom: 10 }}>
                      <div className="analysis-answer-head">
                        <strong>答案（按题目要求）</strong>
                        <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                          <Button
                            variant="secondary"
                            style={{ padding: '2px 8px', fontSize: 10 }}
                            onClick={async () => {
                              try {
                                await navigator.clipboard.writeText(answerText);
                                setWarning('已复制答案到剪贴板');
                              } catch {
                                setWarning('复制失败，请手动选中答案文字');
                              }
                            }}
                          >复制</Button>
                          <Button
                            variant="secondary"
                            style={{ padding: '2px 8px', fontSize: 10 }}
                            onClick={() => setAnswerOpen((prev) => !prev)}
                          >{answerOpen ? '收起' : '展开全部'}</Button>
                        </div>
                      </div>
                      <div style={{ maxHeight: answerOpen ? undefined : 168, overflow: answerOpen ? 'visible' : 'auto', paddingRight: answerOpen ? 0 : 4 }}>
                        <AIMessageContent content={answerText} citations={[]} />
                      </div>
                    </div>
                  ) : null}

                  {result.port ? (
                    <div className="analysis-metrics">
                      {[
                        ['开路电压 U_oc', `${result.port.uoc} V`],
                        ['短路电流 I_sc', result.port.isc === null ? '—' : `${result.port.isc} A`],
                        ['等效电阻 R_eq', result.port.req === null ? '—' : `${result.port.req} Ω`],
                      ].map(([label, value]) => (
                        <div key={label} className="analysis-metric">
                          <div className="analysis-metric-label">{label}</div>
                          <div className="analysis-metric-value">{value}</div>
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {summaryLines.length ? (
                    <div style={{ fontSize: 11.5, color: 'var(--muted)', lineHeight: 1.7, marginBottom: 8 }}>
                      {summaryLines.map((item, index) => <div key={index}>· {item}</div>)}
                    </div>
                  ) : null}

                  {isPhasor && !isQualitative && Array.isArray(result.phasors) && result.phasors.length ? (
                    <table className="analysis-table">
                      <thead>
                        <tr>{['相量', '类型', '幅值', '相位', '直角坐标', '来源'].map((head) => (
                          <th key={head} style={{ textAlign: 'left', padding: 3, color: 'var(--muted)', fontWeight: 500 }}>{head}</th>
                        ))}</tr>
                      </thead>
                      <tbody>
                        {result.phasors.map((item) => (
                          <tr key={item.id}>
                            <td style={{ padding: 3 }}>{item.label}</td>
                            <td style={{ padding: 3 }}>{item.quantity === 'current' ? '电流' : '电压'}</td>
                            <td style={{ padding: 3 }}>{item.magnitude} {item.unit}</td>
                            <td style={{ padding: 3 }}>{item.angle}°</td>
                            <td style={{ padding: 3 }}>{item.real} {item.imag >= 0 ? '+' : '−'} j{Math.abs(item.imag)}</td>
                            <td style={{ padding: 3, color: 'var(--muted)' }}>{item.source === 'computed' ? '计算值（未验算）' : '题目给定'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : null}

                  {!isOneLine && Array.isArray(result.nodeVoltages) && result.nodeVoltages.length ? (
                    <div style={{ marginBottom: 10 }}>
                      <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>节点电压</div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {result.nodeVoltages.map((node) => (
                          <span key={node.node} style={{ fontSize: 11, border: '1px solid var(--line)', borderRadius: 6, padding: '2px 7px' }}>
                            {node.label}: {node.voltage} V
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {!isOneLine && Array.isArray(result.elements) && result.elements.length ? (
                    <table className="analysis-table">
                      <thead>
                        <tr>{['元件', '电压', '电流', '功率'].map((head) => (
                          <th key={head} style={{ textAlign: 'left', padding: 3, color: 'var(--muted)', fontWeight: 500 }}>{head}</th>
                        ))}</tr>
                      </thead>
                      <tbody>
                        {result.elements.map((element) => (
                          <tr key={element.id}>
                            <td style={{ padding: 3 }}>{element.label}</td>
                            <td style={{ padding: 3 }}>{element.voltage} V</td>
                            <td style={{ padding: 3 }}>{element.current} A</td>
                            <td style={{ padding: 3 }}>{element.power} W</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : null}

                  {isOneLine && Array.isArray(result.buses) && result.buses.length ? (
                    <table className="analysis-table" style={{ marginBottom: 8 }}>
                      <thead>
                        <tr>{['母线', '计算电压(kV)', '标称(kV)'].map((head) => (
                          <th key={head} style={{ textAlign: 'left', padding: 3, color: 'var(--muted)', fontWeight: 500 }}>{head}</th>
                        ))}</tr>
                      </thead>
                      <tbody>
                        {result.buses.map((bus) => (
                          <tr key={bus.id}>
                            <td style={{ padding: 3 }}>{bus.label}</td>
                            <td style={{ padding: 3 }}>{bus.voltage}</td>
                            <td style={{ padding: 3 }}>{bus.nominal}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : null}

                  {Array.isArray(result.assumptions) && result.assumptions.length ? (
                    <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px dashed var(--line)', fontSize: 11, color: 'var(--muted)', lineHeight: 1.8 }}>
                      <div style={{ fontWeight: 700, marginBottom: 3, color: 'var(--text)' }}>计算假设</div>
                      {result.assumptions.map((item, index) => <div key={index}>· {item}</div>)}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* 讲解 */}
              {result?.ok ? (
                <div className="analysis-section" id="sec-explain">
                  <div className="analysis-card-head">
                    <span className="analysis-card-title">讲解</span>
                    <span className="analysis-card-hint">讲解由模型生成；数值以上方「计算结果」为准</span>
                    {seed?.sessionId ? (
                      <span style={{ fontSize: 10.5, color: syncState === 'error' ? 'var(--danger)' : 'var(--muted)' }}>
                        {syncState === 'syncing' ? '正在同步到当前会话…' : syncState === 'ok' ? '已同步到当前会话，可直接追问' : syncState === 'error' ? '同步会话失败，可重新计算再试' : ''}
                      </span>
                    ) : null}
                    <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
                      {seed?.sessionId && onAskInChat ? (
                        <Button
                          variant="secondary"
                          onClick={() => onAskInChat('把这次电气分析记入笔记。写之前先说明：写到哪个科目的哪篇笔记（新建还是追加）、用什么标题、正文会写哪些内容；等我确认后再写入，不要直接写。')}
                        >记入笔记…</Button>
                      ) : null}
                      <Button
                        variant="primary"
                        style={{ opacity: busy === 'explain' ? 0.6 : 1 }}
                        disabled={busy === 'explain'}
                        onClick={explain}
                      >
                        {busy === 'explain' ? '生成中…' : explanation ? '重新生成讲解' : '生成讲解'}
                      </Button>
                    </div>
                  </div>
                  {explainError ? <div style={{ fontSize: 11.5, color: 'var(--danger)' }}>{explainError}</div> : null}
                  {explanation ? (
                    <div style={{ fontSize: 12.5, lineHeight: 1.8 }}>
                      <AIMessageContent content={stripFigureAnchors(explanation)} />
                    </div>
                  ) : (
                    <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>还没有讲解。计算结果不依赖讲解，可以先核对上面的数值。</div>
                  )}
                </div>
              ) : null}
              {/* 结构化编辑 */}
              <details className="analysis-section analysis-collapse" id="sec-edit">
                <summary>
                  结构化结果{isQualitative ? '（定性题只读）' : '（可直接修改）'}
                  <span className="analysis-card-hint">{isQualitative ? '调节方式与轨迹由引擎按固定套路生成' : '改完点上面的「重新计算」'}</span>
                </summary>
                {isQualitative ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 11.5, lineHeight: 1.75 }}>
                    <div>
                      <strong style={{ fontSize: 12 }}>分析套路：</strong>
                      {result?.scenarioLabel || ir?.qualitative?.scenario || ir?.scenarioLabel || '按题干条件确定调节方式'}
                    </div>
                    <div style={{ color: 'var(--muted)' }}>
                      定性题不填具体数值；图中相量为归一化示意值，只表达相对大小、相位和端点轨迹。
                    </div>
                    {Array.isArray(result?.guides) && result.guides.length ? (
                      <div>
                        <strong style={{ fontSize: 12 }}>端点轨迹：</strong>
                        {result.guides.map((guide, index) => (
                          <div key={index} style={{ color: 'var(--muted)' }}>· {guide.label || guide.type}</div>
                        ))}
                      </div>
                    ) : null}
                    <details>
                      <summary style={{ cursor: 'pointer', fontSize: 11, color: 'var(--muted)' }}>查看完整结构化 JSON</summary>
                      <pre style={{ whiteSpace: 'pre-wrap', fontSize: 10.5, maxHeight: 220, overflow: 'auto', background: 'var(--surface-soft)', padding: 8, borderRadius: 8 }}>
                        {JSON.stringify(ir, null, 2)}
                      </pre>
                    </details>
                  </div>
                ) : isPhasor ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: 12 }}>参考轴</strong>
                      <input
                        style={{ ...INPUT, width: 120, padding: '3px 6px' }}
                        value={ir.reference?.label || ''}
                        placeholder="参考相量名"
                        onChange={(e) => updateIr((prev) => ({ ...prev, reference: { ...(prev.reference || {}), label: e.target.value } }))}
                      />
                      <span style={{ color: 'var(--muted)' }}>角度</span>
                      <input
                        style={{ ...INPUT, width: 70, padding: '3px 6px' }}
                        value={ir.reference?.angle ?? 0}
                        onChange={(e) => updateIr((prev) => ({ ...prev, reference: { ...(prev.reference || {}), angle: e.target.value } }))}
                      />
                      <span style={{ color: 'var(--muted)' }}>°</span>
                      <Button variant="secondary" onClick={addPhasor}>＋ 相量</Button>
                    </div>
                    <table className="analysis-table">
                      <thead>
                        <tr>{['', '名称', '类型', '幅值', '单位', '角度(°)'].map((head) => (
                          <th key={head} style={{ textAlign: 'left', padding: 3, color: 'var(--muted)', fontWeight: 500 }}>{head}</th>
                        ))}</tr>
                      </thead>
                      <tbody>
                        {(ir.phasors || []).map((item, index) => (
                          <tr key={index}>
                            <td style={{ padding: 3 }}>
                              <Button variant="secondary" style={{ padding: '1px 6px', fontSize: 10 }}
                                onClick={() => updateIr((prev) => ({ ...prev, phasors: (prev.phasors || []).filter((_, i) => i !== index) }))}>删</Button>
                            </td>
                            <td style={{ padding: 3 }}><input style={{ ...INPUT, padding: '3px 6px' }} value={item.label || ''} onChange={(e) => updatePhasor(index, { label: e.target.value })} /></td>
                            <td style={{ padding: 3 }}>
                              <select style={{ ...INPUT, padding: '3px 6px' }} value={item.quantity || 'voltage'} onChange={(e) => updatePhasor(index, { quantity: e.target.value })}>
                                <option value="voltage">电压</option>
                                <option value="current">电流</option>
                              </select>
                            </td>
                            <td style={{ padding: 3 }}><input style={{ ...INPUT, padding: '3px 6px' }} value={item.magnitude ?? ''} onChange={(e) => updatePhasor(index, { magnitude: e.target.value })} /></td>
                            <td style={{ padding: 3 }}><input style={{ ...INPUT, width: 56, padding: '3px 6px' }} value={item.unit || ''} onChange={(e) => updatePhasor(index, { unit: e.target.value })} /></td>
                            <td style={{ padding: 3 }}><input style={{ ...INPUT, padding: '3px 6px' }} value={item.angle ?? 0} onChange={(e) => updatePhasor(index, { angle: e.target.value })} /></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : isPower ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 5 }}>
                        <strong style={{ fontSize: 12 }}>节点 / 母线</strong>
                        <Button variant="secondary" onClick={() => addNode('B')}>＋ 节点</Button>
                      </div>
                      <table className="analysis-table">
                        <thead><tr>{['', 'id', '名称', '电压(kV)', 'x', 'y'].map((head) => <th key={head} style={{ textAlign: 'left', padding: 3, color: 'var(--muted)', fontWeight: 500 }}>{head}</th>)}</tr></thead>
                        <tbody>
                          {(ir.nodes || []).map((node, index) => (
                            <tr key={`${node.id}-${index}`}>
                              <td style={{ padding: 3 }}>
                                <Button variant="secondary" style={{ padding: '1px 6px', fontSize: 10 }}
                                  onClick={() => updateIr((prev) => ({ ...prev, nodes: (prev.nodes || []).filter((_, i) => i !== index) }))}>删</Button>
                              </td>
                              <td style={{ padding: 3 }}><input style={{ ...INPUT, padding: '3px 6px' }} value={node.id || ''} onChange={(e) => updatePowerNode(index, { id: e.target.value })} /></td>
                              <td style={{ padding: 3 }}><input style={{ ...INPUT, padding: '3px 6px' }} value={node.label || ''} onChange={(e) => updatePowerNode(index, { label: e.target.value })} /></td>
                              <td style={{ padding: 3 }}><input style={{ ...INPUT, width: 72, padding: '3px 6px' }} value={node.voltageKV ?? ''} onChange={(e) => updatePowerNode(index, { voltageKV: Number(e.target.value) || 0 })} /></td>
                              <td style={{ padding: 3 }}><input style={{ ...INPUT, width: 56, padding: '3px 6px' }} value={node.x ?? 0} onChange={(e) => updatePowerNode(index, { x: Number(e.target.value) || 0 })} /></td>
                              <td style={{ padding: 3 }}><input style={{ ...INPUT, width: 56, padding: '3px 6px' }} value={node.y ?? 0} onChange={(e) => updatePowerNode(index, { y: Number(e.target.value) || 0 })} /></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 5 }}>
                        <strong style={{ fontSize: 12 }}>元件与参数</strong>
                        <Button variant="secondary" onClick={addPowerElement}>＋ 元件</Button>
                        <span style={{ fontSize: 10.5, color: 'var(--muted)' }}>置信度低于 0.7 的元件在画布上标 ⚠</span>
                      </div>
                      <table className="analysis-table">
                        <thead><tr>{['', 'id', '类型', 'from', 'to', '参数'].map((head) => <th key={head} style={{ textAlign: 'left', padding: 3, color: 'var(--muted)', fontWeight: 500 }}>{head}</th>)}</tr></thead>
                        <tbody>
                          {(ir.elements || []).map((element, index) => {
                            const fields = POWER_PARAM_FIELDS[element.type] || [];
                            return (
                              <tr key={`${element.id}-${index}`}>
                                <td style={{ padding: 3 }}>
                                  <Button variant="secondary" style={{ padding: '1px 6px', fontSize: 10 }} onClick={() => removeElement(index)}>删</Button>
                                </td>
                                <td style={{ padding: 3 }}><input style={{ ...INPUT, width: 58, padding: '3px 6px' }} value={element.id || ''} onChange={(e) => updatePowerElement(index, { id: e.target.value })} /></td>
                                <td style={{ padding: 3 }}>
                                  <select style={{ ...INPUT, padding: '3px 6px' }} value={element.type || 'line'} onChange={(e) => updatePowerElement(index, { type: e.target.value })}>
                                    {POWER_ELEMENT_TYPES.map((type) => <option key={type.id} value={type.id}>{type.label}</option>)}
                                  </select>
                                </td>
                                <td style={{ padding: 3 }}>
                                  <select style={{ ...INPUT, width: 72, padding: '3px 6px' }} value={element.from || ''} onChange={(e) => updatePowerElement(index, { from: e.target.value })}>
                                    <option value="">—</option>
                                    {(ir.nodes || []).map((node) => <option key={node.id} value={node.id}>{node.label || node.id}</option>)}
                                  </select>
                                </td>
                                <td style={{ padding: 3 }}>
                                  <select style={{ ...INPUT, width: 72, padding: '3px 6px' }} value={element.to || ''} onChange={(e) => updatePowerElement(index, { to: e.target.value })}>
                                    <option value="">—</option>
                                    {(ir.nodes || []).map((node) => <option key={node.id} value={node.id}>{node.label || node.id}</option>)}
                                  </select>
                                </td>
                                <td style={{ padding: 3, minWidth: 240 }}>
                                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                                    {fields.map(([key, label]) => (
                                      <label key={key} style={{ fontSize: 9.5, color: 'var(--muted)' }}>
                                        {label}
                                        <input style={{ ...INPUT, width: 62, padding: '2px 4px' }} value={element.params?.[key] ?? ''} onChange={(e) => updatePowerParam(index, key, e.target.value)} />
                                      </label>
                                    ))}
                                  </div>
                                  {element.confidence !== undefined ? (
                                    <div style={{ fontSize: 9.5, color: element.confidence < 0.7 ? 'var(--warning, #b45309)' : 'var(--muted)' }}>
                                      置信度 {Math.round(Number(element.confidence) * 100)}%
                                    </div>
                                  ) : null}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : isOneLine ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 5 }}>
                        <strong style={{ fontSize: 12 }}>母线</strong>
                        <Button variant="secondary" onClick={addBus}>＋ 母线</Button>
                      </div>
                      <table className="analysis-table">
                        <thead><tr>{['', 'id', '名称', '电压(kV)'].map((head) => <th key={head} style={{ textAlign: 'left', padding: 3, color: 'var(--muted)', fontWeight: 500 }}>{head}</th>)}</tr></thead>
                        <tbody>
                          {(ir.buses || []).map((bus, index) => (
                            <tr key={index}>
                              <td style={{ padding: 3 }}>
                                <Button variant="secondary" style={{ padding: '1px 6px', fontSize: 10 }}
                                  onClick={() => updateIr((prev) => ({ ...prev, buses: (prev.buses || []).filter((_, i) => i !== index) }))}>删</Button>
                              </td>
                              <td style={{ padding: 3 }}><input style={{ ...INPUT, padding: '3px 6px' }} value={bus.id || ''} onChange={(e) => updateBus(index, { id: e.target.value })} /></td>
                              <td style={{ padding: 3 }}><input style={{ ...INPUT, padding: '3px 6px' }} value={bus.label || ''} onChange={(e) => updateBus(index, { label: e.target.value })} /></td>
                              <td style={{ padding: 3 }}><input style={{ ...INPUT, padding: '3px 6px' }} value={bus.voltage ?? ''} onChange={(e) => updateBus(index, { voltage: e.target.value })} /></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 5 }}>
                        <strong style={{ fontSize: 12 }}>支路</strong>
                        <Button variant="secondary" onClick={addBranch}>＋ 支路</Button>
                      </div>
                      <table className="analysis-table">
                        <thead><tr>{['', 'id', '类型', 'from', 'to', 'R(Ω)', 'X(Ω)', '变比'].map((head) => <th key={head} style={{ textAlign: 'left', padding: 3, color: 'var(--muted)', fontWeight: 500 }}>{head}</th>)}</tr></thead>
                        <tbody>
                          {(ir.branches || []).map((branch, index) => (
                            <tr key={index}>
                              <td style={{ padding: 3 }}>
                                <Button variant="secondary" style={{ padding: '1px 6px', fontSize: 10 }}
                                  onClick={() => updateIr((prev) => ({ ...prev, branches: (prev.branches || []).filter((_, i) => i !== index) }))}>删</Button>
                              </td>
                              <td style={{ padding: 3 }}><input style={{ ...INPUT, padding: '3px 6px' }} value={branch.id || ''} onChange={(e) => updateBranch(index, { id: e.target.value })} /></td>
                              <td style={{ padding: 3 }}>
                                <select style={{ ...INPUT, padding: '3px 6px' }} value={branch.type || 'line'} onChange={(e) => updateBranch(index, { type: e.target.value })}>
                                  <option value="line">线路</option>
                                  <option value="transformer">变压器</option>
                                </select>
                              </td>
                              <td style={{ padding: 3 }}><input style={{ ...INPUT, padding: '3px 6px' }} value={branch.from || ''} onChange={(e) => updateBranch(index, { from: e.target.value })} /></td>
                              <td style={{ padding: 3 }}><input style={{ ...INPUT, padding: '3px 6px' }} value={branch.to || ''} onChange={(e) => updateBranch(index, { to: e.target.value })} /></td>
                              <td style={{ padding: 3 }}><input style={{ ...INPUT, padding: '3px 6px' }} value={branch.r ?? ''} onChange={(e) => updateBranch(index, { r: e.target.value })} /></td>
                              <td style={{ padding: 3 }}><input style={{ ...INPUT, padding: '3px 6px' }} value={branch.x ?? ''} onChange={(e) => updateBranch(index, { x: e.target.value })} /></td>
                              <td style={{ padding: 3 }}><input style={{ ...INPUT, padding: '3px 6px' }} value={branch.ratio || ''} onChange={(e) => updateBranch(index, { ratio: e.target.value })} /></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 5 }}>
                        <strong style={{ fontSize: 12 }}>负荷</strong>
                        <Button variant="secondary" onClick={addLoad}>＋ 负荷</Button>
                      </div>
                      <table className="analysis-table">
                        <thead><tr>{['', 'id', '母线', 'P(kW)', '功率因数'].map((head) => <th key={head} style={{ textAlign: 'left', padding: 3, color: 'var(--muted)', fontWeight: 500 }}>{head}</th>)}</tr></thead>
                        <tbody>
                          {(ir.loads || []).map((load, index) => (
                            <tr key={index}>
                              <td style={{ padding: 3 }}>
                                <Button variant="secondary" style={{ padding: '1px 6px', fontSize: 10 }}
                                  onClick={() => updateIr((prev) => ({ ...prev, loads: (prev.loads || []).filter((_, i) => i !== index) }))}>删</Button>
                              </td>
                              <td style={{ padding: 3 }}><input style={{ ...INPUT, padding: '3px 6px' }} value={load.id || ''} onChange={(e) => updateLoad(index, { id: e.target.value })} /></td>
                              <td style={{ padding: 3 }}><input style={{ ...INPUT, padding: '3px 6px' }} value={load.bus || ''} onChange={(e) => updateLoad(index, { bus: e.target.value })} /></td>
                              <td style={{ padding: 3 }}><input style={{ ...INPUT, padding: '3px 6px' }} value={load.p ?? ''} onChange={(e) => updateLoad(index, { p: e.target.value })} /></td>
                              <td style={{ padding: 3 }}><input style={{ ...INPUT, padding: '3px 6px' }} value={load.pf ?? ''} onChange={(e) => updateLoad(index, { pf: e.target.value })} /></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 5 }}>
                        <strong style={{ fontSize: 12 }}>节点</strong>
                        <Button variant="secondary" onClick={() => addNode('n')}>＋ 节点</Button>
                      </div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {nodes.map((node, index) => (
                          <div key={index} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
                            <span style={{ color: 'var(--muted)' }}>{node.id}</span>
                            <input
                              style={{ ...INPUT, width: 70, padding: '3px 6px' }}
                              value={node.label || ''}
                              placeholder="显示名"
                              onChange={(event) => updateIr((prev) => ({
                                ...prev,
                                nodes: (prev.nodes || []).map((item, i) => (i === index ? { ...item, label: event.target.value } : item)),
                              }))}
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 5 }}>
                        <strong style={{ fontSize: 12 }}>元件与连接</strong>
                        <Button variant="secondary" onClick={addElement}>＋ 元件</Button>
                      </div>
                      <table className="analysis-table">
                        <thead>
                          <tr>{['', 'id', '类型', 'from', 'to', '数值', '单位', '状态'].map((head) => (
                            <th key={head} style={{ textAlign: 'left', padding: 3, color: 'var(--muted)', fontWeight: 500 }}>{head}</th>
                          ))}</tr>
                        </thead>
                        <tbody>
                          {(ir.elements || []).map((element, index) => (
                            <tr key={index}>
                              <td style={{ padding: 3 }}>
                                <Button variant="secondary" style={{ padding: '1px 6px', fontSize: 10 }} onClick={() => removeElement(index)}>删</Button>
                              </td>
                              <td style={{ padding: 3 }}><input style={{ ...INPUT, padding: '3px 6px' }} value={element.id || ''} onChange={(e) => updateElement(index, { id: e.target.value })} /></td>
                              <td style={{ padding: 3 }}>
                                <select style={{ ...INPUT, padding: '3px 6px' }} value={element.type || 'resistor'} onChange={(e) => updateElement(index, { type: e.target.value })}>
                                  {ELEMENT_TYPES.map((type) => <option key={type.id} value={type.id}>{type.label}</option>)}
                                </select>
                              </td>
                              <td style={{ padding: 3 }}>
                                <select style={{ ...INPUT, padding: '3px 6px' }} value={element.from || ''} onChange={(e) => updateElement(index, { from: e.target.value })}>
                                  {nodes.map((node) => <option key={node.id} value={node.id}>{node.label || node.id}</option>)}
                                </select>
                              </td>
                              <td style={{ padding: 3 }}>
                                <select style={{ ...INPUT, padding: '3px 6px' }} value={element.to || ''} onChange={(e) => updateElement(index, { to: e.target.value })}>
                                  {nodes.map((node) => <option key={node.id} value={node.id}>{node.label || node.id}</option>)}
                                </select>
                              </td>
                              <td style={{ padding: 3 }}><input style={{ ...INPUT, padding: '3px 6px' }} value={element.value ?? ''} onChange={(e) => updateElement(index, { value: e.target.value })} /></td>
                              <td style={{ padding: 3 }}><input style={{ ...INPUT, width: 52, padding: '3px 6px' }} value={element.unit || ''} onChange={(e) => updateElement(index, { unit: e.target.value })} /></td>
                              <td style={{ padding: 3 }}>
                                {element.type === 'switch' ? (
                                  <select style={{ ...INPUT, padding: '3px 6px' }} value={element.state || 'closed'} onChange={(e) => updateElement(index, { state: e.target.value })}>
                                    <option value="closed">闭合</option>
                                    <option value="open">断开</option>
                                  </select>
                                ) : <span style={{ color: 'var(--muted)' }}>—</span>}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5 }}>
                      <strong style={{ fontSize: 12 }}>待求端口</strong>
                      <select
                        style={{ ...INPUT, width: 120, padding: '3px 6px' }}
                        value={ir.port?.plus || ''}
                        onChange={(e) => updateIr((prev) => ({ ...prev, port: { plus: e.target.value, minus: prev.port?.minus || '' } }))}
                      >
                        <option value="">不设端口</option>
                        {nodes.map((node) => <option key={node.id} value={node.id}>{node.label || node.id}</option>)}
                      </select>
                      <span style={{ color: 'var(--muted)' }}>→</span>
                      <select
                        style={{ ...INPUT, width: 120, padding: '3px 6px' }}
                        value={ir.port?.minus || ''}
                        onChange={(e) => updateIr((prev) => ({ ...prev, port: { plus: prev.port?.plus || '', minus: e.target.value } }))}
                      >
                        <option value="">—</option>
                        {nodes.map((node) => <option key={node.id} value={node.id}>{node.label || node.id}</option>)}
                      </select>
                    </div>
                  </div>
                )}
                <details style={{ marginTop: 10 }}>
                  <summary style={{ cursor: 'pointer', fontSize: 11, color: 'var(--muted)' }}>查看完整结构化 JSON</summary>
                  <pre style={{ whiteSpace: 'pre-wrap', fontSize: 10.5, maxHeight: 240, overflow: 'auto', background: 'var(--surface-soft)', padding: 8, borderRadius: 8 }}>
                    {JSON.stringify(ir, null, 2)}
                  </pre>
                </details>
              </details>

            <div aria-hidden style={{ height: chatOpen ? 280 : 0, flex: '0 0 auto' }} />
          </>
        )}
        </>
        )}
      </div>

      {/* AI 答疑浮窗：固定在右下角，和解题区各占一块；可放大 / 最小化，最小化只留一个小条 */}
      <div
        style={{
          position: 'fixed',
          right: 20,
          bottom: 18,
          zIndex: 900,
          width: chatOpen ? (chatWide ? 'min(560px, 90vw)' : 348) : 'auto',
          maxWidth: 'calc(100vw - 40px)',
          display: 'flex',
          flexDirection: 'column',
          borderRadius: 12,
          border: '1px solid var(--line)',
          background: 'var(--surface)',
          boxShadow: '0 18px 48px rgba(0,0,0,.32)',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '7px 10px',
            background: 'var(--surface-soft)',
            borderBottom: chatOpen ? '1px solid var(--line)' : 'none',
          }}
        >
          <span style={{ fontSize: 12.5, fontWeight: 700, whiteSpace: 'nowrap' }}>AI 答疑</span>
          {chatOpen ? (
            <span style={{
              fontSize: 9.5,
              padding: '1px 6px',
              borderRadius: 999,
              border: '1px solid var(--line)',
              color: sessionId ? 'var(--accent)' : 'var(--muted)',
              background: 'var(--surface)',
              whiteSpace: 'nowrap',
            }}>
              {sessionId ? '与 AI 答疑页同步' : '发送后建会话'}
            </span>
          ) : null}
          {chatBusy ? <span style={{ fontSize: 9.5, color: 'var(--accent)', whiteSpace: 'nowrap' }}>回答中…</span> : null}
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 5 }}>
            {chatOpen ? (
              <>
                {aiOverlay ? (
                  <Button
                    variant="secondary"
                    style={{ padding: '2px 7px', fontSize: 10 }}
                    onClick={() => setAiOverlay(null)}
                  >清标注</Button>
                ) : null}
                <Button
                  variant="secondary"
                  style={{ padding: '2px 7px', fontSize: 10 }}
                  onClick={() => setChatWide((prev) => !prev)}
                  title={chatWide ? '缩回小窗，方便看计算步骤' : '放大浮窗（不会铺满解题区）'}
                >{chatWide ? '缩小' : '放大'}</Button>
                <Button
                  variant="secondary"
                  style={{ padding: '2px 7px', fontSize: 10 }}
                  onClick={() => setChatOpen(false)}
                  title="最小化到右下角"
                >最小化</Button>
              </>
            ) : (
              <Button
                variant="primary"
                style={{ padding: '2px 9px', fontSize: 10.5 }}
                onClick={() => setChatOpen(true)}
              >展开</Button>
            )}
          </div>
        </div>

        {chatOpen ? (
          <div style={{ display: 'flex', flexDirection: 'column', padding: '8px 10px 10px', minHeight: 0 }}>
            <p style={{ margin: '0 0 6px', fontSize: 10, color: 'var(--muted)', lineHeight: 1.6 }}>
              同一个会话，讲题记忆互通；看不懂哪一步就直接问「这一步为什么能这样化简」。
            </p>

            <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginBottom: 6 }}>
              {(isPhasor
                ? ['电枢电流与励磁电流是什么关系？', '有功增大时，无功和功率因数怎么变？']
                : ['这一步为什么可以这样化简？', '标幺值是怎么归算的？', '精确和近似为什么差这么多？']
              ).map((prompt) => (
                <Button
                  key={prompt}
                  variant="secondary"
                  style={{ padding: '2px 7px', fontSize: 10 }}
                  disabled={chatBusy}
                  onClick={() => askChat(prompt)}
                >{prompt}</Button>
              ))}
            </div>

            <div
              ref={chatListRef}
              onScroll={(event) => {
                const el = event.currentTarget;
                chatStickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
              }}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 7,
                overflow: 'auto',
                marginBottom: 6,
                maxHeight: chatWide ? 'min(52vh, 460px)' : 'min(34vh, 260px)',
                minHeight: 96,
                paddingRight: 2,
              }}
            >
              {!chatMessages.length && !chatStream ? (
                <div style={{ fontSize: 10.5, color: 'var(--muted)', lineHeight: 1.7 }}>
                  {ir ? '还没有对话。可以从上面的快捷问题开始。' : '先识别题目、画出图，再来问会更准。'}
                </div>
              ) : null}
              {chatMessages.map((entry, index) => (
                <div key={entry.id || index} style={{ display: 'flex', justifyContent: entry.role === 'user' ? 'flex-end' : 'flex-start' }}>
                  <div style={{
                    maxWidth: '100%',
                    minWidth: 0,
                    overflowX: 'auto',
                    padding: '7px 10px',
                    borderRadius: 10,
                    background: entry.role === 'user' ? 'var(--accent-soft-bg)' : 'var(--surface-soft)',
                    border: '1px solid var(--line)',
                    fontSize: 12,
                    lineHeight: 1.75,
                  }}>
                    {entry.role === 'assistant'
                      ? <AIMessageContent content={entry.content} citations={entry.meta?.citations || []} />
                      : entry.content}
                  </div>
                </div>
              ))}
              {chatStream ? (
                <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
                  <div style={{
                    maxWidth: '100%',
                    minWidth: 0,
                    overflowX: 'auto',
                    padding: '7px 10px',
                    borderRadius: 10,
                    background: 'var(--surface-soft)',
                    border: '1px solid var(--line)',
                    fontSize: 11.5,
                    lineHeight: 1.7,
                  }}>
                    <AIMessageContent content={chatStream} citations={[]} />
                  </div>
                </div>
              ) : null}
              {chatBusy && !chatStream ? (
                <div style={{ fontSize: 10, color: 'var(--muted)' }}>AI 正在想…</div>
              ) : null}
            </div>

            {chatError ? (
              <div style={{ marginBottom: 6, fontSize: 10.5, color: 'var(--danger)', lineHeight: 1.6 }}>{chatError}</div>
            ) : null}
            {assistError ? (
              <div style={{ marginBottom: 6, fontSize: 10.5, color: 'var(--danger)', lineHeight: 1.6 }}>{assistError}</div>
            ) : null}

            <div style={{ display: 'flex', gap: 6 }}>
              <textarea
                value={chatInput}
                onChange={(event) => setChatInput(event.target.value)}
                onKeyDown={(event) => {
                  const composing = event.nativeEvent?.isComposing || event.isComposing || event.keyCode === 229;
                  if (event.key === 'Enter' && !event.shiftKey && !composing) {
                    event.preventDefault();
                    askChat();
                  }
                }}
                rows={2}
                placeholder={ir ? '问这道题的任何一步，比如「为什么 T1 的标幺值是 0.2083」' : '先识别题目、画出图后再追问'}
                style={{ ...INPUT, resize: 'none', lineHeight: 1.55, fontSize: 11.5 }}
              />
              <Button
                variant="primary"
                style={{ alignSelf: 'stretch', opacity: chatBusy || !chatInput.trim() ? 0.55 : 1 }}
                disabled={chatBusy || !chatInput.trim()}
                onClick={() => askChat()}
              >{chatBusy ? '…' : '发送'}</Button>
            </div>
            {isPhasor && ir && result ? (
              <Button
                variant="secondary"
                style={{ marginTop: 6, padding: '3px 8px', fontSize: 10, alignSelf: 'flex-start', opacity: assistBusy || !chatInput.trim() ? 0.6 : 1 }}
                disabled={assistBusy || !chatInput.trim()}
                onClick={() => askAssist(chatInput)}
                title="把回答里的相量 / 轨迹补画到图上，并同步写进会话"
              >{assistBusy ? '补充中…' : '图上补充（相量 / 轨迹）'}</Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {zoomImage?.url ? (
        <div
          role="presentation"
          onClick={() => setZoomImage(null)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            background: 'rgba(10, 12, 18, 0.86)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            padding: 28,
            cursor: 'zoom-out',
          }}
        >
          <img
            src={zoomImage.url}
            alt={zoomImage.alt || ''}
            style={{ maxWidth: '94vw', maxHeight: '88vh', objectFit: 'contain', background: '#fff', borderRadius: 8 }}
          />
          <div style={{ color: '#e8eaf0', fontSize: 12 }}>{zoomImage.alt || '题目附图'} · 点击任意处关闭</div>
        </div>
      ) : null}

      <FigureNoteDialog
        draft={figureDraft}
        onClose={() => setFigureDraft(null)}
        onDone={(result) => {
          setFigureDraft(null);
          setWarning(result?.url ? '已把图示插入笔记' : '已插入笔记');
        }}
      />
    </section>
  );
}
