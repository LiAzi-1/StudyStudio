import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getAISettings, getRoleSettings, getAIProvider, isAssistantConfigured } from '../store/aiSettings.js';
import { useDialog } from '../components/DialogProvider.jsx';
import AIMessageContent from '../components/AIMessageContent.jsx';
import AIChatImportDialog from '../components/AIChatImportDialog.jsx';
import PhoneUploadDialog from '../components/PhoneUploadDialog.jsx';
import CitationSheet from '../components/CitationSources.jsx';
import Sticker from '../components/Sticker.jsx';
import { describeAction, applyAIAction, buildActionPlan } from '../utils/aiActions.js';
import { ActionPlanView, ActionDiffView } from './AIActionPlan.jsx';
import {
  MAX_ASSISTANT_IMAGES,
  MAX_ASSISTANT_FILES,
  readFileAsBase64,
  readFileAsText,
  isImageFile,
  isTextFile,
  extractClipboardFiles,
  extractDroppedFiles,
} from '../utils/imageInput.js';

const ACTIVE_SESSION_KEY = 'openexam_ai_active_session';
const QUESTION_CONTEXT_KEY = 'openexam_question_context';
// 从学科分析工作台返回时恢复发起会话（一次性）
const RETURN_SESSION_KEY = 'openexam_ai_return_session';
// 从工作台带回的预填问题（只填输入框，不新建会话）
const PREFILL_KEY = 'openexam_ai_prefill';
// 题目页「问 AI」写入的待提问内容：合并成 AIConversation 后曾漏掉消费，导致点按钮只跳页
const AUTOFILL_KEY = 'openexam_ai_autofill';
const DRAFT_KEY = 'openexam_ai_draft_v1';

const SUGGESTIONS = [
  { key: 'explain', icon: 'spark', label: '讲这道题', desc: '一步步拆解思路和容易卡住的步骤', prompt: '请一步一步讲清楚这道题，指出我容易卡住的步骤' },
  { key: 'points', icon: 'book', label: '总结知识点', desc: '整理成可直接存成笔记的清单', prompt: '只总结这类题涉及的知识点和通用解题方法，不要拓展、不要延伸阅读、不要写学习建议或鼓励语，结构清晰能直接存成笔记' },
  { key: 'wrong', icon: 'target', label: '收进错题本', desc: '记录错因，方便以后针对性复习', prompt: '把这轮讲过的题收进错题本，标注我的错因' },
  { key: 'plan', icon: 'calendar', label: '安排今天', desc: '按当前进度调整今天的学习任务', prompt: '根据我现在的进度，帮我调整今天的学习任务' },
];

// 续写指令只随请求发给模型，不落库、不展示，避免污染对话记录
const CONTINUE_PROMPT = '请从上面中断的位置继续输出，不要重复已经写过的内容，不要重新开头，也不要解释自己在续写。';

const parseMeta = (raw) => {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(raw); } catch { return {}; }
};

const normalizeRow = (row) => ({
  id: row.id,
  role: row.role,
  content: row.content || '',
  createdAt: row.created_at,
  meta: parseMeta(row.meta),
});

const stripCitations = (text) => String(text || '').replace(/\[\[C\d+\]\]/g, '');

// 「解题优先打开工作台」：判断这条消息是不是在求解 / 讲题。
// 命中求解意图且存在当前题目时，直接打开 AI 工作台，不再让模型在对话里长篇文字作答。
// 先排除总结知识点、记错题、调计划这类非解题诉求，避免把其它入口也劫持到工作台。
const SOLVE_INTENT_RE = /(讲|讲解|解答|求解|怎么(?:解|算|做|求|想)|如何(?:解|算|做|求)|怎么做|思路|步骤|一步一步|过程|推导|证明|分析|计算|化简|求(?:一下|解|值|出)|答案|对不对|为什么|帮我(?:解|算|做|看|分析)|做一下|解一下|算一下|画|绘|作图|相量|轨迹|励磁|功角|功率因数|电枢|电动势|定性)/;
const NON_SOLVE_INTENT_RE = /(总结|笔记|错题本|错题|错因|收进|归入|归档|调整|安排|计划|进度|学习任务|日程|待办|复习计划|提醒)/;
const isSolveIntent = (text) => {
  const s = String(text || '').trim();
  if (!s) return false;
  if (NON_SOLVE_INTENT_RE.test(s)) return false;
  return SOLVE_INTENT_RE.test(s);
};

const CARD = {
  border: '1px solid var(--line)',
  borderRadius: 12,
  background: 'var(--surface)',
};

const BTN = (primary) => ({
  padding: '6px 12px',
  borderRadius: 8,
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
  border: primary ? '1px solid var(--accent)' : '1px solid var(--line)',
  background: primary ? 'var(--accent)' : 'var(--surface-soft)',
  color: primary ? 'var(--ai-on-accent)' : 'var(--text)',
});

function Icon({ name, size = 14 }) {
  const props = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.7,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  };
  const paths = {
    plus: <path d="M12 5v14M5 12h14" />,
    search: <><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.6-3.6" /></>,
    close: <path d="M6 6l12 12M18 6L6 18" />,
    menu: <path d="M4 7h16M4 12h16M4 17h16" />,
    spark: <><path d="M12 3l1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7L12 3z" /><path d="M18.4 16.4l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7.7-2z" /></>,
    image: <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="8.5" cy="9.5" r="1.4" /><path d="M21 16l-5-5-9 9" /></>,
    phone: <><rect x="7" y="2.5" width="10" height="19" rx="2.4" /><path d="M11 18.5h2" /></>,
    send: <path d="M4 12l16-8-6.2 8L20 20 4 12z" />,
    stop: <rect x="7" y="7" width="10" height="10" rx="2" />,
    copy: <><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 012-2h9" /></>,
    refresh: <><path d="M20 11a8 8 0 10-2.4 5.7" /><path d="M20 4v7h-7" /></>,
    more: <><circle cx="5" cy="12" r="1.3" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none" /><circle cx="19" cy="12" r="1.3" fill="currentColor" stroke="none" /></>,
    pin: <><path d="M9 3h6l-1 6 4 3v2H6v-2l4-3-1-6z" /><path d="M12 14v7" /></>,
    edit: <path d="M4 20h4L19 9l-4-4L4 16v4z" />,
    trash: <><path d="M4 7h16M9 7V4h6v3M7 7l1.2 13h7.6L17 7" /></>,
    settings: <><circle cx="12" cy="12" r="2.8" /><path d="M19 12a7 7 0 00-.1-1.2l2-1.5-2-3.4-2.3 1a7 7 0 00-2-1.2L14.2 3h-4.4l-.4 2.7a7 7 0 00-2 1.2l-2.3-1-2 3.4 2 1.5A7 7 0 007 12c0 .4 0 .8.1 1.2l-2 1.5 2 3.4 2.3-1a7 7 0 002 1.2l.4 2.7h4.4l.4-2.7a7 7 0 002-1.2l2.3 1 2-3.4-2-1.5c.1-.4.1-.8.1-1.2z" /></>,
    chevron: <path d="M6 9l6 6 6-6" />,
    arrowDown: <path d="M12 5v14M6 13l6 6 6-6" />,
    alert: <><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5.5M12 16.4v.1" /></>,
    book: <><path d="M4 5.5A2.5 2.5 0 016.5 3H20v15H6.5A2.5 2.5 0 004 20.5v-15z" /><path d="M4 20.5A2.5 2.5 0 016.5 18H20" /></>,
    target: <><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="3" /></>,
    calendar: <><rect x="3.5" y="5" width="17" height="16" rx="2" /><path d="M8 3v4M16 3v4M3.5 10h17" /></>,
    check: <path d="M5 12.5l4.5 4.5L19 7" />,
    file: <><path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8l-5-5z" /><path d="M14 3v5h5" /><path d="M9 13h6M9 17h6" /></>,
  };
  return <svg {...props}>{paths[name] || null}</svg>;
}

function Modal({ title, children, onClose, footer }) {
  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 60, background: 'rgba(8,14,24,0.55)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24,
    }} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose?.(); }}>
      <div style={{ width: 'min(620px, 100%)', maxHeight: '82vh', overflow: 'auto', ...CARD, padding: 20, background: 'var(--surface-elevated)' }}>
        <div style={{ display: 'flex', alignItems: 'center', marginBottom: 14 }}>
          <strong style={{ fontSize: 14 }}>{title}</strong>
          <button type="button" onClick={onClose} style={{ marginLeft: 'auto', border: 'none', background: 'transparent', color: 'var(--muted)', cursor: 'pointer', fontSize: 16 }}>×</button>
        </div>
        {children}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>{footer}</div>
      </div>
    </div>
  );
}

export default function AIConversation({ onNavigate, incomingSubjectId = '', onOpenSettings, onOpenAnalysis, returnToken = 0 }) {
  const { toast, confirm, prompt } = useDialog();
  const [subjects, setSubjects] = useState([]);
  const [sessions, setSessions] = useState([]);
  const [activeId, setActiveId] = useState('');
  const [messages, setMessages] = useState([]);
  // 去设置配好 AI 再回来时，不丢掉已经打了一半的问题
  const [input, setInput] = useState(() => {
    try { return sessionStorage.getItem(DRAFT_KEY) || ''; } catch { return ''; }
  });
  const [images, setImages] = useState([]);
  // 文本型文件附件（txt/md/代码/csv/json…）：内容会拼进提问送给模型，名称随消息持久化用于展示
  const [files, setFiles] = useState([]);
  const [loading, setLoading] = useState(false);
  const [streamText, setStreamText] = useState('');
  const [subjectId, setSubjectId] = useState(incomingSubjectId || '');
  const [pinnedContext, setPinnedContext] = useState(null);
  const [citation, setCitation] = useState(null);
  const [modal, setModal] = useState(null);
  const [imageStats, setImageStats] = useState(null);
  const [importOpen, setImportOpen] = useState(false);
  const [phoneOpen, setPhoneOpen] = useState(false);
  const [planChoices, setPlanChoices] = useState({});
  // 会话搜索：null 表示未搜索，直接用全量列表
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState(null);
  const [editing, setEditing] = useState(null);
  // 每条用户消息选中的回答版本下标；缺省展示最新一版
  const [versionPick, setVersionPick] = useState({});
  const [showJump, setShowJump] = useState(false);
  const [streamMode, setStreamMode] = useState('new');
  // 当前科目可用的学科分析插件（按科目匹配 + 已启用）；为空时完全不出现入口
  const [analysisPlugins, setAnalysisPlugins] = useState([]);
  const [loadWarning, setLoadWarning] = useState('');
  // 本轮生成刚产出的「打开工作台」请求：done 时立刻置入，由下方 effect 消费并自动进入工作台
  const [autoOpenReq, setAutoOpenReq] = useState(null);
  const [slowResponse, setSlowResponse] = useState(false);
  // 抽屉 / 模型胶囊 / 消息更多菜单 / 失败重试 / 拖拽高亮（纯界面状态，不落库）
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const [menuId, setMenuId] = useState('');
  const [sendError, setSendError] = useState(null);
  const [dragging, setDragging] = useState(false);

  const activeIdRef = useRef('');
  const loadingRef = useRef(false);
  const requestIdRef = useRef('');
  const streamTextRef = useRef('');
  const listRef = useRef(null);
  const fileRef = useRef(null);
  const textFileRef = useRef(null);
  const inputRef = useRef(null);
  const searchRef = useRef(null);
  // 「问 AI」带入问题后聚焦输入框，让用户直接按 Enter 发送
  const focusInputRef = useRef(false);
  const planBuildingRef = useRef(new Set());
  const pendingRef = useRef(null);
  // 上一次发送的完整参数：流式中断 / 空回答 / 请求失败时用于「重试」
  const lastAttemptRef = useRef(null);
  const stickRef = useRef(true);
  const searchQueryRef = useRef('');
  // 「问 AI」带过来的题目所属科目：创建会话时直接写进 subject_id
  const pendingSubjectRef = useRef('');

  useEffect(() => {
    try {
      if (input) sessionStorage.setItem(DRAFT_KEY, input);
      else sessionStorage.removeItem(DRAFT_KEY);
    } catch { /* 存不下只影响跨页保留草稿 */ }
  }, [input]);

  // 每次进入页面重新判断：用户可能刚从设置里配置好模型
  const assistantConfigured = isAssistantConfigured();

  const loadSubjects = useCallback(async () => {
    try {
      const list = await window.openexam?.subject?.list?.();
      setSubjects(Array.isArray(list) ? list : []);
    } catch (error) {
      // 失败保留上一次成功列表，不要把「加载失败」伪装成「没有科目」
      setLoadWarning(`科目列表加载失败：${error?.message || error}`);
    }
  }, []);

  const loadSessions = useCallback(async () => {
    try {
      const list = await window.openexam?.db?.getAIChatSessions?.(100);
      const rows = Array.isArray(list) ? list : [];
      setSessions(rows);
      return rows;
    } catch (error) {
      setLoadWarning(`会话列表加载失败：${error?.message || error}`);
      return [];
    }
  }, []);

  const loadMessages = useCallback(async (sessionId) => {
    if (!sessionId) { setMessages([]); return; }
    try {
      const rows = await window.openexam?.db?.getAIChatMessages?.(sessionId, 500);
      setMessages(Array.isArray(rows) ? rows.map(normalizeRow) : []);
    } catch (error) {
      setLoadWarning(`消息加载失败：${error?.message || error}`);
    }
  }, []);

  // 搜索态下刷新列表要连搜索结果一起重算，否则重命名 / 置顶后列表还是旧的
  const refreshList = useCallback(async () => {
    const rows = await loadSessions();
    const keyword = searchQueryRef.current.trim();
    if (keyword) {
      try {
        const found = await window.openexam?.db?.searchAIChatSessions?.(keyword, 100);
        setSearchResults(Array.isArray(found) ? found : []);
      } catch (error) {
        setLoadWarning(`搜索会话失败：${error?.message || error}`);
      }
    }
    return rows;
  }, [loadSessions]);

  useEffect(() => {
    searchQueryRef.current = searchQuery;
    const keyword = searchQuery.trim();
    if (!keyword) {
      setSearchResults(null);
      return undefined;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const found = await window.openexam?.db?.searchAIChatSessions?.(keyword, 100);
        if (!cancelled) setSearchResults(Array.isArray(found) ? found : []);
      } catch (error) {
        // 搜索失败保留上一次结果，不显示成「没有结果」
        if (!cancelled) setLoadWarning(`搜索会话失败：${error?.message || error}`);
      }
    }, 220);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [searchQuery]);

  const selectSession = useCallback(async (sessionId, rows = []) => {
    const target = rows.find((item) => item.id === sessionId);
    setActiveId(sessionId || '');
    activeIdRef.current = sessionId || '';
    setVersionPick({});
    setEditing(null);
    setPinnedContext(parseMeta(target?.context_json)?.questionId ? parseMeta(target.context_json) : null);
    if (sessionId) {
      localStorage.setItem(ACTIVE_SESSION_KEY, sessionId);
      await loadMessages(sessionId);
      try {
        const stats = await window.openexam?.aiChat?.imageStats?.(sessionId);
        setImageStats(stats || null);
      } catch { setImageStats(null); }
    } else {
      setMessages([]);
    }
    stickRef.current = true;
    setShowJump(false);
    // 窄屏选中会话后自动收起抽屉，避免遮挡对话
    if (typeof window !== 'undefined' && window.innerWidth <= 1120) setSidebarOpen(false);
  }, [loadMessages]);

  useEffect(() => {
    let cancelled = false;

    // 先同步消费「题目页问 AI」写入的 localStorage，再做 IPC 刷新。
    // 之前放在 await 之后，用户在加载期间按回车会丢掉题目上下文（第一轮答「没收到题目」）。
    let pendingAsk = null;
    try {
      const rawAsk = localStorage.getItem(AUTOFILL_KEY);
      if (rawAsk) {
        pendingAsk = JSON.parse(rawAsk);
        localStorage.removeItem(AUTOFILL_KEY);
      }
    } catch { /* 忽略 */ }

    // 工作台「返回会话 / 记入笔记」带回的一次性恢复信息
    let returnSessionId = '';
    let prefillPrompt = '';
    try {
      returnSessionId = String(localStorage.getItem(RETURN_SESSION_KEY) || '').trim();
      const rawPrefill = localStorage.getItem(PREFILL_KEY);
      if (rawPrefill) {
        prefillPrompt = String(JSON.parse(rawPrefill)?.prompt || '');
      }
    } catch { /* 忽略 */ }
    try {
      localStorage.removeItem(RETURN_SESSION_KEY);
      localStorage.removeItem(PREFILL_KEY);
    } catch { /* 忽略 */ }

    // 只有确实带着「待提问」时才恢复题目上下文；否则保持空白新会话，避免挂上上次的旧题
    if (pendingAsk?.prompt) {
      // 题库新提问优先：清掉工作台带回的会话恢复信息
      returnSessionId = '';
      prefillPrompt = '';
      let pendingContext = null;
      try {
        const raw = localStorage.getItem(QUESTION_CONTEXT_KEY);
        pendingContext = raw ? JSON.parse(raw) : null;
      } catch { /* 忽略 */ }

      if (pendingContext?.questionId) {
        setPinnedContext(pendingContext);
        localStorage.removeItem(QUESTION_CONTEXT_KEY);
        const nextSubject = String(pendingContext.subjectId || pendingContext.subject_id || '').trim();
        if (nextSubject) {
          pendingSubjectRef.current = nextSubject;
          setSubjectId(nextSubject);
        }
      }

      // 从题库跳过来必须是一次独立提问：清掉当前会话与消息，发送时新建会话
      setActiveId('');
      activeIdRef.current = '';
      setMessages([]);
      setStreamText('');
      streamTextRef.current = '';
      setEditing(null);
      localStorage.removeItem(ACTIVE_SESSION_KEY);
      setInput(String(pendingAsk.prompt));
      focusInputRef.current = true;
      if (!isAssistantConfigured()) {
        toast({
          title: 'AI 还没配置',
          message: '题目已带入，但讲题需要模型：请到「设置 → AI 模型」配置「老师」或「识图」角色。',
          tone: 'warning',
        });
      }
    }

    (async () => {
      await loadSubjects();
      // 只刷新左侧会话列表，不自动恢复上一次会话：打开助教页默认就是空白新会话
      const rows = await loadSessions();
      if (cancelled) return;
      if (returnSessionId) {
        const target = rows.find((item) => item.id === returnSessionId);
        if (target) {
          await selectSession(returnSessionId, rows);
          if (target.subject_id) setSubjectId(target.subject_id);
        }
      }
      if (prefillPrompt) {
        setInput(prefillPrompt);
        focusInputRef.current = true;
      }
    })();
    return () => { cancelled = true; };
  }, [loadSessions, loadSubjects, selectSession, toast, returnToken]);

  // 预填问题后把焦点交给输入框；等 React 把 value 写进 textarea 再聚焦
  useEffect(() => {
    if (!focusInputRef.current) return;
    focusInputRef.current = false;
    const timer = setTimeout(() => inputRef.current?.focus?.(), 60);
    return () => clearTimeout(timer);
  }, [input]);

  useEffect(() => {
    if (incomingSubjectId) setSubjectId(incomingSubjectId);
  }, [incomingSubjectId]);

  useEffect(() => { activeIdRef.current = activeId; }, [activeId]);
  useEffect(() => { loadingRef.current = loading; }, [loading]);
  useEffect(() => { streamTextRef.current = streamText; }, [streamText]);

  // 30 秒内没有首个增量时提示「仍在等待，可停止」，避免用户以为卡死
  useEffect(() => {
    if (!loading) {
      setSlowResponse(false);
      return undefined;
    }
    const timer = setTimeout(() => setSlowResponse(true), 30000);
    return () => clearTimeout(timer);
  }, [loading]);

  // 只有用户本来就贴着底部时才自动跟随，否则不打断向上翻阅
  useEffect(() => {
    if (!listRef.current || !stickRef.current) return;
    listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [messages, streamText]);

  const handleListScroll = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distance < 80;
    stickRef.current = nearBottom;
    setShowJump(!nearBottom);
  }, []);

  const jumpToBottom = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    stickRef.current = true;
    setShowJump(false);
  }, []);

  /**
   * 一问多答：回答按 meta.replyTo 归到对应的用户消息下。
   * 老数据没有 replyTo 时按位置回退到上一条用户消息，保证历史会话照常显示。
   */
  const groups = useMemo(() => {
    const list = [];
    const byUserId = new Map();
    let current = null;
    for (const message of messages) {
      if (message.role === 'user') {
        const group = { user: message, replies: [] };
        list.push(group);
        byUserId.set(message.id, group);
        current = group;
        continue;
      }
      const target = message.meta?.replyTo ? byUserId.get(message.meta.replyTo) : null;
      if (target) { target.replies.push(message); continue; }
      if (current) { current.replies.push(message); continue; }
      list.push({ user: null, replies: [message] });
    }
    return list;
  }, [messages]);

  const pickReply = useCallback((group) => {
    if (!group?.replies?.length) return null;
    const total = group.replies.length;
    const chosen = group.user ? versionPick[group.user.id] : undefined;
    const index = Number.isInteger(chosen) ? Math.min(Math.max(chosen, 0), total - 1) : total - 1;
    return { message: group.replies[index], index, total };
  }, [versionPick]);

  /**
   * 生成上下文：按轮次取当前展示的那版回答，跳过被中断的残稿。
   * includeUser=false 时停在指定用户消息之前（编辑重发用，等价于从这条消息分叉）。
   */
  const buildHistory = useCallback((upToUserId, { includeUser = true } = {}) => {
    const out = [];
    for (const group of groups) {
      if (group.user && upToUserId && group.user.id === upToUserId) {
        if (includeUser) out.push({ role: 'user', content: group.user.content });
        break;
      }
      if (group.user) out.push({ role: 'user', content: group.user.content });
      const picked = pickReply(group);
      if (picked?.message?.content && !picked.message.meta?.interrupted) {
        out.push({ role: 'assistant', content: picked.message.content });
      }
    }
    return out;
  }, [groups, pickReply]);

  const patchMessage = useCallback((messageId, patch) => {
    setMessages((prev) => prev.map((item) => (item.id === messageId ? { ...item, meta: { ...item.meta, ...patch } } : item)));
  }, []);

  const saveAssistantMessage = useCallback(async ({ sessionId, replyTo, content, meta }) => {
    const payloadMeta = { ...meta };
    if (replyTo) payloadMeta.replyTo = replyTo;
    try {
      const saved = await window.openexam.db.addAIChatMessage({ sessionId, role: 'assistant', content, meta: payloadMeta });
      const row = normalizeRow(saved);
      // 生成期间用户可能已经切到别的会话，别把消息追加到当前列表里
      if (activeIdRef.current === sessionId) setMessages((prev) => [...prev, row]);
      return row;
    } catch (error) {
      toast({ title: '保存回复失败', message: error?.message || String(error), tone: 'warning' });
      return null;
    }
  }, [toast]);

  const handleEvent = useCallback(async (payload) => {
    if (!payload || payload.requestId !== requestIdRef.current) return;
    if (payload.type === 'delta') {
      const next = streamTextRef.current + String(payload.delta || '');
      streamTextRef.current = next;
      setStreamText(next);
      return;
    }

    const pending = pendingRef.current;
    if (payload.type === 'cancelled') {
      setLoading(false);
      loadingRef.current = false;
      // 中断前已经吐出来的内容落库为「中断版」，用户可以据此继续生成
      const partial = String(streamTextRef.current || '').trim();
      setStreamText('');
      streamTextRef.current = '';
      requestIdRef.current = '';
      pendingRef.current = null;
      setStreamMode('new');
      if (partial && pending?.sessionId) {
        await saveAssistantMessage({
          sessionId: pending.sessionId,
          replyTo: pending.replyTo,
          content: (pending.prefix || '') + partial,
          meta: { interrupted: true, model: '', role: '' },
        });
        if (pending.replyTo) {
          setVersionPick((prev) => {
            if (!(pending.replyTo in prev)) return prev;
            const next = { ...prev };
            delete next[pending.replyTo];
            return next;
          });
        }
        await refreshList();
      }
      toast({ message: '已停止生成', tone: 'info' });
      return;
    }
    if (payload.type === 'error') {
      setLoading(false);
      loadingRef.current = false;
      setStreamText('');
      streamTextRef.current = '';
      requestIdRef.current = '';
      pendingRef.current = null;
      setStreamMode('new');
      setSendError({ title: 'AI 请求失败', message: payload.error || '未知错误' });
      toast({ title: 'AI 请求失败', message: payload.error || '未知错误', tone: 'danger' });
      return;
    }
    if (payload.type !== 'done') return;

    setLoading(false);
    loadingRef.current = false;
    const sessionId = pending?.sessionId || activeIdRef.current;
    const text = String(payload.content || '').trim();
    requestIdRef.current = '';
    pendingRef.current = null;
    setStreamMode('new');
    if (!sessionId || !text) {
      setStreamText('');
      streamTextRef.current = '';
      if (sessionId) {
        setSendError({ title: '模型没有返回内容', message: '这次回答是空的，可以重试一次，或到设置里换一个模型。' });
      }
      return;
    }
    const meta = {
      citations: payload.citations || [],
      action: payload.action || null,
      actionStatus: payload.action ? 'pending' : '',
      actionResult: '',
      actionHint: payload.actionError || '',
      model: payload.model || '',
      role: payload.role || '',
    };
    await saveAssistantMessage({
      sessionId,
      replyTo: pending?.replyTo || '',
      content: (pending?.prefix || '') + text,
      meta,
    });
    // 「解题优先打开工作台」：本轮回答要求打开分析插件时，立即触发自动进入 AI 工作台。
    // 直接在这里置入请求、由下方 effect 消费，不依赖消息列表变化时机，避免漏触发/历史误触发。
    // 仅当用户仍停留在本会话时才自动跳转，避免生成期间切走后被强行拉进工作台。
    if (meta.action?.type === 'run_analysis_plugin' && activeIdRef.current === sessionId) {
      setAutoOpenReq({ replyTo: pending?.replyTo || '', sessionId });
    }
    // 新一轮回答落库后回到最新版本，避免用户停留在旧版上以为没生成
    if (pending?.replyTo) {
      setVersionPick((prev) => {
        if (!(pending.replyTo in prev)) return prev;
        const next = { ...prev };
        delete next[pending.replyTo];
        return next;
      });
    }
    setStreamText('');
    streamTextRef.current = '';
    if (payload.warning) toast({ message: payload.warning, tone: 'info' });
    await refreshList();
  }, [refreshList, saveAssistantMessage, toast]);

  useEffect(() => {
    const off = window.openexam?.aiChat?.onEvent?.(handleEvent);
    return () => off?.();
  }, [handleEvent]);

  /**
   * 分析窗口在另一块窗口里往同一会话写消息时，这里要跟上：
   * 只重拉当前会话的消息，不动输入框和滚动位置之外的任何状态。
   */
  useEffect(() => {
    const off = window.openexam?.aiChat?.onSessionTouched?.((payload) => {
      const touched = String(payload?.sessionId || '').trim();
      if (!touched || touched !== activeIdRef.current) return;
      if (loadingRef.current || streamTextRef.current) return;
      loadMessages(touched).catch(() => {});
    });
    return () => off?.();
  }, [loadMessages]);

  /** 统一发起一次生成；replyTo 指向这条回答所属的用户消息 */
  const startGeneration = useCallback(async ({ history, replyTo, sessionId, sendImages = [], prefix = '', mode = 'new' }) => {
    lastAttemptRef.current = { history, replyTo, sessionId, sendImages, prefix, mode };
    setSendError(null);
    const requestId = `aichat_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    requestIdRef.current = requestId;
    pendingRef.current = { sessionId, replyTo: replyTo || '', prefix: prefix || '' };
    streamTextRef.current = '';
    setStreamText('');
    setStreamMode(mode);
    setLoading(true);
    loadingRef.current = true;

    // 会话已有绑定科目时以会话为准：插件注入、题库回写都依赖这个 id，
    // 否则打开历史会话但没有重新选科目时，模型看不到学科分析插件。
    const sessionSubjectId = sessions.find((item) => item.id === sessionId)?.subject_id || subjectId || null;
    let res = null;
    try {
      res = await window.openexam.aiChat.chatStreamStart({
        requestId,
        sessionId,
        settings: getAISettings(),
        messages: history,
        images: sendImages.map(({ base64, mimeType }) => ({ base64, mimeType })),
        subjectId: sessionSubjectId,
        questionContext: pinnedContext || null,
      });
    } catch (error) {
      res = { success: false, error: error?.message || String(error) };
    }
    if (!res?.success) {
      setLoading(false);
      loadingRef.current = false;
      setStreamMode('new');
      requestIdRef.current = '';
      pendingRef.current = null;
      setSendError({ title: '发送失败', message: res?.error || '未知错误' });
      toast({ title: '发送失败', message: res?.error || '未知错误', tone: 'danger' });
      await refreshList();
      return false;
    }
    await refreshList();
    return true;
  }, [pinnedContext, refreshList, sessions, subjectId, toast]);

  const ensureSession = useCallback(async (firstText) => {
    if (activeIdRef.current) return activeIdRef.current;
    // 从题目页过来时用「第 N 题 · 试卷名」做标题，比统一的提问模板更好检索
    const title = pinnedContext
      ? `第${pinnedContext.index || '?'}题 · ${String(pinnedContext.paperTitle || '答疑').trim()}`.slice(0, 40)
      : (String(firstText || '').replace(/\s+/g, ' ').trim().slice(0, 24) || '新会话');
    // 科目：优先左侧选择器（用户在界面上可改），其次题目上下文带来的科目
    const sessionSubjectId = subjectId || pendingSubjectRef.current || null;
    const session = await window.openexam.db.createAIChatSession({ title, subjectId: sessionSubjectId });
    pendingSubjectRef.current = '';
    const rows = await loadSessions();
    setActiveId(session.id);
    activeIdRef.current = session.id;
    localStorage.setItem(ACTIVE_SESSION_KEY, session.id);
    setSessions(rows.length ? rows : [session]);
    return session.id;
  }, [loadSessions, pinnedContext, subjectId]);

  /**
   * 打开分析工作台前先把会话落实：
   * 从题库「问 AI」过来时可能还没发过消息、没有会话，如果直接打开工作台，
   * 求解结果就没有会话可绑定，这道题也就不会被记录。
   * 这里先建会话并把锁定题目写进 context，再带着 sessionId / questionId 进入工作台。
   */
  const openAnalysisWithSession = useCallback(async (pluginIdentifier, seedBase = {}) => {
    if (!onOpenAnalysis) return;
    let sessionId = activeIdRef.current || activeId || '';
    const question = pinnedContext;
    const seedText = String(seedBase?.text || '').trim();
    if (!sessionId && (question?.questionId || seedText)) {
      try {
        sessionId = await ensureSession(seedText || String(question?.content || ''));
        if (question?.questionId) {
          await window.openexam.aiChat.setSessionContext({ sessionId, context: question });
          localStorage.removeItem(QUESTION_CONTEXT_KEY);
        }
      } catch (error) {
        toast({ title: '创建会话失败', message: error?.message || String(error), tone: 'danger' });
      }
    }
    const sessionSubjectId = sessions.find((item) => item.id === sessionId)?.subject_id
      || subjectId
      || pinnedContext?.subjectId
      || '';
    const opened = await onOpenAnalysis(pluginIdentifier, {
      ...seedBase,
      sessionId,
      subjectId: sessionSubjectId,
      questionId: String(question?.questionId || ''),
    });
    if (opened?.mode === 'window') {
      toast({
        title: '分析窗口已打开',
        message: '电路图、分步化简和计算步骤在新窗口里，可拖动 / 缩放 / 最小化；这个窗口留着答疑，两边对话互通。',
        tone: 'success',
        duration: 5200,
      });
    }
  }, [activeId, ensureSession, onOpenAnalysis, pinnedContext, sessions, subjectId, toast]);

  // 题目自带插图是 openexam-asset:// 引用，分析插件只接受 {base64, mimeType}。
  // 合并「输入区暂存的图」「题目上下文里的图」「本条消息已落盘的图」三类，按内容去重后转成 base64。
  // 注意：聊天框上传的图发送后 base64 清空、只留磁盘路径，所以必须能从 extraImages 读回，
  // 否则点「打开 AI 工作台」时图片丢失（历史 bug）。
  const resolveContextImages = useCallback(async (extraImages = []) => {
    const list = [];
    const seen = new Set();
    const add = (image) => {
      if (!image?.base64) return;
      const key = `${image.base64.length}:${image.base64.slice(0, 48)}`;
      if (seen.has(key)) return;
      seen.add(key);
      if (list.length < MAX_ASSISTANT_IMAGES) {
        list.push({ base64: image.base64, mimeType: image.mimeType || 'image/png' });
      }
    };
    (Array.isArray(images) ? images : []).forEach(add);
    const urls = Array.isArray(pinnedContext?.imageUrls) ? pinnedContext.imageUrls : [];
    for (const url of urls) {
      try {
        const res = await window.openexam?.assets?.toBase64?.(url);
        if (res?.success && res.base64) add({ base64: res.base64, mimeType: res.mimeType });
      } catch { /* 单张图失败不影响其他图 */ }
    }
    // 历史消息里已落盘的图片（聊天框直接上传、发送后已从输入区清空的那些）
    for (const image of (Array.isArray(extraImages) ? extraImages : [])) {
      if (!image) continue;
      if (image.base64) { add({ base64: image.base64, mimeType: image.mimeType }); continue; }
      const target = image.path || image.url;
      if (!target) continue;
      try {
        const res = await window.openexam?.aiChat?.readImage?.(target);
        const match = res?.success ? /^data:([^;]+);base64,(.*)$/.exec(String(res.dataUrl || '')) : null;
        if (match) add({ base64: match[2], mimeType: match[1] });
      } catch { /* 单张图失败不影响其他图 */ }
    }
    return list;
  }, [images, pinnedContext]);

  const addImages = useCallback(async (files) => {
    const incoming = Array.from(files || []).slice(0, MAX_ASSISTANT_IMAGES);
    const next = [];
    for (const file of incoming) {
      try {
        const { base64, mimeType } = await readFileAsBase64(file);
        if (base64) next.push({ base64, mimeType, dataUrl: `data:${mimeType};base64,${base64}` });
      } catch (error) {
        toast({ title: '图片读取失败', message: error?.message || String(error), tone: 'warning' });
      }
    }
    if (!next.length) return;
    setImages((prev) => {
      const merged = [...prev, ...next].slice(0, MAX_ASSISTANT_IMAGES);
      if (prev.length + next.length > MAX_ASSISTANT_IMAGES) {
        toast({ message: `一次最多 ${MAX_ASSISTANT_IMAGES} 张图片`, tone: 'info' });
      }
      return merged;
    });
  }, [toast]);

  /** 手机端已按同一套规则校验过格式与大小，这里只负责并入输入区并限流 */
  const addPhoneImages = useCallback((incoming) => {
    const list = Array.isArray(incoming) ? incoming.filter((item) => item?.base64) : [];
    if (!list.length) return;
    setImages((prev) => {
      const merged = [...prev, ...list].slice(0, MAX_ASSISTANT_IMAGES);
      if (prev.length + list.length > MAX_ASSISTANT_IMAGES) {
        toast({ message: `一次最多 ${MAX_ASSISTANT_IMAGES} 张图片，多余的已忽略`, tone: 'info' });
      }
      return merged;
    });
    toast({ message: `已收到手机发来的 ${list.length} 张图片`, tone: 'success' });
  }, [toast]);

  // 文本型文件：读取内容并入输入区，与图片分开限流
  const addTextFiles = useCallback(async (incomingFiles) => {
    const incoming = Array.from(incomingFiles || []).slice(0, MAX_ASSISTANT_FILES);
    const next = [];
    for (const file of incoming) {
      try {
        const { name, content, size } = await readFileAsText(file);
        next.push({ id: `file_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, name, content, size });
      } catch (error) {
        toast({ title: '文件读取失败', message: `${file?.name || '文件'}：${error?.message || error}`, tone: 'warning' });
      }
    }
    if (!next.length) return;
    setFiles((prev) => {
      const merged = [...prev, ...next].slice(0, MAX_ASSISTANT_FILES);
      if (prev.length + next.length > MAX_ASSISTANT_FILES) {
        toast({ message: `一次最多 ${MAX_ASSISTANT_FILES} 个文件`, tone: 'info' });
      }
      return merged;
    });
  }, [toast]);

  // 统一入口：拖拽 / 粘贴 / 选择文件都走这里，按类型分流到图片或文本文件
  const handleIncomingFiles = useCallback(async (incomingFiles) => {
    const list = Array.from(incomingFiles || []);
    if (!list.length) return;
    const imageFiles = list.filter((file) => isImageFile(file));
    const textFiles = list.filter((file) => isTextFile(file));
    if (imageFiles.length) await addImages(imageFiles);
    if (textFiles.length) await addTextFiles(textFiles);
    if (!imageFiles.length && !textFiles.length) {
      toast({ message: '暂不支持这种文件，可发图片或 txt/md/csv/json 等文本文件', tone: 'info' });
    }
  }, [addImages, addTextFiles, toast]);

  const send = useCallback(async (override) => {
    if (loadingRef.current) return;
    const text = String(override ?? input).trim();
    const attached = images;
    const attachedFiles = files;
    if (!text && !attached.length && !attachedFiles.length) return;
    if (!isAssistantConfigured()) {
      toast({ title: '还没配置 AI 模型', message: '请到「设置 → AI 模型」给「老师」或「识图」角色配置模型。', tone: 'warning' });
      return;
    }

    // 解题优先打开工作台：有当前题目且本轮是求解 / 讲题意图时，直接打开统一 AI 工作台自动判题，
    // 不再让模型在对话里长篇文字作答。只有「明确查到该科目没有任何分析插件」时才退回文字作答；
    // 插件列表未加载 / 查询失败都按「有插件」处理，避免把「没查到」误判成「没有」而错退文字长答。
    const solveIntent = Boolean(pinnedContext) && isSolveIntent(text) && Boolean(onOpenAnalysis);
    let knownNoPlugin = false;
    if (solveIntent && !analysisPlugins.length) {
      try {
        const sid = sessions.find((item) => item.id === activeIdRef.current)?.subject_id || subjectId || pinnedContext?.subjectId || '';
        if (sid && window.openexam?.plugins?.forSubject) {
          const res = await window.openexam.plugins.forSubject(sid);
          if (res?.success) {
            const list = res.plugins || [];
            const workbench = list.filter((plugin) => {
              const modes = Array.isArray(plugin.entry?.modes)
                ? plugin.entry.modes
                : [plugin.kind === 'practice' ? 'tab' : 'workbench'];
              return modes.includes('workbench');
            });
            knownNoPlugin = workbench.length === 0;
          }
        }
      } catch { /* 查询失败不阻断：默认按有插件处理，优先打开工作台 */ }
    }
    const preferWorkbench = solveIntent && !knownNoPlugin;

    let sessionId = '';
    try {
      sessionId = await ensureSession(text);
    } catch (error) {
      toast({ title: '创建会话失败', message: error?.message || String(error), tone: 'danger' });
      return;
    }
    const messageId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    // 文本文件内容拼进给模型的提问文本；用户气泡只展示原文 + 文件名 chip
    const fileBlocks = attachedFiles.map((file) => `【附件：${file.name}】\n${file.content}`);
    const modelText = [text, ...fileBlocks].filter(Boolean).join('\n\n');
    let storedImages = [];
    if (attached.length) {
      try {
        const saved = await window.openexam.aiChat.saveMessageImages({ sessionId, messageId, images: attached });
        storedImages = saved?.images || [];
      } catch (error) {
        // 图片落盘失败不阻断文字提问，但必须让用户知道这一轮实际只发了文字
        toast({
          title: '图片未保存',
          message: `图片未保存，本轮仅发送文字：${error?.message || error}`,
          tone: 'warning',
        });
      }
    }

    try {
      const saved = await window.openexam.db.addAIChatMessage({
        id: messageId,
        sessionId,
        role: 'user',
        content: text,
        meta: {
          images: storedImages,
          files: attachedFiles.map((file) => ({ name: file.name, size: file.size, content: file.content })),
        },
      });
      setMessages((prev) => [...prev, normalizeRow(saved)]);
    } catch (error) {
      toast({ title: '消息保存失败', message: error?.message || String(error), tone: 'danger' });
      return;
    }

    if (pinnedContext) {
      try {
        await window.openexam.aiChat.setSessionContext({ sessionId, context: pinnedContext });
        // 上下文已写进会话，清掉全局临时值，避免下一次新会话串题
        localStorage.removeItem(QUESTION_CONTEXT_KEY);
      } catch (error) {
        toast({
          title: '题目上下文未写入',
          message: `本轮回答可能缺少题目信息，可重试：${error?.message || error}`,
          tone: 'warning',
        });
      }
    }

    // 解题优先：直接带「当前题目 + 本轮文字 / 图片」打开 AI 工作台，跳过文字长答。
    // 这样无论模型是否愿意输出动作，求解意图都能稳定落到工作台。
    if (preferWorkbench) {
      const resolved = await resolveContextImages(attached);
      setInput('');
      setImages([]);
      setFiles([]);
      try {
        await openAnalysisWithSession('', {
          text: [String(pinnedContext?.content || ''), text, ...fileBlocks].filter(Boolean).join('\n\n'),
          images: resolved,
          sessionId,
          subjectId: sessions.find((item) => item.id === sessionId)?.subject_id || subjectId || pinnedContext?.subjectId || '',
        });
      } catch (error) {
        toast({ title: '打开 AI 工作台失败', message: error?.message || String(error), tone: 'danger' });
      }
      return;
    }

    const history = [...buildHistory(null), { role: 'user', content: modelText }];
    setInput('');
    setImages([]);
    setFiles([]);
    const started = await startGeneration({ history, replyTo: messageId, sessionId, sendImages: attached });
    if (started === false) {
      // 生成没起来：恢复草稿、图片与文件，用户不用重新输入
      setInput(text);
      setImages(attached);
      setFiles(attachedFiles);
    }
  }, [analysisPlugins, buildHistory, ensureSession, files, images, input, onOpenAnalysis, openAnalysisWithSession, pinnedContext, resolveContextImages, sessions, startGeneration, subjectId, toast]);

  /** 重新生成：用这条用户消息之前的上下文再来一次，结果作为新版本追加 */
  const regenerate = useCallback(async (userMessage) => {
    if (loadingRef.current) {
      toast({ message: '正在生成，先停止再重新生成', tone: 'info' });
      return;
    }
    if (!isAssistantConfigured()) {
      toast({ title: '还没配置 AI 模型', message: '请到「设置 → AI 模型」给「老师」或「识图」角色配置模型。', tone: 'warning' });
      return;
    }
    const sessionId = activeIdRef.current;
    if (!sessionId) return;
    const history = buildHistory(userMessage.id);
    if (!history.length) return;
    // 把该条提问附带的文本文件内容补回最后一条 user，重新生成时模型仍能看到文件
    const fileBlocks = (userMessage.meta?.files || []).map((file) => `【附件：${file.name}】\n${file.content || ''}`);
    if (fileBlocks.length) {
      const lastUser = [...history].reverse().find((item) => item.role === 'user');
      if (lastUser) lastUser.content = [lastUser.content, ...fileBlocks].filter(Boolean).join('\n\n');
    }
    await startGeneration({ history, replyTo: userMessage.id, sessionId });
  }, [buildHistory, startGeneration, toast]);

  const beginEdit = useCallback((message) => {
    setEditing({ id: message.id, text: message.content });
  }, []);

  /** 编辑后重发：保留原消息，新消息以 editedFrom 指向旧版，回答作为新的一轮追加 */
  const submitEdit = useCallback(async () => {
    const nextText = String(editing?.text || '').trim();
    if (!nextText || !editing) return;
    if (loadingRef.current) {
      toast({ message: '正在生成，先停止再编辑重发', tone: 'info' });
      return;
    }
    if (!isAssistantConfigured()) {
      toast({ title: '还没配置 AI 模型', message: '请到「设置 → AI 模型」给「老师」或「识图」角色配置模型。', tone: 'warning' });
      return;
    }
    const sessionId = activeIdRef.current;
    if (!sessionId) return;
    const messageId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    try {
      const saved = await window.openexam.db.addAIChatMessage({
        id: messageId,
        sessionId,
        role: 'user',
        content: nextText,
        meta: { editedFrom: editing.id },
      });
      setMessages((prev) => [...prev, normalizeRow(saved)]);
    } catch (error) {
      toast({ title: '消息保存失败', message: error?.message || String(error), tone: 'danger' });
      return;
    }
    const history = [...buildHistory(editing.id, { includeUser: false }), { role: 'user', content: nextText }];
    setEditing(null);
    await startGeneration({ history, replyTo: messageId, sessionId });
  }, [buildHistory, editing, startGeneration, toast]);

  /** 继续生成：把中断版当助手前缀，追加一条不可见的续写指令，结果并入新版 */
  const continueReply = useCallback(async (userMessage, replyMessage) => {
    if (loadingRef.current) return;
    if (!isAssistantConfigured()) {
      toast({ title: '还没配置 AI 模型', message: '请到「设置 → AI 模型」给「老师」或「识图」角色配置模型。', tone: 'warning' });
      return;
    }
    const sessionId = activeIdRef.current;
    if (!sessionId || !replyMessage?.content) return;
    const history = [
      ...buildHistory(userMessage?.id || null),
      { role: 'assistant', content: replyMessage.content },
      { role: 'user', content: CONTINUE_PROMPT },
    ];
    await startGeneration({
      history,
      replyTo: userMessage?.id || '',
      sessionId,
      prefix: replyMessage.content,
      mode: 'continue',
    });
  }, [buildHistory, startGeneration, toast]);

  const copyMessage = useCallback(async (message) => {
    const raw = String(message?.content || '');
    // 复制时去掉引用角标，粘贴到别处不会留下 [[C1]] 这类标记
    const text = message?.role === 'assistant' ? stripCitations(raw) : raw;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      toast({ message: '已复制这条消息', tone: 'success' });
    } catch {
      toast({ message: '复制失败，请手动选中文本', tone: 'warning' });
    }
  }, [toast]);

  const stop = useCallback(async () => {
    if (!requestIdRef.current) return;
    try { await window.openexam?.aiChat?.chatStreamCancel?.(requestIdRef.current); } catch { /* 忽略 */ }
  }, []);

  // Esc 停止生成；输入框里正在用中文输入法组词时不拦截
  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key !== 'Escape' || !loadingRef.current) return;
      event.preventDefault();
      stop();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [stop]);

  const newSession = useCallback(async () => {
    pendingSubjectRef.current = '';
    setActiveId('');
    activeIdRef.current = '';
    setMessages([]);
    setPinnedContext(null);
    setStreamText('');
    streamTextRef.current = '';
    setVersionPick({});
    setEditing(null);
    localStorage.removeItem(ACTIVE_SESSION_KEY);
  }, []);

  const renameSession = useCallback(async (session) => {
    const next = await prompt({
      title: '重命名会话',
      message: '给这段对话起个方便找的名字',
      defaultValue: session.title || '',
      confirmText: '保存',
    });
    if (!next) return;
    await window.openexam.db.renameAIChatSession(session.id, next);
    await refreshList();
  }, [prompt, refreshList]);

  const togglePin = useCallback(async (session) => {
    const pinned = !session.pinned_at;
    await window.openexam.db.setAIChatSessionPinned(session.id, pinned);
    await refreshList();
    toast({ message: pinned ? '已置顶' : '已取消置顶', tone: 'info' });
  }, [refreshList, toast]);

  const deleteSession = useCallback(async (session) => {
    const ok = await confirm({
      title: '删除会话',
      message: `删除「${session.title}」及其中的图片？此操作不可撤销。`,
      confirmText: '删除',
      tone: 'danger',
    });
    if (!ok) return;
    await window.openexam.db.deleteAIChatSession(session.id);
    const rows = await refreshList();
    if (session.id === activeIdRef.current) {
      if (rows[0]) await selectSession(rows[0].id, rows);
      else await newSession();
    }
  }, [confirm, newSession, refreshList, selectSession]);

  const cleanupImages = useCallback(async () => {
    const res = await window.openexam?.aiChat?.cleanupImages?.();
    if (res?.success) {
      toast({ message: `已清理到每个会话最多 200 张（共处理 ${res.sessions} 个会话）`, tone: 'success' });
      if (activeId) {
        const stats = await window.openexam.aiChat.imageStats(activeId);
        setImageStats(stats || null);
      }
    } else {
      toast({ message: res?.error || '清理失败', tone: 'warning' });
    }
  }, [activeId, toast]);

  /** 失败 / 空回答 / 中途断开后，按上一次完整参数重试 */
  const retryLast = useCallback(() => {
    if (loadingRef.current || !lastAttemptRef.current) return;
    startGeneration(lastAttemptRef.current);
  }, [startGeneration]);

  // 点空白处关闭模型胶囊与消息更多菜单
  useEffect(() => {
    if (!modelOpen && !menuId) return undefined;
    const close = () => { setModelOpen(false); setMenuId(''); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [modelOpen, menuId]);

  // 快捷键：Ctrl/Cmd+K 新对话、Ctrl/Cmd+F 打开并聚焦会话搜索
  useEffect(() => {
    const onKey = (event) => {
      const meta = event.metaKey || event.ctrlKey;
      if (!meta) return;
      const key = event.key.toLowerCase();
      if (key === 'k') {
        event.preventDefault();
        newSession();
        return;
      }
      if (key === 'f') {
        event.preventDefault();
        setSidebarOpen(true);
        requestAnimationFrame(() => searchRef.current?.focus?.());
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [newSession]);

  const effectiveSubjectId = useMemo(
    () => sessions.find((item) => item.id === activeId)?.subject_id || subjectId || '',
    [sessions, activeId, subjectId],
  );

  // 只有「科目匹配 + 插件启用」才拿得到插件；不需要时入口不出现
  useEffect(() => {
    let alive = true;
    if (!effectiveSubjectId || !window.openexam?.plugins?.forSubject) {
      setAnalysisPlugins([]);
      return () => { alive = false; };
    }
    window.openexam.plugins.forSubject(effectiveSubjectId)
      .then((res) => {
        if (!alive) return;
        const list = res?.success ? (res.plugins || []) : [];
        // 按 entry.modes 过滤：只有声明 workbench 入口的插件才出现在「分析本题」
        const workbench = list.filter((plugin) => {
          const modes = Array.isArray(plugin.entry?.modes)
            ? plugin.entry.modes
            : [plugin.kind === 'practice' ? 'tab' : 'workbench'];
          return modes.includes('workbench');
        });
        // 按 priority（其次名称）排序，与后端提示词排序口径一致
        workbench.sort((a, b) => {
          const pa = Number(a?.match?.priority) || 0;
          const pb = Number(b?.match?.priority) || 0;
          if (pb !== pa) return pb - pa;
          return String(a.name || a.id || '').localeCompare(String(b.name || b.id || ''), 'zh');
        });
        setAnalysisPlugins(workbench);
      })
      .catch(() => { if (alive) setAnalysisPlugins([]); });
    return () => { alive = false; };
  }, [effectiveSubjectId]);

  const actionCtx = useMemo(() => {
    const activeSession = sessions.find((item) => item.id === activeId) || null;
    return {
      subjectId: activeSession?.subject_id || subjectId,
      sessionId: activeId || '',
      sessionTitle: activeSession?.title || '',
      subjects,
      toast,
      onNavigate,
      loadSubjects,
      settings: getAISettings(),
      isConfigured: assistantConfigured,
    };
  }, [sessions, activeId, subjectId, subjects, toast, onNavigate, loadSubjects, assistantConfigured]);

  // 计划只读生成：不写库、不调用模型；用户确认后才真正执行
  useEffect(() => {
    for (const message of messages) {
      const action = message.meta?.action;
      if (!action) continue;
      // 打开插件不是写库动作，不生成执行计划，卡片里直接给入口
      if (action.type === 'run_analysis_plugin') continue;
      if (message.meta.actionStatus && message.meta.actionStatus !== 'pending') continue;
      if (message.meta.actionPlan) continue;
      if (planBuildingRef.current.has(message.id)) continue;
      planBuildingRef.current.add(message.id);
      buildActionPlan(action, actionCtx)
        .then((plan) => patchMessage(message.id, { actionPlan: plan }))
        .catch((error) => patchMessage(message.id, {
          actionPlan: { type: action.type, label: describeAction(action).label, error: error?.message || String(error) },
        }))
        .finally(() => { planBuildingRef.current.delete(message.id); });
    }
  }, [messages, actionCtx, patchMessage]);

  // 「解题优先打开工作台」：本轮生成一旦产出 run_analysis_plugin 动作，就立刻带「当前题目 + 本轮提问 / 图片」
  // 打开 AI 工作台，无需用户在动作卡片里手动点「进入 AI 工作台」。
  // 触发点在 done 时置入 autoOpenReq（见 handleEvent），这里只消费一次；不依赖消息列表变化时机，
  // 因此既不会漏掉刚生成的回答，也不会在打开历史会话时误弹。
  useEffect(() => {
    if (!autoOpenReq || !onOpenAnalysis) return;
    const req = autoOpenReq;
    setAutoOpenReq(null);
    const list = Array.isArray(messages) ? messages : [];
    const user = req.replyTo
      ? list.find((item) => item.id === req.replyTo)
      : [...list].reverse().find((item) => item.role === 'user');
    (async () => {
      try {
        const resolved = await resolveContextImages(user?.meta?.images);
        await openAnalysisWithSession('', {
          text: [String(pinnedContext?.content || ''), String(user?.content || '')].filter(Boolean).join('\n\n'),
          images: resolved,
          sessionId: req.sessionId || activeIdRef.current || activeId,
          subjectId: sessions.find((item) => item.id === (req.sessionId || activeIdRef.current || activeId))?.subject_id || subjectId || pinnedContext?.subjectId || '',
        });
      } catch (error) {
        toast({ title: '打开 AI 工作台失败', message: error?.message || String(error), tone: 'danger' });
      }
    })();
  }, [autoOpenReq, messages, onOpenAnalysis, resolveContextImages, openAnalysisWithSession, pinnedContext, activeId, sessions, subjectId, toast]);

  const choosePlan = useCallback(async (message, plan, value) => {
    if (!plan || !value) return;
    setPlanChoices((prev) => ({ ...prev, [message.id]: { field: plan.choiceField || 'noteId', value } }));
    const nextAction = { ...message.meta.action };
    if (plan.choiceField === 'section') nextAction.section = value;
    else {
      nextAction.noteId = value;
      nextAction.titleQuery = '';
    }
    try {
      const next = await buildActionPlan(nextAction, actionCtx);
      patchMessage(message.id, { actionPlan: next });
    } catch {
      // 重新生成计划失败时保留原计划，用户仍可取消
    }
  }, [actionCtx, patchMessage]);

  const runAction = useCallback(async (message) => {
    const baseAction = message?.meta?.action;
    if (!baseAction) return;
    const plan = message.meta?.actionPlan || null;
    const choice = planChoices[message.id];
    const choiceValue = plan && choice?.field === plan.choiceField ? choice.value : '';
    if (plan?.needsChoice && !choiceValue) {
      toast({ message: '请先在计划里选择要修改的目标', tone: 'warning' });
      return;
    }
    if (plan?.error && !plan?.needsChoice) {
      toast({ message: plan.error, tone: 'warning' });
      return;
    }

    const action = { ...baseAction };
    if (choiceValue && plan?.choiceField === 'noteId') {
      action.noteId = choiceValue;
      action.titleQuery = '';
    }
    if (choiceValue && plan?.choiceField === 'section') {
      action.section = choiceValue;
    }

    patchMessage(message.id, { actionStatus: 'applying', actionResult: '' });
    try {
      const result = await applyAIAction(action, { ...actionCtx, plan });
      const summary = typeof result === 'string' ? result : (result?.summary || '');
      const extraMeta = result && typeof result === 'object' ? (result.extraMeta || {}) : {};
      const meta = { ...message.meta, actionStatus: 'done', actionResult: summary, ...extraMeta };
      await window.openexam.aiChat.updateMessageMeta({ messageId: message.id, meta });
      setMessages((prev) => prev.map((item) => (item.id === message.id ? { ...item, meta } : item)));
    } catch (error) {
      const meta = { ...message.meta, actionStatus: 'error', actionResult: `执行失败：${error?.message || String(error)}` };
      await window.openexam.aiChat.updateMessageMeta({ messageId: message.id, meta });
      setMessages((prev) => prev.map((item) => (item.id === message.id ? { ...item, meta } : item)));
      toast({ title: '动作执行失败', message: error?.message || String(error), tone: 'danger' });
    }
  }, [actionCtx, patchMessage, planChoices, toast]);

  const ignoreAction = useCallback(async (message) => {
    // 取消：只更新本地状态，不发起任何写入请求
    const meta = { ...message.meta, actionStatus: 'ignored', actionResult: '' };
    await window.openexam.aiChat.updateMessageMeta({ messageId: message.id, meta });
    setMessages((prev) => prev.map((item) => (item.id === message.id ? { ...item, meta } : item)));
  }, []);

  const lastUserText = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messages[index].role === 'user' && messages[index].content) return messages[index].content;
    }
    return '';
  }, [messages]);

  const openBankModal = (message) => {
    setModal({
      type: 'bank',
      message,
      title: `AI 答疑 · ${new Date().toLocaleDateString('zh-CN')}`,
      content: pinnedContext?.content || lastUserText,
      answer: pinnedContext?.answer || '',
      analysis: stripCitations(message.content),
      options: pinnedContext?.options || [],
      category: pinnedContext?.category || 'xingce',
    });
  };

  const openNoteModal = (message) => {
    setModal({
      type: 'note',
      message,
      title: pinnedContext ? `第${pinnedContext.index || '?'}题 · ${pinnedContext.paperTitle || '答疑笔记'}` : 'AI 答疑笔记',
      content: message.content,
    });
  };

  const saveModal = async () => {
    if (!modal) return;
    try {
      if (modal.type === 'bank') {
        const result = await window.openexam.db.importPaper(
          {
            title: modal.title || 'AI 答疑题目',
            subject: modal.category || 'xingce',
            category: modal.category || 'xingce',
            subjectId: subjectId || null,
            type: 'imported',
          },
          [{
            type: pinnedContext?.type || 'single',
            content: modal.content,
            options: modal.options,
            answer: modal.answer,
            analysis: modal.analysis,
            category: modal.category,
          }],
        );
        toast({ title: '已收进题库', message: `《${result?.title || modal.title}》`, tone: 'success' });
      } else {
        const subject = subjects.find((item) => item.id === subjectId);
        await window.openexam.note.save({
          title: modal.title,
          content: modal.content,
          tags: subject ? [subject.name, '答疑笔记'] : ['AI 助教'],
          sourceType: 'subject',
          sourceId: subjectId || null,
          sourceLabel: 'AI 助教',
          subjectId: subjectId || null,
          meta: { kind: 'qa', category: 'qa', subject: subject?.name || '' },
        });
        toast({ title: '已生成笔记', message: modal.title, tone: 'success' });
      }
      setModal(null);
    } catch (error) {
      toast({ title: '保存失败', message: error?.message || String(error), tone: 'danger' });
    }
  };

  const activeSession = sessions.find((item) => item.id === activeId);
  const searching = Boolean(searchQuery.trim());
  const visibleSessions = searchResults ?? sessions;

  const modelInfo = useMemo(() => {
    const roles = [
      { id: 'assistant', name: '助教' },
      { id: 'teacher', name: '老师' },
      { id: 'vision', name: '识图' },
    ].map((role) => {
      const settings = getRoleSettings(role.id);
      const provider = getAIProvider(settings.aiProvider);
      return {
        ...role,
        providerName: provider?.name || settings.aiProvider || '未配置',
        model: settings.model || '未选择',
        ready: Boolean(settings.aiProvider && settings.model && settings.apiKey),
      };
    });
    return { roles, primary: roles.find((item) => item.ready) || roles[0] };
  }, [assistantConfigured]);

  // 会话按「置顶 / 今天 / 本周 / 更早」分组，搜索时直接平铺
  const sessionGroups = useMemo(() => {
    if (searching) return [{ key: 'search', label: '', items: visibleSessions }];
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const weekStart = startOfToday - 6 * 86400000;
    const buckets = {
      pinned: { key: 'pinned', label: '置顶', items: [] },
      today: { key: 'today', label: '今天', items: [] },
      week: { key: 'week', label: '本周', items: [] },
      older: { key: 'older', label: '更早', items: [] },
    };
    for (const session of visibleSessions) {
      if (session.pinned_at) { buckets.pinned.items.push(session); continue; }
      const time = Date.parse(session.last_message_at || session.updated_at || session.created_at || '') || 0;
      if (time >= startOfToday) buckets.today.items.push(session);
      else if (time >= weekStart) buckets.week.items.push(session);
      else buckets.older.items.push(session);
    }
    return Object.values(buckets).filter((bucket) => bucket.items.length);
  }, [visibleSessions, searching]);

  return (
    <section className="ai-chat-shell">
      {sidebarOpen ? (
        <div className="ai-drawer-scrim" onClick={() => setSidebarOpen(false)} aria-hidden="true" />
      ) : null}
      {/* 会话列表 */}
      <aside className={`ai-sidebar${sidebarOpen ? ' is-open' : ''}`}>
        <div className="ai-sidebar-head">
          <div className="ai-brand">
            <span className="ai-brand-mark"><Icon name="spark" size={17} /></span>
            <span className="ai-brand-text">
              <strong>AI 助教</strong>
              <span>答疑 · 录题 · 笔记</span>
            </span>
            <button type="button" className="ai-icon-btn ai-sidebar-close" onClick={() => setSidebarOpen(false)} title="收起会话列表">
              <Icon name="close" size={15} />
            </button>
          </div>
          <button type="button" className="ai-new-btn" onClick={newSession}>
            <Icon name="plus" size={14} />
            新对话
          </button>
          <div className="ai-search">
            <Icon name="search" size={13} />
            <input
              ref={searchRef}
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="搜索标题或消息内容"
            />
          </div>
          <select
            className="ai-subject-select"
            value={subjectId}
            onChange={(event) => setSubjectId(event.target.value)}
            title="新建会话时绑定的科目"
          >
            <option value="">不绑定科目</option>
            {subjects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
          <div className="ai-sidebar-row">
            <button type="button" className="ai-ghost-btn" onClick={() => setImportOpen(true)}>
              <Icon name="book" size={12} />
              导入对话
            </button>
            <button
              type="button"
              className="ai-ghost-btn"
              onClick={async () => {
                await refreshList();
                toast({ message: '已刷新会话列表', tone: 'success' });
              }}
            >
              <Icon name="refresh" size={12} />
              刷新列表
            </button>
          </div>
        </div>
        <div className="ai-session-scroll">
          {sessionGroups.map((bucket) => (
            <div className="ai-session-group" key={bucket.key}>
              {bucket.label ? <div className="ai-session-group-title">{bucket.label}</div> : null}
              {bucket.items.map((session) => (
                <div
                  key={session.id}
                  className={`ai-session${session.id === activeId ? ' is-active' : ''}`}
                  onClick={() => selectSession(session.id, visibleSessions)}
                >
                  <div className="ai-session-top">
                    {session.pinned_at ? <span className="ai-session-pin"><Icon name="pin" size={10} /></span> : null}
                    <span className="ai-session-title">{session.title || '新会话'}</span>
                    <span className="ai-session-actions">
                      <button
                        type="button"
                        className="ai-session-btn"
                        title={session.pinned_at ? '取消置顶' : '置顶'}
                        onClick={(event) => { event.stopPropagation(); togglePin(session); }}
                      >
                        <Icon name="pin" size={11} />
                      </button>
                      <button
                        type="button"
                        className="ai-session-btn"
                        title="重命名"
                        onClick={(event) => { event.stopPropagation(); renameSession(session); }}
                      >
                        <Icon name="edit" size={11} />
                      </button>
                      <button
                        type="button"
                        className="ai-session-btn is-danger"
                        title="删除"
                        onClick={(event) => { event.stopPropagation(); deleteSession(session); }}
                      >
                        <Icon name="trash" size={11} />
                      </button>
                    </span>
                  </div>
                  <div className="ai-session-meta">
                    {session.subject_id ? `${subjects.find((item) => item.id === session.subject_id)?.name || '已绑定科目'} · ` : ''}
                    {session.source === 'imported' ? '导入 · ' : ''}
                    {session.message_count ? `${session.message_count} 条消息` : '还没有消息'}
                  </div>
                  {searching && session.match_snippet ? (
                    <div className="ai-session-snippet">{session.match_snippet}</div>
                  ) : null}
                </div>
              ))}
            </div>
          ))}
          {!visibleSessions.length ? (
            <div className="ai-session-empty">
              {searching ? '没有匹配的会话，换个关键词试试。' : '还没有会话，直接提问就会创建。'}
            </div>
          ) : null}
        </div>
        <div className="ai-sidebar-foot">
          <span>图片按会话保存{imageStats?.count ? `：当前 ${imageStats.count} 张` : ''}</span>
          <button type="button" onClick={cleanupImages}>清理</button>
        </div>
      </aside>

      {/* 主对话区 */}
      <div className="ai-main">
        <header className="ai-main-head">
          <div className="ai-head-left">
            <button type="button" className="ai-icon-btn ai-drawer-btn" onClick={() => setSidebarOpen(true)} title="会话列表">
              <Icon name="menu" size={16} />
            </button>
            <div className="ai-head-titles">
              <div className="ai-head-title">{activeSession?.title || '新对话'}</div>
              <div className="ai-head-sub">
                {activeSession?.subject_id
                  ? `${subjects.find((item) => item.id === activeSession.subject_id)?.name || '已绑定科目'} · ${activeSession?.message_count || 0} 条消息`
                  : '答疑讲解 · 帮你做事'}
              </div>
            </div>
          </div>
          <div className="ai-head-actions">
            <div className="ai-model-wrap">
              <button
                type="button"
                className="ai-model-pill"
                onClick={() => setModelOpen((prev) => !prev)}
                onMouseDown={(event) => event.stopPropagation()}
                title="查看当前使用的模型"
              >
                <span className={`ai-model-dot${assistantConfigured ? '' : ' is-off'}`} />
                <span className="ai-model-name">{modelInfo.primary.ready ? `${modelInfo.primary.providerName} · ${modelInfo.primary.model}` : '未配置模型'}</span>
                <Icon name="chevron" size={11} />
              </button>
              {modelOpen ? (
                <div className="ai-model-pop" onMouseDown={(event) => event.stopPropagation()}>
                  <div className="ai-model-pop-title">当前模型</div>
                  {modelInfo.roles.map((role) => (
                    <div className="ai-model-row" key={role.id}>
                      <label>{role.name}</label>
                      <span>{role.ready ? `${role.providerName} · ${role.model}` : '未配置'}</span>
                    </div>
                  ))}
                  <button type="button" onClick={() => { setModelOpen(false); onOpenSettings?.(); }}>
                    打开 AI 模型设置
                  </button>
                </div>
              ) : null}
            </div>
            <button type="button" className="ai-icon-btn" onClick={() => onOpenSettings?.()} title="AI 设置">
              <Icon name="settings" size={15} />
            </button>
          </div>
        </header>

        {!assistantConfigured ? (
          <div className="ai-head-warn">
            <span>AI 还没配置，讲题、录题和写笔记都用不了。先配置一个「老师」或「识图」角色即可。</span>
            <button type="button" className="ai-btn is-primary" onClick={() => onOpenSettings?.()}>
              去配置 AI
            </button>
          </div>
        ) : null}

        {pinnedContext ? (
          <div className="ai-context-bar">
            <span className="ai-context-tag">当前题目</span>
            <span className="ai-context-text">
              {pinnedContext.paperTitle || ''} · 第{pinnedContext.index || '?'}题 · {String(pinnedContext.content || '').slice(0, 40)}
            </span>
            <button type="button" onClick={() => setPinnedContext(null)}>解除</button>
          </div>
        ) : null}

        <div className="ai-scroll-wrap">
          <div className="ai-messages" ref={listRef} onScroll={handleListScroll}>
            <div className="ai-messages-inner">
          {!messages.length && !streamText ? (
            <div className="ai-empty">
              <div className="ai-empty-mark"><Icon name="spark" size={26} /></div>
              <h2 className="ai-empty-title">今天想解决什么？</h2>
              <p className="ai-empty-sub">
                把题目拍照或直接输入，我可以讲题；也能帮你录题库、记错题、写笔记、调计划。写库动作都会先给你确认。
              </p>
              <div className="ai-suggestion-grid">
                {SUGGESTIONS.map((item) => (
                  <button key={item.key} type="button" className="ai-suggestion" onClick={() => send(item.prompt)}>
                    <span className="ai-suggestion-top">
                      <span className="ai-suggestion-icon"><Icon name={item.icon} size={14} /></span>
                      <strong>{item.label}</strong>
                    </span>
                    <span>{item.desc}</span>
                  </button>
                ))}
              </div>
              <div className="ai-empty-hint">
                <kbd>Enter</kbd> 发送 · <kbd>Shift+Enter</kbd> 换行 · <kbd>Esc</kbd> 停止 · <kbd>Ctrl/⌘ K</kbd> 新对话
              </div>
            </div>
          ) : null}

          {groups.map((group, groupIndex) => {
            const user = group.user;
            const picked = pickReply(group);
            const reply = picked?.message || null;
            const isEditing = Boolean(user && editing?.id === user.id);
            return (
              <React.Fragment key={user?.id || reply?.id || `group-${groupIndex}`}>
                {user ? (
                  <div className="ai-msg is-user">
                    {isEditing ? (
                      <div className="ai-bubble is-user" style={{ width: 'min(720px, 90%)', padding: 10 }}>
                        <textarea
                          value={editing.text}
                          onChange={(event) => setEditing((prev) => (prev ? { ...prev, text: event.target.value } : prev))}
                          rows={3}
                          style={{
                            width: '100%', resize: 'vertical', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--line)',
                            background: 'rgba(0,0,0,0.2)', color: 'var(--text)', fontSize: 12.5, lineHeight: 1.6, fontFamily: 'inherit', boxSizing: 'border-box',
                          }}
                        />
                        <div style={{ display: 'flex', gap: 8, marginTop: 8, justifyContent: 'flex-end' }}>
                          <button type="button" onClick={() => setEditing(null)} className="ai-btn">取消</button>
                          <button type="button" onClick={submitEdit} disabled={!String(editing.text || '').trim()} className="ai-btn is-primary">保存并重发</button>
                        </div>
                      </div>
                    ) : (
                      <div className="ai-bubble is-user">
                        {(user.meta?.images || []).length ? (
                          <div className="ai-bubble-images">
                            {user.meta.images.map((image) => (
                              <MessageImage key={image.path} path={image.path} />
                            ))}
                          </div>
                        ) : null}
                        {(user.meta?.files || []).length ? (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
                            {user.meta.files.map((file, index) => (
                              <span
                                key={`${file.name}-${index}`}
                                title={file.name}
                                style={{
                                  display: 'inline-flex', alignItems: 'center', gap: 5, padding: '3px 8px',
                                  border: '1px solid var(--line)', borderRadius: 6, background: 'var(--surface-soft)',
                                  fontSize: 12, maxWidth: '100%',
                                }}
                              >
                                <Icon name="file" size={12} />
                                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{file.name}</span>
                              </span>
                            ))}
                          </div>
                        ) : null}
                        <div style={{ whiteSpace: 'pre-wrap' }}>{user.content}</div>
                      </div>
                    )}
                    {!isEditing && user.content ? (
                      <div className="ai-msg-actions">
                        <button type="button" className="ai-act-btn" onClick={() => copyMessage(user)}>
                          <Icon name="copy" size={11} /> 复制
                        </button>
                        <button type="button" className="ai-act-btn" onClick={() => beginEdit(user)}>
                          <Icon name="edit" size={11} /> 编辑
                        </button>
                        {!group.replies.length ? (
                          <button type="button" className="ai-act-btn" onClick={() => regenerate(user)}>
                            <Icon name="refresh" size={11} /> 重新生成
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {reply ? (
                  <div className="ai-msg is-ai">
                    {reply.content || reply.meta?.interrupted ? (
                      <div className="ai-msg-line">
                        <span className="ai-avatar"><Icon name="spark" size={14} /></span>
                        <div className="ai-bubble is-ai">
                          <AIMessageContent content={reply.content} citations={reply.meta?.citations || []} onOpenCitation={setCitation} />
                          {reply.meta?.interrupted ? (
                            <div className="ai-interrupt-note">这条回答在生成过程中被中断，可以继续生成。</div>
                          ) : null}
                        </div>
                      </div>
                    ) : null}

                    <div className="ai-msg-actions">
                      {reply.content ? (
                        <button type="button" className="ai-act-btn" onClick={() => copyMessage(reply)}>
                          <Icon name="copy" size={11} /> 复制
                        </button>
                      ) : null}
                      {user ? (
                        <button type="button" className="ai-act-btn" onClick={() => regenerate(user)}>
                          <Icon name="refresh" size={11} /> 重新生成
                        </button>
                      ) : null}
                      {reply.meta?.interrupted && user ? (
                        <button type="button" className="ai-act-btn" onClick={() => continueReply(user, reply)}>
                          <Icon name="check" size={11} /> 继续生成
                        </button>
                      ) : null}
                      <div className="ai-more-wrap">
                        <button
                          type="button"
                          className="ai-act-btn"
                          onClick={(event) => { event.stopPropagation(); setMenuId((prev) => (prev === reply.id ? '' : reply.id)); }}
                          onMouseDown={(event) => event.stopPropagation()}
                          title="更多操作"
                        >
                          <Icon name="more" size={12} /> 更多
                        </button>
                        {menuId === reply.id ? (
                          <div className="ai-more-menu" onMouseDown={(event) => event.stopPropagation()}>
                            {reply.content ? (
                              <>
                                <button type="button" className="ai-more-item" onClick={() => { setMenuId(''); openBankModal(reply); }}>
                                  <Icon name="target" size={12} /> 收进题库
                                </button>
                                <button type="button" className="ai-more-item" onClick={() => { setMenuId(''); openNoteModal(reply); }}>
                                  <Icon name="book" size={12} /> 转成笔记
                                </button>
                              </>
                            ) : null}
                            {picked.total > 1 && user ? (
                              <>
                                <div className="ai-more-sep" />
                                <div className="ai-version-row">
                                  <button
                                    type="button"
                                    title="上一版"
                                    disabled={picked.index <= 0}
                                    onClick={() => setVersionPick((prev) => ({ ...prev, [user.id]: picked.index - 1 }))}
                                  >‹</button>
                                  <span>第 {picked.index + 1}/{picked.total} 版{picked.index === picked.total - 1 ? '（最新）' : ''}</span>
                                  <button
                                    type="button"
                                    title="下一版"
                                    disabled={picked.index >= picked.total - 1}
                                    onClick={() => setVersionPick((prev) => ({ ...prev, [user.id]: picked.index + 1 }))}
                                  >›</button>
                                </div>
                              </>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    </div>

                    {reply.meta?.action ? (() => {
                      const action = reply.meta.action;
                      // 学科分析插件：不是写库动作，给一个直接进入工作台的入口
                      if (action.type === 'run_analysis_plugin') {
                        const plugin = analysisPlugins.find((item) => item.id === action.pluginId);
                        const targetName = plugin?.name || '自动判题';
                        return (
                          <div className="ai-action-card">
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                              <span style={{ fontSize: 12, fontWeight: 700 }}>AI 分析 · {targetName}</span>
                              {plugin?.builtin ? <span style={{ fontSize: 10, padding: '1px 6px', borderRadius: 999, background: 'var(--accent-soft-bg)', color: 'var(--accent)', fontWeight: 600 }}>内置</span> : null}
                            </div>
                            <div style={{ marginTop: 4, fontSize: 11.5, color: 'var(--muted)', lineHeight: 1.7 }}>
                              AI 会自动判定题型并调用对应插件，把题干/图片转成结构化中间结果并做确定性计算；数值以代码计算为准，模型只负责讲解。
                            </div>
                            <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                              <button
                                type="button"
                                style={BTN(true)}
                                onClick={async () => {
                                  const resolved = await resolveContextImages(user?.meta?.images);
                                  if (!resolved.length) {
                                    toast({ title: '没有可用的题目图片', message: '这道题没有自带插图；请在下方手动添加图片后重新识别。', tone: 'warning' });
                                  }
                                  await openAnalysisWithSession((analysisPlugins.some((p) => p.id === action.pluginId) ? action.pluginId : ''), {
                                    text: [String(pinnedContext?.content || ''), String(user?.content || '')]
                                      .filter(Boolean)
                                      .join('\n\n'),
                                    images: resolved,
                                    sessionId: activeIdRef.current || activeId,
                                    subjectId: sessions.find((item) => item.id === (activeIdRef.current || activeId))?.subject_id || subjectId || '',
                                  });
                                }}
                              >进入 AI 工作台</button>
                              <button type="button" style={BTN(false)} onClick={() => ignoreAction(reply)}>取消</button>
                            </div>
                          </div>
                        );
                      }
                      const plan = reply.meta.actionPlan || null;
                      const planChoice = planChoices[reply.id];
                      const choiceValue = plan && planChoice?.field === plan.choiceField ? planChoice.value : '';
                      const pending = !reply.meta.actionStatus || reply.meta.actionStatus === 'pending';
                      const planBlocked = Boolean(plan) && (
                        (Boolean(plan.error) && !plan.needsChoice)
                        || (plan.needsChoice && !choiceValue)
                      );
                      return (
                        <div className="ai-action-card">
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <span style={{ fontSize: 12, fontWeight: 700 }}>{describeAction(action).label}</span>
                            <span style={{ fontSize: 11, color: 'var(--muted)' }}>{describeAction(action).detail}</span>
                            {reply.meta.actionStatus === 'done' ? <span style={{ marginLeft: 'auto', fontSize: 11, fontWeight: 600, color: 'var(--ai-success)' }}>已执行</span> : null}
                            {reply.meta.actionStatus === 'ignored' ? <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--muted)' }}>已取消</span> : null}
                          </div>
                          {pending ? (
                            <ActionPlanView
                              plan={plan}
                              choice={planChoice}
                              onChoose={(value) => choosePlan(reply, plan, value)}
                            />
                          ) : null}
                          {reply.meta.actionResult ? (
                            <div style={{ marginTop: 8, fontSize: 11.5, color: reply.meta.actionStatus === 'error' ? 'var(--danger)' : 'var(--muted)', whiteSpace: 'pre-wrap', lineHeight: 1.7 }}>
                              {reply.meta.actionResult}
                            </div>
                          ) : null}
                          {reply.meta.actionDiff ? <ActionDiffView diff={reply.meta.actionDiff} /> : null}
                          {pending ? (
                            <div style={{ display: 'flex', gap: 8, marginTop: 10, alignItems: 'center' }}>
                              <button
                                type="button"
                                disabled={!plan || planBlocked}
                                onClick={() => runAction(reply)}
                                style={{ ...BTN(true), opacity: !plan || planBlocked ? 0.5 : 1, cursor: !plan || planBlocked ? 'not-allowed' : 'pointer' }}
                              >
                                确认执行
                              </button>
                              <button type="button" onClick={() => ignoreAction(reply)} style={BTN(false)}>取消</button>
                              {!plan ? <span style={{ fontSize: 11, color: 'var(--muted)' }}>正在生成计划…</span> : null}
                            </div>
                          ) : null}
                          {reply.meta.actionStatus === 'applying' ? <div style={{ marginTop: 8, fontSize: 11, color: 'var(--muted)' }}>执行中…</div> : null}
                        </div>
                      );
                    })() : null}
                    {!reply.meta?.action && reply.meta?.actionHint ? (
                      <div className="ai-action-card" style={{ background: 'var(--surface-soft)' }}>
                        <div style={{ fontSize: 12, fontWeight: 700 }}>提示</div>
                        <div style={{ marginTop: 4, fontSize: 11.5, color: 'var(--muted)', lineHeight: 1.7, whiteSpace: 'pre-wrap' }}>
                          {reply.meta.actionHint}
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </React.Fragment>
            );
          })}

          {streamText ? (
            <div className="ai-msg is-ai">
              <div className="ai-msg-line">
                <span className="ai-avatar"><Icon name="spark" size={14} /></span>
                <div className="ai-bubble is-ai is-stream">
                  {streamMode === 'continue' ? <div style={{ fontSize: 10.5, color: 'var(--muted)', marginBottom: 6 }}>接着上一版继续写…</div> : null}
                  <AIMessageContent content={streamText} citations={[]} />
                  <span className="ai-caret" />
                </div>
              </div>
            </div>
          ) : null}
          {sendError ? (
            <div className="ai-error-card">
              <span className="ai-error-icon"><Icon name="alert" size={14} /></span>
              <div className="ai-error-body">
                <div className="ai-error-title">{sendError.title || '这次没有生成成功'}</div>
                <div className="ai-error-text">{sendError.message}</div>
                <div className="ai-error-actions">
                  <button type="button" className="ai-btn" onClick={retryLast} disabled={loading}>
                    <Icon name="refresh" size={12} /> 重试
                  </button>
                  {!assistantConfigured ? (
                    <button type="button" className="ai-btn is-primary" onClick={() => onOpenSettings?.()}>去配置模型</button>
                  ) : null}
                  <button type="button" className="ai-act-btn" onClick={() => setSendError(null)}>关闭</button>
                </div>
              </div>
            </div>
          ) : null}
          {loadWarning ? (
            <div className="ai-warn-card">
              <span>{loadWarning}</span>
              <button
                type="button"
                onClick={async () => {
                  setLoadWarning('');
                  await loadSubjects();
                  await loadSessions();
                  if (activeIdRef.current) await loadMessages(activeIdRef.current);
                }}
              >重试</button>
              <button type="button" onClick={() => setLoadWarning('')}>忽略</button>
            </div>
          ) : null}
          {loading && !streamText ? (
            <div className="ai-typing">
              <Sticker variant="cheer" size={46} className="luo-cat-bob" />
              <span className="ai-typing-dots"><i /><i /><i /></span>
              {slowResponse ? '仍在等待模型响应，可点击停止后重试…' : '正在思考…'}
            </div>
          ) : null}
        </div>
          </div>
          {showJump ? (
            <button type="button" className="ai-jump" onClick={jumpToBottom}>
              <Icon name="arrowDown" size={12} /> 回到底部
            </button>
          ) : null}
        </div>

        {/* 输入区 */}
        <div
          className="ai-composer"
          onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
          onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setDragging(false); }}
          onDrop={async (event) => {
            event.preventDefault();
            setDragging(false);
            await handleIncomingFiles(extractDroppedFiles(event));
          }}
        >
          <div className="ai-composer-inner">
          {analysisPlugins.length && onOpenAnalysis && messages.some((m) => m?.meta?.action?.type === 'run_analysis_plugin') ? (
            <div className="ai-quick-plugins">
              <span className="ai-quick-label">AI 分析</span>
              <button
                type="button"
                className="ai-chip"
                title="重新打开本题的 AI 工作台（在当前对话内，无需回到上方卡片）"
                onClick={async () => {
                  let idx = -1;
                  for (let i = messages.length - 1; i >= 0; i -= 1) {
                    if (messages[i]?.meta?.action?.type === 'run_analysis_plugin') { idx = i; break; }
                  }
                  const action = idx >= 0 ? messages[idx].meta.action : null;
                  // 该工作台动作前面最近的一条 user 消息，就是要分析的题目（含图片）
                  let prevUser = null;
                  for (let i = idx - 1; i >= 0; i -= 1) {
                    if (messages[i]?.role === 'user') { prevUser = messages[i]; break; }
                  }
                  if (!prevUser) prevUser = [...messages].reverse().find((m) => m.role === 'user') || null;
                  const seedText = [String(pinnedContext?.content || ''), String(prevUser?.content || '')].filter(Boolean).join('\n\n');
                  const resolved = await resolveContextImages(prevUser?.meta?.images || []);
                  await openAnalysisWithSession((analysisPlugins.some((p) => p.id === action?.pluginId) ? action.pluginId : ''), {
                    text: seedText,
                    images: resolved,
                    sessionId: activeIdRef.current || activeId,
                    subjectId: sessions.find((item) => item.id === (activeIdRef.current || activeId))?.subject_id || subjectId || '',
                  });
                }}
              >AI 分析本题</button>
            </div>
          ) : null}
          {(images.length || files.length) ? (
            <div className="ai-attach-row">
              {images.map((image, index) => (
                <div key={`${index}-${image.dataUrl.slice(-12)}`} className="ai-thumb">
                  <img src={image.dataUrl} alt="" />
                  <button
                    type="button"
                    onClick={() => setImages((prev) => prev.filter((_, i) => i !== index))}
                    title="移除这张图片"
                  >×</button>
                </div>
              ))}
              {files.map((file) => (
                <div
                  key={file.id}
                  title={file.name}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 6, padding: '6px 8px',
                    border: '1px solid var(--line)', borderRadius: 8, background: 'var(--surface-soft)',
                    fontSize: 12, maxWidth: 220,
                  }}
                >
                  <Icon name="file" size={13} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{file.name}</span>
                  <span style={{ color: 'var(--muted)', fontSize: 11, flexShrink: 0 }}>{(file.size / 1024).toFixed(1)}KB</span>
                  <button
                    type="button"
                    onClick={() => setFiles((prev) => prev.filter((item) => item.id !== file.id))}
                    title="移除这个文件"
                    style={{ border: 'none', background: 'transparent', color: 'var(--muted)', cursor: 'pointer', fontSize: 14, lineHeight: 1, flexShrink: 0 }}
                  >×</button>
                </div>
              ))}
            </div>
          ) : null}

          <div className={`ai-composer-card${dragging ? ' is-dragging' : ''}`}>
              <textarea
                ref={inputRef}
                value={input}
                onChange={(event) => setInput(event.target.value)}
                onPaste={async (event) => {
                  const clipboardFiles = extractClipboardFiles(event);
                  if (clipboardFiles.length) {
                    event.preventDefault();
                    await handleIncomingFiles(clipboardFiles);
                  }
                }}
                onKeyDown={(event) => {
                  // 中文输入法组词时 Enter 是在确认候选词，不能当成发送
                  const composing = event.nativeEvent?.isComposing || event.isComposing || event.keyCode === 229;
                  if (event.key === 'Enter' && !event.shiftKey && !composing) {
                    event.preventDefault();
                    send();
                  }
                }}
                placeholder="问问题、贴题目，或让我帮你录题 / 写笔记 / 调计划"
                rows={2}
              />
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                multiple
                style={{ display: 'none' }}
                onChange={async (event) => {
                  await handleIncomingFiles(event.target.files);
                  event.target.value = '';
                }}
              />
              <input
                ref={textFileRef}
                type="file"
                accept="text/*,.txt,.md,.markdown,.csv,.tsv,.json,.jsonl,.log,.yml,.yaml,.xml,.html,.htm,.js,.jsx,.ts,.tsx,.py,.java,.c,.h,.cpp,.go,.rs,.sql,.tex,.ini,.conf,.toml"
                multiple
                style={{ display: 'none' }}
                onChange={async (event) => {
                  await handleIncomingFiles(event.target.files);
                  event.target.value = '';
                }}
              />
              <div className="ai-toolbar">
                <button type="button" className="ai-tool-btn" onClick={() => fileRef.current?.click()} title="上传图片">
                  <Icon name="image" size={13} /> 图片
                </button>
                <button type="button" className="ai-tool-btn" onClick={() => textFileRef.current?.click()} title="上传文本文件（txt / md / csv / json / 代码等）">
                  <Icon name="file" size={13} /> 文件
                </button>
                <button type="button" className="ai-tool-btn" onClick={() => setPhoneOpen(true)} title="手机扫码传图（同一局域网）">
                  <Icon name="phone" size={13} /> 手机传图
                </button>
                <span className="ai-toolbar-spacer" />
                <span className="ai-shortcut-hint">Enter 发送 · Shift+Enter 换行 · Esc 停止</span>
                {loading ? (
                  <button type="button" className="ai-stop-btn" onClick={stop}>
                    <Icon name="stop" size={12} /> 停止
                  </button>
                ) : (
                  <button type="button" className="ai-send-btn" onClick={() => send()} disabled={!input.trim() && !images.length && !files.length} title="发送">
                    <Icon name="send" size={15} />
                  </button>
                )}
              </div>
            </div>
          <div className="ai-composer-foot">
              可拖入文件或直接粘贴：图片按会话保存（每会话最多 200 张），文本文件（txt / md / csv / json / 代码等）会随本轮提问一起发给 AI；写题库、记错题、改计划等动作执行前都会先让你确认。
            </div>
          </div>
        </div>
      </div>

      {citation ? <CitationSheet citation={citation} onClose={() => setCitation(null)} /> : null}

      {phoneOpen ? (
        <PhoneUploadDialog
          onClose={() => setPhoneOpen(false)}
          onImages={addPhoneImages}
          onNotice={(message) => toast({ message, tone: 'info' })}
        />
      ) : null}

      {importOpen ? (
        <AIChatImportDialog
          subjectId={activeSession?.subject_id || subjectId || ''}
          onClose={() => setImportOpen(false)}
          onImported={async (sessionId) => {
            const rows = await loadSessions();
            if (sessionId) await selectSession(sessionId, rows);
          }}
        />
      ) : null}

      {modal ? (
        <Modal
          title={modal.type === 'bank' ? '收进题库' : '转成笔记'}
          onClose={() => setModal(null)}
          footer={(
            <>
              <button type="button" onClick={() => setModal(null)} style={BTN(false)}>取消</button>
              <button type="button" onClick={saveModal} style={BTN(true)}>保存</button>
            </>
          )}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <label style={{ fontSize: 11, color: 'var(--muted)' }}>
              标题
              <input value={modal.title} onChange={(event) => setModal({ ...modal, title: event.target.value })} style={{ display: 'block', width: '100%', marginTop: 4, padding: '7px 9px', borderRadius: 8, border: '1px solid var(--line)', background: 'var(--surface)', color: 'var(--text)', fontSize: 12 }} />
            </label>
            <label style={{ fontSize: 11, color: 'var(--muted)' }}>
              {modal.type === 'bank' ? '题目' : '内容'}
              <textarea value={modal.content} onChange={(event) => setModal({ ...modal, content: event.target.value })} rows={4} style={{ display: 'block', width: '100%', marginTop: 4, padding: '7px 9px', borderRadius: 8, border: '1px solid var(--line)', background: 'var(--surface)', color: 'var(--text)', fontSize: 12, fontFamily: 'inherit' }} />
            </label>
            {modal.type === 'bank' ? (
              <label style={{ fontSize: 11, color: 'var(--muted)' }}>
                答案
                <input value={modal.answer} onChange={(event) => setModal({ ...modal, answer: event.target.value })} style={{ display: 'block', width: '100%', marginTop: 4, padding: '7px 9px', borderRadius: 8, border: '1px solid var(--line)', background: 'var(--surface)', color: 'var(--text)', fontSize: 12 }} />
              </label>
            ) : null}
            <label style={{ fontSize: 11, color: 'var(--muted)' }}>
              {modal.type === 'bank' ? '解析（来自本轮回答，可改）' : '正文'}
              <textarea value={modal.analysis || modal.content} onChange={(event) => setModal({ ...modal, analysis: event.target.value })} rows={8} style={{ display: 'block', width: '100%', marginTop: 4, padding: '7px 9px', borderRadius: 8, border: '1px solid var(--line)', background: 'var(--surface)', color: 'var(--text)', fontSize: 12, fontFamily: 'inherit' }} />
            </label>
            <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>保存前请确认内容正确；保存后可在题库 / 笔记页继续编辑。</div>
          </div>
        </Modal>
      ) : null}
    </section>
  );
}

function MessageImage({ path }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    let alive = true;
    window.openexam?.aiChat?.readImage?.(path).then((res) => {
      if (alive && res?.success) setSrc(res.dataUrl);
    }).catch(() => {});
    return () => { alive = false; };
  }, [path]);
  if (!src) return <div style={{ width: 54, height: 54, borderRadius: 8, background: 'var(--surface-soft)' }} />;
  return <img src={src} alt="" style={{ width: 54, height: 54, objectFit: 'cover', borderRadius: 8, border: '1px solid var(--line)' }} />;
}
